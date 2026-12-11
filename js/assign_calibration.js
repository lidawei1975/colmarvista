/**
 * assign_calibration.js
 *
 * Pure spectral orientation, 3D (1H, 15N) plane extraction, peak normalization,
 * and automatic 1H / 15N chemical-shift calibration of 3D spectra relative to 2D HSQC.
 */
(function (global) {
    'use strict';

    /**
     * Normalize a nucleus label string (e.g. "HN", "<1H>", "N15", "CA") to "1H", "15N", or "13C".
     * @param {string} raw
     * @returns {string}
     */
    function normalizeNucleusLabel(raw) {
        if (!raw) return '';
        const clean = String(raw).replace(/[\x00-\x1F\x7F-\x9F<>]/g, '').trim().toUpperCase();
        if (!clean) return '';
        if (/^1?H$|^1H\b|^HN$|^H1$/.test(clean) || clean.includes('1H') || clean.includes('H1')) return '1H';
        if (/^15?N$|^15N\b|^N15$|^N$|^NH$/.test(clean) || clean.includes('15N') || clean.includes('N15')) return '15N';
        if (/^13?C$|^13C\b|^C13$|^C$|^CA$|^CB$|^CO$|^CALI$|^CARO$/.test(clean) || clean.includes('13C') || clean.includes('C13')) return '13C';
        return '';
    }

    /**
     * Infer nucleus type from spectrometer frequency ratio relative to 1H frequency.
     * @param {number} frq
     * @param {number} baseHFrq
     * @returns {string}
     */
    function inferNucleusFromFrq(frq, baseHFrq) {
        if (!(frq > 0) || !(baseHFrq > 0)) return '';
        const ratio = frq / baseHFrq;
        if (ratio >= 0.90 && ratio <= 1.10) return '1H';
        if (ratio >= 0.20 && ratio <= 0.30) return '13C';
        if (ratio >= 0.08 && ratio <= 0.14) return '15N';
        return '';
    }

    /**
     * Infer nucleus type from PPM range [start, end].
     * @param {number} ppmStart
     * @param {number} ppmStep
     * @param {number} nPoints
     * @returns {string}
     */
    function inferNucleusFromPpm(ppmStart, ppmStep, nPoints) {
        if (!Number.isFinite(ppmStart) || !Number.isFinite(ppmStep) || !(nPoints > 0)) return '';
        const ppmEnd = ppmStart + ppmStep * nPoints;
        const center = (ppmStart + ppmEnd) / 2;
        const span = Math.abs(ppmEnd - ppmStart);
        if (center >= -2 && center <= 15 && span < 25) return '1H';
        if (center >= 95 && center <= 140 && span < 65) return '15N';
        if (center >= 5 && center <= 200) return '13C';
        return '';
    }

    /**
     * Read an 8-byte ASCII NMRPipe axis label from spectrum header for logical dim (1, 2, or 3).
     * @param {Float32Array} header
     * @param {number} dim
     * @returns {string}
     */
    function readNmrpipeAxisLabel(header, dim) {
        if (!header || header.length < 30) return '';
        let word = null;
        if (dim === 1) word = 18; // FDF1LABEL
        else if (dim === 2) word = 16; // FDF2LABEL
        else if (dim === 3) word = 20; // FDF3LABEL
        if (word === null) return '';
        try {
            const bytes = new Uint8Array(header.buffer, (header.byteOffset || 0) + word * 4, 8);
            let s = '';
            for (let i = 0; i < 8; i++) {
                if (bytes[i] === 0) break;
                s += String.fromCharCode(bytes[i]);
            }
            return s.trim();
        } catch (e) {
            return '';
        }
    }

    /**
     * Get metadata for axis 'x', 'y', or 'z' of a 3D plane spectrum (or 2D spectrum for 'x'/'y').
     * @param {object} s0
     * @param {'x'|'y'|'z'} axis
     * @param {number} [zCount]
     * @returns {object}
     */
    function getAxisMeta(s0, axis, zCount) {
        if (!s0) return null;
        const getDimHeaderVal = (dimOrderIdx, f1Offset, f2Offset, f3Offset) => {
            if (!s0.header || s0.header.length < 256) return 0;
            const d = Math.round(s0.header[dimOrderIdx]);
            if (d === 1) return s0.header[f1Offset] || 0;
            if (d === 2) return s0.header[f2Offset] || 0;
            if (d === 3) return s0.header[f3Offset] || 0;
            return 0;
        };

        if (axis === 'x') {
            return {
                axis: 'x',
                n: s0.n_direct,
                ppm_start: s0.x_ppm_start,
                ppm_step: s0.x_ppm_step,
                ppm_width: s0.x_ppm_width || Math.abs(s0.x_ppm_step * s0.n_direct),
                frq: s0.frq1 || getDimHeaderVal(24, 218, 119, 10) || 0,
                sw: s0.sw1 || getDimHeaderVal(24, 229, 100, 11) || 0,
                rawLabel: s0.nucleus_direct || (s0.header ? readNmrpipeAxisLabel(s0.header, Math.round(s0.header[24] || 2)) : '')
            };
        }
        if (axis === 'y') {
            return {
                axis: 'y',
                n: s0.n_indirect,
                ppm_start: s0.y_ppm_start,
                ppm_step: s0.y_ppm_step,
                ppm_width: s0.y_ppm_width || Math.abs(s0.y_ppm_step * s0.n_indirect),
                frq: s0.frq2 || getDimHeaderVal(25, 218, 119, 10) || 0,
                sw: s0.sw2 || getDimHeaderVal(25, 229, 100, 11) || 0,
                rawLabel: s0.nucleus_indirect || (s0.header ? readNmrpipeAxisLabel(s0.header, Math.round(s0.header[25] || 1)) : '')
            };
        }
        return {
            axis: 'z',
            n: zCount || s0.n_indirect2 || 1,
            ppm_start: s0.z_ppm_start,
            ppm_step: s0.z_ppm_step,
            ppm_width: s0.z_ppm_width || Math.abs((s0.z_ppm_step || 0) * (zCount || s0.n_indirect2 || 1)),
            frq: s0.frq3 || getDimHeaderVal(26, 218, 119, 10) || 0,
            sw: s0.sw3 || getDimHeaderVal(26, 229, 100, 11) || 0,
            rawLabel: s0.nucleus_indirect2 || (s0.header ? readNmrpipeAxisLabel(s0.header, Math.round(s0.header[26] || 3)) : '')
        };
    }

    /**
     * Detect axis mapping { H, N } for a 2D HSQC spectrum.
     * @param {object} spec
     * @returns {{ H: 'x'|'y', N: 'x'|'y', nuclei: { x: string, y: string } }}
     */
    function detectSpectrumNuclei2D(spec) {
        const mx = getAxisMeta(spec, 'x');
        const my = getAxisMeta(spec, 'y');
        const maxFrq = Math.max(mx.frq || 0, my.frq || 0);

        let nx = normalizeNucleusLabel(mx.rawLabel) || inferNucleusFromFrq(mx.frq, maxFrq) || inferNucleusFromPpm(mx.ppm_start, mx.ppm_step, mx.n);
        let ny = normalizeNucleusLabel(my.rawLabel) || inferNucleusFromFrq(my.frq, maxFrq) || inferNucleusFromPpm(my.ppm_start, my.ppm_step, my.n);

        if (nx === '1H' && ny !== '1H') ny = '15N';
        else if (ny === '1H' && nx !== '1H') nx = '15N';
        else if (nx === '15N' && ny !== '15N') ny = '1H';
        else if (ny === '15N' && nx !== '15N') nx = '1H';
        else if (nx !== '1H' && ny !== '15N') {
            nx = '1H';
            ny = '15N';
        }

        return {
            H: nx === '1H' ? 'x' : 'y',
            N: nx === '1H' ? 'y' : 'x',
            nuclei: { x: nx, y: ny }
        };
    }

    /**
     * Detect axis mapping { H, N, C } for a 3D triple-resonance spectrum.
     * @param {object} s0
     * @param {number} [zCount]
     * @returns {{ H: 'x'|'y'|'z', N: 'x'|'y'|'z', C: 'x'|'y'|'z', nuclei: { x: string, y: string, z: string } }}
     */
    function detectSpectrumNuclei3D(s0, zCount) {
        const metas = {
            x: getAxisMeta(s0, 'x', zCount),
            y: getAxisMeta(s0, 'y', zCount),
            z: getAxisMeta(s0, 'z', zCount)
        };
        const maxFrq = Math.max(metas.x.frq || 0, metas.y.frq || 0, metas.z.frq || 0);

        const detected = {};
        const axes = ['x', 'y', 'z'];
        for (const ax of axes) {
            const m = metas[ax];
            detected[ax] = normalizeNucleusLabel(m.rawLabel)
                || inferNucleusFromFrq(m.frq, maxFrq)
                || inferNucleusFromPpm(m.ppm_start, m.ppm_step, m.n);
        }

        // Resolve unique assignment of 1H, 15N, 13C
        const map = { H: null, N: null, C: null };
        const usedAxes = new Set();

        const pickAxis = (targetNuc) => {
            for (const ax of axes) {
                if (!usedAxes.has(ax) && detected[ax] === targetNuc) {
                    usedAxes.add(ax);
                    return ax;
                }
            }
            return null;
        };

        map.H = pickAxis('1H');
        map.N = pickAxis('15N');
        map.C = pickAxis('13C');

        // Fallbacks if any nucleus remained unresolved
        if (!map.H && !usedAxes.has('x')) {
            map.H = 'x';
            usedAxes.add('x');
        }
        const remaining = axes.filter(ax => !usedAxes.has(ax));
        if (!map.H && remaining.length > 0) map.H = remaining.shift();
        if (!map.N && remaining.length > 0) map.N = remaining.shift();
        if (!map.C && remaining.length > 0) map.C = remaining.shift();

        const nuclei = { x: '', y: '', z: '' };
        nuclei[map.H] = '1H';
        nuclei[map.N] = '15N';
        nuclei[map.C] = '13C';

        return { H: map.H, N: map.N, C: map.C, nuclei };
    }

    /**
     * Normalize a 2D HSQC spectrum so X is always 1H and Y is always 15N.
     * Returns both the display-ready (1H, 15N) spectrum and its axis mapping.
     * @param {object} rawSpec
     * @returns {{ specHN: object, transposed: boolean, dimMap: object }}
     */
    function normalizeHsqcToHN(rawSpec) {
        const dimMap = detectSpectrumNuclei2D(rawSpec);
        if (dimMap.H === 'x' && dimMap.N === 'y') {
            rawSpec.nucleus_direct = '1H';
            rawSpec.nucleus_indirect = '15N';
            return { specHN: rawSpec, transposed: false, dimMap };
        }

        const nxOld = rawSpec.n_direct;
        const nyOld = rawSpec.n_indirect;
        const s = new spectrum();
        s.spectrum_format = rawSpec.spectrum_format;
        s.spectrum_origin = rawSpec.spectrum_origin;
        s.filename = rawSpec.filename;

        s.n_direct = nyOld;
        s.n_indirect = nxOld;

        s.x_ppm_start = rawSpec.y_ppm_start;
        s.x_ppm_step = rawSpec.y_ppm_step;
        s.x_ppm_width = rawSpec.y_ppm_width;
        s.x_ppm_ref = rawSpec.y_ppm_ref || 0;
        s.frq1 = rawSpec.frq2;
        s.sw1 = rawSpec.sw2;
        s.ref1 = rawSpec.ref2;

        s.y_ppm_start = rawSpec.x_ppm_start;
        s.y_ppm_step = rawSpec.x_ppm_step;
        s.y_ppm_width = rawSpec.x_ppm_width;
        s.y_ppm_ref = rawSpec.x_ppm_ref || 0;
        s.frq2 = rawSpec.frq1;
        s.sw2 = rawSpec.sw1;
        s.ref2 = rawSpec.ref1;

        s.nucleus_direct = '1H';
        s.nucleus_indirect = '15N';

        const transposedData = new Float32Array(nxOld * nyOld);
        for (let r = 0; r < nyOld; r++) {
            const rowOff = r * nxOld;
            for (let c = 0; c < nxOld; c++) {
                transposedData[c * nyOld + r] = rawSpec.raw_data[rowOff + c];
            }
        }
        s.raw_data = transposedData;
        s.process_spectrum_common_task();
        s.levels = rawSpec.levels ? rawSpec.levels.slice() : s.levels;
        s.negative_levels = rawSpec.negative_levels ? rawSpec.negative_levels.slice() : s.negative_levels;
        s.spectrum_color = rawSpec.spectrum_color;
        s.spectrum_color_negative = rawSpec.spectrum_color_negative;
        s.visible = true;

        return { specHN: s, transposed: true, dimMap };
    }

    /**
     * Extract a 2D (1H, 15N) plane from a 3D volume at an arbitrary index along the 3rd (13C) dimension.
     * X is always 1H and Y is always 15N.
     * @param {Array<object>} planes3d
     * @param {{ H: 'x'|'y'|'z', N: 'x'|'y'|'z', C: 'x'|'y'|'z' }} dimMap
     * @param {number} thirdIndex
     * @param {object} [reuseSpec]
     * @returns {{ planeSpec: object, sliceIndex: number, cPpm: number, thirdDimCount: number }}
     */
    function extract3DPlaneHN(planes3d, dimMap, thirdIndex, reuseSpec) {
        if (!planes3d || planes3d.length === 0) return null;

        const s0 = planes3d[0];
        const nz = planes3d.length;
        const nx = s0.n_direct;
        const ny = s0.n_indirect;

        const metaH = getAxisMeta(s0, dimMap.H, nz);
        const metaN = getAxisMeta(s0, dimMap.N, nz);
        const metaC = getAxisMeta(s0, dimMap.C, nz);

        const maxIdx = Math.max(0, metaC.n - 1);
        const idx = Math.max(0, Math.min(maxIdx, Math.round(Number.isFinite(thirdIndex) ? thirdIndex : Math.floor(metaC.n / 2))));

        const spec = reuseSpec || new spectrum();
        spec.n_direct = metaH.n;
        spec.n_indirect = metaN.n;
        spec.x_ppm_start = metaH.ppm_start;
        spec.x_ppm_step = metaH.ppm_step;
        spec.x_ppm_width = metaH.ppm_width;
        spec.x_ppm_ref = 0;
        spec.frq1 = metaH.frq;
        spec.sw1 = metaH.sw;

        spec.y_ppm_start = metaN.ppm_start;
        spec.y_ppm_step = metaN.ppm_step;
        spec.y_ppm_width = metaN.ppm_width;
        spec.y_ppm_ref = 0;
        spec.frq2 = metaN.frq;
        spec.sw2 = metaN.sw;

        spec.nucleus_direct = '1H';
        spec.nucleus_indirect = '15N';
        spec.noise_level = s0.noise_level;
        spec.levels = s0.levels ? s0.levels.slice() : [];
        spec.negative_levels = s0.negative_levels ? s0.negative_levels.slice() : [];
        spec.spectrum_color = s0.spectrum_color;
        spec.spectrum_color_negative = s0.spectrum_color_negative;
        spec.visible = true;

        const outLen = metaH.n * metaN.n;
        const raw = (spec.raw_data && spec.raw_data.length === outLen)
            ? spec.raw_data
            : new Float32Array(outLen);

        if (dimMap.H === 'x' && dimMap.N === 'y' && dimMap.C === 'z') {
            const slice = planes3d[idx];
            if (slice && slice.raw_data && slice.raw_data.length >= outLen) {
                raw.set(slice.raw_data.subarray(0, outLen));
            }
        } else if (dimMap.H === 'x' && dimMap.N === 'z' && dimMap.C === 'y') {
            const rowOff = idx * nx;
            for (let z = 0; z < nz; z++) {
                const slice = planes3d[z];
                if (slice && slice.raw_data && slice.raw_data.length >= rowOff + nx) {
                    raw.set(slice.raw_data.subarray(rowOff, rowOff + nx), z * nx);
                }
            }
        } else {
            const coord = { x: 0, y: 0, z: 0 };
            coord[dimMap.C] = idx;
            for (let iN = 0; iN < metaN.n; iN++) {
                coord[dimMap.N] = iN;
                const dstRow = iN * metaH.n;
                for (let iH = 0; iH < metaH.n; iH++) {
                    coord[dimMap.H] = iH;
                    const slice = planes3d[coord.z];
                    raw[dstRow + iH] = (slice && slice.raw_data) ? slice.raw_data[coord.y * nx + coord.x] : 0;
                }
            }
        }

        spec.raw_data = raw;
        const cPpm = Number.isFinite(metaC.ppm_start) && Number.isFinite(metaC.ppm_step)
            ? metaC.ppm_start + idx * metaC.ppm_step
            : idx;

        return {
            planeSpec: spec,
            sliceIndex: idx,
            cPpm: cPpm,
            thirdDimCount: metaC.n
        };
    }

    /**
     * Compute a 2D (1H, 15N) maximal-magnitude projection across all slices along the 3rd (13C) dimension.
     * Preserves signed peaks (positive and negative) by selecting the value with largest |intensity|.
     *
     * @param {Array<object>} planes3d
     * @param {{ H: 'x'|'y'|'z', N: 'x'|'y'|'z', C: 'x'|'y'|'z' }} dimMap
     * @param {object} [reuseSpec]
     * @returns {object|null}
     */
    function extract3DMaxProjectionHN(planes3d, dimMap, reuseSpec) {
        if (!planes3d || planes3d.length === 0) return null;

        const s0 = planes3d[0];
        const nz = planes3d.length;
        const nx = s0.n_direct;
        const ny = s0.n_indirect;

        const metaH = getAxisMeta(s0, dimMap.H, nz);
        const metaN = getAxisMeta(s0, dimMap.N, nz);
        const metaC = getAxisMeta(s0, dimMap.C, nz);

        const spec = reuseSpec || new spectrum();
        spec.n_direct = metaH.n;
        spec.n_indirect = metaN.n;
        spec.x_ppm_start = metaH.ppm_start;
        spec.x_ppm_step = metaH.ppm_step;
        spec.x_ppm_width = metaH.ppm_width;
        spec.x_ppm_ref = 0;
        spec.frq1 = metaH.frq;
        spec.sw1 = metaH.sw;

        spec.y_ppm_start = metaN.ppm_start;
        spec.y_ppm_step = metaN.ppm_step;
        spec.y_ppm_width = metaN.ppm_width;
        spec.y_ppm_ref = 0;
        spec.frq2 = metaN.frq;
        spec.sw2 = metaN.sw;

        spec.nucleus_direct = '1H';
        spec.nucleus_indirect = '15N';
        spec.spectrum_color = s0.spectrum_color;
        spec.spectrum_color_negative = s0.spectrum_color_negative;
        spec.visible = true;

        const outLen = metaH.n * metaN.n;
        const raw = (spec.raw_data && spec.raw_data.length === outLen)
            ? spec.raw_data
            : new Float32Array(outLen);
        raw.fill(0);

        if (dimMap.H === 'x' && dimMap.N === 'y' && dimMap.C === 'z') {
            for (let z = 0; z < nz; z++) {
                const slice = planes3d[z];
                if (!slice || !slice.raw_data || slice.raw_data.length < outLen) continue;
                const sData = slice.raw_data;
                for (let i = 0; i < outLen; i++) {
                    const v = sData[i];
                    if (Math.abs(v) > Math.abs(raw[i])) raw[i] = v;
                }
            }
        } else if (dimMap.H === 'x' && dimMap.N === 'z' && dimMap.C === 'y') {
            for (let z = 0; z < nz; z++) {
                const slice = planes3d[z];
                if (!slice || !slice.raw_data) continue;
                const sData = slice.raw_data;
                const dstRow = z * nx;
                for (let y = 0; y < ny; y++) {
                    const srcRow = y * nx;
                    for (let x = 0; x < nx; x++) {
                        const v = sData[srcRow + x];
                        if (Math.abs(v) > Math.abs(raw[dstRow + x])) raw[dstRow + x] = v;
                    }
                }
            }
        } else {
            const coord = { x: 0, y: 0, z: 0 };
            for (let iC = 0; iC < metaC.n; iC++) {
                coord[dimMap.C] = iC;
                for (let iN = 0; iN < metaN.n; iN++) {
                    coord[dimMap.N] = iN;
                    const dstRow = iN * metaH.n;
                    for (let iH = 0; iH < metaH.n; iH++) {
                        coord[dimMap.H] = iH;
                        const slice = planes3d[coord.z];
                        if (!slice || !slice.raw_data) continue;
                        const v = slice.raw_data[coord.y * nx + coord.x];
                        if (Math.abs(v) > Math.abs(raw[dstRow + iH])) raw[dstRow + iH] = v;
                    }
                }
            }
        }

        spec.raw_data = raw;
        let estNoise = s0.noise_level || 1e-6;
        if (typeof global.mathTool !== 'undefined' && typeof global.mathTool.estimate_noise_level === 'function') {
            const projNoise = global.mathTool.estimate_noise_level(metaH.n, metaN.n, raw);
            if (Number.isFinite(projNoise) && projNoise > estNoise) {
                estNoise = projNoise;
            }
        }
        spec.noise_level = estNoise;
        spec.cached_contour_pos = null;
        spec.cached_contour_neg = null;
        return spec;
    }

    /**
     * Extract a 1D cross-section along the 3rd (13C) dimension at a given (1H, 15N) ppm coordinate.
     *
     * @param {Array<object>} planes3d
     * @param {{ H: 'x'|'y'|'z', N: 'x'|'y'|'z', C: 'x'|'y'|'z' }} dimMap
     * @param {number} hPpm
     * @param {number} nPpm
     * @returns {{ points: Array<{ ppm: number, value: number }>, cMin: number, cMax: number, iH: number, iN: number, actualH: number, actualN: number, noise: number }|null}
     */
    function extract1DTraceCAtHN(planes3d, dimMap, hPpm, nPpm) {
        if (!planes3d || planes3d.length === 0 || !dimMap) return null;
        if (!Number.isFinite(hPpm) || !Number.isFinite(nPpm)) return null;

        const s0 = planes3d[0];
        const nz = planes3d.length;
        const nx = s0.n_direct;
        const metaH = getAxisMeta(s0, dimMap.H, nz);
        const metaN = getAxisMeta(s0, dimMap.N, nz);
        const metaC = getAxisMeta(s0, dimMap.C, nz);
        if (!metaH || !metaN || !metaC || metaH.n <= 0 || metaN.n <= 0 || metaC.n <= 0) return null;

        const rawIH = Number.isFinite(metaH.ppm_step) && metaH.ppm_step !== 0
            ? Math.round((hPpm - metaH.ppm_start) / metaH.ppm_step)
            : 0;
        const rawIN = Number.isFinite(metaN.ppm_step) && metaN.ppm_step !== 0
            ? Math.round((nPpm - metaN.ppm_start) / metaN.ppm_step)
            : 0;
        const iH = Math.max(0, Math.min(metaH.n - 1, rawIH));
        const iN = Math.max(0, Math.min(metaN.n - 1, rawIN));

        const points = new Array(metaC.n);
        let cMin = Infinity;
        let cMax = -Infinity;

        if (dimMap.H === 'x' && dimMap.N === 'y' && dimMap.C === 'z') {
            const offset = iN * nx + iH;
            for (let iC = 0; iC < metaC.n; iC++) {
                const slice = planes3d[iC];
                const val = (slice && slice.raw_data && slice.raw_data.length > offset)
                    ? slice.raw_data[offset]
                    : 0;
                const ppm = metaC.ppm_start + iC * metaC.ppm_step;
                if (ppm < cMin) cMin = ppm;
                if (ppm > cMax) cMax = ppm;
                points[iC] = { ppm, value: Number.isFinite(val) ? val : 0 };
            }
        } else {
            const coord = { x: 0, y: 0, z: 0 };
            coord[dimMap.H] = iH;
            coord[dimMap.N] = iN;
            for (let iC = 0; iC < metaC.n; iC++) {
                coord[dimMap.C] = iC;
                const slice = planes3d[coord.z];
                const idx2d = coord.y * nx + coord.x;
                const val = (slice && slice.raw_data && slice.raw_data.length > idx2d)
                    ? slice.raw_data[idx2d]
                    : 0;
                const ppm = metaC.ppm_start + iC * metaC.ppm_step;
                if (ppm < cMin) cMin = ppm;
                if (ppm > cMax) cMax = ppm;
                points[iC] = { ppm, value: Number.isFinite(val) ? val : 0 };
            }
        }

        const actualH = metaH.ppm_start + iH * metaH.ppm_step;
        const actualN = metaN.ppm_start + iN * metaN.ppm_step;
        const noise = Math.max(s0.noise_level || 1e-6, 1e-12);
        return { points, cMin, cMax, iH, iN, actualH, actualN, noise };
    }

    /**
     * Find the nearest peak in a peak list (2D HSQC or 3D) to (hPpm, nPpm) within ellipse (tolH, tolN).
     * When multiple peaks lie closely together, prefers smaller normalized distance (and larger |amp| on ties).
     *
     * @param {Array<{ h_ppm: number, n_ppm: number, amp?: number }>} peaks
     * @param {number} hPpm
     * @param {number} nPpm
     * @param {number} [tolH=0.03]
     * @param {number} [tolN=0.30]
     * @returns {object|null}
     */
    function findNearestPeakHN(peaks, hPpm, nPpm, tolH = 0.03, tolN = 0.30) {
        if (!Array.isArray(peaks) || peaks.length === 0) return null;
        if (!Number.isFinite(hPpm) || !Number.isFinite(nPpm)) return null;

        let best = null;
        let bestDist = Infinity;
        let bestAmp = -1;

        for (const p of peaks) {
            if (!p || !Number.isFinite(p.h_ppm) || !Number.isFinite(p.n_ppm)) continue;
            const rh = (p.h_ppm - hPpm) / tolH;
            const rn = (p.n_ppm - nPpm) / tolN;
            const d = Math.hypot(rh, rn);
            if (d <= 1.0) {
                const amp = Math.abs(p.amp || 0);
                if (d < bestDist - 1e-6 || (Math.abs(d - bestDist) <= 1e-6 && amp > bestAmp)) {
                    best = p;
                    bestDist = d;
                    bestAmp = amp;
                }
            }
        }
        return best;
    }

    const PV_S2L2 = 2.0 * Math.sqrt(2.0 * Math.log(2.0));

    function evalPseudoVoigt1D(delta, fwhh, eta) {
        const w = Math.max(0.25, Number.isFinite(fwhh) ? fwhh : 2.0);
        const mix = Math.max(0.0, Math.min(1.0, Number.isFinite(eta) ? eta : 0.0));
        const sig = w / PV_S2L2;
        const gam = w * 0.5;
        const d2 = delta * delta;
        const g = Math.exp(-d2 / (2.0 * sig * sig));
        const l = (gam * gam) / (d2 + gam * gam);
        return (1.0 - mix) * g + mix * l;
    }

    /**
     * Synthesize a reconstructed 1D 13C cross section at (hPpm, nPpm) from deconvolved 3D Pseudo-Voigt peaks,
     * matching the reconstruction formula in js/3d.js without allocating a full 3D theoretical volume.
     *
     * @param {Array<object>} planes3d
     * @param {{ H: 'x'|'y'|'z', N: 'x'|'y'|'z', C: 'x'|'y'|'z' }} dimMap
     * @param {Array<object>} peaks3d
     * @param {number} hPpm
     * @param {number} nPpm
     * @returns {{ points: Array<{ ppm: number, value: number }>, cMin: number, cMax: number, iH: number, iN: number, actualH: number, actualN: number, noise: number }|null}
     */
    function extractReconstructed1DTraceCAtHN(planes3d, dimMap, peaks3d, hPpm, nPpm) {
        if (!planes3d || planes3d.length === 0 || !dimMap || !Array.isArray(peaks3d) || peaks3d.length === 0) {
            return null;
        }
        if (!Number.isFinite(hPpm) || !Number.isFinite(nPpm)) return null;

        const s0 = planes3d[0];
        const nz = planes3d.length;
        const metaH = getAxisMeta(s0, dimMap.H, nz);
        const metaN = getAxisMeta(s0, dimMap.N, nz);
        const metaC = getAxisMeta(s0, dimMap.C, nz);
        if (!metaH || !metaN || !metaC || metaH.n <= 0 || metaN.n <= 0 || metaC.n <= 0) return null;
        if (!metaH.ppm_step || !metaN.ppm_step || !metaC.ppm_step) return null;

        const iH = Math.max(0, Math.min(metaH.n - 1, Math.round((hPpm - metaH.ppm_start) / metaH.ppm_step)));
        const iN = Math.max(0, Math.min(metaN.n - 1, Math.round((nPpm - metaN.ppm_start) / metaN.ppm_step)));

        const vals = new Float64Array(metaC.n);
        const boundMult = 3.5;

        for (const p of peaks3d) {
            if (!p || !Number.isFinite(p.amp) || p.amp === 0) continue;
            if (!Number.isFinite(p.h_ppm) || !Number.isFinite(p.n_ppm) || !Number.isFinite(p.c_ppm)) continue;

            const pH = (p.h_ppm - metaH.ppm_start) / metaH.ppm_step;
            const pN = (p.n_ppm - metaN.ppm_start) / metaN.ppm_step;
            const pC = (p.c_ppm - metaC.ppm_start) / metaC.ppm_step;

            const fwhhByAxis = { x: p.fwhh_x, y: p.fwhh_y, z: p.fwhh_z };
            const etaByAxis = { x: p.lx, y: p.ly, z: p.lz };
            const wH = Math.max(0.5, Number.isFinite(fwhhByAxis[dimMap.H]) ? fwhhByAxis[dimMap.H] : 2.0);
            const wN = Math.max(0.5, Number.isFinite(fwhhByAxis[dimMap.N]) ? fwhhByAxis[dimMap.N] : 2.0);
            const wC = Math.max(0.5, Number.isFinite(fwhhByAxis[dimMap.C]) ? fwhhByAxis[dimMap.C] : 2.0);

            if (Math.abs(iH - pH) > boundMult * wH || Math.abs(iN - pN) > boundMult * wN) continue;

            const vHN = p.amp
                * evalPseudoVoigt1D(iH - pH, wH, etaByAxis[dimMap.H])
                * evalPseudoVoigt1D(iN - pN, wN, etaByAxis[dimMap.N]);
            if (Math.abs(vHN) < 1e-9) continue;

            const cStart = Math.max(0, Math.floor(pC - boundMult * wC));
            const cEnd = Math.min(metaC.n - 1, Math.ceil(pC + boundMult * wC));
            const etaC = etaByAxis[dimMap.C];
            for (let iC = cStart; iC <= cEnd; iC++) {
                vals[iC] += vHN * evalPseudoVoigt1D(iC - pC, wC, etaC);
            }
        }

        const points = new Array(metaC.n);
        let cMin = Infinity;
        let cMax = -Infinity;
        for (let iC = 0; iC < metaC.n; iC++) {
            const ppm = metaC.ppm_start + iC * metaC.ppm_step;
            if (ppm < cMin) cMin = ppm;
            if (ppm > cMax) cMax = ppm;
            points[iC] = { ppm, value: vals[iC] };
        }

        const actualH = metaH.ppm_start + iH * metaH.ppm_step;
        const actualN = metaN.ppm_start + iN * metaN.ppm_step;
        const noise = Math.max(s0.noise_level || 1e-6, 1e-12);
        return { points, cMin, cMax, iH, iN, actualH, actualN, noise };
    }

    /**
     * Compute median of a non-empty numeric array.
     * @param {Array<number>} arr
     * @returns {number}
     */
    function median(arr) {
        if (!arr || arr.length === 0) return 0;
        const sorted = arr.slice().sort((a, b) => a - b);
        const mid = Math.floor(sorted.length / 2);
        return (sorted.length % 2 !== 0)
            ? sorted[mid]
            : (sorted[mid - 1] + sorted[mid]) / 2;
    }

    /**
     * Collapse 3D peaks sharing the same (1H, 15N) spin system into strip centroids.
     * Prevents multi-peak strips (e.g. HNCA, HNCACB) from over-weighting single-peak strips.
     * @param {Array<{ h_ppm: number, n_ppm: number, amp?: number }>} peaks3d
     * @param {number} [tolH=0.015]
     * @param {number} [tolN=0.15]
     * @returns {Array<{ h: number, n: number, weight: number, count: number }>}
     */
    function cluster3DPeaksToStrips(peaks3d, tolH = 0.015, tolN = 0.15) {
        const valid = (peaks3d || [])
            .filter(p => Number.isFinite(p.h_ppm) && Number.isFinite(p.n_ppm))
            .slice()
            .sort((a, b) => Math.abs(b.amp || 0) - Math.abs(a.amp || 0));

        const strips = [];
        for (const p of valid) {
            const w = Math.max(1e-12, Math.abs(p.amp || 1));
            let bestStrip = null;
            let bestDist = Infinity;
            for (const s of strips) {
                const dh = Math.abs(p.h_ppm - s.h) / tolH;
                const dn = Math.abs(p.n_ppm - s.n) / tolN;
                const d = Math.hypot(dh, dn);
                if (d <= 1.0 && d < bestDist) {
                    bestDist = d;
                    bestStrip = s;
                }
            }
            if (bestStrip) {
                const newW = bestStrip.weightSum + w;
                bestStrip.h = (bestStrip.h * bestStrip.weightSum + p.h_ppm * w) / newW;
                bestStrip.n = (bestStrip.n * bestStrip.weightSum + p.n_ppm * w) / newW;
                bestStrip.weightSum = newW;
                bestStrip.count += 1;
            } else {
                strips.push({
                    h: p.h_ppm,
                    n: p.n_ppm,
                    weightSum: w,
                    weight: 1,
                    count: 1
                });
            }
        }
        return strips;
    }

    /**
     * Find 1-to-1 matched pairs between shifted 3D strips and 2D HSQC peaks within ellipse (tolH, tolN).
     * Uses solveHungarianInt32 when problem size <= 180 and greedy sorted matching otherwise.
     * @param {Array<{ h: number, n: number }>} hsqcList
     * @param {Array<{ h: number, n: number }>} strips
     * @param {number} dH
     * @param {number} dN
     * @param {number} tolH
     * @param {number} tolN
     * @returns {Array<{ hsqcIdx: number, stripIdx: number, dH: number, dN: number, dist: number }>}
     */
    function matchStripsToHsqc(hsqcList, strips, dH, dN, tolH, tolN, useHungarian) {
        const nS = strips.length;
        const nH = hsqcList.length;
        if (nS === 0 || nH === 0) return [];

        const candidates = [];
        for (let i = 0; i < nS; i++) {
            const s = strips[i];
            const sh = s.h + dH;
            const sn = s.n + dN;
            for (let j = 0; j < nH; j++) {
                const hq = hsqcList[j];
                const rh = (hq.h - sh) / tolH;
                const rn = (hq.n - sn) / tolN;
                const distSq = rh * rh + rn * rn;
                if (distSq <= 1.0) {
                    candidates.push({
                        stripIdx: i,
                        hsqcIdx: j,
                        dH: hq.h - s.h,
                        dN: hq.n - s.n,
                        dist: Math.sqrt(distSq)
                    });
                }
            }
        }
        if (candidates.length === 0) return [];

        // Use exact Hungarian 1-to-1 assignment when matrix fits well within 200x200
        const maxDim = Math.max(nS, nH);
        if (useHungarian && maxDim <= 180 && typeof global.solveHungarianInt32 === 'function') {
            const dummyCost = 100000;
            const costMatrix = new Int32Array(maxDim * maxDim);
            costMatrix.fill(dummyCost);
            for (const c of candidates) {
                const cost = Math.round(c.dist * 10000);
                costMatrix[c.stripIdx * maxDim + c.hsqcIdx] = cost;
            }
            const assignment = global.solveHungarianInt32(costMatrix, maxDim);
            const matched = [];
            for (let i = 0; i < nS; i++) {
                const j = assignment[i];
                if (j >= 0 && j < nH) {
                    const s = strips[i];
                    const hq = hsqcList[j];
                    const rh = (hq.h - (s.h + dH)) / tolH;
                    const rn = (hq.n - (s.n + dN)) / tolN;
                    const dist = Math.hypot(rh, rn);
                    if (dist <= 1.0) {
                        matched.push({
                            stripIdx: i,
                            hsqcIdx: j,
                            dH: hq.h - s.h,
                            dN: hq.n - s.n,
                            dist: dist
                        });
                    }
                }
            }
            return matched;
        }

        // Fallback / large-N greedy 1-to-1 matching sorted by normalized distance
        candidates.sort((a, b) => a.dist - b.dist);
        const usedS = new Uint8Array(nS);
        const usedH = new Uint8Array(nH);
        const matched = [];
        for (const c of candidates) {
            if (!usedS[c.stripIdx] && !usedH[c.hsqcIdx]) {
                usedS[c.stripIdx] = 1;
                usedH[c.hsqcIdx] = 1;
                matched.push(c);
            }
        }
        return matched;
    }

    /**
     * Compute optimal (deltaH, deltaN) shift so 3D (1H, 15N) coordinates align onto 2D HSQC peaks.
     * Shift convention: calibrated_ppm = original_ppm + delta.
     *
     * @param {Array<{ h_ppm: number, n_ppm: number, amp?: number }>} hsqcPeaks
     * @param {Array<{ h_ppm: number, n_ppm: number, c_ppm?: number, amp?: number }>} peaks3d
     * @param {object} [options]
     * @returns {object}
     */
    function computeHNCalibration(hsqcPeaks, peaks3d, options = {}) {
        const maxDeltaH = Number.isFinite(options.maxDeltaH) && options.maxDeltaH > 0 ? options.maxDeltaH : 0.5;
        const maxDeltaN = Number.isFinite(options.maxDeltaN) && options.maxDeltaN > 0 ? options.maxDeltaN : 3.0;
        const stripTolH = Number.isFinite(options.stripTolH) && options.stripTolH > 0 ? options.stripTolH : 0.015;
        const stripTolN = Number.isFinite(options.stripTolN) && options.stripTolN > 0 ? options.stripTolN : 0.15;
        const binH = Number.isFinite(options.binH) && options.binH > 0 ? options.binH : 0.01;
        const binN = Number.isFinite(options.binN) && options.binN > 0 ? options.binN : 0.05;

        const hsqcList = (hsqcPeaks || [])
            .filter(p => Number.isFinite(p.h_ppm) && Number.isFinite(p.n_ppm))
            .map(p => ({ h: p.h_ppm, n: p.n_ppm, amp: p.amp || 1 }));

        if (hsqcList.length === 0) {
            return { success: false, reason: 'HSQC peak list is empty.', deltaH: 0, deltaN: 0, matchedCount: 0, totalStrips: 0 };
        }

        const strips = options.skipClustering
            ? (peaks3d || [])
                .filter(p => Number.isFinite(p.h_ppm) && Number.isFinite(p.n_ppm))
                .map(p => ({ h: p.h_ppm, n: p.n_ppm, weightSum: 1, weight: 1, count: 1 }))
            : cluster3DPeaksToStrips(peaks3d, stripTolH, stripTolN);
        if (strips.length === 0) {
            return { success: false, reason: 'Target peak list is empty.', deltaH: 0, deltaN: 0, matchedCount: 0, totalStrips: 0 };
        }

        // Step 1: Coarse 2D KDE/histogram voting grid over [-maxDeltaH, maxDeltaH] x [-maxDeltaN, maxDeltaN]
        const nBinsH = Math.max(3, Math.floor((2 * maxDeltaH) / binH) + 1);
        const nBinsN = Math.max(3, Math.floor((2 * maxDeltaN) / binN) + 1);
        const grid = new Float64Array(nBinsH * nBinsN);

        for (let i = 0; i < strips.length; i++) {
            const s = strips[i];
            for (let j = 0; j < hsqcList.length; j++) {
                const hq = hsqcList[j];
                const dh = hq.h - s.h;
                if (dh < -maxDeltaH || dh > maxDeltaH) continue;
                const dn = hq.n - s.n;
                if (dn < -maxDeltaN || dn > maxDeltaN) continue;

                const fih = (dh + maxDeltaH) / binH;
                const fin = (dn + maxDeltaN) / binN;
                const cih = Math.round(fih);
                const cin = Math.round(fin);

                for (let oh = -2; oh <= 2; oh++) {
                    const ih = cih + oh;
                    if (ih < 0 || ih >= nBinsH) continue;
                    const distH = ih - fih;
                    const wH = Math.exp(-0.5 * (distH * distH) / 1.2);
                    for (let on = -2; on <= 2; on++) {
                        const inIdx = cin + on;
                        if (inIdx < 0 || inIdx >= nBinsN) continue;
                        const distN = inIdx - fin;
                        const wN = Math.exp(-0.5 * (distN * distN) / 1.2);
                        grid[ih * nBinsN + inIdx] += wH * wN;
                    }
                }
            }
        }

        let bestScore = -1;
        let bestIH = Math.floor(nBinsH / 2);
        let bestIN = Math.floor(nBinsN / 2);
        for (let ih = 0; ih < nBinsH; ih++) {
            const rowOff = ih * nBinsN;
            for (let inIdx = 0; inIdx < nBinsN; inIdx++) {
                const val = grid[rowOff + inIdx];
                if (val > bestScore) {
                    bestScore = val;
                    bestIH = ih;
                    bestIN = inIdx;
                }
            }
        }

        if (bestScore <= 0) {
            return {
                success: false,
                reason: 'No candidate peak pairs found within calibration search window.',
                deltaH: 0,
                deltaN: 0,
                matchedCount: 0,
                totalStrips: strips.length
            };
        }

        let curDH = -maxDeltaH + bestIH * binH;
        let curDN = -maxDeltaN + bestIN * binN;

        // Step 2: Iterative inlier refinement with tightening tolerances
        const stages = [
            [Math.min(0.15, maxDeltaH), Math.min(1.2, maxDeltaN)],
            [Math.min(0.08, maxDeltaH), Math.min(0.6, maxDeltaN)],
            [Math.min(0.045, maxDeltaH), Math.min(0.35, maxDeltaN)],
            [Math.min(0.025, maxDeltaH), Math.min(0.20, maxDeltaN)]
        ];

        const minMatches = Math.min(3, Math.max(1, Math.floor(strips.length * 0.2)));
        let finalMatches = [];

        for (const [tolH, tolN] of stages) {
            const matches = matchStripsToHsqc(hsqcList, strips, curDH, curDN, tolH, tolN, options.useHungarian !== false);
            if (matches.length >= minMatches) {
                curDH = median(matches.map(m => m.dH));
                curDN = median(matches.map(m => m.dN));
                finalMatches = matches;
            } else if (finalMatches.length === 0) {
                finalMatches = matches;
            }
        }

        if (finalMatches.length < minMatches) {
            return {
                success: false,
                reason: `Insufficient matched strips (${finalMatches.length}/${strips.length}, need >= ${minMatches}).`,
                deltaH: 0,
                deltaN: 0,
                matchedCount: finalMatches.length,
                totalStrips: strips.length
            };
        }

        let sumSqH = 0;
        let sumSqN = 0;
        for (const m of finalMatches) {
            const eh = m.dH - curDH;
            const en = m.dN - curDN;
            sumSqH += eh * eh;
            sumSqN += en * en;
        }
        const rmsdH = Math.sqrt(sumSqH / finalMatches.length);
        const rmsdN = Math.sqrt(sumSqN / finalMatches.length);

        return {
            success: true,
            deltaH: curDH,
            deltaN: curDN,
            matchedCount: finalMatches.length,
            totalStrips: strips.length,
            rmsdH: rmsdH,
            rmsdN: rmsdN
        };
    }

    /**
     * Shift one axis ('x', 'y', or 'z') of all planes in a 3D dataset by deltaPpm.
     * @param {Array<object>} planes3d
     * @param {'x'|'y'|'z'} axis
     * @param {number} deltaPpm
     */
    function shiftPlanesAxis(planes3d, axis, deltaPpm) {
        if (!planes3d || planes3d.length === 0 || !deltaPpm) return;
        const s0 = planes3d[0];
        const meta = getAxisMeta(s0, axis, planes3d.length);
        const frq = meta ? meta.frq : 0;
        const deltaHz = (frq > 0) ? (deltaPpm * frq) : 0;

        const dimOrderIdx = axis === 'x' ? 24 : (axis === 'y' ? 25 : 26);
        const dimNum = (s0.header && s0.header.length > dimOrderIdx)
            ? Math.round(s0.header[dimOrderIdx])
            : (axis === 'x' ? 2 : (axis === 'y' ? 1 : 3));

        let carIdx, origIdx;
        if (dimNum === 1) { carIdx = 67; origIdx = 249; }
        else if (dimNum === 2) { carIdx = 66; origIdx = 101; }
        else if (dimNum === 3) { carIdx = 68; origIdx = 12; }
        else if (dimNum === 4) { carIdx = 69; origIdx = 30; }

        // Shift shared header once if all planes reference the same Float32Array
        const shiftedHeaders = new Set();

        for (let i = 0; i < planes3d.length; i++) {
            const s = planes3d[i];
            if (!s) continue;
            if (axis === 'x') {
                if (typeof s.x_ppm_start === 'number') s.x_ppm_start += deltaPpm;
                if (s.ref && s.direct_ndx >= 1) s.ref[s.direct_ndx - 1] += deltaHz;
                if (typeof s.ref1 === 'number') s.ref1 += deltaHz;
            } else if (axis === 'y') {
                if (typeof s.y_ppm_start === 'number') s.y_ppm_start += deltaPpm;
                if (s.ref && s.indirect_ndx >= 1) s.ref[s.indirect_ndx - 1] += deltaHz;
                if (typeof s.ref2 === 'number') s.ref2 += deltaHz;
            } else {
                if (typeof s.z_ppm_start === 'number') s.z_ppm_start += deltaPpm;
                if (s.ref && s.indirect_ndx2 >= 1) s.ref[s.indirect_ndx2 - 1] += deltaHz;
                if (typeof s.ref3 === 'number') s.ref3 += deltaHz;
            }

            if (s.header && s.header.length >= 512 && !shiftedHeaders.has(s.header)) {
                shiftedHeaders.add(s.header);
                if (carIdx !== undefined) s.header[carIdx] += deltaPpm;
                if (origIdx !== undefined) s.header[origIdx] += deltaHz;
            }
        }
    }

    /**
     * Idempotently apply total (targetDeltaH, targetDeltaN) calibration to a 3D dataset.
     * Tracks dataset3d.appliedShift so re-calibration never double-shifts planes or peaks.
     *
     * @param {object} dataset3d
     * @param {number} targetDeltaH
     * @param {number} targetDeltaN
     * @returns {{ incH: number, incN: number }}
     */
    function applyCalibrationShiftTo3D(dataset3d, targetDeltaH, targetDeltaN) {
        if (!dataset3d) {
            return { incH: 0, incN: 0 };
        }
        if (!dataset3d.appliedShift) {
            dataset3d.appliedShift = { H: 0, N: 0 };
        }

        const incH = targetDeltaH - dataset3d.appliedShift.H;
        const incN = targetDeltaN - dataset3d.appliedShift.N;

        if (dataset3d.planes && dataset3d.planes.length > 0 && dataset3d.dimMap) {
            if (incH !== 0) {
                shiftPlanesAxis(dataset3d.planes, dataset3d.dimMap.H, incH);
            }
            if (incN !== 0) {
                shiftPlanesAxis(dataset3d.planes, dataset3d.dimMap.N, incN);
            }
        }

        const peakLists = [dataset3d.peaks, dataset3d.weakPeaks].filter(Array.isArray);
        if (peakLists.length > 0 && (incH !== 0 || incN !== 0)) {
            const hAxis = dataset3d.dimMap ? dataset3d.dimMap.H : 'x';
            const nAxis = dataset3d.dimMap ? dataset3d.dimMap.N : 'y';
            for (const list of peakLists) {
                for (const p of list) {
                    if (incH !== 0) {
                        p.h_ppm += incH;
                        if (hAxis === 'x' && Number.isFinite(p.x_ppm)) p.x_ppm += incH;
                        else if (hAxis === 'y' && Number.isFinite(p.y_ppm)) p.y_ppm += incH;
                        else if (hAxis === 'z' && Number.isFinite(p.z_ppm)) p.z_ppm += incH;
                    }
                    if (incN !== 0) {
                        p.n_ppm += incN;
                        if (nAxis === 'x' && Number.isFinite(p.x_ppm)) p.x_ppm += incN;
                        else if (nAxis === 'y' && Number.isFinite(p.y_ppm)) p.y_ppm += incN;
                        else if (nAxis === 'z' && Number.isFinite(p.z_ppm)) p.z_ppm += incN;
                    }
                }
            }
        }

        dataset3d.appliedShift = { H: targetDeltaH, N: targetDeltaN };
        return { incH, incN };
    }

    /**
     * Compute optimal global 13C shift (deltaC) for Ground Truth shifts relative to 3D spectra.
     * Shift convention: calibrated_gt_13C = current_gt_13C + deltaC.
     * Uses deconvolved 3D peak lists first (HNCA, HN(CO)CA, HNCO, HN(CA)CO) and falls back
     * to 1D trace correlation against loaded HNCA / HN(CO)CA 3D volumes when peaks are absent.
     *
     * @param {Array<object>} gtEntries
     * @param {object} datasets
     * @param {object} [options]
     * @returns {object}
     */
    function computeGroundTruthCCalibration(gtEntries, datasets, options = {}) {
        const maxDeltaC = Number.isFinite(options.maxDeltaC) && options.maxDeltaC > 0 ? options.maxDeltaC : 5.0;
        const tolH = Number.isFinite(options.tolH) && options.tolH > 0 ? options.tolH : 0.04;
        const tolN = Number.isFinite(options.tolN) && options.tolN > 0 ? options.tolN : 0.40;
        const binC = Number.isFinite(options.binC) && options.binC > 0 ? options.binC : 0.1;

        const validGt = (gtEntries || []).filter(e => Number.isFinite(e.h_ppm) && Number.isFinite(e.n_ppm));
        if (validGt.length === 0 || !datasets) {
            return { success: false, reason: 'No Ground Truth residues with (H, N) available.', deltaC: 0, matchedCount: 0, totalPairs: 0 };
        }

        const slotSpecs = [
            { key: 'hnca', fields: [{ prop: 'ca', weight: 1.0 }, { prop: 'ca_prev', weight: 0.45 }] },
            { key: 'hncoca', fields: [{ prop: 'ca_prev', weight: 1.0 }] },
            { key: 'hnco', fields: [{ prop: 'co_prev', weight: 1.0 }] },
            { key: 'hncaco', fields: [{ prop: 'co', weight: 1.0 }, { prop: 'co_prev', weight: 0.45 }] }
        ];

        const pairs = [];
        for (const sp of slotSpecs) {
            const ds = datasets[sp.key];
            if (!ds || !Array.isArray(ds.peaks) || ds.peaks.length === 0) continue;

            for (let gi = 0; gi < validGt.length; gi++) {
                const gt = validGt[gi];
                for (const pk of ds.peaks) {
                    if (!Number.isFinite(pk.h_ppm) || !Number.isFinite(pk.n_ppm) || !Number.isFinite(pk.c_ppm)) continue;
                    const distHN = Math.hypot((pk.h_ppm - gt.h_ppm) / tolH, (pk.n_ppm - gt.n_ppm) / tolN);
                    if (distHN > 1.0) continue;
                    for (const f of sp.fields) {
                        const gtC = gt[f.prop];
                        if (!Number.isFinite(gtC)) continue;
                        const dc = pk.c_ppm - gtC;
                        if (Math.abs(dc) <= maxDeltaC) {
                            pairs.push({
                                key: `${sp.key}:${gi}:${f.prop}`,
                                dc,
                                weight: f.weight * (1.0 - 0.3 * distHN)
                            });
                        }
                    }
                }
            }
        }

        if (pairs.length >= 2) {
            const nBins = Math.max(5, Math.floor((2 * maxDeltaC) / binC) + 1);
            const hist = new Float64Array(nBins);
            for (const p of pairs) {
                const fi = (p.dc + maxDeltaC) / binC;
                const ci = Math.round(fi);
                for (let o = -3; o <= 3; o++) {
                    const idx = ci + o;
                    if (idx < 0 || idx >= nBins) continue;
                    const d = idx - fi;
                    hist[idx] += p.weight * Math.exp(-0.5 * (d * d) / 1.5);
                }
            }

            let bestIdx = 0;
            let bestVal = -1;
            for (let i = 0; i < nBins; i++) {
                if (hist[i] > bestVal) {
                    bestVal = hist[i];
                    bestIdx = i;
                }
            }

            let curDC = -maxDeltaC + bestIdx * binC;
            const stages = [
                Math.min(1.5, maxDeltaC),
                Math.min(0.8, maxDeltaC),
                Math.min(0.4, maxDeltaC)
            ];
            let bestMatches = [];
            for (const tolC of stages) {
                const byKey = new Map();
                for (const p of pairs) {
                    const err = Math.abs(p.dc - curDC);
                    if (err > tolC) continue;
                    const prev = byKey.get(p.key);
                    if (!prev || err < prev.err) {
                        byKey.set(p.key, { dc: p.dc, err });
                    }
                }
                const inliers = Array.from(byKey.values());
                if (inliers.length >= 2) {
                    curDC = median(inliers.map(x => x.dc));
                    bestMatches = inliers;
                } else if (bestMatches.length === 0) {
                    bestMatches = inliers;
                }
            }

            if (bestMatches.length >= 2) {
                let sq = 0;
                for (const m of bestMatches) {
                    const e = m.dc - curDC;
                    sq += e * e;
                }
                return {
                    success: true,
                    deltaC: curDC,
                    matchedCount: bestMatches.length,
                    totalPairs: validGt.length,
                    rmsdC: Math.sqrt(sq / bestMatches.length),
                    method: 'peaks'
                };
            }
        }

        // Fallback: 1D trace correlation against loaded HNCA / HN(CO)CA volumes
        const traceEntries = [];
        for (const key of ['hnca', 'hncoca']) {
            const ds = datasets[key];
            if (!ds || !ds.loaded || !ds.planes || ds.planes.length === 0) continue;
            const noise = Math.max(ds.planes[0].noise_level || 1e-6, 1e-12);
            for (const gt of validGt) {
                const targetShifts = key === 'hnca'
                    ? [gt.ca, gt.ca_prev].filter(Number.isFinite)
                    : [gt.ca_prev].filter(Number.isFinite);
                if (targetShifts.length === 0) continue;
                const tr = extract1DTraceCAtHN(ds.planes, ds.dimMap, gt.h_ppm, gt.n_ppm);
                if (!tr || !tr.points || tr.points.length < 2) continue;
                traceEntries.push({ points: tr.points, noise, targetShifts });
            }
        }

        if (traceEntries.length === 0) {
            return { success: false, reason: 'No 3D peaks or HNCA/HN(CO)CA traces available for 13C calibration.', deltaC: 0, matchedCount: 0, totalPairs: 0 };
        }

        const evalLinear = (pts, ppmTarget) => {
            const p0 = pts[0].ppm;
            const step = pts[1].ppm - p0;
            if (!Number.isFinite(step) || step === 0) return 0;
            const f = (ppmTarget - p0) / step;
            if (f < 0 || f > pts.length - 1) return 0;
            const i0 = Math.floor(f);
            const i1 = Math.min(pts.length - 1, i0 + 1);
            const t = f - i0;
            return pts[i0].value * (1 - t) + pts[i1].value * t;
        };

        let bestDC = 0;
        let bestScore = -1;
        const stepScan = 0.05;
        for (let dC = -maxDeltaC; dC <= maxDeltaC + 1e-9; dC += stepScan) {
            let score = 0;
            for (const te of traceEntries) {
                for (const sC of te.targetShifts) {
                    score += Math.abs(evalLinear(te.points, sC + dC)) / te.noise;
                }
            }
            if (score > bestScore) {
                bestScore = score;
                bestDC = dC;
            }
        }

        if (!(bestScore > 0)) {
            return { success: false, reason: 'Trace correlation found no aligned 13C signal.', deltaC: 0, matchedCount: 0, totalPairs: traceEntries.length };
        }

        return {
            success: true,
            deltaC: bestDC,
            matchedCount: traceEntries.length,
            totalPairs: traceEntries.length,
            rmsdC: null,
            method: 'traces'
        };
    }

    /**
     * Idempotently apply total (targetDeltaH, targetDeltaN, targetDeltaC) calibration to ground truth entries.
     * Preserves raw_* chemical shifts on each entry to prevent floating-point drift across updates.
     *
     * @param {Array<object>} entries
     * @param {{ H: number, N: number, C?: number }} appliedShift
     * @param {number} targetDeltaH
     * @param {number} targetDeltaN
     * @param {number} [targetDeltaC]
     * @returns {{ incH: number, incN: number, incC: number, appliedShift: { H: number, N: number, C: number } }}
     */
    function applyCalibrationShiftToGroundTruth(entries, appliedShift, targetDeltaH, targetDeltaN, targetDeltaC) {
        const prevH = (appliedShift && Number.isFinite(appliedShift.H)) ? appliedShift.H : 0;
        const prevN = (appliedShift && Number.isFinite(appliedShift.N)) ? appliedShift.N : 0;
        const prevC = (appliedShift && Number.isFinite(appliedShift.C)) ? appliedShift.C : 0;
        const nextH = Number.isFinite(targetDeltaH) ? targetDeltaH : 0;
        const nextN = Number.isFinite(targetDeltaN) ? targetDeltaN : 0;
        const nextC = (targetDeltaC !== undefined && targetDeltaC !== null && Number.isFinite(targetDeltaC)) ? targetDeltaC : prevC;
        const incH = nextH - prevH;
        const incN = nextN - prevN;
        const incC = nextC - prevC;

        const cFields = [
            ['ca', 'raw_ca'],
            ['ca_prev', 'raw_ca_prev'],
            ['cb', 'raw_cb'],
            ['cb_prev', 'raw_cb_prev'],
            ['co', 'raw_co'],
            ['co_prev', 'raw_co_prev']
        ];

        if (Array.isArray(entries)) {
            for (const e of entries) {
                if (!e) continue;
                if (Number.isFinite(e.h_ppm)) {
                    if (!Number.isFinite(e.raw_h_ppm)) e.raw_h_ppm = e.h_ppm - prevH;
                    e.h_ppm = e.raw_h_ppm + nextH;
                }
                if (Number.isFinite(e.n_ppm)) {
                    if (!Number.isFinite(e.raw_n_ppm)) e.raw_n_ppm = e.n_ppm - prevN;
                    e.n_ppm = e.raw_n_ppm + nextN;
                }
                for (const [prop, rawProp] of cFields) {
                    if (Number.isFinite(e[prop])) {
                        if (!Number.isFinite(e[rawProp])) e[rawProp] = e[prop] - prevC;
                        e[prop] = e[rawProp] + nextC;
                    }
                }
            }
        }

        if (appliedShift && typeof appliedShift === 'object') {
            appliedShift.H = nextH;
            appliedShift.N = nextN;
            appliedShift.C = nextC;
        }
        return {
            incH,
            incN,
            incC,
            appliedShift: { H: nextH, N: nextN, C: nextC }
        };
    }

    global.AssignCalibration = Object.freeze({
        normalizeNucleusLabel,
        inferNucleusFromFrq,
        inferNucleusFromPpm,
        getAxisMeta,
        detectSpectrumNuclei2D,
        detectSpectrumNuclei3D,
        normalizeHsqcToHN,
        extract3DPlaneHN,
        extract3DMaxProjectionHN,
        cluster3DPeaksToStrips,
        computeHNCalibration,
        computeGroundTruthCCalibration,
        applyCalibrationShiftTo3D,
        applyCalibrationShiftToGroundTruth,
        extract1DTraceCAtHN,
        extractReconstructed1DTraceCAtHN,
        findNearestPeakHN
    });
})(window);
