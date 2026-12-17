/**
 * assign_sequence.js
 *
 * Protein sequence for automatic assignment (index_assign.html):
 * - By default the sequence comes from the PDB ATOM records (1st model, 1st chain; see assign_ppm.js).
 * - Optionally the user pastes / loads the full sequence (one-letter, FASTA or three-letter codes),
 *   e.g. when the PDB has missing loops or truncated termini.
 * - The input sequence is aligned to the PDB sequence (semi-global Needleman-Wunsch) and a
 *   consistency report is shown: identity, mismatches, residues missing from the PDB
 *   (N-term / internal / C-term), extra PDB residues, and the residue numbering offset.
 * - The PDB + PPM prediction is required for automatic assignment; see checkAssignmentStructureInputs().
 *
 * Listens to events from assign_ppm.js:
 *   'ppm-pdb-loaded'        detail: { fileName, pdbText }   (cleaned PDB text)
 *   'ppm-prediction-ready'  detail: predicted shifts object
 *
 * Exposes:
 *   getAssignmentSequence()          -> { source, sequence, residues: [{ pos, aa, pdbResSeq, pdbResName,
 *                                         mismatch, predicted }], consistency } or null
 *   checkAssignmentStructureInputs() -> { ok, errors: [], warnings: [] }
 */
(function (global) {
    'use strict';

    const THREE_TO_ONE = {
        ALA: 'A', ARG: 'R', ASN: 'N', ASP: 'D', CYS: 'C', GLN: 'Q', GLU: 'E', GLY: 'G', HIS: 'H', ILE: 'I',
        LEU: 'L', LYS: 'K', MET: 'M', PHE: 'F', PRO: 'P', SER: 'S', THR: 'T', TRP: 'W', TYR: 'Y', VAL: 'V',
        // common force-field / modified variants
        HID: 'H', HIE: 'H', HIP: 'H', HSD: 'H', HSE: 'H', HSP: 'H', CYX: 'C', CYM: 'C', ASH: 'D', GLH: 'E',
        LYN: 'K', MSE: 'M', SEC: 'U', PYL: 'O'
    };
    const VALID_ONE = 'ACDEFGHIKLMNPQRSTVWYXUO';
    const MAX_ALIGN_CELLS = 25e6;

    const seqState = {
        pdbFileName: '',
        pdbResidues: [],     // [{ resSeq, iCode, resName, aa }]
        input: null,         // parsed user input (parseSequenceInput result) or null when empty
        analysis: null,      // last consistency analysis
        info: null,          // sequence used for assignment (without predicted shifts merged in)
        debounceTimer: 0
    };

    // -------------------------------------------------------------------------
    // Parsing
    // -------------------------------------------------------------------------

    /** Residues of the (already cleaned) PDB: ATOM records, unique by residue number + insertion code. */
    function extractPdbResidues(pdbText) {
        const residues = [];
        let lastKey = null;
        for (const line of String(pdbText || '').split(/\r?\n/)) {
            if (!line.startsWith('ATOM')) continue;
            const resSeq = parseInt(line.slice(22, 26), 10);
            if (!Number.isFinite(resSeq)) continue;
            const iCode = (line[26] || ' ').trim();
            const key = resSeq + iCode;
            if (key === lastKey) continue;
            lastKey = key;
            const resName = line.slice(17, 20).trim().toUpperCase();
            residues.push({ resSeq, iCode, resName, aa: THREE_TO_ONE[resName] || 'X' });
        }
        return residues;
    }

    /** Parse pasted / loaded sequence text. Returns { sequence, format, header, errors, warnings }. */
    function parseSequenceInput(text) {
        const result = { sequence: '', format: 'one-letter', header: '', errors: [], warnings: [] };
        let lines = String(text || '').split(/\r?\n/);

        const headerIdx = lines.map((l, i) => (l.trim().startsWith('>') ? i : -1)).filter(i => i >= 0);
        if (headerIdx.length > 0) {
            result.format = 'FASTA';
            result.header = lines[headerIdx[0]].trim().slice(1).trim();
            const endIdx = headerIdx.length > 1 ? headerIdx[1] : lines.length;
            if (headerIdx.length > 1) {
                result.warnings.push(`Input has ${headerIdx.length} FASTA records; only the first one is used.`);
            }
            lines = lines.slice(headerIdx[0] + 1, endIdx);
        }
        const body = lines.filter(l => !l.trim().startsWith(';')).join(' ');

        // Three-letter codes, e.g. "MET GLN ILE" or "Met-Gln-Ile"
        const tokens = body.toUpperCase().split(/[\s,;\-]+/).filter(t => t && !/^\d+$/.test(t));
        if (tokens.length >= 2 && tokens.every(t => t.length === 3 && THREE_TO_ONE[t])) {
            result.format = result.format === 'FASTA' ? 'FASTA (three-letter)' : 'three-letter';
            result.sequence = tokens.map(t => THREE_TO_ONE[t]).join('');
            return result;
        }

        const cleaned = body.toUpperCase().replace(/[\s\d\-*.]/g, '');
        const invalid = [...new Set(cleaned.split('').filter(c => !VALID_ONE.includes(c)))];
        if (invalid.length > 0) {
            result.errors.push(`Invalid character(s) in sequence: ${invalid.slice(0, 10).join(' ')}` +
                (invalid.length > 10 ? ' ...' : '') + '. Use one-letter, FASTA, or three-letter amino acid codes.');
        }
        result.sequence = cleaned;
        if (/X/.test(cleaned)) result.warnings.push('Sequence contains unknown residues (X).');
        return result;
    }

    // -------------------------------------------------------------------------
    // Alignment (semi-global: end gaps in either sequence are free)
    // -------------------------------------------------------------------------

    /**
     * @param {string} a  sequence 1 (input sequence)
     * @param {string} b  sequence 2 (PDB sequence)
     * @param {number[]} [bNumbers] residue numbers of b. Where they jump (missing residues in the PDB),
     *        a gap in b costs much less, so the gap is placed at the real chain break even when
     *        neighbouring residues would make other placements score the same.
     */
    function alignSequences(a, b, bNumbers) {
        const n = a.length;
        const m = b.length;
        if ((n + 1) * (m + 1) > MAX_ALIGN_CELLS) {
            throw new Error(`Sequences are too long to align (${n} x ${m}).`);
        }
        const MATCH = 5, MISMATCH = -4, GAP = -6, GAP_AT_BREAK = -1;
        const gapInB = new Int32Array(m + 1).fill(GAP); // gapInB[j]: gap between b[j-1] and b[j]
        if (Array.isArray(bNumbers) && bNumbers.length === m) {
            for (let j = 1; j < m; j++) if (bNumbers[j] - bNumbers[j - 1] > 1) gapInB[j] = GAP_AT_BREAK;
        }
        const W = m + 1;
        const tb = new Uint8Array((n + 1) * W); // 1 = diag, 2 = up (gap in b), 3 = left (gap in a)
        let prev = new Int32Array(W);           // row 0: free leading gaps in a
        let cur = new Int32Array(W);
        for (let j = 1; j <= m; j++) tb[j] = 3;
        let best = -Infinity, bestI = 0, bestJ = 0;

        for (let i = 1; i <= n; i++) {
            cur[0] = 0; // free leading gaps in b
            tb[i * W] = 2;
            const ai = a.charCodeAt(i - 1);
            for (let j = 1; j <= m; j++) {
                const bj = b.charCodeAt(j - 1);
                const s = (ai === 88 || bj === 88) ? 0 : (ai === bj ? MATCH : MISMATCH); // 88 = 'X'
                const d = prev[j - 1] + s;
                const u = prev[j] + gapInB[j];
                const l = cur[j - 1] + GAP;
                if (d >= u && d >= l) { cur[j] = d; tb[i * W + j] = 1; }
                else if (u >= l) { cur[j] = u; tb[i * W + j] = 2; }
                else { cur[j] = l; tb[i * W + j] = 3; }
            }
            if (cur[m] > best) { best = cur[m]; bestI = i; bestJ = m; } // free trailing gaps in a
            const t = prev; prev = cur; cur = t;
        }
        for (let j = 0; j <= m; j++) {                                    // free trailing gaps in b
            if (prev[j] > best) { best = prev[j]; bestI = n; bestJ = j; }
        }

        const pairs = [];
        for (let i = n; i > bestI; i--) pairs.push([i - 1, -1]);
        for (let j = m; j > bestJ; j--) pairs.push([-1, j - 1]);
        let i = bestI, j = bestJ;
        while (i > 0 || j > 0) {
            const dir = (i === 0) ? 3 : (j === 0 ? 2 : tb[i * W + j]);
            if (dir === 1) { pairs.push([i - 1, j - 1]); i--; j--; }
            else if (dir === 2) { pairs.push([i - 1, -1]); i--; }
            else { pairs.push([-1, j - 1]); j--; }
        }
        // Only one of the two trailing end-gap runs can be non-empty (bestI === n or bestJ === m),
        // so reversing gives the alignment in sequence order.
        return pairs.reverse();
    }

    // -------------------------------------------------------------------------
    // Consistency analysis
    // -------------------------------------------------------------------------

    function findRuns(flags) {
        const runs = [];
        let start = -1;
        for (let k = 0; k <= flags.length; k++) {
            if (k < flags.length && flags[k]) { if (start < 0) start = k; }
            else if (start >= 0) { runs.push([start, k - 1]); start = -1; }
        }
        return runs;
    }

    function pdbNumberingGaps(pdbResidues) {
        const gaps = [];
        for (let k = 1; k < pdbResidues.length; k++) {
            const d = pdbResidues[k].resSeq - pdbResidues[k - 1].resSeq;
            if (d > 1) gaps.push({ from: pdbResidues[k - 1].resSeq + 1, to: pdbResidues[k].resSeq - 1, count: d - 1 });
        }
        return gaps;
    }

    function analyzeConsistency(seq, pdbResidues) {
        const pdbSeq = pdbResidues.map(r => r.aa).join('');
        const pairs = alignSequences(seq, pdbSeq, pdbResidues.map(r => r.resSeq));
        const seqToPdb = new Array(seq.length).fill(-1);
        const pdbToSeq = new Array(pdbSeq.length).fill(-1);
        const mismatches = [];
        let matches = 0, aligned = 0;
        const offsets = new Map();
        for (const [i, j] of pairs) {
            if (i < 0 || j < 0) continue;
            aligned++;
            seqToPdb[i] = j;
            pdbToSeq[j] = i;
            const r = pdbResidues[j];
            if (seq[i] === r.aa) matches++;
            else mismatches.push({ pos: i + 1, seqAA: seq[i], pdbResSeq: r.resSeq, pdbResName: r.resName, pdbAA: r.aa });
            if (!r.iCode) {
                const off = r.resSeq - (i + 1);
                offsets.set(off, (offsets.get(off) || 0) + 1);
            }
        }

        const firstAligned = seqToPdb.findIndex(j => j >= 0);
        let lastAligned = -1;
        for (let k = seqToPdb.length - 1; k >= 0; k--) if (seqToPdb[k] >= 0) { lastAligned = k; break; }
        const classify = (s, e, first, last) => (e < first ? 'N-terminus' : (s > last ? 'C-terminus' : 'internal'));

        const missingInPdb = findRuns(seqToPdb.map(j => j < 0)).map(([s, e]) => ({
            from: s + 1, to: e + 1, count: e - s + 1, residues: seq.slice(s, e + 1),
            where: firstAligned < 0 ? 'all' : classify(s, e, firstAligned, lastAligned)
        }));
        const pdbFirst = pdbToSeq.findIndex(i => i >= 0);
        let pdbLast = -1;
        for (let k = pdbToSeq.length - 1; k >= 0; k--) if (pdbToSeq[k] >= 0) { pdbLast = k; break; }
        const extraInPdb = findRuns(pdbToSeq.map(i => i < 0)).map(([s, e]) => ({
            fromResSeq: pdbResidues[s].resSeq, toResSeq: pdbResidues[e].resSeq, count: e - s + 1,
            residues: pdbSeq.slice(s, e + 1),
            where: pdbFirst < 0 ? 'all' : classify(s, e, pdbFirst, pdbLast)
        }));

        const offsetList = [...offsets.entries()].sort((x, y) => y[1] - x[1]).map(([offset, count]) => ({ offset, count }));
        const identity = aligned > 0 ? matches / aligned : 0;
        const coverage = pdbSeq.length > 0 ? aligned / pdbSeq.length : 0;

        let status = 'ok';
        const notes = [];
        if (aligned === 0 || identity < 0.9 || coverage < 0.5 || mismatches.length > Math.max(3, 0.05 * aligned)) {
            status = 'error';
            notes.push('The input sequence does not match the PDB. Check that both are the same protein.');
        } else if (mismatches.length > 0 || missingInPdb.length > 0 || extraInPdb.length > 0 || offsetList.length > 1) {
            status = 'warning';
        }
        return {
            status, notes, pairs, seqToPdb, identity, coverage, matches, aligned, mismatches,
            missingInPdb, extraInPdb, offsets: offsetList, seqLength: seq.length, pdbLength: pdbSeq.length,
            pdbSeq, pdbGaps: pdbNumberingGaps(pdbResidues)
        };
    }

    // -------------------------------------------------------------------------
    // Update pipeline
    // -------------------------------------------------------------------------

    function refreshSequenceAnalysis() {
        const textEl = document.getElementById('input_sequence');
        const raw = textEl ? textEl.value : '';
        seqState.input = raw.trim() ? parseSequenceInput(raw) : null;
        seqState.analysis = null;
        const pdbRes = seqState.pdbResidues;

        if (seqState.input && seqState.input.errors.length === 0 && seqState.input.sequence && pdbRes.length > 0) {
            try {
                seqState.analysis = analyzeConsistency(seqState.input.sequence, pdbRes);
            } catch (err) {
                seqState.analysis = { status: 'error', notes: [err.message || String(err)], failed: true };
            }
        }
        buildSequenceInfo();
        renderSequenceBadge();
        renderConsistencyPanel();
        updateRequirementStatus();
    }

    function buildSequenceInfo() {
        const pdbRes = seqState.pdbResidues;
        const input = seqState.input;
        const a = seqState.analysis;
        let info = null;
        if (input && input.sequence && input.errors.length === 0) {
            const seq = input.sequence;
            info = {
                source: 'input',
                sequence: seq,
                residues: seq.split('').map((aa, i) => {
                    const j = a && !a.failed ? a.seqToPdb[i] : -1;
                    const r = j >= 0 ? pdbRes[j] : null;
                    return {
                        pos: i + 1, aa,
                        pdbResSeq: r ? r.resSeq : null,
                        pdbResName: r ? r.resName : null,
                        mismatch: r ? r.aa !== aa : false
                    };
                }),
                consistency: a
            };
        } else if (pdbRes.length > 0) {
            info = {
                source: 'pdb',
                sequence: pdbRes.map(r => r.aa).join(''),
                residues: pdbRes.map((r, i) => ({
                    pos: i + 1, aa: r.aa, pdbResSeq: r.resSeq, pdbResName: r.resName, mismatch: false
                })),
                consistency: null
            };
        }
        seqState.info = info;
        if (global.assignState) global.assignState.sequenceInfo = info;
    }

    // -------------------------------------------------------------------------
    // Rendering
    // -------------------------------------------------------------------------

    function setBadge(id, text, cls) {
        const el = document.getElementById(id);
        if (!el) return;
        el.innerText = text;
        el.className = 'slot-badge' + (cls ? ' ' + cls : '');
    }

    function renderSequenceBadge() {
        const input = seqState.input;
        const meta = document.getElementById('meta_sequence');
        if (!input) {
            setBadge('badge_sequence', 'From PDB', seqState.pdbResidues.length > 0 ? 'loaded' : '');
            return;
        }
        if (input.errors.length > 0 || !input.sequence) {
            setBadge('badge_sequence', 'Invalid', 'error');
        } else {
            const st = seqState.analysis ? seqState.analysis.status : null;
            setBadge('badge_sequence', `${input.sequence.length} aa`,
                st === 'error' ? 'error' : (st === 'warning' ? 'working' : (st === 'ok' ? 'calibrated' : 'loaded')));
        }
        if (meta) {
            meta.innerText = `Input: ${input.sequence.length} residues (${input.format}` +
                (input.header ? `: ${input.header.slice(0, 60)}` : '') + ').';
        }
    }

    function esc(s) {
        return String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
    }

    function fmtRange(a, b) { return a === b ? String(a) : `${a}–${b}`; }

    function renderConsistencyPanel() {
        const panel = document.getElementById('sequence_consistency_panel');
        const summary = document.getElementById('sequence_consistency_summary');
        const details = document.getElementById('sequence_alignment_details');
        const view = document.getElementById('sequence_alignment_view');
        if (!panel || !summary) return;

        const input = seqState.input;
        const pdbRes = seqState.pdbResidues;
        const a = seqState.analysis;
        if (!input && pdbRes.length === 0) { panel.style.display = 'none'; return; }
        panel.style.display = 'block';
        const items = [];
        const color = { ok: '#15803d', warning: '#b45309', error: '#b91c1c' };

        if (input) {
            for (const e of input.errors) items.push(`<li style="color:${color.error}">${esc(e)}</li>`);
            for (const w of input.warnings) items.push(`<li style="color:${color.warning}">${esc(w)}</li>`);
        }
        if (pdbRes.length > 0) {
            items.push(`<li>PDB (${esc(seqState.pdbFileName)}): ${pdbRes.length} residues, numbered ` +
                `${pdbRes[0].resSeq}–${pdbRes[pdbRes.length - 1].resSeq}.</li>`);
        }

        let headline = '';
        if (!input) {
            const gaps = pdbNumberingGaps(pdbRes);
            if (gaps.length > 0) {
                headline = `<span style="color:${color.warning}">Using the PDB sequence, but the PDB numbering skips residues ` +
                    gaps.map(g => `${fmtRange(g.from, g.to)} (${g.count})`).join(', ') +
                    '. Paste the full sequence so missing residues are included in the assignment.</span>';
            } else {
                headline = `<span style="color:${color.ok}">Using the sequence from the PDB (no numbering gaps). ` +
                    'If the termini are truncated, paste the full sequence.</span>';
            }
            if (details) details.style.display = 'none';
        } else if (input.errors.length > 0 || !input.sequence) {
            headline = `<span style="color:${color.error}">The input sequence is invalid and is not used.</span>`;
            if (details) details.style.display = 'none';
        } else if (pdbRes.length === 0) {
            headline = `Input sequence: ${input.sequence.length} residues. Load a PDB file to check consistency.`;
            if (details) details.style.display = 'none';
        } else if (a && a.failed) {
            headline = `<span style="color:${color.error}">${esc(a.notes.join(' '))}</span>`;
            if (details) details.style.display = 'none';
        } else if (a) {
            const label = { ok: 'Consistent', warning: 'Consistent with differences', error: 'Inconsistent' }[a.status];
            headline = `<span style="color:${color[a.status]}">${label}: ${a.aligned} of ${a.pdbLength} PDB residues aligned ` +
                `to the ${a.seqLength}-residue input sequence, ${(a.identity * 100).toFixed(1)}% identical.</span>`;
            for (const n of a.notes) items.push(`<li style="color:${color.error}">${esc(n)}</li>`);

            if (a.mismatches.length > 0) {
                const list = a.mismatches.slice(0, 20).map(mm =>
                    `seq ${mm.pos} ${mm.seqAA} ↔ PDB ${mm.pdbResSeq} ${mm.pdbResName}`).join('; ');
                items.push(`<li style="color:${color.warning}">${a.mismatches.length} mismatch(es): ${esc(list)}` +
                    (a.mismatches.length > 20 ? ' ...' : '') + '</li>');
            }
            if (a.missingInPdb.length > 0) {
                const list = a.missingInPdb.map(g => `${g.where} ${fmtRange(g.from, g.to)} (${g.residues.length > 12 ? g.residues.slice(0, 12) + '…' : g.residues})`).join('; ');
                const total = a.missingInPdb.reduce((s, g) => s + g.count, 0);
                items.push(`<li style="color:${color.warning}">${total} sequence residue(s) not in the PDB ` +
                    `(no predicted shifts): ${esc(list)}</li>`);
            }
            if (a.extraInPdb.length > 0) {
                const list = a.extraInPdb.map(g => `${g.where} PDB ${fmtRange(g.fromResSeq, g.toResSeq)} (${g.residues})`).join('; ');
                items.push(`<li style="color:${color.warning}">PDB residue(s) not in the input sequence: ${esc(list)}</li>`);
            }
            if (a.offsets.length === 1) {
                const off = a.offsets[0].offset;
                items.push(off === 0
                    ? '<li>Numbering: PDB residue numbers match sequence positions.</li>'
                    : `<li>Numbering: PDB residue number = sequence position ${off > 0 ? '+' : '−'} ${Math.abs(off)}.</li>`);
            } else if (a.offsets.length > 1) {
                items.push(`<li style="color:${color.warning}">Numbering: PDB residue numbers are not a constant offset from ` +
                    `sequence positions (offsets: ${a.offsets.map(o => `${o.offset >= 0 ? '+' : ''}${o.offset} ×${o.count}`).join(', ')}).</li>`);
            }
            if (a.status === 'ok') items.push(`<li style="color:${color.ok}">The input sequence and PDB are identical.</li>`);
            if (details && view) {
                details.style.display = 'block';
                view.innerHTML = renderAlignment(input.sequence, a, pdbRes);
            }
        }
        summary.innerHTML = `<div style="font-weight:bold; margin-bottom:4px;">${headline}</div>` +
            (items.length > 0 ? `<ul style="margin: 0; padding-left: 20px;">${items.join('')}</ul>` : '');
    }

    function renderAlignment(seq, a, pdbRes) {
        const rowSeq = [], rowMid = [], rowPdb = [], colSeqPos = [], colPdbNum = [];
        for (const [i, j] of a.pairs) {
            const s = i >= 0 ? seq[i] : '-';
            const p = j >= 0 ? a.pdbSeq[j] : '-';
            let cls = '';
            if (i >= 0 && j >= 0) cls = s === p ? '' : 'mm';
            else cls = 'gap';
            rowSeq.push([s, cls]);
            rowPdb.push([p, cls]);
            rowMid.push([i >= 0 && j >= 0 ? (s === p ? '|' : '.') : ' ', '']);
            colSeqPos.push(i >= 0 ? i + 1 : null);
            colPdbNum.push(j >= 0 ? pdbRes[j].resSeq : null);
        }
        const style = {
            mm: 'background:#fecaca;color:#991b1b;font-weight:bold;',
            gap: 'background:#fef3c7;color:#92400e;'
        };
        const fmtRow = (row, a0, a1) => row.slice(a0, a1).map(([c, cls]) =>
            cls ? `<span style="${style[cls]}">${c}</span>` : c).join('');
        const firstNum = (arr, a0, a1) => { for (let k = a0; k < a1; k++) if (arr[k] !== null) return arr[k]; return ''; };
        const pad = (s, w) => String(s).padStart(w, ' ');
        const W = 60;
        const blocks = [];
        for (let k = 0; k < rowSeq.length; k += W) {
            const e = Math.min(k + W, rowSeq.length);
            blocks.push(
                `Seq ${pad(firstNum(colSeqPos, k, e), 5)} ${fmtRow(rowSeq, k, e)}\n` +
                `          ${fmtRow(rowMid, k, e)}\n` +
                `PDB ${pad(firstNum(colPdbNum, k, e), 5)} ${fmtRow(rowPdb, k, e)}`);
        }
        return blocks.join('\n\n') +
            '\n\n<span style="color:#475569;">| identical   . mismatch   ' +
            `<span style="${style.gap}">-</span> gap (residue missing in one of the two)   ` +
            'Numbers: sequence position / PDB residue number of the first residue in each row</span>';
    }

    // -------------------------------------------------------------------------
    // Requirement status for automatic assignment
    // -------------------------------------------------------------------------

    function checkAssignmentStructureInputs() {
        const errors = [];
        const warnings = [];
        const pred = global.getPredictedShifts ? global.getPredictedShifts() : null;
        if (seqState.pdbResidues.length === 0) errors.push('Load a PDB file');
        else if (!pred) errors.push('Run PPM to predict chemical shifts');
        const input = seqState.input;
        if (input && (input.errors.length > 0 || !input.sequence)) errors.push('Fix or clear the input sequence');
        const a = seqState.analysis;
        if (a && a.status === 'error') errors.push('Input sequence does not match the PDB');
        if (a && a.status === 'warning') warnings.push('Sequence differs from the PDB (see consistency report)');
        if (!input && seqState.pdbResidues.length > 0 && pdbNumberingGaps(seqState.pdbResidues).length > 0) {
            warnings.push('PDB has missing residues; consider pasting the full sequence');
        }
        return { ok: errors.length === 0, errors, warnings };
    }

    function updateRequirementStatus() {
        const r = checkAssignmentStructureInputs();
        if (!r.ok) {
            setBadge('structure_requirement_status', 'Required: ' + r.errors[0], 'error');
        } else if (r.warnings.length > 0) {
            setBadge('structure_requirement_status', 'Ready (with warnings)', 'working');
        } else {
            setBadge('structure_requirement_status', 'Ready', 'calibrated');
        }
        const el = document.getElementById('structure_requirement_status');
        if (el) el.title = r.errors.concat(r.warnings).join('\n');
    }

    /** Sequence for the assignment step, with PPM-predicted shifts merged in by PDB residue number. */
    function getAssignmentSequence() {
        const info = seqState.info;
        if (!info) return null;
        const pred = global.getPredictedShifts ? global.getPredictedShifts() : null;
        return Object.assign({}, info, {
            residues: info.residues.map(r => {
                const p = pred && r.pdbResSeq !== null && pred.byResidue ? pred.byResidue[r.pdbResSeq] : null;
                return Object.assign({}, r, { predicted: p ? p.atoms : null });
            })
        });
    }

    // -------------------------------------------------------------------------
    // Event binding
    // -------------------------------------------------------------------------

    function scheduleRefresh() {
        if (seqState.debounceTimer) clearTimeout(seqState.debounceTimer);
        seqState.debounceTimer = setTimeout(() => { seqState.debounceTimer = 0; refreshSequenceAnalysis(); }, 400);
    }

    async function loadSequenceFile(file) {
        if (!file) return;
        try {
            const text = await file.text();
            const textEl = document.getElementById('input_sequence');
            if (textEl) textEl.value = text.trim();
            refreshSequenceAnalysis();
        } catch (err) {
            setBadge('badge_sequence', 'Error', 'error');
        }
    }

    function clear_input_sequence() {
        const textEl = document.getElementById('input_sequence');
        if (textEl) textEl.value = '';
        const meta = document.getElementById('meta_sequence');
        if (meta) {
            meta.innerText = 'Paste or load the full sequence if the PDB has missing residues or truncated termini. ' +
                'One-letter, FASTA, or three-letter codes. Leave empty to use the sequence from the PDB.';
        }
        refreshSequenceAnalysis();
    }

    document.addEventListener('ppm-pdb-loaded', e => {
        const d = e.detail || {};
        seqState.pdbFileName = d.fileName || '';
        seqState.pdbResidues = extractPdbResidues(d.pdbText);
        refreshSequenceAnalysis();
    });
    document.addEventListener('ppm-prediction-ready', () => updateRequirementStatus());

    document.addEventListener('DOMContentLoaded', () => {
        const textEl = document.getElementById('input_sequence');
        if (textEl) textEl.addEventListener('input', scheduleRefresh);
        const fileEl = document.getElementById('file_sequence');
        if (fileEl) {
            fileEl.addEventListener('change', e => {
                if (e.target.files && e.target.files.length > 0) {
                    loadSequenceFile(e.target.files[0]);
                    e.target.value = '';
                }
            });
        }
        const box = document.getElementById('slot_sequence');
        if (box) {
            box.addEventListener('dragover', e => { e.preventDefault(); box.classList.add('drag-over'); });
            box.addEventListener('dragleave', () => box.classList.remove('drag-over'));
            box.addEventListener('drop', e => {
                e.preventDefault();
                box.classList.remove('drag-over');
                if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length > 0) {
                    loadSequenceFile(e.dataTransfer.files[0]);
                }
            });
        }
        if (global.assignState && global.assignState.sequenceInfo === undefined) global.assignState.sequenceInfo = null;
        updateRequirementStatus();
    });

    global.parseSequenceInput = parseSequenceInput;
    global.extractPdbResidues = extractPdbResidues;
    global.alignSequences = alignSequences;
    global.analyzeConsistency = analyzeConsistency;
    global.getAssignmentSequence = getAssignmentSequence;
    global.checkAssignmentStructureInputs = checkAssignmentStructureInputs;
    global.clear_input_sequence = clear_input_sequence;
})(window);
