/**
 * index_assign.js
 *
 * Controller for COLMARvista Assign (index_assign.html):
 * - Step 1: 5 spectrum upload slots (2D HSQC, 3D HNCA, 3D HN(CO)CA, 3D HNCO, 3D HNCACB)
 * - Side-by-side synced 2D plots: Left = 2D HSQC, Right = Active 3D (1H, 15N) plane + optional HSQC overlay
 * - Step 2: 2D (DEEP Picker + Voigt v2) and 3D (pick_and_fit_3d) deconvolution (no FID processing)
 * - Automatic 1H and 15N calibration of all deconvolved 3D spectra relative to 2D HSQC
 */

var mathTool = new ldwmath();

(function (global) {
    'use strict';

    const SLOT_DEFS = [
        { key: 'hsqc', label: '2D HSQC', kind: '2d' },
        { key: 'hnca', label: '3D HNCA', kind: '3d' },
        { key: 'hncoca', label: '3D HN(CO)CA', kind: '3d' },
        { key: 'hnco', label: '3D HNCO', kind: '3d' },
        { key: 'hncacb', label: '3D HNCACB', kind: '3d' }
    ];

    const SLOT_KEYS_3D = ['hnca', 'hncoca', 'hnco', 'hncacb'];

    const assignState = {
        datasets: {},
        active3dKey: null,
        plotHsqc: null,
        plot3d: null,
        contourWorker: null,
        wasm2dRunner: null,
        showPeakSymbols: true,
        isSyncingPlots: false,
        isDeconvolving: false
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
            cPpm: 0,
            fittedPeaksTab: '',
            peaks: [],
            appliedShift: { H: 0, N: 0 },
            calibrationResult: null,
            status: 'Empty'
        };
    }

    // -------------------------------------------------------------------------
    // Logging & UI Status Helpers
    // -------------------------------------------------------------------------

    function appendAssignLog(msg) {
        const area = document.getElementById('log_area_assign');
        if (area && area.style.display === 'none' && String(msg).includes('[error]')) {
            area.style.display = 'block';
        }
        const logEl = document.getElementById('log');
        if (logEl) {
            logEl.value += String(msg) + '\n';
            logEl.scrollTop = logEl.scrollHeight;
        }
    }

    function setWasmMessage(text, autoClearMs = 0) {
        const el = document.getElementById('webassembly_message');
        if (!el) return;
        el.innerText = text || '';
        if (autoClearMs > 0 && text) {
            setTimeout(() => {
                if (el.innerText === text) el.innerText = '';
            }, autoClearMs);
        }
    }

    function setContourMessage(text, autoClearMs = 0) {
        const el = document.getElementById('contour_message');
        if (!el) return;
        el.innerText = text || '';
        if (autoClearMs > 0 && text) {
            setTimeout(() => {
                if (el.innerText === text) el.innerText = '';
            }, autoClearMs);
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

            if (def.kind === '3d') {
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

        const recalBtn = document.getElementById('btn_recalibrate_all');
        if (recalBtn) recalBtn.disabled = !(hsqcDeconvolved && any3dDeconvolved) || assignState.isDeconvolving;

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

    function calculateLevels(noise, scaleOverride, count = 30) {
        const mulInput = document.getElementById('contour_start_multiplier');
        const scaleInput = document.getElementById('contour_scale_factor');
        const mul = (mulInput && parseFloat(mulInput.value) > 0) ? parseFloat(mulInput.value) : 6.0;
        const scale = scaleOverride || ((scaleInput && parseFloat(scaleInput.value) > 1.0) ? parseFloat(scaleInput.value) : 1.4);
        const levels = [];
        let cur = Math.max(noise, 1e-12) * mul;
        for (let i = 0; i < count; i++) {
            levels.push(cur);
            cur *= scale;
        }
        return levels;
    }

    function calculateNegativeLevels(noise, scaleOverride, count = 30) {
        return calculateLevels(noise, scaleOverride, count).map(v => -v);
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
            bottom: Math.round(70 * scale),
            left: Math.round(85 * scale)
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
            norm.specHN.levels = calculateLevels(norm.specHN.noise_level);
            norm.specHN.negative_levels = calculateNegativeLevels(norm.specHN.noise_level);
            norm.specHN.cached_contour_pos = null;
            norm.specHN.cached_contour_neg = null;

            ds.loaded = true;
            ds.fileName = file.name;
            ds.rawSpec = rawSpec;
            ds.specHN = norm.specHN;
            ds.dimMap = norm.dimMap;
            ds.pickedPeaksTab = '';
            ds.fittedPeaksTab = '';
            ds.peaks = [];
            ds.status = 'Loaded';

            const hMeta = global.AssignCalibration.getAxisMeta(norm.specHN, 'x');
            const nMeta = global.AssignCalibration.getAxisMeta(norm.specHN, 'y');
            const hEnd = hMeta.ppm_start + hMeta.ppm_step * hMeta.n;
            const nEnd = nMeta.ppm_start + nMeta.ppm_step * nMeta.n;

            document.getElementById('meta_hsqc').innerText =
                `${file.name} (${norm.specHN.n_direct}×${norm.specHN.n_indirect}, 1H: ${hMeta.ppm_start.toFixed(2)}..${hEnd.toFixed(2)}, 15N: ${nMeta.ppm_start.toFixed(2)}..${nEnd.toFixed(2)} ppm)` +
                (norm.transposed ? ' [transposed to 1H-15N]' : '');

            const sub = document.getElementById('hsqc_plot_subtitle');
            if (sub) sub.innerText = `${file.name} | Noise: ${norm.specHN.noise_level.toExponential(2)}`;

            setSlotBadge('hsqc', 'Loaded', 'loaded');
            appendAssignLog(`[load] 2D HSQC loaded: ${file.name} (${norm.specHN.n_direct}x${norm.specHN.n_indirect})`);

            updateControlsAvailability();
            initOrUpdateHsqcPlot();
            requestHsqcContours();
            refreshCalibrationSummaryTable();
            update_peaks_table_assign();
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
            const levels = calculateLevels(noise);
            const negLevels = calculateNegativeLevels(noise);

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

            ds.loaded = true;
            ds.fileName = fileName;
            ds.planes = planes;
            ds.dimMap = dimMap;
            ds.thirdDimCount = thirdDimCount;
            ds.currentSliceIndex = initialSlice;
            ds.fittedPeaksTab = '';
            ds.peaks = [];
            ds.appliedShift = { H: 0, N: 0 };
            ds.calibrationResult = null;
            ds.status = 'Loaded';

            const extracted = global.AssignCalibration.extract3DPlaneHN(planes, dimMap, initialSlice);
            ds.currentPlane2D = extracted.planeSpec;
            ds.cPpm = extracted.cPpm;

            const metaEl = document.getElementById('meta_' + slotKey);
            if (metaEl) {
                metaEl.innerText = `${fileName} | Axes x:${dimMap.nuclei.x}, y:${dimMap.nuclei.y}, z:${dimMap.nuclei.z} | ${s0.n_direct}×${s0.n_indirect}×${planes.length}`;
            }

            setSlotBadge(slotKey, 'Loaded', 'loaded');
            appendAssignLog(`[load] ${ds.label} loaded: ${fileName}, dimMap=${JSON.stringify(dimMap)}, initial 13C slice=${initialSlice + 1}/${thirdDimCount} (${ds.cPpm.toFixed(2)} ppm)`);

            if (!assignState.active3dKey) {
                assignState.active3dKey = slotKey;
            }
            updateControlsAvailability();
            select_active_3d_slot(assignState.active3dKey);
            refreshCalibrationSummaryTable();
            update_peaks_table_assign();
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
        const fontSize = 22;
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
        if (!ds || !ds.loaded || !ds.currentPlane2D) return;
        assignState.plot3d = initPlotInstance(
            'vis_parent_3d', 'canvas_3d_plane', 'visualization_3d_plane', 'infor_3d_plane', ds.currentPlane2D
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
    }

    function handleSyncedPlotChange(sourcePlot) {
        if (assignState.isSyncingPlots) return;
        assignState.isSyncingPlots = true;
        try {
            if (typeof sourcePlot.draw_extra_peaks === 'function') {
                sourcePlot.draw_extra_peaks();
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

    function renderSpectraToPlot(plot, spectraList) {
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
        plot.contour_plot.spectral_order = orderList;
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

    function requestActive3dContours() {
        const ds = assignState.active3dKey ? assignState.datasets[assignState.active3dKey] : null;
        if (!ds || !ds.loaded || !ds.currentPlane2D) return;
        setContourMessage(`Calculating ${ds.label} (1H, 15N) plane contours...`, 8000);
        requestContourJob(ds.currentPlane2D, 0, '3d_' + ds.key, ds.currentSliceIndex);
        requestContourJob(ds.currentPlane2D, 1, '3d_' + ds.key, ds.currentSliceIndex);
    }

    function handleContourWorkerMessage(e) {
        if (e.data && e.data.message) {
            setContourMessage(e.data.message, 8000);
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
            if (!ds || !ds.currentPlane2D) return;
            if (e.data.spectrum_index !== ds.currentSliceIndex) return;
            if (e.data.contour_sign === 0) ds.currentPlane2D.cached_contour_pos = e.data;
            else ds.currentPlane2D.cached_contour_neg = e.data;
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
    }

    function render3dPlanePlot() {
        const ds = assignState.active3dKey ? assignState.datasets[assignState.active3dKey] : null;
        if (!assignState.plot3d || !ds || !ds.loaded || !ds.currentPlane2D) return;

        const list = [ds.currentPlane2D];
        const overlayCb = document.getElementById('check_overlay_hsqc_on_3d');
        const hsqc = assignState.datasets.hsqc;
        if (overlayCb && overlayCb.checked && hsqc.loaded && hsqc.specHN && hsqc.specHN.cached_contour_pos) {
            list.push(hsqc.specHN);
        }
        renderSpectraToPlot(assignState.plot3d, list);
        draw3dPeakSymbols();
    }

    function drawHsqcPeakSymbols() {
        if (!assignState.plotHsqc) return;
        const hsqc = assignState.datasets.hsqc;
        if (!assignState.showPeakSymbols || !hsqc.peaks || hsqc.peaks.length === 0) {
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

    function draw3dPeakSymbols() {
        if (!assignState.plot3d) return;
        const ds = assignState.active3dKey ? assignState.datasets[assignState.active3dKey] : null;
        if (!assignState.showPeakSymbols || !ds || !ds.peaks || ds.peaks.length === 0) {
            assignState.plot3d.add_extra_peaks([]);
            return;
        }
        const color = (document.getElementById('color_peak_symbol') || {}).value || '#00b4d8';
        const curIdx = ds.currentSliceIndex;
        const markers = [];
        for (const p of ds.peaks) {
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
        assignState.plot3d.add_extra_peaks(markers);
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
        const info = document.getElementById('slice_info_3d');
        if (slider) {
            slider.min = 0;
            slider.max = Math.max(0, ds.thirdDimCount - 1);
            slider.value = ds.currentSliceIndex;
        }
        if (info) {
            info.innerText = `${ds.label}: ${ds.currentSliceIndex + 1}/${ds.thirdDimCount} (${ds.cPpm.toFixed(3)} ppm)`;
        }

        if (!assignState.plot3d) {
            initOrUpdate3dPlot();
        } else {
            render3dPlanePlot();
        }
        if (!ds.currentPlane2D.cached_contour_pos || !ds.currentPlane2D.cached_contour_neg) {
            requestActive3dContours();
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
        if (info) {
            info.innerText = `${ds.label}: ${ds.currentSliceIndex + 1}/${ds.thirdDimCount} (${ds.cPpm.toFixed(3)} ppm)`;
        }
        requestActive3dContours();
        draw3dPeakSymbols();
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

        const mul = parseFloat((document.getElementById('contour_start_multiplier') || {}).value) || 6.0;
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
            const worker = new Worker('./js/webass_3d.js');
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
                        resolve(e.data.resultString);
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
                ft3Bytes: ft3Bytes,
                noiseLevel: params.noiseLevel,
                scale1: params.scale1,
                scale2: params.scale2,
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
                if (parts.includes('X_Center') && parts.includes('Y_Center') && parts.includes('Z_Center')) {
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
            if (amp === undefined) continue;

            const x_val = getVal('X_Center', 0);
            const y_val = getVal('Y_Center', 0);
            const z_val = getVal('Z_Center', 0);
            let x_ppm = getVal('X_Center_ppm', undefined);
            let y_ppm = getVal('Y_Center_ppm', undefined);
            let z_ppm = getVal('Z_Center_ppm', undefined);

            if (x_ppm === undefined) x_ppm = s0.x_ppm_start + x_val * s0.x_ppm_step;
            if (y_ppm === undefined) y_ppm = s0.y_ppm_start + y_val * s0.y_ppm_step;
            if (z_ppm === undefined) z_ppm = s0.z_ppm_start + z_val * s0.z_ppm_step;

            const fwhh_x = getVal('X_FWHH', 2.0);
            const fwhh_y = getVal('Y_FWHH', 2.0);
            const fwhh_z = getVal('Z_FWHH', 2.0);

            const byAxisPpm = { x: x_ppm, y: y_ppm, z: z_ppm };
            const byAxisIdx = { x: x_val, y: y_val, z: z_val };
            const byAxisFwhh = { x: fwhh_x, y: fwhh_y, z: fwhh_z };

            peaks.push({
                index: peaks.length + 1,
                amp,
                x: x_val, y: y_val, z: z_val,
                x_ppm, y_ppm, z_ppm,
                fwhh_x, fwhh_y, fwhh_z,
                h_ppm: byAxisPpm[dimMap.H],
                n_ppm: byAxisPpm[dimMap.N],
                c_ppm: byAxisPpm[dimMap.C],
                c_idx: byAxisIdx[dimMap.C],
                fwhh_c: byAxisFwhh[dimMap.C]
            });
        }
        return peaks;
    }

    async function deconvolve3dSlot(slotKey) {
        const ds = assignState.datasets[slotKey];
        if (!ds || !ds.loaded || ds.planes.length === 0) return;

        setSlotBadge(slotKey, 'Deconvolving...', 'working');
        setWasmMessage(`Running 3D deconvolution on ${ds.label}...`);
        appendAssignLog(`[deconv] Starting 3D deconvolution for ${ds.label}...`);

        const s0 = ds.planes[0];
        const noise = Math.max(s0.noise_level || 1e-6, 1e-12);
        const mul = parseFloat((document.getElementById('contour_start_multiplier') || {}).value) || 6.0;
        const scale1 = Math.max(5.5, mul);
        const scale2 = Math.max(3.0, mul * 0.5);
        const cutoff = parseFloat((document.getElementById('input_assign_peak_cutoff') || {}).value) || 0.4;

        const ft3Buf = buildFt3BufferFromPlanes(ds.planes);
        const ft3Bytes = new Uint8Array(ft3Buf);
        const resultString = await run3dPickAndFitWorker(ft3Bytes, {
            noiseLevel: noise,
            scale1,
            scale2,
            newPeakCutoff: cutoff
        }, ds.label);

        ds.fittedPeaksTab = resultString;
        ds.peaks = parse3DPeaksText(resultString, s0, ds.dimMap);
        ds.status = 'Deconvolved';

        setSlotBadge(slotKey, `${ds.peaks.length} peaks`, 'deconvolved');
        appendAssignLog(`[deconv] ${ds.label} deconvolution complete: ${ds.peaks.length} fitted 3D peaks.`);

        if (assignState.active3dKey === slotKey) {
            draw3dPeakSymbols();
        }
    }

    async function deconvolve_slot(slotKey) {
        if (assignState.isDeconvolving) return;
        const ds = assignState.datasets[slotKey];
        if (!ds || !ds.loaded) return;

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
        assignState.isDeconvolving = true;
        updateControlsAvailability();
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
        if (!hsqc.loaded || hsqc.peaks.length === 0) {
            if (manualTrigger && statusEl) {
                statusEl.style.color = '#b91c1c';
                statusEl.innerText = '2D HSQC peak list is required before 1H/15N calibration can run.';
            }
            return;
        }

        const maxDeltaH = parseFloat((document.getElementById('input_max_delta_h') || {}).value) || 0.5;
        const maxDeltaN = parseFloat((document.getElementById('input_max_delta_n') || {}).value) || 3.0;

        let calibratedCount = 0;
        let active3dTouched = false;

        for (const key of SLOT_KEYS_3D) {
            const ds = assignState.datasets[key];
            if (!ds.loaded || ds.peaks.length === 0) continue;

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

                // Re-extract current 2D (1H, 15N) plane so its ppm origin reflects the calibrated shift
                const extracted = global.AssignCalibration.extract3DPlaneHN(
                    ds.planes, ds.dimMap, ds.currentSliceIndex, ds.currentPlane2D
                );
                ds.currentPlane2D = extracted.planeSpec;
                if (applied.incH !== 0 || applied.incN !== 0) {
                    ds.currentPlane2D.cached_contour_pos = null;
                    ds.currentPlane2D.cached_contour_neg = null;
                }
                ds.cPpm = extracted.cPpm;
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
            if (statusEl) {
                statusEl.style.color = '#15803d';
                statusEl.innerText = `Automatically calibrated ${calibratedCount} 3D spectrum/spectra (1H and 15N) with respect to 2D HSQC.`;
            }
            if (active3dTouched && assignState.plot3d) {
                requestActive3dContours();
                draw3dPeakSymbols();
            }
        } else if (manualTrigger && statusEl) {
            statusEl.style.color = '#b45309';
            statusEl.innerText = 'No 3D spectra with peak lists could be calibrated yet.';
        }

        refreshCalibrationSummaryTable();
        update_peaks_table_assign();
        updateControlsAvailability();
    }

    function applyManualCalibration(slotKey) {
        const ds = assignState.datasets[slotKey];
        if (!ds || !ds.loaded) return;
        const inpH = document.getElementById(`manual_dh_${slotKey}`);
        const inpN = document.getElementById(`manual_dn_${slotKey}`);
        const targetH = inpH ? parseFloat(inpH.value) : ds.appliedShift.H;
        const targetN = inpN ? parseFloat(inpN.value) : ds.appliedShift.N;
        if (!Number.isFinite(targetH) || !Number.isFinite(targetN)) return;

        global.AssignCalibration.applyCalibrationShiftTo3D(ds, targetH, targetN);
        const extracted = global.AssignCalibration.extract3DPlaneHN(
            ds.planes, ds.dimMap, ds.currentSliceIndex, ds.currentPlane2D
        );
        ds.currentPlane2D = extracted.planeSpec;
        ds.currentPlane2D.cached_contour_pos = null;
        ds.currentPlane2D.cached_contour_neg = null;
        ds.cPpm = extracted.cPpm;

        setSlotBadge(slotKey, `Shift (${targetH >= 0 ? '+' : ''}${targetH.toFixed(3)}, ${targetN >= 0 ? '+' : ''}${targetN.toFixed(2)})`, 'calibrated');
        if (assignState.active3dKey === slotKey) {
            requestActive3dContours();
            draw3dPeakSymbols();
        }
        refreshCalibrationSummaryTable();
        update_peaks_table_assign();
    }

    function resetCalibrationShift(slotKey) {
        const ds = assignState.datasets[slotKey];
        if (!ds || !ds.loaded) return;
        global.AssignCalibration.applyCalibrationShiftTo3D(ds, 0, 0);
        const extracted = global.AssignCalibration.extract3DPlaneHN(
            ds.planes, ds.dimMap, ds.currentSliceIndex, ds.currentPlane2D
        );
        ds.currentPlane2D = extracted.planeSpec;
        ds.currentPlane2D.cached_contour_pos = null;
        ds.currentPlane2D.cached_contour_neg = null;
        ds.cPpm = extracted.cPpm;
        ds.calibrationResult = null;
        ds.status = ds.peaks.length > 0 ? 'Deconvolved' : 'Loaded';
        setSlotBadge(slotKey, ds.peaks.length > 0 ? `${ds.peaks.length} peaks` : 'Loaded', ds.peaks.length > 0 ? 'deconvolved' : 'loaded');

        if (assignState.active3dKey === slotKey) {
            requestActive3dContours();
            draw3dPeakSymbols();
        }
        refreshCalibrationSummaryTable();
        update_peaks_table_assign();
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

            const manualCell = def.kind === '2d'
                ? '—'
                : `<div style="display:inline-flex; gap:4px; align-items:center;">
                       <input type="number" id="manual_dh_${def.key}" value="${ds.appliedShift.H.toFixed(4)}" step="0.005" style="width:65px; font-size:12px;" ${ds.loaded ? '' : 'disabled'} title="Total Δ1H (ppm)">
                       <input type="number" id="manual_dn_${def.key}" value="${ds.appliedShift.N.toFixed(4)}" step="0.05" style="width:65px; font-size:12px;" ${ds.loaded ? '' : 'disabled'} title="Total Δ15N (ppm)">
                       <button type="button" onclick="applyManualCalibration('${def.key}')" style="font-size:11px; padding:2px 6px;" ${ds.loaded ? '' : 'disabled'}>Set</button>
                       <button type="button" onclick="resetCalibrationShift('${def.key}')" style="font-size:11px; padding:2px 6px;" ${ds.loaded ? '' : 'disabled'}>Reset</button>
                   </div>`;

            tr.innerHTML = `
                <td style="font-weight:bold; text-align:left;">${ds.label}</td>
                <td>${dimText}</td>
                <td>${ds.loaded ? peakCount : '-'}</td>
                <td>${matchText}</td>
                <td style="font-family:Consolas, monospace;">${ds.loaded ? dhVal : '-'}</td>
                <td style="font-family:Consolas, monospace;">${ds.loaded ? dnVal : '-'}</td>
                <td style="font-family:Consolas, monospace;">${rmsdText}</td>
                <td>${manualCell}</td>
            `;
            tbody.appendChild(tr);
        }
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

        if (dlBtn) dlBtn.disabled = !(ds && ds.fittedPeaksTab);
        table.replaceChildren();

        if (!ds || !ds.peaks || ds.peaks.length === 0) {
            const tr = document.createElement('tr');
            tr.innerHTML = `<td colspan="6" style="padding:12px; color:#64748b;">No deconvolved peaks for ${ds ? ds.label : key}.</td>`;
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

    function download_active_peaks_list() {
        const sel = document.getElementById('peak_table_spectrum_select');
        const key = sel ? sel.value : 'hsqc';
        const ds = assignState.datasets[key];
        if (!ds || !ds.fittedPeaksTab) return;
        const blob = new Blob([ds.fittedPeaksTab], { type: 'text/plain;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `${key}_fitted_peaks.txt`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
    }

    function update_all_contour_levels_assign() {
        const hPos = (document.getElementById('color_hsqc_pos') || {}).value || '#ff8c00';
        const hNeg = (document.getElementById('color_hsqc_neg') || {}).value || '#ff00ff';
        const pPos = (document.getElementById('color_3d_pos') || {}).value || '#0000ff';
        const pNeg = (document.getElementById('color_3d_neg') || {}).value || '#00cc44';

        const hsqc = assignState.datasets.hsqc;
        if (hsqc.loaded && hsqc.specHN) {
            hsqc.specHN.spectrum_color = hPos;
            hsqc.specHN.spectrum_color_negative = hNeg;
            hsqc.specHN.levels = calculateLevels(hsqc.specHN.noise_level);
            hsqc.specHN.negative_levels = calculateNegativeLevels(hsqc.specHN.noise_level);
            hsqc.specHN.cached_contour_pos = null;
            hsqc.specHN.cached_contour_neg = null;
            requestHsqcContours();
        }

        for (const key of SLOT_KEYS_3D) {
            const ds = assignState.datasets[key];
            if (!ds.loaded || ds.planes.length === 0) continue;
            const levels = calculateLevels(ds.planes[0].noise_level);
            const negLevels = calculateNegativeLevels(ds.planes[0].noise_level);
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
        }
        requestActive3dContours();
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

    function toggle_peak_symbols_assign() {
        assignState.showPeakSymbols = !assignState.showPeakSymbols;
        const btn = document.getElementById('btn_toggle_peak_symbols_assign');
        if (btn) btn.innerText = assignState.showPeakSymbols ? 'Hide Peak Symbols' : 'Show Peak Symbols';
        drawHsqcPeakSymbols();
        draw3dPeakSymbols();
    }

    function redraw_all_peak_symbols_assign() {
        drawHsqcPeakSymbols();
        draw3dPeakSymbols();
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
            $('#navbar-placeholder').load('navbar.html');
        }

        if (global.Worker) {
            assignState.contourWorker = new Worker('js/shared/contour_worker_2d.js');
            assignState.contourWorker.onmessage = handleContourWorkerMessage;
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
    global.refresh_3d_plane_view = render3dPlanePlot;
    global.update_all_contour_levels_assign = update_all_contour_levels_assign;
    global.reset_all_zoom_assign = reset_all_zoom_assign;
    global.pop_zoom_assign = pop_zoom_assign;
    global.toggle_peak_symbols_assign = toggle_peak_symbols_assign;
    global.redraw_all_peak_symbols_assign = redraw_all_peak_symbols_assign;
    global.update_peaks_table_assign = update_peaks_table_assign;
    global.download_active_peaks_list = download_active_peaks_list;
    global.toggle_peak_window_visibility = toggle_peak_window_visibility;
    global.toggle_log_window_visibility = toggle_log_window_visibility;
    global.toggle_assign_log_minimize = toggle_assign_log_minimize;
    global.clear_assign_log = clear_assign_log;
    global.toggle_peak_area_assign_minimize = toggle_peak_area_assign_minimize;
})(window);
