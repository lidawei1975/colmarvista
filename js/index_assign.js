/**
 * index_assign.js
 *
 * Controller for COLMARvista Assign (index_assign.html):
 * - Step 1: 5 spectrum upload slots (2D HSQC, 3D HNCA, 3D HN(CO)CA, 3D HNCO, 3D HNCACO)
 * - Side-by-side synced 2D plots: Left = 2D HSQC, Right = Active 3D (1H, 15N) plane + optional HSQC overlay
 * - Step 2: 2D (DEEP Picker + Voigt v2) and 3D (pick_and_fit_3d) deconvolution (no FID processing)
 * - Automatic 1H and 15N calibration of all deconvolved 3D spectra relative to 2D HSQC
 * - Per-spectrum Save/Load peak lists (default filenames: hsqc_peaks.txt, hnca_peaks.txt, etc.)
 */

var mathTool = new ldwmath();

(function (global) {
    'use strict';

    const SLOT_DEFS = [
        { key: 'hsqc', label: '2D HSQC', kind: '2d' },
        { key: 'hnca', label: '3D HNCA', kind: '3d' },
        { key: 'hncoca', label: '3D HN(CO)CA', kind: '3d' },
        { key: 'hnco', label: '3D HNCO', kind: '3d' },
        { key: 'hncaco', label: '3D HNCACO', kind: '3d' }
    ];

    const SLOT_KEYS_3D = ['hnca', 'hncoca', 'hnco', 'hncaco'];

    const assignState = {
        datasets: {},
        active3dKey: null,
        plotHsqc: null,
        plot3d: null,
        contourWorker: null,
        wasm2dRunner: null,
        groundTruth: [],
        groundTruthFileName: '',
        groundTruthAppliedShift: { H: 0, N: 0, C: 0 },
        groundTruthCalibrationResult: null,
        groundTruthCCalibrationResult: null,
        predictedShifts: null, // PPM prediction from a PDB (set by assign_ppm.js)
        showGroundTruth: true,
        showPeakSymbols2D: true,
        showPeakSymbols3D: true,
        use3dMaxProjection: false,
        assignmentView: {
            visible: false,
            windowStart: 0,
            windowSize: 5,
            cDomain: null,
            cFullDomain: null,
            coDomain: null,
            coFullDomain: null,
			xDomains: {},
            showReconWeak: { hnca: true, hncoca: true },
            residues: []
        },
        isSyncingPlots: false,
        isDeconvolving: false,
        wasmMsgTimer: null,
        contourMsgTimer: null
    };

    for (const def of SLOT_DEFS) {
        assignState.datasets[def.key] = createEmptyDataset(def);
    }

    function createEmptyDataset(def) {
        if (def.kind === '2d') {
            return {
                key: def.key,
                label: def.label,
                kind: '2d',
                loaded: false,
                fileName: '',
                rawSpec: null,
                specHN: null,
                dimMap: null,
                pickedPeaksTab: '',
                fittedPeaksTab: '',
                peaks: [],
                status: 'Empty'
            };
        }
        return {
            key: def.key,
            label: def.label,
            kind: '3d',
            loaded: false,
            fileName: '',
            planes: [],
            dimMap: null,
            thirdDimCount: 0,
            currentSliceIndex: 0,
            currentPlane2D: null,
            maxProjPlane2D: null,
            cPpm: 0,
            fittedPeaksTab: '',
            peaks: [],
            weakPeaks: [],
            weakPeaksFromFit: false,
            appliedShift: { H: 0, N: 0 },
            calibrationResult: null,
            status: 'Empty'
        };
    }

    // -------------------------------------------------------------------------
    // Logging & UI Status Helpers
    // -------------------------------------------------------------------------

    function showDeconvLogWindow() {
        const area = document.getElementById('log_area_assign');
        const logEl = document.getElementById('log');
        const minBtn = document.getElementById('btn_minimize_log_assign');
        if (area) {
            area.style.display = 'block';
            if (logEl && logEl.style.display === 'none') {
                logEl.style.display = 'block';
                area.style.height = area.dataset.lastHeight || '260px';
                area.style.width = area.dataset.lastWidth || '480px';
                area.style.resize = 'both';
                if (minBtn) minBtn.innerText = '—';
            }
        }
    }

    function appendAssignLog(msg) {
        const area = document.getElementById('log_area_assign');
        if (area && area.style.display === 'none' && String(msg).includes('[error]')) {
            showDeconvLogWindow();
        }
        const logEl = document.getElementById('log');
        if (logEl) {
            logEl.value += String(msg) + '\n';
            logEl.scrollTop = logEl.scrollHeight;
        }
    }

    function setWasmMessage(text, autoClearMs = 10000) {
        const el = document.getElementById('webassembly_message');
        if (!el) return;
        if (assignState.wasmMsgTimer) {
            clearTimeout(assignState.wasmMsgTimer);
            assignState.wasmMsgTimer = null;
        }
        el.innerText = text || '';
        if (text) {
            const delay = autoClearMs > 0 ? autoClearMs : 10000;
            assignState.wasmMsgTimer = setTimeout(() => {
                el.innerText = '';
                assignState.wasmMsgTimer = null;
            }, delay);
        }
    }

    function setContourMessage(text, autoClearMs = 10000) {
        const el = document.getElementById('contour_message');
        if (!el) return;
        if (assignState.contourMsgTimer) {
            clearTimeout(assignState.contourMsgTimer);
            assignState.contourMsgTimer = null;
        }
        el.innerText = text || '';
        if (text) {
            const delay = autoClearMs > 0 ? autoClearMs : 10000;
            assignState.contourMsgTimer = setTimeout(() => {
                el.innerText = '';
                assignState.contourMsgTimer = null;
            }, delay);
        }
    }

    function setSlotBadge(key, text, badgeClass) {
        const badge = document.getElementById('badge_' + key);
        const box = document.getElementById('slot_' + key);
        if (badge) {
            badge.innerText = text;
            badge.className = 'slot-badge' + (badgeClass ? ' ' + badgeClass : '');
        }
        if (box) {
            box.classList.remove('loaded', 'calibrated');
            if (badgeClass === 'calibrated') box.classList.add('calibrated');
            else if (badgeClass === 'loaded' || badgeClass === 'deconvolved' || badgeClass === 'working') box.classList.add('loaded');
        }
    }

    function updateControlsAvailability() {
        let anyLoaded = false;
        let any3dLoaded = false;
        let any3dDeconvolved = false;
        const hsqcLoaded = assignState.datasets.hsqc.loaded;
        const hsqcDeconvolved = hsqcLoaded && assignState.datasets.hsqc.peaks.length > 0;

        for (const def of SLOT_DEFS) {
            const ds = assignState.datasets[def.key];
            if (ds.loaded) anyLoaded = true;
            const deconvBtn = document.getElementById('btn_deconv_' + def.key);
            if (deconvBtn) deconvBtn.disabled = !ds.loaded || assignState.isDeconvolving;
            const loadBtn = document.getElementById('btn_load_' + def.key);
            if (loadBtn) loadBtn.disabled = assignState.isDeconvolving;
            const savePeaksBtn = document.getElementById('btn_save_peaks_' + def.key);
            if (savePeaksBtn) savePeaksBtn.disabled = !(ds.peaks && ds.peaks.length > 0) || assignState.isDeconvolving;
            const loadPeaksBtn = document.getElementById('btn_load_peaks_' + def.key);
            if (loadPeaksBtn) loadPeaksBtn.disabled = assignState.isDeconvolving;
			if (def.key === 'hnca' || def.key === 'hncoca') {
				const loadWeakBtn = document.getElementById('btn_load_weak_peaks_' + def.key);
                if (loadWeakBtn) loadWeakBtn.disabled = assignState.isDeconvolving;
            }

            if (def.kind === '3d') {
                document.getElementById('check_second_pass_' + def.key).disabled = assignState.isDeconvolving;
                if (ds.loaded) any3dLoaded = true;
                if (ds.loaded && ds.peaks.length > 0) any3dDeconvolved = true;
                const tab = document.querySelector(`.tab-3d-btn[data-slot="${def.key}"]`);
                if (tab) {
                    tab.disabled = !ds.loaded;
                    tab.classList.toggle('active', assignState.active3dKey === def.key);
                }
            }
        }

        const allBtn = document.getElementById('btn_deconvolve_all');
        if (allBtn) allBtn.disabled = !anyLoaded || assignState.isDeconvolving;

        const hsqcHasPeaks = assignState.datasets.hsqc.peaks.length > 0;
        const any3dHasPeaks = SLOT_KEYS_3D.some(k => assignState.datasets[k].peaks.length > 0);
        const gtHasHN = (assignState.groundTruth || []).some(e => Number.isFinite(e.h_ppm) && Number.isFinite(e.n_ppm));
        const recalBtn = document.getElementById('btn_recalibrate_all');
        if (recalBtn) recalBtn.disabled = !(hsqcHasPeaks && (any3dHasPeaks || gtHasHN)) || assignState.isDeconvolving;

        const gtToggleBtn = document.getElementById('btn_toggle_ground_truth');
        if (gtToggleBtn) {
            gtToggleBtn.disabled = !(assignState.groundTruth && assignState.groundTruth.length > 0);
        }

        const anyCStripLoaded = ['hnca', 'hncoca', 'hncaco', 'hnco'].some(k => assignState.datasets[k].loaded);
        const has3dPeaksForStrip = ['hnca', 'hncoca', 'hncaco', 'hnco'].some(k => assignState.datasets[k].peaks.length > 0);
        const showAssignBtn = document.getElementById('btn_show_assignment');
        if (showAssignBtn) {
            showAssignBtn.disabled = !anyCStripLoaded || !(gtHasHN || hsqcHasPeaks || has3dPeaksForStrip) || assignState.isDeconvolving;
        }

        const mainArea = document.getElementById('main_plot_area');
        if (mainArea) {
            mainArea.style.display = (hsqcLoaded || any3dLoaded) ? 'block' : 'none';
        }
    }

    function hexToRgb(hex) {
        const result = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex || '#0000ff');
        return result
            ? [parseInt(result[1], 16) / 255, parseInt(result[2], 16) / 255, parseInt(result[3], 16) / 255, 1.0]
            : [0, 0, 1, 1.0];
    }

    function getContourParams(kind) {
        const suffix = kind === '3d' ? '_3d' : '_2d';
        const mulInput = document.getElementById('contour_start_multiplier' + suffix)
            || document.getElementById('contour_start_multiplier');
        const scaleInput = document.getElementById('contour_scale_factor' + suffix)
            || document.getElementById('contour_scale_factor');
        const mul = (mulInput && parseFloat(mulInput.value) > 0) ? parseFloat(mulInput.value) : 6.0;
        const scale = (scaleInput && parseFloat(scaleInput.value) > 1.0) ? parseFloat(scaleInput.value) : 1.4;
        return { mul, scale };
    }

    function calculateLevels(noise, kind = '2d', scaleOverride = null, count = 30) {
        const params = getContourParams(kind);
        const mul = params.mul;
        const scale = (typeof scaleOverride === 'number' && scaleOverride > 1.0) ? scaleOverride : params.scale;
        const levels = [];
        let cur = Math.max(noise, 1e-12) * mul;
        for (let i = 0; i < count; i++) {
            levels.push(cur);
            cur *= scale;
        }
        return levels;
    }

    function calculateNegativeLevels(noise, kind = '2d', scaleOverride = null, count = 30) {
        return calculateLevels(noise, kind, scaleOverride, count).map(v => -v);
    }

    function readFileAsBuffer(file) {
        return new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = e => resolve(e.target.result);
            reader.onerror = e => reject(e);
            reader.readAsArrayBuffer(file);
        });
    }

    function getAssignPlotMargins(fontSize = 24) {
        const scale = Math.max(0.5, fontSize / 24);
        return {
            top: Math.round(25 * scale),
            right: Math.round(35 * scale),
			bottom: Math.max(110, Math.round(125 * scale)),
			left: Math.max(145, Math.round(165 * scale))
        };
    }

    function getContentSize(id) {
        const el = document.getElementById(id);
        if (!el) return { width: 640, height: 640 };
        return {
            width: Math.max(200, el.clientWidth || 640),
            height: Math.max(200, el.clientHeight || 640)
        };
    }

    // -------------------------------------------------------------------------
    // File Loaders (2D HSQC + 3D FT3 / UCSF / FT2 Series)
    // -------------------------------------------------------------------------

    async function handleSlotFiles(slotKey, fileList) {
        const files = Array.from(fileList || []);
        if (files.length === 0) return;

        if (slotKey === 'hsqc') {
            await loadHsqcFile(files[0]);
        } else {
            await load3dSlotFiles(slotKey, files);
        }
    }

    async function loadHsqcFile(file) {
        const ds = assignState.datasets.hsqc;
        setSlotBadge('hsqc', 'Loading...', 'working');
        setWasmMessage('Loading 2D HSQC ' + file.name + '...');
        try {
            const buffer = await readFileAsBuffer(file);
            if (!buffer || buffer.byteLength < 16) {
                throw new Error('File is empty or too small.');
            }

            const headerBytes = new Uint8Array(buffer, 0, Math.min(8, buffer.byteLength));
            let magic = '';
            for (let i = 0; i < headerBytes.length; i++) magic += String.fromCharCode(headerBytes[i]);

            const lower = file.name.toLowerCase();
            const rawSpec = new spectrum();
            if (magic === 'UCSF NMR' || lower.endsWith('.ucsf')) {
                rawSpec.process_sparky_file(buffer, file.name, -1);
            } else if (lower.endsWith('.txt')) {
                const text = new TextDecoder().decode(buffer);
                rawSpec.process_topspin_file(text, file.name, 850.0);
            } else {
                rawSpec.process_ft_file(buffer, file.name, -1);
            }

            if (rawSpec.error || !rawSpec.raw_data || rawSpec.raw_data.length === 0) {
                throw new Error(rawSpec.error || 'Failed to parse 2D HSQC file.');
            }

            const norm = global.AssignCalibration.normalizeHsqcToHN(rawSpec);
            const posColor = (document.getElementById('color_hsqc_pos') || {}).value || '#ff8c00';
            const negColor = (document.getElementById('color_hsqc_neg') || {}).value || '#ff00ff';

            norm.specHN.spectrum_color = posColor;
            norm.specHN.spectrum_color_negative = negColor;
            norm.specHN.levels = calculateLevels(norm.specHN.noise_level, '2d');
            norm.specHN.negative_levels = calculateNegativeLevels(norm.specHN.noise_level, '2d');
            norm.specHN.cached_contour_pos = null;
            norm.specHN.cached_contour_neg = null;

            const hadPreloadedPeaks = !ds.loaded && ds.peaks && ds.peaks.length > 0;
            ds.loaded = true;
            ds.fileName = file.name;
            ds.rawSpec = rawSpec;
            ds.specHN = norm.specHN;
            ds.dimMap = norm.dimMap;
            if (!hadPreloadedPeaks) {
                ds.pickedPeaksTab = '';
                ds.fittedPeaksTab = '';
                ds.peaks = [];
                ds.status = 'Loaded';
            } else {
                ds.status = 'Loaded + Peaks';
            }

            const hMeta = global.AssignCalibration.getAxisMeta(norm.specHN, 'x');
            const nMeta = global.AssignCalibration.getAxisMeta(norm.specHN, 'y');
            const hEnd = hMeta.ppm_start + hMeta.ppm_step * hMeta.n;
            const nEnd = nMeta.ppm_start + nMeta.ppm_step * nMeta.n;

            document.getElementById('meta_hsqc').innerText =
                `${file.name} (${norm.specHN.n_direct}×${norm.specHN.n_indirect}, 1H: ${hMeta.ppm_start.toFixed(2)}..${hEnd.toFixed(2)}, 15N: ${nMeta.ppm_start.toFixed(2)}..${nEnd.toFixed(2)} ppm)` +
                (norm.transposed ? ' [transposed to 1H-15N]' : '');

            const sub = document.getElementById('hsqc_plot_subtitle');
            if (sub) sub.innerText = `${file.name} | Noise: ${norm.specHN.noise_level.toExponential(2)}`;

            setSlotBadge('hsqc', hadPreloadedPeaks ? `${ds.peaks.length} peaks` : 'Loaded', hadPreloadedPeaks ? 'deconvolved' : 'loaded');
            appendAssignLog(`[load] 2D HSQC loaded: ${file.name} (${norm.specHN.n_direct}x${norm.specHN.n_indirect})`);

            updateControlsAvailability();
            initOrUpdateHsqcPlot();
            requestHsqcContours();
            if (hadPreloadedPeaks) {
                run_auto_calibration_all(false);
            } else {
                refreshCalibrationSummaryTable();
                update_peaks_table_assign();
            }
            setWasmMessage('2D HSQC loaded.', 3000);
        } catch (err) {
            console.error(err);
            setSlotBadge('hsqc', 'Error', 'error');
            appendAssignLog(`[error] HSQC load failed: ${err.message}`);
            setWasmMessage('HSQC load failed: ' + err.message);
        }
    }

    async function load3dSlotFiles(slotKey, files) {
        const ds = assignState.datasets[slotKey];
        setSlotBadge(slotKey, 'Loading...', 'working');
        setWasmMessage(`Loading ${ds.label}...`);
        try {
            let planes = [];
            let fileName = files[0].name;

            if (files.length === 1) {
                const file = files[0];
                const buffer = await readFileAsBuffer(file);
                if (!buffer || buffer.byteLength < 16) {
                    throw new Error('File is empty or too small.');
                }
                const headerBytes = new Uint8Array(buffer, 0, Math.min(8, buffer.byteLength));
                let magic = '';
                for (let i = 0; i < headerBytes.length; i++) magic += String.fromCharCode(headerBytes[i]);

                if (magic === 'UCSF NMR' || file.name.toLowerCase().endsWith('.ucsf')) {
                    planes = await parseSparky3DBuffer(buffer, file.name);
                } else {
                    planes = await parseFt3Buffer(buffer, file.name);
                }
            } else {
                const sorted = files.slice().sort((a, b) => a.name.localeCompare(b.name));
                fileName = `${sorted.length} .ft2 planes (${sorted[0].name}..${sorted[sorted.length - 1].name})`;
                for (let i = 0; i < sorted.length; i++) {
                    const buf = await readFileAsBuffer(sorted[i]);
                    const s = new spectrum();
                    s.process_ft_file(buf, sorted[i].name, -1);
                    if (s.error) throw new Error(`${sorted[i].name}: ${s.error}`);
                    planes.push(s);
                }
            }

            if (!planes || planes.length === 0) {
                throw new Error('No 3D planes were parsed.');
            }

            const posColor = (document.getElementById('color_3d_pos') || {}).value || '#0000ff';
            const negColor = (document.getElementById('color_3d_neg') || {}).value || '#00cc44';
            const s0 = planes[0];
            const noise = Math.max(s0.noise_level || 1e-6, 1e-12);
            const levels = calculateLevels(noise, '3d');
            const negLevels = calculateNegativeLevels(noise, '3d');

            for (const p of planes) {
                p.spectrum_color = posColor;
                p.spectrum_color_negative = negColor;
                p.levels = levels.slice();
                p.negative_levels = negLevels.slice();
                p.visible = true;
            }

            const dimMap = global.AssignCalibration.detectSpectrumNuclei3D(s0, planes.length);
            const metaC = global.AssignCalibration.getAxisMeta(s0, dimMap.C, planes.length);
            const thirdDimCount = metaC.n;
            // Initial arbitrary location along 3rd dimension: midpoint slice
            const initialSlice = Math.floor(thirdDimCount / 2);

            const hadPreloadedPeaks = !ds.loaded && ds.peaks && ds.peaks.length > 0;
            const hadPreloadedWeak = !ds.loaded && ds.weakPeaks && ds.weakPeaks.length > 0;
            ds.loaded = true;
            ds.fileName = fileName;
            ds.planes = planes;
            ds.dimMap = dimMap;
            ds.thirdDimCount = thirdDimCount;
            ds.currentSliceIndex = initialSlice;
            ds.appliedShift = { H: 0, N: 0 };
            ds.calibrationResult = null;
            if (!hadPreloadedPeaks) {
                ds.fittedPeaksTab = '';
                ds.peaks = [];
            } else {
                resolveLoaded3DPeaksWithSpectrum(ds, ds.peaks);
            }
            if (!hadPreloadedWeak) {
                ds.weakPeaks = [];
                ds.weakPeaksFromFit = false;
            } else {
                resolveLoaded3DPeaksWithSpectrum(ds, ds.weakPeaks);
            }
            ds.status = (hadPreloadedPeaks || hadPreloadedWeak) ? 'Loaded + Peaks' : 'Loaded';

            const extracted = global.AssignCalibration.extract3DPlaneHN(planes, dimMap, initialSlice);
            ds.currentPlane2D = extracted.planeSpec;
            ds.maxProjPlane2D = null;
            ds.cPpm = extracted.cPpm;

            const metaEl = document.getElementById('meta_' + slotKey);
            if (metaEl) {
                metaEl.innerText = `${fileName} | Axes x:${dimMap.nuclei.x}, y:${dimMap.nuclei.y}, z:${dimMap.nuclei.z} | ${s0.n_direct}×${s0.n_indirect}×${planes.length}`;
            }

            setSlotBadge(slotKey, hadPreloadedPeaks ? `${ds.peaks.length} peaks` : 'Loaded', hadPreloadedPeaks ? 'deconvolved' : 'loaded');
            appendAssignLog(`[load] ${ds.label} loaded: ${fileName}, dimMap=${JSON.stringify(dimMap)}, initial 13C slice=${initialSlice + 1}/${thirdDimCount} (${ds.cPpm.toFixed(2)} ppm)`);

            if (!assignState.active3dKey) {
                assignState.active3dKey = slotKey;
            }
            updateControlsAvailability();
            select_active_3d_slot(assignState.active3dKey);
            if (hadPreloadedPeaks) {
                run_auto_calibration_all(false);
            } else {
                if ((slotKey === 'hnca' || slotKey === 'hncoca' || slotKey === 'hncaco' || slotKey === 'hnco') && assignState.groundTruth.length > 0) {
                    calibrateGroundTruthCVs3D();
                }
                refreshCalibrationSummaryTable();
                update_peaks_table_assign();
            }
            setWasmMessage(`${ds.label} loaded.`, 3000);
        } catch (err) {
            console.error(err);
            setSlotBadge(slotKey, 'Error', 'error');
            appendAssignLog(`[error] ${ds.label} load failed: ${err.message}`);
            setWasmMessage(`${ds.label} load failed: ${err.message}`);
        }
    }

    async function parseFt3Buffer(masterBuffer, fileName) {
        if (masterBuffer.byteLength < 2048) {
            throw new Error('File too small to be a valid .ft3 file.');
        }
        const header = new Float32Array(masterBuffer, 0, 512);
        const n_direct = header[99];
        const n_indirect = header[219];
        const data_types = [header[55], header[56], header[51], header[54]];
        const dimorder1 = header[24];
        const dimorder2 = header[25];
        const datatype_direct = data_types[dimorder1 - 1];
        const datatype_indirect = data_types[dimorder2 - 1];

        let parts = 1;
        if (datatype_direct === 0) parts++;
        if (datatype_indirect === 0) parts++;
        if (datatype_direct === 0 && datatype_indirect === 0) parts++;

        let n_indirect_loops = n_indirect;
        if (datatype_direct === 0 && datatype_indirect === 0) n_indirect_loops /= 2;

        const plane_float_count = n_indirect_loops * n_direct * parts;
        const plane_byte_size = plane_float_count * 4;
        if (!(plane_byte_size > 0)) {
            throw new Error('Invalid plane size in .ft3 header.');
        }

        const total_data_bytes = masterBuffer.byteLength - 2048;
        const header_plane_count = Math.round(header[15]);
        const num_planes = (Number.isFinite(header_plane_count) && header_plane_count > 0)
            ? header_plane_count
            : Math.floor(total_data_bytes / plane_byte_size);

        let data_start_offset = 2048;
        if (total_data_bytes - num_planes * plane_byte_size === 2048) {
            data_start_offset += 2048;
        }

        const headerUint8 = new Uint8Array(masterBuffer, 0, 2048);
        const isRealOnly = (datatype_direct !== 0 && datatype_indirect !== 0);
        const planes = [];
        let s0 = null;

        for (let i = 0; i < num_planes; i++) {
            const start_offset = data_start_offset + i * plane_byte_size;
            if (start_offset + plane_byte_size > masterBuffer.byteLength) break;
            const planeName = `plane_${String(i + 1).padStart(3, '0')}`;

            if (i === 0 || !isRealOnly || !s0) {
                const planeBuf = new ArrayBuffer(2048 + plane_byte_size);
                const dst = new Uint8Array(planeBuf);
                dst.set(headerUint8, 0);
                dst.set(new Uint8Array(masterBuffer, start_offset, plane_byte_size), 2048);

                const s = new spectrum();
                s.process_ft_file(planeBuf, planeName, -1);
                if (s.error) throw new Error(`${fileName}: ${s.error}`);
                if (isRealOnly) {
                    s.raw_data = new Float32Array(masterBuffer, start_offset, n_indirect_loops * n_direct);
                }
                planes.push(s);
                if (i === 0) s0 = s;
            } else {
                const s = clonePlaneFromTemplate(s0, masterBuffer, start_offset, planeName);
                planes.push(s);
            }
        }
        return planes;
    }

    function clonePlaneFromTemplate(s0, buffer, byteOffset, planeName) {
        const s = new spectrum();
        s.spectrum_format = s0.spectrum_format;
        s.spectrum_origin = -1;
        s.header = s0.header;
        s.dimorder1 = s0.dimorder1;
        s.dimorder2 = s0.dimorder2;
        s.dimorder3 = s0.dimorder3;
        s.dimorder4 = s0.dimorder4;
        s.n_direct = s0.n_direct;
        s.n_indirect = s0.n_indirect;
        s.n_indirect2 = s0.n_indirect2;
        s.data_types = s0.data_types;
        s.datatype_direct = s0.datatype_direct;
        s.datatype_indirect = s0.datatype_indirect;
        s.datatype_indirect2 = s0.datatype_indirect2;
        s.direct_ndx = s0.direct_ndx;
        s.indirect_ndx = s0.indirect_ndx;
        s.indirect_ndx2 = s0.indirect_ndx2;
        s.sw = s0.sw;
        s.frq = s0.frq;
        s.ref = s0.ref;
        s.sw1 = s0.sw1; s.sw2 = s0.sw2; s.sw3 = s0.sw3;
        s.frq1 = s0.frq1; s.frq2 = s0.frq2; s.frq3 = s0.frq3;
        s.ref1 = s0.ref1; s.ref2 = s0.ref2; s.ref3 = s0.ref3;
        s.x_ppm_start = s0.x_ppm_start; s.x_ppm_step = s0.x_ppm_step; s.x_ppm_width = s0.x_ppm_width; s.x_ppm_ref = s0.x_ppm_ref;
        s.y_ppm_start = s0.y_ppm_start; s.y_ppm_step = s0.y_ppm_step; s.y_ppm_width = s0.y_ppm_width; s.y_ppm_ref = s0.y_ppm_ref;
        s.z_ppm_start = s0.z_ppm_start; s.z_ppm_step = s0.z_ppm_step; s.z_ppm_width = s0.z_ppm_width; s.z_ppm_ref = s0.z_ppm_ref;
        s.nucleus_direct = s0.nucleus_direct;
        s.nucleus_indirect = s0.nucleus_indirect;
        s.nucleus_indirect2 = s0.nucleus_indirect2;
        s.filename = planeName;
        s.raw_data = new Float32Array(buffer, byteOffset, s0.n_direct * s0.n_indirect);
        s.process_spectrum_common_task();
        return s;
    }

    async function parseSparky3DBuffer(buffer, fileName) {
        if (buffer.byteLength < 564) throw new Error('File too small for UCSF Sparky 3D.');
        const dataView = new DataView(buffer);
        const naxis = dataView.getUint8(10);
        const ncomponents = dataView.getUint8(11);
        if (naxis !== 3) throw new Error(`Expected 3D Sparky file, got naxis=${naxis}.`);
        if (ncomponents !== 1 && ncomponents !== 2) throw new Error(`Unsupported Sparky ncomponents=${ncomponents}.`);

        const axes = [];
        for (let i = 0; i < 3; i++) {
            const pos = 180 + i * 128;
            let nuc = '';
            for (let j = 0; j < 6; j++) {
                const c = dataView.getUint8(pos + j);
                if (c === 0) break;
                nuc += String.fromCharCode(c);
            }
            axes.push({
                nucleus: nuc.trim(),
                npoints: dataView.getInt32(pos + 8, false),
                block_size: dataView.getInt32(pos + 16, false),
                spectrometer_freq: dataView.getFloat32(pos + 20, false),
                spectral_width: dataView.getFloat32(pos + 24, false),
                center_ppm: dataView.getFloat32(pos + 28, false)
            });
        }

        const N1 = axes[0].npoints, B1 = axes[0].block_size;
        const N2 = axes[1].npoints, B2 = axes[1].block_size;
        const N3 = axes[2].npoints, B3 = axes[2].block_size;
        if (N1 <= 0 || N2 <= 0 || N3 <= 0 || B1 <= 0 || B2 <= 0 || B3 <= 0) {
            throw new Error('Invalid axis dimensions in Sparky 3D file.');
        }

        const sw_ppm1 = axes[0].spectral_width / axes[0].spectrometer_freq;
        const z_ppm_start = axes[0].center_ppm + sw_ppm1 / 2.0;
        const z_ppm_step = -(sw_ppm1 / N1);

        const sw_ppm2 = axes[1].spectral_width / axes[1].spectrometer_freq;
        const y_ppm_start = axes[1].center_ppm + sw_ppm2 / 2.0;
        const y_ppm_step = -(sw_ppm2 / N2);

        const sw_ppm3 = axes[2].spectral_width / axes[2].spectrometer_freq;
        const x_ppm_start = axes[2].center_ppm + sw_ppm3 / 2.0;
        const x_ppm_step = -(sw_ppm3 / N3);

        const planes = [];
        for (let p = 0; p < N1; p++) {
            const s = new spectrum();
            s.spectrum_format = 'ucsf';
            s.n_direct = N3;
            s.n_indirect = N2;
            s.n_indirect2 = N1;
            s.filename = `${fileName}_plane_${String(p + 1).padStart(3, '0')}`;
            s.raw_data = new Float32Array(N2 * N3);
            if (ncomponents === 2) s.raw_data_ri = new Float32Array(N2 * N3);

            s.x_ppm_start = x_ppm_start; s.x_ppm_step = x_ppm_step; s.x_ppm_width = sw_ppm3;
            s.frq1 = axes[2].spectrometer_freq; s.sw1 = axes[2].spectral_width;
            s.y_ppm_start = y_ppm_start; s.y_ppm_step = y_ppm_step; s.y_ppm_width = sw_ppm2;
            s.frq2 = axes[1].spectrometer_freq; s.sw2 = axes[1].spectral_width;
            s.z_ppm_start = z_ppm_start; s.z_ppm_step = z_ppm_step; s.z_ppm_width = sw_ppm1;
            s.frq3 = axes[0].spectrometer_freq; s.sw3 = axes[0].spectral_width;

            s.nucleus_direct = global.AssignCalibration.normalizeNucleusLabel(axes[2].nucleus);
            s.nucleus_indirect = global.AssignCalibration.normalizeNucleusLabel(axes[1].nucleus);
            s.nucleus_indirect2 = global.AssignCalibration.normalizeNucleusLabel(axes[0].nucleus);

            s.header = new Float32Array(512);
            s.header[99] = N3; s.header[219] = N2; s.header[15] = N1;
            s.header[24] = 2; s.header[25] = 1; s.header[26] = 3;
            s.header[56] = (ncomponents === 2) ? 0 : 1;
            s.header[55] = 1; s.header[51] = 1;
            s.header[119] = axes[2].spectrometer_freq; s.header[100] = axes[2].spectral_width;
            s.header[66] = axes[2].center_ppm;
            s.header[101] = (x_ppm_start - sw_ppm3 - x_ppm_step) * axes[2].spectrometer_freq;
            s.header[218] = axes[1].spectrometer_freq; s.header[229] = axes[1].spectral_width;
            s.header[67] = axes[1].center_ppm;
            s.header[249] = (y_ppm_start - sw_ppm2 - y_ppm_step) * axes[1].spectrometer_freq;
            s.header[10] = axes[0].spectrometer_freq; s.header[11] = axes[0].spectral_width;
            s.header[68] = axes[0].center_ppm;
            s.header[12] = (z_ppm_start - sw_ppm1 - z_ppm_step) * axes[0].spectrometer_freq;

            const hdrBytes = new Uint8Array(s.header.buffer, s.header.byteOffset, 2048);
            const setLbl = (word, str) => {
                if (!str) return;
                hdrBytes.set(new TextEncoder().encode(str.slice(0, 8)), word * 4);
            };
            setLbl(16, axes[2].nucleus);
            setLbl(18, axes[1].nucleus);
            setLbl(20, axes[0].nucleus);
            planes.push(s);
        }

        const num_b1 = Math.ceil(N1 / B1);
        const num_b2 = Math.ceil(N2 / B2);
        const num_b3 = Math.ceil(N3 / B3);
        const block_byte_size = B1 * B2 * B3 * ncomponents * 4;
        let offset = 564;

        for (let b1 = 0; b1 < num_b1; b1++) {
            for (let b2 = 0; b2 < num_b2; b2++) {
                for (let b3 = 0; b3 < num_b3; b3++) {
                    if (offset + block_byte_size > buffer.byteLength) break;
                    for (let z = 0; z < B1; z++) {
                        const w1 = b1 * B1 + z;
                        if (w1 >= N1) continue;
                        const s = planes[w1];
                        for (let y = 0; y < B2; y++) {
                            const w2 = b2 * B2 + y;
                            if (w2 >= N2) continue;
                            for (let x = 0; x < B3; x++) {
                                const w3 = b3 * B3 + x;
                                if (w3 >= N3) continue;
                                const pos = offset + (((z * B2 + y) * B3 + x) * ncomponents) * 4;
                                s.raw_data[w2 * N3 + w3] = dataView.getFloat32(pos, false);
                                if (ncomponents === 2) {
                                    s.raw_data_ri[w2 * N3 + w3] = dataView.getFloat32(pos + 4, false);
                                }
                            }
                        }
                    }
                    offset += block_byte_size;
                }
            }
        }

        for (let p = 0; p < planes.length; p++) {
            if (p % 4 === 0) await new Promise(r => setTimeout(r, 0));
            planes[p].process_spectrum_common_task();
        }
        return planes;
    }

    // -------------------------------------------------------------------------
    // Side-by-Side Synced 2D Plots & Contours
    // -------------------------------------------------------------------------

    function initPlotInstance(containerId, canvasId, svgId, inforId, spec) {
        const cr = getContentSize(containerId);
		const fontSize = 28;
        const margins = getAssignPlotMargins(fontSize);
        const plotW = Math.max(0, cr.width - margins.left - margins.right);
        const plotH = Math.max(0, cr.height - margins.top - margins.bottom);

        const svgEl = document.getElementById(svgId);
        svgEl.setAttribute('width', cr.width);
        svgEl.setAttribute('height', cr.height);
        svgEl.replaceChildren();

        const canvasEl = document.getElementById(canvasId);
        canvasEl.style.position = 'absolute';
        canvasEl.style.left = margins.left + 'px';
        canvasEl.style.top = margins.top + 'px';
        canvasEl.setAttribute('width', plotW);
        canvasEl.setAttribute('height', plotH);

        const plot = new plotit({
            WIDTH: cr.width,
            HEIGHT: cr.height,
            MARGINS: margins,
            fontsize: fontSize,
            x_ppm_start: spec.x_ppm_start,
            x_ppm_step: spec.x_ppm_step,
            n_direct: spec.n_direct,
            y_ppm_start: spec.y_ppm_start,
            y_ppm_step: spec.y_ppm_step,
            n_indirect: spec.n_indirect,
            drawto: '#' + svgId,
            drawto_legend: 'none',
            drawto_peak: '#' + svgId,
            drawto_contour: canvasId,
            drawto_infor: inforId,
            size: [cr.width, cr.height],
            PointData: [],
            inter_window_channel: null,
            xlabel: '1H (ppm)',
            ylabel: '15N (ppm)',
            on_sync_views: handleSyncedPlotChange,
            b_show_cross_section: false
        });
        plot.xscale_orig = plot.xscale.slice();
        plot.yscale_orig = plot.yscale.slice();
        plot.draw();
        if (typeof plot.draw_center_lines === 'function') plot.draw_center_lines();
        if (typeof plot.allow_right_click === 'function') plot.allow_right_click(false);
        return plot;
    }

	function resizeAssignmentPlots() {
		const sourcePlot = assignState.plotHsqc || assignState.plot3d;
		const xDomain = sourcePlot && sourcePlot.xRange ? sourcePlot.xRange.domain().slice() : null;
		const yDomain = sourcePlot && sourcePlot.yRange ? sourcePlot.yRange.domain().slice() : null;

		initOrUpdateHsqcPlot();
		initOrUpdate3dPlot();
		if (xDomain && yDomain) {
			syncDomainToPlot(assignState.plotHsqc, xDomain, yDomain);
			syncDomainToPlot(assignState.plot3d, xDomain, yDomain);
		}
		renderHsqcPlot();
		render3dPlanePlot();
	}

    function initOrUpdateHsqcPlot() {
        const hsqc = assignState.datasets.hsqc;
        if (!hsqc.loaded || !hsqc.specHN) return;
        assignState.plotHsqc = initPlotInstance(
            'vis_parent_hsqc', 'canvas_hsqc', 'visualization_hsqc', 'infor_hsqc', hsqc.specHN
        );
        if (assignState.plot3d && assignState.plot3d.xRange && assignState.plot3d.yRange) {
            syncDomainToPlot(assignState.plotHsqc, assignState.plot3d.xRange.domain(), assignState.plot3d.yRange.domain());
        }
        renderHsqcPlot();
    }

    function initOrUpdate3dPlot() {
        const ds = assignState.active3dKey ? assignState.datasets[assignState.active3dKey] : null;
        if (!ds || !ds.loaded) return;
        const spec = getActive3dDisplaySpec(ds);
        if (!spec) return;
        assignState.plot3d = initPlotInstance(
            'vis_parent_3d', 'canvas_3d_plane', 'visualization_3d_plane', 'infor_3d_plane', spec
        );
        if (assignState.plotHsqc && assignState.plotHsqc.xRange && assignState.plotHsqc.yRange) {
            syncDomainToPlot(assignState.plot3d, assignState.plotHsqc.xRange.domain(), assignState.plotHsqc.yRange.domain());
        }
        render3dPlanePlot();
    }

    function syncDomainToPlot(targetPlot, xDom, yDom) {
        if (!targetPlot || !targetPlot.xRange || !targetPlot.yRange) return;
        if (Array.isArray(xDom)) {
            targetPlot.xscale = [xDom[0], xDom[1]];
            targetPlot.xRange.domain(targetPlot.xscale);
        }
        if (Array.isArray(yDom)) {
            targetPlot.yscale = [yDom[0], yDom[1]];
            targetPlot.yRange.domain(targetPlot.yscale);
        }
        if (typeof targetPlot.reset_axis === 'function') targetPlot.reset_axis();
        if (targetPlot.$xAxis_svg && targetPlot.xAxis) targetPlot.$xAxis_svg.call(targetPlot.xAxis);
        if (targetPlot.$yAxis_svg && targetPlot.yAxis) targetPlot.$yAxis_svg.call(targetPlot.yAxis);
        if (targetPlot.contour_plot) {
            const xd = targetPlot.xRange.domain();
            const yd = targetPlot.yRange.domain();
            targetPlot.contour_plot.setCamera_ppm(xd[0], xd[1], yd[0], yd[1]);
            targetPlot.contour_plot.drawScene();
        }
        if (typeof targetPlot.draw_extra_peaks === 'function') {
            targetPlot.draw_extra_peaks();
        }
        if (targetPlot === assignState.plotHsqc) {
            drawGroundTruthLabelsOnHsqc();
        }
    }

    function handleSyncedPlotChange(sourcePlot) {
        if (assignState.isSyncingPlots) return;
        assignState.isSyncingPlots = true;
        try {
            if (typeof sourcePlot.draw_extra_peaks === 'function') {
                sourcePlot.draw_extra_peaks();
            }
            if (sourcePlot === assignState.plotHsqc) {
                drawGroundTruthLabelsOnHsqc();
            }
            const xDom = sourcePlot.xRange.domain();
            const yDom = sourcePlot.yRange.domain();
            if (sourcePlot === assignState.plotHsqc && assignState.plot3d) {
                syncDomainToPlot(assignState.plot3d, xDom, yDom);
            } else if (sourcePlot === assignState.plot3d && assignState.plotHsqc) {
                syncDomainToPlot(assignState.plotHsqc, xDom, yDom);
            }
        } finally {
            assignState.isSyncingPlots = false;
        }
    }

    function renderSpectraToPlot(plot, spectraList, drawOrderOverride) {
        if (!plot || !plot.contour_plot) return;
        const pointsPos = [], pointsNeg = [];
        const lenPos = [], polyPos = [], lenNeg = [], polyNeg = [];
        const colorPos = [], colorNeg = [];
        const lbsPos = [], lbsNeg = [];
        const startPos = [], startNeg = [];
        const infoList = [], orderList = [];
        let totalPoints = 0;

        for (let i = 0; i < spectraList.length; i++) {
            const spec = spectraList[i];
            let pPos = spec.cached_contour_pos ? spec.cached_contour_pos.points : new Float32Array(0);
            if (!(pPos instanceof Float32Array)) pPos = new Float32Array(pPos);
            let pNeg = spec.cached_contour_neg ? spec.cached_contour_neg.points : new Float32Array(0);
            if (!(pNeg instanceof Float32Array)) pNeg = new Float32Array(pNeg);

            pointsPos.push(pPos);
            pointsNeg.push(pNeg);
            lenPos.push(spec.cached_contour_pos ? spec.cached_contour_pos.levels_length : []);
            polyPos.push(spec.cached_contour_pos ? spec.cached_contour_pos.polygon_length : []);
            lenNeg.push(spec.cached_contour_neg ? spec.cached_contour_neg.levels_length : []);
            polyNeg.push(spec.cached_contour_neg ? spec.cached_contour_neg.polygon_length : []);

            colorPos.push(hexToRgb(spec.spectrum_color));
            colorNeg.push(hexToRgb(spec.spectrum_color_negative || '#000000'));
            lbsPos.push(0);
            lbsNeg.push(0);

            startPos.push(totalPoints);
            totalPoints += pPos.length;
            startNeg.push(totalPoints);
            totalPoints += pNeg.length;

            infoList.push({
                x_ppm_start: spec.x_ppm_start,
                x_ppm_step: spec.x_ppm_step,
                y_ppm_start: spec.y_ppm_start,
                y_ppm_step: spec.y_ppm_step,
                x_ppm_ref: 0,
                y_ppm_ref: 0
            });
            orderList.push(i);
        }

        const combined = new Float32Array(totalPoints);
        let offset = 0;
        for (let i = 0; i < spectraList.length; i++) {
            combined.set(pointsPos[i], offset);
            offset += pointsPos[i].length;
            combined.set(pointsNeg[i], offset);
            offset += pointsNeg[i].length;
        }

        if (typeof plot.set_spectra === 'function') plot.set_spectra(spectraList);
        plot.contour_plot.spectral_order = (Array.isArray(drawOrderOverride) && drawOrderOverride.length === spectraList.length)
            ? drawOrderOverride
            : orderList;
        plot.contour_plot.set_data(
            infoList, combined,
            startPos, polyPos, lenPos, colorPos, lbsPos,
            startNeg, polyNeg, lenNeg, colorNeg, lbsNeg
        );

        const xd = plot.xRange.domain();
        const yd = plot.yRange.domain();
        plot.contour_plot.setCamera_ppm(xd[0], xd[1], yd[0], yd[1]);
        if (plot.contour_plot.gl) {
            plot.contour_plot.gl.clear(plot.contour_plot.gl.COLOR_BUFFER_BIT);
        }
        plot.contour_plot.drawScene();
    }

    function requestContourJob(spec, sign, spectrumType, sliceIndex) {
        if (!assignState.contourWorker || !spec) return;
        assignState.contourWorker.postMessage({
            response_value: spec.raw_data,
            spectrum: {
                levels: sign === 0 ? spec.levels : spec.negative_levels,
                n_direct: spec.n_direct,
                n_indirect: spec.n_indirect,
                contour_sign: sign,
                spectrum_type: spectrumType,
                spectrum_index: sliceIndex,
                spectrum_origin: -1
            }
        });
    }

    function requestHsqcContours() {
        const hsqc = assignState.datasets.hsqc;
        if (!hsqc.loaded || !hsqc.specHN) return;
        setContourMessage('Calculating HSQC contours...', 8000);
        requestContourJob(hsqc.specHN, 0, 'hsqc', 0);
        requestContourJob(hsqc.specHN, 1, 'hsqc', 0);
    }

    function getActive3dDisplaySpec(ds) {
        if (!ds || !ds.loaded) return null;
        if (assignState.use3dMaxProjection) {
            if (!ds.maxProjPlane2D) {
                const proj = global.AssignCalibration.extract3DMaxProjectionHN(ds.planes, ds.dimMap);
                if (proj) {
                    const posColor = (document.getElementById('color_3d_pos') || {}).value || '#0000ff';
                    const negColor = (document.getElementById('color_3d_neg') || {}).value || '#00cc44';
                    proj.spectrum_color = posColor;
                    proj.spectrum_color_negative = negColor;
                    proj.levels = calculateLevels(proj.noise_level, '3d');
                    proj.negative_levels = calculateNegativeLevels(proj.noise_level, '3d');
                    ds.maxProjPlane2D = proj;
                }
            }
            return ds.maxProjPlane2D || ds.currentPlane2D;
        }
        return ds.currentPlane2D;
    }

    function requestActive3dContours() {
        const ds = assignState.active3dKey ? assignState.datasets[assignState.active3dKey] : null;
        if (!ds || !ds.loaded) return;
        const spec = getActive3dDisplaySpec(ds);
        if (!spec) return;
        const sliceIdx = assignState.use3dMaxProjection ? -1 : ds.currentSliceIndex;
        const modeDesc = assignState.use3dMaxProjection ? '2D maximal projection' : '(1H, 15N) plane';
        setContourMessage(`Calculating ${ds.label} ${modeDesc} contours...`, 10000);
        requestContourJob(spec, 0, '3d_' + ds.key, sliceIdx);
        requestContourJob(spec, 1, '3d_' + ds.key, sliceIdx);
    }

    function handleContourWorkerMessage(e) {
        if (e.data && e.data.message) {
            setContourMessage(e.data.message, 10000);
            return;
        }
        if (!e.data || !e.data.points) return;

        const stype = e.data.spectrum_type || '';
        if (stype === 'hsqc') {
            const spec = assignState.datasets.hsqc.specHN;
            if (!spec) return;
            if (e.data.contour_sign === 0) spec.cached_contour_pos = e.data;
            else spec.cached_contour_neg = e.data;
            renderHsqcPlot();
            if (assignState.plot3d && document.getElementById('check_overlay_hsqc_on_3d')?.checked) {
                render3dPlanePlot();
            }
            setContourMessage('');
        } else if (stype.startsWith('3d_')) {
            const key = stype.slice(3);
            const ds = assignState.datasets[key];
            if (!ds) return;
            const targetSpec = (e.data.spectrum_index === -1) ? ds.maxProjPlane2D : ds.currentPlane2D;
            if (!targetSpec) return;
            if (e.data.spectrum_index !== -1 && e.data.spectrum_index !== ds.currentSliceIndex) return;
            if (e.data.contour_sign === 0) targetSpec.cached_contour_pos = e.data;
            else targetSpec.cached_contour_neg = e.data;
            if (assignState.active3dKey === key) {
                render3dPlanePlot();
            }
            setContourMessage('');
        }
    }

    function renderHsqcPlot() {
        const hsqc = assignState.datasets.hsqc;
        if (!assignState.plotHsqc || !hsqc.loaded || !hsqc.specHN) return;
        renderSpectraToPlot(assignState.plotHsqc, [hsqc.specHN]);
        drawHsqcPeakSymbols();
        drawGroundTruthLabelsOnHsqc();
    }

    function render3dPlanePlot() {
        const ds = assignState.active3dKey ? assignState.datasets[assignState.active3dKey] : null;
        if (!assignState.plot3d || !ds || !ds.loaded) return;
        const spec3d = getActive3dDisplaySpec(ds);
        if (!spec3d) return;

        const list = [spec3d];
        const overlayCb = document.getElementById('check_overlay_hsqc_on_3d');
        const hsqc = assignState.datasets.hsqc;
        if (overlayCb && overlayCb.checked && hsqc.loaded && hsqc.specHN && hsqc.specHN.cached_contour_pos) {
            list.push(hsqc.specHN);
        }
        // Draw 2D HSQC (index 1) underneath first, then 3D contour (index 0) on top
        const drawOrder = list.length === 2 ? [1, 0] : [0];
        renderSpectraToPlot(assignState.plot3d, list, drawOrder);
        draw3dPeakSymbols();
    }

    function drawHsqcPeakSymbols() {
        if (!assignState.plotHsqc) return;
        const hsqc = assignState.datasets.hsqc;
        if (!assignState.showPeakSymbols2D || !hsqc.peaks || hsqc.peaks.length === 0) {
            assignState.plotHsqc.add_extra_peaks([]);
            return;
        }
        const color = (document.getElementById('color_peak_symbol') || {}).value || '#00b4d8';
        assignState.plotHsqc.add_extra_peaks(hsqc.peaks.map(p => ({
            x: p.h_ppm,
            y: p.n_ppm,
            symbol: 'cross',
            color: color,
            size: 5,
            fill: false
        })));
    }

    function append3dPeakMarkers(markers, peakList, color, isMaxProj, curIdx) {
        if (!Array.isArray(peakList) || peakList.length === 0) return;
        if (isMaxProj) {
            for (const p of peakList) {
                markers.push({
                    x: p.h_ppm,
                    y: p.n_ppm,
                    symbol: 'square',
                    color,
                    size: 5,
                    fill: false
                });
            }
            return;
        }
        for (const p of peakList) {
            const diff = p.c_idx - curIdx;
            const absDiff = Math.abs(diff);
            const width = Math.max(1.0, p.fwhh_c || 2.0);
            if (absDiff <= 1.0) {
                markers.push({ x: p.h_ppm, y: p.n_ppm, symbol: 'square', color, size: 6, fill: false });
            } else if (absDiff <= width) {
                markers.push({
                    x: p.h_ppm,
                    y: p.n_ppm,
                    symbol: diff < 0 ? 'circle' : 'cross',
                    color,
                    size: 5,
                    fill: diff < 0
                });
            }
        }
    }

    function draw3dPeakSymbols() {
        if (!assignState.plot3d) return;
        const ds = assignState.active3dKey ? assignState.datasets[assignState.active3dKey] : null;
        const hasMain = !!(ds && ds.peaks && ds.peaks.length > 0);
        const hasWeak = !!(ds && ds.weakPeaks && ds.weakPeaks.length > 0);
        if (!assignState.showPeakSymbols3D || (!hasMain && !hasWeak)) {
            assignState.plot3d.add_extra_peaks([]);
            return;
        }
        const color = (document.getElementById('color_peak_symbol') || {}).value || '#00b4d8';
		const weakColor = getWeakPeakColor(ds ? ds.key : null);
        const markers = [];
        if (hasMain) append3dPeakMarkers(markers, ds.peaks, color, assignState.use3dMaxProjection, ds.currentSliceIndex);
        if (hasWeak) append3dPeakMarkers(markers, ds.weakPeaks, weakColor, assignState.use3dMaxProjection, ds.currentSliceIndex);
        assignState.plot3d.add_extra_peaks(markers);
    }

    function getWeakPeakColor(slotKey) {
        if (slotKey === 'hnco') return '#0e7490';
        if (slotKey === 'hncaco') return '#be185d';
		const inputId = slotKey === 'hncoca' ? 'color_weak_peak_hncoca' : 'color_weak_peak';
		const fallback = slotKey === 'hncoca' ? '#0891b2' : '#c026d3';
		return (document.getElementById(inputId) || {}).value || fallback;
    }

    // -------------------------------------------------------------------------
    // Ground Truth Assignment File Loader & 2D HSQC Overlay
    // -------------------------------------------------------------------------

    function parseShiftToken(tok) {
        if (tok === undefined || tok === null) return null;
        const s = String(tok).trim();
        if (!s || /^[-–—]+$/.test(s) || /^(na|n\/a|nan|\?|\.)$/i.test(s)) {
            return null;
        }
        const v = Number(s);
        return Number.isFinite(v) ? v : null;
    }

    function splitAssignmentRow(line, preferCsv) {
        if (line.includes('\t')) {
            return line.split('\t').map(s => s.trim());
        }
        if (preferCsv || (line.includes(',') && !/\s{2,}/.test(line))) {
            return line.split(',').map(s => s.trim());
        }
        return line.trim().split(/\s+/);
    }

    function parseGroundTruthAssignmentText(text) {
        const lines = String(text || '').split(/\r?\n/);
        const entries = [];
        let colMap = null;
        let preferCsv = false;

        for (let i = 0; i < lines.length; i++) {
            const raw = lines[i].trim();
            if (!raw || raw.startsWith('#') || /^[-=]+$/.test(raw)) continue;

            if (!colMap) {
                preferCsv = !raw.includes('\t') && raw.includes(',');
                const hdrTokens = splitAssignmentRow(raw, preferCsv);
                const normHdr = hdrTokens.map(h => h.toLowerCase().replace(/\s+/g, ''));
                const hIdx = normHdr.findIndex(h => h === 'h' || h === 'hn' || h === '1h' || h === 'h_ppm');
                const nIdx = normHdr.findIndex(h => h === 'n' || h === '15n' || h === 'n_ppm');
                const aaIdx = normHdr.findIndex(h => h === 'aa' || h === 'res' || h === 'resname' || h === 'residue');
                const idxIdx = normHdr.findIndex(h => h === 'index' || h === 'resid' || h === 'num' || h === 'seq' || h === '#');

                if (hIdx >= 0 && nIdx >= 0) {
                    colMap = {
                        index: idxIdx,
                        aa: aaIdx,
                        h: hIdx,
                        n: nIdx,
                        ca_prev: normHdr.findIndex(h => h === 'ca(i-1)' || h === 'ca-1' || h === 'ca_prev'),
                        ca: normHdr.findIndex(h => h === 'ca'),
                        cb_prev: normHdr.findIndex(h => h === 'cb(i-1)' || h === 'cb-1' || h === 'cb_prev'),
                        cb: normHdr.findIndex(h => h === 'cb'),
                        co_prev: normHdr.findIndex(h => h === 'co(i-1)' || h === 'c(i-1)' || h === 'co-1' || h === 'co_prev'),
                        co: normHdr.findIndex(h => h === 'co' || h === 'c')
                    };
                    continue;
                }
                // Fallback default column order: Index AA H N CA(i-1) CA CB(i-1) CB CO(i-1) CO
                colMap = { index: 0, aa: 1, h: 2, n: 3, ca_prev: 4, ca: 5, cb_prev: 6, cb: 7, co_prev: 8, co: 9 };
            }

            const cols = splitAssignmentRow(raw, preferCsv);
            if (cols.length < 4) continue;

            const idxToken = colMap.index >= 0 ? cols[colMap.index] : '';
            const idxNum = parseInt(idxToken, 10);
            const aaToken = colMap.aa >= 0 ? String(cols[colMap.aa] || '').trim() : '';
            const h_ppm = parseShiftToken(cols[colMap.h]);
            const n_ppm = parseShiftToken(cols[colMap.n]);
            const ca_prev = colMap.ca_prev >= 0 ? parseShiftToken(cols[colMap.ca_prev]) : null;
            const ca = colMap.ca >= 0 ? parseShiftToken(cols[colMap.ca]) : null;
            const cb_prev = colMap.cb_prev >= 0 ? parseShiftToken(cols[colMap.cb_prev]) : null;
            const cb = colMap.cb >= 0 ? parseShiftToken(cols[colMap.cb]) : null;
            const co_prev = colMap.co_prev >= 0 ? parseShiftToken(cols[colMap.co_prev]) : null;
            const co = colMap.co >= 0 ? parseShiftToken(cols[colMap.co]) : null;

            const hasValidIndex = Number.isFinite(idxNum);
            const index = hasValidIndex ? idxNum : (entries.length + 1);
            const label = `${hasValidIndex ? idxNum : index}${aaToken}`;

            entries.push({
                index,
                aa: aaToken,
                label,
                h_ppm,
                n_ppm,
                raw_h_ppm: h_ppm,
                raw_n_ppm: n_ppm,
                ca_prev,
                ca,
                raw_ca_prev: ca_prev,
                raw_ca: ca,
                cb_prev,
                cb,
                raw_cb_prev: cb_prev,
                raw_cb: cb,
                co_prev,
                co,
                raw_co_prev: co_prev,
                raw_co: co
            });
        }

        const hsqcCount = entries.filter(e => Number.isFinite(e.h_ppm) && Number.isFinite(e.n_ppm)).length;
        return { entries, hsqcCount };
    }

    function drawGroundTruthLabelsOnHsqc() {
        const plot = assignState.plotHsqc;
        if (!plot || !plot.$vis) return;

        plot.$vis.selectAll('.ground-truth-group').remove();

        if (!assignState.showGroundTruth || !assignState.groundTruth || assignState.groundTruth.length === 0) {
            return;
        }
        if (!plot.xRange || !plot.yRange) return;

        const hsqcEntries = assignState.groundTruth.filter(
            e => Number.isFinite(e.h_ppm) && Number.isFinite(e.n_ppm)
        );
        if (hsqcEntries.length === 0) return;

        const color = (document.getElementById('color_ground_truth') || {}).value || '#dc2626';
        const gtGroup = plot.$vis.append('g').attr('class', 'ground-truth-group');
        if (plot.clipId) {
            gtGroup.attr('clip-path', `url(#${plot.clipId})`);
        }

        for (const e of hsqcEntries) {
            const cx = plot.xRange(e.h_ppm);
            const cy = plot.yRange(e.n_ppm);
            if (!Number.isFinite(cx) || !Number.isFinite(cy)) continue;

            const itemG = gtGroup.append('g').attr('class', 'gt-peak');

            // Small diamond marker at exact (H, N) chemical shift
            const r = 3.5;
            itemG.append('path')
                .attr('d', `M ${cx} ${cy - r} L ${cx + r} ${cy} L ${cx} ${cy + r} L ${cx - r} ${cy} Z`)
                .attr('fill', color)
                .attr('fill-opacity', 0.85)
                .attr('stroke', '#ffffff')
                .attr('stroke-width', 0.8)
                .style('pointer-events', 'none');

            itemG.append('text')
                .attr('x', cx + 5)
                .attr('y', cy - 4)
                .attr('fill', color)
                .style('font-size', '11px')
                .style('font-weight', '600')
                .style('font-family', 'Arial, sans-serif')
                .style('paint-order', 'stroke')
                .style('stroke', 'rgba(255, 255, 255, 0.92)')
                .style('stroke-width', '3px')
                .style('stroke-linejoin', 'round')
                .style('pointer-events', 'none')
                .style('user-select', 'none')
                .text(e.label);
        }
    }

    function updateGroundTruthStatusText() {
        const statusEl = document.getElementById('ground_truth_status');
        if (!statusEl) return;
        const entries = assignState.groundTruth || [];
        if (entries.length === 0) {
            statusEl.innerText = '';
            return;
        }
        const hnCount = entries.filter(e => Number.isFinite(e.h_ppm) && Number.isFinite(e.n_ppm)).length;
        const sh = assignState.groundTruthAppliedShift || { H: 0, N: 0, C: 0 };
        const hasShift = Math.abs(sh.H) > 1e-6 || Math.abs(sh.N) > 1e-6 || Math.abs(sh.C || 0) > 1e-6;
        const shiftSuffix = hasShift
            ? ` [Δ1H=${sh.H >= 0 ? '+' : ''}${sh.H.toFixed(4)}, Δ15N=${sh.N >= 0 ? '+' : ''}${sh.N.toFixed(4)}, Δ13C=${(sh.C || 0) >= 0 ? '+' : ''}${(sh.C || 0).toFixed(4)}]`
            : '';
        statusEl.style.color = hnCount > 0 ? '#0f766e' : '#b45309';
        statusEl.innerText = `${assignState.groundTruthFileName || 'Ground Truth'}: ${entries.length} residues (${hnCount} with H/N)${shiftSuffix}`;
    }

    function calibrateGroundTruthCVs3D(options = {}) {
        const gtList = assignState.groundTruth || [];
        if (gtList.length === 0) return false;
        const maxDeltaC = Number.isFinite(options.maxDeltaC)
            ? options.maxDeltaC
            : (parseFloat((document.getElementById('input_max_delta_c') || {}).value) || 5.0);

        const resC = global.AssignCalibration.computeGroundTruthCCalibration(gtList, assignState.datasets, {
            maxDeltaC
        });
        assignState.groundTruthCCalibrationResult = resC;

        if (resC.success) {
            const cur = assignState.groundTruthAppliedShift || { H: 0, N: 0, C: 0 };
            const targetC = (cur.C || 0) + resC.deltaC;
            global.AssignCalibration.applyCalibrationShiftToGroundTruth(
                assignState.groundTruth, assignState.groundTruthAppliedShift, cur.H || 0, cur.N || 0, targetC
            );
            const rmsdStr = Number.isFinite(resC.rmsdC) ? ` (RMSD: ${resC.rmsdC.toFixed(4)} ppm)` : ` via ${resC.method}`;
            appendAssignLog(`[calib] Ground Truth 13C: matched ${resC.matchedCount}/${resC.totalPairs} -> Δ13C=${targetC.toFixed(4)} ppm${rmsdStr}`);
            updateGroundTruthStatusText();
            refreshOpenAssignmentCrossSections();
            return true;
        }
        return false;
    }

    function calibrateGroundTruthAgainstHsqc(options = {}) {
        const hsqc = assignState.datasets.hsqc;
        const gtHN = (assignState.groundTruth || []).filter(e => Number.isFinite(e.h_ppm) && Number.isFinite(e.n_ppm));
        let calibratedHN = false;
        if (hsqc.peaks && hsqc.peaks.length > 0 && gtHN.length > 0) {
            const maxDeltaH = Number.isFinite(options.maxDeltaH) ? options.maxDeltaH : (parseFloat((document.getElementById('input_max_delta_h') || {}).value) || 0.5);
            const maxDeltaN = Number.isFinite(options.maxDeltaN) ? options.maxDeltaN : (parseFloat((document.getElementById('input_max_delta_n') || {}).value) || 3.0);

            const res = global.AssignCalibration.computeHNCalibration(hsqc.peaks, gtHN, {
                maxDeltaH,
                maxDeltaN,
                skipClustering: true
            });
            assignState.groundTruthCalibrationResult = res;

            if (res.success) {
                const cur = assignState.groundTruthAppliedShift || { H: 0, N: 0, C: 0 };
                const targetH = cur.H + res.deltaH;
                const targetN = cur.N + res.deltaN;
                global.AssignCalibration.applyCalibrationShiftToGroundTruth(
                    assignState.groundTruth, assignState.groundTruthAppliedShift, targetH, targetN, cur.C || 0
                );
                appendAssignLog(
                    `[calib] Ground Truth H/N: matched ${res.matchedCount}/${res.totalStrips} -> ` +
                    `Δ1H=${targetH.toFixed(4)} ppm, Δ15N=${targetN.toFixed(4)} ppm ` +
                    `(RMSD: ${res.rmsdH.toFixed(4)} / ${res.rmsdN.toFixed(4)} ppm)`
                );
                updateGroundTruthStatusText();
                drawGroundTruthLabelsOnHsqc();
                calibratedHN = true;
            } else {
                appendAssignLog(`[calib-warn] Ground Truth H/N: ${res.reason}`);
            }
        }

        const calibratedC = calibrateGroundTruthCVs3D(options);
        return calibratedHN || calibratedC;
    }

    async function loadGroundTruthFile(file, options = {}) {
        if (!file) return;
        try {
            const text = await file.text();
            const parsed = parseGroundTruthAssignmentText(text);
            if (parsed.entries.length === 0) {
                throw new Error('No valid assignment rows found. Expected columns: Index, AA, H, N, ...');
            }
            assignState.groundTruth = parsed.entries;
            assignState.groundTruthFileName = file.name;
            assignState.groundTruthAppliedShift = { H: 0, N: 0, C: 0 };
            assignState.groundTruthCalibrationResult = null;
            assignState.groundTruthCCalibrationResult = null;

            updateGroundTruthStatusText();
            appendAssignLog(`[gt] Loaded ${parsed.entries.length} residues (${parsed.hsqcCount} HSQC H/N peaks) from ${file.name}`);

            let calibratedGt = false;
            if (!options.skipAutoCalibrate && parsed.hsqcCount > 0) {
                calibratedGt = calibrateGroundTruthAgainstHsqc();
                if (calibratedGt) {
                    const statusEl = document.getElementById('calibration_status_msg');
                    if (statusEl) {
                        const sh = assignState.groundTruthAppliedShift;
                        statusEl.style.color = '#15803d';
                        statusEl.innerText = `Automatically calibrated Ground Truth (${sh.H >= 0 ? '+' : ''}${sh.H.toFixed(4)} 1H, ${sh.N >= 0 ? '+' : ''}${sh.N.toFixed(4)} 15N, ${(sh.C || 0) >= 0 ? '+' : ''}${(sh.C || 0).toFixed(4)} 13C ppm).`;
                    }
                }
            }

            if (!options.suppressToast) {
                const msg = calibratedGt
                    ? `Loaded & calibrated ground truth (${parsed.hsqcCount} HSQC labels from ${file.name})`
                    : `Loaded ground truth (${parsed.hsqcCount} HSQC labels from ${file.name})`;
                setWasmMessage(msg, 4000);
            }

            updateControlsAvailability();
            refreshCalibrationSummaryTable();
            drawGroundTruthLabelsOnHsqc();
            refreshOpenAssignmentCrossSections();
        } catch (err) {
            appendAssignLog(`[gt-error] ${file.name}: ${err.message}`);
            if (!options.suppressAlerts) {
                alert(`Failed to load ground truth file ${file.name}: ${err.message}`);
            }
        }
    }

    // -------------------------------------------------------------------------
    // Active 3D Spectrum Switching & 3rd-Dim Slice Control
    // -------------------------------------------------------------------------

    function select_active_3d_slot(slotKey) {
        const ds = assignState.datasets[slotKey];
        if (!ds || !ds.loaded) return;
        assignState.active3dKey = slotKey;
        updateControlsAvailability();

        const slider = document.getElementById('slice_slider_3d');
        const prevBtn = document.getElementById('prev_slice_3d');
        const nextBtn = document.getElementById('next_slice_3d');
        const info = document.getElementById('slice_info_3d');
        if (slider) {
            slider.min = 0;
            slider.max = Math.max(0, ds.thirdDimCount - 1);
            slider.value = ds.currentSliceIndex;
            slider.disabled = assignState.use3dMaxProjection;
        }
        if (prevBtn) prevBtn.disabled = assignState.use3dMaxProjection;
        if (nextBtn) nextBtn.disabled = assignState.use3dMaxProjection;
        if (info) {
            info.innerText = assignState.use3dMaxProjection
                ? `${ds.label}: Maximal Proj (all ${ds.thirdDimCount} slices)`
                : `${ds.label}: ${ds.currentSliceIndex + 1}/${ds.thirdDimCount} (${ds.cPpm.toFixed(3)} ppm)`;
        }

        const displaySpec = getActive3dDisplaySpec(ds);
        if (!assignState.plot3d) {
            initOrUpdate3dPlot();
        } else {
            render3dPlanePlot();
        }
        if (displaySpec && (!displaySpec.cached_contour_pos || !displaySpec.cached_contour_neg)) {
            requestActive3dContours();
        }
    }

    function toggle_3d_max_projection(checked) {
        assignState.use3dMaxProjection = !!checked;
        if (assignState.active3dKey && assignState.datasets[assignState.active3dKey]?.loaded) {
            select_active_3d_slot(assignState.active3dKey);
        }
    }

    function setActive3dSlice(sliceIndex) {
        const ds = assignState.active3dKey ? assignState.datasets[assignState.active3dKey] : null;
        if (!ds || !ds.loaded) return;

        const extracted = global.AssignCalibration.extract3DPlaneHN(
            ds.planes, ds.dimMap, sliceIndex, ds.currentPlane2D
        );
        ds.currentSliceIndex = extracted.sliceIndex;
        ds.currentPlane2D = extracted.planeSpec;
        ds.currentPlane2D.cached_contour_pos = null;
        ds.currentPlane2D.cached_contour_neg = null;
        ds.cPpm = extracted.cPpm;

        const slider = document.getElementById('slice_slider_3d');
        if (slider) slider.value = ds.currentSliceIndex;
        const info = document.getElementById('slice_info_3d');
        if (info && !assignState.use3dMaxProjection) {
            info.innerText = `${ds.label}: ${ds.currentSliceIndex + 1}/${ds.thirdDimCount} (${ds.cPpm.toFixed(3)} ppm)`;
        }
        if (!assignState.use3dMaxProjection) {
            requestActive3dContours();
            draw3dPeakSymbols();
        }
    }

    // -------------------------------------------------------------------------
    // Deconvolution (2D HSQC via webass_2d.js, 3D via webass_3d.js)
    // -------------------------------------------------------------------------

    function Float32Concat(first, second) {
        const res = new Float32Array(first.length + second.length);
        res.set(first);
        res.set(second, first.length);
        return res;
    }

    function get2dWasmRunner() {
        if (!assignState.wasm2dRunner) {
            assignState.wasm2dRunner = new EphemeralWasmRunner({
                label: 'assign_webdp1d_2d',
                workerUrl: './js/webass_2d.js',
                wasmUrl: './js/webdp1d_cpp.wasm',
                maxConcurrent: 1,
                isIntermediate: data => !!data && typeof data.stdout !== 'undefined'
            });
        }
        return assignState.wasm2dRunner;
    }

    async function deconvolve2dHsqc() {
        const ds = assignState.datasets.hsqc;
        if (!ds.loaded || !ds.rawSpec) return;

        setSlotBadge('hsqc', 'Deconvolving...', 'working');
        setWasmMessage('Running 2D HSQC peak picking (DEEP Picker)...');
        appendAssignLog('[deconv] Starting 2D HSQC deconvolution...');

        const raw = ds.rawSpec;
        const header = new Float32Array(raw.header);
        header[55] = 1.0;
        header[56] = 1.0;
        header[219] = raw.n_indirect;

        const bufFloat = Float32Concat(header, raw.raw_data);
        const bufUint8 = new Uint8Array(bufFloat.buffer);

        const mul = getContourParams('2d').mul;
        const noise = Math.max(raw.noise_level || 1e-6, 1e-12);
        const scale = mul;
        const scale2 = 0.6 * scale;

        const runner = get2dWasmRunner();
        const pickRes = await runner.run({
            '#sym:webassembly_job ': 'peak_picker_2d',
            spectrum_data: bufUint8,
            spectrum_index: 0,
            scale: scale,
            scale2: scale2,
            scale_negative: scale,
            scale2_negative: scale2,
            noise_level: noise,
            remove_t1_noise: 'no',
            flag: 0
        }, {
            transfer: [bufUint8.buffer],
            onMessage: data => { if (data && data.stdout) appendAssignLog('[2d-pick] ' + data.stdout); }
        });

        const pickedTab = String(pickRes.picked_peaks_tab || '');
        const pickedObj = new cpeaks();
        if (pickedTab) pickedObj.process_peaks_tab(pickedTab);
        const nPicked = (pickedObj.columns && pickedObj.columns[0]) ? pickedObj.columns[0].length : 0;
        if (nPicked === 0) {
            throw new Error('No 2D peaks picked in HSQC spectrum.');
        }
        ds.pickedPeaksTab = pickedTab;
        appendAssignLog(`[deconv] 2D HSQC picked ${nPicked} peaks. Running Voigt/Gaussian fitting...`);
        setWasmMessage(`Fitting ${nPicked} 2D HSQC peaks...`);

        const profileSel = parseInt((document.getElementById('select_2d_profile') || {}).value || '0', 10);
        const iMethod = profileSel === 1 ? 1 : (profileSel === 2 ? 3 : 2);
        const cutoff = parseFloat((document.getElementById('input_assign_peak_cutoff') || {}).value) || 0.4;

        const fitHeader = new Float32Array(raw.header);
        fitHeader[55] = 1.0;
        fitHeader[56] = 1.0;
        fitHeader[219] = raw.n_indirect;
        const fitFloat = Float32Concat(fitHeader, raw.raw_data);
        const fitUint8 = new Uint8Array(fitFloat.buffer);

        const fitRes = await runner.run({
            '#sym:webassembly_job ': 'peak_fitter_v2_spectrum_fit',
            spectrum_index: 0,
            spectrum_buffers: [fitUint8],
            picked_peaks_tab: pickedTab,
            maxround: 50,
            removal_cutoff: cutoff,
            too_near_cutoff: cutoff,
            i_method: iMethod,
            scale: scale,
            scale2: scale2,
            noise_level: noise,
            wx: 0.0,
            wy: 0.0
        }, {
            transfer: [fitUint8.buffer],
            onMessage: data => { if (data && data.stdout) appendAssignLog('[2d-fit] ' + data.stdout); }
        });

        const fittedTab = String(fitRes.fitted_peaks_tab || '');
        if (!fittedTab) throw new Error('2D peak fitting returned empty result.');
        ds.fittedPeaksTab = fittedTab;

        const fittedObj = new cpeaks();
        fittedObj.process_peaks_tab(fittedTab);
        ds.peaks = extractNormalized2DPeaks(fittedObj, ds.dimMap);
        ds.status = 'Deconvolved';

        setSlotBadge('hsqc', `${ds.peaks.length} peaks`, 'deconvolved');
        appendAssignLog(`[deconv] 2D HSQC deconvolution complete: ${ds.peaks.length} fitted peaks.`);
        drawHsqcPeakSymbols();
    }

    function extractNormalized2DPeaks(cpeaksObj, dimMap) {
        const xCol = cpeaksObj.get_column_by_header('X_PPM') || [];
        const yCol = cpeaksObj.get_column_by_header('Y_PPM') || [];
        const hCol = cpeaksObj.get_column_by_header('HEIGHT') || [];
        const vCol = cpeaksObj.get_column_by_header('VOL') || [];
        const xwCol = cpeaksObj.get_column_by_header('XW') || [];
        const ywCol = cpeaksObj.get_column_by_header('YW') || [];
        const out = [];
        for (let i = 0; i < xCol.length; i++) {
            const xp = Number(xCol[i]);
            const yp = Number(yCol[i]);
            if (!Number.isFinite(xp) || !Number.isFinite(yp)) continue;
            const h_ppm = (dimMap && dimMap.H === 'y') ? yp : xp;
            const n_ppm = (dimMap && dimMap.N === 'x') ? xp : yp;
            const amp = Number.isFinite(Number(hCol[i])) ? Number(hCol[i]) : Number(vCol[i] || 1);
            out.push({
                index: i + 1,
                h_ppm,
                n_ppm,
                amp,
                fwhh_h: Number((dimMap && dimMap.H === 'y') ? ywCol[i] : xwCol[i]) || 0,
                fwhh_n: Number((dimMap && dimMap.N === 'x') ? xwCol[i] : ywCol[i]) || 0
            });
        }
        return out;
    }

    function buildFt3BufferFromPlanes(planes) {
        const s0 = planes[0];
        const nz = planes.length;
        const ny = s0.n_indirect;
        const nx = s0.n_direct;
        const has_ri = s0.raw_data_ri && s0.raw_data_ri.length > 0;
        const has_ir = s0.raw_data_ir && s0.raw_data_ir.length > 0;
        const has_ii = s0.raw_data_ii && s0.raw_data_ii.length > 0;

        let parts = 1;
        if (has_ri) parts++;
        if (has_ir) parts++;
        if (has_ii) parts++;

        const headerBytes = 2048;
        const planeBytes = ny * nx * parts * 4;
        const buffer = new ArrayBuffer(headerBytes + nz * planeBytes);
        const floatView = new Float32Array(buffer);

        if (s0.header && s0.header.length >= 512) {
            floatView.set(s0.header.subarray(0, 512));
        } else {
            floatView[1] = 1.0;
            floatView[2] = 2.0;
        }
        floatView[15] = nz;
        floatView[99] = nx;
        floatView[219] = (has_ri && has_ir) ? (ny * 2) : ny;
        floatView[56] = has_ri ? 0 : 1;
        floatView[55] = has_ir ? 0 : 1;
        floatView[51] = (has_ir && has_ii) ? 0 : 1;

        let gMax = -Infinity;
        let gMin = Infinity;
        let offset = 512;
        for (let z = 0; z < nz; z++) {
            const s = planes[z];
            const re = s.raw_data;
            for (let y = 0; y < ny; y++) {
                const rs = y * nx;
                const row = re.subarray(rs, rs + nx);
                floatView.set(row, offset);
                for (let k = 0; k < nx; k++) {
                    if (row[k] > gMax) gMax = row[k];
                    if (row[k] < gMin) gMin = row[k];
                }
                offset += nx;
                if (has_ri) {
                    floatView.set(s.raw_data_ri.subarray(rs, rs + nx), offset);
                    offset += nx;
                }
                if (has_ir) {
                    floatView.set(s.raw_data_ir.subarray(rs, rs + nx), offset);
                    offset += nx;
                }
                if (has_ii) {
                    floatView.set(s.raw_data_ii.subarray(rs, rs + nx), offset);
                    offset += nx;
                }
            }
        }
        floatView[247] = gMax;
        floatView[248] = gMin;
        return buffer;
    }

    function run3dPickAndFitWorker(ft3Bytes, params, label) {
        return new Promise((resolve, reject) => {
            const worker = new Worker('./js/webass_3d.js?v=20261214_2');
            const cleanup = () => {
                try { worker.terminate(); } catch (e) { /* ignore */ }
            };
            worker.onmessage = e => {
                if (e.data && Object.prototype.hasOwnProperty.call(e.data, 'stdout')) {
                    appendAssignLog(`[${label}] ${e.data.stdout}`);
                    return;
                }
                if (e.data && e.data.error) {
                    cleanup();
                    reject(new Error(e.data.error));
                    return;
                }
                if (e.data && e.data['#sym:webassembly_job '] === 'pick_and_fit_3d') {
                    cleanup();
                    if (e.data.success && e.data.resultString) {
                        resolve(e.data);
                    } else {
                        reject(new Error(e.data.error || '3D peak picking & fitting failed.'));
                    }
                }
            };
            worker.onerror = err => {
                cleanup();
                reject(new Error(err.message || '3D worker error'));
            };
            worker.postMessage({
                '#sym:webassembly_job ': 'pick_and_fit_3d',
                ft3Bytes,
                runWeakPass: params.runWeakPass,
                newPeakCutoff: params.newPeakCutoff
            }, [ft3Bytes.buffer]);
        });
    }

    function parse3DPeaksText(text, s0, dimMap) {
        const lines = String(text || '').split('\n');
        const peaks = [];
        let headerMap = null;

        for (let line of lines) {
            line = line.trim();
            if (!line || line.startsWith('#') || line.startsWith('=') || line.startsWith('-')) continue;
            const parts = line.split(/\s+/);
            if (!headerMap) {
                const has3dPipe = parts.includes('X_Center') && parts.includes('Y_Center') && parts.includes('Z_Center');
                const has3dPpm = (parts.includes('X_Center_ppm') && parts.includes('Y_Center_ppm') && parts.includes('Z_Center_ppm'))
                    || (parts.includes('1H_ppm') && parts.includes('15N_ppm') && parts.includes('13C_ppm'));
                if (has3dPipe || has3dPpm) {
                    headerMap = {};
                    parts.forEach((c, idx) => { headerMap[c] = idx; });
                }
                continue;
            }
            if (line.startsWith('Rank') || line.startsWith('Peak')) continue;

            const getVal = (key, defVal) => {
                const idx = headerMap[key];
                if (idx !== undefined && idx < parts.length) {
                    const v = parseFloat(parts[idx]);
                    return Number.isFinite(v) ? v : defVal;
                }
                return defVal;
            };

            let amp = getVal('Amplitude', undefined);
            if (amp === undefined) amp = getVal('Height', undefined);
            if (amp === undefined) amp = 1.0;

            let x_val = getVal('X_Center', undefined);
            let y_val = getVal('Y_Center', undefined);
            let z_val = getVal('Z_Center', undefined);
            let x_ppm = getVal('X_Center_ppm', undefined);
            let y_ppm = getVal('Y_Center_ppm', undefined);
            let z_ppm = getVal('Z_Center_ppm', undefined);
            const hExplicit = getVal('1H_ppm', undefined);
            const nExplicit = getVal('15N_ppm', undefined);
            const cExplicit = getVal('13C_ppm', undefined);

            if (s0) {
                if (x_ppm === undefined && x_val !== undefined) x_ppm = s0.x_ppm_start + x_val * s0.x_ppm_step;
                if (y_ppm === undefined && y_val !== undefined) y_ppm = s0.y_ppm_start + y_val * s0.y_ppm_step;
                if (z_ppm === undefined && z_val !== undefined) z_ppm = s0.z_ppm_start + z_val * s0.z_ppm_step;
                if (x_val === undefined && x_ppm !== undefined) x_val = (x_ppm - s0.x_ppm_start) / s0.x_ppm_step;
                if (y_val === undefined && y_ppm !== undefined) y_val = (y_ppm - s0.y_ppm_start) / s0.y_ppm_step;
                if (z_val === undefined && z_ppm !== undefined) z_val = (z_ppm - s0.z_ppm_start) / s0.z_ppm_step;
            }

            if (x_val === undefined) x_val = 0;
            if (y_val === undefined) y_val = 0;
            if (z_val === undefined) z_val = 0;

            const fwhh_x = getVal('X_FWHH', 2.0);
            const fwhh_y = getVal('Y_FWHH', 2.0);
            const fwhh_z = getVal('Z_FWHH', 2.0);
            const lx = getVal('Lx', 0.0);
            const ly = getVal('Ly', 0.0);
            const lz = getVal('Lz', 0.0);

            let h_ppm, n_ppm, c_ppm, c_idx, fwhh_c;
            if (dimMap && Number.isFinite(x_ppm) && Number.isFinite(y_ppm) && Number.isFinite(z_ppm)) {
                const byAxisPpm = { x: x_ppm, y: y_ppm, z: z_ppm };
                const byAxisIdx = { x: x_val, y: y_val, z: z_val };
                const byAxisFwhh = { x: fwhh_x, y: fwhh_y, z: fwhh_z };
                h_ppm = Number.isFinite(hExplicit) ? hExplicit : byAxisPpm[dimMap.H];
                n_ppm = Number.isFinite(nExplicit) ? nExplicit : byAxisPpm[dimMap.N];
                c_ppm = Number.isFinite(cExplicit) ? cExplicit : byAxisPpm[dimMap.C];
                c_idx = byAxisIdx[dimMap.C];
                fwhh_c = byAxisFwhh[dimMap.C];
            } else if (Number.isFinite(hExplicit) && Number.isFinite(nExplicit) && Number.isFinite(cExplicit)) {
                h_ppm = hExplicit; n_ppm = nExplicit; c_ppm = cExplicit;
                c_idx = z_val; fwhh_c = fwhh_z;
            } else {
                const inferred = inferHNCFromThreePpms([x_ppm, y_ppm, z_ppm]);
                h_ppm = inferred.h;
                n_ppm = inferred.n;
                c_ppm = inferred.c;
                c_idx = z_val;
                fwhh_c = fwhh_z;
            }

            if (!Number.isFinite(h_ppm) || !Number.isFinite(n_ppm)) continue;

            peaks.push({
                index: peaks.length + 1,
                amp,
                x: x_val, y: y_val, z: z_val,
                x_ppm, y_ppm, z_ppm,
                fwhh_x, fwhh_y, fwhh_z,
                lx, ly, lz,
                h_ppm,
                n_ppm,
                c_ppm: Number.isFinite(c_ppm) ? c_ppm : 0,
                c_idx: Number.isFinite(c_idx) ? c_idx : 0,
                fwhh_c: Number.isFinite(fwhh_c) ? fwhh_c : 2.0
            });
        }
        return peaks;
    }

    function inferHNCFromThreePpms(vals) {
        const nums = vals.filter(v => Number.isFinite(v));
        if (nums.length < 3) return { h: nums[0], n: nums[1], c: nums[2] };
        let h = null, n = null, c = null;
        const used = new Set();
        for (let i = 0; i < nums.length; i++) {
            if (nums[i] >= 4.0 && nums[i] <= 13.0) { h = nums[i]; used.add(i); break; }
        }
        for (let i = 0; i < nums.length; i++) {
            if (!used.has(i) && nums[i] >= 95.0 && nums[i] <= 140.0) { n = nums[i]; used.add(i); break; }
        }
        const rem = nums.filter((_, i) => !used.has(i));
        if (h === null && rem.length) h = rem.shift();
        if (n === null && rem.length) n = rem.shift();
        if (c === null && rem.length) c = rem.shift();
        return { h, n, c };
    }

    function resolveLoaded3DPeaksWithSpectrum(ds, peakListOverride) {
        const list = peakListOverride || (ds ? ds.peaks : null);
        if (!ds || !ds.loaded || !ds.planes || ds.planes.length === 0 || !list) return;
        const s0 = ds.planes[0];
        const dimMap = ds.dimMap;
        const metaH = global.AssignCalibration.getAxisMeta(s0, dimMap.H, ds.planes.length);
        const metaN = global.AssignCalibration.getAxisMeta(s0, dimMap.N, ds.planes.length);
        const metaC = global.AssignCalibration.getAxisMeta(s0, dimMap.C, ds.planes.length);

        for (const p of list) {
            if (!Number.isFinite(p.x_ppm) || !Number.isFinite(p.y_ppm) || !Number.isFinite(p.z_ppm)) {
                const byAxis = {};
                byAxis[dimMap.H] = p.h_ppm;
                byAxis[dimMap.N] = p.n_ppm;
                byAxis[dimMap.C] = p.c_ppm;
                p.x_ppm = byAxis.x;
                p.y_ppm = byAxis.y;
                p.z_ppm = byAxis.z;
            } else {
                const byAxisPpm = { x: p.x_ppm, y: p.y_ppm, z: p.z_ppm };
                p.h_ppm = byAxisPpm[dimMap.H];
                p.n_ppm = byAxisPpm[dimMap.N];
                p.c_ppm = byAxisPpm[dimMap.C];
            }
            p.x = (p.x_ppm - s0.x_ppm_start) / s0.x_ppm_step;
            p.y = (p.y_ppm - s0.y_ppm_start) / s0.y_ppm_step;
            p.z = (p.z_ppm - s0.z_ppm_start) / s0.z_ppm_step;
            p.c_idx = (p.c_ppm - metaC.ppm_start) / metaC.ppm_step;
            if (!Number.isFinite(p.fwhh_c)) {
                const byAxisF = { x: p.fwhh_x, y: p.fwhh_y, z: p.fwhh_z };
                p.fwhh_c = byAxisF[dimMap.C] || 2.0;
            }
        }
    }

    async function deconvolve3dSlot(slotKey) {
        const ds = assignState.datasets[slotKey];
        if (!ds || !ds.loaded || ds.planes.length === 0) return;

        setSlotBadge(slotKey, 'Deconvolving...', 'working');
        setWasmMessage(`Running 3D deconvolution on ${ds.label}...`);
        appendAssignLog(`[deconv] Starting 3D deconvolution for ${ds.label}...`);

        const s0 = ds.planes[0];
        const runWeakPass = document.getElementById('check_second_pass_' + slotKey).checked;
        const cutoff = parseFloat((document.getElementById('input_assign_peak_cutoff') || {}).value) || 0.4;

        const ft3Buf = buildFt3BufferFromPlanes(ds.planes);
        const ft3Bytes = new Uint8Array(ft3Buf);
        const { resultString, weakResultString } = await run3dPickAndFitWorker(ft3Bytes, {
            runWeakPass,
            newPeakCutoff: cutoff
        }, ds.label);

        const peaks = parse3DPeaksText(resultString, s0, ds.dimMap);
        const weakPeaks = runWeakPass ? parse3DPeaksText(weakResultString, s0, ds.dimMap) : [];
        ds.fittedPeaksTab = resultString;
        ds.peaks = peaks;
        if (runWeakPass || ds.weakPeaksFromFit) {
            ds.weakPeaks = weakPeaks;
            ds.weakPeaksFromFit = runWeakPass;
        }
        ds.status = 'Deconvolved';

        const weakBadge = ds.weakPeaks.length > 0 ? ` + ${ds.weakPeaks.length} weak` : '';
        setSlotBadge(slotKey, `${peaks.length} peaks${weakBadge}`, 'deconvolved');
        const weakSummary = runWeakPass ? `, ${weakPeaks.length} weak peaks` : '';
        appendAssignLog(`[deconv] ${ds.label} deconvolution complete: ${peaks.length} fitted 3D peaks${weakSummary}.`);

        if (assignState.active3dKey === slotKey) {
            draw3dPeakSymbols();
        }
    }

    async function deconvolve_slot(slotKey) {
        if (assignState.isDeconvolving) return;
        const ds = assignState.datasets[slotKey];
        if (!ds || !ds.loaded) return;

        showDeconvLogWindow();
        assignState.isDeconvolving = true;
        updateControlsAvailability();
        try {
            if (slotKey === 'hsqc') await deconvolve2dHsqc();
            else await deconvolve3dSlot(slotKey);
            run_auto_calibration_all(false);
        } catch (err) {
            console.error(err);
            setSlotBadge(slotKey, 'Error', 'error');
            appendAssignLog(`[error] Deconvolution failed for ${ds.label}: ${err.message}`);
            setWasmMessage(`Deconvolution failed (${ds.label}): ${err.message}`);
        } finally {
            assignState.isDeconvolving = false;
            updateControlsAvailability();
            refreshCalibrationSummaryTable();
            update_peaks_table_assign();
        }
    }

    async function deconvolve_all_loaded() {
        if (assignState.isDeconvolving) return;
        showDeconvLogWindow();
        assignState.isDeconvolving = true;
        updateControlsAvailability();
        appendAssignLog('[deconv] Starting batch deconvolution of all loaded spectra...');
        try {
            for (const def of SLOT_DEFS) {
                const ds = assignState.datasets[def.key];
                if (!ds.loaded) continue;
                try {
                    if (def.key === 'hsqc') await deconvolve2dHsqc();
                    else await deconvolve3dSlot(def.key);
                } catch (err) {
                    console.error(err);
                    setSlotBadge(def.key, 'Error', 'error');
                    appendAssignLog(`[error] ${ds.label} deconvolution failed: ${err.message}`);
                }
            }
            run_auto_calibration_all(false);
            setWasmMessage('Deconvolution & automatic calibration complete.', 5000);
        } finally {
            assignState.isDeconvolving = false;
            updateControlsAvailability();
            refreshCalibrationSummaryTable();
            update_peaks_table_assign();
        }
    }

    // -------------------------------------------------------------------------
    // Automatic 1H & 15N Calibration of All 3D Spectra vs 2D HSQC
    // -------------------------------------------------------------------------

    function run_auto_calibration_all(manualTrigger = false) {
        const hsqc = assignState.datasets.hsqc;
        const statusEl = document.getElementById('calibration_status_msg');
        if (!hsqc.peaks || hsqc.peaks.length === 0) {
            if (manualTrigger && statusEl) {
                statusEl.style.color = '#b91c1c';
                statusEl.innerText = '2D HSQC peak list is required before 1H/15N calibration can run.';
            }
            refreshOpenAssignmentCrossSections();
            return;
        }

        const maxDeltaH = parseFloat((document.getElementById('input_max_delta_h') || {}).value) || 0.5;
        const maxDeltaN = parseFloat((document.getElementById('input_max_delta_n') || {}).value) || 3.0;

        let calibratedCount = 0;
        let active3dTouched = false;

        for (const key of SLOT_KEYS_3D) {
            const ds = assignState.datasets[key];
            if (!ds.peaks || ds.peaks.length === 0) continue;

            // Compute residual shift relative to current peak coordinates, then combine with appliedShift
            const res = global.AssignCalibration.computeHNCalibration(hsqc.peaks, ds.peaks, {
                maxDeltaH,
                maxDeltaN
            });
            ds.calibrationResult = res;

            if (res.success) {
                const targetH = ds.appliedShift.H + res.deltaH;
                const targetN = ds.appliedShift.N + res.deltaN;
                const applied = global.AssignCalibration.applyCalibrationShiftTo3D(ds, targetH, targetN);

                if (ds.loaded && ds.planes.length > 0) {
                    // Re-extract current 2D (1H, 15N) plane so its ppm origin reflects the calibrated shift
                    const extracted = global.AssignCalibration.extract3DPlaneHN(
                        ds.planes, ds.dimMap, ds.currentSliceIndex, ds.currentPlane2D
                    );
                    ds.currentPlane2D = extracted.planeSpec;
                    if (applied.incH !== 0 || applied.incN !== 0) {
                        ds.currentPlane2D.cached_contour_pos = null;
                        ds.currentPlane2D.cached_contour_neg = null;
                        if (ds.maxProjPlane2D) {
                            ds.maxProjPlane2D.x_ppm_start += applied.incH;
                            ds.maxProjPlane2D.y_ppm_start += applied.incN;
                        }
                    }
                    ds.cPpm = extracted.cPpm;
                }
                ds.status = 'Calibrated';
                calibratedCount++;

                setSlotBadge(key, `Calibrated (${targetH >= 0 ? '+' : ''}${targetH.toFixed(3)}, ${targetN >= 0 ? '+' : ''}${targetN.toFixed(2)})`, 'calibrated');
                appendAssignLog(
                    `[calib] ${ds.label}: matched ${res.matchedCount}/${res.totalStrips} strips -> ` +
                    `Δ1H=${targetH.toFixed(4)} ppm, Δ15N=${targetN.toFixed(4)} ppm ` +
                    `(RMSD: ${res.rmsdH.toFixed(4)} / ${res.rmsdN.toFixed(4)} ppm)`
                );

                if (assignState.active3dKey === key) active3dTouched = true;
            } else {
                appendAssignLog(`[calib-warn] ${ds.label}: ${res.reason}`);
            }
        }

        if (calibratedCount > 0) {
            if (active3dTouched && assignState.plot3d) {
                requestActive3dContours();
                draw3dPeakSymbols();
            }
        }

        const calibratedGt = calibrateGroundTruthAgainstHsqc({ maxDeltaH, maxDeltaN });

        if (calibratedCount > 0 || calibratedGt) {
            if (statusEl) {
                statusEl.style.color = '#15803d';
                if (calibratedCount > 0 && calibratedGt) {
                    statusEl.innerText = `Automatically calibrated ${calibratedCount} 3D spectrum/spectra and Ground Truth (1H and 15N) with respect to 2D HSQC.`;
                } else if (calibratedCount > 0) {
                    statusEl.innerText = `Automatically calibrated ${calibratedCount} 3D spectrum/spectra (1H and 15N) with respect to 2D HSQC.`;
                } else {
                    const sh = assignState.groundTruthAppliedShift;
                    statusEl.innerText = `Automatically calibrated Ground Truth (${sh.H >= 0 ? '+' : ''}${sh.H.toFixed(4)} 1H, ${sh.N >= 0 ? '+' : ''}${sh.N.toFixed(4)} 15N ppm) with respect to 2D HSQC.`;
                }
            }
        } else if (manualTrigger && statusEl) {
            statusEl.style.color = '#b45309';
            statusEl.innerText = 'No 3D spectra or Ground Truth with peak lists could be calibrated yet.';
        }

        refreshCalibrationSummaryTable();
        update_peaks_table_assign();
        updateControlsAvailability();
        refreshOpenAssignmentCrossSections();
    }

    function refreshOpenAssignmentCrossSections() {
        if (!assignState.assignmentView || !assignState.assignmentView.visible) return;
        buildAssignmentCrossSections();
        render_assignment_cross_sections();
    }

    function applyManualCalibration(slotKey) {
        if (slotKey === 'gt') {
            if (!assignState.groundTruth || assignState.groundTruth.length === 0) return;
            const sh = assignState.groundTruthAppliedShift || { H: 0, N: 0, C: 0 };
            const inpH = document.getElementById('manual_dh_gt');
            const inpN = document.getElementById('manual_dn_gt');
            const inpC = document.getElementById('manual_dc_gt');
            const targetH = inpH ? parseFloat(inpH.value) : sh.H;
            const targetN = inpN ? parseFloat(inpN.value) : sh.N;
            const targetC = inpC ? parseFloat(inpC.value) : (sh.C || 0);
            if (!Number.isFinite(targetH) || !Number.isFinite(targetN) || !Number.isFinite(targetC)) return;

            global.AssignCalibration.applyCalibrationShiftToGroundTruth(
                assignState.groundTruth, assignState.groundTruthAppliedShift, targetH, targetN, targetC
            );
            appendAssignLog(`[calib] Ground Truth manual shift: Δ1H=${targetH.toFixed(4)}, Δ15N=${targetN.toFixed(4)}, Δ13C=${targetC.toFixed(4)} ppm`);
            updateGroundTruthStatusText();
            drawGroundTruthLabelsOnHsqc();
            refreshCalibrationSummaryTable();
            refreshOpenAssignmentCrossSections();
            return;
        }
        const ds = assignState.datasets[slotKey];
        if (!ds || (!ds.loaded && (!ds.peaks || ds.peaks.length === 0))) return;
        const inpH = document.getElementById(`manual_dh_${slotKey}`);
        const inpN = document.getElementById(`manual_dn_${slotKey}`);
        const targetH = inpH ? parseFloat(inpH.value) : ds.appliedShift.H;
        const targetN = inpN ? parseFloat(inpN.value) : ds.appliedShift.N;
        if (!Number.isFinite(targetH) || !Number.isFinite(targetN)) return;

        const applied = global.AssignCalibration.applyCalibrationShiftTo3D(ds, targetH, targetN);
        if (ds.loaded && ds.planes.length > 0) {
            const extracted = global.AssignCalibration.extract3DPlaneHN(
                ds.planes, ds.dimMap, ds.currentSliceIndex, ds.currentPlane2D
            );
            ds.currentPlane2D = extracted.planeSpec;
            ds.currentPlane2D.cached_contour_pos = null;
            ds.currentPlane2D.cached_contour_neg = null;
            if (ds.maxProjPlane2D && (applied.incH !== 0 || applied.incN !== 0)) {
                ds.maxProjPlane2D.x_ppm_start += applied.incH;
                ds.maxProjPlane2D.y_ppm_start += applied.incN;
            }
            ds.cPpm = extracted.cPpm;
        }

        setSlotBadge(slotKey, `Shift (${targetH >= 0 ? '+' : ''}${targetH.toFixed(3)}, ${targetN >= 0 ? '+' : ''}${targetN.toFixed(2)})`, 'calibrated');
        if (assignState.active3dKey === slotKey && ds.loaded) {
            requestActive3dContours();
            draw3dPeakSymbols();
        }
        refreshCalibrationSummaryTable();
        update_peaks_table_assign();
        refreshOpenAssignmentCrossSections();
    }

    function resetCalibrationShift(slotKey) {
        if (slotKey === 'gt') {
            if (!assignState.groundTruth || assignState.groundTruth.length === 0) return;
            global.AssignCalibration.applyCalibrationShiftToGroundTruth(
                assignState.groundTruth, assignState.groundTruthAppliedShift, 0, 0, 0
            );
            assignState.groundTruthCalibrationResult = null;
            assignState.groundTruthCCalibrationResult = null;
            appendAssignLog('[calib] Ground Truth shifts reset to 0.0000 / 0.0000 / 0.0000 ppm');
            updateGroundTruthStatusText();
            drawGroundTruthLabelsOnHsqc();
            refreshCalibrationSummaryTable();
            refreshOpenAssignmentCrossSections();
            return;
        }
        const ds = assignState.datasets[slotKey];
        if (!ds || (!ds.loaded && (!ds.peaks || ds.peaks.length === 0))) return;
        const applied = global.AssignCalibration.applyCalibrationShiftTo3D(ds, 0, 0);
        if (ds.loaded && ds.planes.length > 0) {
            const extracted = global.AssignCalibration.extract3DPlaneHN(
                ds.planes, ds.dimMap, ds.currentSliceIndex, ds.currentPlane2D
            );
            ds.currentPlane2D = extracted.planeSpec;
            ds.currentPlane2D.cached_contour_pos = null;
            ds.currentPlane2D.cached_contour_neg = null;
            if (ds.maxProjPlane2D && (applied.incH !== 0 || applied.incN !== 0)) {
                ds.maxProjPlane2D.x_ppm_start += applied.incH;
                ds.maxProjPlane2D.y_ppm_start += applied.incN;
            }
            ds.cPpm = extracted.cPpm;
        }
        ds.calibrationResult = null;
        ds.status = ds.peaks.length > 0 ? (ds.loaded ? 'Deconvolved' : 'Peaks Loaded') : 'Loaded';
        setSlotBadge(slotKey, ds.peaks.length > 0 ? `${ds.peaks.length} peaks` : 'Loaded', ds.peaks.length > 0 ? 'deconvolved' : 'loaded');

        if (assignState.active3dKey === slotKey && ds.loaded) {
            requestActive3dContours();
            draw3dPeakSymbols();
        }
        refreshCalibrationSummaryTable();
        update_peaks_table_assign();
        refreshOpenAssignmentCrossSections();
    }

    function refreshCalibrationSummaryTable() {
        const tbody = document.getElementById('tbody_calibration_summary');
        if (!tbody) return;
        tbody.replaceChildren();

        for (const def of SLOT_DEFS) {
            const ds = assignState.datasets[def.key];
            const tr = document.createElement('tr');

            const dimText = !ds.loaded
                ? '-'
                : (def.kind === '2d'
                    ? `${ds.specHN.n_direct} (1H) × ${ds.specHN.n_indirect} (15N)`
                    : `${ds.dimMap.H.toUpperCase()}:1H / ${ds.dimMap.N.toUpperCase()}:15N / ${ds.dimMap.C.toUpperCase()}:13C`);

            const peakCount = ds.peaks ? ds.peaks.length : 0;
            const cal = ds.calibrationResult;
            const matchText = def.kind === '2d'
                ? 'Reference'
                : (cal ? (cal.success ? `${cal.matchedCount}/${cal.totalStrips}` : cal.reason) : '-');
            const rmsdText = (def.kind === '3d' && cal && cal.success)
                ? `${cal.rmsdH.toFixed(4)} / ${cal.rmsdN.toFixed(4)}`
                : '-';

            const dhVal = def.kind === '3d' ? ds.appliedShift.H.toFixed(4) : '0.0000';
            const dnVal = def.kind === '3d' ? ds.appliedShift.N.toFixed(4) : '0.0000';

            const hasAny = ds.loaded || peakCount > 0;
            const canManual = def.kind === '3d' && hasAny;
            const manualCell = def.kind === '2d'
                ? '—'
                : `<div style="display:inline-flex; gap:4px; align-items:center;">
                       <input type="number" id="manual_dh_${def.key}" value="${ds.appliedShift.H.toFixed(4)}" step="0.005" style="width:65px; font-size:12px;" ${canManual ? '' : 'disabled'} title="Total Δ1H (ppm)">
                       <input type="number" id="manual_dn_${def.key}" value="${ds.appliedShift.N.toFixed(4)}" step="0.05" style="width:65px; font-size:12px;" ${canManual ? '' : 'disabled'} title="Total Δ15N (ppm)">
                       <button type="button" onclick="applyManualCalibration('${def.key}')" style="font-size:11px; padding:2px 6px;" ${canManual ? '' : 'disabled'}>Set</button>
                       <button type="button" onclick="resetCalibrationShift('${def.key}')" style="font-size:11px; padding:2px 6px;" ${canManual ? '' : 'disabled'}>Reset</button>
                   </div>`;

            tr.innerHTML = `
                <td style="font-weight:bold; text-align:left;">${ds.label}</td>
                <td>${dimText}</td>
                <td>${hasAny ? peakCount : '-'}</td>
                <td>${matchText}</td>
                <td style="font-family:Consolas, monospace;">${hasAny ? dhVal : '-'}</td>
                <td style="font-family:Consolas, monospace;">${hasAny ? dnVal : '-'}</td>
                <td style="font-family:Consolas, monospace;">${hasAny ? '0.0000' : '-'}</td>
                <td style="font-family:Consolas, monospace;">${rmsdText}</td>
                <td>${manualCell}</td>
            `;
            tbody.appendChild(tr);
        }

        const gtList = assignState.groundTruth || [];
        const hasGt = gtList.length > 0;
        const gtHNCount = gtList.filter(e => Number.isFinite(e.h_ppm) && Number.isFinite(e.n_ppm)).length;
        const gtShift = assignState.groundTruthAppliedShift || { H: 0, N: 0, C: 0 };
        const gtCal = assignState.groundTruthCalibrationResult;
        const gtCalC = assignState.groundTruthCCalibrationResult;
        const canManualGt = hasGt && gtHNCount > 0;
        const matchParts = [];
        if (gtCal) matchParts.push(gtCal.success ? `H/N:${gtCal.matchedCount}/${gtCal.totalStrips}` : gtCal.reason);
        if (gtCalC) matchParts.push(gtCalC.success ? `C:${gtCalC.matchedCount}` : 'C:-');
        const gtMatchText = matchParts.length > 0 ? matchParts.join(' | ') : '-';
        const rmsdParts = [];
        if (gtCal && gtCal.success) rmsdParts.push(`${gtCal.rmsdH.toFixed(4)} / ${gtCal.rmsdN.toFixed(4)}`);
        else rmsdParts.push('- / -');
        if (gtCalC && gtCalC.success && Number.isFinite(gtCalC.rmsdC)) rmsdParts.push(gtCalC.rmsdC.toFixed(4));
        else rmsdParts.push('-');
        const gtRmsdText = (gtCal && gtCal.success) || (gtCalC && gtCalC.success) ? rmsdParts.join(' / ') : '-';
        const gtTr = document.createElement('tr');
        gtTr.innerHTML = `
            <td style="font-weight:bold; text-align:left;">Ground Truth</td>
            <td>${hasGt ? (assignState.groundTruthFileName || 'H / N / C table') : '-'}</td>
            <td>${hasGt ? `${gtHNCount} / ${gtList.length}` : '-'}</td>
            <td>${gtMatchText}</td>
            <td style="font-family:Consolas, monospace;">${canManualGt ? gtShift.H.toFixed(4) : '-'}</td>
            <td style="font-family:Consolas, monospace;">${canManualGt ? gtShift.N.toFixed(4) : '-'}</td>
            <td style="font-family:Consolas, monospace;">${canManualGt ? (gtShift.C || 0).toFixed(4) : '-'}</td>
            <td style="font-family:Consolas, monospace;">${gtRmsdText}</td>
            <td>
                <div style="display:inline-flex; gap:4px; align-items:center; flex-wrap:wrap; justify-content:center;">
                    <input type="number" id="manual_dh_gt" value="${gtShift.H.toFixed(4)}" step="0.005" style="width:62px; font-size:12px;" ${canManualGt ? '' : 'disabled'} title="Total Δ1H (ppm)">
                    <input type="number" id="manual_dn_gt" value="${gtShift.N.toFixed(4)}" step="0.05" style="width:62px; font-size:12px;" ${canManualGt ? '' : 'disabled'} title="Total Δ15N (ppm)">
                    <input type="number" id="manual_dc_gt" value="${(gtShift.C || 0).toFixed(4)}" step="0.05" style="width:62px; font-size:12px;" ${canManualGt ? '' : 'disabled'} title="Total Δ13C (ppm)">
                    <button type="button" onclick="applyManualCalibration('gt')" style="font-size:11px; padding:2px 6px;" ${canManualGt ? '' : 'disabled'}>Set</button>
                    <button type="button" onclick="resetCalibrationShift('gt')" style="font-size:11px; padding:2px 6px;" ${canManualGt ? '' : 'disabled'}>Reset</button>
                </div>
            </td>
        `;
        tbody.appendChild(gtTr);
    }

    // -------------------------------------------------------------------------
    // Peak Table, Zoom Controls & Floating Panels
    // -------------------------------------------------------------------------

    function update_peaks_table_assign() {
        const table = document.getElementById('peak_table_assign');
        const sel = document.getElementById('peak_table_spectrum_select');
        const searchEl = document.getElementById('peak_search_text_assign');
        const dlBtn = document.getElementById('btn_download_peaks_assign');
        if (!table || !sel) return;

        const key = sel.value;
        const ds = assignState.datasets[key];
        const query = (searchEl ? searchEl.value : '').trim().toLowerCase();

        if (dlBtn) dlBtn.disabled = !(ds && ds.peaks && ds.peaks.length > 0);
        table.replaceChildren();

        if (!ds || !ds.peaks || ds.peaks.length === 0) {
            const tr = document.createElement('tr');
            tr.innerHTML = `<td colspan="6" style="padding:12px; color:#64748b;">No peaks for ${ds ? ds.label : key}.</td>`;
            table.appendChild(tr);
            return;
        }

        const thead = document.createElement('thead');
        thead.innerHTML = ds.kind === '2d'
            ? '<tr><th>#</th><th>1H (ppm)</th><th>15N (ppm)</th><th>Height</th></tr>'
            : '<tr><th>#</th><th>1H (ppm)</th><th>15N (ppm)</th><th>13C (ppm)</th><th>Amp</th></tr>';
        table.appendChild(thead);

        const tbody = document.createElement('tbody');
        for (const p of ds.peaks) {
            const rowStr = ds.kind === '2d'
                ? `${p.index} ${p.h_ppm.toFixed(3)} ${p.n_ppm.toFixed(3)}`
                : `${p.index} ${p.h_ppm.toFixed(3)} ${p.n_ppm.toFixed(3)} ${p.c_ppm.toFixed(2)}`;
            if (query && !rowStr.toLowerCase().includes(query)) continue;

            const tr = document.createElement('tr');
            tr.style.cursor = 'pointer';
            tr.onclick = () => {
                if (ds.kind === '3d') {
                    select_active_3d_slot(key);
                    setActive3dSlice(Math.round(p.c_idx));
                }
                if (assignState.plotHsqc) {
                    assignState.plotHsqc.pan_to_center_ppm('x', p.h_ppm);
                    assignState.plotHsqc.pan_to_center_ppm('y', p.n_ppm);
                }
                if (assignState.plot3d) {
                    assignState.plot3d.pan_to_center_ppm('x', p.h_ppm);
                    assignState.plot3d.pan_to_center_ppm('y', p.n_ppm);
                }
            };
            tr.innerHTML = ds.kind === '2d'
                ? `<td>${p.index}</td><td>${p.h_ppm.toFixed(4)}</td><td>${p.n_ppm.toFixed(4)}</td><td>${p.amp.toExponential(2)}</td>`
                : `<td>${p.index}</td><td>${p.h_ppm.toFixed(4)}</td><td>${p.n_ppm.toFixed(4)}</td><td>${p.c_ppm.toFixed(3)}</td><td>${p.amp.toExponential(2)}</td>`;
            tbody.appendChild(tr);
        }
        table.appendChild(tbody);
    }

    function serializeHsqcPeaksTab(ds) {
        if (ds.fittedPeaksTab && ds.loaded) return ds.fittedPeaksTab;
        const lines = [
            'VARS   INDEX X_PPM Y_PPM XW YW HEIGHT ASS',
            'FORMAT %5d %9.4f %9.4f %7.3f %7.3f %13.6e %s'
        ];
        for (const p of (ds.peaks || [])) {
            lines.push(
                `${String(p.index).padStart(5)} ` +
                `${p.h_ppm.toFixed(4).padStart(9)} ` +
                `${p.n_ppm.toFixed(4).padStart(9)} ` +
                `${(p.fwhh_h || 0).toFixed(3).padStart(7)} ` +
                `${(p.fwhh_n || 0).toFixed(3).padStart(7)} ` +
                `${(p.amp || 1).toExponential(6).padStart(13)} ?`
            );
        }
        return lines.join('\n') + '\n';
    }

    function serialize3DPeaksTxt(ds) {
        const lines = [
            'Peak\tAmplitude\tX_Center\tY_Center\tZ_Center\tX_Center_ppm\tY_Center_ppm\tZ_Center_ppm\tX_FWHH\tY_FWHH\tZ_FWHH\tLx\tLy\tLz\t1H_ppm\t15N_ppm\t13C_ppm',
            '====\t=========\t========\t========\t========\t============\t============\t============\t======\t======\t======\t==\t==\t==\t======\t=======\t======='
        ];
        for (const p of (ds.peaks || [])) {
            const xPpm = Number.isFinite(p.x_ppm) ? p.x_ppm : p.h_ppm;
            const yPpm = Number.isFinite(p.y_ppm) ? p.y_ppm : p.n_ppm;
            const zPpm = Number.isFinite(p.z_ppm) ? p.z_ppm : p.c_ppm;
            lines.push([
                p.index,
                (p.amp || 0).toFixed(6),
                (p.x || 0).toFixed(6),
                (p.y || 0).toFixed(6),
                (p.z || 0).toFixed(6),
                xPpm.toFixed(6),
                yPpm.toFixed(6),
                zPpm.toFixed(6),
                (p.fwhh_x || 2.0).toFixed(6),
                (p.fwhh_y || 2.0).toFixed(6),
                (p.fwhh_z || 2.0).toFixed(6),
                (p.lx || 0.0).toFixed(6),
                (p.ly || 0.0).toFixed(6),
                (p.lz || 0.0).toFixed(6),
                p.h_ppm.toFixed(6),
                p.n_ppm.toFixed(6),
                (p.c_ppm || 0).toFixed(6)
            ].join('\t'));
        }
        return lines.join('\n') + '\n';
    }

    function save_slot_peaks(slotKey) {
        const ds = assignState.datasets[slotKey];
        if (!ds || !ds.peaks || ds.peaks.length === 0) {
            alert(`No peaks available to save for ${ds ? ds.label : slotKey}.`);
            return;
        }
        const text = (ds.kind === '2d') ? serializeHsqcPeaksTab(ds) : serialize3DPeaksTxt(ds);
        const filename = `${slotKey}_peaks.txt`;
        const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
        appendAssignLog(`[peaks] Saved ${ds.peaks.length} peaks for ${ds.label} to ${filename}`);
    }

    function parse2DPeaksText(text, dimMap) {
        const str = String(text || '');
        if (str.includes('VARS') && str.includes('FORMAT')) {
            const obj = new cpeaks();
            obj.process_peaks_tab(str);
            return extractNormalized2DPeaksFromUnknownOrientation(obj, dimMap);
        }
        if (str.includes('w1') && str.includes('w2')) {
            const obj = new cpeaks();
            obj.process_peaks_list(str);
            return extractNormalized2DPeaksFromUnknownOrientation(obj, dimMap);
        }

        const out = [];
        const lines = str.split(/\r?\n/);
        for (let rawLine of lines) {
            const line = rawLine.trim();
            if (!line || line.startsWith('#') || line.startsWith('=') || line.startsWith('-')) continue;
            const parts = line.split(/\s+/);
            const nums = parts.map(Number);
            if (nums.length >= 2 && Number.isFinite(nums[0]) && Number.isFinite(nums[1])) {
                let h = nums[0], n = nums[1];
                if (h > 40 && n < 20) { const tmp = h; h = n; n = tmp; }
                const amp = (nums.length >= 3 && Number.isFinite(nums[2])) ? nums[2] : 1.0;
                out.push({ index: out.length + 1, h_ppm: h, n_ppm: n, amp, fwhh_h: 0, fwhh_n: 0 });
            }
        }
        return out;
    }

    function extractNormalized2DPeaksFromUnknownOrientation(cpeaksObj, dimMap) {
        const rawPeaks = extractNormalized2DPeaks(cpeaksObj, dimMap);
        if (rawPeaks.length === 0 || dimMap) return rawPeaks;
        // Without a loaded HSQC spectrum, check if X_PPM/Y_PPM were swapped (15N in [95, 140])
        const avgH = rawPeaks.reduce((s, p) => s + p.h_ppm, 0) / rawPeaks.length;
        const avgN = rawPeaks.reduce((s, p) => s + p.n_ppm, 0) / rawPeaks.length;
        if (avgH >= 80 && avgN <= 20) {
            return rawPeaks.map(p => ({
                index: p.index,
                h_ppm: p.n_ppm,
                n_ppm: p.h_ppm,
                amp: p.amp,
                fwhh_h: p.fwhh_n,
                fwhh_n: p.fwhh_h
            }));
        }
        return rawPeaks;
    }

    async function load_slot_peaks(slotKey, file, options = {}) {
        const ds = assignState.datasets[slotKey];
        if (!ds || !file) return;
        try {
            const text = await file.text();
            if (ds.kind === '2d') {
                const peaks = parse2DPeaksText(text, ds.dimMap);
                if (peaks.length === 0) throw new Error('No valid 2D peaks found in file.');
                ds.peaks = peaks;
                ds.fittedPeaksTab = text;
                ds.status = ds.loaded ? 'Deconvolved' : 'Peaks Loaded';
                setSlotBadge(slotKey, `${peaks.length} peaks`, 'deconvolved');
                appendAssignLog(`[peaks] Loaded ${peaks.length} peaks into ${ds.label} from ${file.name}`);
                drawHsqcPeakSymbols();
            } else {
                const prevShiftH = (ds.appliedShift && Number.isFinite(ds.appliedShift.H)) ? ds.appliedShift.H : 0;
                const prevShiftN = (ds.appliedShift && Number.isFinite(ds.appliedShift.N)) ? ds.appliedShift.N : 0;
                if (Array.isArray(ds.weakPeaks) && ds.weakPeaks.length > 0 && (prevShiftH !== 0 || prevShiftN !== 0)) {
                    const hAxis = ds.dimMap ? ds.dimMap.H : 'x';
                    const nAxis = ds.dimMap ? ds.dimMap.N : 'y';
                    for (const wp of ds.weakPeaks) {
                        wp.h_ppm -= prevShiftH;
                        wp.n_ppm -= prevShiftN;
                        if (hAxis === 'x' && Number.isFinite(wp.x_ppm)) wp.x_ppm -= prevShiftH;
                        else if (hAxis === 'y' && Number.isFinite(wp.y_ppm)) wp.y_ppm -= prevShiftH;
                        else if (hAxis === 'z' && Number.isFinite(wp.z_ppm)) wp.z_ppm -= prevShiftH;
                        if (nAxis === 'x' && Number.isFinite(wp.x_ppm)) wp.x_ppm -= prevShiftN;
                        else if (nAxis === 'y' && Number.isFinite(wp.y_ppm)) wp.y_ppm -= prevShiftN;
                        else if (nAxis === 'z' && Number.isFinite(wp.z_ppm)) wp.z_ppm -= prevShiftN;
                    }
                }
                const s0 = (ds.loaded && ds.planes.length > 0) ? ds.planes[0] : null;
                const peaks = parse3DPeaksText(text, s0, ds.dimMap);
                if (peaks.length === 0) throw new Error('No valid 3D peaks found in file.');
                ds.peaks = peaks;
                if (ds.loaded) resolveLoaded3DPeaksWithSpectrum(ds);
                ds.fittedPeaksTab = text;
                ds.appliedShift = { H: 0, N: 0 };
                ds.calibrationResult = null;
                ds.status = ds.loaded ? 'Deconvolved' : 'Peaks Loaded';
                const badgeStr = (ds.weakPeaks && ds.weakPeaks.length > 0)
                    ? `${peaks.length} + ${ds.weakPeaks.length} weak`
                    : `${peaks.length} peaks`;
                setSlotBadge(slotKey, badgeStr, 'deconvolved');
                appendAssignLog(`[peaks] Loaded ${peaks.length} peaks into ${ds.label} from ${file.name}`);
                if (assignState.active3dKey === slotKey) draw3dPeakSymbols();
            }

            const sel = document.getElementById('peak_table_spectrum_select');
            if (sel) sel.value = slotKey;

            if (!options.skipAutoCalibrate) {
                run_auto_calibration_all(false);
            }
            refreshCalibrationSummaryTable();
            update_peaks_table_assign();
            updateControlsAvailability();
            refreshOpenAssignmentCrossSections();
            setWasmMessage(`Loaded ${ds.peaks.length} peaks for ${ds.label}.`, 3500);
        } catch (err) {
            console.error(err);
            appendAssignLog(`[error] Failed to load peaks for ${ds.label}: ${err.message}`);
            if (!options.suppressAlerts) {
                alert(`Failed to load peaks for ${ds.label}: ${err.message}`);
            }
        }
    }

    async function load_weak_peaks(slotKey, file, options = {}) {
		const ds = assignState.datasets[slotKey];
        if (!ds || !file) return;
        try {
            const text = await file.text();
            const s0 = (ds.loaded && ds.planes.length > 0) ? ds.planes[0] : null;
            const weakPeaks = parse3DPeaksText(text, s0, ds.dimMap);
            if (weakPeaks.length === 0) throw new Error('No valid 3D peaks found in weak peak file.');

            if (ds.loaded) {
                resolveLoaded3DPeaksWithSpectrum(ds, weakPeaks);
                const sh = ds.appliedShift || { H: 0, N: 0 };
                if (sh.H !== 0 || sh.N !== 0) {
                    const hAxis = ds.dimMap ? ds.dimMap.H : 'x';
                    const nAxis = ds.dimMap ? ds.dimMap.N : 'y';
                    for (const p of weakPeaks) {
                        p.h_ppm += sh.H;
                        p.n_ppm += sh.N;
                        if (hAxis === 'x' && Number.isFinite(p.x_ppm)) p.x_ppm += sh.H;
                        else if (hAxis === 'y' && Number.isFinite(p.y_ppm)) p.y_ppm += sh.H;
                        else if (hAxis === 'z' && Number.isFinite(p.z_ppm)) p.z_ppm += sh.H;
                        if (nAxis === 'x' && Number.isFinite(p.x_ppm)) p.x_ppm += sh.N;
                        else if (nAxis === 'y' && Number.isFinite(p.y_ppm)) p.y_ppm += sh.N;
                        else if (nAxis === 'z' && Number.isFinite(p.z_ppm)) p.z_ppm += sh.N;
                    }
                }
            }

            ds.weakPeaks = weakPeaks;
            ds.weakPeaksFromFit = false;
            const badgeStr = ds.peaks.length > 0
                ? `${ds.peaks.length} + ${weakPeaks.length} weak`
                : `${weakPeaks.length} weak peaks`;
			setSlotBadge(slotKey, badgeStr, ds.peaks.length > 0 ? 'deconvolved' : 'loaded');
			appendAssignLog(`[weak-peaks] Loaded ${weakPeaks.length} weak peaks into ${ds.label} from ${file.name}`);

			if (assignState.active3dKey === slotKey) {
                draw3dPeakSymbols();
            }
            updateControlsAvailability();
            refreshOpenAssignmentCrossSections();
            if (!options.suppressToast) {
				setWasmMessage(`Loaded ${weakPeaks.length} ${ds.label} weak peaks from ${file.name}.`, 3500);
            }
        } catch (err) {
            console.error(err);
			appendAssignLog(`[error] Failed to load ${ds.label} weak peaks: ${err.message}`);
            if (!options.suppressAlerts) {
				alert(`Failed to load ${ds.label} weak peaks: ${err.message}`);
            }
        }
    }

    function load_hnca_weak_peaks(file, options = {}) {
		return load_weak_peaks('hnca', file, options);
    }

    function load_hncoca_weak_peaks(file, options = {}) {
		return load_weak_peaks('hncoca', file, options);
    }

    function redraw_weak_peaks_assign() {
        draw3dPeakSymbols();
        if (assignState.assignmentView && assignState.assignmentView.visible) {
            render_assignment_cross_sections();
        }
    }

    // -------------------------------------------------------------------------
    // Step 1 Folder Selection & Auto-Matching
    // -------------------------------------------------------------------------

    function matchFolderFileToSlot(file) {
        const rawName = String(file.name || '').toLowerCase();
        if (!rawName || rawName.startsWith('.')) return null;

        const dotIdx = rawName.lastIndexOf('.');
        if (dotIdx <= 0) return null;
        const ext = rawName.slice(dotIdx + 1);
        let rawStem = rawName.slice(0, dotIdx);
        // nmrPipe files may carry a double extension, e.g. hnca.ft3.pipe / hsqc.ft2.pipe
        if (ext === 'pipe') {
            rawStem = rawStem.replace(/\.(ft2|ft3|ucsf)$/, '');
        }
        // Canonicalize experiment-name aliases, e.g. N15HSQC / 15N_HSQC -> hsqc
        const canonicalizeStem = s => s.replace(/^(?:n15|15n)[-_]?hsqc(?=$|[-_])/, 'hsqc');
        const normStem = canonicalizeStem(rawStem.replace(/[()]/g, ''));

		const isGroundTruthName = /(?:^|[-_])(ground[-_]?truth|gt|assignments?)(?:[-_]|$)/.test(normStem);
		if ((ext === 'txt' || ext === 'tsv' || ext === 'csv') &&
			!/peaks?/.test(normStem) &&
			isGroundTruthName) {
			return {
				slotKey: 'ground_truth',
				role: 'ground_truth',
				priority: /^(ground[-_]?truth|gt|assignments?)$/.test(normStem) ? 0 : 1,
				file
			};
		}

        // Match longest keys first so hncaco/hncoca take priority over hnca/hnco
        const slotMatchRe = /^(hncoca|hncaco|hsqc|hnca|hnco)(?:$|[-_].*)/;
        let match = normStem.match(slotMatchRe);
        let slotKey = match ? match[1] : null;
        let matchedViaSubdir = false;

        if (!slotKey && file.webkitRelativePath) {
            const parts = String(file.webkitRelativePath).toLowerCase().split('/').slice(0, -1);
            for (const seg of parts) {
                const segNorm = canonicalizeStem(seg.replace(/[()]/g, ''));
                const m2 = segNorm.match(/^(hncoca|hncaco|hsqc|hnca|hnco)$/);
                if (m2) {
                    slotKey = m2[1];
                    matchedViaSubdir = true;
                    break;
                }
            }
        }

        if (!slotKey) return null;

        const isPeakExt = (ext === 'tab' || ext === 'list');
		if ((slotKey === 'hnca' || slotKey === 'hncoca') &&
			(isPeakExt || ext === 'txt') && /_weak[-_]?peaks?$/.test(normStem)) {
            return {
                slotKey,
                role: 'weak_peaks',
				priority: normStem === `${slotKey}_weak_peaks` ? 0 : 1,
                file
            };
        }
        if ((slotKey === 'hnca' || slotKey === 'hncoca') &&
            ext === 'txt' && normStem === `${slotKey}_weak`) {
            return {
                slotKey,
                role: 'weak_peaks',
                priority: 1,
                file
            };
        }
        const isPeakName = /_peaks?$|_fitted_peaks?$/.test(normStem);
		if (isPeakExt || (ext === 'txt' && (isPeakName || normStem === slotKey))) {
			return {
				slotKey,
				role: 'peaks',
				priority: normStem === `${slotKey}_peaks` ? 0 : (normStem === slotKey ? 1 : 2),
				file
			};
		}

        if (slotKey === 'hsqc') {
            if (ext === 'ft2' || ext === 'pipe' || ext === 'ucsf' || (ext === 'txt' && !isPeakName)) {
                return {
                    slotKey,
                    role: 'spectrum',
                    priority: normStem === 'hsqc' ? 0 : 1,
                    file
                };
            }
            return null;
        }

        if (ext === 'ft3' || ext === 'pipe' || ext === 'ucsf') {
            return {
                slotKey,
                role: 'spectrum3d',
                priority: normStem === slotKey ? 0 : 1,
                file
            };
        }
        if (ext === 'ft2' && (match || matchedViaSubdir)) {
            return {
                slotKey,
                role: 'spectrum3d_plane',
                priority: 2,
                file
            };
        }
        return null;
    }

    async function handleStep1FolderFiles(fileList) {
        const files = Array.from(fileList || []);
        if (files.length === 0) return;

        const plan = {};
        for (const def of SLOT_DEFS) {
            plan[def.key] = { spectrum: null, planes: [], peaks: null, weakPeaks: null };
        }
        let groundTruthMatch = null;

        for (const file of files) {
            const m = matchFolderFileToSlot(file);
            if (!m) continue;
            if (m.role === 'ground_truth') {
                if (!groundTruthMatch || m.priority < groundTruthMatch.priority) {
                    groundTruthMatch = m;
                }
                continue;
            }
            const slotPlan = plan[m.slotKey];
            if (m.role === 'weak_peaks') {
                if (!slotPlan.weakPeaks || m.priority < slotPlan.weakPeaks.priority) {
                    slotPlan.weakPeaks = m;
                }
            } else if (m.role === 'peaks') {
                if (!slotPlan.peaks || m.priority < slotPlan.peaks.priority) {
                    slotPlan.peaks = m;
                }
            } else if (m.role === 'spectrum' || m.role === 'spectrum3d') {
                if (!slotPlan.spectrum || m.priority < slotPlan.spectrum.priority) {
                    slotPlan.spectrum = m;
                }
            } else if (m.role === 'spectrum3d_plane') {
                slotPlan.planes.push(m.file);
            }
        }

        const statusEl = document.getElementById('step1_folder_status');
        const loadedSpectraLabels = [];
        const loadedPeaksLabels = [];

        setWasmMessage('Auto-matching and loading folder files...');
        appendAssignLog(`[folder] Scanning ${files.length} file(s) from selected folder...`);

        // 1. Load spectra first
        for (const def of SLOT_DEFS) {
            const p = plan[def.key];
            if (def.key === 'hsqc') {
                if (p.spectrum) {
                    await loadHsqcFile(p.spectrum.file);
                    loadedSpectraLabels.push(`${def.label} (${p.spectrum.file.name})`);
                }
            } else {
                if (p.spectrum) {
                    await load3dSlotFiles(def.key, [p.spectrum.file]);
                    loadedSpectraLabels.push(`${def.label} (${p.spectrum.file.name})`);
                } else if (p.planes.length > 0) {
                    await load3dSlotFiles(def.key, p.planes);
                    loadedSpectraLabels.push(`${def.label} (${p.planes.length} .ft2 planes)`);
                }
            }
        }

        // 2. Load peak lists (defer auto-calibration until all folder peaks are loaded)
        for (const def of SLOT_DEFS) {
            const p = plan[def.key];
            if (p.peaks) {
                await load_slot_peaks(def.key, p.peaks.file, { skipAutoCalibrate: true, suppressAlerts: true });
                loadedPeaksLabels.push(`${def.label} (${p.peaks.file.name})`);
            }
			if ((def.key === 'hnca' || def.key === 'hncoca') && p.weakPeaks) {
				await load_weak_peaks(def.key, p.weakPeaks.file, { suppressAlerts: true, suppressToast: true });
                loadedPeaksLabels.push(`${def.label} Weak (${p.weakPeaks.file.name})`);
            }
        }

        let loadedGtCount = 0;
        if (groundTruthMatch) {
            await loadGroundTruthFile(groundTruthMatch.file, { skipAutoCalibrate: true, suppressAlerts: true, suppressToast: true });
            loadedGtCount = assignState.groundTruth.length;
        }

        if (assignState.datasets.hsqc.peaks.length > 0 && (loadedPeaksLabels.length > 0 || loadedGtCount > 0)) {
            run_auto_calibration_all(false);
        }

        const totalMatched = loadedSpectraLabels.length + loadedPeaksLabels.length + (loadedGtCount > 0 ? 1 : 0);
        const summary = totalMatched > 0
            ? `Loaded ${loadedSpectraLabels.length} spectra, ${loadedPeaksLabels.length} peak list(s)${loadedGtCount > 0 ? `, ground truth (${loadedGtCount} residues)` : ''}.`
            : 'No matching spectrum or peak files found (expected e.g. hsqc.ft2 or N15HSQC.pipe, hsqc_peaks.txt or N15HSQC.txt, hnca.ft3 or HNCA.pipe, hnca_peaks.txt or HNCA.txt).';

        if (statusEl) {
            statusEl.style.color = totalMatched > 0 ? '#0f766e' : '#b45309';
            statusEl.innerText = summary;
        }
        appendAssignLog(`[folder] ${summary}`);
        setWasmMessage(summary, 5000);
    }

    async function collectDroppedFiles(dataTransfer) {
        const items = dataTransfer && dataTransfer.items ? Array.from(dataTransfer.items) : [];
        const entries = items
            .map(item => (typeof item.webkitGetAsEntry === 'function' ? item.webkitGetAsEntry() : null))
            .filter(Boolean);

        if (entries.length === 0) {
            return Array.from((dataTransfer && dataTransfer.files) || []);
        }

        const collected = [];
        const walkEntry = async (entry, prefix) => {
            if (entry.isFile) {
                const file = await new Promise((resolve, reject) => entry.file(resolve, reject));
                if (prefix && !file.webkitRelativePath) {
                    try {
                        Object.defineProperty(file, 'webkitRelativePath', { value: prefix + file.name });
                    } catch (e) { /* ignore non-configurable */ }
                }
                collected.push(file);
            } else if (entry.isDirectory) {
                const reader = entry.createReader();
                const readBatch = () => new Promise((resolve, reject) => reader.readEntries(resolve, reject));
                let batch = await readBatch();
                while (batch.length > 0) {
                    for (const child of batch) {
                        await walkEntry(child, prefix + entry.name + '/');
                    }
                    batch = await readBatch();
                }
            }
        };

        for (const entry of entries) {
            await walkEntry(entry, '');
        }
        return collected;
    }

    function download_active_peaks_list() {
        const sel = document.getElementById('peak_table_spectrum_select');
        const key = sel ? sel.value : 'hsqc';
        save_slot_peaks(key);
    }

    function update_2d_contour_levels_assign() {
        const hPos = (document.getElementById('color_hsqc_pos') || {}).value || '#ff8c00';
        const hNeg = (document.getElementById('color_hsqc_neg') || {}).value || '#ff00ff';

        const hsqc = assignState.datasets.hsqc;
        if (hsqc.loaded && hsqc.specHN) {
            hsqc.specHN.spectrum_color = hPos;
            hsqc.specHN.spectrum_color_negative = hNeg;
            hsqc.specHN.levels = calculateLevels(hsqc.specHN.noise_level, '2d');
            hsqc.specHN.negative_levels = calculateNegativeLevels(hsqc.specHN.noise_level, '2d');
            hsqc.specHN.cached_contour_pos = null;
            hsqc.specHN.cached_contour_neg = null;
            requestHsqcContours();
        }
    }

    function update_3d_contour_levels_assign() {
        const pPos = (document.getElementById('color_3d_pos') || {}).value || '#0000ff';
        const pNeg = (document.getElementById('color_3d_neg') || {}).value || '#00cc44';

        for (const key of SLOT_KEYS_3D) {
            const ds = assignState.datasets[key];
            if (!ds.loaded || ds.planes.length === 0) continue;
            const levels = calculateLevels(ds.planes[0].noise_level, '3d');
            const negLevels = calculateNegativeLevels(ds.planes[0].noise_level, '3d');
            for (const p of ds.planes) {
                p.spectrum_color = pPos;
                p.spectrum_color_negative = pNeg;
                p.levels = levels.slice();
                p.negative_levels = negLevels.slice();
            }
            if (ds.currentPlane2D) {
                ds.currentPlane2D.spectrum_color = pPos;
                ds.currentPlane2D.spectrum_color_negative = pNeg;
                ds.currentPlane2D.levels = levels.slice();
                ds.currentPlane2D.negative_levels = negLevels.slice();
                ds.currentPlane2D.cached_contour_pos = null;
                ds.currentPlane2D.cached_contour_neg = null;
            }
            if (ds.maxProjPlane2D) {
                ds.maxProjPlane2D.spectrum_color = pPos;
                ds.maxProjPlane2D.spectrum_color_negative = pNeg;
                ds.maxProjPlane2D.levels = calculateLevels(ds.maxProjPlane2D.noise_level, '3d');
                ds.maxProjPlane2D.negative_levels = calculateNegativeLevels(ds.maxProjPlane2D.noise_level, '3d');
                ds.maxProjPlane2D.cached_contour_pos = null;
                ds.maxProjPlane2D.cached_contour_neg = null;
            }
        }
        requestActive3dContours();
    }

    function update_all_contour_levels_assign() {
        update_2d_contour_levels_assign();
        update_3d_contour_levels_assign();
    }

    function reset_all_zoom_assign() {
        if (assignState.plotHsqc && typeof assignState.plotHsqc.resetzoom === 'function') {
            assignState.plotHsqc.resetzoom();
        } else if (assignState.plot3d && typeof assignState.plot3d.resetzoom === 'function') {
            assignState.plot3d.resetzoom();
        }
    }

    function pop_zoom_assign() {
        if (assignState.plotHsqc && typeof assignState.plotHsqc.popzoom === 'function') {
            assignState.plotHsqc.popzoom();
        } else if (assignState.plot3d && typeof assignState.plot3d.popzoom === 'function') {
            assignState.plot3d.popzoom();
        }
    }

    function toggle_peak_symbols_2d() {
        assignState.showPeakSymbols2D = !assignState.showPeakSymbols2D;
        const btn = document.getElementById('btn_toggle_peak_symbols_2d');
        if (btn) btn.innerText = assignState.showPeakSymbols2D ? 'Hide 2D Peaks' : 'Show 2D Peaks';
        drawHsqcPeakSymbols();
    }

    function toggle_peak_symbols_3d() {
        assignState.showPeakSymbols3D = !assignState.showPeakSymbols3D;
        const btn = document.getElementById('btn_toggle_peak_symbols_3d');
        if (btn) btn.innerText = assignState.showPeakSymbols3D ? 'Hide 3D Peaks' : 'Show 3D Peaks';
        draw3dPeakSymbols();
    }

    function redraw_all_peak_symbols_assign() {
        drawHsqcPeakSymbols();
        draw3dPeakSymbols();
    }

    function toggle_ground_truth_labels() {
        assignState.showGroundTruth = !assignState.showGroundTruth;
        const btn = document.getElementById('btn_toggle_ground_truth');
        if (btn) btn.innerText = assignState.showGroundTruth ? 'Hide Ground Truth' : 'Show Ground Truth';
        drawGroundTruthLabelsOnHsqc();
    }

    function redraw_ground_truth_labels() {
        drawGroundTruthLabelsOnHsqc();
    }

    // -------------------------------------------------------------------------
    // 1D 13C Assignment Cross Sections (HNCA & HN(CO)CA Sliding Strip Viewer)
    // -------------------------------------------------------------------------

    function buildAssignmentResidueTargets() {
        const cal = global.AssignCalibration;
        const hsqc = assignState.datasets.hsqc;
        const hsqcPeaks = (hsqc && Array.isArray(hsqc.peaks)) ? hsqc.peaks : [];
        const gtEntries = (assignState.groundTruth || []).filter(
            e => Number.isFinite(e.h_ppm) && Number.isFinite(e.n_ppm)
        );

        if (gtEntries.length > 0) {
            return gtEntries
                .slice()
                .sort((a, b) => a.index - b.index)
                .map(e => {
                    const matchedHsqc = cal.findNearestPeakHN(hsqcPeaks, e.h_ppm, e.n_ppm, 0.03, 0.30);
                    return {
                        label: e.label || `${e.index}${e.aa || ''}`,
                        index: e.index,
                        aa: e.aa || '',
                        hsqcH: matchedHsqc ? matchedHsqc.h_ppm : e.h_ppm,
                        hsqcN: matchedHsqc ? matchedHsqc.n_ppm : e.n_ppm,
                        hsqcMatched: !!matchedHsqc,
                        gtH: e.h_ppm,
                        gtN: e.n_ppm,
                        gtCa: Number.isFinite(e.ca) ? e.ca : null,
                        gtCaPrev: Number.isFinite(e.ca_prev) ? e.ca_prev : null,
                        gtCo: Number.isFinite(e.co) ? e.co : null,
                        gtCoPrev: Number.isFinite(e.co_prev) ? e.co_prev : null
                    };
                });
        }

        if (hsqcPeaks.length > 0) {
            return hsqcPeaks.map((p, idx) => ({
                label: `#${p.index || (idx + 1)}`,
                index: p.index || (idx + 1),
                aa: '',
                hsqcH: p.h_ppm,
                hsqcN: p.n_ppm,
                hsqcMatched: true,
                gtH: p.h_ppm,
                gtN: p.n_ppm,
                gtCa: null,
                gtCaPrev: null,
                gtCo: null,
                gtCoPrev: null
            }));
        }

        const combined3d = [
            ...(assignState.datasets.hnca.peaks || []),
            ...(assignState.datasets.hncoca.peaks || []),
            ...(assignState.datasets.hncaco.peaks || []),
            ...(assignState.datasets.hnco.peaks || [])
        ];
        const strips = cal.cluster3DPeaksToStrips(combined3d, 0.02, 0.20);
        return strips.map((s, idx) => ({
            label: `Strip ${idx + 1}`,
            index: idx + 1,
            aa: '',
            hsqcH: s.h,
            hsqcN: s.n,
            hsqcMatched: false,
            gtH: s.h,
            gtN: s.n,
            gtCa: null,
            gtCaPrev: null,
            gtCo: null,
            gtCoPrev: null
        }));
    }

    function extractDualTracesForSpectrum(ds, target) {
        if (!ds || !ds.loaded || !ds.planes || ds.planes.length === 0) return null;
        const cal = global.AssignCalibration;
        const hsqcTrace = cal.extract1DTraceCAtHN(ds.planes, ds.dimMap, target.hsqcH, target.hsqcN);
        const best3dPeak = cal.findNearestPeakHN(ds.peaks, target.hsqcH, target.hsqcN, 0.03, 0.30);
        let peak3dTrace = null;
        if (best3dPeak) {
            peak3dTrace = cal.extract1DTraceCAtHN(ds.planes, ds.dimMap, best3dPeak.h_ppm, best3dPeak.n_ppm);
            if (peak3dTrace) {
                peak3dTrace.peakH = best3dPeak.h_ppm;
                peak3dTrace.peakN = best3dPeak.n_ppm;
                peak3dTrace.peakC = best3dPeak.c_ppm;
            }
        }
        let reconHsqcTrace = null;
        let reconPeak3dTrace = null;
        if (Array.isArray(ds.peaks) && ds.peaks.length > 0 && typeof cal.extractReconstructed1DTraceCAtHN === 'function') {
            reconHsqcTrace = cal.extractReconstructed1DTraceCAtHN(ds.planes, ds.dimMap, ds.peaks, target.hsqcH, target.hsqcN);
            if (best3dPeak) {
                reconPeak3dTrace = cal.extractReconstructed1DTraceCAtHN(ds.planes, ds.dimMap, ds.peaks, best3dPeak.h_ppm, best3dPeak.n_ppm);
            }
        }
        let reconWeakHsqcTrace = null;
        let reconWeakPeak3dTrace = null;
        if (ds.weakPeaks?.length > 0 && typeof cal.extractReconstructed1DTraceCAtHN === 'function') {
            reconWeakHsqcTrace = cal.extractReconstructed1DTraceCAtHN(ds.planes, ds.dimMap, ds.weakPeaks, target.hsqcH, target.hsqcN);
            const bestWeak3dPeak = cal.findNearestPeakHN(ds.weakPeaks, target.hsqcH, target.hsqcN, 0.03, 0.30);
            if (bestWeak3dPeak) {
                reconWeakPeak3dTrace = cal.extractReconstructed1DTraceCAtHN(ds.planes, ds.dimMap, ds.weakPeaks, bestWeak3dPeak.h_ppm, bestWeak3dPeak.n_ppm);
            }
        }
        if (!hsqcTrace && !peak3dTrace && !reconHsqcTrace && !reconPeak3dTrace && !reconWeakHsqcTrace && !reconWeakPeak3dTrace) return null;
        return { hsqcTrace, peak3dTrace, reconHsqcTrace, reconPeak3dTrace, reconWeakHsqcTrace, reconWeakPeak3dTrace };
    }

    function estimateRobustTraceNoise(residues, key, fallbackNoise) {
        const samples = [];
        for (const item of (residues || [])) {
            const pack = item ? item[key] : null;
            const tr = pack ? (pack.peak3dTrace || pack.hsqcTrace) : null;
            if (!tr || !tr.points || tr.points.length < 8) continue;
            const absVals = tr.points.map(p => Math.abs(p.value)).filter(Number.isFinite).sort((a, b) => a - b);
            if (absVals.length >= 8) {
                const med = absVals[Math.floor(absVals.length * 0.5)];
                if (med > 0) samples.push(med * 1.4826);
            }
        }
        if (samples.length === 0) return Math.max(fallbackNoise || 1e-6, 1e-12);
        samples.sort((a, b) => a - b);
        const robust = samples[Math.floor(samples.length * 0.5)];
        return Math.max(robust, fallbackNoise || 0, 1e-12);
    }

    function buildAssignmentCrossSections() {
        const targets = buildAssignmentResidueTargets();
        const stripKeys = ['hnca', 'hncoca', 'hncaco', 'hnco'];
        const dsMap = {};
        for (const k of stripKeys) dsMap[k] = assignState.datasets[k];

        let caMin = Infinity, caMax = -Infinity;
        let coMin = Infinity, coMax = -Infinity;

        const residues = targets.map(t => {
            const out = { ...t };
            for (const k of stripKeys) {
                const pack = extractDualTracesForSpectrum(dsMap[k], t);
                out[k] = pack;
                if (!pack) continue;
                const isCo = (k === 'hncaco' || k === 'hnco');
                for (const tr of [pack.hsqcTrace, pack.peak3dTrace]) {
                    if (!tr) continue;
                    if (isCo) {
                        if (tr.cMin < coMin) coMin = tr.cMin;
                        if (tr.cMax > coMax) coMax = tr.cMax;
                    } else {
                        if (tr.cMin < caMin) caMin = tr.cMin;
                        if (tr.cMax > caMax) caMax = tr.cMax;
                    }
                }
            }
            return out;
        });

        // Apply robust volume noise estimate so plane-0 artifacts never distort SNR scaling
        for (const k of stripKeys) {
            const ds = dsMap[k];
            const fallback = (ds && ds.planes && ds.planes[0]) ? ds.planes[0].noise_level : 1e-6;
            const noise = estimateRobustTraceNoise(residues, k, fallback);
            for (const r of residues) {
                if (r[k]) {
                    if (r[k].hsqcTrace) r[k].hsqcTrace.noise = noise;
                    if (r[k].peak3dTrace) r[k].peak3dTrace.noise = noise;
                    if (r[k].reconHsqcTrace) r[k].reconHsqcTrace.noise = noise;
                    if (r[k].reconPeak3dTrace) r[k].reconPeak3dTrace.noise = noise;
                    if (r[k].reconWeakHsqcTrace) r[k].reconWeakHsqcTrace.noise = noise;
                    if (r[k].reconWeakPeak3dTrace) r[k].reconWeakPeak3dTrace.noise = noise;
                }
            }
        }

        const av = assignState.assignmentView;
        av.residues = residues;
        if (Number.isFinite(caMin) && Number.isFinite(caMax)) {
            av.cFullDomain = [caMax, caMin];
            if (!av.cDomain) av.cDomain = av.cFullDomain.slice();
        } else {
            av.cFullDomain = [75, 40];
            av.cDomain = [75, 40];
        }
        if (Number.isFinite(coMin) && Number.isFinite(coMax)) {
            av.coFullDomain = [coMax, coMin];
            if (!av.coDomain) av.coDomain = av.coFullDomain.slice();
        } else {
            av.coFullDomain = [185, 165];
            av.coDomain = [185, 165];
        }

        const maxStart = Math.max(0, residues.length - av.windowSize);
        av.windowStart = Math.max(0, Math.min(av.windowStart, maxStart));
        return residues;
    }

    function getScaledTracePoints(traceObj, useSnr) {
        if (!traceObj || !traceObj.points) return [];
        const denom = useSnr ? Math.max(traceObj.noise || 1e-6, 1e-12) : 1.0;
        if (denom === 1.0) return traceObj.points;
        return traceObj.points.map(pt => ({ ppm: pt.ppm, value: pt.value / denom }));
    }

    const CA_STRIP_SPECS = [
        { key: 'hnca', name: 'HNCA', shortTag: 'CA', color: '#2563eb' },
        { key: 'hncoca', name: 'HN(CO)CA', shortTag: 'CO', color: '#ea580c' }
    ];

    const CO_STRIP_SPECS = [
        { key: 'hncaco', name: 'HN(CA)CO', shortTag: 'CACO', color: '#7c3aed' },
        { key: 'hnco', name: 'HNCO', shortTag: 'CO', color: '#059669' }
    ];

    function buildStripCurves(item, useSnr, specsArg, useRecon = false) {
        const curves = [];
        const specs = specsArg || CA_STRIP_SPECS;
        const showReconWeak = assignState.assignmentView.showReconWeak || {};

        for (const sp of specs) {
            const pack = item[sp.key];
            if (!pack) continue;
            const hsqcTr = useRecon ? pack.reconHsqcTrace : pack.hsqcTrace;
            const peak3dTr = useRecon ? pack.reconPeak3dTrace : pack.peak3dTrace;
            const kindTag = useRecon ? 'Recon ' : '';
            if (hsqcTr) {
                curves.push({
                    label: `${kindTag}${sp.name} @ HSQC/GT`,
                    color: sp.color,
                    dashed: true,
                    opacity: 0.72,
                    strokeWidth: 1.3,
                    noise: hsqcTr.noise || 1,
                    points: getScaledTracePoints(hsqcTr, useSnr)
                });
            }
            if (peak3dTr) {
                curves.push({
                    label: `${kindTag}${sp.name} @ Best 3D`,
                    color: sp.color,
                    dashed: false,
                    opacity: 0.98,
                    strokeWidth: 1.8,
                    noise: peak3dTr.noise || 1,
                    points: getScaledTracePoints(peak3dTr, useSnr)
                });
            }
            if (useRecon && showReconWeak[sp.key] !== false &&
                (pack.reconWeakHsqcTrace || pack.reconWeakPeak3dTrace)) {
				const weakColor = getWeakPeakColor(sp.key);
                if (pack.reconWeakHsqcTrace) {
                    curves.push({
                        label: `Recon ${sp.name} Weak @ HSQC/GT`,
                        color: weakColor,
                        dashed: true,
                        opacity: 0.78,
                        strokeWidth: 1.4,
                        noise: pack.reconWeakHsqcTrace.noise || 1,
                        points: getScaledTracePoints(pack.reconWeakHsqcTrace, useSnr)
                    });
                }
                if (pack.reconWeakPeak3dTrace) {
                    curves.push({
                        label: `Recon ${sp.name} Weak @ Best 3D`,
                        color: weakColor,
                        dashed: false,
                        opacity: 0.98,
                        strokeWidth: 1.9,
                        noise: pack.reconWeakPeak3dTrace.noise || 1,
                        points: getScaledTracePoints(pack.reconWeakPeak3dTrace, useSnr)
                    });
                }
            }
        }
        return curves;
    }

    function computeAmplitudeDomainForCurves(curvesList, yDomain, useSnr) {
        const yMin = Math.min(yDomain[0], yDomain[1]);
        const yMax = Math.max(yDomain[0], yDomain[1]);
        let xMin = 0;
        let xMax = 0;
        let hasFinite = false;
        let maxRawNoise = 0;

        for (const curves of curvesList) {
            for (const c of curves) {
                if (c.noise > maxRawNoise) maxRawNoise = c.noise;
                const vis = c.points.filter(p => p.ppm >= yMin && p.ppm <= yMax);
                const src = vis.length > 0 ? vis : c.points;
                for (const pt of src) {
                    if (Number.isFinite(pt.value)) {
                        hasFinite = true;
                        if (pt.value < xMin) xMin = pt.value;
                        if (pt.value > xMax) xMax = pt.value;
                    }
                }
            }
        }

        if (!hasFinite) return [-2, 12];
        // Enforce a baseline floor (>= 10x noise) and mirror negative-dominant excursions onto the + side
        // so the zero baseline line is never pushed to or past the right edge of the plot.
        const minFloor = useSnr ? 10.0 : Math.max(10.0 * (maxRawNoise || 1e-6), 1e-6);
        const posMax = Math.max(0, xMax);
        const negMag = Math.max(0, -xMin);
        const rightBound = Math.max(posMax, negMag > posMax ? negMag : 0, minFloor);
        const leftBound = -Math.max(negMag, rightBound * 0.12);
        const span = Math.max(rightBound - leftBound, minFloor);
        return [leftBound - span * 0.06, rightBound + span * 0.10];
    }

	function normalizeCarbonShiftDomain(domain) {
		if (!Array.isArray(domain) || domain.length < 2 ||
			!Number.isFinite(domain[0]) || !Number.isFinite(domain[1])) {
			return domain;
		}
		return domain[0] >= domain[1] ? [domain[0], domain[1]] : [domain[1], domain[0]];
	}

    function renderAssignmentStripSvg(svgEl, item, yDomain, options) {
        if (!svgEl || typeof global.d3 === 'undefined') return;
		yDomain = normalizeCarbonShiftDomain(yDomain);
        const d3 = global.d3;
        const svg = d3.select(svgEl);
        svg.selectAll('*').remove();

        const rect = typeof svgEl.getBoundingClientRect === 'function' ? svgEl.getBoundingClientRect() : null;
        const width = Math.max(180, Math.floor((rect && rect.width) || svgEl.clientWidth || 220));
        const height = Math.max(360, Math.floor((rect && rect.height) || svgEl.clientHeight || 620));
        svg.attr('viewBox', `0 0 ${width} ${height}`).attr('preserveAspectRatio', 'none');
		const m = { left: 58, right: 14, top: 8, bottom: 68 };
        const plotWidth = Math.max(10, width - m.left - m.right);
        const plotHeight = Math.max(10, height - m.top - m.bottom);

        const curves = options.curves || buildStripCurves(item, options.useSnr);
        const yScale = d3.scaleLinear()
            .domain(yDomain)
            .range([m.top + plotHeight, m.top]);

		const baseXDomain = options.sharedXDomain || computeAmplitudeDomainForCurves([curves], yDomain, options.useSnr);
		const savedXDomain = assignState.assignmentView.xDomains[svgEl.id];
		const xDomain = savedXDomain && savedXDomain[0] < savedXDomain[1] ? savedXDomain : baseXDomain;
        const [xMin, xMax] = xDomain;

        const xScale = d3.scaleLinear()
            .domain([xMin, xMax])
            .range([m.left, m.left + plotWidth]);

        const formatAmpTick = v => {
            if (Math.abs(v) < 1e-12) return '0';
            if (Math.abs(v) >= 1e4 || Math.abs(v) < 0.01) return d3.format('.1e')(v);
            return d3.format('.3~g')(v);
        };

        const line = d3.line()
            .x(d => xScale(d.value))
            .y(d => yScale(d.ppm))
            .defined(d => Number.isFinite(d.ppm) && Number.isFinite(d.value));

        const clipId = 'clip-' + svgEl.id;
        svg.append('defs').append('clipPath')
            .attr('id', clipId)
            .append('rect')
            .attr('x', m.left)
            .attr('y', m.top)
            .attr('width', plotWidth)
            .attr('height', plotHeight);

        svg.append('g')
            .attr('transform', `translate(${m.left},0)`)
			.style('font-size', '14px')
            .call(d3.axisLeft(yScale).ticks(7));

        svg.append('g')
            .attr('transform', `translate(0,${m.top + plotHeight})`)
			.style('font-size', '14px')
            .call(d3.axisBottom(xScale).ticks(2).tickFormat(formatAmpTick));

		svg.append('text')
			.attr('class', 'assign-strip-xlabel')
			.attr('x', m.left + plotWidth / 2)
			.attr('y', height - 4)
			.attr('text-anchor', 'middle')
			.style('font-size', '16px')
			.style('font-weight', 'bold')
			.style('fill', '#334155')
			.text(options.useSnr ? 'SNR' : 'Intensity');

        const plotGroup = svg.append('g').attr('clip-path', `url(#${clipId})`);

        if (xMin < 0 && xMax > 0) {
            plotGroup.append('line')
                .attr('x1', xScale(0))
                .attr('x2', xScale(0))
                .attr('y1', m.top)
                .attr('y2', m.top + plotHeight)
                .attr('stroke', '#94a3b8')
                .attr('stroke-width', 1)
                .attr('stroke-dasharray', '2,2');
        }

        if (options.showGtMarkers) {
            const markers = [];
            if (options.markerMode === 'co') {
                if (Number.isFinite(item.gtCo)) markers.push({ ppm: item.gtCo, tag: 'CO', color: '#0f766e' });
                if (Number.isFinite(item.gtCoPrev)) markers.push({ ppm: item.gtCoPrev, tag: 'CO-1', color: '#9333ea' });
            } else {
                if (Number.isFinite(item.gtCa)) markers.push({ ppm: item.gtCa, tag: 'CA', color: '#0f766e' });
                if (Number.isFinite(item.gtCaPrev)) markers.push({ ppm: item.gtCaPrev, tag: 'CA-1', color: '#9333ea' });
            }
            for (const mk of markers) {
                const yy = yScale(mk.ppm);
                if (!Number.isFinite(yy) || yy < m.top || yy > m.top + plotHeight) continue;
                plotGroup.append('line')
                    .attr('x1', m.left)
                    .attr('x2', m.left + plotWidth)
                    .attr('y1', yy)
                    .attr('y2', yy)
                    .attr('stroke', mk.color)
                    .attr('stroke-width', 1)
                    .attr('stroke-dasharray', '3,3')
                    .attr('stroke-opacity', 0.7);
                plotGroup.append('text')
                    .attr('x', m.left + plotWidth - 2)
                    .attr('y', yy - 2)
                    .attr('text-anchor', 'end')
                    .attr('fill', mk.color)
                    .style('font-size', '9px')
                    .style('font-weight', 'bold')
                    .style('pointer-events', 'none')
                    .text(mk.tag);
            }
        }

        for (const c of curves) {
            const p = plotGroup.append('path')
                .datum(c.points)
                .attr('fill', 'none')
                .attr('stroke', c.color)
                .attr('stroke-width', c.strokeWidth)
                .attr('stroke-opacity', c.opacity)
                .attr('d', line);
            if (c.dashed) {
                p.attr('stroke-dasharray', '4,2');
            }
        }

        const domainProp = options.domainProp || 'cDomain';
        const onResetZoom = options.onResetZoom || reset_assignment_c_zoom;
		const xAxisY = m.top + plotHeight;

        svg.on('wheel', function (event) {
            const rect = svgEl.getBoundingClientRect();
			const mouseX = event.clientX - rect.left;
			const mouseY = event.clientY - rect.top;
			const zoomX = mouseY > xAxisY;
			const zoomY = mouseX < m.left;
			if (!zoomX && !zoomY) return;

			event.preventDefault();
            const k = event.deltaY > 0 ? 1.15 : 0.85;
			if (zoomX) {
				const pivot = xScale.invert(Math.max(m.left, Math.min(m.left + plotWidth, mouseX)));
				const low = xDomain[0];
				const high = xDomain[1];
				const span = high - low;
				const newSpan = span * k;
				const ratio = Math.abs(span) > 1e-12 ? (pivot - low) / span : 0.5;
				const newLow = pivot - newSpan * ratio;
				assignState.assignmentView.xDomains[svgEl.id] = [newLow, newLow + newSpan];
			} else {
				const pivotPpm = yScale.invert(Math.max(m.top, Math.min(xAxisY, mouseY)));
				const highPpm = yDomain[0];
				const lowPpm = yDomain[1];
				const span = highPpm - lowPpm;
				const newSpan = span * k;
				const ratio = Math.abs(span) > 1e-12 ? (pivotPpm - lowPpm) / span : 0.5;
				const newLow = pivotPpm - newSpan * ratio;
				assignState.assignmentView[domainProp] = [newLow + newSpan, newLow];
			}
            render_assignment_cross_sections();
        });

        svg.on('dblclick', function () {
			delete assignState.assignmentView.xDomains[svgEl.id];
            onResetZoom();
        });
    }

    function updateWindowNavControls(cfg, windowStart, sliceEnd, total, maxStart) {
        const infoEl = document.getElementById(cfg.infoId);
        if (infoEl) {
            infoEl.innerText = total > 0
                ? `Residues ${windowStart + 1}–${sliceEnd} of ${total}`
                : 'Residues 0–0 of 0';
        }
        const slider = document.getElementById(cfg.sliderId);
        if (slider) {
            slider.min = 0;
            slider.max = maxStart;
            slider.value = windowStart;
            slider.disabled = maxStart <= 0;
        }
        for (const [suffix, cond] of [['prev_1', windowStart <= 0], ['prev_5', windowStart <= 0], ['next_1', windowStart >= maxStart], ['next_5', windowStart >= maxStart]]) {
            const btn = document.getElementById(`btn_${cfg.navPrefix}_${suffix}`);
            if (btn) btn.disabled = cond;
        }
    }

    function renderStripRow(container, visibleItems, svgPrefix, yDomain, cfg, useRecon) {
        if (!container) return;
        container.replaceChildren();
        if (visibleItems.length === 0) return;

        const visibleCurves = visibleItems.map(item => buildStripCurves(item, cfg.useSnr, cfg.specs, useRecon));
        const sharedXDomain = cfg.sharedXScale ? computeAmplitudeDomainForCurves(visibleCurves, yDomain, cfg.useSnr) : null;
		const stripPlots = [];

        visibleItems.forEach((item, localIdx) => {
            const card = document.createElement('div');
            card.className = 'assign-strip-card';

            const header = document.createElement('div');
            header.className = 'assign-strip-header';
            header.textContent = useRecon ? `${item.label} (Recon)` : item.label;
            header.title = `Click to pan 2D/3D views to 1H=${item.hsqcH.toFixed(3)}, 15N=${item.hsqcN.toFixed(2)}`;
            header.onclick = () => {
                if (assignState.plotHsqc) {
                    assignState.plotHsqc.pan_to_center_ppm('x', item.hsqcH);
                    assignState.plotHsqc.pan_to_center_ppm('y', item.hsqcN);
                }
                if (assignState.plot3d) {
                    assignState.plot3d.pan_to_center_ppm('x', item.hsqcH);
                    assignState.plot3d.pan_to_center_ppm('y', item.hsqcN);
                }
            };

            const sub = document.createElement('div');
            sub.className = 'assign-strip-sub';
            const tags = [];
            for (const sp of cfg.specs) {
                const pack = item[sp.key];
                const has3d = useRecon ? (pack && pack.reconPeak3dTrace) : (pack && pack.peak3dTrace);
                const hasHq = useRecon ? (pack && pack.reconHsqcTrace) : !!pack;
                if (has3d) tags.push(`${sp.shortTag}:3D`);
                else if (hasHq) tags.push(`${sp.shortTag}:HQ`);
            }
            sub.textContent = `${item.hsqcH.toFixed(2)} / ${item.hsqcN.toFixed(1)} (${tags.join(', ') || 'none'})`;
            sub.title = sub.textContent;

            const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
            svg.id = `${svgPrefix}_${localIdx}`;
            svg.style.cssText = 'width: 100%; flex: 1 1 auto; min-height: 0; display: block;';
            svg.setAttribute('aria-label', `${useRecon ? 'Reconstructed ' : ''}${cfg.markerMode.toUpperCase()} 13C trace for ${item.label}`);

            card.append(header, sub, svg);
            container.appendChild(card);
			stripPlots.push({ svg, item, localIdx });
		});

		for (const { svg, item, localIdx } of stripPlots) {
            renderAssignmentStripSvg(svg, item, yDomain, {
                useSnr: cfg.useSnr,
                showGtMarkers: cfg.showGtMarkers,
                markerMode: cfg.markerMode,
                domainProp: cfg.domainProp,
                onResetZoom: cfg.onResetZoom,
                curves: visibleCurves[localIdx],
                sharedXDomain
            });
		}
    }

    function toggleReconWeakTrace(slotKey) {
        const av = assignState.assignmentView;
        if (!av.showReconWeak) av.showReconWeak = { hnca: true, hncoca: true };
        av.showReconWeak[slotKey] = av.showReconWeak[slotKey] === false ? true : false;
        render_assignment_cross_sections();
    }

    function updateReconWeakLegend(legend, specs) {
        if (!legend) return;
        const av = assignState.assignmentView;
        const show = av.showReconWeak || { hnca: true, hncoca: true };
        legend.replaceChildren();
        for (const { key, name } of specs) {
            const ds = assignState.datasets[key];
            if (!ds || !Array.isArray(ds.weakPeaks) || ds.weakPeaks.length === 0) continue;
            const visible = show[key] !== false;
            const color = visible ? getWeakPeakColor(key) : '#94a3b8';
            const label = `${name} Weak (Recon)`;
            const button = document.createElement('button');
            button.type = 'button';
            button.style.cssText = `border: 0; background: transparent; color: ${color}; cursor: pointer; padding: 0; font-size: 12px; text-decoration: ${visible ? 'none' : 'line-through'};`;
            button.textContent = label;
            button.title = `${visible ? 'Hide' : 'Show'} ${label}`;
            button.setAttribute('aria-pressed', visible ? 'true' : 'false');
            button.onclick = () => toggleReconWeakTrace(key);
            legend.appendChild(button);
        }
        legend.style.display = legend.children.length > 0 ? 'inline-flex' : 'none';
    }

    function renderStripListPanel(cfg) {
        const av = assignState.assignmentView;
        const cardEl = document.getElementById(cfg.cardId);
        const container = document.getElementById(cfg.listId);
        const reconHeader = cfg.reconHeaderId ? document.getElementById(cfg.reconHeaderId) : null;
        const reconContainer = cfg.reconListId ? document.getElementById(cfg.reconListId) : null;
        if (!container) return;

        const hasPanelSpectra = cfg.specs.some(sp => assignState.datasets[sp.key] && assignState.datasets[sp.key].loaded);
        if (cardEl) {
            cardEl.style.display = (av.visible && hasPanelSpectra) ? 'block' : 'none';
        }
        if (!av.visible || !hasPanelSpectra) {
            container.replaceChildren();
            if (reconContainer) {
                reconContainer.style.display = 'none';
                reconContainer.replaceChildren();
            }
            if (reconHeader) reconHeader.style.display = 'none';
            return;
        }

        const total = av.residues.length;
        const windowSize = av.windowSize || 5;
        const maxStart = Math.max(0, total - windowSize);
        const sliceEnd = Math.min(total, av.windowStart + windowSize);
        const visibleItems = av.residues.slice(av.windowStart, sliceEnd);

        updateWindowNavControls(cfg, av.windowStart, sliceEnd, total, maxStart);

		const yDomain = normalizeCarbonShiftDomain(av[cfg.domainProp] || av[cfg.fullDomainProp] || cfg.defaultDomain);
		av[cfg.domainProp] = yDomain.slice();
        renderStripRow(container, visibleItems, cfg.svgPrefix, yDomain, cfg, false);

        const hasReconSpectra = cfg.specs.some(sp => {
            const ds = assignState.datasets[sp.key];
            return ds && ds.loaded && (
                (Array.isArray(ds.peaks) && ds.peaks.length > 0) ||
                (Array.isArray(ds.weakPeaks) && ds.weakPeaks.length > 0)
            );
        });
        if (reconContainer) {
            if (hasReconSpectra && visibleItems.length > 0) {
                if (reconHeader) reconHeader.style.display = 'block';
                updateReconWeakLegend(reconHeader?.querySelector('.assignment-recon-legend'), cfg.specs);
                reconContainer.style.display = 'flex';
                renderStripRow(reconContainer, visibleItems, cfg.reconSvgPrefix, yDomain, cfg, true);
            } else {
                if (reconHeader) reconHeader.style.display = 'none';
                reconContainer.style.display = 'none';
                reconContainer.replaceChildren();
            }
        }
    }

    function render_assignment_cross_sections() {
        const av = assignState.assignmentView;
        const total = av.residues.length;
        const windowSize = av.windowSize || 5;
        const maxStart = Math.max(0, total - windowSize);
        av.windowStart = Math.max(0, Math.min(av.windowStart, maxStart));

        const useSnr = !!(document.getElementById('check_assignment_snr_norm') || { checked: true }).checked;
        const sharedXScale = !!(document.getElementById('check_assignment_shared_xscale') || { checked: false }).checked;
        const showCaMarkers = !!(document.getElementById('check_assignment_gt_markers') || { checked: true }).checked;
        const showCoMarkers = !!(document.getElementById('check_assignment_co_gt_markers') || { checked: true }).checked;

        renderStripListPanel({
            cardId: 'assignment_cross_section_card',
            listId: 'assignment_strip_list',
            reconHeaderId: 'assignment_recon_row_header',
            reconListId: 'assignment_recon_strip_list',
            infoId: 'assignment_window_info',
            sliderId: 'assignment_window_slider',
            navPrefix: 'assign',
            svgPrefix: 'assign_strip_svg',
            reconSvgPrefix: 'assign_recon_strip_svg',
            specs: CA_STRIP_SPECS,
            domainProp: 'cDomain',
            fullDomainProp: 'cFullDomain',
            defaultDomain: [75, 40],
            markerMode: 'ca',
            useSnr,
            sharedXScale,
            showGtMarkers: showCaMarkers,
            onResetZoom: reset_assignment_c_zoom
        });

        renderStripListPanel({
            cardId: 'assignment_co_cross_section_card',
            listId: 'assignment_co_strip_list',
            reconHeaderId: 'assignment_co_recon_row_header',
            reconListId: 'assignment_co_recon_strip_list',
            infoId: 'assignment_co_window_info',
            sliderId: 'assignment_co_window_slider',
            navPrefix: 'assign_co',
            svgPrefix: 'assign_co_strip_svg',
            reconSvgPrefix: 'assign_co_recon_strip_svg',
            specs: CO_STRIP_SPECS,
            domainProp: 'coDomain',
            fullDomainProp: 'coFullDomain',
            defaultDomain: [185, 165],
            markerMode: 'co',
            useSnr,
            sharedXScale,
            showGtMarkers: showCoMarkers,
            onResetZoom: reset_assignment_co_zoom
        });
    }

    function show_assignment_cross_sections() {
        const anyCStripLoaded = ['hnca', 'hncoca', 'hncaco', 'hnco'].some(k => assignState.datasets[k].loaded);
        if (!anyCStripLoaded) {
            alert('Please load 3D HNCA, HN(CO)CA, HN(CA)CO, and/or HNCO first.');
            return;
        }
        const residues = buildAssignmentCrossSections();
        if (residues.length === 0) {
            alert('Please load a Ground Truth assignment file or deconvolve/load HSQC peaks first.');
            return;
        }

        assignState.assignmentView.visible = true;
        render_assignment_cross_sections();
        const firstVisible = ['assignment_cross_section_card', 'assignment_co_cross_section_card']
            .map(id => document.getElementById(id))
            .find(el => el && el.style.display !== 'none');
        if (firstVisible && typeof firstVisible.scrollIntoView === 'function') {
            firstVisible.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        }
        if (typeof global.requestAnimationFrame === 'function') {
            global.requestAnimationFrame(() => {
                if (assignState.assignmentView && assignState.assignmentView.visible) {
                    render_assignment_cross_sections();
                }
            });
        }
        appendAssignLog(`[assign-1d] Pre-extracted 1D 13C traces for ${residues.length} residues (showing ${Math.min(5, residues.length)} per window).`);
        setWasmMessage(`Prepared ${residues.length} 1D 13C assignment cross sections.`, 4000);
    }

    function slide_assignment_window(delta) {
        const av = assignState.assignmentView;
        if (!av.residues || av.residues.length === 0) return;
        const maxStart = Math.max(0, av.residues.length - av.windowSize);
        const next = Math.max(0, Math.min(maxStart, av.windowStart + (parseInt(delta, 10) || 0)));
        if (next === av.windowStart) return;
        av.windowStart = next;
        render_assignment_cross_sections();
    }

    function jump_assignment_window(startIdx) {
        const av = assignState.assignmentView;
        if (!av.residues || av.residues.length === 0) return;
        const maxStart = Math.max(0, av.residues.length - av.windowSize);
        const next = Math.max(0, Math.min(maxStart, parseInt(startIdx, 10) || 0));
        if (next === av.windowStart) return;
        av.windowStart = next;
        render_assignment_cross_sections();
    }

    function reset_assignment_c_zoom() {
        const av = assignState.assignmentView;
        if (!av.cFullDomain) return;
		av.cDomain = normalizeCarbonShiftDomain(av.cFullDomain).slice();
		Object.keys(av.xDomains).filter(id => id.startsWith('assign_strip_') || id.startsWith('assign_recon_strip_'))
			.forEach(id => delete av.xDomains[id]);
        render_assignment_cross_sections();
    }

    function reset_assignment_co_zoom() {
        const av = assignState.assignmentView;
        if (!av.coFullDomain) return;
		av.coDomain = normalizeCarbonShiftDomain(av.coFullDomain).slice();
		Object.keys(av.xDomains).filter(id => id.startsWith('assign_co_strip_') || id.startsWith('assign_co_recon_strip_'))
			.forEach(id => delete av.xDomains[id]);
        render_assignment_cross_sections();
    }

    function export_assignment_traces_json() {
        const av = assignState.assignmentView;
        if (!av.residues || av.residues.length === 0) {
            alert('No pre-extracted assignment 1D traces available.');
            return;
        }
        const payload = {
            format: 'colmarvista-assignment-13c-traces',
            version: 1,
            cFullDomain: av.cFullDomain,
            residueCount: av.residues.length,
            residues: av.residues
        };
        const json = JSON.stringify(payload);
        const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = 'assignment_13c_traces.json';
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
        appendAssignLog(`[assign-1d] Saved ${av.residues.length} pre-extracted 13C traces to assignment_13c_traces.json`);
    }

    function toggle_peak_window_visibility() {
        const el = document.getElementById('peak_area_assign');
        if (el) el.style.display = el.style.display === 'none' || !el.style.display ? 'block' : 'none';
    }

    function toggle_log_window_visibility() {
        const el = document.getElementById('log_area_assign');
        if (el) el.style.display = el.style.display === 'none' || !el.style.display ? 'block' : 'none';
    }

    function toggle_assign_log_minimize() {
        const logArea = document.getElementById('log_area_assign');
        const logTextarea = document.getElementById('log');
        const minBtn = document.getElementById('btn_minimize_log_assign');
        if (!logArea || !logTextarea || !minBtn) return;

        if (logTextarea.style.display === 'none') {
            logTextarea.style.display = 'block';
            logArea.style.height = logArea.dataset.lastHeight || '260px';
            logArea.style.width = logArea.dataset.lastWidth || '480px';
            logArea.style.resize = 'both';
            minBtn.innerText = '—';
        } else {
            logArea.dataset.lastHeight = logArea.offsetHeight + 'px';
            logArea.dataset.lastWidth = logArea.offsetWidth + 'px';
            logTextarea.style.display = 'none';
            logArea.style.height = 'auto';
            logArea.style.width = '280px';
            logArea.style.resize = 'none';
            minBtn.innerText = '□';
        }
    }

    function close_assign_log() {
        const el = document.getElementById('log_area_assign');
        if (el) el.style.display = 'none';
    }

    function clear_assign_log() {
        const el = document.getElementById('log');
        if (el) el.value = '';
    }

    function toggle_peak_area_assign_minimize() {
        const el = document.getElementById('peak_area_assign');
        if (el) el.style.display = 'none';
    }

    function makeFloatingWindowDraggable(winId, handleId) {
        const winEl = document.getElementById(winId);
        const handleEl = document.getElementById(handleId);
        if (!winEl || !handleEl) return;
        let offsetX = 0, offsetY = 0, dragging = false;
        handleEl.addEventListener('mousedown', e => {
            if (e.target.tagName === 'BUTTON') return;
            dragging = true;
            const rect = winEl.getBoundingClientRect();
            offsetX = e.clientX - rect.left;
            offsetY = e.clientY - rect.top;
            winEl.style.right = 'auto';
            e.preventDefault();
        });
        document.addEventListener('mousemove', e => {
            if (!dragging) return;
            winEl.style.left = Math.max(0, e.clientX - offsetX) + 'px';
            winEl.style.top = Math.max(0, e.clientY - offsetY) + 'px';
        });
        document.addEventListener('mouseup', () => { dragging = false; });
    }

    // -------------------------------------------------------------------------
    // Initialization & Event Binding
    // -------------------------------------------------------------------------

    document.addEventListener('DOMContentLoaded', () => {
        if (typeof $ !== 'undefined' && $('#navbar-placeholder').length) {
            $('#navbar-placeholder').load('navbar.html', () => {
                if (!global.colmar1dSwitchUiMode && !global.colmarSwitchUiMode && !global.colmar2d3dSwitchUiMode) {
                    const cb = document.getElementById('navbar_windows_ui_checkbox');
                    const lbl = document.getElementById('navbar_windows_ui_label');
                    if (cb) { cb.checked = false; cb.disabled = true; }
                    if (lbl) {
                        lbl.style.color = '#888';
                        lbl.style.opacity = '0.55';
                        lbl.style.cursor = 'not-allowed';
                        lbl.title = 'Windows UI is not available on this page.';
                    }
                }
            });
        }

        if (global.Worker) {
            assignState.contourWorker = new Worker('js/shared/contour_worker_2d.js');
            assignState.contourWorker.onmessage = handleContourWorkerMessage;
        }

        const folderInput = document.getElementById('folder_step1');
        if (folderInput) {
            folderInput.addEventListener('change', e => {
                if (e.target.files && e.target.files.length > 0) {
                    handleStep1FolderFiles(e.target.files);
                    e.target.value = '';
                }
            });
        }

        const gtInput = document.getElementById('file_ground_truth');
        if (gtInput) {
            gtInput.addEventListener('change', e => {
                if (e.target.files && e.target.files.length > 0) {
                    loadGroundTruthFile(e.target.files[0]);
                    e.target.value = '';
                }
            });
        }

        const folderPicker = document.getElementById('step1_folder_picker');
        const step1Card = document.getElementById('step1_upload_card');
        if (step1Card && folderInput) {
            step1Card.addEventListener('click', e => {
                if (e.target === step1Card || (e.target.classList && e.target.classList.contains('slot-grid'))) {
                    folderInput.click();
                }
            });
            step1Card.addEventListener('dragover', e => {
                if (!e.target.closest('.slot-box, #step1_folder_picker')) {
                    e.preventDefault();
                }
            });
            step1Card.addEventListener('drop', async e => {
                if (e.target.closest('.slot-box, #step1_folder_picker')) return;
                e.preventDefault();
                const droppedFiles = await collectDroppedFiles(e.dataTransfer);
                if (droppedFiles.length > 0) {
                    handleStep1FolderFiles(droppedFiles);
                }
            });
        }
        if (folderPicker) {
            folderPicker.addEventListener('dragover', e => {
                e.preventDefault();
                folderPicker.style.background = '#dbeafe';
                folderPicker.style.borderColor = '#2563eb';
            });
            folderPicker.addEventListener('dragleave', () => {
                folderPicker.style.background = '#eff6ff';
                folderPicker.style.borderColor = '#60a5fa';
            });
            folderPicker.addEventListener('drop', async e => {
                e.preventDefault();
                folderPicker.style.background = '#eff6ff';
                folderPicker.style.borderColor = '#60a5fa';
                const droppedFiles = await collectDroppedFiles(e.dataTransfer);
                if (droppedFiles.length > 0) {
                    handleStep1FolderFiles(droppedFiles);
                }
            });
        }

        for (const def of SLOT_DEFS) {
            const fileInput = document.getElementById('file_' + def.key);
            if (fileInput) {
                fileInput.addEventListener('change', e => {
                    if (e.target.files && e.target.files.length > 0) {
                        handleSlotFiles(def.key, e.target.files);
                    }
                });
            }
            const peakInput = document.getElementById('peak_file_' + def.key);
            if (peakInput) {
                peakInput.addEventListener('change', e => {
                    if (e.target.files && e.target.files.length > 0) {
                        load_slot_peaks(def.key, e.target.files[0]);
                        e.target.value = '';
                    }
                });
            }
			if (def.key === 'hnca' || def.key === 'hncoca') {
				const weakPeakInput = document.getElementById('weak_peak_file_' + def.key);
                if (weakPeakInput) {
                    weakPeakInput.addEventListener('change', e => {
                        if (e.target.files && e.target.files.length > 0) {
							load_weak_peaks(def.key, e.target.files[0]);
                            e.target.value = '';
                        }
                    });
                }
            }
            const box = document.getElementById('slot_' + def.key);
            if (box) {
                box.addEventListener('dragover', e => { e.preventDefault(); box.classList.add('drag-over'); });
                box.addEventListener('dragleave', () => box.classList.remove('drag-over'));
                box.addEventListener('drop', e => {
                    e.preventDefault();
                    box.classList.remove('drag-over');
                    if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length > 0) {
                        handleSlotFiles(def.key, e.dataTransfer.files);
                    }
                });
            }
        }

        const slider = document.getElementById('slice_slider_3d');
        if (slider) {
            slider.addEventListener('input', e => setActive3dSlice(parseInt(e.target.value, 10)));
        }
        const prevBtn = document.getElementById('prev_slice_3d');
        if (prevBtn) {
            prevBtn.addEventListener('click', () => {
                const ds = assignState.active3dKey ? assignState.datasets[assignState.active3dKey] : null;
                if (ds && ds.currentSliceIndex > 0) setActive3dSlice(ds.currentSliceIndex - 1);
            });
        }
        const nextBtn = document.getElementById('next_slice_3d');
        if (nextBtn) {
            nextBtn.addEventListener('click', () => {
                const ds = assignState.active3dKey ? assignState.datasets[assignState.active3dKey] : null;
                if (ds && ds.currentSliceIndex < ds.thirdDimCount - 1) setActive3dSlice(ds.currentSliceIndex + 1);
            });
        }

        makeFloatingWindowDraggable('log_area_assign', 'log_area_assign_header');
        makeFloatingWindowDraggable('peak_area_assign', 'peak_area_assign_header');
        const stripContainers = [
            document.getElementById('assignment_strip_list'),
            document.getElementById('assignment_recon_strip_list'),
            document.getElementById('assignment_co_strip_list'),
            document.getElementById('assignment_co_recon_strip_list')
        ].filter(Boolean);
        let syncingStripScroll = false;
        for (const src of stripContainers) {
            src.addEventListener('scroll', () => {
                if (syncingStripScroll) return;
                syncingStripScroll = true;
                for (const dst of stripContainers) {
                    if (dst !== src) dst.scrollLeft = src.scrollLeft;
                }
                syncingStripScroll = false;
            });
        }

		const hsqcPlotContainer = document.getElementById('vis_parent_hsqc');
		const threeDPlotContainer = document.getElementById('vis_parent_3d');
		if (typeof global.ResizeObserver === 'function' && hsqcPlotContainer && threeDPlotContainer) {
			let linkedPlotRaf = 0;
			let lastLinkedSize = '';
			let activeResizePlot = null;
			let activeResizeTimer = 0;
			const trackResizePlot = event => {
				activeResizePlot = event.currentTarget;
				if (activeResizeTimer) clearTimeout(activeResizeTimer);
			};
			hsqcPlotContainer.addEventListener('pointerdown', trackResizePlot);
			threeDPlotContainer.addEventListener('pointerdown', trackResizePlot);
			window.addEventListener('pointerup', () => {
				if (activeResizeTimer) clearTimeout(activeResizeTimer);
				activeResizeTimer = setTimeout(() => {
					activeResizePlot = null;
					activeResizeTimer = 0;
				}, 150);
			});
			const plotResizeObserver = new ResizeObserver(entries => {
				const candidates = entries.filter(entry =>
					entry.target === hsqcPlotContainer || entry.target === threeDPlotContainer
				);
				const source = activeResizePlot
					? candidates.find(entry => entry.target === activeResizePlot)
					: candidates[0];
				if (!source) return;
				const sourceRect = source.target.getBoundingClientRect();
				const peer = source.target === hsqcPlotContainer ? threeDPlotContainer : hsqcPlotContainer;
				const width = Math.round(sourceRect.width);
				const height = Math.round(sourceRect.height);
				const sizeKey = `${width}x${height}`;

				const peerRect = peer.getBoundingClientRect();
				if (Math.abs(peerRect.width - width) > 0.5 || Math.abs(peerRect.height - height) > 0.5) {
					peer.style.width = width;
					peer.style.height = height;
				}
				if (sizeKey === lastLinkedSize) return;
				lastLinkedSize = sizeKey;
				if (linkedPlotRaf) cancelAnimationFrame(linkedPlotRaf);
				linkedPlotRaf = requestAnimationFrame(() => {
					linkedPlotRaf = 0;
					resizeAssignmentPlots();
				});
			});
			plotResizeObserver.observe(hsqcPlotContainer);
			plotResizeObserver.observe(threeDPlotContainer);
		}

        if (typeof global.ResizeObserver === 'function' && stripContainers.length > 0) {
            let lastStripW = 0;
            let stripRaf = 0;
            const ro = new ResizeObserver(entries => {
                if (!assignState.assignmentView || !assignState.assignmentView.visible) return;
                const w = entries[0] ? Math.round(entries[0].contentRect.width) : 0;
                if (w > 0 && Math.abs(w - lastStripW) > 2) {
                    lastStripW = w;
                    if (stripRaf) cancelAnimationFrame(stripRaf);
                    stripRaf = requestAnimationFrame(() => render_assignment_cross_sections());
                }
            });
            for (const el of stripContainers) ro.observe(el);
        }
        refreshCalibrationSummaryTable();
        updateControlsAvailability();
    });

    // Expose handlers referenced by HTML onclick/onchange attributes and inspection
    global.assignState = assignState;
    global.deconvolve_slot = deconvolve_slot;
    global.deconvolve_all_loaded = deconvolve_all_loaded;
    global.run_auto_calibration_all = run_auto_calibration_all;
    global.applyManualCalibration = applyManualCalibration;
    global.resetCalibrationShift = resetCalibrationShift;
    global.select_active_3d_slot = select_active_3d_slot;
    global.toggle_3d_max_projection = toggle_3d_max_projection;
    global.refresh_3d_plane_view = render3dPlanePlot;
    global.update_2d_contour_levels_assign = update_2d_contour_levels_assign;
    global.update_3d_contour_levels_assign = update_3d_contour_levels_assign;
    global.update_all_contour_levels_assign = update_all_contour_levels_assign;
    global.reset_all_zoom_assign = reset_all_zoom_assign;
    global.pop_zoom_assign = pop_zoom_assign;
    global.toggle_peak_symbols_2d = toggle_peak_symbols_2d;
    global.toggle_peak_symbols_3d = toggle_peak_symbols_3d;
    global.redraw_all_peak_symbols_assign = redraw_all_peak_symbols_assign;
    global.redraw_weak_peaks_assign = redraw_weak_peaks_assign;
    global.load_hnca_weak_peaks = load_hnca_weak_peaks;
    global.load_hncoca_weak_peaks = load_hncoca_weak_peaks;
    global.parseGroundTruthAssignmentText = parseGroundTruthAssignmentText;
    global.loadGroundTruthFile = loadGroundTruthFile;
    global.toggle_ground_truth_labels = toggle_ground_truth_labels;
    global.redraw_ground_truth_labels = redraw_ground_truth_labels;
    global.computeAmplitudeDomainForCurves = computeAmplitudeDomainForCurves;
    global.buildStripCurves = buildStripCurves;
    global.buildAssignmentCrossSections = buildAssignmentCrossSections;
    global.show_assignment_cross_sections = show_assignment_cross_sections;
    global.slide_assignment_window = slide_assignment_window;
    global.jump_assignment_window = jump_assignment_window;
    global.render_assignment_cross_sections = render_assignment_cross_sections;
    global.reset_assignment_c_zoom = reset_assignment_c_zoom;
    global.reset_assignment_co_zoom = reset_assignment_co_zoom;
    global.export_assignment_traces_json = export_assignment_traces_json;
    global.update_peaks_table_assign = update_peaks_table_assign;
    global.download_active_peaks_list = download_active_peaks_list;
    global.save_slot_peaks = save_slot_peaks;
    global.load_slot_peaks = load_slot_peaks;
    global.toggle_peak_window_visibility = toggle_peak_window_visibility;
    global.toggle_log_window_visibility = toggle_log_window_visibility;
    global.toggle_assign_log_minimize = toggle_assign_log_minimize;
    global.close_assign_log = close_assign_log;
    global.clear_assign_log = clear_assign_log;
    global.toggle_peak_area_assign_minimize = toggle_peak_area_assign_minimize;
})(window);
