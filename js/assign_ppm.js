/**
 * assign_ppm.js
 *
 * PDB -> predicted chemical shifts (PPM, WebAssembly) for COLMARvista Assign (index_assign.html).
 *
 * - User loads a PDB file (button or drag & drop) and clicks "Run PPM".
 * - PPM runs in a Web Worker (js/ppm_worker.js -> js/ppm.js + js/ppm.wasm).
 * - The parsed prediction is kept in window.assignState.predictedShifts for use by the
 *   assignment step (see getPredictedShifts()), and offered to the user as a download.
 *
 * Stored object (assignState.predictedShifts):
 * {
 *   pdbFileName, model, nconf, createdAt,
 *   rawText,                // NMR-STAR text exactly as returned by PPM (same as native bmrb_pre.dat)
 *   sequence: [{ resSeq, resName }],
 *   shifts:   [{ index, resSeq, resName, atom, ppm }],
 *   byResidue: { [resSeq]: { resSeq, resName, atoms: { N: 120.1, H: 8.2, CA: 56.3, ... } } }
 * }
 */
(function (global) {
    'use strict';

    const ppmState = {
        worker: null,
        pdbFile: null,
        pdbText: '',
        running: false,
        requestId: 0,
        downloadUrl: null
    };

    const BACKBONE_ATOMS = ['N', 'H', 'CA', 'CB', 'C', 'HA'];

    function logPpm(msg) {
        const logEl = document.getElementById('log');
        if (logEl) {
            logEl.value += String(msg) + '\n';
            logEl.scrollTop = logEl.scrollHeight;
        }
    }

    function setPpmStatus(text, kind) {
        const el = document.getElementById('ppm_status');
        if (!el) return;
        el.innerText = text || '';
        el.style.color = kind === 'error' ? '#b91c1c' : (kind === 'working' ? '#854d0e' : '#0f766e');
    }

    function setPpmBadge(text, badgeClass) {
        const badge = document.getElementById('badge_ppm');
        if (!badge) return;
        badge.innerText = text;
        badge.className = 'slot-badge' + (badgeClass ? ' ' + badgeClass : '');
    }

    function updatePpmControls() {
        const runBtn = document.getElementById('btn_run_ppm');
        const loadBtn = document.getElementById('btn_load_pdb');
        if (runBtn) runBtn.disabled = !ppmState.pdbText || ppmState.running;
        if (loadBtn) loadBtn.disabled = ppmState.running;
    }

    function getWorker() {
        if (!ppmState.worker) {
            ppmState.worker = new Worker('js/ppm_worker.js');
            ppmState.worker.onmessage = handleWorkerMessage;
            ppmState.worker.onerror = e => {
                e.preventDefault();
                finishWithError('PPM worker failed to start: ' + (e.message || 'unknown error') +
                    ' (the page must be served over http(s), not file://)');
                ppmState.worker.terminate();
                ppmState.worker = null;
            };
        }
        return ppmState.worker;
    }

    // -------------------------------------------------------------------------
    // Parse PPM NMR-STAR output
    // -------------------------------------------------------------------------

    function parsePpmPrediction(text) {
        const sequence = [];
        const shifts = [];
        const byResidue = {};
        let loopIndex = -1;
        let inLoop = false;

        const lines = String(text || '').split(/\r?\n/);
        for (const rawLine of lines) {
            const line = rawLine.trim();
            if (!line) continue;
            if (line === 'loop_') { loopIndex++; inLoop = true; continue; }
            if (line === 'stop_') { inLoop = false; continue; }
            if (!inLoop || line.startsWith('_')) continue;
            const tok = line.split(/\s+/);
            if (loopIndex === 0) {
                // Residue list: one or more "<seq> <resname>" pairs per line
                for (let i = 0; i + 1 < tok.length; i += 2) {
                    const resSeq = parseInt(tok[i], 10);
                    if (Number.isFinite(resSeq)) sequence.push({ resSeq, resName: tok[i + 1] });
                }
            } else if (loopIndex === 1 && tok.length >= 6) {
                // <index> <resSeq> <resName> <atom> <atom> <ppm> . 1
                const index = parseInt(tok[0], 10);
                const resSeq = parseInt(tok[1], 10);
                const ppm = parseFloat(tok[5]);
                if (!Number.isFinite(resSeq) || !Number.isFinite(ppm)) continue;
                const entry = { index, resSeq, resName: tok[2], atom: tok[3], ppm };
                shifts.push(entry);
                if (!byResidue[resSeq]) byResidue[resSeq] = { resSeq, resName: tok[2], atoms: {} };
                byResidue[resSeq].atoms[entry.atom] = ppm;
            }
        }
        // Normalize amide proton name so consumers can always use atoms.H
        for (const key of Object.keys(byResidue)) {
            const atoms = byResidue[key].atoms;
            if (atoms.H === undefined && atoms.HN !== undefined) atoms.H = atoms.HN;
        }
        return { sequence, shifts, byResidue };
    }

    // -------------------------------------------------------------------------
    // PDB clean-up before PPM
    // -------------------------------------------------------------------------

    /**
     * Reduce a PDB to what PPM should see:
     * - only the 1st MODEL (everything after the first ENDMDL is dropped; MODEL/ENDMDL lines removed)
     * - only the 1st chain (chain ID, column 22, of the first ATOM record)
     * - no HET* records (HETATM, HET, HETNAM, HETSYN) and no ANISOU (plus SIGATM/SIGUIJ) records
     * - CONECT/MASTER dropped (they refer to removed atoms / old counts); a single TER and END appended
     * Header records (HEADER, SEQRES, ...) are kept.
     */
    function preparePdbForPpm(text) {
        const lines = String(text || '').split(/\r?\n/);
        const out = [];
        const chains = [];
        let nModels = 0;
        let modelDone = false;
        let firstChain = null;
        let nAtoms = 0;
        let nOtherChainAtoms = 0;
        let nLaterModelAtoms = 0;
        let nHet = 0;
        let nAniso = 0;

        for (const line of lines) {
            const rec = line.slice(0, 6).trim().toUpperCase();
            if (rec === 'MODEL') { nModels++; continue; }
            if (rec === 'ENDMDL') { modelDone = true; continue; }
            if (rec.startsWith('HET')) { nHet++; continue; }
            if (rec === 'ANISOU' || rec === 'SIGATM' || rec === 'SIGUIJ') { nAniso++; continue; }
            if (rec === 'TER' || rec === 'END' || rec === 'CONECT' || rec === 'MASTER') continue;
            if (rec === 'ATOM') {
                const chain = line.length > 21 ? line[21] : ' ';
                if (!modelDone && !chains.includes(chain)) chains.push(chain);
                if (modelDone) { nLaterModelAtoms++; continue; }
                if (firstChain === null) firstChain = chain;
                if (chain !== firstChain) { nOtherChainAtoms++; continue; }
                out.push(line);
                nAtoms++;
                continue;
            }
            if (modelDone && line.trim() === '') continue;
            out.push(line);
        }
        while (out.length > 0 && out[out.length - 1].trim() === '') out.pop();
        out.push('TER', 'END', '');

        return {
            text: out.join('\n'),
            info: {
                nModels: Math.max(nModels, 1),
                chains,
                keptChain: firstChain,
                nAtoms,
                nOtherChainAtoms,
                nLaterModelAtoms,
                nHet,
                nAniso
            }
        };
    }

    function describePdbCleanup(info) {
        const parts = [];
        if (info.nModels > 1) parts.push(`kept model 1 of ${info.nModels}`);
        if (info.chains.length > 1) {
            const name = c => (c.trim() ? c : '(blank)');
            parts.push(`kept chain ${name(info.keptChain)} of ${info.chains.map(name).join(', ')}`);
        }
        if (info.nHet > 0) parts.push(`removed ${info.nHet} HET line(s)`);
        if (info.nAniso > 0) parts.push(`removed ${info.nAniso} ANISOU line(s)`);
        return parts.join('; ');
    }

    // -------------------------------------------------------------------------
    // PDB loading & running PPM
    // -------------------------------------------------------------------------

    async function loadPdbFile(file) {
        if (!file || ppmState.running) return;
        try {
            const prepared = preparePdbForPpm(await file.text());
            const info = prepared.info;
            if (info.nAtoms === 0) {
                setPpmStatus(`${file.name} has no protein ATOM records (after removing HETATM). Is it a PDB file?`, 'error');
                setPpmBadge('Error', 'error');
                return;
            }
            ppmState.pdbFile = file;
            ppmState.pdbText = prepared.text;
            ppmState.pdbInfo = info;
            clearPrediction(); // a prediction from a previous PDB no longer applies
            const cleanup = describePdbCleanup(info);
            const meta = document.getElementById('meta_ppm');
            if (meta) {
                meta.innerText = `${file.name} (${(file.size / 1024).toFixed(1)} KB, ${info.nAtoms} atoms used` +
                    (cleanup ? `; ${cleanup})` : ')');
            }
            setPpmBadge('PDB Loaded', 'loaded');
            setPpmStatus('PDB loaded. Click "Run PPM" to predict chemical shifts.');
            logPpm(`[ppm] Loaded PDB ${file.name}: ${info.nAtoms} atoms used` + (cleanup ? ` (${cleanup})` : ''));
            showPdbStructure(prepared.text);
            document.dispatchEvent(new CustomEvent('ppm-pdb-loaded', {
                detail: { fileName: file.name, pdbText: prepared.text }
            }));
        } catch (err) {
            setPpmStatus('Failed to read PDB: ' + (err && err.message ? err.message : err), 'error');
            setPpmBadge('Error', 'error');
        }
        updatePpmControls();
    }

    function run_ppm_prediction() {
        if (!ppmState.pdbText || ppmState.running) return;
        const modelSel = document.getElementById('select_ppm_model');
        const model = modelSel ? modelSel.value : 'ann';
        ppmState.running = true;
        ppmState.requestId++;
        updatePpmControls();
        setPpmBadge('Running', 'working');
        setPpmStatus(`Running PPM (${model}) on ${ppmState.pdbFile.name}...`, 'working');
        logPpm(`[ppm] Predicting chemical shifts for ${ppmState.pdbFile.name} (model: ${model})`);
        try {
            getWorker().postMessage({
                type: 'predict',
                id: ppmState.requestId,
                pdbText: ppmState.pdbText,
                model,
                begin: 0,
                stop: 0
            });
        } catch (err) {
            finishWithError('Failed to start PPM: ' + (err && err.message ? err.message : err));
        }
    }

    function finishWithError(message) {
        ppmState.running = false;
        setPpmBadge('Error', 'error');
        setPpmStatus(message, 'error');
        logPpm('[ppm][error] ' + message);
        updatePpmControls();
    }

    function handleWorkerMessage(e) {
        const msg = e.data || {};
        if (msg.id !== ppmState.requestId) return; // stale response
        const ppmLog = Array.isArray(msg.log) ? msg.log : [];
        if (ppmLog.length > 0) {
            const shown = ppmLog.slice(0, 50);
            for (const line of shown) logPpm('[ppm] ' + line);
            if (ppmLog.length > shown.length) logPpm(`[ppm] ... (${ppmLog.length - shown.length} more lines)`);
        }
        if (msg.type === 'error' || msg.error) {
            finishWithError('PPM failed: ' + (msg.error || 'unknown error'));
            return;
        }

        const parsed = parsePpmPrediction(msg.prediction);
        if (parsed.shifts.length === 0) {
            finishWithError('PPM returned no predicted shifts.');
            return;
        }
        const modelSel = document.getElementById('select_ppm_model');
        const result = {
            pdbFileName: ppmState.pdbFile ? ppmState.pdbFile.name : '',
            model: modelSel ? modelSel.value : 'ann',
            nconf: msg.nconf || 0,
            pdbInfo: ppmState.pdbInfo || null, // what preparePdbForPpm kept/removed
            createdAt: new Date().toISOString(),
            rawText: msg.prediction,
            sequence: parsed.sequence,
            shifts: parsed.shifts,
            byResidue: parsed.byResidue
        };
        if (global.assignState) global.assignState.predictedShifts = result;
        global.ppmPredictedShifts = result;

        ppmState.running = false;
        setPpmBadge('Predicted', 'calibrated');
        const elapsed = Number.isFinite(msg.elapsedMs) ? ` in ${(msg.elapsedMs / 1000).toFixed(2)} s` : '';
        setPpmStatus(`Predicted ${parsed.shifts.length} shifts for ${parsed.sequence.length} residues` +
            (result.nconf > 1 ? ` (averaged over ${result.nconf} models)` : '') + elapsed + '.');
        logPpm(`[ppm] Done: ${parsed.shifts.length} shifts, ${parsed.sequence.length} residues, ${result.nconf} model(s)${elapsed}`);
        updateDownloadLink(result);
        renderPpmPreview(result);
        updatePpmControls();
        document.dispatchEvent(new CustomEvent('ppm-prediction-ready', { detail: result }));
    }

    // -------------------------------------------------------------------------
    // Output: download link & backbone preview table
    // -------------------------------------------------------------------------

    function clearPrediction() {
        if (global.assignState) global.assignState.predictedShifts = null;
        global.ppmPredictedShifts = null;
        const link = document.getElementById('link_download_ppm');
        if (link) link.style.display = 'none';
        if (ppmState.downloadUrl) {
            URL.revokeObjectURL(ppmState.downloadUrl);
            ppmState.downloadUrl = null;
        }
        const preview = document.getElementById('ppm_preview');
        if (preview) preview.style.display = 'none';
    }

    function updateDownloadLink(result) {
        const link = document.getElementById('link_download_ppm');
        if (!link) return;
        if (ppmState.downloadUrl) URL.revokeObjectURL(ppmState.downloadUrl);
        const blob = new Blob([result.rawText], { type: 'text/plain;charset=utf-8' });
        ppmState.downloadUrl = URL.createObjectURL(blob);
        const base = (result.pdbFileName || 'protein').replace(/\.[^.]+$/, '');
        const fileName = `${base}_ppm_${result.model}.str`;
        link.href = ppmState.downloadUrl;
        link.download = fileName;
        link.innerText = `Download ${fileName}`;
        link.style.display = 'inline-block';
    }

    function renderPpmPreview(result) {
        const wrap = document.getElementById('ppm_preview');
        const table = document.getElementById('table_ppm_preview');
        if (!wrap || !table) return;
        const fmt = v => (v === undefined ? '' : v.toFixed(v > 20 ? 2 : 3));
        let html = '<thead><tr><th>Residue</th>' +
            BACKBONE_ATOMS.map(a => `<th>${a}</th>`).join('') + '</tr></thead><tbody>';
        const order = result.sequence.length > 0
            ? result.sequence.map(s => s.resSeq)
            : Object.keys(result.byResidue).map(Number).sort((a, b) => a - b);
        for (const resSeq of order) {
            const r = result.byResidue[resSeq];
            const resName = r ? r.resName : (result.sequence.find(s => s.resSeq === resSeq) || {}).resName || '';
            const atoms = r ? r.atoms : {};
            html += `<tr><td>${resSeq} ${resName}</td>` +
                BACKBONE_ATOMS.map(a => `<td>${fmt(atoms[a])}</td>`).join('') + '</tr>';
        }
        html += '</tbody>';
        table.innerHTML = html;
        wrap.style.display = 'block';
    }

    // -------------------------------------------------------------------------
    // 3D structure viewer (3Dmol.js, same library as the SPIN dynamics page)
    // -------------------------------------------------------------------------

    function showPdbStructure(pdbText) {
        const wrap = document.getElementById('ppm_structure_wrap');
        const el = document.getElementById('ppm_structure_viewer');
        if (!wrap || !el) return;
        if (typeof global.$3Dmol === 'undefined') {
            logPpm('[ppm][warning] 3Dmol.js is not loaded; structure view disabled.');
            return;
        }
        wrap.style.display = 'block'; // must be visible before the viewer measures its size
        try {
            if (!ppmState.viewer) {
                ppmState.viewer = global.$3Dmol.createViewer(el, { backgroundColor: 'white' });
                ppmState.viewer.setHoverDuration(100);
            }
            const viewer = ppmState.viewer;
            viewer.clear();
            ppmState.hoverLabel = null;
            viewer.addModel(pdbText, 'pdb');
            viewer.setHoverable({}, true, onAtomHover, onAtomUnhover);
            render_pdb_structure_style();
            viewer.zoomTo();
            viewer.render();
        } catch (err) {
            el.innerHTML = '<div style="padding: 12px; color: #b91c1c; font-size: 13px;">' +
                'Unable to show the 3D structure: your browser failed to initialize WebGL.</div>';
            ppmState.viewer = null;
            logPpm('[ppm][warning] 3D structure view failed: ' + (err && err.message ? err.message : err));
        }
    }

    function render_pdb_structure_style() {
        const viewer = ppmState.viewer;
        if (!viewer) return;
        const sideChains = !!(document.getElementById('check_pdb_sidechains') || {}).checked;
        viewer.setStyle({}, { cartoon: { color: 'spectrum' } });
        if (sideChains) {
            viewer.addStyle({ not: { atom: ['N', 'C', 'O'] }, elem: ['C', 'N', 'O', 'S'] },
                { stick: { radius: 0.15, colorscheme: 'grayCarbon' } });
        }
        viewer.render();
    }

    function reset_pdb_structure_view() {
        if (!ppmState.viewer) return;
        ppmState.viewer.zoomTo();
        ppmState.viewer.render();
    }

    function onAtomHover(atom, viewer) {
        if (!atom) return;
        if (ppmState.hoverLabel) viewer.removeLabel(ppmState.hoverLabel);
        let text = `${atom.resn} ${atom.resi}`;
        const pred = getPredictedShifts();
        const res = pred && pred.byResidue ? pred.byResidue[atom.resi] : null;
        if (res) {
            const parts = ['N', 'H', 'CA', 'CB', 'C']
                .filter(a => res.atoms[a] !== undefined)
                .map(a => `${a} ${res.atoms[a].toFixed(a === 'H' ? 2 : 1)}`);
            if (parts.length > 0) text += ' | ' + parts.join('  ');
        }
        ppmState.hoverLabel = viewer.addLabel(text, {
            position: atom,
            backgroundColor: 'black',
            backgroundOpacity: 0.75,
            fontColor: 'white',
            fontSize: 12,
            inFront: true
        });
        viewer.render();
    }

    function onAtomUnhover(atom, viewer) {
        if (ppmState.hoverLabel) {
            viewer.removeLabel(ppmState.hoverLabel);
            ppmState.hoverLabel = null;
            viewer.render();
        }
    }

    /** Accessor for the assignment step. Returns null if no prediction has been made yet. */
    function getPredictedShifts() {
        return (global.assignState && global.assignState.predictedShifts) || global.ppmPredictedShifts || null;
    }

    // -------------------------------------------------------------------------
    // Event binding
    // -------------------------------------------------------------------------

    document.addEventListener('DOMContentLoaded', () => {
        const input = document.getElementById('file_pdb');
        if (input) {
            input.addEventListener('change', e => {
                if (e.target.files && e.target.files.length > 0) {
                    loadPdbFile(e.target.files[0]);
                    e.target.value = '';
                }
            });
        }
        const box = document.getElementById('slot_ppm');
        if (box) {
            box.addEventListener('dragover', e => { e.preventDefault(); box.classList.add('drag-over'); });
            box.addEventListener('dragleave', () => box.classList.remove('drag-over'));
            box.addEventListener('drop', e => {
                e.preventDefault();
                box.classList.remove('drag-over');
                if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length > 0) {
                    loadPdbFile(e.dataTransfer.files[0]);
                }
            });
        }
        if (global.assignState && global.assignState.predictedShifts === undefined) {
            global.assignState.predictedShifts = null;
        }
        updatePpmControls();
    });

    global.run_ppm_prediction = run_ppm_prediction;
    global.parsePpmPrediction = parsePpmPrediction;
    global.preparePdbForPpm = preparePdbForPpm;
    global.render_pdb_structure_style = render_pdb_structure_style;
    global.reset_pdb_structure_view = reset_pdb_structure_view;
    global.getPredictedShifts = getPredictedShifts;
})(window);
