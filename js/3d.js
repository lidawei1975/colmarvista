/**
 * =========================================================================================
 * COLMARVIEW 3D FID PROCESSING WORKFLOW DOCUMENTATION
 * =========================================================================================
 * 
 * This file handles the main-thread orchestration of the 3D NMR processing pipeline.
 * It manages the coordination between the user interface, the WebAssembly C++ worker
 * (`webass_3d.js`), the SMILE worker (`webass_smile.js`), and the TensorFlow.js
 * auto-phasing models.
 * 
 * Depending on the dataset type (NUS vs. Non-NUS) and whether "Automatic Phase Correction"
 * is checked in the UI, the pipeline takes one of the four paths outlined below:
 * 
 * -----------------------------------------------------------------------------------------
 * PATH 1: Non-NUS, Automatic Phase Correction DISABLED (Manual Phasing)
 * -----------------------------------------------------------------------------------------
 *   1. User clicks "Process FID" with Auto-Phase unchecked.
 *   2. `load_fid_3d_file()` builds the configuration object `cfg` using UI values.
 *   3. It posts a `process_fid_3d` job to `web_worker_3d` (the main WASM worker).
 *   4. Inside the worker (`webass_3d.js`), since `useNusStepPipeline` is false:
 *      - It calls C++ `set_final_frq_polynorminal_order` with the UI baseline orders.
 *      - It calls C++ `full_process()` to perform a single-pass 3D Fourier Transform.
 *      - It extracts the phased/baseline-corrected spectrum and posts the result back.
 *   5. The main thread receives the final spectrum and renders it immediately.
 * 
 * -----------------------------------------------------------------------------------------
 * PATH 2: Non-NUS, Automatic Phase Correction ENABLED
 * -----------------------------------------------------------------------------------------
 *   1. User clicks "Process FID" with Auto-Phase checked.
 *   2. `load_fid_3d_file()` prepares the first-pass (Phase-Check Pass) config:
 *      - Caches the UI baseline orders in `cfg.userFrqPolyOrder`.
 *      - Overrides `cfg.frqPolyOrder` to `[-1, -1, -1]` to bypass baseline correction.
 *      - Forces imaginary data retention in the direct dimension (to allow phasing).
 *   3. It posts the `process_fid_3d` job to `web_worker_3d`.
 *   4. Inside the worker (`webass_3d.js`), since `useNusStepPipeline` is false:
 *      - It calls C++ `set_final_frq_polynorminal_order(-1, -1, -1)` (no baseline applied).
 *      - It calls C++ `full_process()` and returns the unbaselined spectrum.
 *   5. The main thread receives the result and runs TF.js on the unbaselined buffer:
 *      - Auto-phase model calculates the local direct-dimension phase angles (local p0/p1).
 *      - Extrapolates local values to global full-spectrum values (`ui_p0`, `ui_p1`).
 *      - Updates the UI manual phase boxes with the extrapolated values.
 *      - Unchecks the UI Auto-Phase checkbox.
 *   6. The main thread immediately launches a post-processing pass (`postprocess_ft3` job):
 *      - Sends the unbaselined spectrum buffer, the calculated local phase angles, and `cfg.userFrqPolyOrder`.
 *   7. Inside the worker (`webass_3d.js`) for job `postprocess_ft3`:
 *      - It loads the unbaselined extracted spectrum.
 *      - Calls C++ `set_final_frq_polynorminal_order` with the cached user baseline orders.
 *      - Applies the calculated local phase correction in C++.
 *      - Calls C++ `postprocess_loaded_ft3()` to run the final baseline correction.
 *      - Discards direct imaginary data (if required) and returns the final spectrum.
 *   8. The main thread receives the final processed spectrum and renders it.
 * 
 * -----------------------------------------------------------------------------------------
 * PATH 3: NUS, Automatic Phase Correction DISABLED (Manual Phasing)
 * -----------------------------------------------------------------------------------------
 *   1. User clicks "Process FID" with Auto-Phase unchecked.
 *   2. `load_fid_3d_file()` builds `cfg` from the UI.
 *   3. It posts a `process_fid_3d` job to `web_worker_3d`.
 *   4. Inside the worker (`webass_3d.js`), since `useNusStepPipeline` is true (isNus && no force full):
 *      - It calls C++ `set_frq_domain_polynorminal_order` with the UI baseline orders.
 *      - It calls C++ `direct_only_process()` (Step 2 of NUS pipeline).
 *      - Posts back a `process_fid_3d_nus_half_ready` job containing the direct-phased half-spectrum.
 *   5. The main thread receives the half-processed spectrum and sends it to the SMILE worker (`webass_smile.js`).
 *   6. The SMILE worker performs reconstruction on the missing data points and returns a `smile.ft3` buffer.
 *   7. The main thread receives the SMILE result and posts a `process_fid_3d_nus_step3` job to the WASM worker.
 *   8. Inside the worker (`webass_3d.js`) for job `process_fid_3d_nus_step3`:
 *      - It loads the SMILE reconstructed buffer.
 *      - Calls C++ `set_final_frq_polynorminal_order` with the UI baseline orders.
 *      - Calls C++ `indirect_only_process()`.
 *      - Finalizes and posts back the completed spectrum.
 *   9. The main thread receives the final spectrum and renders it.
 * 
 * -----------------------------------------------------------------------------------------
 * PATH 4: NUS, Automatic Phase Correction ENABLED
 * -----------------------------------------------------------------------------------------
 *   1. User clicks "Process FID" with Auto-Phase checked.
 *   2. `load_fid_3d_file()` prepares the first-pass (Phase-Check Pass) config:
 *      - Caches the UI baseline orders in `cfg.userFrqPolyOrder`.
 *      - Overrides `cfg.frqPolyOrder` to `[-1, -1, -1]` to bypass baseline correction.
 *      - Overrides `cfg.debugNusRunFullProcess = true` and `cfg.nusDirectDimAutoPhase = true`.
 *        This forces the worker to run the full-process route (skipping SMILE) so the resulting spectrum
 *        contains the expected sampling artifacts for the TF.js model to recognize.
 *   3. It posts the `process_fid_3d` job to `web_worker_3d`.
 *   4. Inside the worker (`webass_3d.js`), because `forceNusFullProcess` is true:
 *      - It calls C++ `set_final_frq_polynorminal_order(-1, -1, -1)` (no baseline applied).
 *      - It calls C++ `full_process()`, which generates a fast reconstruction with artifacts.
 *      - It finalizes and returns the unbaselined spectrum.
 *   5. The main thread receives the result and runs TF.js:
 *      - Model calculates the local direct-dimension phase angles (local p0/p1).
 *      - Extrapolates local values to global full-spectrum values (`ui_p0`, `ui_p1`).
 *      - Updates the UI manual phase boxes with the extrapolated values.
 *      - Unchecks the UI Auto-Phase checkbox.
 *   6. The main thread automatically triggers a fresh re-run of `load_fid_3d_file()` after a 100ms delay.
 *      Since Auto-Phase is now unchecked, this re-run falls back to **Path 3** (the standard multi-step NUS pipeline)
 *      and processes the spectrum from scratch using the newly calculated phase values.
 * =========================================================================================
 * 
 * IMPORTANT NOTE
 * 
 * Internally, we define:
 * X axis as     direct, F2 dimension,
 * Y axis as indirect 1, F3 dimension,
 * Z axis as indirect 2, F1 dimension
 * All the variable names and comments are based on this definition.
 * In spectral data, X is the most inner dimension, Y is intermediate dimension and Z is most out dimension.
 * 
 * In the UI, we keep X as most inner dimension (displayed as x), Y as intermediate dimension (displayed as y), and Z as outer dimension (displayed as z).
 */


/**
 * This is the mermaid diagram when we load ft3 (or raw, or group of ft2) file(s) or when we processing fid data
 
flowchart TD
    subgraph Direct Loading Route
        L1[load_ft3_file]
        L2[load_raw_3d_file]
    end
    subgraph FID Processing Route
        P1[Run WebAss 3D / SMILE Workers] --> P2[Worker returns process_fid_3d complete]
        P2 --> P3[Optional: Run TensorFlow.js Auto-Phase Pipeline]
    end
    L1 & L2 --> CONV[CONVERGENCE POINT: spectra_3d is fully populated]
    P3 & P2 --> CONV
    CONV --> S1[Update UI Slider Limits & Show Containers]
    S1 --> S2[Call init_main_plot spectra_3d 0]
    S2 --> S3[Call draw_slice 0]
    S3 --> S4[Call init_ortho_plots spectra_3d 0]
    S4 --> S5[Call update_global_noise_level]

 */


/**
 * Global variables required by myplot1_new.js and others
 */
var hsqc_spectra = []; // Defines the current slice being displayed (length 1)
var spectra_3d = [];   // Stores all loaded 3D planes (spectrum objects)
var theoretical_spectra_3d = []; // Stores theoretical 3D volume
var theoretical_spectrum_xz = null;
var theoretical_spectrum_yz = null;

var my_contour_worker = null;
var tooldiv = document.getElementById("information_bar");
var zoom_on_call_function = null;
var iso_renderer = null;
var iso_renderer_recon = null;
var ui_status_timers = {};

// LRU Cache for contour vertex data
const MAX_CACHED_CONTOUR_SLICES = 20;
var lru_contour_slices = [];

function touch_contour_lru(slice_idx) {
    if (slice_idx === undefined || slice_idx === null || slice_idx < 0) return;
    const idxInLru = lru_contour_slices.indexOf(slice_idx);
    if (idxInLru !== -1) {
        lru_contour_slices.splice(idxInLru, 1);
    }
    lru_contour_slices.push(slice_idx);

    while (lru_contour_slices.length > MAX_CACHED_CONTOUR_SLICES) {
        const evictIdx = lru_contour_slices.shift();
        if (evictIdx === current_slice_index) {
            lru_contour_slices.push(evictIdx);
            if (lru_contour_slices.length <= MAX_CACHED_CONTOUR_SLICES) break;
            continue;
        }
        if (spectra_3d && spectra_3d[evictIdx]) {
            spectra_3d[evictIdx].cached_contour_pos = null;
            spectra_3d[evictIdx].cached_contour_neg = null;
            spectra_3d[evictIdx].cached_contour = null;
        }
        if (theoretical_spectra_3d && theoretical_spectra_3d[evictIdx]) {
            theoretical_spectra_3d[evictIdx].cached_contour_pos = null;
            theoretical_spectra_3d[evictIdx].cached_contour_neg = null;
            theoretical_spectra_3d[evictIdx].cached_contour = null;
        }
    }
}

function create_plane_spectrum_from_template(s0, buffer, byteOffset, plane_name, z_index) {
    let s = new spectrum();
    s.spectrum_format = s0.spectrum_format;
    s.spectrum_origin = -1;
    s.header = s0.header;
    s.dimorder1 = s0.dimorder1;
    s.dimorder2 = s0.dimorder2;
    s.dimorder3 = s0.dimorder3;
    s.dimorder4 = s0.dimorder4;
    s.n_inner_dimension = s0.n_inner_dimension;
    s.n_outer_dimension = s0.n_outer_dimension;
    s.n_outer2_dimension = s0.n_outer2_dimension;
    s.n_outer3_dimension = s0.n_outer3_dimension;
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
    s.x_ppm_start = s0.x_ppm_start;
    s.x_ppm_step = s0.x_ppm_step;
    s.x_ppm_width = s0.x_ppm_width;
    s.x_ppm_ref = s0.x_ppm_ref;
    s.y_ppm_start = s0.y_ppm_start;
    s.y_ppm_step = s0.y_ppm_step;
    s.y_ppm_width = s0.y_ppm_width;
    s.y_ppm_ref = s0.y_ppm_ref;
    s.z_ppm_start = s0.z_ppm_start;
    s.z_ppm_step = s0.z_ppm_step;
    s.z_ppm_width = s0.z_ppm_width;
    s.z_ppm_ref = s0.z_ppm_ref;
    s.nuc1 = s0.nuc1;
    s.nuc2 = s0.nuc2;
    s.nuc3 = s0.nuc3;
    s.filename = plane_name;
    s.raw_data = new Float32Array(buffer, byteOffset, s0.n_direct * s0.n_indirect);
    s.process_spectrum_common_task();
    s.levels = calculate_levels(s.noise_level, 1.5, 30);
    s.negative_levels = calculate_negative_levels(s.noise_level, 1.5, 30);
    s.spectrum_color = s0.spectrum_color;
    s.spectrum_color_negative = s0.spectrum_color_negative;
    s.visible = true;
    return s;
}
var trace_plot_margins_3d = { left: 52, right: 12, top: 8, bottom: 22 };
var vert_trace_plot_margins_3d = { left: 46, right: 10, top: 10, bottom: 24 };
var trace_zoom_domains = {
    'trace_x_svg': null,
    'trace_y_svg': null,
    'trace_z_svg': null,
    'vert_trace_svg_xy': null,
    'vert_trace_svg_xz': null,
    'vert_trace_svg_yz': null,
    'vert_trace_svg_proj': null,
    'vert_trace_svg_proj_y': null,
    'vert_trace_svg_proj_x': null
};

/**
 * The 3 2D plots
 * XZ and YZ Plot Logic
 */
var main_plot = null;
var main_plot_xz = null;
var main_plot_yz = null;

/**
 * 2D spectrum objects. spectra_3d is for main_plot. 
 * spectrum_xz and spectrum_yz are for orthogonal views.
 */
var spectrum_xz = null;
var spectrum_yz = null;

// Temporary Fixed positions (Center of the cube)
// Ideally updated by crosshair interaction
var current_y_index = -1; // Set during init, For Y axis, indirect1, F3
var current_x_index = -1; // Set during init. For X axis, direct F2
var current_slice_index = -1; // Set during init, For Z axis, indirect2, F1

var current_reprocess_spectrum_index = -1; // Not used but required by global var comment in myplot1_new.js


var main_plot_proj = null;
var spectrum_proj = null;
var theoretical_spectrum_proj = null;

var main_plot_proj_y = null;
var spectrum_proj_y = null;
var theoretical_spectrum_proj_y = null;

var main_plot_proj_x = null;
var spectrum_proj_x = null;
var theoretical_spectrum_proj_x = null;

var projection_mode = 'max';

var global_3d_noise = 0.0;
var show_peak_symbols = true;

var hsqc_overlay_spectrum = null;
var hsqc_overlay_spectrum_transposed = null;
var show_hsqc_overlay = true;

function evaluate_global_noise_redefinition() {

    let max_pos = 0;
    let max_neg_abs = 0;
    if (spectra_3d && spectra_3d.length > 0) {
        for (let s of spectra_3d) {
            if (s.spectral_max && s.spectral_max > max_pos) {
                max_pos = s.spectral_max;
            }
            if (s.spectral_min && Math.abs(s.spectral_min) > max_neg_abs) {
                max_neg_abs = Math.abs(s.spectral_min);
            }
        }
    }

    let max_val = Math.max(max_pos, max_neg_abs);
    let display_color = "#555"; // Default color

    if (global_3d_noise < 1e-6 * max_val) {
        global_3d_noise = 1e-6 * max_val;
        display_color = "red";
    }

    let display = document.getElementById('global_noise_level_display');
    if (display) {
        display.innerText = "Estimated 3D Noise: " + global_3d_noise.toExponential(3);
        display.style.color = display_color;
    }
}

function adjust_proj_noise(spec, display_id) {
    if (!spec || !spec.raw_data) return;
    let [p_max, p_min] = mathTool.find_max_min(spec.raw_data);
    let max_val = Math.max(p_max, Math.abs(p_min));
    let display_color = "#555";
    if (spec.noise_level < 1e-5 * max_val) {
        spec.noise_level = 5e-4 * max_val;
        display_color = "red";
    }
    let display = document.getElementById(display_id);
    if (display) {
        let prefix = "Proj. Noise: ";
        if (display_id === "proj_y_noise_level_display") prefix = "Proj Y Noise: ";
        if (display_id === "proj_x_noise_level_display") prefix = "Proj X Noise: ";
        display.innerText = prefix + spec.noise_level.toExponential(2);
        display.style.color = display_color;
    }
}


// Phase correction variables for Trace X
var trace_x_ph0 = 0.0;
var trace_x_ph1 = 0.0;
var trace_x_pivot = null;

var tfjs_normal_model = null; // Holds 3D Model 04 GraphModel
var tfjs_large_model = null;
var current_fid_config = null;
var auto_p0_3d = null;
var auto_p1_3d = null;

/**
 * Capture spectral ranges from worker logs for phase extrapolation
 */
var last_fid_full_ppm_range = null;
var last_fid_extract_ppm_range = null;

/**
 * Capture nuclear names from worker logs for axis labeling
 * Internal Mapping: F2 -> x (Direct), F3 -> y (Indirect 1), F1 -> z (Indirect 2/Planes)
 * UI Display Names: F2 as x, F3 as y, F1 as z
 */
window.last_fid_nuclei = { x: '', y: '', z: '' };


/**
 * Resets 3D dataset state.
 *
 * @param {boolean} [keepNuclei] - Keep nuclei Default is false.
 */
function reset_3d_dataset_state(keepNuclei = false) {
    if (iso_renderer && typeof iso_renderer.clearGeometry === 'function') {
        iso_renderer.clearGeometry();
    }
    if (iso_renderer_recon && typeof iso_renderer_recon.clearGeometry === 'function') {
        iso_renderer_recon.clearGeometry();
    }
    lru_contour_slices = [];
    if (spectra_3d && spectra_3d.length > 0) {
        for (let s of spectra_3d) {
            if (s) {
                s.raw_data = null;
                s.raw_data_ri = null;
                s.cached_contour = null;
                s.cached_contour_pos = null;
                s.cached_contour_neg = null;
                s.header = null;
            }
        }
    }
    if (theoretical_spectra_3d && theoretical_spectra_3d.length > 0) {
        for (let s of theoretical_spectra_3d) {
            if (s) {
                s.raw_data = null;
                s.raw_data_ri = null;
                s.cached_contour = null;
                s.cached_contour_pos = null;
                s.cached_contour_neg = null;
                s.header = null;
            }
        }
    }
    spectra_3d = [];
    hsqc_spectra = [];
    current_slice_index = -1;
    theoretical_peaks_data = [];
    set_weak_fitted_peaks_text(null);
    update_peaks_table_3d();
    theoretical_spectra_3d = [];
    window.master_3d_buffer = null;
    release_web_worker_3d();
    release_web_worker_smile_3d();
    let toggle_btn = document.getElementById("button_toggle_peak_symbols");
    if (toggle_btn) {
        toggle_btn.disabled = true;
        toggle_btn.innerText = "Hide Peak Symbols";
    }
    show_peak_symbols = true;

    spectrum_xz = null;
    spectrum_yz = null;
    theoretical_spectrum_xz = null;
    theoretical_spectrum_yz = null;

    auto_p0_3d = null;
    auto_p1_3d = null;

    global_3d_noise = 0.0;
    raw_3d_noise_level = 0.0;
    let display = document.getElementById('global_noise_level_display');
    if (display) {
        display.style.color = "#555";
        display.innerText = "Noise: -";
    }

    // Release large contiguous visualization buffers from previous dataset.
    current_volume_data = null;
    clear_all_1d_traces();

    spectrum_proj = null;
    spectrum_proj_y = null;
    spectrum_proj_x = null;
    theoretical_spectrum_proj = null;
    theoretical_spectrum_proj_y = null;
    theoretical_spectrum_proj_x = null;
    main_plot_proj = null;
    main_plot_proj_y = null;
    main_plot_proj_x = null;

    window.last_processed_ft3_blob = null;
    let ft3_processed_btn = document.getElementById('button_download_ft3_processed');
    if (ft3_processed_btn) {
        ft3_processed_btn.style.display = 'none';
        ft3_processed_btn.onclick = null;
    }

    let shift_x = document.getElementById("shift_val_x");
    if (shift_x) shift_x.value = "";
    let shift_y = document.getElementById("shift_val_y");
    if (shift_y) shift_y.value = "";
    let shift_z = document.getElementById("shift_val_z");
    if (shift_z) shift_z.value = "";
    let shift_msg = document.getElementById("shift_status_msg");
    if (shift_msg) shift_msg.innerText = "";

    window.secondary_axis_config = { y: null, z: null };
    if (typeof update_all_secondary_axes === 'function') {
        update_all_secondary_axes();
    }

    if (!keepNuclei) {
        window.last_fid_nuclei = { x: '', y: '', z: '' };
        update_all_plot_axis_labels();
    } else {
        update_3d_spectrum_info();
    }
}

/**
 * Sets status message.
 *
 * @param {any} element_id - Element id
 * @param {any} text - Text
 * @param {number} [auto_clear_ms] - Auto clear ms Default is 0.
 */
function set_status_message(element_id, text, auto_clear_ms = 0) {
    let elem = document.getElementById(element_id);
    if (!elem) return;

    if (ui_status_timers[element_id]) {
        clearTimeout(ui_status_timers[element_id]);
        ui_status_timers[element_id] = null;
    }

    elem.innerText = text || "";

    if (auto_clear_ms > 0) {
        ui_status_timers[element_id] = setTimeout(() => {
            let target = document.getElementById(element_id);
            if (target && target.innerText === text) {
                target.innerText = "";
            }
            ui_status_timers[element_id] = null;
        }, auto_clear_ms);
    }
}

/**
 * Clears status message.
 *
 * @param {any} element_id - Element id
 */
function clear_status_message(element_id) {
    set_status_message(element_id, "", 0);
}



/**
 * Function to save the current 3D spectrum as a .ft3 file.
 * This combines all planes in spectra_3d into a single NMRPipe-compatible buffer.
 */
function download_ft3() {
    const buffer = create_ft3_buffer();
    if (!buffer) return;

    const s0 = spectra_3d[0];
    const outName = (s0.filename || "spectrum").replace(/\.[^/.]+$/, "") + "_processed.ft3";
    download_binary_file(buffer, outName);
}

/**
 * Creates an NMRPipe-compliant FT3 buffer from the currently loaded spectra_3d.
 */
function create_ft3_buffer() {
    if (!spectra_3d || spectra_3d.length === 0) {
        alert("No spectra loaded.");
        return null;
    }

    const s0 = spectra_3d[0];
    const nz = spectra_3d.length;
    const ny = s0.n_indirect;
    const nx = s0.n_direct;

    const has_ri = s0.raw_data_ri && s0.raw_data_ri.length > 0;
    const has_ir = s0.raw_data_ir && s0.raw_data_ir.length > 0;
    const has_ii = s0.raw_data_ii && s0.raw_data_ii.length > 0;

    let parts_per_trace = 1;
    if (has_ri) parts_per_trace++;
    if (has_ir) parts_per_trace++;
    if (has_ii) parts_per_trace++;

    const header_byte_size = 2048;
    const plane_data_byte_size = ny * nx * parts_per_trace * 4;
    const total_byte_size = header_byte_size + nz * plane_data_byte_size;

    // Fast Option A: if master buffer is valid real data, clone directly via single memory copy
    if (window.master_3d_buffer && !has_ri && !has_ir && !has_ii &&
        s0.raw_data && s0.raw_data.buffer === window.master_3d_buffer &&
        s0.raw_data.byteOffset === header_byte_size &&
        window.master_3d_buffer.byteLength >= total_byte_size) {
        const cloned = window.master_3d_buffer.slice(0, total_byte_size);
        if (s0.header && s0.header.length >= 512) {
            new Float32Array(cloned, 0, 512).set(s0.header.subarray(0, 512));
        }
        return cloned;
    }

    const buffer = new ArrayBuffer(total_byte_size);
    const floatView = new Float32Array(buffer);

    if (s0.header && s0.header.length >= 512) {
        floatView.set(s0.header.subarray(0, 512));
    } else {
        floatView.fill(0, 0, 512);
        floatView[1] = 1.0;
        floatView[2] = 2.0;
    }

    floatView[15] = nz;
    floatView[99] = nx;
    floatView[219] = (has_ri && has_ir) ? (ny * 2) : ny;

    if (!(floatView[24] >= 1 && floatView[24] <= 4)) floatView[24] = 2;
    if (!(floatView[25] >= 1 && floatView[25] <= 4)) floatView[25] = 1;
    if (!(floatView[26] >= 1 && floatView[26] <= 4)) floatView[26] = 3;
    if (!(floatView[27] >= 1 && floatView[27] <= 4)) floatView[27] = 4;
    if (Math.round(floatView[24]) === 2 && (!(floatView[100] > 0) || !(floatView[119] > 0)) && s0.frq1 > 0 && s0.x_ppm_width > 0 && s0.x_ppm_step < 0) {
        floatView[119] = s0.frq1;
        floatView[100] = s0.x_ppm_width * s0.frq1;
        floatView[101] = ((s0.x_ppm_start + (s0.x_ppm_ref || 0)) - s0.x_ppm_width - s0.x_ppm_step) * s0.frq1;
        if (!(floatView[218] > 0) && s0.frq2 > 0) {
            floatView[218] = s0.frq2;
            if (s0.y_ppm_width > 0) floatView[229] = s0.y_ppm_width * s0.frq2;
        }
        if (!(floatView[10] > 0) && s0.frq3 > 0) {
            floatView[10] = s0.frq3;
            if (s0.z_ppm_width > 0) floatView[11] = s0.z_ppm_width * s0.frq3;
        }
        if (floatView[16] === 0 && s0.nucleus_direct) {
            const labelBytes = new TextEncoder().encode(String(s0.nucleus_direct).slice(0, 8));
            new Uint8Array(buffer, 16 * 4, 8).set(labelBytes);
        }
    }

    floatView[56] = has_ri ? 0 : 1;
    floatView[55] = has_ir ? 0 : 1;
    floatView[51] = (has_ir && has_ii) ? 0 : 1;

    let gMax = -Infinity;
    let gMin = Infinity;

    let floatOffset = 512;
    for (let z = 0; z < nz; z++) {
        const s = spectra_3d[z];
        const re = s.raw_data;
        const ri = s.raw_data_ri;
        const ir = s.raw_data_ir;
        const ii = s.raw_data_ii;

        for (let y = 0; y < ny; y++) {
            const row_start = y * nx;
            const row_end = (y + 1) * nx;

            floatView.set(re.subarray(row_start, row_end), floatOffset);
            for (let i = row_start; i < row_end; i++) {
                if (re[i] > gMax) gMax = re[i];
                if (re[i] < gMin) gMin = re[i];
            }
            floatOffset += nx;

            if (has_ri) {
                if (ri && ri.length >= row_end) {
                    floatView.set(ri.subarray(row_start, row_end), floatOffset);
                } else {
                    floatView.fill(0, floatOffset, floatOffset + nx);
                }
                floatOffset += nx;
            }

            if (has_ir) {
                if (ir && ir.length >= row_end) {
                    floatView.set(ir.subarray(row_start, row_end), floatOffset);
                } else {
                    floatView.fill(0, floatOffset, floatOffset + nx);
                }
                floatOffset += nx;
            }

            if (has_ii) {
                if (ii && ii.length >= row_end) {
                    floatView.set(ii.subarray(row_start, row_end), floatOffset);
                } else {
                    floatView.fill(0, floatOffset, floatOffset + nx);
                }
                floatOffset += nx;
            }
        }
    }

    floatView[247] = gMax;
    floatView[248] = gMin;

    return buffer;
}

/**
 * Runs auto phase on loaded spectrum.
 * @returns {Promise<void>}
 */
async function run_auto_phase_on_loaded_spectrum() {
    if (!spectra_3d || spectra_3d.length === 0) {
        alert("No spectra loaded.");
        return;
    }

    const has_ri = spectra_3d[0].raw_data_ri && spectra_3d[0].raw_data_ri.length > 0;
    if (!has_ri) {
        alert("Auto-phase correction requires imaginary data along the direct dimension. Please reload the spectrum with imaginary data enabled.");
        return;
    }

    append_3d_log("[tfjs] Running manual auto phase correction...");
    try {
        if (!tfjs_normal_model) {
            append_3d_log("[tfjs] Loading 3D Model 04...");
            tfjs_normal_model = await NUS3DPhasePipeline.loadModel(window.tf, 'js/model04_tfjs/model.json');
            append_3d_log("[tfjs] Model 04 loaded successfully.");
        }

        const buffer = create_ft3_buffer();
        if (!buffer) return;

        const result = await NUS3DPhasePipeline.runFromFt3({
            tf: window.tf,
            ft3ArrayBuffer: buffer,
            model: tfjs_normal_model,
            modelUrl: 'js/model04_tfjs/model.json'
        });

        const lr = result.final_wls_phase_left_right[0];
        const leftEdge = lr[0];
        const rightEdge = lr[1];

        const s = spectra_3d[0];
        const nx = result.ft3Meta.nDirect;

        // NMRPipe phase parameters for extracted region
        const p0_extract = leftEdge;
        const p1_extract = rightEdge - leftEdge;
        const local_p1 = (rightEdge - leftEdge) * (nx - 1) / nx;

        // Extrapolate to full spectrum if spectral metadata available
        let p0_full = p0_extract;
        let p1_full = p1_extract;
        if (window.last_fid_full_ppm_range && window.last_fid_extract_ppm_range) {
            const phaseMeta = get_full_spectrum_phase_correction(p0_extract, p0_extract + p1_extract, window.last_fid_full_ppm_range, window.last_fid_extract_ppm_range);
            p0_full = phaseMeta.p0;
            p1_full = phaseMeta.p1;
        }

        append_3d_log(`[tfjs] Model 04 Phase Results (NMRPipe format):`);
        append_3d_log(`       • Extracted region: P0 (left edge) = ${p0_extract.toFixed(2)}°, P1 (total change) = ${p1_extract.toFixed(2)}°`);
        append_3d_log(`       • Full spectrum (extrapolated): P0 = ${p0_full.toFixed(2)}°, P1 = ${p1_full.toFixed(2)}°`);

        // Fill extrapolated values into edit boxes
        const box0 = document.getElementById('phase_correction_direct_p0');
        const box1 = document.getElementById('phase_correction_direct_p1');
        if (box0) box0.value = p0_full.toFixed(2);
        if (box1) box1.value = p1_full.toFixed(2);

        append_3d_log("[tfjs] Applying correction to all planes...");
        if (result && result.applied180Flip) {
            append_3d_log("[tfjs] Notice: Spectrum polarity flipped by 180° along direct dimension (majority negative peaks detected).");
        }

        apply_trace_x_phase(p0_extract, local_p1, s.x_ppm_start, false);

        // Check in JS if the resulting phased spectrum has majority negative peaks and automatically flip if required
        if (is_spectra_3d_majority_negative()) {
            append_3d_log("[auto-phase] Notice: Majority negative peaks detected after auto-phase. Automatically applying 180° phase flip...");
            flip_direct_phase_180();
        } else {
            update_global_noise_level();
            update_contour_levels();
            draw_slice(current_slice_index >= 0 ? current_slice_index : 0);
        }

    } catch (err) {
        console.error(err);
        append_3d_log("[tfjs-error] Manual auto phase failed: " + err.message);
    }
}

/**
 * Runs 3D peak picking and fitting workflow on the currently loaded spectrum.
 * @returns {Promise<void>}
 */
/**
 * Applies an additional 180-degree phase shift along the direct dimension to flip real part sign.
 */
function flip_direct_phase_180() {
    if (!spectra_3d || spectra_3d.length === 0) {
        alert("No spectra loaded.");
        return;
    }

    append_3d_log("[phase] Applying additional 180° phase flip along direct dimension (flipping real part)...");

    for (let z = 0; z < spectra_3d.length; z++) {
        const s = spectra_3d[z];
        if (!s.raw_data) continue;

        let maxVal = -Infinity;
        let minVal = Infinity;
        const len = s.raw_data.length;
        for (let i = 0; i < len; i++) {
            s.raw_data[i] = -s.raw_data[i];
            if (s.raw_data[i] > maxVal) maxVal = s.raw_data[i];
            if (s.raw_data[i] < minVal) minVal = s.raw_data[i];
        }
        s.spectral_max = maxVal;
        s.spectral_min = minVal;

        if (s.raw_data_ri && s.raw_data_ri.length === len) {
            for (let i = 0; i < len; i++) {
                s.raw_data_ri[i] = -s.raw_data_ri[i];
            }
        }

        s.cached_contour_pos = null;
        s.cached_contour_neg = null;
    }

    // Update direct dimension P0 edit box if present
    const box0 = document.getElementById('phase_correction_direct_p0');
    if (box0) {
        let cur = parseFloat(box0.value || 0);
        let next = cur + 180.0;
        while (next > 180.0) next -= 360.0;
        while (next <= -180.0) next += 360.0;
        box0.value = next.toFixed(2);
    }

    update_global_noise_level();
    update_contour_levels();
    generate_projection_spectrum();
    visualize_3d();
    draw_slice(current_slice_index >= 0 ? current_slice_index : 0);

    if (typeof main_plot_xz !== 'undefined' && main_plot_xz && typeof refresh_xz_view === 'function') refresh_xz_view();
    if (typeof main_plot_yz !== 'undefined' && main_plot_yz && typeof refresh_yz_view === 'function') refresh_yz_view();
    if (typeof refresh_proj_plot === 'function') refresh_proj_plot();
    if (typeof refresh_proj_y_plot === 'function') refresh_proj_y_plot();
    if (typeof refresh_proj_x_plot === 'function') refresh_proj_x_plot();

    append_3d_log("[phase] Flipped 180° along direct dimension (real part inverted).");
}

/**
 * Checks whether the current spectra_3d dataset has majority negative peaks along the direct dimension.
 * Excludes the water band (~4.4 - 5.0 ppm) if chemical shift scale is present.
 * @returns {boolean} true if peaks are majority negative, false if positive or cannot be determined.
 */
function is_spectra_3d_majority_negative() {
    if (!spectra_3d || spectra_3d.length === 0) return false;

    const s0 = spectra_3d[0];
    if (!s0.raw_data || s0.raw_data.length === 0) return false;

    const nx = s0.n_direct;
    const ny = s0.n_indirect;
    const nz = spectra_3d.length;

    // Direct dimension ppm scale check
    const hasPpm = (typeof s0.x_ppm_start === 'number' && typeof s0.x_ppm_step === 'number' && s0.x_ppm_step !== 0);
    const isWater = function (xIdx) {
        if (!hasPpm) return false;
        const ppm = s0.x_ppm_start + xIdx * s0.x_ppm_step;
        return (ppm >= 4.4 && ppm <= 5.0);
    };

    // Determine noise threshold across available planes
    let noise = s0.noise_level;
    if (!noise || noise <= 0) {
        let sumSq = 0;
        let count = 0;
        const nSample = Math.min(nx, 32);
        for (let i = 0; i < nSample; i++) {
            sumSq += s0.raw_data[i] * s0.raw_data[i];
            count++;
        }
        noise = Math.sqrt(sumSq / Math.max(count, 1)) || 1.0;
    }
    const peakThresh = 4.0 * noise;

    // Collect candidate peak extrema across sampled planes
    const peakCandidates = [];
    let volPosSum = 0.0;
    let volNegSum = 0.0;
    let volPosCount = 0;
    let volNegCount = 0;

    const zStep = nz <= 32 ? 1 : Math.max(1, Math.floor(nz / 16));

    for (let z = 0; z < nz; z += zStep) {
        const s = spectra_3d[z];
        const data = s.raw_data;
        if (!data) continue;

        const curNy = s.n_indirect || ny;
        const curNx = s.n_direct || nx;
        const yStep = curNy <= 128 ? 1 : Math.max(1, Math.floor(curNy / 64));

        for (let y = 0; y < curNy; y += yStep) {
            const rowOffset = y * curNx;
            for (let x = 1; x < curNx - 1; x++) {
                if (isWater(x)) continue;

                const val = data[rowOffset + x];
                const absVal = Math.abs(val);

                // Volume integral of points outside water
                if (absVal >= peakThresh) {
                    if (val > 0) {
                        volPosCount++;
                        volPosSum += val;
                    } else {
                        volNegCount++;
                        volNegSum += -val;
                    }
                }

                // 1D local extremum along direct dimension
                if (absVal >= peakThresh) {
                    const left = Math.abs(data[rowOffset + x - 1]);
                    const right = Math.abs(data[rowOffset + x + 1]);
                    if (absVal >= left && absVal >= right) {
                        peakCandidates.push({ val: val, absVal: absVal });
                    }
                }
            }
        }
    }

    // Sort candidate peaks by absolute intensity descending and inspect top 50
    peakCandidates.sort((a, b) => b.absVal - a.absVal);
    const topPeaks = peakCandidates.slice(0, 50);

    let numPos = 0;
    let numNeg = 0;
    let sumPos = 0.0;
    let sumNeg = 0.0;

    for (const p of topPeaks) {
        if (p.val > 0) {
            numPos++;
            sumPos += p.val;
        } else if (p.val < 0) {
            numNeg++;
            sumNeg += -p.val;
        }
    }

    append_3d_log(`[phase-check] Polarity check (top ${topPeaks.length} peaks): ${numPos} pos (sum=${sumPos.toExponential(2)}), ${numNeg} neg (sum=${sumNeg.toExponential(2)}) | Volume: pos=${volPosCount}, neg=${volNegCount}`);

    // Rule 1: Evaluated on top peaks
    if (topPeaks.length >= 3) {
        if (numNeg > numPos) return true;
        if (numNeg === numPos && sumNeg > sumPos) return true;
        if (sumNeg > 1.3 * sumPos && numNeg >= 2) return true;
        return false;
    }

    if (topPeaks.length > 0) {
        if (numNeg > numPos) return true;
        if (sumNeg > sumPos) return true;
        return false;
    }

    // Rule 2: Fallback on volume integral outside water
    if (volNegCount > 0 || volPosCount > 0) {
        if (volNegCount > volPosCount && volNegSum > volPosSum) return true;
        if (volNegSum > 1.5 * volPosSum) return true;
    }

    // Rule 3: Fallback on global spectral min vs max outside water
    let globalMax = -Infinity;
    let globalMin = Infinity;
    for (let z = 0; z < Math.min(nz, 4); z++) {
        const s = spectra_3d[z];
        if (!s.raw_data) continue;
        const curNx = s.n_direct || nx;
        const curNy = s.n_indirect || ny;
        for (let y = 0; y < curNy; y++) {
            const rowOffset = y * curNx;
            for (let x = 0; x < curNx; x++) {
                if (isWater(x)) continue;
                const v = s.raw_data[rowOffset + x];
                if (v > globalMax) globalMax = v;
                if (v < globalMin) globalMin = v;
            }
        }
    }

    if (Math.abs(globalMin) > 1.5 * Math.abs(globalMax) && Math.abs(globalMin) > peakThresh) {
        return true;
    }

    return false;
}
window.is_spectra_3d_majority_negative = is_spectra_3d_majority_negative;

/**
 * Reads the raw axis label for a 3D dimension ('x', 'y', or 'z') from last_fid_nuclei or NMRPipe header.
 *
 * @param {string} dim - 'x', 'y', or 'z'
 * @param {object} s0 - Reference 3D spectrum plane object
 * @returns {string} Raw axis label (trimmed) or ''
 */
function get_3d_dim_raw_label(dim, s0) {
    const normDim = String(dim || '').toLowerCase();
    const cached = (window.last_fid_nuclei && window.last_fid_nuclei[normDim])
        ? String(window.last_fid_nuclei[normDim]).replace(/[\x00-\x1F\x7F-\x9F<>]/g, '').trim()
        : '';
    if (cached) return cached;

    if (s0 && s0.header) {
        const dimOrderIdx = normDim === 'x' ? 24 : (normDim === 'y' ? 25 : (normDim === 'z' ? 26 : -1));
        if (dimOrderIdx !== -1) {
            const dimNum = Math.round(s0.header[dimOrderIdx]);
            const labelWord = dimNum === 1 ? 18 : (dimNum === 2 ? 16 : (dimNum === 3 ? 20 : (dimNum === 4 ? 22 : -1)));
            if (labelWord !== -1 && s0.header.buffer) {
                try {
                    const byteOffset = (s0.header.byteOffset || 0) + labelWord * 4;
                    if (byteOffset + 8 <= s0.header.buffer.byteLength) {
                        const uint8 = new Uint8Array(s0.header.buffer, byteOffset, 8);
                        let str = '';
                        for (let i = 0; i < 8; i++) {
                            if (uint8[i] === 0) break;
                            str += String.fromCharCode(uint8[i]);
                        }
                        return str.replace(/[\x00-\x1F\x7F-\x9F<>]/g, '').trim();
                    }
                } catch (e) {
                    // Ignore header label decode failure
                }
            }
        }
    }
    return '';
}

/**
 * Checks whether a raw axis label explicitly denotes an amide HN proton dimension.
 *
 * @param {string} label - Raw axis label
 * @returns {boolean}
 */
function is_hn_axis_label(label) {
    const clean = String(label || '').replace(/[\x00-\x1F\x7F-\x9F<>]/g, '').trim().toUpperCase();
    return /^(?:1?H_?N\d*|H1_?N\d*|HN\d*|H\(?N\)?)$/.test(clean);
}

/**
 * Automatically detects the target axis ('x', 'y', or 'z') for HN cutoff.
 * Skips (returns axis: null) if no 15N dimension is present (e.g. 13C-only / 13C-NOESY).
 * When 15N is present, prioritizes an explicit HN label among 1H axes, then falls back
 * to the direct dimension ('x' if 1H, else the first 1H axis).
 *
 * @param {object} s0 - Reference 3D spectrum plane object
 * @returns {{ axis: string|null, reason: string, label: string }}
 */
function detect_hn_dimension_3d(s0) {
    if (!s0) {
        return { axis: null, reason: 'no_spectrum', label: '' };
    }

    const dims = ['x', 'y', 'z'];
    const nucTypes = {};
    const rawLabels = {};
    for (const d of dims) {
        nucTypes[d] = get_3d_dim_nucleus_type(d, s0);
        rawLabels[d] = get_3d_dim_raw_label(d, s0);
    }

    const has15N = dims.some(d => nucTypes[d] === '15N');
    if (!has15N) {
        return { axis: null, reason: 'no_15n', label: '' };
    }

    const hDims = dims.filter(d => nucTypes[d] === '1H');
    if (hDims.length === 0) {
        return { axis: null, reason: 'no_1h', label: '' };
    }

    // 1. Prefer an explicit HN label among 1H axes (e.g. HN, 1HN, H_N)
    const hnLabeled = hDims.filter(d => is_hn_axis_label(rawLabels[d]));
    if (hnLabeled.length > 0) {
        const chosen = hnLabeled.includes('x') ? 'x' : hnLabeled[0];
        return { axis: chosen, reason: 'hn_label', label: rawLabels[chosen] };
    }

    // 2. Fall back to the direct dimension ('x') if it is 1H, otherwise the first 1H axis
    if (hDims.includes('x')) {
        return { axis: 'x', reason: 'direct_dim', label: rawLabels.x };
    }
    return { axis: hDims[0], reason: 'single_or_first_1h', label: rawLabels[hDims[0]] };
}

/**
 * Resolves which axis (or null to skip) should be used for HN cutoff based on UI mode ('auto'|'x'|'y'|'z').
 *
 * @param {string} dimMode - 'auto', 'x', 'y', or 'z'
 * @param {object} s0 - Reference 3D spectrum plane object
 * @returns {{ axis: string|null, reason: string, label: string }}
 */
function resolve_hn_cutoff_axis_3d(dimMode, s0) {
    const mode = String(dimMode || 'auto').trim().toLowerCase();
    if (mode === 'x' || mode === 'y' || mode === 'z') {
        return { axis: mode, reason: 'manual', label: get_3d_dim_raw_label(mode, s0) };
    }
    return detect_hn_dimension_3d(s0);
}

/**
 * Automatically sets #select_hn_cutoff_dim to 'x', 'y', or 'z' (or unchecks #check_hn_cutoff
 * when no 15N dimension is present) after a 3D spectrum finishes loading.
 *
 * @param {object} s0 - Reference 3D spectrum plane object
 */
function auto_configure_hn_cutoff_ui(s0) {
    const checkCutoff = document.getElementById("check_hn_cutoff");
    const inputStart = document.getElementById("input_hn_cutoff_start");
    const inputEnd = document.getElementById("input_hn_cutoff_end");
    const selectDim = document.getElementById("select_hn_cutoff_dim");
    if (!checkCutoff || !selectDim) return;

    const detected = detect_hn_dimension_3d(s0);
    if (detected && detected.axis) {
        selectDim.value = detected.axis;
        checkCutoff.checked = true;
        if (inputStart) inputStart.disabled = false;
        if (inputEnd) inputEnd.disabled = false;
        selectDim.disabled = false;
        const labelNote = detected.label ? `, label=${detected.label}` : '';
        append_3d_log(`[main] HN cutoff axis automatically set to ${detected.axis.toUpperCase()} (${detected.reason}${labelNote}).`);
    } else {
        checkCutoff.checked = false;
        if (inputStart) inputStart.disabled = true;
        if (inputEnd) inputEnd.disabled = true;
        selectDim.disabled = true;
        const first1H = ['x', 'y', 'z'].find(d => get_3d_dim_nucleus_type(d, s0) === '1H');
        if (first1H) selectDim.value = first1H;
        const reasonMsg = (detected && detected.reason === 'no_15n')
            ? "no 15N dimension detected (e.g. 13C-only spectrum)"
            : "no 1H dimension detected";
        append_3d_log(`[main] HN cutoff automatically unchecked: ${reasonMsg}.`);
    }
}

/**
 * Filters 3D peak list text by excluding peaks whose HN chemical shift along `axis` falls in [min_ppm, max_ppm].
 * @param {string} text - Peak list text
 * @param {number} min_ppm - Minimum chemical shift of exclusion range
 * @param {number} max_ppm - Maximum chemical shift of exclusion range
 * @param {string} [axis='x'] - Target axis ('x', 'y', or 'z')
 * @returns {string} Filtered peak list text
 */
function filter_peaks_string_by_hn_cutoff(text, min_ppm, max_ppm, axis = 'x') {
    if (!text || typeof text !== 'string') return text;
    const normAxis = ['x', 'y', 'z'].includes(String(axis || '').toLowerCase()) ? String(axis).toLowerCase() : 'x';
    const prefix = normAxis.toUpperCase();
    const ppmCol = `${prefix}_Center_ppm`;
    const idxCol = `${prefix}_Center`;
    const startProp = `${normAxis}_ppm_start`;
    const stepProp = `${normAxis}_ppm_step`;

    let lines = text.split('\n');
    let filteredLines = [];
    let header_map = null;
    let removed_count = 0;
    const s0 = (typeof spectra_3d !== 'undefined' && spectra_3d && spectra_3d.length > 0) ? spectra_3d[0] : null;

    for (let line of lines) {
        let trimmed = line.trim();
        if (!trimmed || trimmed.startsWith("#")) {
            filteredLines.push(line);
            continue;
        }

        let parts = trimmed.split(/\s+/);

        if (!header_map) {
            let is_format1 = parts.includes("Partition") && parts.includes("Peak") && parts.includes("Amplitude") && parts.includes("X_Center") && parts.includes("X_FWHH");
            let is_format2 = parts.includes("X_Center") && parts.includes("Y_Center") && parts.includes("Z_Center") && parts.includes("X_Center_ppm") && parts.includes("Height");
            let is_format3 = parts.includes("Peak") && parts.includes("Amplitude") && parts.includes("X_Center");

            if (is_format1 || is_format2 || is_format3) {
                header_map = {};
                parts.forEach((col, idx) => {
                    header_map[col] = idx;
                });
            }
            filteredLines.push(line);
            continue;
        }

        if (trimmed.startsWith("=") || trimmed.startsWith("-") || trimmed.startsWith("Rank") || trimmed.startsWith("Peak")) {
            filteredLines.push(line);
            continue;
        }

        let axis_ppm = undefined;
        if (header_map[ppmCol] !== undefined && header_map[ppmCol] < parts.length) {
            let val = parseFloat(parts[header_map[ppmCol]]);
            if (!isNaN(val)) axis_ppm = val;
        }

        if (axis_ppm === undefined && header_map[idxCol] !== undefined && header_map[idxCol] < parts.length && s0) {
            let val = parseFloat(parts[header_map[idxCol]]);
            if (!isNaN(val) && typeof s0[startProp] === 'number' && typeof s0[stepProp] === 'number') {
                axis_ppm = s0[startProp] + val * s0[stepProp];
            }
        }

        if (axis_ppm !== undefined && axis_ppm >= min_ppm && axis_ppm <= max_ppm) {
            removed_count++;
            continue; // Exclude peak in cutoff range
        }

        filteredLines.push(line);
    }

    if (removed_count > 0) {
        append_3d_log(`[main] HN cutoff (${prefix} axis) filtered out ${removed_count} peak(s) in range ${min_ppm.toFixed(2)}–${max_ppm.toFixed(2)} ppm.`);
        console.log(`[main] HN cutoff (${prefix} axis) filtered out ${removed_count} peak(s) in range ${min_ppm.toFixed(2)}–${max_ppm.toFixed(2)} ppm.`);
    }

    return filteredLines.join('\n');
}

async function run_peak_fit_3d_workflow() {
    if (!spectra_3d || spectra_3d.length === 0) {
        alert("No spectrum loaded to run peak picking/fitting.");
        return;
    }

    append_3d_log("[main] Preparing spectrum buffer for peak picking & fitting...");

    // Disable loading buttons to prevent concurrent actions
    set_loading_buttons_state(true);

    try {
        const buffer = create_ft3_buffer();
        if (!buffer) {
            throw new Error("Failed to compile currently loaded spectrum to an FT3 buffer.");
        }

        let s0 = spectra_3d[0];

        let newPeakCutoff = 0.4;
        let cutoff_input = document.getElementById("input_new_peak_cutoff");
        if (cutoff_input) {
            newPeakCutoff = parseFloat(cutoff_input.value);
            if (isNaN(newPeakCutoff)) newPeakCutoff = 0.4;
        }

        // HN dimension cutoff region (e.g. 5.5 to 4.5 ppm water region suppression)
        let hnCutoffEnabled = false;
        let hnCutoffStart = 5.5;
        let hnCutoffEnd = 4.5;
        let hnCutoffMin = 4.5;
        let hnCutoffMax = 5.5;
        let hnCutoffDimMode = 'auto';

        const checkCutoff = document.getElementById("check_hn_cutoff");
        const inputCutoffStart = document.getElementById("input_hn_cutoff_start");
        const inputCutoffEnd = document.getElementById("input_hn_cutoff_end");
        const selectCutoffDim = document.getElementById("select_hn_cutoff_dim");

        if (checkCutoff && checkCutoff.checked) {
            hnCutoffEnabled = true;
            if (inputCutoffStart && !isNaN(parseFloat(inputCutoffStart.value))) {
                hnCutoffStart = parseFloat(inputCutoffStart.value);
            }
            if (inputCutoffEnd && !isNaN(parseFloat(inputCutoffEnd.value))) {
                hnCutoffEnd = parseFloat(inputCutoffEnd.value);
            }
            if (selectCutoffDim && selectCutoffDim.value) {
                hnCutoffDimMode = String(selectCutoffDim.value).toLowerCase();
            }
            hnCutoffMin = Math.min(hnCutoffStart, hnCutoffEnd);
            hnCutoffMax = Math.max(hnCutoffStart, hnCutoffEnd);
        }

        let hnCutoffAxis = null;
        let hnCutoffActive = false;
        if (hnCutoffEnabled) {
            const resolved = resolve_hn_cutoff_axis_3d(hnCutoffDimMode, s0);
            if (!resolved || !resolved.axis) {
                const reasonMsg = resolved && resolved.reason === 'no_15n'
                    ? "no 15N dimension detected (e.g. 13C-only spectrum)"
                    : "no 1H dimension detected";
                append_3d_log(`[main] HN cutoff (${hnCutoffDimMode}) skipped: ${reasonMsg}.`);
            } else {
                hnCutoffAxis = resolved.axis;
                const nz = spectra_3d.length;
                const ny = s0.n_indirect;
                const nx = s0.n_direct;
                const axisStart = hnCutoffAxis === 'x' ? s0.x_ppm_start : (hnCutoffAxis === 'y' ? s0.y_ppm_start : s0.z_ppm_start);
                const axisStep = hnCutoffAxis === 'x' ? s0.x_ppm_step : (hnCutoffAxis === 'y' ? s0.y_ppm_step : s0.z_ppm_step);
                const axisLen = hnCutoffAxis === 'x' ? nx : (hnCutoffAxis === 'y' ? ny : nz);

                if (typeof axisStart === 'number' && typeof axisStep === 'number' && axisStep !== 0 && axisLen > 0) {
                    hnCutoffActive = true;
                    const idx1 = Math.round((hnCutoffMin - axisStart) / axisStep);
                    const idx2 = Math.round((hnCutoffMax - axisStart) / axisStep);
                    const idxLow = Math.max(0, Math.min(idx1, idx2));
                    const idxHigh = Math.min(axisLen - 1, Math.max(idx1, idx2));

                    if (idxLow <= idxHigh) {
                        const floatView = new Float32Array(buffer);
                        const has_ri = s0.raw_data_ri && s0.raw_data_ri.length > 0;
                        const has_ir = s0.raw_data_ir && s0.raw_data_ir.length > 0;
                        const has_ii = s0.raw_data_ii && s0.raw_data_ii.length > 0;
                        let parts_per_trace = 1;
                        if (has_ri) parts_per_trace++;
                        if (has_ir) parts_per_trace++;
                        if (has_ii) parts_per_trace++;

                        const trace_len = nx * parts_per_trace;
                        if (hnCutoffAxis === 'x') {
                            for (let z = 0; z < nz; z++) {
                                for (let y = 0; y < ny; y++) {
                                    const trace_offset = 512 + (z * ny + y) * trace_len;
                                    for (let x = idxLow; x <= idxHigh; x++) {
                                        floatView[trace_offset + x] = 0.0;
                                        for (let p = 1; p < parts_per_trace; p++) {
                                            floatView[trace_offset + p * nx + x] = 0.0;
                                        }
                                    }
                                }
                            }
                        } else if (hnCutoffAxis === 'y') {
                            for (let z = 0; z < nz; z++) {
                                for (let y = idxLow; y <= idxHigh; y++) {
                                    const rowStart = 512 + (z * ny + y) * trace_len;
                                    floatView.fill(0.0, rowStart, rowStart + trace_len);
                                }
                            }
                        } else if (hnCutoffAxis === 'z') {
                            const planeLen = ny * trace_len;
                            for (let z = idxLow; z <= idxHigh; z++) {
                                const planeStart = 512 + z * planeLen;
                                floatView.fill(0.0, planeStart, planeStart + planeLen);
                            }
                        }
                        const actual_ppm_start = (axisStart + idxLow * axisStep).toFixed(3);
                        const actual_ppm_end = (axisStart + idxHigh * axisStep).toFixed(3);
                        const labelNote = resolved.label ? `, label=${resolved.label}` : '';
                        append_3d_log(`[main] HN cutoff active on ${hnCutoffAxis.toUpperCase()} axis (${resolved.reason}${labelNote}): zeroed region ${hnCutoffMin.toFixed(2)}–${hnCutoffMax.toFixed(2)} ppm (indices ${idxLow}..${idxHigh}, ~${actual_ppm_start}..${actual_ppm_end} ppm) in spectrum buffer.`);
                    }
                }
            }
        }

        window.last_3d_hn_cutoff = {
            enabled: hnCutoffActive,
            axis: hnCutoffAxis,
            min_ppm: hnCutoffMin,
            max_ppm: hnCutoffMax
        };
        const ft3Bytes = new Uint8Array(buffer);
        append_3d_log(`[main] Posting pick_and_fit_3d job to worker with buffer size ${ft3Bytes.length} bytes...`);
        document.getElementById("webassembly_message").innerText = "Peak picking & fitting in progress (iterative fitting partitions)...";

        const positiveOnlyEl = document.getElementById("check_peak_fit_positive_only");
        const secondPassEl = document.getElementById("check_peak_fit_second_pass");
        const readOptionalPositiveFloat = (id) => {
            const el = document.getElementById(id);
            if (!el) return null;
            const raw = String(el.value || '').trim();
            if (!raw) return null;
            const val = parseFloat(raw);
            return (Number.isFinite(val) && val > 0) ? val : null;
        };
        const scale1 = readOptionalPositiveFloat("input_scale1");
        const scale2 = readOptionalPositiveFloat("input_scale2");
        const scale3 = readOptionalPositiveFloat("input_scale3");

        get_or_create_web_worker_3d().postMessage({
            "#sym:webassembly_job ": "pick_and_fit_3d",
            ft3Bytes: ft3Bytes,
            positiveOnly: positiveOnlyEl ? positiveOnlyEl.checked : true,
            runWeakPass: secondPassEl ? secondPassEl.checked : false,
            newPeakCutoff: newPeakCutoff,
            scale1: scale1,
            scale2: scale2,
            scale3: scale3,
            hnCutoffEnabled: hnCutoffActive,
            hnCutoffAxis: hnCutoffAxis || 'x',
            hnCutoffMin: hnCutoffMin,
            hnCutoffMax: hnCutoffMax
        }, [ft3Bytes.buffer]);

    } catch (err) {
        console.error(err);
        append_3d_log("[main-error] Peak picking/fitting startup failed: " + err.message);
        document.getElementById("webassembly_message").innerText = "Peak picking/fitting failed: " + err.message;
        set_loading_buttons_state(false);
    }
}


/**
 * Appends 3D log.
 *
 * @param {any} message - Message
 */
function append_3d_log(message) {
    const area = document.getElementById("log_area_3d");
    if (area && area.style.display === 'none') {
        area.style.display = 'block';
    }
    const logElem = document.getElementById("log");
    if (!logElem) {
        return;
    }
    logElem.value += String(message) + "\n";
    logElem.scrollTop = logElem.scrollHeight;
}

/**
 * Calculates global phase correction parameters (p0, p1) for the full spectrum
 * by extrapolating from local phase predictions at the edges of an extracted spectrum.
 * @param {number} leftEdge - Phase predicted at the left edge (index 0) of the extract.
 * @param {number} rightEdge - Phase predicted at the right edge (index nx) of the extract.
 * @param {number[]} fullPpmRange - [start, end] PPM of the full spectrum.
 * @param {number[]} extractPpmRange - [start, end] PPM of the extract.
 */
function get_full_spectrum_phase_correction(leftEdge, rightEdge, fullPpmRange, extractPpmRange) {
    if (!fullPpmRange || !extractPpmRange || fullPpmRange.length < 2 || extractPpmRange.length < 2) {
        return { p0: leftEdge, p1: rightEdge - leftEdge };
    }
    let ppm_full_start = fullPpmRange[0];
    let ppm_full_end = fullPpmRange[1];
    let ppm_extract_start = extractPpmRange[0];
    let ppm_extract_end = extractPpmRange[1];

    let extSpan = ppm_extract_end - ppm_extract_start;
    let fullSpan = ppm_full_end - ppm_full_start;

    // Ensure both spans are directed the same way
    if (extSpan * fullSpan < 0) {
        const tmp = ppm_full_start;
        ppm_full_start = ppm_full_end;
        ppm_full_end = tmp;
        fullSpan = ppm_full_end - ppm_full_start;
    }

    // Safety checks: avoid division by zero or unrealistic extrapolation factors
    if (Math.abs(extSpan) < 1e-4) {
        return { p0: leftEdge, p1: rightEdge - leftEdge };
    }

    const scaleFactor = Math.abs(fullSpan / extSpan);
    if (!Number.isFinite(scaleFactor) || scaleFactor > 15.0 || scaleFactor < 0.1) {
        console.warn('[3D] Extrapolation ratio out of plausible bounds (' + scaleFactor.toFixed(2) + '). Falling back to local phase.');
        return { p0: leftEdge, p1: rightEdge - leftEdge };
    }

    // Slope in degrees per PPM
    const slope = (rightEdge - leftEdge) / extSpan;

    // p0 is at ppm_full_start (left edge of the full spectrum)
    const p0 = leftEdge + slope * (ppm_full_start - ppm_extract_start);

    // p1 is the total phase change across the full spectrum
    const p1 = slope * fullSpan;

    return {
        p0: p0,
        p1: p1,
        ppm_full_start: ppm_full_start,
        ppm_extract_start: ppm_extract_start,
        ppm_extract_end: ppm_extract_end,
        ppm_full_end: ppm_full_end
    };
}

/**
 * Appends 3D worker stdout.
 *
 * @param {any} stdoutText - Stdout text
 */
function append_3d_worker_stdout(stdoutText) {
    const area = document.getElementById("log_area_3d");
    if (area && area.style.display === 'none') {
        area.style.display = 'block';
    }
    const logElem = document.getElementById("log");
    if (!logElem) {
        return;
    }

    const text = stdoutText == null ? "" : String(stdoutText);

    // Capture spectral metadata from direct dimension processing.
    // Targeted line example: "Direct metadata after extraction: SW ... ppm [full] -> [ext]"
    // Explicitly matches: "ppm [11.7046, -2.29145] -> [9.79016, 6.39199]"
    // Format: "ppm [full_start, full_end] -> [ext_start, ext_end]"
    const num_re = /[-+]?\d*\.?\d+(?:[eE][-+]?\d+)?/;
    const ppmRegex = new RegExp(`ppm\\s*\\[\\s*(${num_re.source})\\s*,\\s*(${num_re.source})\\s*\\]\\s*->\\s*\\[\\s*(${num_re.source})\\s*,\\s*(${num_re.source})\\s*\\]`);
    const match = text.match(ppmRegex);
    if (match) {
        window.last_fid_full_ppm_range = [parseFloat(match[1]), parseFloat(match[2])];
        window.last_fid_extract_ppm_range = [parseFloat(match[3]), parseFloat(match[4])];
        console.log('[3D] Captured spectral metadata:', window.last_fid_full_ppm_range, window.last_fid_extract_ppm_range);
    }

    // Capture nuclear names (F1, F2, F3)
    // Examples:
    // "[worker] F2: nucleus=1H, size=1024, ppm=[11.7115, -2.29145]"
    // "[worker] F1: nucleus=15N, size=30, ppm=[135.154, 100.152]"
    // "[worker] F3: nucleus=1H, size=95, ppm=[11.8452, -2.15772]"
    const nucleusRegex = /(F[123]):\s*nucleus=([^,]+)/;
    const nucMatch = text.match(nucleusRegex);
    if (nucMatch) {
        const dim = nucMatch[1];
        const nuc = nucMatch[2].trim();
        if (dim === 'F2') window.last_fid_nuclei.x = nuc;
        else if (dim === 'F3') window.last_fid_nuclei.y = nuc;
        else if (dim === 'F1') window.last_fid_nuclei.z = nuc;

        console.log(`[3D] Captured nucleus for ${dim}: ${nuc}`);
        update_all_plot_axis_labels();
    }

    logElem.value += "[worker] " + text;
    if (!text.endsWith("\n")) {
        logElem.value += "\n";
    }
    logElem.scrollTop = logElem.scrollHeight;
}

/**
 * Extract nuclei names from spectrum header.
 * @param {spectrum} s - Spectrum object
 */
function extract_nuclei_from_spectrum(s) {
    if (!s || !s.header) return;
    const header = s.header;
    const dimorder1 = header[24];
    const dimorder2 = header[25];
    const dimorder3 = header[26];

    const getLabelIndex = (dim) => {
        if (dim === 1) return 18;
        if (dim === 2) return 16;
        if (dim === 3) return 20;
        return null;
    };

    const readLabel = (dim) => {
        const idx = getLabelIndex(dim);
        if (idx === null) return "";
        try {
            const uint8 = new Uint8Array(header.buffer, s.header.byteOffset + idx * 4, 8);
            let str = "";
            for (let i = 0; i < 8; i++) {
                if (uint8[i] === 0) break;
                str += String.fromCharCode(uint8[i]);
            }
            return str.trim();
        } catch (e) {
            console.error("Error reading NMRPipe label for dimension " + dim, e);
            return "";
        }
    };

    const lx = readLabel(dimorder1);
    const ly = readLabel(dimorder2);
    const lz = readLabel(dimorder3);

    window.last_fid_nuclei = {
        x: lx || (window.last_fid_nuclei ? window.last_fid_nuclei.x : "") || "",
        y: ly || (window.last_fid_nuclei ? window.last_fid_nuclei.y : "") || "",
        z: lz || (window.last_fid_nuclei ? window.last_fid_nuclei.z : "") || ""
    };
    update_all_plot_axis_labels();
}

/**
 * Updates the 3D Spectrum Information section above Standard Orthogonal Views.
 * Displays Nuclear (Nucleus), Hz (Spectral Width, Frequency, Hz Range), and PPM Range for each dimension.
 */
function update_3d_spectrum_info() {
    const el_nuc_x = document.getElementById("spec_info_nuc_x");
    if (!el_nuc_x) return;

    const el_sw_x = document.getElementById("spec_info_sw_hz_x");
    const el_frq_x = document.getElementById("spec_info_frq_x");
    const el_ppm_x = document.getElementById("spec_info_ppm_range_x");
    const el_hz_x = document.getElementById("spec_info_hz_range_x");
    const el_pts_x = document.getElementById("spec_info_points_x");

    const el_nuc_y = document.getElementById("spec_info_nuc_y");
    const el_sw_y = document.getElementById("spec_info_sw_hz_y");
    const el_frq_y = document.getElementById("spec_info_frq_y");
    const el_ppm_y = document.getElementById("spec_info_ppm_range_y");
    const el_hz_y = document.getElementById("spec_info_hz_range_y");
    const el_pts_y = document.getElementById("spec_info_points_y");

    const el_nuc_z = document.getElementById("spec_info_nuc_z");
    const el_sw_z = document.getElementById("spec_info_sw_hz_z");
    const el_frq_z = document.getElementById("spec_info_frq_z");
    const el_ppm_z = document.getElementById("spec_info_ppm_range_z");
    const el_hz_z = document.getElementById("spec_info_hz_range_z");
    const el_pts_z = document.getElementById("spec_info_points_z");

    if (!spectra_3d || spectra_3d.length === 0) {
        [el_nuc_x, el_sw_x, el_frq_x, el_ppm_x, el_hz_x, el_pts_x,
         el_nuc_y, el_sw_y, el_frq_y, el_ppm_y, el_hz_y, el_pts_y,
         el_nuc_z, el_sw_z, el_frq_z, el_ppm_z, el_hz_z, el_pts_z].forEach(el => {
            if (el) el.innerText = "-";
        });
        const row_y = document.getElementById("row_dim_y_sec");
        if (row_y) row_y.style.display = "none";
        const row_z = document.getElementById("row_dim_z_sec");
        if (row_z) row_z.style.display = "none";
        const dash_y = document.getElementById("sec_axis_not_allowed_y");
        if (dash_y) dash_y.style.display = "none";
        const dash_z = document.getElementById("sec_axis_not_allowed_z");
        if (dash_z) dash_z.style.display = "none";
        const btn_y = document.getElementById("btn_open_sec_axis_y");
        if (btn_y) {
            btn_y.style.display = "inline-block";
            btn_y.innerText = "+ 2nd Axis";
            btn_y.style.backgroundColor = "#0369a1";
        }
        const btn_z = document.getElementById("btn_open_sec_axis_z");
        if (btn_z) {
            btn_z.style.display = "inline-block";
            btn_z.innerText = "+ 2nd Axis";
            btn_z.style.backgroundColor = "#0369a1";
        }
        if (typeof update_hsqc_spectrum_info === "function") update_hsqc_spectrum_info();
        return;
    }

    const s0 = spectra_3d[0];
    const nx = (window.last_fid_nuclei && window.last_fid_nuclei.x) ? window.last_fid_nuclei.x : "-";
    const ny = (window.last_fid_nuclei && window.last_fid_nuclei.y) ? window.last_fid_nuclei.y : "-";
    const nz = (window.last_fid_nuclei && window.last_fid_nuclei.z) ? window.last_fid_nuclei.z : "-";

    const formatNumber = (num, decimals = 2) => {
        if (num === undefined || num === null || isNaN(num)) return "-";
        return Number(num).toLocaleString(undefined, { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
    };

    // Helper to extract frequency & spectral width fallbacks from header if needed
    const getDimHeaderVal = (dimOrderIdx, f1Offset, f2Offset, f3Offset) => {
        if (!s0.header) return 0;
        const dim = s0.header[dimOrderIdx];
        if (dim === 1) return s0.header[f1Offset] || 0;
        if (dim === 2) return s0.header[f2Offset] || 0;
        if (dim === 3) return s0.header[f3Offset] || 0;
        return 0;
    };

    // --- Direct Dimension (x) ---
    const pts_x = s0.n_direct || (s0.header ? Math.round(s0.header[99]) : 0);
    const frq_x = s0.frq1 || getDimHeaderVal(24, 218, 119, 10);
    const x_start = s0.x_ppm_start;
    const x_step = s0.x_ppm_step;
    const x_end = (x_start !== undefined && x_step !== undefined && pts_x > 0) ? (x_start + (pts_x - 1) * x_step) : undefined;
    const x_width_ppm = s0.x_ppm_width !== undefined ? Math.abs(s0.x_ppm_width) : ((x_start !== undefined && x_end !== undefined) ? Math.abs(x_start - x_end) : 0);
    const sw_x = s0.sw1 || getDimHeaderVal(24, 229, 100, 11) || (frq_x > 0 ? x_width_ppm * frq_x : 0);

    el_nuc_x.innerText = nx;
    el_pts_x.innerText = pts_x ? pts_x.toLocaleString() : "-";
    el_sw_x.innerText = sw_x > 0 ? `${formatNumber(sw_x, 2)} Hz` : "-";
    el_frq_x.innerText = frq_x > 0 ? `${formatNumber(frq_x, 3)} MHz` : "-";
    if (x_start !== undefined && x_end !== undefined) {
        el_ppm_x.innerText = `${x_start.toFixed(3)} to ${x_end.toFixed(3)} ppm (Δ ${x_width_ppm.toFixed(3)} ppm)`;
        if (frq_x > 0) {
            const hz_start = x_start * frq_x;
            const hz_end = x_end * frq_x;
            el_hz_x.innerText = `${formatNumber(hz_start, 1)} to ${formatNumber(hz_end, 1)} Hz (SW: ${formatNumber(sw_x, 1)} Hz)`;
        } else {
            el_hz_x.innerText = sw_x > 0 ? `SW: ${formatNumber(sw_x, 1)} Hz` : "-";
        }
    } else {
        el_ppm_x.innerText = "-";
        el_hz_x.innerText = "-";
    }

    // --- Indirect Dimension 1 (y) ---
    const pts_y = s0.n_indirect || (s0.header ? Math.round(s0.header[219]) : 0);
    const frq_y = s0.frq2 || getDimHeaderVal(25, 218, 119, 10);
    const y_start = s0.y_ppm_start;
    const y_step = s0.y_ppm_step;
    const y_end = (y_start !== undefined && y_step !== undefined && pts_y > 0) ? (y_start + (pts_y - 1) * y_step) : undefined;
    const y_width_ppm = s0.y_ppm_width !== undefined ? Math.abs(s0.y_ppm_width) : ((y_start !== undefined && y_end !== undefined) ? Math.abs(y_start - y_end) : 0);
    const sw_y = s0.sw2 || getDimHeaderVal(25, 229, 100, 11) || (frq_y > 0 ? y_width_ppm * frq_y : 0);

    el_nuc_y.innerText = ny;
    el_pts_y.innerText = pts_y ? pts_y.toLocaleString() : "-";
    el_sw_y.innerText = sw_y > 0 ? `${formatNumber(sw_y, 2)} Hz` : "-";
    el_frq_y.innerText = frq_y > 0 ? `${formatNumber(frq_y, 3)} MHz` : "-";
    if (y_start !== undefined && y_end !== undefined) {
        el_ppm_y.innerText = `${y_start.toFixed(3)} to ${y_end.toFixed(3)} ppm (Δ ${y_width_ppm.toFixed(3)} ppm)`;
        if (frq_y > 0) {
            const hz_start = y_start * frq_y;
            const hz_end = y_end * frq_y;
            el_hz_y.innerText = `${formatNumber(hz_start, 1)} to ${formatNumber(hz_end, 1)} Hz (SW: ${formatNumber(sw_y, 1)} Hz)`;
        } else {
            el_hz_y.innerText = sw_y > 0 ? `SW: ${formatNumber(sw_y, 1)} Hz` : "-";
        }
    } else {
        el_ppm_y.innerText = "-";
        el_hz_y.innerText = "-";
    }

    // --- Indirect Dimension 2 / Planes (z) ---
    const pts_z = spectra_3d.length || s0.n_indirect2 || (s0.header ? Math.round(s0.header[15]) : 0);
    const frq_z = s0.frq3 || getDimHeaderVal(26, 218, 119, 10);
    const z_start = s0.z_ppm_start;
    const z_step = s0.z_ppm_step;
    const z_end = (z_start !== undefined && z_step !== undefined && pts_z > 0) ? (z_start + (pts_z - 1) * z_step) : undefined;
    const z_width_ppm = s0.z_ppm_width !== undefined ? Math.abs(s0.z_ppm_width) : ((z_start !== undefined && z_end !== undefined) ? Math.abs(z_start - z_end) : 0);
    const sw_z = s0.sw3 || getDimHeaderVal(26, 229, 100, 11) || (frq_z > 0 ? z_width_ppm * frq_z : 0);

    el_nuc_z.innerText = nz;
    el_pts_z.innerText = pts_z ? pts_z.toLocaleString() : "-";
    el_sw_z.innerText = sw_z > 0 ? `${formatNumber(sw_z, 2)} Hz` : "-";
    el_frq_z.innerText = frq_z > 0 ? `${formatNumber(frq_z, 3)} MHz` : "-";
    if (z_start !== undefined && z_end !== undefined) {
        el_ppm_z.innerText = `${z_start.toFixed(3)} to ${z_end.toFixed(3)} ppm (Δ ${z_width_ppm.toFixed(3)} ppm)`;
        if (frq_z > 0) {
            const hz_start = z_start * frq_z;
            const hz_end = z_end * frq_z;
            el_hz_z.innerText = `${formatNumber(hz_start, 1)} to ${formatNumber(hz_end, 1)} Hz (SW: ${formatNumber(sw_z, 1)} Hz)`;
        } else {
            el_hz_z.innerText = sw_z > 0 ? `SW: ${formatNumber(sw_z, 1)} Hz` : "-";
        }
    } else {
        el_ppm_z.innerText = "-";
        el_hz_z.innerText = "-";
    }

    // --- 2nd Parallel Axis rows & buttons ---
    const cfg_y = (window.secondary_axis_config) ? window.secondary_axis_config.y : null;
    const row_y_sec = document.getElementById("row_dim_y_sec");
    if (row_y_sec) {
        if (cfg_y) {
            row_y_sec.style.display = "";
            const el_nuc = document.getElementById("spec_info_nuc_y_sec");
            const el_sw = document.getElementById("spec_info_sw_hz_y_sec");
            const el_frq = document.getElementById("spec_info_frq_y_sec");
            const el_ppm = document.getElementById("spec_info_ppm_range_y_sec");
            const el_hz = document.getElementById("spec_info_hz_range_y_sec");
            const el_pts = document.getElementById("spec_info_points_y_sec");

            if (el_nuc) el_nuc.innerText = cfg_y.nucleus || "-";
            if (el_sw) el_sw.innerText = cfg_y.sw_hz ? `${formatNumber(cfg_y.sw_hz, 2)} Hz` : "-";
            if (el_frq) el_frq.innerText = cfg_y.frq_mhz ? `${formatNumber(cfg_y.frq_mhz, 3)} MHz` : "-";
            if (el_ppm) {
                const dppm = Math.abs(cfg_y.ppm_start - cfg_y.ppm_end);
                el_ppm.innerText = `${cfg_y.ppm_start.toFixed(3)} to ${cfg_y.ppm_end.toFixed(3)} ppm (Δ ${dppm.toFixed(3)} ppm)`;
            }
            if (el_hz) {
                el_hz.innerText = `${formatNumber(cfg_y.hz_start, 1)} to ${formatNumber(cfg_y.hz_end, 1)} Hz`;
            }
            if (el_pts) el_pts.innerText = pts_y ? pts_y.toLocaleString() : "-";
        } else {
            row_y_sec.style.display = "none";
        }
    }
    const allowed_y = is_allowed_secondary_dimension('y');
    const btn_y = document.getElementById("btn_open_sec_axis_y");
    if (btn_y) {
        if (!allowed_y) {
            btn_y.style.display = "none";
            let dash_y = document.getElementById("sec_axis_not_allowed_y");
            if (!dash_y) {
                dash_y = document.createElement("span");
                dash_y.id = "sec_axis_not_allowed_y";
                dash_y.style.color = "#94a3b8";
                dash_y.style.fontSize = "12px";
                dash_y.title = "2nd axis is only allowed for 15N or 13C dimensions";
                dash_y.innerText = "—";
                btn_y.parentNode.appendChild(dash_y);
            }
            dash_y.style.display = "inline";
        } else {
            btn_y.style.display = "inline-block";
            const dash_y = document.getElementById("sec_axis_not_allowed_y");
            if (dash_y) dash_y.style.display = "none";
            if (cfg_y) {
                btn_y.innerText = `Edit (${cfg_y.nucleus})`;
                btn_y.style.backgroundColor = "#059669";
            } else {
                btn_y.innerText = "+ 2nd Axis";
                btn_y.style.backgroundColor = "#0369a1";
            }
        }
    }

    const cfg_z = (window.secondary_axis_config) ? window.secondary_axis_config.z : null;
    const row_z_sec = document.getElementById("row_dim_z_sec");
    if (row_z_sec) {
        if (cfg_z) {
            row_z_sec.style.display = "";
            const el_nuc = document.getElementById("spec_info_nuc_z_sec");
            const el_sw = document.getElementById("spec_info_sw_hz_z_sec");
            const el_frq = document.getElementById("spec_info_frq_z_sec");
            const el_ppm = document.getElementById("spec_info_ppm_range_z_sec");
            const el_hz = document.getElementById("spec_info_hz_range_z_sec");
            const el_pts = document.getElementById("spec_info_points_z_sec");

            if (el_nuc) el_nuc.innerText = cfg_z.nucleus || "-";
            if (el_sw) el_sw.innerText = cfg_z.sw_hz ? `${formatNumber(cfg_z.sw_hz, 2)} Hz` : "-";
            if (el_frq) el_frq.innerText = cfg_z.frq_mhz ? `${formatNumber(cfg_z.frq_mhz, 3)} MHz` : "-";
            if (el_ppm) {
                const dppm = Math.abs(cfg_z.ppm_start - cfg_z.ppm_end);
                el_ppm.innerText = `${cfg_z.ppm_start.toFixed(3)} to ${cfg_z.ppm_end.toFixed(3)} ppm (Δ ${dppm.toFixed(3)} ppm)`;
            }
            if (el_hz) {
                el_hz.innerText = `${formatNumber(cfg_z.hz_start, 1)} to ${formatNumber(cfg_z.hz_end, 1)} Hz`;
            }
            if (el_pts) el_pts.innerText = pts_z ? pts_z.toLocaleString() : "-";
        } else {
            row_z_sec.style.display = "none";
        }
    }
    const allowed_z = is_allowed_secondary_dimension('z');
    const btn_z = document.getElementById("btn_open_sec_axis_z");
    if (btn_z) {
        if (!allowed_z) {
            btn_z.style.display = "none";
            let dash_z = document.getElementById("sec_axis_not_allowed_z");
            if (!dash_z) {
                dash_z = document.createElement("span");
                dash_z.id = "sec_axis_not_allowed_z";
                dash_z.style.color = "#94a3b8";
                dash_z.style.fontSize = "12px";
                dash_z.title = "2nd axis is only allowed for 15N or 13C dimensions";
                dash_z.innerText = "—";
                btn_z.parentNode.appendChild(dash_z);
            }
            dash_z.style.display = "inline";
        } else {
            btn_z.style.display = "inline-block";
            const dash_z = document.getElementById("sec_axis_not_allowed_z");
            if (dash_z) dash_z.style.display = "none";
            if (cfg_z) {
                btn_z.innerText = `Edit (${cfg_z.nucleus})`;
                btn_z.style.backgroundColor = "#059669";
            } else {
                btn_z.innerText = "+ 2nd Axis";
                btn_z.style.backgroundColor = "#0369a1";
            }
        }
    }

    if (typeof update_hsqc_spectrum_info === "function") {
        update_hsqc_spectrum_info();
    }
}
window.update_3d_spectrum_info = update_3d_spectrum_info;

// =========================================================================
// 2nd (Parallel) Axis System Configuration & Controllers
// =========================================================================
window.secondary_axis_config = {
    y: null,
    z: null
};

/**
 * Checks if any secondary axis is currently active.
 * @returns {boolean}
 */
function has_secondary_axis() {
    return !!(window.secondary_axis_config && (window.secondary_axis_config.y || window.secondary_axis_config.z));
}
window.has_secondary_axis = has_secondary_axis;

/**
 * Returns consistent 2D plot margins for all 3 orthogonal slice plots (and projections).
 * Uses larger top and right margins when a 2nd axis exists on either indirect dimension.
 *
 * @param {number} [plot_font_size=24]
 * @returns {{left: number, top: number, right: number, bottom: number}}
 */
function get_3d_plot_margins(plot_font_size = 24) {
    const has_sec = has_secondary_axis();
    return {
        left: 30 + plot_font_size * 5,                                 // 150px
        bottom: 30 + plot_font_size * 3,                               // 102px
        top: has_sec ? (30 + plot_font_size * 3) : 45,                // 102px (largely matches bottom) vs 45px
        right: has_sec ? (30 + plot_font_size * 5) : 65               // 150px (largely matches left) vs 65px
    };
}
window.get_3d_plot_margins = get_3d_plot_margins;

/**
 * Detects whether a dimension's primary nucleus allows adding a 2nd axis.
 * 2nd dimension is ONLY allowed if 1st nuclear is 15N or 13C. That is, do not add for 1H.
 *
 * @param {string} dim - 'y' or 'z'
 * @returns {boolean}
 */
function is_allowed_secondary_dimension(dim) {
    if (!spectra_3d || spectra_3d.length === 0) return false;
    const s0 = spectra_3d[0];
    const normAxis = String(dim).toLowerCase();
    let nuc = (window.last_fid_nuclei && window.last_fid_nuclei[normAxis]) ? String(window.last_fid_nuclei[normAxis]).toUpperCase() : "";

    // Fallback frequency ratio check if nucleus not set in header
    if (!nuc && s0) {
        const frq_x = s0.frq1 || 600.0;
        let frq_dim = (normAxis === 'y') ? s0.frq2 : s0.frq3;
        if (frq_x > 0 && frq_dim > 0) {
            const ratio = frq_dim / frq_x;
            if (ratio > 0.08 && ratio < 0.13) nuc = "15N";
            else if (ratio > 0.20 && ratio < 0.30) nuc = "13C";
            else if (ratio > 0.90 && ratio < 1.10) nuc = "1H";
        }
    }

    if (nuc.includes("1H") || nuc.includes("H1")) return false;
    if (nuc.includes("15N") || nuc.includes("N15") || nuc.includes("13C") || nuc.includes("C13")) return true;
    return false;
}
window.is_allowed_secondary_dimension = is_allowed_secondary_dimension;

/**
 * Opens the modal dialog to define or edit a 2nd parallel axis for indirect dimension y or z.
 * @param {string} dim - 'y' or 'z'
 */
function open_secondary_axis_modal(dim) {
    if (!spectra_3d || spectra_3d.length === 0) {
        alert("Please load a 3D spectrum first.");
        return;
    }
    const normAxis = String(dim).toLowerCase();
    if (normAxis !== 'y' && normAxis !== 'z') return;

    if (!is_allowed_secondary_dimension(normAxis)) {
        const curNuc = (window.last_fid_nuclei && window.last_fid_nuclei[normAxis]) ? window.last_fid_nuclei[normAxis] : (normAxis === 'y' ? 'Indirect 1' : 'Indirect 2');
        alert(`2nd parallel axis is only allowed if the 1st nuclear is 15N or 13C. It cannot be added for ${curNuc}.`);
        return;
    }

    const s0 = spectra_3d[0];
    const ny = (window.last_fid_nuclei && window.last_fid_nuclei.y) ? window.last_fid_nuclei.y : "Indirect 1";
    const nz = (window.last_fid_nuclei && window.last_fid_nuclei.z) ? window.last_fid_nuclei.z : "Indirect 2";

    const targetDimElem = document.getElementById("sec_axis_target_dim");
    if (targetDimElem) targetDimElem.value = normAxis;

    const titleElem = document.getElementById("sec_axis_modal_title");
    const descElem = document.getElementById("sec_axis_current_dim_desc");
    const removeBtn = document.getElementById("btn_sec_axis_remove");

    const getDimHeaderVal = (dimOrderIdx, f1Offset, f2Offset, f3Offset) => {
        if (!s0.header) return 0;
        const d = Math.round(s0.header[dimOrderIdx]);
        if (d === 1) return s0.header[f1Offset] || 0;
        if (d === 2) return s0.header[f2Offset] || 0;
        if (d === 3) return s0.header[f3Offset] || 0;
        return 0;
    };
    const frq_x = s0.frq1 || getDimHeaderVal(24, 218, 119, 10) || 600.0;

    if (normAxis === 'y') {
        if (titleElem) titleElem.innerText = "Define 2nd (Parallel) Axis System — Indirect 1 (y)";
        if (descElem) descElem.innerHTML = `Primary axis: <b>${ny}</b> (Indirect Dimension 1 - y). Placement: 2nd axis displays on the <b>RIGHT</b> of XY slice and ZY slice plots.`;
    } else {
        if (titleElem) titleElem.innerText = "Define 2nd (Parallel) Axis System — Indirect 2 / Planes (z)";
        if (descElem) descElem.innerHTML = `Primary axis: <b>${nz}</b> (Indirect Dimension 2 - z). Placement: 2nd axis displays on the <b>RIGHT</b> of XZ slice and <b>TOP</b> of ZY slice plot.`;
    }

    const existing = window.secondary_axis_config ? window.secondary_axis_config[normAxis] : null;

    const nucInput = document.getElementById("sec_axis_nuclear");
    const frqInput = document.getElementById("sec_axis_frq");
    const startPpmInput = document.getElementById("sec_axis_start_ppm");
    const endPpmInput = document.getElementById("sec_axis_end_ppm");
    const startHzInput = document.getElementById("sec_axis_start_hz");
    const endHzInput = document.getElementById("sec_axis_end_hz");
    const unitSelect = document.getElementById("sec_axis_display_unit");
    const presetSelect = document.getElementById("sec_axis_nuc_preset");

    if (presetSelect) presetSelect.value = "";

    if (existing) {
        if (nucInput) nucInput.value = existing.nucleus || "";
        if (frqInput) frqInput.value = existing.frq_mhz || "";
        if (startPpmInput) startPpmInput.value = (existing.ppm_start !== undefined) ? existing.ppm_start : "";
        if (endPpmInput) endPpmInput.value = (existing.ppm_end !== undefined) ? existing.ppm_end : "";
        if (startHzInput) startHzInput.value = (existing.hz_start !== undefined) ? existing.hz_start.toFixed(1) : "";
        if (endHzInput) endHzInput.value = (existing.hz_end !== undefined) ? existing.hz_end.toFixed(1) : "";
        if (unitSelect) unitSelect.value = existing.unit || "ppm";
        if (removeBtn) removeBtn.style.display = "inline-block";
    } else {
        // Smart defaults based on primary dimension
        const curNuc = (normAxis === 'y' ? ny : nz).toUpperCase();
        let defNuc = "13C";
        let defStartPpm = 185.0;
        let defEndPpm = 165.0;
        if (curNuc.includes("15N")) {
            defNuc = "13C";
            defStartPpm = 72.0;
            defEndPpm = 48.0;
        } else if (curNuc.includes("13C")) {
            defNuc = "15N";
            defStartPpm = 135.0;
            defEndPpm = 105.0;
        }
        let defFrq = frq_x * 0.25144953;
        if (defNuc === "15N") defFrq = frq_x * 0.10132912;

        if (nucInput) nucInput.value = defNuc;
        if (frqInput) frqInput.value = defFrq.toFixed(3);
        if (startPpmInput) startPpmInput.value = defStartPpm;
        if (endPpmInput) endPpmInput.value = defEndPpm;
        if (startHzInput) startHzInput.value = (defStartPpm * defFrq).toFixed(1);
        if (endHzInput) endHzInput.value = (defEndPpm * defFrq).toFixed(1);
        if (unitSelect) unitSelect.value = "ppm";
        if (removeBtn) removeBtn.style.display = "none";
    }

    // Set default mode radio to PPM
    const radPpm = document.querySelector('input[name="sec_axis_input_mode"][value="ppm"]');
    if (radPpm) radPpm.checked = true;
    toggle_sec_axis_input_mode('ppm');

    update_sec_axis_modal_preview();

    const modal = document.getElementById("modal_secondary_axis");
    if (modal) modal.style.display = "block";
}

/**
 * Closes the secondary axis modal dialog.
 */
function close_secondary_axis_modal() {
    const modal = document.getElementById("modal_secondary_axis");
    if (modal) modal.style.display = "none";
}

/**
 * Applies a preset nucleus and frequency/range when selected from dropdown.
 * @param {string} [optPreset] - Optional preset name
 */
function on_sec_axis_preset_change(optPreset) {
    const presetSelect = document.getElementById("sec_axis_nuc_preset");
    const val = optPreset || (presetSelect ? presetSelect.value : "");
    if (!val) return;

    const nucInput = document.getElementById("sec_axis_nuclear");
    const frqInput = document.getElementById("sec_axis_frq");
    const startPpmInput = document.getElementById("sec_axis_start_ppm");
    const endPpmInput = document.getElementById("sec_axis_end_ppm");
    const startHzInput = document.getElementById("sec_axis_start_hz");
    const endHzInput = document.getElementById("sec_axis_end_hz");

    if (nucInput) nucInput.value = val;

    const s0 = (spectra_3d && spectra_3d.length > 0) ? spectra_3d[0] : null;
    let frq_1h = 600.0;
    if (s0) {
        if (s0.frq1) frq_1h = s0.frq1;
        else if (s0.header) {
            const d = Math.round(s0.header[24]);
            if (d === 1) frq_1h = s0.header[218] || 600.0;
            else if (d === 2) frq_1h = s0.header[119] || 600.0;
            else if (d === 3) frq_1h = s0.header[10] || 600.0;
        }
    }

    let frq = 0;
    let rStart = 0;
    let rEnd = 0;

    switch (val) {
        case "13CO":
            rStart = 185.0; rEnd = 165.0; frq = frq_1h * 0.25144953; break;
        case "13CA":
            rStart = 72.0; rEnd = 48.0; frq = frq_1h * 0.25144953; break;
        case "13CB":
            rStart = 45.0; rEnd = 15.0; frq = frq_1h * 0.25144953; break;
        case "13Cali":
            rStart = 80.0; rEnd = 10.0; frq = frq_1h * 0.25144953; break;
        case "13Caro":
            rStart = 140.0; rEnd = 110.0; frq = frq_1h * 0.25144953; break;
        case "15N":
            rStart = 135.0; rEnd = 105.0; frq = frq_1h * 0.10132912; break;
        case "13C":
        default:
            rStart = 180.0; rEnd = 10.0; frq = frq_1h * 0.25144953; break;
    }

    if (frqInput) frqInput.value = frq.toFixed(3);
    if (startPpmInput) startPpmInput.value = rStart;
    if (endPpmInput) endPpmInput.value = rEnd;
    if (startHzInput) startHzInput.value = (rStart * frq).toFixed(1);
    if (endHzInput) endHzInput.value = (rEnd * frq).toFixed(1);

    update_sec_axis_modal_preview();
}

/**
 * Toggles input mode between PPM and Hz in modal.
 * @param {string} [targetMode] - 'ppm' or 'hz'
 */
function toggle_sec_axis_input_mode(targetMode) {
    let mode = targetMode;
    if (!mode) {
        const rad = document.querySelector('input[name="sec_axis_input_mode"]:checked');
        mode = rad ? rad.value : 'ppm';
    }
    const ppmContainer = document.getElementById("sec_axis_ppm_inputs");
    const hzContainer = document.getElementById("sec_axis_hz_inputs");
    const frqInput = document.getElementById("sec_axis_frq");
    const frq = frqInput ? parseFloat(frqInput.value) || 0 : 0;

    const startPpm = document.getElementById("sec_axis_start_ppm");
    const endPpm = document.getElementById("sec_axis_end_ppm");
    const startHz = document.getElementById("sec_axis_start_hz");
    const endHz = document.getElementById("sec_axis_end_hz");

    if (mode === 'ppm') {
        if (ppmContainer) ppmContainer.style.display = "grid";
        if (hzContainer) hzContainer.style.display = "none";
        if (frq > 0 && startHz && startHz.value !== "" && (!startPpm.value || document.activeElement === startHz)) {
            startPpm.value = (parseFloat(startHz.value) / frq).toFixed(3);
            endPpm.value = (parseFloat(endHz.value) / frq).toFixed(3);
        }
    } else {
        if (ppmContainer) ppmContainer.style.display = "none";
        if (hzContainer) hzContainer.style.display = "grid";
        if (frq > 0 && startPpm && startPpm.value !== "") {
            startHz.value = (parseFloat(startPpm.value) * frq).toFixed(1);
            endHz.value = (parseFloat(endPpm.value) * frq).toFixed(1);
        }
    }
    update_sec_axis_modal_preview();
}

/**
 * Offsets the secondary axis range by +1 or -1 spectral width (for folded/aliased peaks).
 * @param {number} multiplier - +1 or -1
 */
function sec_axis_offset_sw(multiplier) {
    const targetDim = (document.getElementById("sec_axis_target_dim") || {}).value || 'y';
    const s0 = (spectra_3d && spectra_3d.length > 0) ? spectra_3d[0] : null;
    if (!s0) return;

    let prim_width_ppm = 0;
    if (targetDim === 'y') {
        const pts_y = s0.n_indirect || (s0.header ? Math.round(s0.header[219]) : 0);
        prim_width_ppm = (s0.y_ppm_start !== undefined && s0.y_ppm_step !== undefined && pts_y > 0)
            ? Math.abs((pts_y - 1) * s0.y_ppm_step)
            : 0;
    } else {
        const pts_z = spectra_3d.length || s0.n_indirect2 || (s0.header ? Math.round(s0.header[15]) : 0);
        prim_width_ppm = (s0.z_ppm_start !== undefined && s0.z_ppm_step !== undefined && pts_z > 0)
            ? Math.abs((pts_z - 1) * s0.z_ppm_step)
            : 0;
    }

    const startPpm = document.getElementById("sec_axis_start_ppm");
    const endPpm = document.getElementById("sec_axis_end_ppm");
    const frqInput = document.getElementById("sec_axis_frq");
    const frq = frqInput ? parseFloat(frqInput.value) || 0 : 0;

    let p0 = parseFloat(startPpm.value) || 0;
    let p1 = parseFloat(endPpm.value) || 0;
    let delta = prim_width_ppm > 0 ? (prim_width_ppm * multiplier) : (Math.abs(p1 - p0) * multiplier);

    p0 += delta;
    p1 += delta;

    startPpm.value = p0.toFixed(3);
    endPpm.value = p1.toFixed(3);

    const startHz = document.getElementById("sec_axis_start_hz");
    const endHz = document.getElementById("sec_axis_end_hz");
    if (startHz && frq > 0) startHz.value = (p0 * frq).toFixed(1);
    if (endHz && frq > 0) endHz.value = (p1 * frq).toFixed(1);

    update_sec_axis_modal_preview();
}

/**
 * Copies the primary dimension's exact start ppm, end ppm, and spectrometer frequency.
 */
function sec_axis_copy_primary() {
    const targetDim = (document.getElementById("sec_axis_target_dim") || {}).value || 'y';
    const s0 = (spectra_3d && spectra_3d.length > 0) ? spectra_3d[0] : null;
    if (!s0) return;

    let p_start = 0, p_end = 0, frq = 0;
    const getDimHeaderVal = (dimOrderIdx, f1Offset, f2Offset, f3Offset) => {
        if (!s0.header) return 0;
        const d = Math.round(s0.header[dimOrderIdx]);
        if (d === 1) return s0.header[f1Offset] || 0;
        if (d === 2) return s0.header[f2Offset] || 0;
        if (d === 3) return s0.header[f3Offset] || 0;
        return 0;
    };

    if (targetDim === 'y') {
        const pts_y = s0.n_indirect || (s0.header ? Math.round(s0.header[219]) : 0);
        frq = s0.frq2 || getDimHeaderVal(25, 218, 119, 10);
        p_start = s0.y_ppm_start;
        p_end = (s0.y_ppm_start !== undefined && s0.y_ppm_step !== undefined && pts_y > 0)
            ? (s0.y_ppm_start + (pts_y - 1) * s0.y_ppm_step)
            : s0.y_ppm_start;
    } else {
        const pts_z = spectra_3d.length || s0.n_indirect2 || (s0.header ? Math.round(s0.header[15]) : 0);
        frq = s0.frq3 || getDimHeaderVal(26, 218, 119, 10);
        p_start = s0.z_ppm_start;
        p_end = (s0.z_ppm_start !== undefined && s0.z_ppm_step !== undefined && pts_z > 0)
            ? (s0.z_ppm_start + (pts_z - 1) * s0.z_ppm_step)
            : s0.z_ppm_start;
    }

    const startPpm = document.getElementById("sec_axis_start_ppm");
    const endPpm = document.getElementById("sec_axis_end_ppm");
    const frqInput = document.getElementById("sec_axis_frq");
    const startHz = document.getElementById("sec_axis_start_hz");
    const endHz = document.getElementById("sec_axis_end_hz");

    if (startPpm) startPpm.value = (p_start !== undefined) ? p_start.toFixed(3) : "0.000";
    if (endPpm) endPpm.value = (p_end !== undefined) ? p_end.toFixed(3) : "0.000";
    if (frqInput && frq > 0) frqInput.value = frq.toFixed(3);
    if (startHz && frq > 0) startHz.value = (p_start * frq).toFixed(1);
    if (endHz && frq > 0) endHz.value = (p_end * frq).toFixed(1);

    update_sec_axis_modal_preview();
}

/**
 * Updates the live preview box inside the secondary axis modal.
 */
function update_sec_axis_modal_preview() {
    const targetDim = (document.getElementById("sec_axis_target_dim") || {}).value || 'y';
    const nuc = (document.getElementById("sec_axis_nuclear") || {}).value || '2nd Axis';
    const frq = parseFloat((document.getElementById("sec_axis_frq") || {}).value) || 0;
    const unit = (document.getElementById("sec_axis_display_unit") || {}).value || 'ppm';

    const rad = document.querySelector('input[name="sec_axis_input_mode"]:checked');
    const mode = rad ? rad.value : 'ppm';

    let p0 = 0, p1 = 0, h0 = 0, h1 = 0;
    if (mode === 'ppm') {
        p0 = parseFloat((document.getElementById("sec_axis_start_ppm") || {}).value);
        p1 = parseFloat((document.getElementById("sec_axis_end_ppm") || {}).value);
        if (!isNaN(p0) && !isNaN(p1)) {
            h0 = frq > 0 ? (p0 * frq) : 0;
            h1 = frq > 0 ? (p1 * frq) : 0;
        }
    } else {
        h0 = parseFloat((document.getElementById("sec_axis_start_hz") || {}).value);
        h1 = parseFloat((document.getElementById("sec_axis_end_hz") || {}).value);
        if (!isNaN(h0) && !isNaN(h1)) {
            p0 = frq > 0 ? (h0 / frq) : 0;
            p1 = frq > 0 ? (h1 / frq) : 0;
        }
    }

    const summaryEl = document.getElementById("sec_axis_preview_summary");
    const detailsEl = document.getElementById("sec_axis_preview_details");
    const placementEl = document.getElementById("sec_axis_preview_placement");

    if (isNaN(p0) || isNaN(p1)) {
        if (summaryEl) summaryEl.innerText = `${nuc} (${unit}) — Preview`;
        if (detailsEl) detailsEl.innerText = "Please enter valid start and end values.";
        if (placementEl) placementEl.innerText = "";
        return;
    }

    const sw_ppm = Math.abs(p0 - p1);
    const sw_hz = (frq > 0) ? (sw_ppm * frq) : Math.abs(h0 - h1);

    if (summaryEl) {
        summaryEl.innerText = `${nuc} (${unit}) — SW: ${sw_ppm.toFixed(3)} ppm (${sw_hz.toLocaleString(undefined, { maximumFractionDigits: 1 })} Hz)`;
    }
    if (detailsEl) {
        detailsEl.innerText = `Range: ${p0.toFixed(3)} to ${p1.toFixed(3)} ppm | ${h0.toFixed(1)} to ${h1.toFixed(1)} Hz (at ${frq.toFixed(2)} MHz)`;
    }
    if (placementEl) {
        if (targetDim === 'y') {
            placementEl.innerText = `Placement: Displayed on RIGHT of XY Slice and RIGHT of ZY Slice plots.`;
        } else {
            placementEl.innerText = `Placement: Displayed on RIGHT of XZ Slice and TOP of ZY Slice plots.`;
        }
    }
}

/**
 * Validates inputs and saves the secondary axis configuration for the current dimension.
 */
function save_secondary_axis_from_modal() {
    const targetDim = (document.getElementById("sec_axis_target_dim") || {}).value || 'y';
    if (!is_allowed_secondary_dimension(targetDim)) {
        alert("2nd parallel axis is only allowed if the 1st nuclear is 15N or 13C.");
        return;
    }
    const nucElem = document.getElementById("sec_axis_nuclear");
    const nuc = nucElem ? nucElem.value.trim() : "";
    if (!nuc) {
        alert("Please enter a Nuclear name (e.g., 13C, 15N, 13CO).");
        if (nucElem) nucElem.focus();
        return;
    }

    const frqElem = document.getElementById("sec_axis_frq");
    const frq = frqElem ? parseFloat(frqElem.value) || 0 : 0;

    const rad = document.querySelector('input[name="sec_axis_input_mode"]:checked');
    const mode = rad ? rad.value : 'ppm';
    const unit = (document.getElementById("sec_axis_display_unit") || {}).value || 'ppm';

    let p0 = 0, p1 = 0, h0 = 0, h1 = 0;
    if (mode === 'ppm') {
        p0 = parseFloat((document.getElementById("sec_axis_start_ppm") || {}).value);
        p1 = parseFloat((document.getElementById("sec_axis_end_ppm") || {}).value);
        if (isNaN(p0) || isNaN(p1)) {
            alert("Please enter valid start and end PPM values.");
            return;
        }
        h0 = (frq > 0) ? (p0 * frq) : 0;
        h1 = (frq > 0) ? (p1 * frq) : 0;
    } else {
        h0 = parseFloat((document.getElementById("sec_axis_start_hz") || {}).value);
        h1 = parseFloat((document.getElementById("sec_axis_end_hz") || {}).value);
        if (isNaN(h0) || isNaN(h1)) {
            alert("Please enter valid start and end Hz values.");
            return;
        }
        if (frq <= 0) {
            alert("Please enter a valid spectrometer frequency (MHz) to compute chemical shift.");
            return;
        }
        p0 = h0 / frq;
        p1 = h1 / frq;
    }

    if (Math.abs(p0 - p1) < 1e-6) {
        alert("Start and End values cannot be equal. Please enter a valid range.");
        return;
    }

    if (!window.secondary_axis_config) {
        window.secondary_axis_config = { y: null, z: null };
    }

    const s0 = (spectra_3d && spectra_3d.length > 0) ? spectra_3d[0] : null;
    let prim_start = 0, prim_end = 0;
    if (s0) {
        if (targetDim === 'y') {
            const pts_y = s0.n_indirect || (s0.header ? Math.round(s0.header[219]) : 0);
            prim_start = s0.y_ppm_start;
            prim_end = (s0.y_ppm_start !== undefined && s0.y_ppm_step !== undefined && pts_y > 0)
                ? (s0.y_ppm_start + (pts_y - 1) * s0.y_ppm_step)
                : s0.y_ppm_start;
        } else {
            const pts_z = spectra_3d.length || s0.n_indirect2 || (s0.header ? Math.round(s0.header[15]) : 0);
            prim_start = s0.z_ppm_start;
            prim_end = (s0.z_ppm_start !== undefined && s0.z_ppm_step !== undefined && pts_z > 0)
                ? (s0.z_ppm_start + (pts_z - 1) * s0.z_ppm_step)
                : s0.z_ppm_start;
        }
    }

    const isHz = (String(unit).toLowerCase() === 'hz');
    const cfg = {
        dimension: targetDim,
        nucleus: nuc,
        frq_mhz: frq,
        ppm_start: p0,
        ppm_end: p1,
        hz_start: h0,
        hz_end: h1,
        sw_hz: Math.abs(h0 - h1),
        unit: isHz ? 'Hz' : 'ppm',
        primary_start: prim_start,
        primary_end: prim_end,
        label: `${nuc} (${isHz ? 'Hz' : 'ppm'})`
    };

    window.secondary_axis_config[targetDim] = cfg;

    close_secondary_axis_modal();
    update_all_secondary_axes();
    update_3d_spectrum_info();

    const statusElem = document.getElementById("shift_status_msg");
    if (statusElem) {
        statusElem.style.color = "#15803d";
        statusElem.innerText = `Defined 2nd parallel axis (${nuc}, ${cfg.unit}) for Indirect Dimension ${targetDim.toUpperCase()}.`;
    }
}

/**
 * Removes the secondary axis configuration from modal.
 */
function remove_secondary_axis_from_modal() {
    const targetDim = (document.getElementById("sec_axis_target_dim") || {}).value || 'y';
    remove_secondary_axis(targetDim);
    close_secondary_axis_modal();
}

/**
 * Removes the secondary axis configuration for a specific dimension ('y' or 'z').
 * @param {string} dim - 'y' or 'z'
 */
function remove_secondary_axis(dim) {
    const normAxis = String(dim).toLowerCase();
    if (!window.secondary_axis_config) {
        window.secondary_axis_config = { y: null, z: null };
    }
    window.secondary_axis_config[normAxis] = null;

    update_all_secondary_axes();
    update_3d_spectrum_info();

    const statusElem = document.getElementById("shift_status_msg");
    if (statusElem) {
        statusElem.style.color = "#475569";
        statusElem.innerText = `Removed 2nd parallel axis for Indirect Dimension ${normAxis.toUpperCase()}.`;
    }
}

/**
 * Updates all plot instances (main_plot, main_plot_xz, main_plot_yz, projections)
 * with the current secondary axis configuration.
 *
 * Rules:
 *  - 2nd axis on top (if 1st is on bottom)
 *  - 2nd axis on right (if 1st is on left)
 */
function update_all_secondary_axes() {
    if (!spectra_3d || spectra_3d.length === 0) return;
    const s0 = spectra_3d[0];
    const pts_y = s0.n_indirect || (s0.header ? Math.round(s0.header[219]) : 0);
    const pts_z = spectra_3d.length || s0.n_indirect2 || (s0.header ? Math.round(s0.header[15]) : 0);

    const prim_y_start = s0.y_ppm_start;
    const prim_y_end = (s0.y_ppm_start !== undefined && s0.y_ppm_step !== undefined && pts_y > 0)
        ? (s0.y_ppm_start + (pts_y - 1) * s0.y_ppm_step)
        : s0.y_ppm_start;

    const prim_z_start = s0.z_ppm_start;
    const prim_z_end = (s0.z_ppm_start !== undefined && s0.z_ppm_step !== undefined && pts_z > 0)
        ? (s0.z_ppm_start + (pts_z - 1) * s0.z_ppm_step)
        : s0.z_ppm_start;

    const cfg_y = window.secondary_axis_config ? window.secondary_axis_config.y : null;
    const cfg_z = window.secondary_axis_config ? window.secondary_axis_config.z : null;

    const makeAxisConfig = (cfg, primStart, primEnd) => {
        if (!cfg) return null;
        const isHz = (String(cfg.unit).toLowerCase() === 'hz');
        const sStart = isHz ? cfg.hz_start : cfg.ppm_start;
        const sEnd = isHz ? cfg.hz_end : cfg.ppm_end;
        return {
            label: `${cfg.nucleus} (${isHz ? 'Hz' : 'ppm'})`,
            nucleus: cfg.nucleus,
            primary_range: [primStart, primEnd],
            secondary_range: [sStart, sEnd],
            unit: isHz ? 'Hz' : 'ppm'
        };
    };

    const plotCfg_y = makeAxisConfig(cfg_y, prim_y_start, prim_y_end);
    const plotCfg_z = makeAxisConfig(cfg_z, prim_z_start, prim_z_end);

    // 1. main_plot (XY Slice view):
    //    Primary X is Direct (x). Primary Y is Indirect 1 (y) on LEFT.
    //    Secondary Y axis on the RIGHT for y.
    if (main_plot) {
        if (typeof main_plot.set_secondary_y_axis === 'function' && plotCfg_y) {
            main_plot.set_secondary_y_axis(plotCfg_y);
        } else if (typeof main_plot.remove_secondary_y_axis === 'function') {
            main_plot.remove_secondary_y_axis();
        }
    }

    // 2. main_plot_xz (XZ Slice view):
    //    Primary X is Direct (x). Primary Y is Indirect 2 (z) on LEFT.
    //    Secondary Y axis on the RIGHT for z.
    if (main_plot_xz) {
        if (typeof main_plot_xz.set_secondary_y_axis === 'function' && plotCfg_z) {
            main_plot_xz.set_secondary_y_axis(plotCfg_z);
        } else if (typeof main_plot_xz.remove_secondary_y_axis === 'function') {
            main_plot_xz.remove_secondary_y_axis();
        }
    }

    // 3. main_plot_yz (ZY Slice view):
    //    Primary X is Indirect 2 (z) on BOTTOM -> Secondary X on TOP.
    //    Primary Y is Indirect 1 (y) on LEFT   -> Secondary Y on RIGHT.
    if (main_plot_yz) {
        if (typeof main_plot_yz.set_secondary_x_axis === 'function' && plotCfg_z) {
            main_plot_yz.set_secondary_x_axis(plotCfg_z);
        } else if (typeof main_plot_yz.remove_secondary_x_axis === 'function') {
            main_plot_yz.remove_secondary_x_axis();
        }

        if (typeof main_plot_yz.set_secondary_y_axis === 'function' && plotCfg_y) {
            main_plot_yz.set_secondary_y_axis(plotCfg_y);
        } else if (typeof main_plot_yz.remove_secondary_y_axis === 'function') {
            main_plot_yz.remove_secondary_y_axis();
        }
    }

    // 4. Projections (if active):
    // XY projection (main_plot_proj): Y is y (left) -> Secondary Y on RIGHT
    if (main_plot_proj) {
        if (plotCfg_y && typeof main_plot_proj.set_secondary_y_axis === 'function') {
            main_plot_proj.set_secondary_y_axis(plotCfg_y);
        } else if (typeof main_plot_proj.remove_secondary_y_axis === 'function') {
            main_plot_proj.remove_secondary_y_axis();
        }
    }

    // XZ projection (main_plot_proj_y): Y is z (left) -> Secondary Y on RIGHT
    if (main_plot_proj_y) {
        if (plotCfg_z && typeof main_plot_proj_y.set_secondary_y_axis === 'function') {
            main_plot_proj_y.set_secondary_y_axis(plotCfg_z);
        } else if (typeof main_plot_proj_y.remove_secondary_y_axis === 'function') {
            main_plot_proj_y.remove_secondary_y_axis();
        }
    }

    // ZY projection (main_plot_proj_x): X is y (bottom) -> Secondary X on TOP; Y is z (left) -> Secondary Y on RIGHT
    if (main_plot_proj_x) {
        if (plotCfg_y && typeof main_plot_proj_x.set_secondary_x_axis === 'function') {
            main_plot_proj_x.set_secondary_x_axis(plotCfg_y);
        } else if (typeof main_plot_proj_x.remove_secondary_x_axis === 'function') {
            main_plot_proj_x.remove_secondary_x_axis();
        }
        if (plotCfg_z && typeof main_plot_proj_x.set_secondary_y_axis === 'function') {
            main_plot_proj_x.set_secondary_y_axis(plotCfg_z);
        } else if (typeof main_plot_proj_x.remove_secondary_y_axis === 'function') {
            main_plot_proj_x.remove_secondary_y_axis();
        }
    }

    // Update consistent margins across all 3 2D plots (and projections)
    const margins = get_3d_plot_margins(24);
    const plots_to_update = [
        { plot: main_plot, parent: "vis_parent", canvas: "canvas1" },
        { plot: main_plot_xz, parent: "vis_parent_xz", canvas: "canvas_xz" },
        { plot: main_plot_yz, parent: "vis_parent_yz", canvas: "canvas_yz" },
        { plot: main_plot_proj, parent: "vis_parent_proj", canvas: "canvas_proj" },
        { plot: main_plot_proj_y, parent: "vis_parent_proj_y", canvas: "canvas_proj_y" },
        { plot: main_plot_proj_x, parent: "vis_parent_proj_x", canvas: "canvas_proj_x" }
    ];

    plots_to_update.forEach(p => {
        if (!p.plot) return;
        const parent_el = document.getElementById(p.parent);
        if (!parent_el) return;
        const cr = get_content_size(p.parent);
        if (!cr || cr.width <= 0 || cr.height <= 0) return;

        const plot_width = Math.max(0, cr.width - margins.left - margins.right);
        const plot_height = Math.max(0, cr.height - margins.top - margins.bottom);

        const cvs = document.getElementById(p.canvas);
        if (cvs && plot_width > 0 && plot_height > 0) {
            cvs.style.left = margins.left + "px";
            cvs.style.top = margins.top + "px";
            cvs.setAttribute("width", plot_width);
            cvs.setAttribute("height", plot_height);
        }

        p.plot.update({
            WIDTH: cr.width,
            HEIGHT: cr.height,
            MARGINS: margins,
            fontsize: p.plot.fontsize || 24
        });
    });

    update_3d_crosshairs();
}

window.open_secondary_axis_modal = open_secondary_axis_modal;
window.close_secondary_axis_modal = close_secondary_axis_modal;
window.on_sec_axis_preset_change = on_sec_axis_preset_change;
window.toggle_sec_axis_input_mode = toggle_sec_axis_input_mode;
window.sec_axis_offset_sw = sec_axis_offset_sw;
window.sec_axis_copy_primary = sec_axis_copy_primary;
window.update_sec_axis_modal_preview = update_sec_axis_modal_preview;
window.save_secondary_axis_from_modal = save_secondary_axis_from_modal;
window.remove_secondary_axis_from_modal = remove_secondary_axis_from_modal;
window.remove_secondary_axis = remove_secondary_axis;
window.update_all_secondary_axes = update_all_secondary_axes;

/**
 * Applies a calibration shift (in ppm or Hz) to a dimension ('x', 'y', or 'z').
 * Updates internal coordinates, NMRPipe header (both CAR and ORIG), plot scales,
 * WebGL contours, slice indicators, 1D traces, and the spectrum information table.
 *
 * @param {string} axis - 'x' for Direct Dimension, 'y' for Indirect Dimension 1, 'z' for Indirect Dimension 2 (Planes)
 */
function apply_dimension_shift(axis) {
    if (!spectra_3d || spectra_3d.length === 0) {
        alert("No 3D spectrum is loaded.");
        return;
    }

    const normAxis = String(axis).toLowerCase();
    if (normAxis !== 'x' && normAxis !== 'y' && normAxis !== 'z') {
        console.error("apply_dimension_shift: Invalid axis " + axis + ". Must be 'x', 'y', or 'z'.");
        return;
    }

    const inputId = "shift_val_" + normAxis;
    const unitId = "shift_unit_" + normAxis;

    const inputElem = document.getElementById(inputId);
    const unitElem = document.getElementById(unitId);
    const statusElem = document.getElementById("shift_status_msg");

    if (!inputElem) return;

    const rawVal = inputElem.value.trim();
    if (rawVal === "") {
        if (statusElem) {
            statusElem.style.color = "#b91c1c";
            statusElem.innerText = "Please enter a shift amount.";
        }
        return;
    }

    const shiftVal = parseFloat(rawVal);
    if (isNaN(shiftVal)) {
        if (statusElem) {
            statusElem.style.color = "#b91c1c";
            statusElem.innerText = "Please enter a valid numeric shift value.";
        }
        return;
    }

    if (shiftVal === 0) {
        if (statusElem) {
            statusElem.style.color = "#475569";
            statusElem.innerText = "Shift amount is 0; no change applied.";
        }
        return;
    }

    const unit = unitElem ? unitElem.value.toLowerCase() : "ppm";
    const s0 = spectra_3d[0];

    // Determine spectrometer frequency for this dimension
    const getDimHeaderVal = (dimOrderIdx, f1Offset, f2Offset, f3Offset) => {
        if (!s0.header) return 0;
        const dim = Math.round(s0.header[dimOrderIdx]);
        if (dim === 1) return s0.header[f1Offset] || 0;
        if (dim === 2) return s0.header[f2Offset] || 0;
        if (dim === 3) return s0.header[f3Offset] || 0;
        return 0;
    };

    let frq = (normAxis === 'x')
        ? (s0.frq1 || getDimHeaderVal(24, 218, 119, 10))
        : ((normAxis === 'y')
            ? (s0.frq2 || getDimHeaderVal(25, 218, 119, 10))
            : (s0.frq3 || getDimHeaderVal(26, 218, 119, 10)));

    let delta_ppm = 0;
    let delta_hz = 0;

    if (unit === "ppm") {
        delta_ppm = shiftVal;
        delta_hz = (frq > 0) ? (delta_ppm * frq) : 0;
    } else if (unit === "hz") {
        delta_hz = shiftVal;
        if (frq > 0) {
            delta_ppm = delta_hz / frq;
        } else {
            const errMsg = "Cannot apply Hz shift: Spectrometer frequency is missing for this dimension.";
            if (statusElem) {
                statusElem.style.color = "#b91c1c";
                statusElem.innerText = errMsg;
            }
            alert(errMsg);
            return;
        }
    } else {
        return;
    }

    // Identify NMRPipe header indices for CAR (ppm) and ORIG (Hz)
    // dimorder1 = header[24] (Direct dim / x)
    // dimorder2 = header[25] (Indirect dim 1 / y)
    // dimorder3 = header[26] (Indirect dim 2 / z)
    const dimOrderIdx = (normAxis === 'x') ? 24 : ((normAxis === 'y') ? 25 : 26);
    const dimNum = (s0.header && s0.header.length > dimOrderIdx)
        ? Math.round(s0.header[dimOrderIdx])
        : (normAxis === 'x' ? 2 : (normAxis === 'y' ? 1 : 3));

    let carIdx, origIdx;
    if (dimNum === 1) {
        carIdx = 67;   // FDF1CAR
        origIdx = 249; // FDF1ORIG
    } else if (dimNum === 2) {
        carIdx = 66;   // FDF2CAR
        origIdx = 101; // FDF2ORIG
    } else if (dimNum === 3) {
        carIdx = 68;   // FDF3CAR
        origIdx = 12;  // FDF3ORIG
    } else if (dimNum === 4) {
        carIdx = 69;   // FDF4CAR
        origIdx = 30;  // FDF4ORIG
    }

    // Update all planes in spectra_3d
    for (let i = 0; i < spectra_3d.length; i++) {
        const s = spectra_3d[i];
        if (normAxis === 'x') {
            if (typeof s.x_ppm_start === 'number') s.x_ppm_start += delta_ppm;
            if (s.ref && s.direct_ndx !== undefined && s.direct_ndx >= 1) {
                s.ref[s.direct_ndx - 1] += delta_hz;
            }
            if (typeof s.ref1 === 'number') s.ref1 += delta_hz;
        } else if (normAxis === 'y') {
            if (typeof s.y_ppm_start === 'number') s.y_ppm_start += delta_ppm;
            if (s.ref && s.indirect_ndx !== undefined && s.indirect_ndx >= 1) {
                s.ref[s.indirect_ndx - 1] += delta_hz;
            }
            if (typeof s.ref2 === 'number') s.ref2 += delta_hz;
        } else {
            if (typeof s.z_ppm_start === 'number') s.z_ppm_start += delta_ppm;
            if (s.ref && s.indirect_ndx2 !== undefined && s.indirect_ndx2 >= 1) {
                s.ref[s.indirect_ndx2 - 1] += delta_hz;
            }
            if (typeof s.ref3 === 'number') s.ref3 += delta_hz;
        }

        if (s.header && s.header.length >= 512) {
            if (carIdx !== undefined) s.header[carIdx] += delta_ppm;
            if (origIdx !== undefined) s.header[origIdx] += delta_hz;
        }
    }

    // Update theoretical_spectra_3d if present
    if (theoretical_spectra_3d && theoretical_spectra_3d.length > 0) {
        for (let i = 0; i < theoretical_spectra_3d.length; i++) {
            const st = theoretical_spectra_3d[i];
            if (normAxis === 'x' && typeof st.x_ppm_start === 'number') {
                st.x_ppm_start += delta_ppm;
            } else if (normAxis === 'y' && typeof st.y_ppm_start === 'number') {
                st.y_ppm_start += delta_ppm;
            } else if (normAxis === 'z' && typeof st.z_ppm_start === 'number') {
                st.z_ppm_start += delta_ppm;
            }
        }
    }

    // Update synthetic orthogonal slice spectrum objects
    const shiftSpecStart = (specObj, prop) => {
        if (specObj && typeof specObj[prop] === 'number') {
            specObj[prop] += delta_ppm;
        }
    };

    if (normAxis === 'x') {
        shiftSpecStart(spectrum_xz, 'x_ppm_start');
        shiftSpecStart(theoretical_spectrum_xz, 'x_ppm_start');
        shiftSpecStart(spectrum_proj, 'x_ppm_start');
        shiftSpecStart(theoretical_spectrum_proj, 'x_ppm_start');
        shiftSpecStart(spectrum_proj_y, 'x_ppm_start');
        shiftSpecStart(theoretical_spectrum_proj_y, 'x_ppm_start');
    } else if (normAxis === 'y') {
        shiftSpecStart(spectrum_yz, 'y_ppm_start');
        shiftSpecStart(theoretical_spectrum_yz, 'y_ppm_start');
        shiftSpecStart(spectrum_proj, 'y_ppm_start');
        shiftSpecStart(theoretical_spectrum_proj, 'y_ppm_start');
        shiftSpecStart(spectrum_proj_x, 'x_ppm_start');
        shiftSpecStart(theoretical_spectrum_proj_x, 'x_ppm_start');
    } else {
        shiftSpecStart(spectrum_xz, 'y_ppm_start');
        shiftSpecStart(theoretical_spectrum_xz, 'y_ppm_start');
        shiftSpecStart(spectrum_yz, 'x_ppm_start');
        shiftSpecStart(theoretical_spectrum_yz, 'x_ppm_start');
        shiftSpecStart(spectrum_proj_y, 'y_ppm_start');
        shiftSpecStart(theoretical_spectrum_proj_y, 'y_ppm_start');
        shiftSpecStart(spectrum_proj_x, 'y_ppm_start');
        shiftSpecStart(theoretical_spectrum_proj_x, 'y_ppm_start');
    }

    // Update plot scales and SVG axes
    const shiftPlotAxis = (plot, axisKey, delta) => {
        if (!plot) return;
        const isX = axisKey === 'x';
        const scaleProp = isX ? 'xscale' : 'yscale';
        const rangeProp = isX ? 'xRange' : 'yRange';
        const origProp = isX ? 'xscale_orig' : 'yscale_orig';
        const initProp = isX ? 'init_xscale' : 'init_yscale';
        const svgAxisProp = isX ? '$xAxis_svg' : '$yAxis_svg';
        const axisObjProp = isX ? 'xAxis' : 'yAxis';

        if (Array.isArray(plot[scaleProp])) {
            plot[scaleProp] = [plot[scaleProp][0] + delta, plot[scaleProp][1] + delta];
            if (plot[rangeProp]) plot[rangeProp].domain(plot[scaleProp]);
            if (Array.isArray(plot[origProp])) {
                plot[origProp] = [plot[origProp][0] + delta, plot[origProp][1] + delta];
            }
            if (Array.isArray(plot[initProp])) {
                plot[initProp] = [plot[initProp][0] + delta, plot[initProp][1] + delta];
            }
            if (typeof plot.reset_axis === 'function') plot.reset_axis();
            if (plot[svgAxisProp] && plot[axisObjProp]) plot[svgAxisProp].call(plot[axisObjProp]);
        }
    };

    if (normAxis === 'x') {
        // Main plot (XY) X-axis is X; XZ plot X-axis is X; projections X-axis is X
        shiftPlotAxis(main_plot, 'x', delta_ppm);
        shiftPlotAxis(main_plot_xz, 'x', delta_ppm);
        shiftPlotAxis(main_plot_proj, 'x', delta_ppm);
        shiftPlotAxis(main_plot_proj_y, 'x', delta_ppm);
        if (trace_x_pivot !== null) {
            trace_x_pivot += delta_ppm;
            ['trace_x_pivot_val', 'trace_proj_x_pivot_val', 'trace_proj_y_x_pivot_val'].forEach(id => {
                const el = document.getElementById(id);
                if (el) el.innerText = trace_x_pivot.toFixed(2) + ' ppm';
            });
        }
    } else if (normAxis === 'y') {
        // Main plot (XY) Y-axis is Y; YZ plot (ZY) Y-axis is Y
        shiftPlotAxis(main_plot, 'y', delta_ppm);
        shiftPlotAxis(main_plot_yz, 'y', delta_ppm);
        shiftPlotAxis(main_plot_proj, 'y', delta_ppm);
        shiftPlotAxis(main_plot_proj_x, 'x', delta_ppm);
    } else {
        // XZ plot Y-axis is Z; YZ plot X-axis is Z
        shiftPlotAxis(main_plot_xz, 'y', delta_ppm);
        shiftPlotAxis(main_plot_yz, 'x', delta_ppm);
        shiftPlotAxis(main_plot_proj_y, 'y', delta_ppm);
        shiftPlotAxis(main_plot_proj_x, 'y', delta_ppm);
    }

    // Refresh contours and WebGL scenes
    if (normAxis === 'x') {
        if (typeof refresh_current_view === 'function') {
            const curSlice = (current_slice_index >= 0 && spectra_3d[current_slice_index]) ? spectra_3d[current_slice_index] : spectra_3d[0];
            refresh_current_view(curSlice);
        }
        if (typeof refresh_ortho_plot === 'function') {
            refresh_ortho_plot("xz");
        }
    } else if (normAxis === 'y') {
        if (typeof refresh_current_view === 'function') {
            const curSlice = (current_slice_index >= 0 && spectra_3d[current_slice_index]) ? spectra_3d[current_slice_index] : spectra_3d[0];
            refresh_current_view(curSlice);
        }
        if (typeof refresh_ortho_plot === 'function') {
            refresh_ortho_plot("yz");
        }
    } else {
        if (typeof refresh_ortho_plot === 'function') {
            refresh_ortho_plot("xz");
            refresh_ortho_plot("yz");
        }
    }

    if (spectrum_proj && typeof refresh_proj_plot === 'function') {
        refresh_proj_plot();
    }
    if (spectrum_proj_y && typeof refresh_proj_y_plot === 'function') {
        refresh_proj_y_plot();
    }
    if (spectrum_proj_x && typeof refresh_proj_x_plot === 'function') {
        refresh_proj_x_plot();
    }

    // Update slice readouts
    if (normAxis === 'z') {
        const sliceElem = document.getElementById('slice_info');
        if (sliceElem && current_slice_index >= 0 && spectra_3d[current_slice_index]) {
            const cur_s = spectra_3d[current_slice_index];
            const ppm_z = cur_s.z_ppm_start + (current_slice_index * cur_s.z_ppm_step);
            sliceElem.innerText = `${current_slice_index + 1}/${spectra_3d.length} (${ppm_z.toFixed(3)} ppm)`;
        }
    }
    if (normAxis === 'y') {
        const val_xz = document.getElementById("val_xz");
        if (val_xz && s0.n_indirect) {
            const ppm_y = s0.y_ppm_start + (current_y_index * s0.y_ppm_step);
            val_xz.innerText = `${current_y_index + 1}/${s0.n_indirect} (${ppm_y.toFixed(3)} ppm)`;
        }
    }
    if (normAxis === 'x') {
        const val_yz = document.getElementById("val_yz");
        if (val_yz && s0.n_direct) {
            const ppm_x = s0.x_ppm_start + (current_x_index * s0.x_ppm_step);
            val_yz.innerText = `${current_x_index + 1}/${s0.n_direct} (${ppm_x.toFixed(3)} ppm)`;
        }
    }

    // Update crosshairs and 1D traces
    if (typeof update_3d_crosshairs === 'function') {
        update_3d_crosshairs();
    } else if (typeof update_1d_traces_from_center === 'function') {
        update_1d_traces_from_center();
    }

    // Refresh 3D Spectrum Information table
    update_3d_spectrum_info();
    if (typeof update_all_secondary_axes === 'function') {
        update_all_secondary_axes();
    }

    // Clear input field and report status
    inputElem.value = "";
    const dimTitle = (normAxis === 'x')
        ? "Direct Dimension (x)"
        : ((normAxis === 'y') ? "Indirect Dimension 1 (y)" : "Indirect Dimension 2 / Planes (z)");
    const signPpm = delta_ppm >= 0 ? `+${delta_ppm.toFixed(4)}` : delta_ppm.toFixed(4);
    const signHz = delta_hz >= 0 ? `+${delta_hz.toFixed(2)}` : delta_hz.toFixed(2);
    const msg = `Applied ${signPpm} ppm (${signHz} Hz) shift to ${dimTitle}.`;

    if (statusElem) {
        statusElem.style.color = "#15803d";
        statusElem.innerText = msg;
    }
    if (typeof append_3d_log === 'function') {
        append_3d_log(`[shift] ${msg}`);
    }
}
window.apply_dimension_shift = apply_dimension_shift;

/**
 * Quickly applies a shift calibration offset of +1 SW or -1 SW for an indirect dimension.
 * @param {string} axis - 'y' or 'z'
 * @param {number} multiplier - +1 or -1
 */
function apply_sw_shift(axis, multiplier) {
    const normAxis = String(axis || 'y').toLowerCase();
    if (normAxis !== 'y' && normAxis !== 'z') {
        console.error("apply_sw_shift: Invalid axis " + axis + ". Must be 'y' or 'z'.");
        return;
    }

    const statusElem = document.getElementById("shift_status_msg");
    if (!spectra_3d || spectra_3d.length === 0) {
        const msg = "No 3D spectrum is loaded.";
        if (statusElem) {
            statusElem.style.color = "#b91c1c";
            statusElem.innerText = msg;
        }
        alert(msg);
        return;
    }

    const s0 = spectra_3d[0];

    const getDimHeaderVal = (dimOrderIdx, f1Offset, f2Offset, f3Offset) => {
        if (!s0.header) return 0;
        const dim = Math.round(s0.header[dimOrderIdx]);
        if (dim === 1) return s0.header[f1Offset] || 0;
        if (dim === 2) return s0.header[f2Offset] || 0;
        if (dim === 3) return s0.header[f3Offset] || 0;
        return 0;
    };

    let sw_hz = 0;
    let sw_ppm = 0;
    let frq = 0;

    if (normAxis === 'y') {
        frq = s0.frq2 || getDimHeaderVal(25, 218, 119, 10);
        sw_hz = s0.sw2 || getDimHeaderVal(25, 229, 100, 11);
        if (s0.y_ppm_width !== undefined && Math.abs(s0.y_ppm_width) > 0) {
            sw_ppm = Math.abs(s0.y_ppm_width);
        } else if (sw_hz > 0 && frq > 0) {
            sw_ppm = sw_hz / frq;
        } else if (s0.y_ppm_step !== undefined && s0.n_indirect > 0) {
            sw_ppm = Math.abs(s0.y_ppm_step * s0.n_indirect);
        }
        if (sw_hz === 0 && sw_ppm > 0 && frq > 0) {
            sw_hz = sw_ppm * frq;
        }
    } else {
        frq = s0.frq3 || getDimHeaderVal(26, 218, 119, 10);
        sw_hz = s0.sw3 || getDimHeaderVal(26, 229, 100, 11);
        const pts_z = spectra_3d.length || s0.n_indirect2 || 0;
        if (s0.z_ppm_width !== undefined && Math.abs(s0.z_ppm_width) > 0) {
            sw_ppm = Math.abs(s0.z_ppm_width);
        } else if (sw_hz > 0 && frq > 0) {
            sw_ppm = sw_hz / frq;
        } else if (s0.z_ppm_step !== undefined && pts_z > 0) {
            sw_ppm = Math.abs(s0.z_ppm_step * pts_z);
        }
        if (sw_hz === 0 && sw_ppm > 0 && frq > 0) {
            sw_hz = sw_ppm * frq;
        }
    }

    if (sw_ppm <= 0 && sw_hz <= 0) {
        const msg = "Spectral width (SW) could not be determined for this dimension.";
        if (statusElem) {
            statusElem.style.color = "#b91c1c";
            statusElem.innerText = msg;
        }
        alert(msg);
        return;
    }

    const inputId = (normAxis === 'y') ? "shift_val_y" : "shift_val_z";
    const unitId = (normAxis === 'y') ? "shift_unit_y" : "shift_unit_z";
    const inputElem = document.getElementById(inputId);
    const unitElem = document.getElementById(unitId);

    const unit = unitElem ? unitElem.value.toLowerCase() : "ppm";
    const offsetVal = (unit === 'hz') ? (multiplier * sw_hz) : (multiplier * sw_ppm);
    const formattedVal = (unit === 'hz') ? offsetVal.toFixed(1) : offsetVal.toFixed(4);

    if (inputElem) {
        inputElem.value = formattedVal;
    }

    apply_dimension_shift(normAxis);
}
window.apply_sw_shift = apply_sw_shift;
window.quick_offset_dimension_sw = apply_sw_shift;

/**
 * Updates all plot axis labels.
 */
function update_all_plot_axis_labels() {
    const nx = window.last_fid_nuclei.x;
    const ny = window.last_fid_nuclei.y;
    const nz = window.last_fid_nuclei.z;

    const getLabel = (nuc, axis) => {
        const prefix = axis ? `${axis} ` : "";
        return nuc ? `${prefix}${nuc} (ppm)` : `${prefix}Chemical Shift (ppm)`;
    };

    // Update XY Plot (Main) -> now xy Plane
    if (main_plot) {
        main_plot.set_labels(getLabel(nx, "x"), getLabel(ny, "y"));
    }

    // Update XZ Plot -> now xz Plane
    if (main_plot_xz) {
        main_plot_xz.set_labels(getLabel(nx, "x"), getLabel(nz, "z"));
    }

    // Update YZ Plot -> now zy Plane
    if (main_plot_yz) {
        main_plot_yz.set_labels(getLabel(nz, "z"), getLabel(ny, "y"));
    }

    // Update Projections
    if (main_plot_proj) {
        main_plot_proj.set_labels(getLabel(nx, "x"), getLabel(ny, "y"));
    }
    if (main_plot_proj_y) {
        main_plot_proj_y.set_labels(getLabel(nx, "x"), getLabel(nz, "z"));
    }
    if (main_plot_proj_x) {
        main_plot_proj_x.set_labels(getLabel(ny, "y"), getLabel(nz, "z"));
    }

    // Update 1D trace labels based on the newly updated axes
    update_1d_traces_from_center();

    // Update 3D spectrum info section (nuclear, Hz, ppm range)
    update_3d_spectrum_info();
}

/**
 * Clears 3D log.
 */
function clear_3d_log() {
    const logElem = document.getElementById("log");
    if (!logElem) {
        return;
    }
    logElem.value = "";
}

/**
 * Toggles log minimize.
 */
function toggle_log_minimize() {
    const log_area = document.getElementById('log_area_3d');
    const log_textarea = document.getElementById('log');
    const min_btn = document.getElementById('button_minimize_log_3d');

    if (!log_area || !log_textarea || !min_btn) return;

    if (log_textarea.style.display === 'none') {
        log_textarea.style.display = 'block';
        log_area.style.height = log_area.dataset.lastHeight || '250px';
        log_area.style.width = log_area.dataset.lastWidth || '450px';
        log_area.style.resize = 'both';
        min_btn.innerText = '—';
    } else {
        log_area.dataset.lastHeight = log_area.offsetHeight + 'px';
        log_area.dataset.lastWidth = log_area.offsetWidth + 'px';
        log_textarea.style.display = 'none';
        log_area.style.height = 'auto';
        log_area.style.width = '250px';
        log_area.style.resize = 'none';
        min_btn.innerText = '□';
    }
}

/**
 * Makes log movable.
 */
function make_log_movable() {
    const log_area = document.getElementById("log_area_3d");
    const header = document.getElementById("log_area_3d_header");
    if (!log_area || !header) return;

    let startX, startY, initialLeft, initialTop;

    header.onmousedown = function (e) {
        e = e || window.event;
        e.preventDefault();

        // Initial mouse position
        startX = e.clientX;
        startY = e.clientY;

        // Current element position
        let rect = log_area.getBoundingClientRect();
        initialLeft = rect.left;
        initialTop = rect.top;

        document.onmouseup = function () {
            document.onmouseup = null;
            document.onmousemove = null;
        };

        document.onmousemove = function (e) {
            e = e || window.event;
            e.preventDefault();

            // Calculate distance moved
            let dx = e.clientX - startX;
            let dy = e.clientY - startY;

            // Apply new position
            log_area.style.top = (initialTop + dy) + "px";
            log_area.style.left = (initialLeft + dx) + "px";
        };
    };
}

// Call this once to init
setTimeout(make_log_movable, 100);
setTimeout(make_peaks_movable, 100);

// Helper to convert hex color to normalized RGB array
function hexToRgb(hex) {
    var result = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex);
    return result ? [
        parseInt(result[1], 16) / 255.0,
        parseInt(result[2], 16) / 255.0,
        parseInt(result[3], 16) / 255.0,
        1.0
    ] : [0, 0, 0, 1];
}

// Define NUS variables required by some shared workers/code (though not used here)
var nuslist_as_string = "";
var apodization_direct = "";
var phase_correction_indirect_p0 = 0.0;
var phase_correction_indirect_p1 = 0.0;
var apodization_indirect = "";
var zf_indirect = 0;

var mathTool = new ldwmath();

function set_loading_buttons_state(disabled) {
    const ids = [
        'button_fid_process_3d',
        'button_ft2_process',
        'button_ft3_process',
        'button_raw_process',
        'btn_load_theoretical',
        'button_peak_fit_3d'
    ];
    ids.forEach(id => {
        let el = document.getElementById(id);
        if (el) el.disabled = disabled;
    });
}

document.addEventListener('DOMContentLoaded', function () {

    // Load navbar
    $("#navbar-placeholder").load("navbar.html", function () {
        if (!window.colmar1dSwitchUiMode && !window.colmarSwitchUiMode && !window.colmar2d3dSwitchUiMode) {
            const cb = document.getElementById("navbar_windows_ui_checkbox");
            const lbl = document.getElementById("navbar_windows_ui_label");
            if (cb) { cb.checked = false; cb.disabled = true; }
            if (lbl) {
                lbl.style.color = "#888";
                lbl.style.opacity = "0.55";
                lbl.style.cursor = "not-allowed";
                lbl.title = "Windows UI is not available on this page.";
            }
        }
    });

    // Initialize Worker
    if (window.Worker) {
        my_contour_worker = new Worker('js/shared/contour_worker_2d.js');

        my_contour_worker.onmessage = function (e) {
            handle_worker_message(e);
        };
    } else {
        alert("Your browser doesn't support Web Workers. The viewer will not work.");
    }


    // Initialize Plot on window resize
    window.addEventListener('resize', function () {
        if (main_plot) {
            let cr = get_content_size("vis_parent");
            // resize logic from nmrwebview ... simplified here
            // Using manual resize for consistency if needed, but myplot1_new handles update
        }
    });

    // File Upload Handler
    document.getElementById('ft2_file_form').addEventListener('submit', function (e) {
        e.preventDefault();
        load_files();
    });

    let ft3Form = document.getElementById('ft3_file_form');
    if (ft3Form) {
        ft3Form.addEventListener('submit', function (e) {
            e.preventDefault();
            load_ft3_file();
        });
    }



    // Slider Handler
    document.getElementById('slice_slider').addEventListener('input', function (e) {
        let index = parseInt(e.target.value);
        if (index >= 0 && index < spectra_3d.length) {
            draw_slice(index);
        }
    });

    // Previous/Next Slice Buttons
    document.getElementById('prev_slice').addEventListener('click', function () {
        let slider = document.getElementById('slice_slider');
        let val = parseInt(slider.value);
        if (val > 0) {
            slider.value = val - 1;
            slider.dispatchEvent(new Event('input'));
        }
    });

    document.getElementById('next_slice').addEventListener('click', function () {
        let slider = document.getElementById('slice_slider');
        let val = parseInt(slider.value);
        if (val < parseInt(slider.max)) {
            slider.value = val + 1;
            slider.dispatchEvent(new Event('input'));
        }
    });

    document.getElementById('prev_slice_xz').addEventListener('click', function () {
        let slider = document.getElementById('slider_xz');
        let val = parseInt(slider.value);
        if (val > 0) {
            slider.value = val - 1;
            slider.dispatchEvent(new Event('input'));
        }
    });

    document.getElementById('next_slice_xz').addEventListener('click', function () {
        let slider = document.getElementById('slider_xz');
        let val = parseInt(slider.value);
        if (val < parseInt(slider.max)) {
            slider.value = val + 1;
            slider.dispatchEvent(new Event('input'));
        }
    });

    document.getElementById('prev_slice_yz').addEventListener('click', function () {
        let slider = document.getElementById('slider_yz');
        let val = parseInt(slider.value);
        if (val > 0) {
            slider.value = val - 1;
            slider.dispatchEvent(new Event('input'));
        }
    });

    document.getElementById('next_slice_yz').addEventListener('click', function () {
        let slider = document.getElementById('slider_yz');
        let val = parseInt(slider.value);
        if (val < parseInt(slider.max)) {
            slider.value = val + 1;
            slider.dispatchEvent(new Event('input'));
        }
    });

    // Load Theoretical Peaks
    document.getElementById('btn_load_theoretical').addEventListener('click', function () {
        load_theoretical_peaks();
    });
});

var theoretical_peaks_data = []; // Store raw peak data
var partition_bounds_data = null; // Store global partition bounds
var fitted_peaks_text_data = null; // Store raw text of the peak list for download
var weak_fitted_peaks_text_data = null;

/**
 * Parses peak text data.
 * @param {string} text - The peak list text.
 * @returns {Array} List of parsed peaks.
 */
function parse_peaks_text(text) {
    let lines = text.split('\n');
    let peaks = [];
    let header_map = null;
    partition_bounds_data = null; // Reset bounds

    for (let line of lines) {
        line = line.trim();

        if (line.startsWith("# Partition Bounds")) {
            let match = line.match(/X\[\s*(\d+)\s*,\s*(\d+)\s*\],\s*Y\[\s*(\d+)\s*,\s*(\d+)\s*\],\s*Z\[\s*(\d+)\s*,\s*(\d+)\s*\]/i);
            if (match) {
                partition_bounds_data = {
                    x: [parseInt(match[1], 10), parseInt(match[2], 10)],
                    y: [parseInt(match[3], 10), parseInt(match[4], 10)],
                    z: [parseInt(match[5], 10), parseInt(match[6], 10)]
                };
                console.log("Parsed partition bounds:", partition_bounds_data);
            }
        }

        if (!line || line.startsWith("#")) continue;

        let parts = line.split(/\s+/);

        // Check for header line
        if (!header_map) {
            let is_format1 = parts.includes("Partition") && parts.includes("Peak") && parts.includes("Amplitude") && parts.includes("X_Center") && parts.includes("X_FWHH");
            let is_format2 = parts.includes("X_Center") && parts.includes("Y_Center") && parts.includes("Z_Center") && parts.includes("X_Center_ppm") && parts.includes("Height");

            if (is_format1 || is_format2) {
                header_map = {};
                parts.forEach((col, idx) => {
                    header_map[col] = idx;
                });
            }
            continue;
        }

        // Skip separator lines or other header-like lines
        if (line.startsWith("=") || line.startsWith("-")) continue;
        if (line.startsWith("Rank") || line.startsWith("Peak")) continue;

        if (header_map) {
            let get_val = (key, default_val = undefined) => {
                let idx = header_map[key];
                if (idx !== undefined && idx < parts.length) {
                    let val = parseFloat(parts[idx]);
                    return isNaN(val) ? default_val : val;
                }
                return default_val;
            };

            let amp = get_val("Amplitude", undefined);
            if (amp === undefined) amp = get_val("Height", undefined);
            if (amp === undefined) continue;

            let x_ppm = get_val("X_Center_ppm", undefined);
            let y_ppm = get_val("Y_Center_ppm", undefined);
            let z_ppm = get_val("Z_Center_ppm", undefined);

            let x_val = get_val("X_Center", undefined);
            let y_val = get_val("Y_Center", undefined);
            let z_val = get_val("Z_Center", undefined);

            let fwhh_x = get_val("X_FWHH", undefined);
            let fwhh_y = get_val("Y_FWHH", undefined);
            let fwhh_z = get_val("Z_FWHH", undefined);

            let lx = get_val("Lx", undefined);
            let ly = get_val("Ly", undefined);
            let lz = get_val("Lz", undefined);

            let has_shape = (fwhh_x !== undefined && fwhh_y !== undefined && fwhh_z !== undefined);

            if (!has_shape) {
                fwhh_x = 2.0;
                fwhh_y = 2.0;
                fwhh_z = 2.0;
                lx = 0.0;
                ly = 0.0;
                lz = 0.0;
            }

            let s0 = spectra_3d[0];
            let p_x = x_val !== undefined ? x_val : 0;
            let p_y = y_val !== undefined ? y_val : 0;
            let p_z = z_val !== undefined ? z_val : 0;

            if (x_ppm !== undefined && s0) {
                p_x = (x_ppm - s0.x_ppm_start) / s0.x_ppm_step;
            }
            if (y_ppm !== undefined && s0) {
                p_y = (y_ppm - s0.y_ppm_start) / s0.y_ppm_step;
            }
            if (z_ppm !== undefined && s0) {
                p_z = (z_ppm - s0.z_ppm_start) / s0.z_ppm_step;
            }

            peaks.push({
                amp: amp,
                x: p_x,
                y: p_y,
                z: p_z,
                x_ppm: x_ppm,
                y_ppm: y_ppm,
                z_ppm: z_ppm,
                fwhh_x: fwhh_x,
                fwhh_y: fwhh_y,
                fwhh_z: fwhh_z,
                lx: lx,
                ly: ly,
                lz: lz,
                has_shape: has_shape
            });
        }
    }
    return peaks;
}

/**
 * Loads theoretical peaks.
 * @returns {Promise<void>}
 */
async function load_theoretical_peaks() {
    let fileInput = document.getElementById('theoretical_peaks_file');
    if (fileInput.files.length === 0) {
        alert("Please select a .txt file first.");
        return;
    }

    if (!spectra_3d || spectra_3d.length === 0) {
        alert("Please load experimental 3D spectrum first to define dimensions.");
        return;
    }

    set_loading_buttons_state(true);
    try {
        let file = fileInput.files[0];
        let text = await file.text();
        let peaks = parse_peaks_text(text);

        if (peaks.length === 0) {
            alert("No valid peaks found in file.");
            return;
        }

        console.log("Loaded " + peaks.length + " theoretical peaks.");
        theoretical_peaks_data = peaks;
        fitted_peaks_text_data = text;
        set_weak_fitted_peaks_text(null);
        update_peaks_table_3d();
        let dl_btn = document.getElementById("button_download_peaks_list");
        if (dl_btn) dl_btn.disabled = false;
        let toggle_btn = document.getElementById("button_toggle_peak_symbols");
        if (toggle_btn) toggle_btn.disabled = false;

        let has_any_shape = peaks.some(p => p.has_shape);
        if (has_any_shape) {
            console.log("Shape parameters found. Generating theoretical volume.");
            generate_theoretical_volume(peaks);
            generate_projection_spectrum();
        } else {
            console.log("No shape parameters found. Showing peak symbols only.");
            theoretical_spectra_3d = [];
            theoretical_spectrum_xz = null;
            theoretical_spectrum_yz = null;
            theoretical_spectrum_proj = null;
            theoretical_spectrum_proj_y = null;
            theoretical_spectrum_proj_x = null;
        }

        // Refresh views to show overlay
        if (current_slice_index >= 0) {
            draw_slice(current_slice_index);
            refresh_xz_view();
            refresh_yz_view();
            update_3d_crosshairs();
        }

        // Refresh the 3D viewer to show the new peak spheres
        update_3d_view();

        // Clear input to allow re-selecting the same file if needed (triggers change event if used, but also good for UI feedback)
        fileInput.value = '';
    } finally {
        set_loading_buttons_state(false);
    }
}

/**
 * Generates theoretical volume.
 *
 * @param {any} peaks - Peaks
 */
function generate_theoretical_volume(peaks) {
    if (!spectra_3d || spectra_3d.length === 0) return;

    if (current_volume_data) {
        current_volume_data.recon_data = null;
    }

    let s0 = spectra_3d[0];
    let nz = spectra_3d.length;
    let ny = s0.n_indirect;
    let nx = s0.n_direct;

    // Initialize empty volume
    theoretical_spectra_3d = [];
    for (let z = 0; z < nz; z++) {
        let s = new spectrum();
        // Copy params from experimental
        s.n_direct = nx;
        s.n_indirect = ny;
        s.x_ppm_start = s0.x_ppm_start;
        s.x_ppm_step = s0.x_ppm_step;
        s.y_ppm_start = s0.y_ppm_start;
        s.y_ppm_step = s0.y_ppm_step;
        s.z_ppm_start = s0.z_ppm_start;
        s.z_ppm_step = s0.z_ppm_step;

        s.raw_data = new Float32Array(nx * ny);
        s.spectrum_color = document.getElementById('color_theo_pos') ? document.getElementById('color_theo_pos').value : "#ff0000";
        s.spectrum_color_negative = document.getElementById('color_theo_neg') ? document.getElementById('color_theo_neg').value : "#000000";
        s.levels = calculate_levels(s0.noise_level, 1.5, 30);
        s.negative_levels = calculate_negative_levels(s0.noise_level, 1.5, 30);

        theoretical_spectra_3d.push(s);
    }

    // Constants
    const S2L2 = 2.0 * Math.sqrt(2.0 * Math.log(2.0));

    // Helper for 1D Pseudo-Voigt
    function get_pv_val(delta, fwhh, eta) {
        let sig = fwhh / S2L2;
        let gam = fwhh / 2.0;

        let d2 = delta * delta;

        let G = Math.exp(-d2 / (2.0 * sig * sig));
        let L = (gam * gam) / (d2 + (gam * gam));

        return (1.0 - eta) * G + eta * L;
    }

    for (let p of peaks) {
        // Bounding box
        // Use FWHH to determine bounds. 3 * FWHH covers significant area
        let bound_mult = 3.0;

        let wx = p.fwhh_x;
        let wy = p.fwhh_y;
        let wz = p.fwhh_z;

        let z_start = Math.max(0, Math.floor(p.z - bound_mult * wz));
        let z_end = Math.min(nz - 1, Math.ceil(p.z + bound_mult * wz));

        let y_start = Math.max(0, Math.floor(p.y - bound_mult * wy));
        let y_end = Math.min(ny - 1, Math.ceil(p.y + bound_mult * wy));

        let x_start = Math.max(0, Math.floor(p.x - bound_mult * wx));
        let x_end = Math.min(nx - 1, Math.ceil(p.x + bound_mult * wx));

        for (let z = z_start; z <= z_end; z++) {
            let dz = z - p.z;
            let val_z = get_pv_val(dz, wz, p.lz);
            if (val_z < 0.001) continue; // Optimization

            let s_data = theoretical_spectra_3d[z].raw_data;

            for (let y = y_start; y <= y_end; y++) {
                let dy = y - p.y;
                let val_y = get_pv_val(dy, wy, p.ly);
                if (val_y < 0.001) continue;

                let row_offset = y * nx;
                let combined_zy = p.amp * val_z * val_y;

                for (let x = x_start; x <= x_end; x++) {
                    let dx = x - p.x;
                    let val_x = get_pv_val(dx, wx, p.lx);

                    s_data[row_offset + x] += combined_zy * val_x;
                }
            }
        }
    }
}


/**
 * Handle messages from the contour worker
 */
function handle_worker_message(e) {
    if (e.data.message) {
        let statusType = e.data.spectrum_type || "full";
        // Ignore transient worker status from orthogonal/XZ/YZ recalculations triggered by zoom/pan.
        if (statusType === "xz" || statusType === "yz" || statusType === "xz_theo" || statusType === "yz_theo") {
            return;
        }

        // Guard against stale worker status text that may otherwise remain indefinitely.
        set_status_message("contour_message", e.data.message, 10000);
        return;
    }

    // Receive contour data
    if (e.data.points) {

        // Check spectrum_type for Orthogonal Plots
        if (e.data.spectrum_type === "xz") {
            handle_ortho_response(e.data, "xz");
            return;
        }
        if (e.data.spectrum_type === "yz") {
            handle_ortho_response(e.data, "yz");
            return;
        }

        // Ortho Theoretical
        if (e.data.spectrum_type === "xz_theo") {
            handle_ortho_response(e.data, "xz_theo");
            return;
        }
        if (e.data.spectrum_type === "yz_theo") {
            handle_ortho_response(e.data, "yz_theo");
            return;
        }

        if (e.data.spectrum_type === "proj") {
            handle_proj_response(e.data, "proj");
            return;
        }

        if (e.data.spectrum_type === "proj_theo") {
            handle_proj_response(e.data, "proj_theo");
            return;
        }

        if (e.data.spectrum_type === "proj_y") {
            handle_proj_y_response(e.data, "proj_y");
            return;
        }

        if (e.data.spectrum_type === "proj_y_theo") {
            handle_proj_y_response(e.data, "proj_y_theo");
            return;
        }

        if (e.data.spectrum_type === "proj_x") {
            handle_proj_x_response(e.data, "proj_x");
            return;
        }

        if (e.data.spectrum_type === "proj_x_theo") {
            handle_proj_x_response(e.data, "proj_x_theo");
            return;
        }

        if (e.data.spectrum_type === "hsqc_overlay") {
            handle_hsqc_overlay_response(e.data);
            return;
        }

        let slice_idx = e.data.spectrum_index; // We passed slice index as spectrum_index

        let spec = null;
        if (e.data.spectrum_type === "theoretical") {
            if (slice_idx < 0 || slice_idx >= theoretical_spectra_3d.length) return;
            spec = theoretical_spectra_3d[slice_idx];
        } else {
            if (slice_idx < 0 || slice_idx >= spectra_3d.length) return;
            spec = spectra_3d[slice_idx];
        }

        if (!spec) return;

        // Cache the contour data in the spectrum object
        spec.cached_contour = {
            points: e.data.points,
            polygon_length: e.data.polygon_length,
            levels_length: e.data.levels_length,
            contour_lbs: 0, // default start at level 0
            points_start: 0 // single spectrum start at 0
        };

        if (e.data.contour_sign === 0) {
            spec.cached_contour_pos = e.data;
        } else {
            spec.cached_contour_neg = e.data;
        }
        touch_contour_lru(slice_idx);

        // Check if this is the currently displayed slice
        if (slice_idx === current_slice_index) {
            // For theoretical, we just refresh the view which pulls from both
            // If experimental, same thing.
            refresh_current_view(spectra_3d[current_slice_index]);
        }

        clear_status_message("contour_message");
    }
}

/**
 * Draws slice.
 *
 * @param {any} index - Index
 * @param {boolean} [update_ortho_views] - Update orthogonal views Default is true.
 */
function draw_slice(index, update_ortho_views = true) {
    current_slice_index = index;
    touch_contour_lru(index);
    let s = spectra_3d[index];

    // Update the global hsqc_spectra for the main plot
    hsqc_spectra = [s];
    s.visible = true; // Ensure visibility for WebGL renderer
    s.spectrum_index = 0; // It's always the 0-th element in this view

    if (main_plot) {
        main_plot.local_spectra = hsqc_spectra;
    }

    // Update slice info display
    let ppm_z = s.z_ppm_start + (index * s.z_ppm_step);
    document.getElementById('slice_info').innerText = `${index + 1}/${spectra_3d.length} (${ppm_z.toFixed(3)} ppm)`;

    // Draw contour if we have it
    if (s.cached_contour_pos && s.cached_contour_neg) { // Check for both positive and negative
        refresh_current_view(s);
        update_3d_crosshairs();
        clear_status_message("contour_message");
    } else {
        // Request it
        set_status_message("contour_message", "Loading contour...", 10000);
        request_contour_calculation(s, index, 0); // Positive levels
        request_contour_calculation(s, index, 1); // Negative levels

        // Also update crosshairs immediately even if contour is loading
        update_3d_crosshairs();
    }

    // Request Theoretical Contour if available
    if (theoretical_spectra_3d && theoretical_spectra_3d.length > index) {
        let st = theoretical_spectra_3d[index];
        if (st) {
            // We use a special origin ID or just rely on index/object identity?
            // worker returns spectrum_index. We need to distinguish exp vs theo.
            // modify request_contour_calculation to accept 'type' or similar?
            // Or better, attach a flag to the spectrum object and check it in handle_worker_message?
            // The worker message passes 'spectrum_index'.
            // Let's rely on a custom property in the request.
            request_contour_calculation(st, index, 0, "theoretical");
            // Negative theoretical peaks (fitted dips)
            request_contour_calculation(st, index, 1, "theoretical");
        }
    }

    // Pan orthogonal plots to center on Z slice ONLY if requested (to avoid loops)
    // This must happen REGARDLESS of whether the slice was cached or newly requested
    if (update_ortho_views === true && s.z_ppm_start !== undefined && s.z_ppm_step !== undefined) {
        let z_ppm = s.z_ppm_start + (index * s.z_ppm_step);

        // XZ Plot: Z is Y-axis
        if (main_plot_xz) {
            main_plot_xz.pan_to_center_ppm('y', z_ppm);
        }

        // YZ Plot: Z is X-axis
        if (main_plot_yz) {
            main_plot_yz.pan_to_center_ppm('x', z_ppm);
        }
    }

    // Visualize Theoretical Peaks on 2D Plot
    if (main_plot) {
        if (show_peak_symbols && typeof theoretical_peaks_data !== 'undefined' && theoretical_peaks_data.length > 0) {
            let visible_peaks = [];
            // Z-Index is 'index'. 
            // Peak.z is in index units (if parsed as such? No, it seemed to be index/ppm mixed in user's file...)
            // In the parsing logic: 'z' was parsed from 'Z_Center'. 
            // User file: "Z_Center" = 24.047615. "Partition_Index" = 7. 
            // Wait, is Z_Center index or ppm? 
            // In `generate_theoretical_volume`: `let z_start = Math.max(0, Math.floor(p.z - bound_mult * wz));`
            // This implies p.z is treated as index coordinate for the volume generation loop `for (let z = 0; z < nz; z++)`.
            // So p.z IS index-based coordinate (or at least used directly against slice index).
            // Let's assume p.z explains the slice index.

            // Also note: we need Z Width for the condition.
            // User said: "show filled circle if peak Z < current Z but within Z_width"
            // "show square if Z within +-1 of current Z"
            // "show cross if peak Z > current Z but within Z_width"

            let current_z = index;

            for (let p of theoretical_peaks_data) {
                let diff = p.z - current_z;
                let abs_diff = Math.abs(diff);

                // Width. Using FWHH_Z (in index units?)
                // If z is index, fwhh_z should be too.
                let width = p.fwhh_z; // Z_FWHH
                // Define a range of visibility. Maybe 2 * width? Or just width?
                // User said "within Z_width". Let's assume "distance <= width".

                let symbol_color = document.getElementById('color_peak_symbol') ? document.getElementById('color_peak_symbol').value : 'cyan';
                if (abs_diff <= 1.0) {
                    // Square
                    visible_peaks.push({
                        x: p.x_ppm !== undefined ? p.x_ppm : (s.x_ppm_start + p.x * s.x_ppm_step),
                        y: p.y_ppm !== undefined ? p.y_ppm : (s.y_ppm_start + p.y * s.y_ppm_step),
                        symbol: 'square',
                        color: symbol_color,
                        size: 6,
                        fill: false
                    });
                } else if (Math.abs(diff) <= width) {
                    if (diff < 0) {
                        // Peak Z < Current Z -> Filled Circle
                        visible_peaks.push({
                            x: p.x_ppm !== undefined ? p.x_ppm : (s.x_ppm_start + p.x * s.x_ppm_step),
                            y: p.y_ppm !== undefined ? p.y_ppm : (s.y_ppm_start + p.y * s.y_ppm_step),
                            symbol: 'circle',
                            color: symbol_color,
                            size: 5,
                            fill: true
                        });
                    } else {
                        // Peak Z > Current Z -> Cross
                        visible_peaks.push({
                            x: p.x_ppm !== undefined ? p.x_ppm : (s.x_ppm_start + p.x * s.x_ppm_step),
                            y: p.y_ppm !== undefined ? p.y_ppm : (s.y_ppm_start + p.y * s.y_ppm_step),
                            symbol: 'cross',
                            color: symbol_color,
                            size: 5,
                            fill: false
                        });
                    }
                }
            }
            main_plot.add_extra_peaks(visible_peaks);
        } else {
            main_plot.add_extra_peaks([]);
        }
    }

    if (typeof partition_bounds_data !== "undefined" && partition_bounds_data !== null) {
        let x0 = s.x_ppm_start + partition_bounds_data.x[0] * s.x_ppm_step;
        let x1 = s.x_ppm_start + partition_bounds_data.x[1] * s.x_ppm_step;
        let y0 = s.y_ppm_start + partition_bounds_data.y[0] * s.y_ppm_step;
        let y1 = s.y_ppm_start + partition_bounds_data.y[1] * s.y_ppm_step;

        if (current_z >= partition_bounds_data.z[0] && current_z <= partition_bounds_data.z[1]) {
            main_plot.draw_bounding_box(x0, x1, y0, y1, 'red');
        } else {
            main_plot.draw_bounding_box(); // Clear
        }
    } else {
        if (main_plot.draw_bounding_box) main_plot.draw_bounding_box();
    }
}


/**
 * Handles orthogonal response.
 *
 * @param {any} data - Data
 * @param {any} type - Type
 */
function handle_ortho_response(data, type) {
    let spec = (type === "xz") ? spectrum_xz :
        (type === "yz") ? spectrum_yz :
            (type === "xz_theo") ? theoretical_spectrum_xz : theoretical_spectrum_yz;

    if (!spec) return;

    if (data.contour_sign === 0) {
        spec.cached_contour_pos = data;
    } else {
        spec.cached_contour_neg = data;
    }

    // Refresh the ortho view if we have data
    // We can do it immediately or wait for both? 
    // refresh_ortho_plot can handle partial data
    if (type === "xz_theo") refresh_ortho_plot("xz");
    else if (type === "yz_theo") refresh_ortho_plot("yz");
    else refresh_ortho_plot(type);
}

/**
 * Refreshes orthogonal plot for xz and yz slices.
 * Function draw_slice  draw xy slice of the 3D spectrum
 *
 * @param {any} type - Type
 */
function refresh_ortho_plot(type) {
    let plot = (type === "xz") ? main_plot_xz : main_plot_yz;
    let spec = (type === "xz") ? spectrum_xz : spectrum_yz;

    if (!plot || !spec) return;

    // Similar logic to refresh_current_view

    let points_pos = spec.cached_contour_pos ? spec.cached_contour_pos.points : new Float32Array([]);
    if (!(points_pos instanceof Float32Array)) points_pos = new Float32Array(points_pos);

    let len_pos = spec.cached_contour_pos ? [spec.cached_contour_pos.levels_length] : [[]];
    let poly_pos = spec.cached_contour_pos ? [spec.cached_contour_pos.polygon_length] : [[]];

    let points_neg = spec.cached_contour_neg ? spec.cached_contour_neg.points : new Float32Array([]);
    if (!(points_neg instanceof Float32Array)) points_neg = new Float32Array(points_neg);

    let len_neg = spec.cached_contour_neg ? [spec.cached_contour_neg.levels_length] : [[]];
    let poly_neg = spec.cached_contour_neg ? [spec.cached_contour_neg.polygon_length] : [[]];

    let color_pos = [hexToRgb(spec.spectrum_color)];
    let color_neg = [hexToRgb(spec.spectrum_color_negative)];
    let lbs_pos = [0];
    let lbs_neg = [0];
    let start_pos = [0];
    let combined_points = Float32Concat(points_pos, points_neg);
    let start_neg = [points_pos.length];

    let spectral_info = [{
        x_ppm_start: spec.x_ppm_start,
        x_ppm_step: spec.x_ppm_step,
        y_ppm_start: spec.y_ppm_start,
        y_ppm_step: spec.y_ppm_step,
        x_ppm_ref: 0,
        y_ppm_ref: 0
    }];

    plot.contour_plot.spectral_order = [0];

    plot.contour_plot.set_data(
        spectral_info,
        combined_points,
        start_pos,
        poly_pos,
        len_pos,
        color_pos,
        lbs_pos,
        start_neg,
        poly_neg,
        len_neg,
        color_neg,
        lbs_neg
    );

    // Sync Camera for initial view if needed (or if zoomed)
    // Maybe checking if domain is set?
    let x_dom = plot.xRange.domain();
    let y_dom = plot.yRange.domain();

    // If domain is wildly off (default [0,1]), enable auto-zoom
    // plotit initializes heavily. 
    // We should call plot.reset_axis() somewhere too.

    plot.contour_plot.setCamera_ppm(x_dom[0], x_dom[1], y_dom[0], y_dom[1]);
    plot.contour_plot.drawScene();

    // Ensure axis is drawn/updated
    // plot.reset_axis() requires valid scales. 
    // plotit usually sets scales in set_data or zoom?
    // We might need to call plot.zoom(x_range, y_range) first?
    // plotit class is complex.
    // Let's assume user manually zooms or we force full view.
    // Spec ranges:
    if (spec.raw_data && spec.raw_data.length > 0) { // First time setup?
        // We might want to force zoom to full range
        // X range: x_ppm_start .. x_ppm_start + n*step
        // Y range: y_ppm_start .. y_ppm_start + n*step

        let x_end = spec.x_ppm_start + spec.n_direct * spec.x_ppm_step;
        let y_end = spec.y_ppm_start + spec.n_indirect * spec.y_ppm_step;

        // Check if current ranges are default/empty
        // Actually, let's just update the contour. If user zooms, plotit handles it.
        // But we need to ensure plotit *knows* the range.

        // plotit usually relies on hsqc_spectra... but we are bypassing it partially.
        // Wait, plotit.draw() sets scales from hsqc_spectra?
        // If so, we are in trouble.

        // Let's check myplot1_new.js lines 622-630.
        // this.xRange.domain(this.xscale);
        // this.xscale is initialized?

        // If plotit usage is problematic, we might need a dummy hsqc_spectra for each plot?
        // That's too complex.

    }
}

/**
 * Loads FT3 file.
 * @returns {Promise<void>}
 */
async function load_ft3_file() {
    let fileInput = document.getElementById('userfile_ft3');
    let files = Array.from(fileInput.files);

    if (files.length === 0) {
        alert("Please select a file.");
        return;
    }

    let file = files[0];
    let ext = file.name.split('.').pop().toLowerCase();

    if (ext === 'ucsf') {
        await load_sparky_3d_file_impl(file);
        return;
    }

    let isNmrPipe = ext.match(/^ft[a-z0-9]?$/i) || ext === 'pipe';

    if (isNmrPipe) {
        await load_ft3_file_impl(file);
    } else {
        // First check if raw file has UCSF NMR magic header
        try {
            let headerBlob = file.slice(0, 10);
            let headerBuffer = await read_file_as_buffer(headerBlob);
            let ident = "";
            let dataView = new DataView(headerBuffer);
            for (let i = 0; i < Math.min(8, headerBuffer.byteLength); i++) {
                ident += String.fromCharCode(dataView.getUint8(i));
            }
            if (ident === "UCSF NMR") {
                await load_sparky_3d_file_impl(file);
                return;
            }
        } catch (e) {
            // Ignore error and fall through
        }

        await load_raw_3d_file_impl(file);
    }
}

/**
 * Loads Sparky 3D (.ucsf) file.
 * @param {File} file
 * @returns {Promise<void>}
 */
async function load_sparky_3d_file_impl(file) {
    set_loading_buttons_state(true);
    try {
        document.getElementById("webassembly_message").innerText = "Loading Sparky 3D " + file.name + "...";

        // Reset state
        reset_3d_dataset_state();

        let buffer = await read_file_as_buffer(file);
        if (buffer.byteLength < 564) {
            alert("File is too small to be a valid UCSF Sparky 3D file.");
            return;
        }

        let dataView = new DataView(buffer);

        // 1. Read 180-byte Main Header
        let ident = "";
        for (let i = 0; i < 8; i++) {
            ident += String.fromCharCode(dataView.getUint8(i));
        }

        if (ident !== "UCSF NMR") {
            alert("Not a valid UCSF Sparky file format.");
            return;
        }

        let naxis = dataView.getUint8(10);
        let ncomponents = dataView.getUint8(11); // 1 = Real, 2 = Complex (Real + Imaginary pairs)
        let encoding = dataView.getUint8(12);
        let version = dataView.getUint8(13);

        if (naxis !== 3) {
            alert("Expected a 3D dataset, but naxis = " + naxis);
            return;
        }

        if (ncomponents !== 1 && ncomponents !== 2) {
            alert("Unsupported ncomponents value: " + ncomponents);
            return;
        }

        // 2. Read Axis Headers (128 bytes each starting at 180 + i * 128)
        let axes = [];
        for (let i = 0; i < 3; i++) {
            let axis_pos = 180 + i * 128;
            let nuc = "";
            for (let j = 0; j < 6; j++) {
                let charCode = dataView.getUint8(axis_pos + j);
                if (charCode === 0) break;
                nuc += String.fromCharCode(charCode);
            }
            nuc = nuc.trim();

            let npoints = dataView.getInt32(axis_pos + 8, false); // Big endian
            let block_size = dataView.getInt32(axis_pos + 16, false); // Big endian
            let spectrometer_freq = dataView.getFloat32(axis_pos + 20, false); // Big endian
            let spectral_width = dataView.getFloat32(axis_pos + 24, false); // Big endian
            let center_ppm = dataView.getFloat32(axis_pos + 28, false); // Big endian

            axes.push({
                nucleus: nuc,
                npoints: npoints,
                block_size: block_size,
                spectrometer_freq: spectrometer_freq,
                spectral_width: spectral_width,
                center_ppm: center_ppm
            });
        }

        // Axis 0: Z (w1), Axis 1: Y (w2), Axis 2: X (w3)
        let N1 = axes[0].npoints, B1 = axes[0].block_size;
        let N2 = axes[1].npoints, B2 = axes[1].block_size;
        let N3 = axes[2].npoints, B3 = axes[2].block_size;

        if (N1 <= 0 || N2 <= 0 || N3 <= 0 || B1 <= 0 || B2 <= 0 || B3 <= 0) {
            alert("Invalid axis or block dimensions in Sparky file.");
            return;
        }

        let num_blocks_1 = Math.ceil(N1 / B1);
        let num_blocks_2 = Math.ceil(N2 / B2);
        let num_blocks_3 = Math.ceil(N3 / B3);

        let float_count_per_block = B1 * B2 * B3 * ncomponents;
        let block_byte_size = float_count_per_block * 4;

        let expected_min_bytes = 564 + num_blocks_1 * num_blocks_2 * num_blocks_3 * block_byte_size;
        if (buffer.byteLength < expected_min_bytes) {
            console.warn(`Sparky 3D file payload size (${buffer.byteLength}) is smaller than expected (${expected_min_bytes}).`);
        }

        // Calculate PPM values for each axis
        let sw_ppm1 = axes[0].spectral_width / axes[0].spectrometer_freq;
        let z_ppm_start = axes[0].center_ppm + (sw_ppm1 / 2.0);
        let z_ppm_step = - (sw_ppm1 / N1);
        let z_ppm_width = sw_ppm1;

        let sw_ppm2 = axes[1].spectral_width / axes[1].spectrometer_freq;
        let y_ppm_start = axes[1].center_ppm + (sw_ppm2 / 2.0);
        let y_ppm_step = - (sw_ppm2 / N2);
        let y_ppm_width = sw_ppm2;

        let sw_ppm3 = axes[2].spectral_width / axes[2].spectrometer_freq;
        let x_ppm_start = axes[2].center_ppm + (sw_ppm3 / 2.0);
        let x_ppm_step = - (sw_ppm3 / N3);
        let x_ppm_width = sw_ppm3;

        // Create N1 plane spectrum objects
        spectra_3d = [];
        for (let p = 0; p < N1; p++) {
            let s = new spectrum();
            s.n_direct = N3;
            s.n_indirect = N2;
            s.filename = `plane_${String(p + 1).padStart(3, '0')}`;
            s.raw_data = new Float32Array(N2 * N3);
            if (ncomponents === 2) {
                s.raw_data_ri = new Float32Array(N2 * N3);
            }

            s.x_ppm_start = x_ppm_start;
            s.x_ppm_step = x_ppm_step;
            s.x_ppm_width = x_ppm_width;
            s.x_ppm_ref = 0.0;
            s.frq1 = axes[2].spectrometer_freq;
            s.sw1 = axes[2].spectral_width;

            s.y_ppm_start = y_ppm_start;
            s.y_ppm_step = y_ppm_step;
            s.y_ppm_width = y_ppm_width;
            s.y_ppm_ref = 0.0;
            s.frq2 = axes[1].spectrometer_freq;
            s.sw2 = axes[1].spectral_width;

            s.z_ppm_start = z_ppm_start;
            s.z_ppm_step = z_ppm_step;
            s.z_ppm_width = z_ppm_width;
            s.z_ppm_ref = 0.0;
            s.frq3 = axes[0].spectrometer_freq;
            s.sw3 = axes[0].spectral_width;

            // Fill header (NMRPipe style header)
            s.header = new Float32Array(512);
            s.header[99] = N3;  // FDSIZE
            s.header[219] = N2; // FDSPECNUM
            s.header[15] = N1;  // FDF3SIZE

            s.header[24] = 2; // FDDIMORDER1 (direct)
            s.header[25] = 1; // FDDIMORDER2 (indirect1)
            s.header[26] = 3; // FDDIMORDER3 (indirect2)

            s.header[56] = (ncomponents === 2) ? 0 : 1; // FDF2QUADFLAG
            s.header[55] = 1; // FDF1QUADFLAG
            s.header[51] = 1; // FDF3QUADFLAG

            s.header[119] = axes[2].spectrometer_freq; // FDF2OBS
            s.header[100] = axes[2].spectral_width;    // FDF2SW
            s.header[66]  = axes[2].center_ppm;        // FDF2CAR
            s.header[101] = (x_ppm_start - x_ppm_width - x_ppm_step) * axes[2].spectrometer_freq; // FDF2ORIG

            s.header[218] = axes[1].spectrometer_freq; // FDF1OBS
            s.header[229] = axes[1].spectral_width;    // FDF1SW
            s.header[67]  = axes[1].center_ppm;        // FDF1CAR
            s.header[249] = (y_ppm_start - y_ppm_width - y_ppm_step) * axes[1].spectrometer_freq; // FDF1ORIG

            s.header[10]  = axes[0].spectrometer_freq; // FDF3OBS
            s.header[11]  = axes[0].spectral_width;    // FDF3SW
            s.header[68]  = axes[0].center_ppm;        // FDF3CAR
            s.header[12]  = (z_ppm_start - z_ppm_width - z_ppm_step) * axes[0].spectrometer_freq; // FDF3ORIG

            let headerUint8 = new Uint8Array(s.header.buffer, s.header.byteOffset, 2048);
            const setLabel = (offsetFloatIdx, labelStr) => {
                if (!labelStr) return;
                let byteOffset = offsetFloatIdx * 4;
                let bytes = new TextEncoder().encode(labelStr.slice(0, 8));
                headerUint8.set(bytes, byteOffset);
            };
            setLabel(16, axes[2].nucleus);
            setLabel(18, axes[1].nucleus);
            setLabel(20, axes[0].nucleus);

            spectra_3d.push(s);
        }

        // 3. Read tiled binary data blocks
        let data_byte_offset = 564;
        for (let b1 = 0; b1 < num_blocks_1; b1++) {
            for (let b2 = 0; b2 < num_blocks_2; b2++) {
                for (let b3 = 0; b3 < num_blocks_3; b3++) {

                    if (data_byte_offset + block_byte_size > buffer.byteLength) {
                        break;
                    }

                    for (let z = 0; z < B1; z++) {
                        let w1 = b1 * B1 + z;
                        if (w1 >= N1) continue;
                        let s = spectra_3d[w1];

                        for (let y = 0; y < B2; y++) {
                            let w2 = b2 * B2 + y;
                            if (w2 >= N2) continue;

                            for (let x = 0; x < B3; x++) {
                                let w3 = b3 * B3 + x;
                                if (w3 >= N3) continue;

                                let block_real_idx = ((z * B2 + y) * B3 + x) * ncomponents;
                                let float_pos = data_byte_offset + block_real_idx * 4;
                                let real_val = dataView.getFloat32(float_pos, false); // big endian

                                let idx_2d = w2 * N3 + w3;
                                s.raw_data[idx_2d] = real_val;

                                if (ncomponents === 2) {
                                    let imag_val = dataView.getFloat32(float_pos + 4, false);
                                    s.raw_data_ri[idx_2d] = imag_val;
                                }
                            }
                        }
                    }

                    data_byte_offset += block_byte_size;
                }
            }
        }

        // 4. Common processing for each plane
        for (let p = 0; p < N1; p++) {
            let msgElem = document.getElementById("webassembly_message");
            if (msgElem) {
                msgElem.innerText = "Processing plane " + (p + 1) + " of " + N1 + " from " + file.name + "...";
            }
            if (p % 2 === 0 || p === N1 - 1) {
                await new Promise(resolve => setTimeout(resolve, 0));
            }
            let s = spectra_3d[p];
            s.process_spectrum_common_task();

            s.levels = calculate_levels(s.noise_level, 1.4, 30);
            s.negative_levels = calculate_negative_levels(s.noise_level, 1.4, 30);
            s.spectrum_color = document.getElementById('color_exp_pos') ? document.getElementById('color_exp_pos').value : "#0000ff";
            s.spectrum_color_negative = document.getElementById('color_exp_neg') ? document.getElementById('color_exp_neg').value : "#00ff00";
            s.visible = true;
        }

        // Set nuclei
        window.last_fid_nuclei = {
            x: axes[2].nucleus,
            y: axes[1].nucleus,
            z: axes[0].nucleus
        };

        if (spectra_3d.length > 0) {
            let slider = document.getElementById('slice_slider');
            slider.max = spectra_3d.length - 1;
            slider.value = 0;
            document.getElementById('slice_control_area').style.display = 'block';
            document.getElementById('aux_buttons').style.display = 'block';
            document.getElementById('main_plot_area').style.display = 'flex';

            // Clear projection state for new dataset
            spectrum_proj = null; spectrum_proj_y = null; spectrum_proj_x = null;
            main_plot_proj = null; main_plot_proj_y = null; main_plot_proj_x = null;

            extract_nuclei_from_spectrum(spectra_3d[0]);
            // Initialize main plot with dimensions from the first slice
            init_main_plot(spectra_3d[0]);
            auto_configure_hn_cutoff_ui(spectra_3d[0]);

            update_global_noise_level();
            // Draw first slice
            draw_slice(0);

            if (document.getElementById('normal_direct_dim_auto_phase_3d') && document.getElementById('normal_direct_dim_auto_phase_3d').checked) {
                run_auto_phase_on_loaded_spectrum();
            }

            // Sync projection view if checked
            const projChecked = !!(document.getElementById('check_visualize_proj') && document.getElementById('check_visualize_proj').checked);
            if (projChecked) {
                toggle_visualize_proj(true);
            }

            // Check in JS if the resulting 3D spectrum has majority negative peaks and automatically flip if required
            if (is_spectra_3d_majority_negative()) {
                append_3d_log("[auto-phase] Notice: Resulting 3D spectrum has majority negative peaks. Automatically applying 180° phase flip...");
                flip_direct_phase_180();
            }
        }

        document.getElementById("webassembly_message").innerText = "";
    } catch (err) {
        console.error("Error loading Sparky 3D file", err);
        alert("Failed to read Sparky 3D file: " + err.message);
    } finally {
        set_loading_buttons_state(false);
    }
}

window.load_sparky_3d_file_impl = load_sparky_3d_file_impl;
window.load_sparky_3d_file = load_sparky_3d_file_impl;
window.read_sparky_3d_file = load_sparky_3d_file_impl;


async function load_ft3_file_impl(file) {
    set_loading_buttons_state(true);
    try {
        document.getElementById("webassembly_message").innerText = "Loading " + file.name + "...";

        // Reset state
        reset_3d_dataset_state();

        let headerBlob = file.slice(0, 2048);
        let headerBuffer;
        try {
            headerBuffer = await read_file_as_buffer(headerBlob);
        } catch (err) {
            console.error("Error reading file header " + file.name, err);
            return;
        }

        if (headerBuffer.byteLength < 2048) {
            alert("File is too small to be a valid .ft3 file.");
            return;
        }

        // Parse header to understand plane sizes
        let header = new Float32Array(headerBuffer, 0, 512);
        let n_direct = header[99];
        let n_indirect = header[219];
        let data_types = [header[55], header[56], header[51], header[54]];
        let dimorder1 = header[24];
        let dimorder2 = header[25];
        let datatype_direct = data_types[dimorder1 - 1];
        let datatype_indirect = data_types[dimorder2 - 1];

        let parts = 1;
        if (datatype_direct === 0) parts++;
        if (datatype_indirect === 0) parts++;
        if (datatype_direct === 0 && datatype_indirect === 0) parts++;

        let n_indirect_loops = n_indirect;
        if (datatype_direct === 0 && datatype_indirect === 0) n_indirect_loops /= 2;

        let plane_float_count = n_indirect_loops * n_direct * parts;
        let plane_byte_size = plane_float_count * 4;

        if (plane_byte_size <= 0) {
            alert("Could not derive plane size from .ft3 header.");
            return;
        }

        let total_data_bytes = file.size - 2048;

        // Prefer header-declared plane count when valid; fall back to payload-derived count.
        let header_plane_count = Math.round(header[15]); // FDF3SIZE
        let num_planes = (Number.isFinite(header_plane_count) && header_plane_count > 0)
            ? header_plane_count
            : Math.floor(total_data_bytes / plane_byte_size);

        if (!Number.isFinite(num_planes) || num_planes <= 0) {
            alert("Could not determine the number of planes from .ft3 file.");
            return;
        }

        // Some generated .ft3 files include an extra 2048-byte block before the first plane payload.
        // If detected, shift the data start so plane 0 maps to the real first XY slice.
        let data_start_offset = 2048;
        let residual_bytes = total_data_bytes - num_planes * plane_byte_size;
        if (residual_bytes === 2048) {
            data_start_offset += 2048;
            console.warn("Detected extra 2048-byte block before FT3 plane data; adjusting data start offset.");
        }

        document.getElementById("webassembly_message").innerText = "Reading " + file.name + "...";
        const masterBuffer = await read_file_as_buffer(file);
        window.master_3d_buffer = masterBuffer;

        let headerUint8 = new Uint8Array(masterBuffer, 0, 2048);
        let isRealOnly = (datatype_direct !== 0 && datatype_indirect !== 0);
        let s0 = null;

        for (let i = 0; i < num_planes; i++) {
            try {
                let start_offset = data_start_offset + i * plane_byte_size;
                if (start_offset + plane_byte_size > masterBuffer.byteLength) {
                    console.warn("Skipping incomplete FT3 plane " + i + ": offset " + start_offset + " exceeds buffer length " + masterBuffer.byteLength);
                    continue;
                }
                let plane_name = "plane_" + String(i + 1).padStart(3, '0');

                if (i === 0 || !isRealOnly || !s0) {
                    let plane_buffer = new ArrayBuffer(2048 + plane_byte_size);
                    let dst = new Uint8Array(plane_buffer);
                    dst.set(headerUint8, 0);
                    dst.set(new Uint8Array(masterBuffer, start_offset, plane_byte_size), 2048);

                    let s = new spectrum();
                    s.process_ft_file(plane_buffer, plane_name, -1);
                    if (isRealOnly) {
                        s.raw_data = new Float32Array(masterBuffer, start_offset, n_indirect_loops * n_direct);
                    }
                    s.levels = calculate_levels(s.noise_level, 1.5, 30);
                    s.negative_levels = calculate_negative_levels(s.noise_level, 1.5, 30);
                    s.spectrum_color = document.getElementById('color_exp_pos') ? document.getElementById('color_exp_pos').value : "#0000ff";
                    s.spectrum_color_negative = document.getElementById('color_exp_neg') ? document.getElementById('color_exp_neg').value : "#00ff00";
                    s.visible = true;

                    spectra_3d.push(s);
                    if (i === 0) s0 = s;
                } else {
                    let s = create_plane_spectrum_from_template(s0, masterBuffer, start_offset, plane_name, i);
                    spectra_3d.push(s);
                }
            } catch (err) {
                console.error("Error creating plane " + i, err);
            }
        }

        if (spectra_3d.length > 0) {
            let slider = document.getElementById('slice_slider');
            slider.max = spectra_3d.length - 1;
            slider.value = 0;
            document.getElementById('slice_control_area').style.display = 'block';
            document.getElementById('aux_buttons').style.display = 'block'; // Or hide if not needed
            document.getElementById('main_plot_area').style.display = 'flex';

            // Clear projection state for new dataset
            spectrum_proj = null; spectrum_proj_y = null; spectrum_proj_x = null;
            main_plot_proj = null; main_plot_proj_y = null; main_plot_proj_x = null;

            extract_nuclei_from_spectrum(spectra_3d[0]);
            // Initialize the main plot now that we have data dimensions from the first slice
            init_main_plot(spectra_3d[0]);
            auto_configure_hn_cutoff_ui(spectra_3d[0]);

            update_global_noise_level();
            // Draw first slice
            draw_slice(0);

            if (document.getElementById('normal_direct_dim_auto_phase_3d') && document.getElementById('normal_direct_dim_auto_phase_3d').checked) {
                run_auto_phase_on_loaded_spectrum();
            }

            // Sync projection view if checked
            const projChecked = !!(document.getElementById('check_visualize_proj') && document.getElementById('check_visualize_proj').checked);
            if (projChecked) {
                toggle_visualize_proj(true);
            }
        }

        document.getElementById("webassembly_message").innerText = "";
    } finally {
        set_loading_buttons_state(false);
    }
}

/**
 * Loads raw 3D file.
 * @returns {Promise<void>}
 */
async function load_raw_3d_file_impl(file) {
    set_loading_buttons_state(true);
    try {
        document.getElementById("webassembly_message").innerText = "Loading raw " + file.name + "...";

        // Reset state
        reset_3d_dataset_state();

        let buffer = await read_file_as_buffer(file);
        let floatData = new Float32Array(buffer);

        if (floatData.length < 3) {
            alert("File is too small to be a valid raw 3D file.");
            return;
        }

        // Parse header
        let n_direct = Math.round(floatData[0]);
        let n_indirect1 = Math.round(floatData[1]);
        let n_indirect2 = Math.round(floatData[2]);

        console.log(`Raw 3D dimensions: ${n_direct} x ${n_indirect1} x ${n_indirect2}`);

        // Payload starts after the 3-value header
        let payload = floatData.subarray(3);

        // Figure out if we have imaginary data (along direct dimension) by checking file size
        let n_total_real = n_indirect2 * n_indirect1 * n_direct;
        let n_total_real_imag = n_indirect2 * n_indirect1 * (2 * n_direct);

        let has_imaginary = (payload.length >= n_total_real_imag);
        let stride = has_imaginary ? 2 * n_direct : n_direct;

        console.log(`Payload length: ${payload.length}. Has imaginary: ${has_imaginary}`);

        for (let p = 0; p < n_indirect2; p++) {
            try {
                let msgElem = document.getElementById("webassembly_message");
                if (msgElem) {
                    msgElem.innerText = "Processing plane " + (p + 1) + " of " + n_indirect2 + " from " + file.name + "...";
                }
                if (p % 2 === 0 || p === n_indirect2 - 1) {
                    await new Promise(resolve => setTimeout(resolve, 0));
                }
                let s = new spectrum();
                s.n_direct = n_direct;
                s.n_indirect = n_indirect1;
                s.filename = `plane_${String(p).padStart(3, '0')}`;

                // Extract data for this plane
                // Payload layout: Plane-major, then Trace-major. 
                // Each trace: n_direct real values, followed by n_direct imaginary values (if present).
                let plane_raw_data = new Float32Array(n_indirect1 * n_direct);
                let plane_raw_data_ri = has_imaginary ? new Float32Array(n_indirect1 * n_direct) : null;
                let plane_offset = p * n_indirect1 * stride;

                for (let t = 0; t < n_indirect1; t++) {
                    let trace_offset = plane_offset + t * stride;
                    if (trace_offset + n_direct <= payload.length) {
                        let real_block = payload.subarray(trace_offset, trace_offset + n_direct);
                        plane_raw_data.set(real_block, t * n_direct);
                    }
                    if (has_imaginary && (trace_offset + 2 * n_direct <= payload.length)) {
                        let imag_block = payload.subarray(trace_offset + n_direct, trace_offset + 2 * n_direct);
                        plane_raw_data_ri.set(imag_block, t * n_direct);
                    }
                }

                s.raw_data = plane_raw_data;
                if (has_imaginary) {
                    s.raw_data_ri = plane_raw_data_ri;
                }

                // Use indices as PPM values
                s.x_ppm_start = 0;
                s.x_ppm_step = 1;
                s.y_ppm_start = 0;
                s.y_ppm_step = 1;
                s.z_ppm_start = 0;
                s.z_ppm_step = 1;

                // Fill placeholder header values
                s.header = new Float32Array(512);
                s.header[99] = n_direct;   // FDSIZE
                s.header[219] = n_indirect1; // FDSPECNUM
                s.header[15] = n_indirect2; // FDF3SIZE

                // Set data type: 0 for complex, 1 for real
                // header[56] is FDF2QUADFLAG (direct dimension)
                // header[55] is FDF1QUADFLAG (indirect dimension)
                s.header[56] = has_imaginary ? 0 : 1;
                s.header[55] = 1; // Assume real for indirect for now in raw format

                // Dimension orders
                s.header[24] = 2; // direct
                s.header[25] = 1; // indirect 1
                s.header[26] = 3; // indirect 2

                // Common spectrum processing (noise estimation, max/min, projections)
                s.process_spectrum_common_task();

                // Set visual defaults
                s.levels = calculate_levels(s.noise_level, 1.4, 30);
                s.negative_levels = calculate_negative_levels(s.noise_level, 1.4, 30);
                s.spectrum_color = document.getElementById('color_exp_pos') ? document.getElementById('color_exp_pos').value : "#0000ff";
                s.spectrum_color_negative = document.getElementById('color_exp_neg') ? document.getElementById('color_exp_neg').value : "#00ff00";
                s.visible = true;

                spectra_3d.push(s);
            } catch (err) {
                console.error("Error processing raw plane " + p, err);
            }
        }

        if (spectra_3d.length > 0) {
            let slider = document.getElementById('slice_slider');
            slider.max = spectra_3d.length - 1;
            slider.value = 0;
            document.getElementById('slice_control_area').style.display = 'block';
            document.getElementById('aux_buttons').style.display = 'block';
            document.getElementById('main_plot_area').style.display = 'flex';

            // Initialize the main plot with dimensions from the first slice
            init_main_plot(spectra_3d[0]);
            auto_configure_hn_cutoff_ui(spectra_3d[0]);

            update_global_noise_level();
            // Draw first slice
            draw_slice(0);

            if (document.getElementById('normal_direct_dim_auto_phase_3d') && document.getElementById('normal_direct_dim_auto_phase_3d').checked) {
                run_auto_phase_on_loaded_spectrum();
            }

            // Sync projection view if checked
            const projChecked = !!(document.getElementById('check_visualize_proj') && document.getElementById('check_visualize_proj').checked);
            if (projChecked) {
                toggle_visualize_proj(true);
            }
        }

        document.getElementById("webassembly_message").innerText = "";
    } finally {
        set_loading_buttons_state(false);
    }
}

/**
 * Loads files.
 * @returns {Promise<void>}
 */
async function load_files() {
    let fileInput = document.getElementById('userfile');
    let files = Array.from(fileInput.files);

    if (files.length === 0) {
        alert("Please select at least one .ft2 file.");
        return;
    }

    set_loading_buttons_state(true);
    try {
        document.getElementById("webassembly_message").innerText = "Loading and sorting " + files.length + " files...";

        // Reset state
        reset_3d_dataset_state();

        // Sort files alphabetically by name to ensure correct Z ordering
        files.sort((a, b) => a.name.localeCompare(b.name));

        // Process each file
        for (let i = 0; i < files.length; i++) {
            let file = files[i];
            try {
                let msgElem = document.getElementById("webassembly_message");
                if (msgElem) {
                    msgElem.innerText = "Loading plane " + (i + 1) + " of " + files.length + " (" + file.name + ")...";
                }
                let buffer = await read_file_as_buffer(file);
                let s = new spectrum();
                // process_ft_file(buffer, filename, origin)
                // origin usually -1 for experimental. We use i to track it temporarily or just arbitrary ID.
                s.process_ft_file(buffer, file.name, -1);

                // Set some defaults
                s.levels = calculate_levels(s.noise_level, 1.5, 30);
                s.negative_levels = calculate_negative_levels(s.noise_level, 1.5, 30);
                s.spectrum_color = document.getElementById('color_exp_pos') ? document.getElementById('color_exp_pos').value : "#0000ff";
                s.spectrum_color_negative = document.getElementById('color_exp_neg') ? document.getElementById('color_exp_neg').value : "#00ff00";
                s.visible = true;

                spectra_3d.push(s);
            } catch (err) {
                console.error("Error reading file " + file.name, err);
            }
        }

        if (spectra_3d.length > 0) {
            // Setup slider
            let slider = document.getElementById('slice_slider');
            slider.max = spectra_3d.length - 1;
            slider.value = 0;
            document.getElementById('slice_control_area').style.display = 'block';
            document.getElementById('aux_buttons').style.display = 'block'; // Or hide if not needed
            document.getElementById('main_plot_area').style.display = 'flex';

            extract_nuclei_from_spectrum(spectra_3d[0]);
            // Initialize the main plot now that we have data dimensions from the first slice
            init_main_plot(spectra_3d[0]);
            auto_configure_hn_cutoff_ui(spectra_3d[0]);

            update_global_noise_level();
            // Draw first slice
            draw_slice(0);

            // Trigger auto-phase if requested
            if (document.getElementById('normal_direct_dim_auto_phase_3d') && document.getElementById('normal_direct_dim_auto_phase_3d').checked) {
                run_auto_phase_on_loaded_spectrum();
            }

            // Sync projection view if checked
            const projChecked = !!(document.getElementById('check_visualize_proj') && document.getElementById('check_visualize_proj').checked);
            if (projChecked) {
                toggle_visualize_proj(true);
            }
        }

        document.getElementById("webassembly_message").innerText = "";
    } finally {
        set_loading_buttons_state(false);
    }
}

/**
 * Reads file as buffer.
 *
 * @param {any} file - File
 */
function read_file_as_buffer(file) {
    return new Promise((resolve, reject) => {
        let reader = new FileReader();
        reader.onload = (e) => resolve(e.target.result);
        reader.onerror = (e) => reject(e);
        reader.readAsArrayBuffer(file);
    });
}

/**
 * Calculates levels.
 *
 * @param {any} noise - Noise
 * @param {any} scale - Scale
 * @param {any} count - Count
 * @param {any} [multiplier_val] - Multiplier value Default is null.
 * @param {any} [scale_val] - Scale value Default is null.
 */
function calculate_levels(noise, scale, count, multiplier_val = null, scale_val = null) {
    let levels = [];
    let multiplier = 10.0;
    if (multiplier_val !== null) {
        multiplier = multiplier_val;
    } else {
        let multiplier_input = document.getElementById('contour_start_multiplier');
        if (multiplier_input) {
            multiplier = parseFloat(multiplier_input.value);
        }
    }
    let user_scale = scale;
    if (scale_val !== null) {
        user_scale = scale_val;
    } else {
        let scale_input = document.getElementById('contour_scale_factor');
        if (scale_input) {
            user_scale = parseFloat(scale_input.value);
        }
    }

    let current = noise * multiplier;
    for (let i = 0; i < count; i++) {
        levels.push(current);
        current *= user_scale;
    }
    return levels;
}

/**
 * Calculates negative levels.
 *
 * @param {any} noise - Noise
 * @param {any} scale - Scale
 * @param {any} count - Count
 * @param {any} [multiplier_val] - Multiplier value Default is null.
 * @param {any} [scale_val] - Scale value Default is null.
 */
function calculate_negative_levels(noise, scale, count, multiplier_val = null, scale_val = null) {
    let levels = calculate_levels(noise, scale, count, multiplier_val, scale_val);
    for (let i = 0; i < levels.length; i++) {
        levels[i] = -levels[i];
    }
    return levels;
}

/**
 * Updates global noise level.
 */
function update_global_noise_level() {
    if (!spectra_3d || spectra_3d.length === 0) return;
    let noise_levels = [];
    for (let s of spectra_3d) {
        if (s.noise_level) {
            noise_levels.push(s.noise_level);
        }
    }
    if (noise_levels.length === 0) return;
    const sorted = [...noise_levels].sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    global_3d_noise = sorted.length % 2 !== 0 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
    evaluate_global_noise_redefinition();
    update_contour_levels();
}

/**
 * Updates contour levels.
 */
function update_contour_levels() {
    let multiplier = parseFloat(document.getElementById('contour_start_multiplier').value);
    let scale = parseFloat(document.getElementById('contour_scale_factor').value);

    if (isNaN(multiplier) || isNaN(scale)) {
        alert("Please enter valid numbers for contour levels.");
        return;
    }

    let color_exp_pos = document.getElementById('color_exp_pos') ? document.getElementById('color_exp_pos').value : "#0000ff";
    let color_exp_neg = document.getElementById('color_exp_neg') ? document.getElementById('color_exp_neg').value : "#00ff00";
    let color_theo_pos = document.getElementById('color_theo_pos') ? document.getElementById('color_theo_pos').value : "#ff0000";
    let color_theo_neg = document.getElementById('color_theo_neg') ? document.getElementById('color_theo_neg').value : "#000000";

    lru_contour_slices = [];
    // Update all slices
    for (let s of spectra_3d) {
        s.spectrum_color = color_exp_pos;
        s.spectrum_color_negative = color_exp_neg;
        s.levels = calculate_levels(global_3d_noise, scale, 30);
        s.negative_levels = calculate_negative_levels(global_3d_noise, scale, 30);
        // Invalidate cache to force recalculation
        s.cached_contour_pos = null;
        s.cached_contour_neg = null;
    }

    if (theoretical_spectra_3d) {
        for (let s of theoretical_spectra_3d) {
            s.spectrum_color = color_theo_pos;
            s.spectrum_color_negative = color_theo_neg;
            s.levels = calculate_levels(global_3d_noise, scale, 30);
            s.negative_levels = calculate_negative_levels(global_3d_noise, scale, 30);
            s.cached_contour_pos = null;
            s.cached_contour_neg = null;
        }
    }

    // Also update orthogonal spectra
    if (spectrum_xz) {
        spectrum_xz.spectrum_color = color_exp_pos;
        spectrum_xz.spectrum_color_negative = color_exp_neg;
        spectrum_xz.levels = calculate_levels(global_3d_noise, scale, 30);
        spectrum_xz.negative_levels = calculate_negative_levels(global_3d_noise, scale, 30);
        spectrum_xz.cached_contour_pos = null;
        spectrum_xz.cached_contour_neg = null;
    }
    if (spectrum_yz) {
        spectrum_yz.spectrum_color = color_exp_pos;
        spectrum_yz.spectrum_color_negative = color_exp_neg;
        spectrum_yz.levels = calculate_levels(global_3d_noise, scale, 30);
        spectrum_yz.negative_levels = calculate_negative_levels(global_3d_noise, scale, 30);
        spectrum_yz.cached_contour_pos = null;
        spectrum_yz.cached_contour_neg = null;
    }
    if (theoretical_spectrum_xz) {
        theoretical_spectrum_xz.spectrum_color = color_theo_pos;
        theoretical_spectrum_xz.spectrum_color_negative = color_theo_neg;
        theoretical_spectrum_xz.levels = calculate_levels(global_3d_noise, scale, 30);
        theoretical_spectrum_xz.negative_levels = calculate_negative_levels(global_3d_noise, scale, 30);
        theoretical_spectrum_xz.cached_contour_pos = null;
        theoretical_spectrum_xz.cached_contour_neg = null;
    }
    if (theoretical_spectrum_yz) {
        theoretical_spectrum_yz.spectrum_color = color_theo_pos;
        theoretical_spectrum_yz.spectrum_color_negative = color_theo_neg;
        theoretical_spectrum_yz.levels = calculate_levels(global_3d_noise, scale, 30);
        theoretical_spectrum_yz.negative_levels = calculate_negative_levels(global_3d_noise, scale, 30);
        theoretical_spectrum_yz.cached_contour_pos = null;
        theoretical_spectrum_yz.cached_contour_neg = null;
    }

    if (spectrum_proj) {
        let p_multiplier = parseFloat(document.getElementById("proj_contour_start_multiplier").value) || 6.0;
        let p_scale = parseFloat(document.getElementById("proj_contour_scale_factor").value) || 1.4;
        spectrum_proj.spectrum_color = "#0000ff";
        spectrum_proj.spectrum_color_negative = "#0000ff";
        spectrum_proj.levels = calculate_levels(spectrum_proj.noise_level, p_scale, 30, p_multiplier, p_scale);
        spectrum_proj.negative_levels = calculate_negative_levels(spectrum_proj.noise_level, p_scale, 30, p_multiplier, p_scale);
        spectrum_proj.cached_contour_pos = null;
        spectrum_proj.cached_contour_neg = null;
        request_contour_calculation(spectrum_proj, 0, 0, "proj");
        request_contour_calculation(spectrum_proj, 0, 1, "proj");
    }

    if (spectrum_proj_y) {
        let p_multiplier = parseFloat(document.getElementById("proj_y_contour_start_multiplier").value) || 6.0;
        let p_scale = parseFloat(document.getElementById("proj_y_contour_scale_factor").value) || 1.4;
        spectrum_proj_y.spectrum_color = "#0000ff";
        spectrum_proj_y.spectrum_color_negative = "#0000ff";
        spectrum_proj_y.levels = calculate_levels(spectrum_proj_y.noise_level, p_scale, 30, p_multiplier, p_scale);
        spectrum_proj_y.negative_levels = calculate_negative_levels(spectrum_proj_y.noise_level, p_scale, 30, p_multiplier, p_scale);
        spectrum_proj_y.cached_contour_pos = null;
        spectrum_proj_y.cached_contour_neg = null;
        request_contour_calculation(spectrum_proj_y, 0, 0, "proj_y");
        request_contour_calculation(spectrum_proj_y, 0, 1, "proj_y");
    }

    if (spectrum_proj_x) {
        let p_multiplier = parseFloat(document.getElementById("proj_x_contour_start_multiplier").value) || 6.0;
        let p_scale = parseFloat(document.getElementById("proj_x_contour_scale_factor").value) || 1.4;
        spectrum_proj_x.spectrum_color = "#0000ff";
        spectrum_proj_x.spectrum_color_negative = "#0000ff";
        spectrum_proj_x.levels = calculate_levels(spectrum_proj_x.noise_level, p_scale, 30, p_multiplier, p_scale);
        spectrum_proj_x.negative_levels = calculate_negative_levels(spectrum_proj_x.noise_level, p_scale, 30, p_multiplier, p_scale);
        spectrum_proj_x.cached_contour_pos = null;
        spectrum_proj_x.cached_contour_neg = null;
        request_contour_calculation(spectrum_proj_x, 0, 0, "proj_x");
        request_contour_calculation(spectrum_proj_x, 0, 1, "proj_x");
    }

    if (theoretical_spectrum_proj) {
        let p_multiplier = parseFloat(document.getElementById("proj_contour_start_multiplier").value) || 6.0;
        let p_scale = parseFloat(document.getElementById("proj_contour_scale_factor").value) || 1.4;
        theoretical_spectrum_proj.spectrum_color = "#ff0000";
        theoretical_spectrum_proj.spectrum_color_negative = "#ff0000";
        theoretical_spectrum_proj.noise_level = spectrum_proj.noise_level;
        theoretical_spectrum_proj.levels = calculate_levels(theoretical_spectrum_proj.noise_level, p_scale, 30, p_multiplier, p_scale);
        theoretical_spectrum_proj.negative_levels = calculate_negative_levels(theoretical_spectrum_proj.noise_level, p_scale, 30, p_multiplier, p_scale);
        theoretical_spectrum_proj.cached_contour_pos = null;
        theoretical_spectrum_proj.cached_contour_neg = null;
        request_contour_calculation(theoretical_spectrum_proj, 0, 0, "proj_theo");
        request_contour_calculation(theoretical_spectrum_proj, 0, 1, "proj_theo");
    }

    if (theoretical_spectrum_proj_y) {
        let p_multiplier = parseFloat(document.getElementById("proj_y_contour_start_multiplier").value) || 6.0;
        let p_scale = parseFloat(document.getElementById("proj_y_contour_scale_factor").value) || 1.4;
        theoretical_spectrum_proj_y.spectrum_color = "#ff0000";
        theoretical_spectrum_proj_y.spectrum_color_negative = "#ff0000";
        theoretical_spectrum_proj_y.noise_level = spectrum_proj_y.noise_level;
        theoretical_spectrum_proj_y.levels = calculate_levels(theoretical_spectrum_proj_y.noise_level, p_scale, 30, p_multiplier, p_scale);
        theoretical_spectrum_proj_y.negative_levels = calculate_negative_levels(theoretical_spectrum_proj_y.noise_level, p_scale, 30, p_multiplier, p_scale);
        theoretical_spectrum_proj_y.cached_contour_pos = null;
        theoretical_spectrum_proj_y.cached_contour_neg = null;
        request_contour_calculation(theoretical_spectrum_proj_y, 0, 0, "proj_y_theo");
        request_contour_calculation(theoretical_spectrum_proj_y, 0, 1, "proj_y_theo");
    }

    if (theoretical_spectrum_proj_x) {
        let p_multiplier = parseFloat(document.getElementById("proj_x_contour_start_multiplier").value) || 6.0;
        let p_scale = parseFloat(document.getElementById("proj_x_contour_scale_factor").value) || 1.4;
        theoretical_spectrum_proj_x.spectrum_color = "#ff0000";
        theoretical_spectrum_proj_x.spectrum_color_negative = "#ff0000";
        theoretical_spectrum_proj_x.noise_level = spectrum_proj_x.noise_level;
        theoretical_spectrum_proj_x.levels = calculate_levels(theoretical_spectrum_proj_x.noise_level, p_scale, 30, p_multiplier, p_scale);
        theoretical_spectrum_proj_x.negative_levels = calculate_negative_levels(theoretical_spectrum_proj_x.noise_level, p_scale, 30, p_multiplier, p_scale);
        theoretical_spectrum_proj_x.cached_contour_pos = null;
        theoretical_spectrum_proj_x.cached_contour_neg = null;
        request_contour_calculation(theoretical_spectrum_proj_x, 0, 0, "proj_x_theo");
        request_contour_calculation(theoretical_spectrum_proj_x, 0, 1, "proj_x_theo");
    }

    // Refresh views
    if (current_slice_index >= 0) {
        draw_slice(current_slice_index);
    }
    refresh_xz_view();
    refresh_yz_view();
}

function redraw_peak_symbols() {
    if (current_slice_index >= 0) {
        draw_slice(current_slice_index);
    }
    refresh_xz_view();
    refresh_yz_view();
}


// Helper to get element size
function get_content_size(id) {
    let cs = document.getElementById(id);
    let width = cs.clientWidth;
    let height = cs.clientHeight;
    return { width: width, height: height };
}

// Global Zoom Functions
function resetzoom() {
    if (main_plot && main_plot.xscale_orig && main_plot.yscale_orig) {
        main_plot.resetzoom(main_plot.xscale_orig, main_plot.yscale_orig);
    }
}

/**
 * Pops zoom.
 */
function popzoom() {
    if (main_plot) {
        main_plot.popzoom();
    }
}

function set_view_center_ppm_3d() {
    if (!spectra_3d || spectra_3d.length === 0 || !main_plot || !main_plot_xz || !main_plot_yz) {
        alert("Load a 3D spectrum before setting the view center.");
        return;
    }

    const input = document.getElementById("view_center_ppm");
    const parts = input.value.trim().split(/\s+/);
    const number_pattern = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;
    const values = parts.map(Number);
    if (parts.length !== 3 || parts.some(part => !number_pattern.test(part)) ||
        values.some(value => !Number.isFinite(value))) {
        alert("Enter three finite ppm values for X Y Z, separated by spaces.");
        return;
    }

    main_plot.pan_to_center_ppm("x", values[0]);
    main_plot.pan_to_center_ppm("y", values[1]);
    main_plot_xz.pan_to_center_ppm("y", values[2]);
    update_3d_crosshairs(true);
}

/**
 * Initializes main plot.
 *
 * @param {any} first_spectrum - First spectrum
 */
function init_main_plot(first_spectrum) {
    let cr = get_content_size("vis_parent");

    // Ensure SVG and Canvas are sized correctly in the DOM
    document.getElementById("visualization").setAttribute("width", cr.width);
    document.getElementById("visualization").setAttribute("height", cr.height);

    // We will resize canvas1 later after calculating margins
    // document.getElementById("canvas1").setAttribute("width", cr.width);
    // document.getElementById("canvas1").setAttribute("height", cr.height);

    let plot_font_size = 24;
    let margins = get_3d_plot_margins(plot_font_size);
    let plot_margin_left = margins.left;
    let plot_margin_bottom = margins.bottom;
    let plot_margin_top = margins.top;
    let plot_margin_right = margins.right;

    // Correctly size and position the WebGL canvas to align with the SVG plot area (inner margins)
    let plot_width = Math.max(0, cr.width - plot_margin_left - plot_margin_right);
    let plot_height = Math.max(0, cr.height - plot_margin_top - plot_margin_bottom);

    let canvas_el = document.getElementById("canvas1");
    canvas_el.style.position = "absolute";
    canvas_el.style.left = plot_margin_left + "px";
    canvas_el.style.top = plot_margin_top + "px";
    canvas_el.setAttribute("width", plot_width);
    canvas_el.setAttribute("height", plot_height);

    // Prepare Plot Parameters
    // Check Y-Axis direction. Standard NMR Y-axis (F1) is often High->Low (Top->Bottom).
    // plotit maps domain[0] -> range[0] (Bottom), domain[1] -> range[1] (Top).
    // If y_step is negative, yscale is [High, Low]. 
    // High -> Bottom. Low -> Top. This is inverted for standard NMR.
    // We want High->Top. So we need yscale to be [Low, High].



    let y_start = first_spectrum.y_ppm_start;
    let y_step = first_spectrum.y_ppm_step;

    let input = {
        WIDTH: cr.width,
        HEIGHT: cr.height,
        MARGINS: margins,
        fontsize: plot_font_size,

        // X-Axis: High->Left is standard.
        // If step < 0, xscale is [High, Low].
        // range is [Left, Right].
        // High->Left. This is CORRECT. Keep X as is.
        x_ppm_start: first_spectrum.x_ppm_start,
        x_ppm_step: first_spectrum.x_ppm_step,
        n_direct: first_spectrum.n_direct,

        // Y-Axis: Adjusted
        y_ppm_start: y_start,
        y_ppm_step: y_step,
        n_indirect: first_spectrum.n_indirect,

        drawto: "#visualization",
        drawto_legend: "none",
        drawto_peak: "#visualization",
        drawto_contour: "canvas1",
        drawto_infor: "infor",
        size: [cr.width, cr.height],
        PointData: [],
        inter_window_channel: null,
        tooldiv: tooldiv,
        on_sync_views: sync_3d_views,
        b_show_cross_section: false
    };

    main_plot = new plotit(input);

    // Store original scales for resetzoom
    main_plot.xscale_orig = main_plot.xscale;
    main_plot.yscale_orig = main_plot.yscale;

    // Initial draw to setup SVG axes
    main_plot.draw();

    // Draw fixed center crosshairs
    if (typeof main_plot.draw_center_lines === 'function') {
        main_plot.draw_center_lines();
    }

    // Disable cross-line peak picking; right-click centers the view on the clicked location
    main_plot.cross_line_pause_flag = false;
    if (typeof main_plot.enable_right_click_center === 'function') {
        main_plot.enable_right_click_center(true);
    } else if (typeof main_plot.allow_right_click === 'function') {
        main_plot.allow_right_click(false);
    }

    // Initialize Orthogonal Plots
    init_ortho_plots(first_spectrum);

    update_all_plot_axis_labels();
    update_3d_spectrum_info();
    if (typeof update_all_secondary_axes === 'function') {
        update_all_secondary_axes();
    }
}




/**
 * Requests contour calculation.
 *
 * @param {any} spectrum - Spectrum
 * @param {any} index - Index
 * @param {any} sign - Sign
 * @param {string} [spectrum_type] - Spectrum type Default is "full".
 */
function request_contour_calculation(spectrum, index, sign, spectrum_type = "full") {
    // Mimic the message structure expected by contour.js
    // contour.js reads: e.data.spectrum.levels, etc.

    let spec_data = {
        levels: (sign === 0) ? spectrum.levels : spectrum.negative_levels,
        n_direct: spectrum.n_direct,
        n_indirect: spectrum.n_indirect,
        contour_sign: sign,
        spectrum_type: spectrum_type,
        spectrum_index: index, // Use actual slice index
        spectrum_origin: -1
    };

    // Needs response_value (raw data)
    // contour.js expects: e.data.response_value

    my_contour_worker.postMessage({
        response_value: spectrum.raw_data,
        spectrum: spec_data
    });
}


/**
 * Float32s concat.
 *
 * @param {any} first - First
 * @param {any} second - Second
 */
function Float32Concat(first, second) {
    var firstLength = first.length,
        result = new Float32Array(firstLength + second.length);
    result.set(first);
    result.set(second, firstLength);
    return result;
}

/**
 * Refreshes current view.
 *
 * @param {any} spectrum_in - Spectrum in
 */
function refresh_current_view(spectrum_in) {
    if (!main_plot) return;

    let s = spectrum_in || hsqc_spectra[0];
    if (!s) return;

    // console.log("refresh_current_view drawing slice:", current_slice_index, "filename:", s.filename);
    // console.log("Has cached pos?", !!s.cached_contour_pos);

    // Prepare arrays for set_data
    // We construct arrays of length 1 (experimental) or 2 (experimental + theoretical)

    let spectra_list = [s];

    // Check for theoretical
    if (theoretical_spectra_3d && theoretical_spectra_3d.length > current_slice_index) {
        let st = theoretical_spectra_3d[current_slice_index];
        if (st && st.cached_contour_pos) {
            spectra_list.push(st);
        }
    }

    // Check for 2D HSQC (1H-15N) overlay on xy plane
    let hsqc_xy = get_hsqc_overlay_for_plot('x', 'y');
    if (hsqc_xy && hsqc_xy.cached_contour_pos) {
        spectra_list.push(hsqc_xy);
    }

    let points_pos_list = [];
    let len_pos_list = [];
    let poly_pos_list = [];
    let points_neg_list = [];
    let len_neg_list = [];
    let poly_neg_list = [];
    let color_pos_list = [];
    let color_neg_list = [];
    let lbs_pos_list = [];
    let lbs_neg_list = [];
    let start_pos_list = [];
    let start_neg_list = [];
    let spectral_info_list = [];
    let spectral_order_list = [];

    let total_points = 0;

    for (let i = 0; i < spectra_list.length; i++) {
        let spec = spectra_list[i];

        let p_pos = spec.cached_contour_pos ? spec.cached_contour_pos.points : new Float32Array([]);
        if (!(p_pos instanceof Float32Array)) p_pos = new Float32Array(p_pos);

        let p_neg = spec.cached_contour_neg ? spec.cached_contour_neg.points : new Float32Array([]);
        if (!(p_neg instanceof Float32Array)) p_neg = new Float32Array(p_neg);

        points_pos_list.push(p_pos);
        points_neg_list.push(p_neg);

        len_pos_list.push(spec.cached_contour_pos ? spec.cached_contour_pos.levels_length : []);
        poly_pos_list.push(spec.cached_contour_pos ? spec.cached_contour_pos.polygon_length : []);

        len_neg_list.push(spec.cached_contour_neg ? spec.cached_contour_neg.levels_length : []);
        poly_neg_list.push(spec.cached_contour_neg ? spec.cached_contour_neg.polygon_length : []);

        color_pos_list.push(hexToRgb(spec.spectrum_color));
        color_neg_list.push(spec.spectrum_color_negative ? hexToRgb(spec.spectrum_color_negative) : [0, 0, 0, 1]);

        lbs_pos_list.push(0);
        lbs_neg_list.push(0);

        start_pos_list.push(total_points);
        total_points += p_pos.length;
        start_neg_list.push(total_points);
        total_points += p_neg.length;

        spectral_info_list.push({
            x_ppm_start: spec.x_ppm_start,
            x_ppm_step: spec.x_ppm_step,
            y_ppm_start: spec.y_ppm_start,
            y_ppm_step: spec.y_ppm_step,
            x_ppm_ref: 0,
            y_ppm_ref: 0
        });

        spectral_order_list.push(i);
    }

    // Concatenate all points
    let combined_points = new Float32Array(total_points);
    let offset = 0;
    for (let i = 0; i < spectra_list.length; i++) {
        combined_points.set(points_pos_list[i], offset);
        offset += points_pos_list[i].length;
        combined_points.set(points_neg_list[i], offset);
        offset += points_neg_list[i].length;
    }

    // Set the data (draw 2D HSQC overlay underneath 3D spectra)
    spectral_order_list = build_overlay_spectral_order(spectra_list);
    if (typeof main_plot.set_spectra === 'function') {
        main_plot.set_spectra(spectra_list);
    }
    main_plot.spectral_order = spectral_order_list;
    main_plot.contour_plot.spectral_order = spectral_order_list;

    main_plot.contour_plot.set_data(
        spectral_info_list,
        combined_points,
        start_pos_list,
        poly_pos_list,
        len_pos_list,
        color_pos_list,
        lbs_pos_list,
        start_neg_list,
        poly_neg_list,
        len_neg_list,
        color_neg_list,
        lbs_neg_list
    );

    // Explicitly sync camera to ensuring initial view is correct (Fixes "Zoom Once" issue)
    let x_dom = main_plot.xRange.domain();
    let y_dom = main_plot.yRange.domain();
    main_plot.contour_plot.setCamera_ppm(x_dom[0], x_dom[1], y_dom[0], y_dom[1]);

    // Redraw only the WebGL scene
    if (main_plot.contour_plot.gl) {
        main_plot.contour_plot.gl.clear(main_plot.contour_plot.gl.COLOR_BUFFER_BIT);
    }
    main_plot.contour_plot.drawScene();
}

/**
 * Updates x/y domains, axes, and WebGL camera on a target plot without triggering sync callbacks.
 *
 * @param {object} target_plot - Target plotit instance
 * @param {Array<number>|null} x_domain - Optional [min, max] X domain in ppm
 * @param {Array<number>|null} y_domain - Optional [min, max] Y domain in ppm
 */
function sync_plot_xy_domain(target_plot, x_domain, y_domain) {
    if (!target_plot || !target_plot.xRange || !target_plot.yRange) return;
    if (Array.isArray(x_domain) && x_domain.length === 2) {
        target_plot.xscale = [x_domain[0], x_domain[1]];
        target_plot.xRange.domain(target_plot.xscale);
    }
    if (Array.isArray(y_domain) && y_domain.length === 2) {
        target_plot.yscale = [y_domain[0], y_domain[1]];
        target_plot.yRange.domain(target_plot.yscale);
    }
    target_plot.reset_axis();
    if (target_plot.$xAxis_svg && target_plot.xAxis) {
        target_plot.$xAxis_svg.call(target_plot.xAxis);
    }
    if (target_plot.$yAxis_svg && target_plot.yAxis) {
        target_plot.$yAxis_svg.call(target_plot.yAxis);
    }
    if (target_plot.contour_plot) {
        let x_dom = target_plot.xRange.domain();
        let y_dom = target_plot.yRange.domain();
        target_plot.contour_plot.setCamera_ppm(x_dom[0], x_dom[1], y_dom[0], y_dom[1]);
        target_plot.contour_plot.drawScene();
    }
}

/**
 * Sync XZ and YZ sliders AND axes to the main XY plot
 */
function sync_sliders_to_center(is_end = true) {
    if (!main_plot || !spectra_3d || spectra_3d.length === 0) return;

    let s = spectra_3d[0]; // Reference spectrum for PPM calculations

    // Get current view domain (what's visible after zoom/pan)
    let x_domain = main_plot.xRange.domain();
    let y_domain = main_plot.yRange.domain();

    // Calculate center PPM coordinates
    let center_x_ppm = (x_domain[0] + x_domain[1]) / 2;
    let center_y_ppm = (y_domain[0] + y_domain[1]) / 2;

    // Convert PPM to indices
    let new_x_index = Math.round((center_x_ppm - s.x_ppm_start) / s.x_ppm_step);
    let new_y_index = Math.round((center_y_ppm - s.y_ppm_start) / s.y_ppm_step);

    // Clamp to valid range
    new_x_index = Math.max(0, Math.min(s.n_direct - 1, new_x_index));
    new_y_index = Math.max(0, Math.min(s.n_indirect - 1, new_y_index));

    // Update sliders and labels if indices changed
    let sl_xz = document.getElementById("slider_xz");
    let val_xz = document.getElementById("val_xz");
    if (sl_xz && new_y_index !== current_y_index) {
        if (is_end) {
            current_y_index = new_y_index;
            sl_xz.value = current_y_index;
            let ppm_y = s.y_ppm_start + (current_y_index * s.y_ppm_step);
            val_xz.innerText = (current_y_index + 1) + "/" + s.n_indirect + " (" + ppm_y.toFixed(3) + " ppm)";
            refresh_xz_view();
        } else {
            sl_xz.value = new_y_index;
            let ppm_y = s.y_ppm_start + (new_y_index * s.y_ppm_step);
            val_xz.innerText = (new_y_index + 1) + "/" + s.n_indirect + " (" + ppm_y.toFixed(3) + " ppm)";
        }
    }

    let sl_yz = document.getElementById("slider_yz");
    let val_yz = document.getElementById("val_yz");
    if (sl_yz && new_x_index !== current_x_index) {
        if (is_end) {
            current_x_index = new_x_index;
            sl_yz.value = current_x_index;
            let ppm_x = s.x_ppm_start + (current_x_index * s.x_ppm_step);
            val_yz.innerText = (current_x_index + 1) + "/" + s.n_direct + " (" + ppm_x.toFixed(3) + " ppm)";
            refresh_yz_view();
        } else {
            sl_yz.value = new_x_index;
            let ppm_x = s.x_ppm_start + (new_x_index * s.x_ppm_step);
            val_yz.innerText = (new_x_index + 1) + "/" + s.n_direct + " (" + ppm_x.toFixed(3) + " ppm)";
        }
    }

    // Sync axes: XZ plot X-axis matches XY plot X-axis (Direct)
    if (main_plot_xz) {
        main_plot_xz.xscale = [x_domain[0], x_domain[1]];
        main_plot_xz.xRange.domain(main_plot_xz.xscale);
        main_plot_xz.reset_axis();

        // Force axis redraw by explicitly calling axis generator
        if (main_plot_xz.$xAxis_svg) {
            main_plot_xz.$xAxis_svg.call(main_plot_xz.xAxis);
        }

        // Update WebGL camera if contour plot exists
        if (main_plot_xz.contour_plot) {
            let y_dom_xz = main_plot_xz.yRange.domain();
            main_plot_xz.contour_plot.setCamera_ppm(
                main_plot_xz.xscale[0], main_plot_xz.xscale[1],
                y_dom_xz[0], y_dom_xz[1]
            );
            main_plot_xz.contour_plot.drawScene();
        }
    }

    // Sync axes: YZ plot Y-axis matches XY plot Y-axis (Indirect)
    if (main_plot_yz) {
        main_plot_yz.yscale = [y_domain[0], y_domain[1]];
        main_plot_yz.yRange.domain(main_plot_yz.yscale);
        main_plot_yz.reset_axis();

        // Update WebGL camera if contour plot exists
        if (main_plot_yz.contour_plot) {
            let x_dom_yz = main_plot_yz.xRange.domain();
            main_plot_yz.contour_plot.setCamera_ppm(
                x_dom_yz[0], x_dom_yz[1],
                main_plot_yz.yscale[0], main_plot_yz.yscale[1]
            );
            main_plot_yz.contour_plot.drawScene();
        }
    }

    // Sync projection plots sharing X and/or Y axes
    if (main_plot_proj) {
        sync_plot_xy_domain(main_plot_proj, x_domain, y_domain);
    }
    if (main_plot_proj_y) {
        let z_dom = (main_plot_xz && main_plot_xz.yRange) ? main_plot_xz.yRange.domain() : null;
        sync_plot_xy_domain(main_plot_proj_y, x_domain, z_dom);
    }
    if (main_plot_proj_x) {
        let z_dom = (main_plot_yz && main_plot_yz.xRange) ? main_plot_yz.xRange.domain() : null;
        sync_plot_xy_domain(main_plot_proj_x, y_domain, z_dom);
    }

    update_3d_crosshairs();
}

/**
 * Sync main XY and YZ plots when XZ plot is zoomed/panned
 */
function sync_from_xz_plot(is_end = true) {
    if (!main_plot_xz || !main_plot || !main_plot_yz || !spectra_3d || spectra_3d.length === 0) return;

    let x_domain = main_plot_xz.xRange.domain(); // X-axis (Direct)
    let y_domain = main_plot_xz.yRange.domain(); // Y-axis (Z)

    // Sync main plot X-axis (Direct)
    main_plot.xscale = [x_domain[0], x_domain[1]];
    main_plot.xRange.domain(main_plot.xscale);
    main_plot.reset_axis();

    if (main_plot.contour_plot) {
        let y_dom = main_plot.yRange.domain();
        main_plot.contour_plot.setCamera_ppm(main_plot.xscale[0], main_plot.xscale[1], y_dom[0], y_dom[1]);
        main_plot.contour_plot.drawScene();
    }
    if (main_plot.x_cross_section_plot) {
        main_plot.x_cross_section_plot.zoom_x(main_plot.xscale);
    }

    // Sync YZ plot X-axis (Z) - Matches XZ plot Y-axis (Z)
    main_plot_yz.xscale = [y_domain[0], y_domain[1]];
    main_plot_yz.xRange.domain(main_plot_yz.xscale);
    main_plot_yz.reset_axis();

    // YZ Y-axis (Indirect) remains unchanged as XZ doesn't show Indirect dimension

    if (main_plot_yz.contour_plot) {
        main_plot_yz.contour_plot.setCamera_ppm(
            main_plot_yz.xscale[0], main_plot_yz.xscale[1],
            main_plot_yz.yscale[0], main_plot_yz.yscale[1]
        );
        main_plot_yz.contour_plot.drawScene();
    }

    let s = spectra_3d[0];

    // Update Z slider based on center of Z range (which is Y-axis of XZ plot)
    let center_z_ppm = (y_domain[0] + y_domain[1]) / 2;
    let new_z_index = Math.round((center_z_ppm - s.z_ppm_start) / s.z_ppm_step);
    new_z_index = Math.max(0, Math.min(spectra_3d.length - 1, new_z_index));

    if (new_z_index !== current_slice_index) {
        if (is_end) {
            draw_slice(new_z_index, false); // false prevents zoom snapping loop
        } else {
            let sl_xy = document.getElementById("slice_slider");
            let val_xy = document.getElementById("slice_info");
            if (sl_xy) sl_xy.value = new_z_index;
            if (val_xy) {
                let ppm_z = s.z_ppm_start + (new_z_index * s.z_ppm_step);
                val_xy.innerText = (new_z_index + 1) + "/" + spectra_3d.length + " (" + ppm_z.toFixed(3) + " ppm)";
            }
        }
    }

    // Update X slider (which syncs to Main Plot's X)
    let center_x_ppm = (x_domain[0] + x_domain[1]) / 2;
    let new_x_index = Math.round((center_x_ppm - s.x_ppm_start) / s.x_ppm_step);
    new_x_index = Math.max(0, Math.min(s.n_direct - 1, new_x_index));

    let sl_yz = document.getElementById("slider_yz");
    let val_yz = document.getElementById("val_yz");
    if (sl_yz && new_x_index !== current_x_index) {
        if (is_end) {
            current_x_index = new_x_index;
            sl_yz.value = current_x_index;
            let ppm_x = s.x_ppm_start + (current_x_index * s.x_ppm_step);
            val_yz.innerText = (current_x_index + 1) + "/" + s.n_direct + " (" + ppm_x.toFixed(3) + " ppm)";
            refresh_yz_view();
        } else {
            sl_yz.value = new_x_index;
            let ppm_x = s.x_ppm_start + (new_x_index * s.x_ppm_step);
            val_yz.innerText = (new_x_index + 1) + "/" + s.n_direct + " (" + ppm_x.toFixed(3) + " ppm)";
        }
    }

    // Sync projection plots sharing X and/or Z axes
    if (main_plot_proj_y) {
        sync_plot_xy_domain(main_plot_proj_y, x_domain, y_domain);
    }
    if (main_plot_proj) {
        let y_dom_xy = (main_plot && main_plot.yRange) ? main_plot.yRange.domain() : null;
        sync_plot_xy_domain(main_plot_proj, x_domain, y_dom_xy);
    }
    if (main_plot_proj_x) {
        let y_dom_xy = (main_plot && main_plot.yRange) ? main_plot.yRange.domain() : null;
        sync_plot_xy_domain(main_plot_proj_x, y_dom_xy, y_domain);
    }

    update_3d_crosshairs();
}

/**
 * Sync main XY and XZ plots when YZ plot is zoomed/panned
 */
function sync_from_yz_plot(is_end = true) {
    if (!main_plot_yz || !main_plot || !main_plot_xz || !spectra_3d || spectra_3d.length === 0) return;

    let x_domain = main_plot_yz.xRange.domain(); // X-axis (Z)
    let y_domain = main_plot_yz.yRange.domain(); // Y-axis (Indirect)

    // Sync main plot Y-axis (Indirect)
    main_plot.yscale = [y_domain[0], y_domain[1]];
    main_plot.yRange.domain(main_plot.yscale);
    main_plot.reset_axis();

    if (main_plot.contour_plot) {
        let x_dom = main_plot.xRange.domain();
        main_plot.contour_plot.setCamera_ppm(x_dom[0], x_dom[1], main_plot.yscale[0], main_plot.yscale[1]);
        main_plot.contour_plot.drawScene();
    }
    if (main_plot.y_cross_section_plot) {
        main_plot.y_cross_section_plot.zoom_y(main_plot.yscale);
    }

    // Sync XZ plot Y-axis (Z) - Matches YZ plot X-axis (Z)
    main_plot_xz.yscale = [x_domain[0], x_domain[1]];
    main_plot_xz.yRange.domain(main_plot_xz.yscale);

    // XZ X-axis (Direct) remains unchanged as YZ doesn't show Direct dimension

    main_plot_xz.reset_axis();

    if (main_plot_xz.contour_plot) {
        main_plot_xz.contour_plot.setCamera_ppm(
            main_plot_xz.xscale[0], main_plot_xz.xscale[1],
            main_plot_xz.yscale[0], main_plot_xz.yscale[1]
        );
        main_plot_xz.contour_plot.drawScene();
    }

    let s = spectra_3d[0];

    // Update Z slider based on center of Z range (which is X-axis of YZ plot)
    let center_z_ppm = (x_domain[0] + x_domain[1]) / 2;
    let new_z_index = Math.round((center_z_ppm - s.z_ppm_start) / s.z_ppm_step);
    new_z_index = Math.max(0, Math.min(spectra_3d.length - 1, new_z_index));

    if (new_z_index !== current_slice_index) {
        if (is_end) {
            draw_slice(new_z_index, false); // false prevents zoom snapping loop
        } else {
            let sl_xy = document.getElementById("slice_slider");
            let val_xy = document.getElementById("slice_info");
            if (sl_xy) sl_xy.value = new_z_index;
            if (val_xy) {
                let ppm_z = s.z_ppm_start + (new_z_index * s.z_ppm_step);
                val_xy.innerText = (new_z_index + 1) + "/" + spectra_3d.length + " (" + ppm_z.toFixed(3) + " ppm)";
            }
        }
    }

    // Update Y slider (which syncs to Main Plot's Y)
    let center_y_ppm = (y_domain[0] + y_domain[1]) / 2;
    let new_y_index = Math.round((center_y_ppm - s.y_ppm_start) / s.y_ppm_step);
    new_y_index = Math.max(0, Math.min(s.n_indirect - 1, new_y_index));

    let sl_xz = document.getElementById("slider_xz");
    let val_xz = document.getElementById("val_xz");
    if (sl_xz && new_y_index !== current_y_index) {
        if (is_end) {
            current_y_index = new_y_index;
            sl_xz.value = current_y_index;
            let ppm_y = s.y_ppm_start + (current_y_index * s.y_ppm_step);
            val_xz.innerText = (current_y_index + 1) + "/" + s.n_indirect + " (" + ppm_y.toFixed(3) + " ppm)";
            refresh_xz_view();
        } else {
            sl_xz.value = new_y_index;
            let ppm_y = s.y_ppm_start + (new_y_index * s.y_ppm_step);
            val_xz.innerText = (new_y_index + 1) + "/" + s.n_indirect + " (" + ppm_y.toFixed(3) + " ppm)";
        }
    }

    // Sync projection plots sharing Y and/or Z axes
    if (main_plot_proj) {
        let x_dom_xy = (main_plot && main_plot.xRange) ? main_plot.xRange.domain() : null;
        sync_plot_xy_domain(main_plot_proj, x_dom_xy, y_domain);
    }
    if (main_plot_proj_y) {
        let x_dom_xz = (main_plot_xz && main_plot_xz.xRange) ? main_plot_xz.xRange.domain() : null;
        sync_plot_xy_domain(main_plot_proj_y, x_dom_xz, x_domain);
    }
    if (main_plot_proj_x) {
        sync_plot_xy_domain(main_plot_proj_x, y_domain, x_domain);
    }

    update_3d_crosshairs();
}

/**
 * Initializes orthogonal plots.
 *
 * @param {any} s - S
 */
function init_ortho_plots(s) {
    if (!s) return;

    // Initialize current Slice indices to center if not set
    if (current_y_index === -1) current_y_index = Math.floor(s.n_indirect / 2);
    if (current_x_index === -1) current_x_index = Math.floor(s.n_direct / 2);

    // XZ Slider (Controls Y-slice, Indirect Dimension)
    let sl_xz = document.getElementById("slider_xz");
    let val_xz = document.getElementById("val_xz");
    if (sl_xz) {
        sl_xz.min = 0;
        sl_xz.max = s.n_indirect - 1;
        sl_xz.step = 1;
        sl_xz.value = current_y_index;

        // Initial Label
        let ppm_y = s.y_ppm_start + (current_y_index * s.y_ppm_step);
        val_xz.innerText = (current_y_index + 1) + "/" + s.n_indirect + " (" + ppm_y.toFixed(3) + " ppm)";

        sl_xz.oninput = function () {
            current_y_index = parseInt(this.value);
            let ppm = s.y_ppm_start + (current_y_index * s.y_ppm_step);
            val_xz.innerText = (current_y_index + 1) + "/" + s.n_indirect + " (" + ppm.toFixed(3) + " ppm)";
            update_3d_crosshairs();
            refresh_xz_view();

            // Pan connected views to center on Y slice
            if (main_plot) main_plot.pan_to_center_ppm('y', ppm);
            if (main_plot_yz) main_plot_yz.pan_to_center_ppm('y', ppm);
        };
    }

    // YZ Slider (Controls X-slice, Direct Dimension)
    let sl_yz = document.getElementById("slider_yz");
    let val_yz = document.getElementById("val_yz");
    if (sl_yz) {
        sl_yz.min = 0;
        sl_yz.max = s.n_direct - 1;
        sl_yz.step = 1;
        sl_yz.value = current_x_index;

        // Initial Label
        let ppm_x = s.x_ppm_start + (current_x_index * s.x_ppm_step);
        val_yz.innerText = (current_x_index + 1) + "/" + s.n_direct + " (" + ppm_x.toFixed(3) + " ppm)";

        sl_yz.oninput = function () {
            current_x_index = parseInt(this.value);
            let ppm = s.x_ppm_start + (current_x_index * s.x_ppm_step);
            val_yz.innerText = (current_x_index + 1) + "/" + s.n_direct + " (" + ppm.toFixed(3) + " ppm)";
            update_3d_crosshairs();
            refresh_yz_view();

            // Pan connected views to center on X slice
            if (main_plot) main_plot.pan_to_center_ppm('x', ppm);
            if (main_plot_xz) main_plot_xz.pan_to_center_ppm('x', ppm);
        };
    }


    let plot_font_size = 24;
    let margins = get_3d_plot_margins(plot_font_size);
    let plot_margin_left = margins.left;
    let plot_margin_bottom = margins.bottom;
    let plot_margin_top = margins.top;
    let plot_margin_right = margins.right;

    // Create Plot objects if not exist
    if (!main_plot_xz) {
        let parent = document.getElementById("vis_parent_xz");
        let cr = parent.getBoundingClientRect();

        let plot_width = Math.max(0, cr.width - plot_margin_left - plot_margin_right);
        let plot_height = Math.max(0, cr.height - plot_margin_top - plot_margin_bottom);

        let cvs = document.getElementById("canvas_xz");
        let svg = document.getElementById("visualization_xz");

        // Correctly position canvas
        if (cvs) {
            cvs.style.position = "absolute";
            cvs.style.left = plot_margin_left + "px";
            cvs.style.top = plot_margin_top + "px";
            cvs.setAttribute("width", plot_width);
            cvs.setAttribute("height", plot_height);
        }

        if (svg) { svg.setAttribute("width", cr.width); svg.setAttribute("height", cr.height); }

        let input_xz = {
            WIDTH: cr.width,
            HEIGHT: cr.height,
            MARGINS: margins,
            fontsize: plot_font_size,
            x_ppm_start: s.x_ppm_start,      // Placeholder, updated in refresh
            x_ppm_step: s.x_ppm_step,
            y_ppm_start: s.z_ppm_start,
            y_ppm_step: s.z_ppm_step,
            n_direct: s.n_direct,
            n_indirect: spectra_3d.length,
            drawto: "#visualization_xz",
            drawto_contour: "canvas_xz",
            drawto_infor: "infor_xz",
            size: [cr.width, cr.height],
            tooldiv: tooldiv,
            on_sync_views: sync_3d_views,
            b_show_cross_section: false
        };
        main_plot_xz = new plotit(input_xz);
        main_plot_xz.draw();

        // Draw fixed center crosshairs
        if (typeof main_plot_xz.draw_center_lines === 'function') {
            main_plot_xz.draw_center_lines();
        }

        // Disable interactive behaviors
        main_plot_xz.cross_line_pause_flag = false;
        if (typeof main_plot_xz.enable_right_click_center === 'function') {
            main_plot_xz.enable_right_click_center(true);
        } else if (typeof main_plot_xz.allow_right_click === 'function') {
            main_plot_xz.allow_right_click(false);
        }
    }

    if (!main_plot_yz) {
        let parent = document.getElementById("vis_parent_yz");
        let cr = parent.getBoundingClientRect();

        let plot_width = Math.max(0, cr.width - plot_margin_left - plot_margin_right);
        let plot_height = Math.max(0, cr.height - plot_margin_top - plot_margin_bottom);

        let cvs = document.getElementById("canvas_yz");
        let svg = document.getElementById("visualization_yz");

        // Correctly position canvas
        if (cvs) {
            cvs.style.position = "absolute";
            cvs.style.left = plot_margin_left + "px";
            cvs.style.top = plot_margin_top + "px";
            cvs.setAttribute("width", plot_width);
            cvs.setAttribute("height", plot_height);
        }

        if (svg) { svg.setAttribute("width", cr.width); svg.setAttribute("height", cr.height); }

        let input_yz = {
            WIDTH: cr.width,
            HEIGHT: cr.height,
            MARGINS: margins,
            fontsize: plot_font_size,
            x_ppm_start: s.z_ppm_start,
            x_ppm_step: s.z_ppm_step,
            y_ppm_start: s.y_ppm_start,
            y_ppm_step: s.y_ppm_step,
            n_direct: spectra_3d.length,
            n_indirect: s.n_indirect,
            drawto: "#visualization_yz",
            drawto_contour: "canvas_yz",
            drawto_infor: "infor_yz",
            size: [cr.width, cr.height],
            tooldiv: tooldiv,
            on_sync_views: sync_3d_views,
            b_show_cross_section: false
        };
        main_plot_yz = new plotit(input_yz);
        main_plot_yz.draw();

        // Draw fixed center crosshairs
        if (typeof main_plot_yz.draw_center_lines === 'function') {
            main_plot_yz.draw_center_lines();
        }

        // Disable interactive behaviors
        main_plot_yz.cross_line_pause_flag = false;
        if (typeof main_plot_yz.enable_right_click_center === 'function') {
            main_plot_yz.enable_right_click_center(true);
        } else if (typeof main_plot_yz.allow_right_click === 'function') {
            main_plot_yz.allow_right_click(false);
        }
    }

    // Sync axes from main plot to orthogonal plots
    if (main_plot && main_plot_xz && main_plot_yz) {
        // Sync X-axis: XY → XZ
        let x_domain = main_plot.xRange.domain();
        main_plot_xz.xscale = [x_domain[0], x_domain[1]];
        main_plot_xz.xRange.domain(main_plot_xz.xscale);
        main_plot_xz.reset_axis();

        // Sync Y-axis: XY → YZ
        let y_domain = main_plot.yRange.domain();
        main_plot_yz.yscale = [y_domain[0], y_domain[1]];
        main_plot_yz.yRange.domain(main_plot_yz.yscale);
        main_plot_yz.reset_axis();
    }

    refresh_xz_view();
    refresh_yz_view();
    if (typeof update_all_secondary_axes === 'function') {
        update_all_secondary_axes();
    }
}

/**
 * Refreshes XZ view.
 * This function also construct spectrum_xz from spectra_3d if it is null.
 */
function refresh_xz_view() {
    if (!main_plot_xz || spectra_3d.length === 0) return;

    // Generate XZ Spectrum at current_y_index
    // Direct Dim: Original X (0 to n_direct)
    // Indirect Dim: Z slices (0 to spectra_3d.length) -- Treating Z as Indirect ("Y" of this plot)

    let base_spec = spectra_3d[0]; // Assume all have same params for X

    // Create/reuse a synthetic spectrum object to reduce allocation churn.
    let spec = spectrum_xz || new spectrum();
    spec.n_direct = base_spec.n_direct;
    spec.n_indirect = spectra_3d.length;
    spec.x_ppm_start = base_spec.x_ppm_start;
    spec.x_ppm_step = base_spec.x_ppm_step;
    // For Z axis (Y of this plot), use Z PPM params
    spec.y_ppm_start = base_spec.z_ppm_start;
    spec.y_ppm_step = base_spec.z_ppm_step;

    spec.levels = base_spec.levels;
    spec.negative_levels = base_spec.negative_levels;
    spec.noise_level = base_spec.noise_level;
    spec.spectrum_color = base_spec.spectrum_color;
    spec.spectrum_color_negative = base_spec.spectrum_color_negative;

    // Extract Data
    // We need row 'current_y_index' from each slice
    let sz = spectra_3d.length;
    let nx = base_spec.n_direct;
    let raw = (spec.raw_data && spec.raw_data.length === (sz * nx))
        ? spec.raw_data
        : new Float32Array(sz * nx);

    for (let z = 0; z < sz; z++) {
        let slice = spectra_3d[z];
        // Valid check
        if (slice.raw_data && slice.raw_data.length > 0) {
            let start = current_y_index * nx;
            let end = start + nx;
            let row = slice.raw_data.subarray(start, end);
            raw.set(row, z * nx);
        }
    }
    spec.raw_data = raw;

    request_orthogonal_contour(spec, 0, "xz");
    request_orthogonal_contour(spec, 1, "xz");

    spectrum_xz = spec;

    // Handle Theoretical
    if (theoretical_spectra_3d && theoretical_spectra_3d.length > 0) {
        let base_spec_theo = theoretical_spectra_3d[0];
        let spec_theo = theoretical_spectrum_xz || new spectrum();
        spec_theo.n_direct = base_spec_theo.n_direct;
        spec_theo.n_indirect = theoretical_spectra_3d.length;
        spec_theo.x_ppm_start = base_spec_theo.x_ppm_start;
        spec_theo.x_ppm_step = base_spec_theo.x_ppm_step;
        spec_theo.y_ppm_start = base_spec_theo.z_ppm_start;
        spec_theo.y_ppm_step = base_spec_theo.z_ppm_step;

        spec_theo.levels = base_spec_theo.levels;
        spec_theo.negative_levels = base_spec_theo.negative_levels;
        spec_theo.noise_level = base_spec_theo.noise_level;
        spec_theo.spectrum_color = base_spec_theo.spectrum_color;
        spec_theo.spectrum_color_negative = base_spec_theo.spectrum_color_negative;

        let sz = theoretical_spectra_3d.length;
        let nx = base_spec_theo.n_direct;
        let raw_theo = (spec_theo.raw_data && spec_theo.raw_data.length === (sz * nx))
            ? spec_theo.raw_data
            : new Float32Array(sz * nx);

        for (let z = 0; z < sz; z++) {
            let slice = theoretical_spectra_3d[z];
            if (slice.raw_data && slice.raw_data.length > 0) {
                let start = current_y_index * nx;
                let end = start + nx;
                let row = slice.raw_data.subarray(start, end);
                raw_theo.set(row, z * nx);
            }
        }
        spec_theo.raw_data = raw_theo;
        theoretical_spectrum_xz = spec_theo;

        request_orthogonal_contour(spec_theo, 0, "xz_theo");
        request_orthogonal_contour(spec_theo, 1, "xz_theo");
    }

    if (main_plot_xz) {
        main_plot_xz.local_spectra = [spec];
        if (theoretical_spectrum_xz) main_plot_xz.local_spectra.push(theoretical_spectrum_xz);

        // Visualize Theoretical Peaks on XZ Plot
        // XZ Plot:
        // Horizontal (X-axis): Direct Dimension (X)
        // Vertical (Y-axis): Z Dimension
        // Slice Dimension: Indirect Dimension (Y) -> current_y_index
        if (show_peak_symbols && typeof theoretical_peaks_data !== 'undefined' && theoretical_peaks_data.length > 0) {
            let visible_peaks_xz = [];
            let current_slice_y = current_y_index;
            let s = spectra_3d[0];

            for (let p of theoretical_peaks_data) {
                // Depth check (Y dimension)
                let diff = p.y - current_slice_y;
                let abs_diff = Math.abs(diff);
                let width = p.fwhh_y; // Y_FWHH

                if (abs_diff <= width) {
                    let symbol_type = 'circle';
                    let fill_flag = true;

                    if (abs_diff <= 1.0) {
                        symbol_type = 'square';
                        fill_flag = false;
                    } else if (diff < 0) {
                        // Behind slice
                        symbol_type = 'circle';
                        fill_flag = true;
                    } else {
                        // In front of slice (diff > 0)
                        symbol_type = 'cross';
                        fill_flag = false;
                    }

                    let symbol_color = document.getElementById('color_peak_symbol') ? document.getElementById('color_peak_symbol').value : 'cyan';
                    // Map coordinates for XZ plot
                    // X-axis: X PPM
                    // Y-axis: Z PPM
                    visible_peaks_xz.push({
                        x: p.x_ppm !== undefined ? p.x_ppm : (s.x_ppm_start + p.x * s.x_ppm_step),
                        y: p.z_ppm !== undefined ? p.z_ppm : (s.z_ppm_start + p.z * s.z_ppm_step),
                        symbol: symbol_type,
                        color: symbol_color,
                        size: (symbol_type === 'square') ? 6 : 5,
                        fill: fill_flag
                    });
                }
            }
            main_plot_xz.add_extra_peaks(visible_peaks_xz);
        } else {
            if (main_plot_xz) {
                main_plot_xz.add_extra_peaks([]);
            }
        }

        if (typeof partition_bounds_data !== "undefined" && partition_bounds_data !== null) {
            let x0 = s.x_ppm_start + partition_bounds_data.x[0] * s.x_ppm_step;
            let x1 = s.x_ppm_start + partition_bounds_data.x[1] * s.x_ppm_step;
            let z0 = s.z_ppm_start + partition_bounds_data.z[0] * s.z_ppm_step;
            let z1 = s.z_ppm_start + partition_bounds_data.z[1] * s.z_ppm_step;

            if (current_slice_y >= partition_bounds_data.y[0] && current_slice_y <= partition_bounds_data.y[1]) {
                // X-axis is X PPM, Y-axis is Z PPM
                main_plot_xz.draw_bounding_box(x0, x1, z0, z1, 'red');
            } else {
                main_plot_xz.draw_bounding_box();
            }
        } else {
            if (main_plot_xz.draw_bounding_box) main_plot_xz.draw_bounding_box();
        }
    }
}

/**
 * Refreshes YZ view.
 * This function also construct spectrum_yz from spectra_3d if it is null.
 */
function refresh_yz_view() {
    if (!main_plot_yz || spectra_3d.length === 0) return;

    // Generate YZ Spectrum at current_x_index
    // Direct Dim: Z slices (0 to spectra_3d.length) -- Treating Z as Direct ("X" of this plot?)
    // Indirect Dim: Original Y (0 to n_indirect)

    let base_spec = spectra_3d[0];

    // Create/reuse a synthetic spectrum object to reduce allocation churn.
    let spec = spectrum_yz || new spectrum();
    spec.n_direct = spectra_3d.length; // Z is X axis
    spec.n_indirect = base_spec.n_indirect;

    // For Z axis (X of this plot), use Z PPM params
    spec.x_ppm_start = base_spec.z_ppm_start;
    spec.x_ppm_step = base_spec.z_ppm_step;

    spec.y_ppm_start = base_spec.y_ppm_start;
    spec.y_ppm_step = base_spec.y_ppm_step;

    spec.levels = base_spec.levels;
    spec.negative_levels = base_spec.negative_levels;
    spec.spectrum_color = base_spec.spectrum_color;
    spec.spectrum_color_negative = base_spec.spectrum_color_negative;

    let sz = spectra_3d.length;
    let nx = base_spec.n_direct; // Original X dim size
    let ny = base_spec.n_indirect;

    let raw = (spec.raw_data && spec.raw_data.length === (sz * ny))
        ? spec.raw_data
        : new Float32Array(sz * ny); // Width=sz, Height=ny

    // For each row Y (0..ny)
    //   For each col Z (0..sz)
    //      val = spectra_3d[z].raw_data[y*nx + current_x_index]

    for (let y = 0; y < ny; y++) {
        for (let z = 0; z < sz; z++) {
            let slice = spectra_3d[z];
            let val = 0;
            if (slice.raw_data && slice.raw_data.length > 0) {
                val = slice.raw_data[y * nx + current_x_index];
            }
            raw[y * sz + z] = val;
        }
    }
    spec.raw_data = raw;

    request_orthogonal_contour(spec, 0, "yz");
    request_orthogonal_contour(spec, 1, "yz");

    spectrum_yz = spec;

    // Handle Theoretical
    if (theoretical_spectra_3d && theoretical_spectra_3d.length > 0) {
        let base_spec_theo = theoretical_spectra_3d[0];

        let spec_theo = theoretical_spectrum_yz || new spectrum();
        spec_theo.n_direct = theoretical_spectra_3d.length;
        spec_theo.n_indirect = base_spec_theo.n_indirect;
        spec_theo.x_ppm_start = base_spec_theo.z_ppm_start;
        spec_theo.x_ppm_step = base_spec_theo.z_ppm_step;
        spec_theo.y_ppm_start = base_spec_theo.y_ppm_start;
        spec_theo.y_ppm_step = base_spec_theo.y_ppm_step;

        spec_theo.levels = base_spec_theo.levels;
        spec_theo.negative_levels = base_spec_theo.negative_levels;
        spec_theo.spectrum_color = base_spec_theo.spectrum_color;
        spec_theo.spectrum_color_negative = base_spec_theo.spectrum_color_negative;

        let sz = theoretical_spectra_3d.length;
        let nx = base_spec_theo.n_direct;
        let ny = base_spec_theo.n_indirect;

        let raw_theo = (spec_theo.raw_data && spec_theo.raw_data.length === (sz * ny))
            ? spec_theo.raw_data
            : new Float32Array(sz * ny);

        for (let y = 0; y < ny; y++) {
            for (let z = 0; z < sz; z++) {
                let slice = theoretical_spectra_3d[z];
                let val = 0;
                if (slice.raw_data && slice.raw_data.length > 0) {
                    val = slice.raw_data[y * nx + current_x_index];
                }
                raw_theo[y * sz + z] = val;
            }
        }
        spec_theo.raw_data = raw_theo;
        theoretical_spectrum_yz = spec_theo;

        request_orthogonal_contour(spec_theo, 0, "yz_theo");
        request_orthogonal_contour(spec_theo, 1, "yz_theo");
    }

    if (main_plot_yz) {
        main_plot_yz.local_spectra = [spec];
        if (theoretical_spectrum_yz) main_plot_yz.local_spectra.push(theoretical_spectrum_yz);

        // Visualize Theoretical Peaks on YZ Plot
        // YZ Plot:
        // Horizontal (X-axis): Z Dimension
        // Vertical (Y-axis): Indirect Dimension (Y)
        // Slice Dimension: Direct Dimension (X) -> current_x_index
        if (show_peak_symbols && typeof theoretical_peaks_data !== 'undefined' && theoretical_peaks_data.length > 0) {
            let visible_peaks_yz = [];
            let current_slice_x = current_x_index;
            let s = spectra_3d[0];

            for (let p of theoretical_peaks_data) {
                // Depth check (X dimension)
                let diff = p.x - current_slice_x;
                let abs_diff = Math.abs(diff);
                let width = p.fwhh_x; // X_FWHH

                if (abs_diff <= width) {
                    let symbol_type = 'circle';
                    let fill_flag = true;

                    if (abs_diff <= 1.0) {
                        symbol_type = 'square';
                        fill_flag = false;
                    } else if (diff < 0) {
                        // Behind slice
                        symbol_type = 'circle';
                        fill_flag = true;
                    } else {
                        // In front of slice
                        symbol_type = 'cross';
                        fill_flag = false;
                    }

                    let symbol_color = document.getElementById('color_peak_symbol') ? document.getElementById('color_peak_symbol').value : 'cyan';
                    // Map coordinates for YZ plot
                    // X-axis: Z PPM
                    // Y-axis: Y PPM
                    visible_peaks_yz.push({
                        x: p.z_ppm !== undefined ? p.z_ppm : (s.z_ppm_start + p.z * s.z_ppm_step),
                        y: p.y_ppm !== undefined ? p.y_ppm : (s.y_ppm_start + p.y * s.y_ppm_step),
                        symbol: symbol_type,
                        color: symbol_color,
                        size: (symbol_type === 'square') ? 6 : 5,
                        fill: fill_flag
                    });
                }
            }
            main_plot_yz.add_extra_peaks(visible_peaks_yz);
        } else {
            if (main_plot_yz) {
                main_plot_yz.add_extra_peaks([]);
            }
        }

        if (typeof partition_bounds_data !== "undefined" && partition_bounds_data !== null) {
            let z0 = s.z_ppm_start + partition_bounds_data.z[0] * s.z_ppm_step;
            let z1 = s.z_ppm_start + partition_bounds_data.z[1] * s.z_ppm_step;
            let y0 = s.y_ppm_start + partition_bounds_data.y[0] * s.y_ppm_step;
            let y1 = s.y_ppm_start + partition_bounds_data.y[1] * s.y_ppm_step;

            if (current_slice_x >= partition_bounds_data.x[0] && current_slice_x <= partition_bounds_data.x[1]) {
                // X-axis is Z PPM, Y-axis is Y PPM
                main_plot_yz.draw_bounding_box(z0, z1, y0, y1, 'red');
            } else {
                main_plot_yz.draw_bounding_box();
            }
        } else {
            if (main_plot_yz.draw_bounding_box) main_plot_yz.draw_bounding_box();
        }
    }
}

/**
 * Refreshes orthogonal plot.
 *
 * @param {any} type - Type
 */
function refresh_ortho_plot(type) {
    let plot = (type === "xz") ? main_plot_xz : main_plot_yz;
    let spec = (type === "xz") ? spectrum_xz : spectrum_yz;

    if (!plot || !spec) return;

    // Enable Interactions if not already
    if (!plot.has_ortho_interactions) {
        plot.setup_axis_pan();
        plot.setup_axis_wheel();
        plot.has_ortho_interactions = true;
    }

    // Update Scales and Axes
    let x_end = spec.x_ppm_start + spec.n_direct * spec.x_ppm_step;
    let y_end = spec.y_ppm_start + spec.n_indirect * spec.y_ppm_step;

    // Only reset to full range if plot is being initialized for the first time
    // Otherwise preserve the current zoom/pan state
    if (!plot.contour_plot) {
        plot.xscale = [spec.x_ppm_start, x_end];
        plot.yscale = [spec.y_ppm_start, y_end];
    }

    // Initialize Draw to setup scales and axes if needed
    if (!plot.contour_plot) {
        let canvas_id = (type === "xz") ? "canvas_xz" : "canvas_yz";
        plot.contour_plot = new webgl_contour_plot(canvas_id);

        // Ensure domains are set on the d3 scales before drawing axes
        plot.xRange.domain(plot.xscale);
        plot.yRange.domain(plot.yscale);

        plot.draw(); // Draws axes
    } else {
        // Plot already exists - preserve current zoom/pan state
        // Don't reset xscale/yscale here
    }

    let points_pos_list = [];
    let len_pos_list = [];
    let poly_pos_list = [];
    let points_neg_list = [];
    let len_neg_list = [];
    let poly_neg_list = [];
    let color_pos_list = [];
    let color_neg_list = [];
    let lbs_pos_list = [];
    let lbs_neg_list = [];
    let start_pos_list = [];
    let start_neg_list = [];
    let spectral_info_list = [];
    let spectral_order_list = [];

    let spectra_list = [spec];
    if (type === "xz" && theoretical_spectrum_xz) spectra_list.push(theoretical_spectrum_xz);
    if (type === "yz" && theoretical_spectrum_yz) spectra_list.push(theoretical_spectrum_yz);
    let hsqc_ortho = (type === "xz") ? get_hsqc_overlay_for_plot('x', 'z') : get_hsqc_overlay_for_plot('z', 'y');
    if (hsqc_ortho && hsqc_ortho.cached_contour_pos) {
        spectra_list.push(hsqc_ortho);
    }

    let total_points = 0;

    for (let i = 0; i < spectra_list.length; i++) {
        let s = spectra_list[i];

        // Ensure cached contours exist (might be loading)
        // If loading, just render empty for now on this refreshed cycle?
        // Or if base experimental is missing, we return earlier.

        let p_pos = s.cached_contour_pos ? s.cached_contour_pos.points : new Float32Array([]);
        if (!(p_pos instanceof Float32Array)) p_pos = new Float32Array(p_pos);

        let p_neg = s.cached_contour_neg ? s.cached_contour_neg.points : new Float32Array([]);
        if (!(p_neg instanceof Float32Array)) p_neg = new Float32Array(p_neg);

        points_pos_list.push(p_pos);
        points_neg_list.push(p_neg);

        len_pos_list.push(s.cached_contour_pos ? s.cached_contour_pos.levels_length : []);
        poly_pos_list.push(s.cached_contour_pos ? s.cached_contour_pos.polygon_length : []);

        len_neg_list.push(s.cached_contour_neg ? s.cached_contour_neg.levels_length : []);
        poly_neg_list.push(s.cached_contour_neg ? s.cached_contour_neg.polygon_length : []);

        color_pos_list.push(hexToRgb(s.spectrum_color));
        color_neg_list.push(s.spectrum_color_negative ? hexToRgb(s.spectrum_color_negative) : [0, 0, 0, 1]);

        lbs_pos_list.push(0);
        lbs_neg_list.push(0);

        start_pos_list.push(total_points);
        total_points += p_pos.length;
        start_neg_list.push(total_points);
        total_points += p_neg.length;

        spectral_info_list.push({
            x_ppm_start: s.x_ppm_start,
            x_ppm_step: s.x_ppm_step,
            y_ppm_start: s.y_ppm_start,
            y_ppm_step: s.y_ppm_step,
            x_ppm_ref: 0,
            y_ppm_ref: 0
        });

        spectral_order_list.push(i);
    }

    // Concatenate all points
    let combined_points = new Float32Array(total_points);
    let offset = 0;
    for (let i = 0; i < spectra_list.length; i++) {
        combined_points.set(points_pos_list[i], offset);
        offset += points_pos_list[i].length;
        combined_points.set(points_neg_list[i], offset);
        offset += points_neg_list[i].length;
    }

    spectral_order_list = build_overlay_spectral_order(spectra_list);
    if (typeof plot.set_spectra === 'function') {
        plot.set_spectra(spectra_list);
    }
    plot.spectral_order = spectral_order_list;
    plot.contour_plot.spectral_order = spectral_order_list;

    plot.contour_plot.set_data(
        spectral_info_list,
        combined_points,
        start_pos_list,
        poly_pos_list,
        len_pos_list,
        color_pos_list,
        lbs_pos_list,
        start_neg_list,
        poly_neg_list,
        len_neg_list,
        color_neg_list,
        lbs_neg_list
    );

    // Sync Camera
    let x_dom = plot.xRange.domain();
    let y_dom = plot.yRange.domain();
    plot.contour_plot.setCamera_ppm(x_dom[0], x_dom[1], y_dom[0], y_dom[1]);
    plot.contour_plot.drawScene();
}

/**
 * Clamps index 3D.
 *
 * @param {any} value - Value
 * @param {any} maxExclusive - Max exclusive
 */
function clamp_index_3d(value, maxExclusive) {
    if (!Number.isFinite(value) || maxExclusive <= 0) {
        return 0;
    }
    return Math.max(0, Math.min(maxExclusive - 1, Math.round(value)));
}

/**
 * Gets crosshair center PPM 3D.
 */
function get_crosshair_center_ppm_3d() {
    if (!spectra_3d || spectra_3d.length === 0) {
        return null;
    }

    let s = spectra_3d[0];
    let ppm_x;
    let ppm_y;
    let ppm_z;

    if (main_plot && main_plot.xRange && main_plot.yRange) {
        let x_domain = main_plot.xRange.domain();
        let y_domain = main_plot.yRange.domain();
        ppm_x = (x_domain[0] + x_domain[1]) / 2;
        ppm_y = (y_domain[0] + y_domain[1]) / 2;
    } else {
        ppm_x = s.x_ppm_start + (current_x_index * s.x_ppm_step);
        ppm_y = s.y_ppm_start + (current_y_index * s.y_ppm_step);
    }

    if (main_plot_xz && main_plot_xz.yRange) {
        let z_domain = main_plot_xz.yRange.domain();
        ppm_z = (z_domain[0] + z_domain[1]) / 2;
    } else if (main_plot_yz && main_plot_yz.xRange) {
        let z_domain = main_plot_yz.xRange.domain();
        ppm_z = (z_domain[0] + z_domain[1]) / 2;
    } else {
        ppm_z = s.z_ppm_start + (current_slice_index * s.z_ppm_step);
    }

    return {
        ppm_x: ppm_x,
        ppm_y: ppm_y,
        ppm_z: ppm_z
    };
}

/**
 * Gets trace domain 3D.
 *
 * @param {any} dim - Dimension
 * @param {any} s0 - S0
 */
function get_trace_domain_3d(dim, s0) {
    if (!s0) {
        return [0, 1];
    }

    if (dim === 'x') {
        return [s0.x_ppm_start, s0.x_ppm_start + (s0.n_direct - 1) * s0.x_ppm_step];
    }
    if (dim === 'y') {
        return [s0.y_ppm_start, s0.y_ppm_start + (s0.n_indirect - 1) * s0.y_ppm_step];
    }
    return [s0.z_ppm_start, s0.z_ppm_start + (spectra_3d.length - 1) * s0.z_ppm_step];
}


/**
 * Extracts trace 3D.
 *
 * @param {any} dim - Dimension
 * @param {any} xIndex - X index
 * @param {any} yIndex - Y index
 * @param {any} zIndex - Z index
 * @param {any} s0 - S0
 */
function extract_trace_3d(dim, xIndex, yIndex, zIndex, s0, spectra_source_list) {
    let source_list = spectra_source_list || spectra_3d;
    let points = [];
    if (!s0 || !source_list || source_list.length === 0) {
        return points;
    }

    const nx = s0.n_direct;
    const ny = s0.n_indirect;
    const nz = source_list.length;

    if (dim === 'z') {
        for (let z = 0; z < nz; z++) {
            let slice = source_list[z];
            let val = 0;
            if (slice && slice.raw_data) {
                val = slice.raw_data[yIndex * nx + xIndex] || 0;
            }
            points.push({ ppm: s0.z_ppm_start + z * s0.z_ppm_step, value: val });
        }
        return points;
    }

    let slice = source_list[zIndex];
    if (!slice || !slice.raw_data) {
        return points;
    }

    if (dim === 'y') {
        for (let y = 0; y < ny; y++) {
            points.push({
                ppm: s0.y_ppm_start + y * s0.y_ppm_step,
                value: slice.raw_data[y * nx + xIndex] || 0
            });
        }
        return points;
    }

    if (dim === 'x') {
        let has_ri = source_list.every(s => s.raw_data_ri && s.raw_data_ri.length > 0);
        let p0_rad = trace_x_ph0 * Math.PI / 180.0;
        let p1_rad = trace_x_ph1 * Math.PI / 180.0;
        let pivot_idx = trace_x_pivot !== null ? Math.round((trace_x_pivot - s0.x_ppm_start) / s0.x_ppm_step) : 0;

        for (let x = 0; x < nx; x++) {
            let re = slice.raw_data[yIndex * nx + x] || 0;
            let val = re;

            if (has_ri) {
                let im = slice.raw_data_ri[yIndex * nx + x] || 0;
                let phase_rad;
                if (trace_x_pivot === null) {
                    phase_rad = p0_rad;
                } else {
                    phase_rad = p0_rad + p1_rad * (x - pivot_idx) / nx;
                }
                val = re * Math.cos(phase_rad) - im * Math.sin(phase_rad);
            }

            points.push({
                ppm: s0.x_ppm_start + x * s0.x_ppm_step,
                value: val
            });
        }
    }
    return points;
}

/**
 * Clears 1d trace SVG.
 *
 * @param {any} svgId - SVG id
 */
function clear_1d_trace_svg(svgId) {
    const svgEl = document.getElementById(svgId);
    if (!svgEl) {
        return;
    }
    d3.select(svgEl).selectAll('*').remove();
}

const VERT_TRACE_BOX_IDS = [
    'vert_trace_box_xy',
    'vert_trace_box_xz',
    'vert_trace_box_yz',
    'vert_trace_box_proj',
    'vert_trace_box_proj_y',
    'vert_trace_box_proj_x'
];

const VERT_TRACE_SVG_IDS = [
    'vert_trace_svg_xy',
    'vert_trace_svg_xz',
    'vert_trace_svg_yz',
    'vert_trace_svg_proj',
    'vert_trace_svg_proj_y',
    'vert_trace_svg_proj_x'
];

/**
 * Determines normalized nucleus type ('1H', '15N', '13C', or '') for a 3D dimension.
 *
 * @param {string} dim - 'x', 'y', or 'z'
 * @param {object} s0 - Reference 2D/3D spectrum plane object
 * @returns {string} Normalized nucleus identifier
 */
function get_3d_dim_nucleus_type(dim, s0) {
    let nuc = (window.last_fid_nuclei && window.last_fid_nuclei[dim])
        ? String(window.last_fid_nuclei[dim]).trim().toUpperCase()
        : '';
    if (!nuc) {
        nuc = get_3d_dim_raw_label(dim, s0).toUpperCase();
    }
    if (nuc) {
        if (nuc.includes('15N') || nuc.includes('N15') || nuc === 'N' || nuc === 'NH') return '15N';
        if (nuc.includes('13C') || nuc.includes('C13') || nuc === 'C' || nuc === 'CA' || nuc === 'CB' || nuc === 'CO') return '13C';
        if (nuc.includes('1H') || nuc.includes('H1') || nuc === 'H' || nuc === 'HN' || /^H_?N\d*$|^HN\d*$/i.test(nuc) || nuc === 'HA' || nuc === 'HC') return '1H';
    }

    if (s0) {
        const getDimHeaderVal = (dimOrderIdx, f1Offset, f2Offset, f3Offset) => {
            if (!s0.header) return 0;
            const d = Math.round(s0.header[dimOrderIdx]);
            if (d === 1) return s0.header[f1Offset] || 0;
            if (d === 2) return s0.header[f2Offset] || 0;
            if (d === 3) return s0.header[f3Offset] || 0;
            return 0;
        };
        const frq_x = s0.frq1 || getDimHeaderVal(24, 218, 119, 10);
        const frq_y = s0.frq2 || getDimHeaderVal(25, 218, 119, 10);
        const frq_z = s0.frq3 || getDimHeaderVal(26, 218, 119, 10);
        const maxFrq = Math.max(frq_x || 0, frq_y || 0, frq_z || 0);
        const frq_dim = (dim === 'y') ? frq_y : ((dim === 'z') ? frq_z : frq_x);

        if (maxFrq > 0 && frq_dim > 0) {
            const ratio = frq_dim / maxFrq;
            if (ratio > 0.08 && ratio < 0.13) return '15N';
            if (ratio > 0.20 && ratio < 0.30) return '13C';
            if (ratio > 0.90 && ratio < 1.10) return '1H';
        }

        const dom = get_trace_domain_3d(dim, s0);
        if (Array.isArray(dom) && dom.length === 2) {
            const center = (dom[0] + dom[1]) / 2;
            const span = Math.abs(dom[1] - dom[0]);
            if (center >= -2 && center <= 15 && span < 25) return '1H';
            if (center >= 95 && center <= 140 && span < 50) return '15N';
        }
    }
    return '';
}

/**
 * Returns true if the two given 3D dimensions form a 1H-15N 2D plane (in either order).
 *
 * @param {string} dimA - First dimension ('x', 'y', or 'z')
 * @param {string} dimB - Second dimension ('x', 'y', or 'z')
 * @param {object} s0 - Reference spectrum plane object
 * @returns {boolean}
 */
function is_1h_15n_2d_plot(dimA, dimB, s0) {
    const nucA = get_3d_dim_nucleus_type(dimA, s0);
    const nucB = get_3d_dim_nucleus_type(dimB, s0);
    return (nucA === '1H' && nucB === '15N') || (nucA === '15N' && nucB === '1H');
}

/**
 * Clears all 1d traces.
 */
function clear_all_1d_traces() {
    clear_1d_trace_svg('trace_z_svg');
    clear_1d_trace_svg('trace_y_svg');
    clear_1d_trace_svg('trace_x_svg');
    clear_1d_trace_svg('trace_proj_x_svg');
    clear_1d_trace_svg('trace_proj_y_x_svg');
    clear_1d_trace_svg('trace_proj_z_svg');
    VERT_TRACE_SVG_IDS.forEach(clear_1d_trace_svg);
    if (!spectra_3d || spectra_3d.length === 0) {
        VERT_TRACE_BOX_IDS.forEach(id => {
            const box = document.getElementById(id);
            if (box) box.style.display = 'none';
        });
    }
}

/**
 * Renders trace 3D.
 *
 * @param {any} svgId - SVG id
 * @param {any} points - Points
 * @param {any} xDomain - X domain
 * @param {any} lineColor - Line color
 */
function render_trace_3d(svgId, points, xDomain, lineColor, points_recon = null) {
    const svgEl = document.getElementById(svgId);
    if (!svgEl) {
        return;
    }

    const svg = d3.select(svgEl);
    svg.selectAll('*').remove();

    if (!points || points.length === 0) {
        return;
    }

    const width = parseFloat(svg.attr('width')) || svgEl.clientWidth || 600;
    const height = parseFloat(svg.attr('height')) || svgEl.clientHeight || 120;
    const m = trace_plot_margins_3d;
    const plotWidth = Math.max(10, width - m.left - m.right);
    const plotHeight = Math.max(10, height - m.top - m.bottom);

    const xScale = d3.scaleLinear()
        .domain(xDomain)
        .range([m.left, m.left + plotWidth]);

    const xMin = Math.min(xDomain[0], xDomain[1]);
    const xMax = Math.max(xDomain[0], xDomain[1]);
    const visiblePoints = points.filter(function (p) {
        return p.ppm >= xMin && p.ppm <= xMax;
    });
    const ySource = visiblePoints.length > 0 ? visiblePoints : points;

    let visiblePointsRecon = [];
    if (points_recon && points_recon.length > 0) {
        visiblePointsRecon = points_recon.filter(function (p) {
            return p.ppm >= xMin && p.ppm <= xMax;
        });
    }

    let yMin = d3.min(ySource, function (d) { return d.value; });
    let yMax = d3.max(ySource, function (d) { return d.value; });

    if (points_recon && points_recon.length > 0) {
        let ySourceRecon = visiblePointsRecon.length > 0 ? visiblePointsRecon : points_recon;
        let yMinRecon = d3.min(ySourceRecon, function (d) { return d.value; });
        let yMaxRecon = d3.max(ySourceRecon, function (d) { return d.value; });
        if (Number.isFinite(yMinRecon)) {
            yMin = Math.min(yMin, yMinRecon);
        }
        if (Number.isFinite(yMaxRecon)) {
            yMax = Math.max(yMax, yMaxRecon);
        }
    }

    if (!Number.isFinite(yMin) || !Number.isFinite(yMax)) {
        yMin = -1;
        yMax = 1;
    }
    if (yMin === yMax) {
        const padEq = Math.max(Math.abs(yMin) * 0.2, 1e-6);
        yMin -= padEq;
        yMax += padEq;
    }
    const pad = (yMax - yMin) * 0.08;
    yMin -= pad;
    yMax += pad;

    const yScale = d3.scaleLinear()
        .domain([yMin, yMax])
        .range([m.top + plotHeight, m.top]);

    const line = d3.line()
        .x(function (d) { return xScale(d.ppm); })
        .y(function (d) { return yScale(d.value); })
        .defined(function (d) {
            return Number.isFinite(d.ppm) && Number.isFinite(d.value);
        });

    // Clipping Path
    const clipId = 'clip-' + svgId;
    svg.append('defs').append('clipPath')
        .attr('id', clipId)
        .append('rect')
        .attr('x', m.left)
        .attr('y', m.top)
        .attr('width', plotWidth)
        .attr('height', plotHeight);

    // Axes
    svg.append('g')
        .attr('transform', 'translate(0,' + (m.top + plotHeight) + ')')
        .call(d3.axisBottom(xScale).ticks(6));

    svg.append('g')
        .attr('transform', 'translate(' + m.left + ',0)')
        .call(d3.axisLeft(yScale).ticks(4));

    // Plot Content Group (clipped)
    const plotGroup = svg.append('g')
        .attr('clip-path', 'url(#' + clipId + ')');

    if (yMin < 0 && yMax > 0) {
        plotGroup.append('line')
            .attr('x1', m.left)
            .attr('x2', m.left + plotWidth)
            .attr('y1', yScale(0))
            .attr('y2', yScale(0))
            .attr('stroke', '#b0b0b0')
            .attr('stroke-width', 1)
            .attr('stroke-dasharray', '3,2');
    }

    // Experimental Line (Blue)
    plotGroup.append('path')
        .datum(points)
        .attr('fill', 'none')
        .attr('stroke', '#0000ff')
        .attr('stroke-width', 1.5)
        .attr('d', line);

    // Reconstructed Line (Red)
    if (points_recon && points_recon.length > 0) {
        plotGroup.append('path')
            .datum(points_recon)
            .attr('fill', 'none')
            .attr('stroke', '#ff0000')
            .attr('stroke-width', 1.5)
            .attr('d', line);
    }

    // Circles for Experimental
    if (visiblePoints.length < 64) {
        plotGroup.selectAll('.trace-circle-exp')
            .data(visiblePoints.filter(function (d) {
                return Number.isFinite(d.ppm) && Number.isFinite(d.value);
            }))
            .enter()
            .append('circle')
            .attr('class', 'trace-circle-exp')
            .attr('cx', function (d) { return xScale(d.ppm); })
            .attr('cy', function (d) { return yScale(d.value); })
            .attr('r', 3)
            .attr('fill', '#0000ff')
            .attr('stroke', '#fff')
            .attr('stroke-width', 1)
            .style('pointer-events', 'none');
    }

    // Circles for Reconstructed
    if (points_recon && points_recon.length > 0 && visiblePointsRecon.length < 64) {
        plotGroup.selectAll('.trace-circle-recon')
            .data(visiblePointsRecon.filter(function (d) {
                return Number.isFinite(d.ppm) && Number.isFinite(d.value);
            }))
            .enter()
            .append('circle')
            .attr('class', 'trace-circle-recon')
            .attr('cx', function (d) { return xScale(d.ppm); })
            .attr('cy', function (d) { return yScale(d.value); })
            .attr('r', 3)
            .attr('fill', '#ff0000')
            .attr('stroke', '#fff')
            .attr('stroke-width', 1)
            .style('pointer-events', 'none');
    }

    // Pivot Line and Phase Labels Overlay
    if (svgId === 'trace_x_svg' || svgId === 'trace_proj_x_svg' || svgId === 'trace_proj_y_x_svg') {
        // Pivot Line
        if (trace_x_pivot !== null) {
            plotGroup.append('line')
                .attr('x1', xScale(trace_x_pivot))
                .attr('x2', xScale(trace_x_pivot))
                .attr('y1', m.top)
                .attr('y2', m.top + plotHeight)
                .attr('stroke', 'magenta')
                .attr('stroke-width', 1.5)
                .attr('stroke-dasharray', '4,2');

            plotGroup.append('text')
                .attr('x', xScale(trace_x_pivot) + 4)
                .attr('y', m.top + 12)
                .attr('fill', 'magenta')
                .attr('font-size', '10px')
                .attr('font-weight', 'bold')
                .text('Pivot');
        }

        // Phase Labels Overlay
        const infoGroup = svg.append('g')
            .attr('transform', `translate(${m.left + plotWidth - 10}, ${m.top + 10})`)
            .attr('text-anchor', 'end')
            .style('pointer-events', 'none');

        infoGroup.append('text')
            .attr('y', 10)
            .attr('font-size', '12px')
            .attr('font-weight', 'bold')
            .attr('fill', '#333')
            .text(`P0: ${trace_x_ph0.toFixed(1)}°`);

        infoGroup.append('text')
            .attr('y', 25)
            .attr('font-size', '12px')
            .attr('font-weight', 'bold')
            .attr('fill', '#333')
            .text(`P1: ${trace_x_ph1.toFixed(1)}°`);
    }

    // Brush for Zooming
    const brush = d3.brushX()
        .extent([[m.left, m.top], [m.left + plotWidth, m.top + plotHeight]])
        .on('end', function (event) {
            if (!event.selection) return;
            const [x0, x1] = event.selection.map(xScale.invert);
            trace_zoom_domains[svgId] = [x0, x1];
            update_1d_traces_from_center();
        });

    svg.append('g')
        .attr('class', 'brush')
        .call(brush);

    // Double click to reset zoom
    svg.on('dblclick', function () {
        trace_zoom_domains[svgId] = null;
        update_1d_traces_from_center();
    });

    if (svgId === 'trace_x_svg' || svgId === 'trace_proj_x_svg' || svgId === 'trace_proj_y_x_svg') {
        const set_pivot = function (event) {
            if (!spectra_3d || spectra_3d.length === 0) return;
            if (!spectra_3d.every(s => s.raw_data_ri && s.raw_data_ri.length > 0)) return;

            let rect = svgEl.getBoundingClientRect();
            let mouseX = event.clientX - rect.left;
            // Only set pivot if clicked within plot area
            if (mouseX >= m.left && mouseX <= m.left + plotWidth) {
                trace_x_pivot = xScale.invert(mouseX);
            } else {
                trace_x_pivot = null;
            }

            let IDs = ['trace_x_pivot_val', 'trace_proj_x_pivot_val', 'trace_proj_y_x_pivot_val'];
            IDs.forEach(id => {
                let el = document.getElementById(id);
                if (el) el.innerText = trace_x_pivot !== null ? trace_x_pivot.toFixed(2) + ' ppm' : 'not set';
            });
            update_1d_traces_from_center();
        };

        svg.on('contextmenu', function (event) {
            event.preventDefault();
            set_pivot(event);
        });

        // Also allow regular click to set pivot, but check if it was a drag
        let mouseDownPos = null;
        svg.on('mousedown', function (event) {
            mouseDownPos = [event.clientX, event.clientY];
        });
        svg.on('mouseup', function (event) {
            if (!mouseDownPos) return;
            let dist = Math.sqrt(Math.pow(event.clientX - mouseDownPos[0], 2) + Math.pow(event.clientY - mouseDownPos[1], 2));
            if (dist < 3) {
                // It's a click
                set_pivot(event);
            }
            mouseDownPos = null;
        });

        svg.on('wheel', function (event) {
            if (!spectra_3d || spectra_3d.length === 0) return;
            if (!spectra_3d.every(s => s.raw_data_ri && s.raw_data_ri.length > 0)) return;

            event.preventDefault();
            let delta = event.deltaY;
            let step = 1.0;
            if (event.shiftKey) step = 1.0;
            else if (event.ctrlKey) step = 0.1;

            let direction = delta > 0 ? -1 : 1;
            if (trace_x_pivot === null) {
                trace_x_ph0 += direction * step;
                let valSpan = document.getElementById('trace_x_ph0_val');
                if (valSpan) valSpan.innerText = trace_x_ph0.toFixed(1);
                let valProjSpan = document.getElementById('trace_proj_x_ph0_val');
                if (valProjSpan) valProjSpan.innerText = trace_x_ph0.toFixed(1);
                let valProjYSpan = document.getElementById('trace_proj_y_x_ph0_val');
                if (valProjYSpan) valProjYSpan.innerText = trace_x_ph0.toFixed(1);
            } else {
                trace_x_ph1 += direction * step;
                let valSpan = document.getElementById('trace_x_ph1_val');
                if (valSpan) valSpan.innerText = trace_x_ph1.toFixed(1);
                let valProjSpan = document.getElementById('trace_proj_x_ph1_val');
                if (valProjSpan) valProjSpan.innerText = trace_x_ph1.toFixed(1);
                let valProjYSpan = document.getElementById('trace_proj_y_x_ph1_val');
                if (valProjYSpan) valProjYSpan.innerText = trace_x_ph1.toFixed(1);
            }
            update_1d_traces_from_center();
        });
    }
}

/**
 * Renders a vertical 1D trace SVG (chemical shift ppm along Y axis, intensity along X axis)
 * with vertical brush zoom, mouse wheel zoom, and double-click zoom reset.
 *
 * @param {string} svgId - Target SVG element ID
 * @param {Array<{ppm: number, value: number}>} points - Experimental trace points
 * @param {Array<number>} yDomain - Vertical ppm domain [start, end]
 * @param {string} lineColor - Primary trace stroke color
 * @param {Array<{ppm: number, value: number}>|null} [points_recon] - Optional reconstructed trace points
 */
function render_vertical_trace_3d(svgId, points, yDomain, lineColor, points_recon = null) {
    const svgEl = document.getElementById(svgId);
    if (!svgEl) return;

    const svg = d3.select(svgEl);
    svg.selectAll('*').remove();

    if (!points || points.length === 0) return;

    const width = parseFloat(svg.attr('width')) || svgEl.clientWidth || 200;
    const height = parseFloat(svg.attr('height')) || svgEl.clientHeight || 600;
    const m = vert_trace_plot_margins_3d;
    const plotWidth = Math.max(10, width - m.left - m.right);
    const plotHeight = Math.max(10, height - m.top - m.bottom);

    const yScale = d3.scaleLinear()
        .domain(yDomain)
        .range([m.top + plotHeight, m.top]);

    const yMin = Math.min(yDomain[0], yDomain[1]);
    const yMax = Math.max(yDomain[0], yDomain[1]);
    const visiblePoints = points.filter(p => p.ppm >= yMin && p.ppm <= yMax);
    const xSource = visiblePoints.length > 0 ? visiblePoints : points;

    let visiblePointsRecon = [];
    if (points_recon && points_recon.length > 0) {
        visiblePointsRecon = points_recon.filter(p => p.ppm >= yMin && p.ppm <= yMax);
    }

    let xMin = d3.min(xSource, d => d.value);
    let xMax = d3.max(xSource, d => d.value);

    if (points_recon && points_recon.length > 0) {
        const xSourceRecon = visiblePointsRecon.length > 0 ? visiblePointsRecon : points_recon;
        const xMinRecon = d3.min(xSourceRecon, d => d.value);
        const xMaxRecon = d3.max(xSourceRecon, d => d.value);
        if (Number.isFinite(xMinRecon)) xMin = Math.min(xMin, xMinRecon);
        if (Number.isFinite(xMaxRecon)) xMax = Math.max(xMax, xMaxRecon);
    }

    if (!Number.isFinite(xMin) || !Number.isFinite(xMax)) {
        xMin = -1;
        xMax = 1;
    }
    if (xMin === xMax) {
        const padEq = Math.max(Math.abs(xMin) * 0.2, 1e-6);
        xMin -= padEq;
        xMax += padEq;
    }
    const pad = (xMax - xMin) * 0.08;
    xMin -= pad;
    xMax += pad;

    const xScale = d3.scaleLinear()
        .domain([xMin, xMax])
        .range([m.left, m.left + plotWidth]);

    const line = d3.line()
        .x(d => xScale(d.value))
        .y(d => yScale(d.ppm))
        .defined(d => Number.isFinite(d.ppm) && Number.isFinite(d.value));

    const clipId = 'clip-' + svgId;
    svg.append('defs').append('clipPath')
        .attr('id', clipId)
        .append('rect')
        .attr('x', m.left)
        .attr('y', m.top)
        .attr('width', plotWidth)
        .attr('height', plotHeight);

    svg.append('g')
        .attr('transform', 'translate(' + m.left + ',0)')
        .call(d3.axisLeft(yScale).ticks(8));

    svg.append('g')
        .attr('transform', 'translate(0,' + (m.top + plotHeight) + ')')
        .call(d3.axisBottom(xScale).ticks(3).tickFormat(d3.format('.2s')));

    const plotGroup = svg.append('g')
        .attr('clip-path', 'url(#' + clipId + ')');

    if (xMin < 0 && xMax > 0) {
        plotGroup.append('line')
            .attr('x1', xScale(0))
            .attr('x2', xScale(0))
            .attr('y1', m.top)
            .attr('y2', m.top + plotHeight)
            .attr('stroke', '#b0b0b0')
            .attr('stroke-width', 1)
            .attr('stroke-dasharray', '3,2');
    }

    plotGroup.append('path')
        .datum(points)
        .attr('fill', 'none')
        .attr('stroke', lineColor || '#0000ff')
        .attr('stroke-width', 1.5)
        .attr('d', line);

    if (points_recon && points_recon.length > 0) {
        plotGroup.append('path')
            .datum(points_recon)
            .attr('fill', 'none')
            .attr('stroke', '#ff0000')
            .attr('stroke-width', 1.5)
            .attr('d', line);
    }

    if (visiblePoints.length < 64) {
        plotGroup.selectAll('.trace-circle-exp')
            .data(visiblePoints.filter(d => Number.isFinite(d.ppm) && Number.isFinite(d.value)))
            .enter()
            .append('circle')
            .attr('class', 'trace-circle-exp')
            .attr('cx', d => xScale(d.value))
            .attr('cy', d => yScale(d.ppm))
            .attr('r', 3)
            .attr('fill', lineColor || '#0000ff')
            .attr('stroke', '#fff')
            .attr('stroke-width', 1)
            .style('pointer-events', 'none');
    }

    if (points_recon && points_recon.length > 0 && visiblePointsRecon.length < 64) {
        plotGroup.selectAll('.trace-circle-recon')
            .data(visiblePointsRecon.filter(d => Number.isFinite(d.ppm) && Number.isFinite(d.value)))
            .enter()
            .append('circle')
            .attr('class', 'trace-circle-recon')
            .attr('cx', d => xScale(d.value))
            .attr('cy', d => yScale(d.ppm))
            .attr('r', 3)
            .attr('fill', '#ff0000')
            .attr('stroke', '#fff')
            .attr('stroke-width', 1)
            .style('pointer-events', 'none');
    }

    const set_zoom = domain => {
        trace_zoom_domains[svgId] = domain;
        update_1d_traces_from_center();
    };

    // Brush for vertical PPM zooming
    const brush = d3.brushY()
        .extent([[m.left, m.top], [m.left + plotWidth, m.top + plotHeight]])
        .on('end', function (event) {
            if (!event.selection) return;
            const [py0, py1] = event.selection;
            set_zoom([yScale.invert(py1), yScale.invert(py0)]);
        });

    svg.append('g')
        .attr('class', 'brush')
        .call(brush);

    // Wheel zoom centered at cursor vertical position
    svg.on('wheel', function (event) {
        event.preventDefault();
        const rect = svgEl.getBoundingClientRect();
        const mouseY = Math.max(m.top, Math.min(m.top + plotHeight, event.clientY - rect.top));
        const pivotPpm = yScale.invert(mouseY);
        const span = yDomain[1] - yDomain[0];
        const k = event.deltaY > 0 ? 1.15 : 0.85;
        const newSpan = span * k;
        const ratio = Math.abs(span) > 1e-12 ? (pivotPpm - yDomain[0]) / span : 0.5;
        const newStart = pivotPpm - newSpan * ratio;
        const newEnd = newStart + newSpan;
        set_zoom([newStart, newEnd]);
    });

    // Double-click to reset zoom
    svg.on('dblclick', function () {
        set_zoom(null);
    });
}

/**
 * Updates 1d traces from center.
 */
function update_1d_traces_from_center() {
    if (!spectra_3d || spectra_3d.length === 0) {
        clear_all_1d_traces();
        return;
    }

    const s0 = spectra_3d[0];
    if (!s0) {
        clear_all_1d_traces();
        return;
    }

    const center = get_crosshair_center_ppm_3d();
    if (!center) {
        clear_all_1d_traces();
        return;
    }

    const xIndex = clamp_index_3d((center.ppm_x - s0.x_ppm_start) / s0.x_ppm_step, s0.n_direct);
    const yIndex = clamp_index_3d((center.ppm_y - s0.y_ppm_start) / s0.y_ppm_step, s0.n_indirect);
    const zIndex = clamp_index_3d((center.ppm_z - s0.z_ppm_start) / s0.z_ppm_step, spectra_3d.length);

    const traceZ = extract_trace_3d('z', xIndex, yIndex, zIndex, s0);
    const traceY = extract_trace_3d('y', xIndex, yIndex, zIndex, s0);
    const traceX = extract_trace_3d('x', xIndex, yIndex, zIndex, s0);

    let traceZ_recon = null;
    let traceY_recon = null;
    let traceX_recon = null;

    if (theoretical_spectra_3d && theoretical_spectra_3d.length > 0) {
        traceZ_recon = extract_trace_3d('z', xIndex, yIndex, zIndex, s0, theoretical_spectra_3d);
        traceY_recon = extract_trace_3d('y', xIndex, yIndex, zIndex, s0, theoretical_spectra_3d);
        traceX_recon = extract_trace_3d('x', xIndex, yIndex, zIndex, s0, theoretical_spectra_3d);
    }

    const domainZ = trace_zoom_domains['trace_z_svg'] || get_trace_domain_3d('z', s0);
    const domainY = trace_zoom_domains['trace_y_svg'] || get_trace_domain_3d('y', s0);
    const domainX = trace_zoom_domains['trace_x_svg'] || get_trace_domain_3d('x', s0);

    render_trace_3d('trace_z_svg', traceZ, domainZ, '#0000ff', traceZ_recon);
    render_trace_3d('trace_y_svg', traceY, domainY, '#0000ff', traceY_recon);
    render_trace_3d('trace_x_svg', traceX, domainX, '#0000ff', traceX_recon);

    // Get dynamic labels for axes using window.last_fid_nuclei
    const nx = window.last_fid_nuclei.x;
    const ny = window.last_fid_nuclei.y;
    const nz = window.last_fid_nuclei.z;

    const getAxisName = (axis, nuc) => {
        return nuc ? `${axis} (${nuc})` : axis;
    };

    const labelX = getAxisName("x", nx); // direct dim, internal x
    const labelY = getAxisName("y", ny); // indirect 1, internal y
    const labelZ = getAxisName("z", nz); // indirect 2, internal z

    // Update Trace Z label (internal z -> UI z)
    const labelZ_elem = document.getElementById('trace_z_label');
    if (labelZ_elem) {
        const span = labelZ_elem.querySelector('span');
        if (span) {
            span.innerText = `1D Trace Along ${labelZ} (at ${labelX}=${center.ppm_x.toFixed(3)} ppm, ${labelY}=${center.ppm_y.toFixed(3)} ppm)`;
        }
    }

    // Update Trace Y label (internal y -> UI y)
    const labelY_elem = document.getElementById('trace_y_label');
    if (labelY_elem) {
        const span = labelY_elem.querySelector('span');
        if (span) {
            span.innerText = `1D Trace Along ${labelY} (at ${labelX}=${center.ppm_x.toFixed(3)} ppm, ${labelZ}=${center.ppm_z.toFixed(3)} ppm)`;
        }
    }

    // Update Trace X label (internal x -> UI x)
    const labelX_elem = document.getElementById('trace_x_label');
    if (labelX_elem) {
        const span = labelX_elem.querySelector('span');
        if (span) {
            span.innerText = `1D Trace Along ${labelX} (at ${labelY}=${center.ppm_y.toFixed(3)} ppm, ${labelZ}=${center.ppm_z.toFixed(3)} ppm)`;
        }
    }

    // Show/hide vertical 1D trace next to the 2D plot(s) with 1H and 15N axes
    const vertPlaneConfigs = [
        {
            dimA: 'x', dimB: 'y', otherDim: 'z',
            trace: traceZ, traceRecon: traceZ_recon,
            coordLabel: `${labelX}=${center.ppm_x.toFixed(3)} ppm, ${labelY}=${center.ppm_y.toFixed(3)} ppm`,
            otherLabel: labelZ,
            boxIds: ['vert_trace_box_xy', 'vert_trace_box_proj'],
            labelIds: ['vert_trace_label_xy', 'vert_trace_label_proj'],
            svgIds: ['vert_trace_svg_xy', 'vert_trace_svg_proj']
        },
        {
            dimA: 'x', dimB: 'z', otherDim: 'y',
            trace: traceY, traceRecon: traceY_recon,
            coordLabel: `${labelX}=${center.ppm_x.toFixed(3)} ppm, ${labelZ}=${center.ppm_z.toFixed(3)} ppm`,
            otherLabel: labelY,
            boxIds: ['vert_trace_box_xz', 'vert_trace_box_proj_y'],
            labelIds: ['vert_trace_label_xz', 'vert_trace_label_proj_y'],
            svgIds: ['vert_trace_svg_xz', 'vert_trace_svg_proj_y']
        },
        {
            dimA: 'z', dimB: 'y', otherDim: 'x',
            trace: traceX, traceRecon: traceX_recon,
            coordLabel: `${labelY}=${center.ppm_y.toFixed(3)} ppm, ${labelZ}=${center.ppm_z.toFixed(3)} ppm`,
            otherLabel: labelX,
            boxIds: ['vert_trace_box_yz', 'vert_trace_box_proj_x'],
            labelIds: ['vert_trace_label_yz', 'vert_trace_label_proj_x'],
            svgIds: ['vert_trace_svg_yz', 'vert_trace_svg_proj_x']
        }
    ];

    vertPlaneConfigs.forEach(cfg => {
        const showVert = is_1h_15n_2d_plot(cfg.dimA, cfg.dimB, s0);
        cfg.boxIds.forEach(boxId => {
            const box = document.getElementById(boxId);
            if (box) box.style.display = showVert ? 'flex' : 'none';
        });
        if (showVert) {
            cfg.labelIds.forEach(lblId => {
                const lblEl = document.getElementById(lblId);
                if (lblEl) {
                    const span = lblEl.querySelector('span');
                    if (span) {
                        span.innerText = `1D Trace Along ${cfg.otherLabel} (at ${cfg.coordLabel})`;
                    }
                }
            });
            cfg.svgIds.forEach(svgId => {
                const yDomain = trace_zoom_domains[svgId] || get_trace_domain_3d(cfg.otherDim, s0);
                render_vertical_trace_3d(svgId, cfg.trace, yDomain, '#0000ff', cfg.traceRecon);
            });
        } else {
            cfg.svgIds.forEach(clear_1d_trace_svg);
        }
    });

    // Update Projection 1D Trace
    if (spectrum_proj && spectrum_proj.raw_data) {
        const traceProjX = [];
        const nx_proj = spectrum_proj.n_direct;
        const ny_proj = spectrum_proj.n_indirect;

        // Use projection view center for the projection 1D trace
        let target_y_ppm;
        if (main_plot_proj && main_plot_proj.yRange) {
            let y_domain = main_plot_proj.yRange.domain();
            target_y_ppm = (y_domain[0] + y_domain[1]) / 2;
        } else {
            target_y_ppm = center.ppm_y;
        }

        const pyIndex = clamp_index_3d((target_y_ppm - spectrum_proj.y_ppm_start) / spectrum_proj.y_ppm_step, ny_proj);

        let p0_rad = trace_x_ph0 * Math.PI / 180.0;
        let p1_rad = trace_x_ph1 * Math.PI / 180.0;
        let pivot_idx = trace_x_pivot !== null ? Math.round((trace_x_pivot - spectrum_proj.x_ppm_start) / spectrum_proj.x_ppm_step) : 0;
        let has_ri = spectrum_proj.raw_data_ri && spectrum_proj.raw_data_ri.length > 0;

        for (let x = 0; x < nx_proj; x++) {
            let re = spectrum_proj.raw_data[pyIndex * nx_proj + x] || 0;
            let val = re;
            if (has_ri) {
                let im = spectrum_proj.raw_data_ri[pyIndex * nx_proj + x] || 0;
                let phase_rad;
                if (trace_x_pivot === null) {
                    phase_rad = p0_rad;
                } else {
                    phase_rad = p0_rad + p1_rad * (x - pivot_idx) / nx_proj;
                }
                val = re * Math.cos(phase_rad) - im * Math.sin(phase_rad);
            }
            traceProjX.push({
                ppm: spectrum_proj.x_ppm_start + x * spectrum_proj.x_ppm_step,
                value: val
            });
        }

        // Extract Reconstruction Projection Trace if available
        let traceProjX_recon = null;
        if (theoretical_spectrum_proj && theoretical_spectrum_proj.raw_data) {
            traceProjX_recon = [];
            let nx_theo = theoretical_spectrum_proj.n_direct;
            let ny_theo = theoretical_spectrum_proj.n_indirect;
            let pyIndex_theo = clamp_index_3d((target_y_ppm - theoretical_spectrum_proj.y_ppm_start) / theoretical_spectrum_proj.y_ppm_step, ny_theo);
            let has_ri_theo = theoretical_spectrum_proj.raw_data_ri && theoretical_spectrum_proj.raw_data_ri.length > 0;

            for (let x = 0; x < nx_theo; x++) {
                let re = theoretical_spectrum_proj.raw_data[pyIndex_theo * nx_theo + x] || 0;
                let val = re;
                if (has_ri_theo) {
                    let im = theoretical_spectrum_proj.raw_data_ri[pyIndex_theo * nx_theo + x] || 0;
                    let phase_rad;
                    if (trace_x_pivot === null) {
                        phase_rad = p0_rad;
                    } else {
                        phase_rad = p0_rad + p1_rad * (x - pivot_idx) / nx_theo;
                    }
                    val = re * Math.cos(phase_rad) - im * Math.sin(phase_rad);
                }
                traceProjX_recon.push({
                    ppm: theoretical_spectrum_proj.x_ppm_start + x * theoretical_spectrum_proj.x_ppm_step,
                    value: val
                });
            }
        }

        // Always show independent range for 1D trace (can be zoomed by its own brush)
        const domainProjX = trace_zoom_domains['trace_proj_x_svg'] || [spectrum_proj.x_ppm_start, spectrum_proj.x_ppm_start + (nx_proj - 1) * spectrum_proj.x_ppm_step];
        render_trace_3d('trace_proj_x_svg', traceProjX, domainProjX, '#0000ff', traceProjX_recon);

        // Update label to indicate if it's a cross-section or center
        const label = document.getElementById('trace_proj_x_label');
        if (label) {
            const span = label.querySelector('span');
            if (span) {
                const ppm_str = target_y_ppm.toFixed(3);
                span.innerText = `1D Trace Along ${labelX} (at ${labelY}=${ppm_str} ppm)`;
            }
        }
    }

    // Update Y-Projection 1D Trace (Trace along Z at some Y)
    if (spectrum_proj_y && spectrum_proj_y.raw_data) {
        const traceProjYX = [];
        const nx_proj = spectrum_proj_y.n_direct;
        const nz_proj = spectrum_proj_y.n_indirect;

        let target_z_ppm;
        if (main_plot_proj_y && main_plot_proj_y.yRange) {
            let z_domain = main_plot_proj_y.yRange.domain();
            target_z_ppm = (z_domain[0] + z_domain[1]) / 2;
        } else {
            target_z_ppm = center.ppm_z;
        }

        const pzIndex = clamp_index_3d((target_z_ppm - spectrum_proj_y.y_ppm_start) / spectrum_proj_y.y_ppm_step, nz_proj);

        // Use same phase as other X-traces
        let p0_rad = trace_x_ph0 * Math.PI / 180.0;
        let p1_rad = trace_x_ph1 * Math.PI / 180.0;
        let pivot_idx = trace_x_pivot !== null ? Math.round((trace_x_pivot - spectrum_proj_y.x_ppm_start) / spectrum_proj_y.x_ppm_step) : 0;
        let has_ri = spectrum_proj_y.raw_data_ri && spectrum_proj_y.raw_data_ri.length > 0;

        for (let x = 0; x < nx_proj; x++) {
            let re = spectrum_proj_y.raw_data[pzIndex * nx_proj + x] || 0;
            let val = re;
            if (has_ri) {
                let im = spectrum_proj_y.raw_data_ri[pzIndex * nx_proj + x] || 0;
                let phase_rad;
                if (trace_x_pivot === null) {
                    phase_rad = p0_rad;
                } else {
                    phase_rad = p0_rad + p1_rad * (x - pivot_idx) / nx_proj;
                }
                val = re * Math.cos(phase_rad) - im * Math.sin(phase_rad);
            }
            traceProjYX.push({
                ppm: spectrum_proj_y.x_ppm_start + x * spectrum_proj_y.x_ppm_step,
                value: val
            });
        }

        // Extract Reconstruction Projection Trace if available
        let traceProjYX_recon = null;
        if (theoretical_spectrum_proj_y && theoretical_spectrum_proj_y.raw_data) {
            traceProjYX_recon = [];
            let nx_theo = theoretical_spectrum_proj_y.n_direct;
            let nz_theo = theoretical_spectrum_proj_y.n_indirect;
            let pzIndex_theo = clamp_index_3d((target_z_ppm - theoretical_spectrum_proj_y.y_ppm_start) / theoretical_spectrum_proj_y.y_ppm_step, nz_theo);
            let has_ri_theo = theoretical_spectrum_proj_y.raw_data_ri && theoretical_spectrum_proj_y.raw_data_ri.length > 0;

            for (let x = 0; x < nx_theo; x++) {
                let re = theoretical_spectrum_proj_y.raw_data[pzIndex_theo * nx_theo + x] || 0;
                let val = re;
                if (has_ri_theo) {
                    let im = theoretical_spectrum_proj_y.raw_data_ri[pzIndex_theo * nx_theo + x] || 0;
                    let phase_rad;
                    if (trace_x_pivot === null) {
                        phase_rad = p0_rad;
                    } else {
                        phase_rad = p0_rad + p1_rad * (x - pivot_idx) / nx_theo;
                    }
                    val = re * Math.cos(phase_rad) - im * Math.sin(phase_rad);
                }
                traceProjYX_recon.push({
                    ppm: theoretical_spectrum_proj_y.x_ppm_start + x * theoretical_spectrum_proj_y.x_ppm_step,
                    value: val
                });
            }
        }

        const domainProjYX = trace_zoom_domains['trace_proj_y_x_svg'] || [spectrum_proj_y.x_ppm_start, spectrum_proj_y.x_ppm_start + (nx_proj - 1) * spectrum_proj_y.x_ppm_step];
        render_trace_3d('trace_proj_y_x_svg', traceProjYX, domainProjYX, '#0000ff', traceProjYX_recon);

        const label = document.getElementById('trace_proj_y_x_label');
        if (label) {
            const span = label.querySelector('span');
            if (span) {
                span.innerText = `1D Trace Along ${labelX} (at ${labelZ}=${target_z_ppm.toFixed(3)} ppm)`;
            }
        }
    }

    // Update X-Projection 1D Trace (Trace along X at some Y)
    if (spectrum_proj_x && spectrum_proj_x.raw_data) {
        const traceProjZX = [];
        const n_direct = spectrum_proj_x.n_direct;
        const n_indirect = spectrum_proj_x.n_indirect;

        let target_y_ppm;
        if (main_plot_proj_x && main_plot_proj_x.yRange) {
            let y_domain = main_plot_proj_x.yRange.domain();
            target_y_ppm = (y_domain[0] + y_domain[1]) / 2;
        } else {
            target_y_ppm = center.ppm_y;
        }

        const pyIndex = clamp_index_3d((target_y_ppm - spectrum_proj_x.y_ppm_start) / spectrum_proj_x.y_ppm_step, n_indirect);

        for (let x = 0; x < n_direct; x++) {
            let val = spectrum_proj_x.raw_data[pyIndex * n_direct + x] || 0;
            traceProjZX.push({
                ppm: spectrum_proj_x.x_ppm_start + x * spectrum_proj_x.x_ppm_step,
                value: val
            });
        }

        // Extract Reconstruction Projection Trace if available
        let traceProjZX_recon = null;
        if (theoretical_spectrum_proj_x && theoretical_spectrum_proj_x.raw_data) {
            traceProjZX_recon = [];
            let n_direct_theo = theoretical_spectrum_proj_x.n_direct;
            let n_indirect_theo = theoretical_spectrum_proj_x.n_indirect;
            let pyIndex_theo = clamp_index_3d((target_y_ppm - theoretical_spectrum_proj_x.y_ppm_start) / theoretical_spectrum_proj_x.y_ppm_step, n_indirect_theo);

            for (let x = 0; x < n_direct_theo; x++) {
                let val = theoretical_spectrum_proj_x.raw_data[pyIndex_theo * n_direct_theo + x] || 0;
                traceProjZX_recon.push({
                    ppm: theoretical_spectrum_proj_x.x_ppm_start + x * theoretical_spectrum_proj_x.x_ppm_step,
                    value: val
                });
            }
        }

        const domainProjZX = trace_zoom_domains['trace_proj_z_svg'] || [spectrum_proj_x.x_ppm_start, spectrum_proj_x.x_ppm_start + (n_direct - 1) * spectrum_proj_x.x_ppm_step];
        render_trace_3d('trace_proj_z_svg', traceProjZX, domainProjZX, '#0000ff', traceProjZX_recon);

        const label = document.getElementById('trace_proj_z_label');
        if (label) {
            const span = label.querySelector('span');
            if (span) {
                span.innerText = `1D Trace Along ${labelY} (at ${labelZ}=${target_y_ppm.toFixed(3)} ppm)`;
            }
        }
    }
}


/**
 * Updates 3D crosshairs.
 */
function update_3d_crosshairs(force_center_input = false) {
    if (!spectra_3d || spectra_3d.length === 0) return;

    let s = spectra_3d[0]; // Reference for PPM calculation

    let ppm_x, ppm_y, ppm_z;

    // Use view centers to keep cyan lines visually centered on screen during zoom/pan
    if (main_plot && main_plot.xRange && main_plot.yRange) {
        let x_domain = main_plot.xRange.domain();
        let y_domain = main_plot.yRange.domain();
        ppm_x = (x_domain[0] + x_domain[1]) / 2;
        ppm_y = (y_domain[0] + y_domain[1]) / 2;
    } else {
        ppm_x = s.x_ppm_start + (current_x_index * s.x_ppm_step);
        ppm_y = s.y_ppm_start + (current_y_index * s.y_ppm_step);
    }

    if (main_plot_xz && main_plot_xz.yRange) {
        let z_domain = main_plot_xz.yRange.domain();
        ppm_z = (z_domain[0] + z_domain[1]) / 2;
    } else if (main_plot_yz && main_plot_yz.xRange) {
        let z_domain = main_plot_yz.xRange.domain();
        ppm_z = (z_domain[0] + z_domain[1]) / 2;
    } else {
        ppm_z = s.z_ppm_start + (current_slice_index * s.z_ppm_step);
    }
    // Update Main Plot (XY)
    if (main_plot && typeof main_plot.draw_center_lines === 'function') {
        main_plot.draw_center_lines(ppm_x, ppm_y);
    }

    // Update XZ Plot (Direct vs Z) - arguments: (X_PPM, Z_PPM)
    if (main_plot_xz && typeof main_plot_xz.draw_center_lines === 'function') {
        main_plot_xz.draw_center_lines(ppm_x, ppm_z);
    }

    // Update YZ Plot (Z vs Indirect) - arguments: (Z_PPM, Y_PPM)
    if (main_plot_yz && typeof main_plot_yz.draw_center_lines === 'function') {
        main_plot_yz.draw_center_lines(ppm_z, ppm_y);
    }

    // Update Projection Plot (XY Projection) - center crosshair
    if (main_plot_proj && main_plot_proj.xRange && main_plot_proj.yRange && typeof main_plot_proj.draw_center_lines === 'function') {
        let x_domain = main_plot_proj.xRange.domain();
        let y_domain = main_plot_proj.yRange.domain();
        let proj_ppm_x = (x_domain[0] + x_domain[1]) / 2;
        let proj_ppm_y = (y_domain[0] + y_domain[1]) / 2;
        main_plot_proj.draw_center_lines(proj_ppm_x, proj_ppm_y);
    }

    // Update Y-Projection Plot (XZ Projection) - center crosshair
    if (main_plot_proj_y && main_plot_proj_y.xRange && main_plot_proj_y.yRange && typeof main_plot_proj_y.draw_center_lines === 'function') {
        let x_domain = main_plot_proj_y.xRange.domain();
        let y_domain = main_plot_proj_y.yRange.domain();
        let proj_ppm_x = (x_domain[0] + x_domain[1]) / 2;
        let proj_ppm_z = (y_domain[0] + y_domain[1]) / 2;
        main_plot_proj_y.draw_center_lines(proj_ppm_x, proj_ppm_z);
    }

    // Update X-Projection Plot (XY Projection) - center crosshair
    if (main_plot_proj_x && main_plot_proj_x.xRange && main_plot_proj_x.yRange && typeof main_plot_proj_x.draw_center_lines === 'function') {
        let x_domain = main_plot_proj_x.xRange.domain();
        let y_domain = main_plot_proj_x.yRange.domain();
        let proj_ppm_x = (x_domain[0] + x_domain[1]) / 2;
        let proj_ppm_y = (y_domain[0] + y_domain[1]) / 2;
        main_plot_proj_x.draw_center_lines(proj_ppm_x, proj_ppm_y);
    }

    // Update Info Div using precise matching index strings based on view
    let info_div = document.getElementById("center_info");
    if (info_div) {
        let dx = Math.round((ppm_x - s.x_ppm_start) / s.x_ppm_step);
        let dy = Math.round((ppm_y - s.y_ppm_start) / s.y_ppm_step);
        let dz = Math.round((ppm_z - s.z_ppm_start) / s.z_ppm_step);
        info_div.innerHTML = `
            X: ${ppm_x.toFixed(3)} ppm (${dx})<br>
            Y: ${ppm_y.toFixed(3)} ppm (${dy})<br>
            Z: ${ppm_z.toFixed(3)} ppm (${dz})
        `;
    }

    const center_input = document.getElementById("view_center_ppm");
    if (center_input && (force_center_input || center_input !== document.activeElement)) {
        center_input.value = [ppm_x, ppm_y, ppm_z].map(value => value.toFixed(2)).join(" ");
    }

    update_1d_traces_from_center();
}

/**
 * Requests orthogonal contour.
 *
 * @param {any} spectrum - Spectrum
 * @param {any} sign - Sign
 * @param {any} type - Type
 */
function request_orthogonal_contour(spectrum, sign, type) {
    let spec_data = {
        levels: (sign === 0) ? spectrum.levels : spectrum.negative_levels,
        n_direct: spectrum.n_direct,
        n_indirect: spectrum.n_indirect,
        contour_sign: sign,
        spectrum_type: type, // Custom tag to identify response
        spectrum_index: 0,
        spectrum_origin: -1
    };

    my_contour_worker.postMessage({
        response_value: spectrum.raw_data,
        spectrum: spec_data
    });
}

/**
 * Shows cross section.
 */
function show_cross_section() { }
/**
 * Shows peak table.
 */
function show_peak_table() { }
/**
 * Removes peak table.
 */
function remove_peak_table() { }
/**
 * Draws spectrum.
 */
function draw_spectrum() { }

// -- 3D Visualization Integration --

var iso_renderer = null;

var current_volume_data = null; // Stores { data, dims, min, max, noise }

/**
 * Builds reconstructed volume data.
 *
 * @param {any} dims - Dims
 */
function build_reconstructed_volume_data(dims) {
    if (!theoretical_spectra_3d || theoretical_spectra_3d.length === 0) {
        return null;
    }

    const totalSize = dims.x * dims.y * dims.z;
    const recon = new Float32Array(totalSize);

    for (let z = 0; z < dims.z; z++) {
        const slice = theoretical_spectra_3d[z];
        if (!slice || !slice.raw_data) {
            continue;
        }
        const offset = z * dims.x * dims.y;
        const count = Math.min(slice.raw_data.length, dims.x * dims.y);
        recon.set(slice.raw_data.subarray(0, count), offset);
    }

    return recon;
}

/**
 * Toggles visibility of peak symbols in the 3 2D plots.
 */
function toggle_peak_symbols() {
    show_peak_symbols = !show_peak_symbols;

    let btn = document.getElementById("button_toggle_peak_symbols");
    if (btn) {
        btn.innerText = show_peak_symbols ? "Hide Peak Symbols" : "Show Peak Symbols";
    }

    // Redraw slice to update main plot peaks
    if (current_slice_index >= 0) {
        draw_slice(current_slice_index, false); // Do not center/pan ortho plots
    }

    // Redraw orthogonal views to update their peaks
    if (main_plot_xz) {
        refresh_xz_view();
    }
    if (main_plot_yz) {
        refresh_yz_view();
    }
}

/**
 * Toggles visualize 3D.
 *
 * @param {any} show - Show
 */
function toggle_visualize_3d(show) {
    let container = document.getElementById('container_3d_view');
    if (!container) return;
    if (show) {
        container.style.display = 'block';
        if (!current_volume_data) {
            extract_3d_data();
        } else {
            update_3d_view();
        }
    } else {
        container.style.display = 'none';
        current_volume_data = null;
        if (iso_renderer && typeof iso_renderer.clearGeometry === 'function') {
            iso_renderer.clearGeometry();
        }
        if (iso_renderer_recon && typeof iso_renderer_recon.clearGeometry === 'function') {
            iso_renderer_recon.clearGeometry();
        }
    }
}

/**
 * Toggles visualize projection.
 *
 * @param {any} show - Show
 */
function toggle_visualize_proj(show) {
    let c1 = document.getElementById('container_projection_view');
    let c2 = document.getElementById('container_projection_y_view');
    let c3 = document.getElementById('container_projection_x_view');
    if (show) {
        if (c1) c1.style.display = 'block';
        if (c2) c2.style.display = 'block';
        if (c3) c3.style.display = 'block';

        // Re-initialize plots if they were created while hidden (width=0)
        if (spectra_3d.length > 0) {
            let s = spectra_3d[0];
            if (!main_plot_proj || main_plot_proj.WIDTH === 0) init_proj_plot(s);
            if (!main_plot_proj_y || main_plot_proj_y.WIDTH === 0) init_proj_y_plot(s);
            if (!main_plot_proj_x || main_plot_proj_x.WIDTH === 0) init_proj_x_plot(s);
            if (main_plot_proj && main_plot && main_plot.xRange && main_plot.yRange) {
                sync_plot_xy_domain(main_plot_proj, main_plot.xRange.domain(), main_plot.yRange.domain());
            }
            if (main_plot_proj_y && main_plot_xz && main_plot_xz.xRange && main_plot_xz.yRange) {
                sync_plot_xy_domain(main_plot_proj_y, main_plot_xz.xRange.domain(), main_plot_xz.yRange.domain());
            }
            if (main_plot_proj_x && main_plot_yz && main_plot_yz.xRange && main_plot_yz.yRange) {
                sync_plot_xy_domain(main_plot_proj_x, main_plot_yz.yRange.domain(), main_plot_yz.xRange.domain());
            }
            update_all_plot_axis_labels();
        }

        if (!spectrum_proj) {
            generate_projection_spectrum();
        } else {
            refresh_proj_plot();
            refresh_proj_y_plot();
            refresh_proj_x_plot();
        }
        update_3d_crosshairs();
    } else {
        if (c1) c1.style.display = 'none';
        if (c2) c2.style.display = 'none';
        if (c3) c3.style.display = 'none';
    }
}

/**
 * Visualizes 3D.
 */
function visualize_3d() {
    let cb = document.getElementById('check_visualize_3d');
    if (cb && cb.checked) {
        toggle_visualize_3d(true);
    } else if (!cb) {
        let container = document.getElementById('container_3d_view');
        if (container && container.style.display !== 'none') {
            extract_3d_data();
        }
    }
}

/**
 * Visualizes projection.
 */
function visualize_proj() {
    let cb = document.getElementById('check_visualize_proj');
    if (cb && cb.checked) {
        toggle_visualize_proj(true);
    } else if (!cb) {
        let c1 = document.getElementById('container_projection_view');
        let c2 = document.getElementById('container_projection_y_view');
        let c3 = document.getElementById('container_projection_x_view');
        if ((c1 && c1.style.display !== 'none') || (c2 && c2.style.display !== 'none') || (c3 && c3.style.display !== 'none')) {
            generate_projection_spectrum();
        }
    }
}

/**
 * Extracts 3D data.
 */
function extract_3d_data() {
    if (!spectra_3d || spectra_3d.length === 0) {
        console.warn("visualize_3d called but no spectra loaded.");
        return;
    }

    let s0 = spectra_3d[0];

    // Use FULL dataset ranges
    let ix_min = 0;
    let ix_max = s0.n_direct - 1;
    let iy_min = 0;
    let iy_max = s0.n_indirect - 1;
    let iz_min = 0;
    let iz_max = spectra_3d.length - 1;

    console.log("3D Viz Full Range:", ix_min, ix_max, iy_min, iy_max, iz_min, iz_max);

    // Check size
    const dx = ix_max - ix_min + 1;
    const dy = iy_max - iy_min + 1;
    const dz = iz_max - iz_min + 1;

    if (dx < 2 || dy < 2 || dz < 2) {
        console.error("Dataset is too small for 3D visualization.");
        return;
    }

    // Show Loading Indicator
    let loadingEl = document.getElementById('loading_3d');
    if (loadingEl) loadingEl.style.display = 'block';

    // Delay to allow UI to update
    setTimeout(() => {
        // Double check canvas visibility/size
        const canvas = document.getElementById("canvas_3d");
        if (canvas) {
            if (canvas.width === 0) canvas.width = canvas.parentElement.clientWidth;
            if (canvas.height === 0) canvas.height = canvas.parentElement.clientHeight;
        }

        // 2. Extract Real Data
        console.log(`Extracting 3D Region: ${dx}x${dy}x${dz} (Vol: ${dx * dy * dz})`);

        const size = dx * dy * dz;
        let volumeData;
        const s0 = spectra_3d[0];
        const isMasterContiguous = (
            window.master_3d_buffer &&
            s0 && s0.raw_data &&
            s0.raw_data.buffer === window.master_3d_buffer &&
            ix_min === 0 && ix_max === s0.n_direct - 1 &&
            iy_min === 0 && iy_max === s0.n_indirect - 1 &&
            iz_min === 0 && iz_max === spectra_3d.length - 1 &&
            (window.master_3d_buffer.byteLength >= s0.raw_data.byteOffset + size * 4)
        );

        if (isMasterContiguous) {
            console.log(`[3D] Establishing zero-copy Float32Array view directly on master_3d_buffer for volume data (${size} floats)`);
            volumeData = new Float32Array(window.master_3d_buffer, s0.raw_data.byteOffset, size);
        } else {
            console.log(`[3D] Extracting volume data via fast slice-chunked copy (${size} floats)`);
            volumeData = new Float32Array(size);
            const planePoints = dx * dy;
            let ptr = 0;
            for (let z = 0; z < dz; z++) {
                let slice_idx = iz_min + z;
                let s = spectra_3d[slice_idx];
                if (s && s.raw_data) {
                    if (ix_min === 0 && dx === s.n_direct && iy_min === 0 && dy === s.n_indirect && s.raw_data.length >= planePoints) {
                        volumeData.set(s.raw_data.subarray(0, planePoints), ptr);
                        ptr += planePoints;
                    } else {
                        for (let y = 0; y < dy; y++) {
                            let gy = iy_min + y;
                            let row_offset = gy * s.n_direct;
                            for (let x = 0; x < dx; x++) {
                                let gx = ix_min + x;
                                if (gx >= 0 && gx < s.n_direct && gy >= 0 && gy < s.n_indirect) {
                                    volumeData[ptr++] = s.raw_data[row_offset + gx];
                                } else {
                                    volumeData[ptr++] = 0;
                                }
                            }
                        }
                    }
                } else {
                    ptr += planePoints;
                }
            }
        }

        // Fast Stats: inspect precomputed slice min/max
        let minVal = Infinity, maxVal = -Infinity;
        let hasSliceMinMax = false;
        if (spectra_3d && spectra_3d.length > 0) {
            hasSliceMinMax = true;
            for (let z = 0; z < dz; z++) {
                let s = spectra_3d[iz_min + z];
                if (s && typeof s.spectral_min === 'number' && typeof s.spectral_max === 'number') {
                    if (s.spectral_min < minVal) minVal = s.spectral_min;
                    if (s.spectral_max > maxVal) maxVal = s.spectral_max;
                } else {
                    hasSliceMinMax = false;
                    break;
                }
            }
        }
        if (!hasSliceMinMax || !isFinite(minVal) || !isFinite(maxVal)) {
            minVal = Infinity; maxVal = -Infinity;
            for (let i = 0; i < volumeData.length; i++) {
                const v = volumeData[i];
                if (isFinite(v)) {
                    if (v < minVal) minVal = v;
                    if (v > maxVal) maxVal = v;
                }
            }
        }

        const noise = s0.noise_level || (maxVal / 100);

        current_volume_data = {
            data: volumeData,
            dims: { x: dx, y: dy, z: dz },
            min: minVal,
            max: maxVal,
            noise: noise,
            recon_data: build_reconstructed_volume_data({ x: dx, y: dy, z: dz })
        };

        setup_sliders();
        update_3d_view();

    }, 50);
}

/**
 * Setups sliders.
 */
function setup_sliders() {
    if (!current_volume_data) return;

    const data = current_volume_data;
    const noise = data.noise;
    const maxVal = data.max;

    // Range: 3.0 * noise to 20.0 * noise
    // Expand range to accommodate literal values if needed
    const minRange = Math.min(1.0, 3.0 * noise);
    const maxRange = Math.max(100.0, 20.0 * noise);

    // Step size
    const step = (maxRange - minRange) / 200;

    const inputSolid = document.getElementById("iso_solid_level");
    const inputWire = document.getElementById("iso_wire_level");

    if (inputSolid && inputWire) {
        inputSolid.min = minRange;
        inputSolid.max = maxRange;
        inputSolid.step = step;
        inputSolid.value = (20.0 * noise).toExponential(4);

        inputWire.min = minRange;
        inputWire.max = maxRange;
        inputWire.step = step;
        inputWire.value = (10.0 * noise).toExponential(4);
    }

    const sliderPeak = document.getElementById("iso_peak_slider");
    const inputPeak = document.getElementById("iso_peak_input");

    if (sliderPeak && inputPeak) {
        sliderPeak.oninput = function () {
            inputPeak.value = this.value;
        };
        sliderPeak.onchange = function () {
            inputPeak.value = this.value;
            update_3d_view();
        };

        inputPeak.oninput = function () {
            sliderPeak.value = this.value;
        };
        inputPeak.onchange = function () {
            sliderPeak.value = this.value;
            update_3d_view();
        };
    }
}

/**
 * Updates 3D view.
 */
function update_3d_view() {
    if (!current_volume_data) return;

    let loadingEl = document.getElementById('loading_3d');
    if (loadingEl) loadingEl.style.display = 'block';

    // Allow UI update
    setTimeout(() => {
        const data = current_volume_data;

        const inputSolid = document.getElementById("iso_solid_level");
        const inputWire = document.getElementById("iso_wire_level");
        const sliderPeak = document.getElementById("iso_peak_slider");

        const isoSolid = parseFloat(inputSolid.value);
        const isoWire = parseFloat(inputWire.value);

        console.log(`Generating Meshes. Solid: ${isoSolid}, Wire: ${isoWire}`);

        let meshSolid, meshWire;
        let meshSolid_recon = null, meshWire_recon = null;

        try {
            meshSolid = MarchingCubes.compute(data.data, data.dims, isoSolid);
            meshWire = MarchingCubes.compute(data.data, data.dims, isoWire);

            // Reconstructed processing
            if (theoretical_spectra_3d && theoretical_spectra_3d.length > 0) {
                if (!data.recon_data || data.recon_data.length !== (data.dims.x * data.dims.y * data.dims.z)) {
                    data.recon_data = build_reconstructed_volume_data(data.dims);
                }
                if (data.recon_data) {
                    meshSolid_recon = MarchingCubes.compute(data.recon_data, data.dims, isoSolid);
                    meshWire_recon = MarchingCubes.compute(data.recon_data, data.dims, isoWire);
                }
            }
        } catch (err) {
            console.error(err);
            if (loadingEl) loadingEl.style.display = 'none';
            return;
        }

        // Center Meshes
        function centerMesh(mesh, d) {
            const cx = d.x / 2;
            const cy = d.y / 2;
            const cz = d.z / 2;
            const maxDim = Math.max(d.x, d.y, d.z);
            const scale = 2.0 / maxDim;

            for (let i = 0; i < mesh.vertices.length; i += 3) {
                mesh.vertices[i] = (mesh.vertices[i] - cx) * scale;
                mesh.vertices[i + 1] = (mesh.vertices[i + 1] - cy) * scale;
                mesh.vertices[i + 2] = (mesh.vertices[i + 2] - cz) * scale;
            }
        }
        centerMesh(meshSolid, data.dims);
        centerMesh(meshWire, data.dims);

        if (meshSolid_recon) centerMesh(meshSolid_recon, data.dims);
        if (meshWire_recon) centerMesh(meshWire_recon, data.dims);

        // Generate Axes
        const dx = data.dims.x;
        const dy = data.dims.y;
        const dz = data.dims.z;
        const maxDim = Math.max(dx, dy, dz);
        const cylinderRadius = maxDim * 0.01;

        let meshAxisX = createCylinder({ x: 0, y: 0, z: 0 }, { x: dx, y: 0, z: 0 }, cylinderRadius);
        let meshAxisY = createCylinder({ x: 0, y: 0, z: 0 }, { x: 0, y: dy, z: 0 }, cylinderRadius);
        let meshAxisZ = createCylinder({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: dz }, cylinderRadius);

        centerMesh(meshAxisX, data.dims);
        centerMesh(meshAxisY, data.dims);
        centerMesh(meshAxisZ, data.dims);

        // Generate Peak Spheres
        let meshPeaks = { vertices: new Float32Array(0), normals: new Float32Array(0), color: [0.0, 1.0, 0.0, 1.0], mode: 'TRIANGLES' }; // Green opaque spheres
        if (typeof theoretical_peaks_data !== 'undefined' && theoretical_peaks_data.length > 0 && spectra_3d.length > 0) {
            let s0 = spectra_3d[0];
            let z_start = s0.z_ppm_start || 0;
            let z_step = s0.z_ppm_step || 1;

            const cx = dx / 2;
            const cy = dy / 2;
            const cz = dz / 2;
            const scale = 2.0 / maxDim;
            const peakSize = sliderPeak ? parseFloat(sliderPeak.value) : 0.03;

            let allVerts = [];
            let allNorms = [];

            // A single sphere template
            let templatePeak = createSphere(peakSize, 10, 10);

            let s0_z_start = s0.z_ppm_start !== undefined ? s0.z_ppm_start : 0;
            let s0_z_step = s0.z_ppm_step !== undefined ? s0.z_ppm_step : 1;

            for (let i = 0; i < theoretical_peaks_data.length; i++) {
                let p = theoretical_peaks_data[i];

                // If ppm values are provided, use them to calculate the exact index for mesh rendering
                // Otherwise fallback to subtracting 1 from the 1-based index
                let idx_x = p.x_ppm !== undefined ? (p.x_ppm - s0.x_ppm_start) / s0.x_ppm_step : p.x - 1;
                let idx_y = p.y_ppm !== undefined ? (p.y_ppm - s0.y_ppm_start) / s0.y_ppm_step : p.y - 1;
                let idx_z = p.z_ppm !== undefined ? (p.z_ppm - s0_z_start) / s0_z_step : p.z - 1;

                // Mesh space coords
                let meshX = (idx_x - cx) * scale;
                let meshY = (idx_y - cy) * scale;
                let meshZ = (idx_z - cz) * scale;

                if (i === 0) {
                    console.log(`Peak 0: DataCoord(${p.x.toFixed(2)},${p.y.toFixed(2)},${p.z.toFixed(2)}) -> Idx(${idx_x.toFixed(1)},${idx_y.toFixed(1)},${idx_z.toFixed(1)}) -> Mesh(${meshX.toFixed(2)},${meshY.toFixed(2)},${meshZ.toFixed(2)})`);
                }

                // Stamp template peak at this location
                for (let i = 0; i < templatePeak.vertices.length; i += 3) {
                    allVerts.push(templatePeak.vertices[i] + meshX);
                    allVerts.push(templatePeak.vertices[i + 1] + meshY);
                    allVerts.push(templatePeak.vertices[i + 2] + meshZ);
                    // Normals are the same for translations
                    allNorms.push(templatePeak.normals[i], templatePeak.normals[i + 1], templatePeak.normals[i + 2]);
                }
            }
            meshPeaks.vertices = new Float32Array(allVerts);
            meshPeaks.normals = new Float32Array(allNorms);
        }

        // Generate Partition Bounds Prism
        let meshBoundsCylinders = [];
        if (typeof partition_bounds_data !== 'undefined' && partition_bounds_data !== null) {
            let x0 = partition_bounds_data.x[0];
            let x1 = partition_bounds_data.x[1];
            let y0 = partition_bounds_data.y[0];
            let y1 = partition_bounds_data.y[1];
            let z0 = partition_bounds_data.z[0];
            let z1 = partition_bounds_data.z[1];

            // Edges of the box
            let edges = [
                // Bottom Z0
                [{ x: x0, y: y0, z: z0 }, { x: x1, y: y0, z: z0 }],
                [{ x: x1, y: y0, z: z0 }, { x: x1, y: y1, z: z0 }],
                [{ x: x1, y: y1, z: z0 }, { x: x0, y: y1, z: z0 }],
                [{ x: x0, y: y1, z: z0 }, { x: x0, y: y0, z: z0 }],
                // Top Z1
                [{ x: x0, y: y0, z: z1 }, { x: x1, y: y0, z: z1 }],
                [{ x: x1, y: y0, z: z1 }, { x: x1, y: y1, z: z1 }],
                [{ x: x1, y: y1, z: z1 }, { x: x0, y: y1, z: z1 }],
                [{ x: x0, y: y1, z: z1 }, { x: x0, y: y0, z: z1 }],
                // Vertical Z edges
                [{ x: x0, y: y0, z: z0 }, { x: x0, y: y0, z: z1 }],
                [{ x: x1, y: y0, z: z0 }, { x: x1, y: y0, z: z1 }],
                [{ x: x1, y: y1, z: z0 }, { x: x1, y: y1, z: z1 }],
                [{ x: x0, y: y1, z: z0 }, { x: x0, y: y1, z: z1 }]
            ];

            for (let edge of edges) {
                // Use a much thinner cylinder for the bounds (e.g., 20% of max cylinder radius)
                let m = createCylinder(edge[0], edge[1], cylinderRadius * 0.2);
                centerMesh(m, data.dims);
                meshBoundsCylinders.push(m);
            }
        }        // Render
        if (!iso_renderer) {
            iso_renderer = new IsoSurfaceRenderer("canvas_3d");
            iso_renderer.onCameraChange = function (cam) {
                if (iso_renderer_recon) iso_renderer_recon.setCameraState(cam);
            };
            iso_renderer.onPeakPicked = function (intersectionPoint) {
                handle3DPeakPicked(intersectionPoint, "Experimental");
            };
        }
        if (!iso_renderer_recon) {
            iso_renderer_recon = new IsoSurfaceRenderer("canvas_3d_recon");
            iso_renderer_recon.onCameraChange = function (cam) {
                if (iso_renderer) iso_renderer.setCameraState(cam);
            };
            iso_renderer_recon.onPeakPicked = function (intersectionPoint) {
                handle3DPeakPicked(intersectionPoint, "Reconstructed");
            };
        }

        if (iso_renderer && iso_renderer.gl) {
            let meshes = [];

            // Add peaks (Opaque green spheres) - Render Opaque first!
            if (meshPeaks && meshPeaks.vertices && meshPeaks.vertices.length > 0) {
                meshes.push(meshPeaks);
            }

            // Axes (Opaque) - Render Opaque first!
            meshes.push(
                { vertices: meshAxisX.vertices, normals: meshAxisX.normals, color: [1.0, 0.0, 0.0, 1.0], mode: 'TRIANGLES' },
                { vertices: meshAxisY.vertices, normals: meshAxisY.normals, color: [0.0, 1.0, 0.0, 1.0], mode: 'TRIANGLES' },
                { vertices: meshAxisZ.vertices, normals: meshAxisZ.normals, color: [0.0, 0.0, 1.0, 1.0], mode: 'TRIANGLES' }
            );

            // Add Bounds Prism (Opaque)
            if (meshBoundsCylinders.length > 0) {
                for (let m of meshBoundsCylinders) {
                    meshes.push({
                        vertices: m.vertices,
                        normals: m.normals,
                        color: [1.0, 0.0, 0.0, 1.0], // Red
                        mode: 'TRIANGLES'
                    });
                }
            }

            // Transparent Surfaces - Render Last!
            meshes.push(
                {
                    vertices: meshSolid.vertices,
                    normals: meshSolid.normals,
                    color: [1.0, 0.0, 0.0, 0.1], // Red Solid (50% transparent)
                    mode: 'TRIANGLES',
                    name: 'solid_red'
                },
                {
                    vertices: meshWire.vertices,
                    normals: meshWire.normals,
                    color: [0.0, 0.0, 1.0, 0.3], // Blue Wireframe (Requested)
                    mode: 'LINES',
                    name: 'wire_blue'
                }
            );

            iso_renderer.updateGeometry(meshes);
            iso_renderer.render();
        }

        if (iso_renderer_recon && iso_renderer_recon.gl) {
            let meshes_recon = [];

            // Axes (Opaque)
            meshes_recon.push(
                { vertices: meshAxisX.vertices, normals: meshAxisX.normals, color: [1.0, 0.0, 0.0, 1.0], mode: 'TRIANGLES' },
                { vertices: meshAxisY.vertices, normals: meshAxisY.normals, color: [0.0, 1.0, 0.0, 1.0], mode: 'TRIANGLES' },
                { vertices: meshAxisZ.vertices, normals: meshAxisZ.normals, color: [0.0, 0.0, 1.0, 1.0], mode: 'TRIANGLES' }
            );

            // Add Bounds Prism (Opaque)
            if (meshBoundsCylinders.length > 0) {
                for (let m of meshBoundsCylinders) {
                    meshes_recon.push({
                        vertices: m.vertices,
                        normals: m.normals,
                        color: [1.0, 0.0, 0.0, 1.0],
                        mode: 'TRIANGLES'
                    });
                }
            }

            // Transparent Surfaces - Render Last!
            if (meshSolid_recon && meshWire_recon) {
                meshes_recon.push(
                    {
                        vertices: meshSolid_recon.vertices,
                        normals: meshSolid_recon.normals,
                        color: [1.0, 0.0, 0.0, 0.1], // Red Solid (50% transparent)
                        mode: 'TRIANGLES',
                        name: 'solid_red'
                    },
                    {
                        vertices: meshWire_recon.vertices,
                        normals: meshWire_recon.normals,
                        color: [0.0, 0.0, 1.0, 0.3], // Blue Wireframe (Requested)
                        mode: 'LINES',
                        name: 'wire_blue'
                    }
                );
            }

            iso_renderer_recon.updateGeometry(meshes_recon);
            iso_renderer_recon.render();
        }

        if (loadingEl) loadingEl.style.display = 'none';

    }, 20);
}


/**
 * Resets 3D view.
 */
function reset_3d_view() {
    if (iso_renderer) {
        iso_renderer.resetView();
    }
    if (iso_renderer_recon) {
        iso_renderer_recon.resetView();
    }
}

/**
 * Downloads the current view of the 3D experimental and reconstructed views (if exist) at 2x resolution.
 * The display is temporarily set to high resolution, rendered, captured, and restored synchronously
 * to avoid visual disruption or resizing on the screen.
 */
/**
 * Captures high-resolution PNG data URL from a 3D IsoSurfaceRenderer instance.
 * @param {IsoSurfaceRenderer} renderer - The renderer to capture.
 * @param {number} scale - Resolution multiplier (default: 2 for 2x retina/supersampling).
 * @returns {string|null} PNG data URL or null.
 */
function capture_3d_renderer_data_url(renderer, scale = 2) {
    if (!renderer || !renderer.canvas || !renderer.gl) return null;

    const originalResize = renderer.resize;
    try {
        if (scale && scale !== 1) {
            const w = renderer.canvas.clientWidth || renderer.canvas.width || 800;
            const h = renderer.canvas.clientHeight || renderer.canvas.height || 600;
            renderer.resize = function () {
                this.canvas.width = w * scale;
                this.canvas.height = h * scale;
                this.gl.viewport(0, 0, this.canvas.width, this.canvas.height);
            };
        }
        renderer.render();
        return renderer.canvas.toDataURL("image/png");
    } catch (e) {
        console.error("Failed to capture 3D view data URL:", e);
        return null;
    } finally {
        renderer.resize = originalResize;
        renderer.render();
    }
}

/**
 * Returns PNG data URL for either the experimental or predicted/reconstructed 3D view.
 * @param {string} type - 'exp' | 'theory' | 'recon' | 'predicted'
 * @param {number} scale - Resolution multiplier (default: 2)
 * @returns {string|null}
 */
function get_3d_view_data_url(type = "exp", scale = 2) {
    const isRecon = (type === "theory" || type === "recon" || type === "predicted" || type === "reconstructed");
    const renderer = isRecon ? iso_renderer_recon : iso_renderer;
    return capture_3d_renderer_data_url(renderer, scale);
}

/**
 * Downloads a single 3D view (either experimental or reconstructed/predicted).
 * @param {string} type - 'exp' | 'theory' | 'recon'
 * @param {string|null} filename - Output filename (defaults to 'exp.png' or 'theory.png')
 * @returns {boolean}
 */
function download_3d_view(type = "exp", filename = null) {
    const isRecon = (type === "theory" || type === "recon" || type === "predicted" || type === "reconstructed");
    const defaultName = isRecon ? "theory.png" : "exp.png";
    const outName = filename || defaultName;

    const dataURL = get_3d_view_data_url(type, 2);
    if (!dataURL) {
        alert("3D visualization not initialized for " + (isRecon ? "Reconstructed / Predicted" : "Experimental") + " view.");
        return false;
    }

    const link = document.createElement("a");
    link.download = outName;
    link.href = dataURL;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    return true;
}

/**
 * Downloads both 3D views (experimental and reconstructed/predicted) as separate PNG files.
 */
function download_3d_views() {
    let downloaded = false;

    // Capture Experimental 3D View
    if (iso_renderer) {
        if (download_3d_view("exp", "exp.png")) {
            downloaded = true;
        }
    }

    // Capture Reconstructed / Predicted 3D View (if available)
    if (theoretical_spectra_3d && theoretical_spectra_3d.length > 0 && iso_renderer_recon) {
        if (download_3d_view("theory", "theory.png")) {
            downloaded = true;
        }
    }

    if (!downloaded) {
        alert("No active 3D visualization to download.");
    }
}

function handle3DPeakPicked(pt, type = "Experimental") {
    if (!current_volume_data || !spectra_3d || spectra_3d.length === 0) return;
    let s0 = spectra_3d[0];
    let d = current_volume_data.dims;

    let cx = d.x / 2;
    let cy = d.y / 2;
    let cz = d.z / 2;
    let maxDim = Math.max(d.x, d.y, d.z);
    let scale = 2.0 / maxDim;

    // Convert from mesh space back to grid index coordinates
    let x_grid = pt[0] / scale + cx;
    let y_grid = pt[1] / scale + cy;
    let z_grid = pt[2] / scale + cz;

    // Calculate PPM values
    let ppm_x = s0.x_ppm_start + x_grid * s0.x_ppm_step;
    let ppm_y = s0.y_ppm_start + y_grid * s0.y_ppm_step;
    let ppm_z = s0.z_ppm_start + z_grid * s0.z_ppm_step;

    // Update UI on index_3d.html
    let peakInfoContainer = document.getElementById("picked_peak_container");
    let peakInfoSpan = document.getElementById("picked_peak_info");
    if (peakInfoSpan) {
        peakInfoSpan.innerHTML = `
            [${type}] X: ${ppm_x.toFixed(3)} ppm (${x_grid.toFixed(1)}), 
            Y: ${ppm_y.toFixed(3)} ppm (${y_grid.toFixed(1)}), 
            Z: ${ppm_z.toFixed(3)} ppm (${z_grid.toFixed(1)})
        `;
        if (peakInfoContainer) {
            peakInfoContainer.style.display = "flex";
        }
    }

    // Update active slice indices (clamped)
    let new_z = Math.max(0, Math.min(spectra_3d.length - 1, Math.round(z_grid)));
    let new_y = Math.max(0, Math.min(s0.n_indirect - 1, Math.round(y_grid)));
    let new_x = Math.max(0, Math.min(s0.n_direct - 1, Math.round(x_grid)));

    current_slice_index = new_z;
    current_y_index = new_y;
    current_x_index = new_x;

    // 1. Update XY slice
    draw_slice(current_slice_index, false);

    // 2. Update XZ slice slider & label, then refresh
    let slider_xz = document.getElementById("slider_xz");
    let val_xz = document.getElementById("val_xz");
    if (slider_xz) {
        slider_xz.value = current_y_index;
    }
    if (val_xz) {
        let ppm_y_slice = s0.y_ppm_start + (current_y_index * s0.y_ppm_step);
        val_xz.innerText = (current_y_index + 1) + "/" + s0.n_indirect + " (" + ppm_y_slice.toFixed(3) + " ppm)";
    }
    refresh_xz_view();

    // 3. Update YZ slice slider & label, then refresh
    let slider_yz = document.getElementById("slider_yz");
    let val_yz = document.getElementById("val_yz");
    if (slider_yz) {
        slider_yz.value = current_x_index;
    }
    if (val_yz) {
        let ppm_x_slice = s0.x_ppm_start + (current_x_index * s0.x_ppm_step);
        val_yz.innerText = (current_x_index + 1) + "/" + s0.n_direct + " (" + ppm_x_slice.toFixed(3) + " ppm)";
    }
    refresh_yz_view();

    // 4. Pan all three 2D plots to center on the picked coordinate
    if (main_plot) {
        main_plot.pan_to_center_ppm('x', ppm_x);
        main_plot.pan_to_center_ppm('y', ppm_y);
    }
    if (main_plot_xz) {
        main_plot_xz.pan_to_center_ppm('x', ppm_x);
        main_plot_xz.pan_to_center_ppm('y', ppm_z);
    }
    if (main_plot_yz) {
        main_plot_yz.pan_to_center_ppm('x', ppm_z);
        main_plot_yz.pan_to_center_ppm('y', ppm_y);
    }

    // 5. Sync crosshairs across views
    update_3d_crosshairs();
}

function set_weak_fitted_peaks_text(text) {
    weak_fitted_peaks_text_data = text;
    document.getElementById("button_download_weak_peaks_list").disabled = !text;
}

/**
 * Downloads a fitted peak list as a .txt file.
 */
function download_fitted_peaks_list(weak = false) {
    const peaksText = weak ? weak_fitted_peaks_text_data : fitted_peaks_text_data;
    if (!peaksText) {
        alert("No peak list available to download.");
        return;
    }

    let blob = new Blob([peaksText], { type: "text/plain;charset=utf-8" });
    let a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = weak ? "3d_fit_weak_peaks.txt" : "peaks_list.txt";
    a.click();
}

/**
 * Centers 3D on crosshair.
 */
function center_3d_on_crosshair() {
    if (!iso_renderer || !current_volume_data) return;

    // Get Plots
    // Assumes global variables main_plot (XY) and main_plot_xz (XZ)
    if (!main_plot || !main_plot_xz) {
        alert("2D plots are not initialized.");
        return;
    }

    // Get View Center (PPM) from 2D Plots
    // XY Plot
    let x_domain = main_plot.xRange.domain();
    let y_domain = main_plot.yRange.domain();
    let x_ppm = (x_domain[0] + x_domain[1]) / 2.0;
    let y_ppm = (y_domain[0] + y_domain[1]) / 2.0;

    // XZ Plot (Z is Y-axis of XZ)
    let z_domain = main_plot_xz.yRange.domain();
    let z_ppm = (z_domain[0] + z_domain[1]) / 2.0;

    // Convert to Data Indices
    // Indices are 0-based.
    // x_ppm = start + index * step
    // index = (x_ppm - start) / step
    const data = current_volume_data;

    if (!spectra_3d || spectra_3d.length === 0) return;
    const s0 = spectra_3d[0]; // Reference spectrum for X/Y dims

    // X Index (Direct)
    let idx_x = (x_ppm - s0.x_ppm_start) / s0.x_ppm_step;
    // Y Index (Indirect)
    let idx_y = (y_ppm - s0.y_ppm_start) / s0.y_ppm_step;
    // Z Index
    let z_start = s0.z_ppm_start || 0;
    let z_step = s0.z_ppm_step || 1;
    let idx_z = (z_ppm - z_start) / z_step;

    // Convert to Mesh Coordinates
    // centerMesh logic:
    // cx = dx / 2, cy = dy / 2, cz = dz / 2
    // val = (val - cx) * scale

    const dx = data.dims.x;
    const dy = data.dims.y;
    const dz = data.dims.z;

    const cx = dx / 2;
    const cy = dy / 2;
    const cz = dz / 2;

    const maxDim = Math.max(dx, dy, dz);
    const scale = 2.0 / maxDim;

    let meshX = (idx_x - cx) * scale;
    let meshY = (idx_y - cy) * scale;
    let meshZ = (idx_z - cz) * scale;

    console.log(`Centering on View Center: PPM(${x_ppm.toFixed(2)}, ${y_ppm.toFixed(2)}, ${z_ppm.toFixed(2)}) -> Idx(${idx_x.toFixed(1)}, ${idx_y.toFixed(1)}, ${idx_z.toFixed(1)}) -> Mesh(${meshX.toFixed(2)}, ${meshY.toFixed(2)}, ${meshZ.toFixed(2)})`);

    if (iso_renderer) iso_renderer.centerView(meshX, meshY, meshZ);
    if (iso_renderer_recon) iso_renderer_recon.centerView(meshX, meshY, meshZ);
}

/**
 * Centers 3D on slices.
 */
function center_3d_on_slices() {
    if (!iso_renderer || !current_volume_data) return;

    // Use current slice indices directly
    let idx_x = current_x_index;
    let idx_y = current_y_index;
    let idx_z = current_slice_index;

    const data = current_volume_data;
    const dx = data.dims.x;
    const dy = data.dims.y;
    const dz = data.dims.z;

    const cx = dx / 2;
    const cy = dy / 2;
    const cz = dz / 2;

    const maxDim = Math.max(dx, dy, dz);
    const scale = 2.0 / maxDim;

    let meshX = (idx_x - cx) * scale;
    let meshY = (idx_y - cy) * scale;
    let meshZ = (idx_z - cz) * scale;

    console.log(`Centering on Slices: Idx(${idx_x}, ${idx_y}, ${idx_z}) -> Mesh(${meshX.toFixed(2)}, ${meshY.toFixed(2)}, ${meshZ.toFixed(2)})`);

    if (iso_renderer) iso_renderer.centerView(meshX, meshY, meshZ);
    if (iso_renderer_recon) iso_renderer_recon.centerView(meshX, meshY, meshZ);
}



/**
 * Create a simple cylinder mesh
 */
function createCylinder(start, end, radius) {
    let vertices = [];
    let normals = [];

    // Vector along cylinder axis
    let dx = end.x - start.x;
    let dy = end.y - start.y;
    let dz = end.z - start.z;
    let len = Math.sqrt(dx * dx + dy * dy + dz * dz);

    // Normalize axis
    if (len < 0.0001) return { vertices: new Float32Array(0), normals: new Float32Array(0) };

    // Basis vectors for circle (plane perpendicular to axis)
    // Arbitrary vector not parallel to axis
    let ax = Math.abs(dx), ay = Math.abs(dy), az = Math.abs(dz);
    let p = { x: 0, y: 0, z: 0 };
    if (ax <= ay && ax <= az) p.x = 1;
    else if (ay <= ax && ay <= az) p.y = 1;
    else p.z = 1;

    // u = cross(axis, p)
    let ux = dy * p.z - dz * p.y;
    let uy = dz * p.x - dx * p.z;
    let uz = dx * p.y - dy * p.x;
    // normalize u
    let ulen = Math.sqrt(ux * ux + uy * uy + uz * uz);
    ux /= ulen; uy /= ulen; uz /= ulen;

    // v = cross(axis, u)
    // axis is (dx, dy, dz) but not normalized? Cross product should use normalized axis for orthogonal consistency,
    // NO, we want orthogonal to axis vector.
    // Let's normalize axis first for basis calc
    let ndx = dx / len, ndy = dy / len, ndz = dz / len;
    let vx = ndy * uz - ndz * uy;
    let vy = ndz * ux - ndx * uz;
    let vz = ndx * uy - ndy * ux;

    // Generate segments
    let segments = 32; // smoothness
    for (let i = 0; i < segments; i++) {
        let theta = (i / segments) * 2 * Math.PI;
        let theta2 = ((i + 1) / segments) * 2 * Math.PI;

        let c1 = Math.cos(theta), s1 = Math.sin(theta);
        let c2 = Math.cos(theta2), s2 = Math.sin(theta2);

        // Points on circle at Start
        let p1x_s = start.x + radius * (c1 * ux + s1 * vx);
        let p1y_s = start.y + radius * (c1 * uy + s1 * vy);
        let p1z_s = start.z + radius * (c1 * uz + s1 * vz);

        let p2x_s = start.x + radius * (c2 * ux + s2 * vx);
        let p2y_s = start.y + radius * (c2 * uy + s2 * vy);
        let p2z_s = start.z + radius * (c2 * uz + s2 * vz);

        // Points on circle at End
        let p1x_e = end.x + radius * (c1 * ux + s1 * vx);
        let p1y_e = end.y + radius * (c1 * uy + s1 * vy);
        let p1z_e = end.z + radius * (c1 * uz + s1 * vz);

        let p2x_e = end.x + radius * (c2 * ux + s2 * vx);
        let p2y_e = end.y + radius * (c2 * uy + s2 * vy);
        let p2z_e = end.z + radius * (c2 * uz + s2 * vz);

        // Normals (radial outward)
        // Same for start/end
        let n1x = c1 * ux + s1 * vx;
        let n1y = c1 * uy + s1 * vy;
        let n1z = c1 * uz + s1 * vz;

        let n2x = c2 * ux + s2 * vx;
        let n2y = c2 * uy + s2 * vy;
        let n2z = c2 * uz + s2 * vz;

        // Quad 1: p1_s, p2_s, p1_e
        vertices.push(p1x_s, p1y_s, p1z_s); normals.push(n1x, n1y, n1z);
        vertices.push(p2x_s, p2y_s, p2z_s); normals.push(n2x, n2y, n2z);
        vertices.push(p1x_e, p1y_e, p1z_e); normals.push(n1x, n1y, n1z);

        // Quad 2: p2_s, p2_e, p1_e
        vertices.push(p2x_s, p2y_s, p2z_s); normals.push(n2x, n2y, n2z);
        vertices.push(p2x_e, p2y_e, p2z_e); normals.push(n2x, n2y, n2z);
        vertices.push(p1x_e, p1y_e, p1z_e); normals.push(n1x, n1y, n1z);
    }

    return {
        vertices: new Float32Array(vertices),
        normals: new Float32Array(normals)
    };
}

/**
 * Create a simple sphere mesh
 * @param {number} radius Radius of the sphere
 * @param {number} latBands Number of latitude bands
 * @param {number} longBands Number of longitude bands
 * @returns { vertices: Float32Array, normals: Float32Array }
 */
function createSphere(radius, latBands = 10, longBands = 10) {
    let vertices = [];
    let normals = [];

    for (let latNumber = 0; latNumber <= latBands; latNumber++) {
        let theta = latNumber * Math.PI / latBands;
        let sinTheta = Math.sin(theta);
        let cosTheta = Math.cos(theta);

        for (let longNumber = 0; longNumber <= longBands; longNumber++) {
            let phi = longNumber * 2 * Math.PI / longBands;
            let sinPhi = Math.sin(phi);
            let cosPhi = Math.cos(phi);

            let x = cosPhi * sinTheta;
            let y = cosTheta;
            let z = sinPhi * sinTheta;

            normals.push(x, y, z);
            vertices.push(radius * x, radius * y, radius * z);
        }
    }

    let indexData = [];
    for (let latNumber = 0; latNumber < latBands; latNumber++) {
        for (let longNumber = 0; longNumber < longBands; longNumber++) {
            let first = (latNumber * (longBands + 1)) + longNumber;
            let second = first + longBands + 1;

            // Reverse winding order to CCW (first, first+1, second) instead of (first, second, first+1)
            indexData.push(first, first + 1, second);
            indexData.push(second, first + 1, second + 1);
        }
    }

    // Convert from indexed to flat unindexed for WebGL renderer which expects TRIANGLES mode
    let flatVertices = [];
    let flatNormals = [];

    for (let i = 0; i < indexData.length; i++) {
        let idx = indexData[i];
        flatVertices.push(
            vertices[idx * 3],
            vertices[idx * 3 + 1],
            vertices[idx * 3 + 2]
        );
        flatNormals.push(
            normals[idx * 3],
            normals[idx * 3 + 1],
            normals[idx * 3 + 2]
        );
    }

    return {
        vertices: new Float32Array(flatVertices),
        normals: new Float32Array(flatNormals)
    };
}

/**
 * Create a simple pyramid mesh (4 sides + square base = 6 triangles)
 * @param {number} size Size of the pyramid
 * @returns { vertices: Float32Array, normals: Float32Array }
 */
function createPyramid(size) {
    let s = size / 2;
    let vertices = [
        // Front face (CCW)
        s, -s, s,
        -s, -s, s,
        0, s, 0,
        // Right face
        s, -s, -s,
        s, -s, s,
        0, s, 0,
        // Back face
        -s, -s, -s,
        s, -s, -s,
        0, s, 0,
        // Left face
        -s, -s, s,
        -s, -s, -s,
        0, s, 0,
        // Base Triangle 1
        -s, -s, -s,
        -s, -s, s,
        s, -s, s,
        // Base Triangle 2
        -s, -s, -s,
        s, -s, s,
        s, -s, -s
    ];

    let normals = [];
    for (let i = 0; i < vertices.length; i += 9) {
        let ax = vertices[i + 3] - vertices[i];
        let ay = vertices[i + 4] - vertices[i + 1];
        let az = vertices[i + 5] - vertices[i + 2];

        let bx = vertices[i + 6] - vertices[i];
        let by = vertices[i + 7] - vertices[i + 1];
        let bz = vertices[i + 8] - vertices[i + 2];

        // Normal = A x B
        let nx = ay * bz - az * by;
        let ny = az * bx - ax * bz;
        let nz = ax * by - ay * bx;

        let len = Math.sqrt(nx * nx + ny * ny + nz * nz);
        if (len === 0) len = 1;
        nx /= len; ny /= len; nz /= len;

        normals.push(nx, ny, nz);
        normals.push(nx, ny, nz);
        normals.push(nx, ny, nz);
    }

    return {
        vertices: new Float32Array(vertices),
        normals: new Float32Array(normals)
    };
}

// Appended 3D Processing logic

var web_worker_3d = null;
var web_worker_smile_3d = null;

function release_web_worker_3d() {
    if (web_worker_3d) {
        web_worker_3d.onmessage = null;
        web_worker_3d.onerror = null;
        web_worker_3d.terminate();
        web_worker_3d = null;
        console.log('[3D] web_worker_3d terminated and linear memory released.');
    }
}

function get_or_create_web_worker_3d() {
    if (web_worker_3d) return web_worker_3d;
    web_worker_3d = new Worker('./js/webass_3d.js?v=20261214_2');
    web_worker_3d.onmessage = handle_webass_3d_message;
    web_worker_3d.onerror = function (err) {
        console.error('[3D][worker] error', err);
        append_3d_log('[worker-error] ' + (err && err.message ? err.message : String(err)));
        set_loading_buttons_state(false);
        release_web_worker_3d();
    };
    return web_worker_3d;
}

function release_web_worker_smile_3d() {
    if (web_worker_smile_3d) {
        web_worker_smile_3d.onmessage = null;
        web_worker_smile_3d.onerror = null;
        web_worker_smile_3d.terminate();
        web_worker_smile_3d = null;
        console.log('[3D] web_worker_smile_3d terminated and linear memory released.');
    }
}

function get_or_create_web_worker_smile_3d() {
    if (web_worker_smile_3d) return web_worker_smile_3d;
    web_worker_smile_3d = new Worker('./js/webass_smile.js');
    web_worker_smile_3d.onmessage = handle_webass_smile_3d_message;
    web_worker_smile_3d.onerror = function (err) {
        console.error('[3D][smile-worker] error', err);
        const msg = (err && (err.message || (err.error && err.error.message))) || String(err);
        append_3d_log('[smile-worker-error] ' + msg);
        const msgEl = document.getElementById('webassembly_message');
        if (msgEl) {
            msgEl.innerText = 'SMILE worker error: ' + msg;
        }
        set_loading_buttons_state(false);
        release_web_worker_smile_3d();
    };
    return web_worker_smile_3d;
}
var fid_drop_process_3d = null;
var ft3_drop_process_3d = null;
var pending_nus_cfg_3d = null;
// Debug-only mode flag kept for future use.
var debug2_smile_only_3d = false;

/**
 * Downloads binary file.
 *
 * @param {any} dataBytes - Data bytes
 * @param {any} filename - Filename
 */
function download_binary_file(dataBytes, filename) {
    const bytes = dataBytes instanceof Uint8Array ? dataBytes : new Uint8Array(dataBytes);
    const blob = new Blob([bytes], { type: 'application/octet-stream' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
}

document.addEventListener('DOMContentLoaded', function () {
    // Workers are now instantiated on-demand and terminated after jobs to release WebAssembly memory

    const clearLogBtn = document.getElementById('button_clear_log_3d');
    if (clearLogBtn) {
        clearLogBtn.addEventListener('click', function () {
            clear_3d_log();
        });
    }

    if (typeof file_drop_processor !== 'undefined') {
        fid_drop_process_3d = new file_drop_processor()
            .drop_area('input_files')
            .files_name(["acqu2s", "acqu3s", "acqus", "ser", "fid", "nuslist"])
            .files_id(["acquisition_file2", "acquisition_file3", "acquisition_file", "fid_file", "fid_file", "nuslist_file"])
            .file_extension([])
            .required_files([0, 2, 3])
            .click_to_select_folder()
            .init();

        ft3_drop_process_3d = new file_drop_processor()
            .drop_area('drop_area_ft3')
            .files_name([])
            .files_id(["userfile_ft3"])
            .file_extension(["*"])
            .init();
    }

    const fid_area = document.getElementById("fid_file_area");
    if (fid_area) {
        fid_area.addEventListener("dragenter", (e) => {
            e.preventDefault();
            const btn = document.getElementById("button_minimize_fid_area");
            if (btn && btn.innerText === "+") {
                minimize_fid_area(btn);
            }
        });
        fid_area.addEventListener("dragover", (e) => {
            e.preventDefault();
        });
    }

    let fid3dForm = document.getElementById('fid_file_form');
    if (fid3dForm) {
        fid3dForm.addEventListener('submit', function (e) {
            e.preventDefault();
            load_fid_3d_file();
        });
    }
});

function minimize_fid_area(self) {
    let button_text = self.innerText;
    if (button_text === "-") {
        self.innerText = "+";
        document.getElementById("fid_file_area").style.height = "3rem";
        document.getElementById("fid_file_area").style.padding = "5px 10px";
        document.getElementById("fid_file_area").style.overflow = "clip";
    }
    else {
        self.innerText = "-";
        document.getElementById("fid_file_area").style.height = "auto";
        document.getElementById("fid_file_area").style.padding = "10px";
        document.getElementById("fid_file_area").style.overflow = "visible";
    }
}

const read_file_as_array_buffer = (file) => {
    return new Promise((resolve, reject) => {
        var reader = new FileReader();
        reader.onload = function () {
            resolve(reader.result);
        };
        reader.onerror = function (e) {
            reject("Error reading file");
        };
        reader.readAsArrayBuffer(file);
    });
};

/**
 * Builds 3D worker configuration from UI.
 */
function build_3d_worker_cfg_from_ui() {
    const parseTdPolynomialOrder = function () {
        const raw = document.getElementById('td_polynomial_order_3d').value || '';
        const parts = raw.trim().split(/[\s,]+/).filter(Boolean).map(function (v) {
            const n = parseInt(v, 10);
            return Number.isFinite(n) ? n : NaN;
        });
        if (parts.length >= 3 && Number.isFinite(parts[0]) && Number.isFinite(parts[1]) && Number.isFinite(parts[2])) {
            return [parts[0], parts[1], parts[2]];
        }
        return [4, -1, -1];
    };

    const parseFrqPolynomialOrder = function () {
        const raw = document.getElementById('frq_polynomial_order_3d').value || '';
        const parts = raw.trim().split(/[\s,]+/).filter(Boolean).map(function (v) {
            const n = parseInt(v, 10);
            return Number.isFinite(n) ? n : NaN;
        });
        if (parts.length >= 3 && Number.isFinite(parts[0]) && Number.isFinite(parts[1]) && Number.isFinite(parts[2])) {
            return [parts[0], parts[1], parts[2]];
        }
        return [-1, -1, -1];
    };

    return {
        zfDirect: parseInt(document.getElementById('zf_direct').value) || 1,
        zfIndirect1: parseInt(document.getElementById('zf_indirect1').value) || 1,
        zfIndirect2: parseInt(document.getElementById('zf_indirect2').value) || 1,
        apodDirect: document.getElementById('apodization_direct').value,
        apodIndirect1: document.getElementById('apodization_indirect1').value,
        apodIndirect2: document.getElementById('apodization_indirect2').value,
        phaseText: (function () {
            const auto = document.getElementById('normal_direct_dim_auto_phase_3d');
            const p0 = (auto && auto.checked) ? "0.0" : document.getElementById('phase_correction_direct_p0').value;
            const p1 = (auto && auto.checked) ? "0.0" : document.getElementById('phase_correction_direct_p1').value;
            return p0 + " " + p1 + " " +
                document.getElementById('phase_correction_indirect1_p0').value + " " +
                document.getElementById('phase_correction_indirect1_p1').value + " " +
                document.getElementById('phase_correction_indirect2_p0').value + " " +
                document.getElementById('phase_correction_indirect2_p1').value;
        })(),
        tdPolyOrder: parseTdPolynomialOrder(),
        frqPolyOrder: parseFrqPolynomialOrder(),
        inverse: [0, 0, 0],
        deleteImage: [
            (document.getElementById('keep_direct_imag_data_3d') && document.getElementById('keep_direct_imag_data_3d').checked) ? 0 : 1,
            1,
            1
        ],
        nusSerInflated: false,
        normalDirectDimAutoPhase: !!(document.getElementById('normal_direct_dim_auto_phase_3d') && document.getElementById('normal_direct_dim_auto_phase_3d').checked),
        nus_flatt_baseline: !!(document.getElementById('nus_flatt_baseline_3d') && document.getElementById('nus_flatt_baseline_3d').checked),
        extPpm: [
            parseFloat(document.getElementById('extract_direct_from').value),
            parseFloat(document.getElementById('extract_direct_to').value)
        ]
    };
}

/**
 * Parses indirect phase from configuration.
 *
 * @param {any} cfg - Configuration
 */
function parse_indirect_phase_from_cfg(cfg) {
    const parts = String((cfg && cfg.phaseText) || '').trim().split(/\s+/).map(function (v) {
        const n = parseFloat(v);
        return Number.isFinite(n) ? n : 0.0;
    });
    return {
        i1p0: parts.length > 2 ? parts[2] : 0.0,
        i1p1: parts.length > 3 ? parts[3] : 0.0,
        i2p0: parts.length > 4 ? parts[4] : 0.0,
        i2p1: parts.length > 5 ? parts[5] : 0.0
    };
}

/**
 * Parses apod string to smile axis args.
 *
 * @param {any} apodText - Apod text
 * @param {any} axisPrefix - Axis prefix
 */
function parse_apod_string_to_smile_axis_args(apodText, axisPrefix) {
    const tokens = String(apodText || '').trim().split(/\s+/).filter(Boolean);
    const fallback = {
        apod: 'SP',
        q1: '0.50',
        q2: '0.896',
        q3: '3.684',
        elb: '0.0',
        glb: '0.0'
    };

    if (tokens.length === 0 || tokens[0].toLowerCase() === 'none') {
        return '-' + axisPrefix + 'Apod ' + fallback.apod +
            ' -' + axisPrefix + 'Q1 ' + fallback.q1 +
            ' -' + axisPrefix + 'Q2 ' + fallback.q2 +
            ' -' + axisPrefix + 'Q3 ' + fallback.q3 +
            ' -' + axisPrefix + 'ELB ' + fallback.elb +
            ' -' + axisPrefix + 'GLB ' + fallback.glb;
    }

    const apodType = (tokens[0] || fallback.apod).toUpperCase();
    let q1 = fallback.q1;
    let q2 = fallback.q2;
    let q3 = fallback.q3;
    let elb = fallback.elb;
    let glb = fallback.glb;

    for (let i = 1; i < tokens.length - 1; i++) {
        const key = tokens[i].toLowerCase();
        const val = tokens[i + 1];
        if (key === 'off' || key === 'begin' || key === 'q1') {
            q1 = val;
        } else if (key === 'end' || key === 'q2') {
            q2 = val;
        } else if (key === 'pow' || key === 'q3') {
            q3 = val;
        } else if (key === 'elb') {
            elb = val;
        } else if (key === 'glb') {
            glb = val;
        }
    }

    return '-' + axisPrefix + 'Apod ' + apodType +
        ' -' + axisPrefix + 'Q1 ' + q1 +
        ' -' + axisPrefix + 'Q2 ' + q2 +
        ' -' + axisPrefix + 'Q3 ' + q3 +
        ' -' + axisPrefix + 'ELB ' + elb +
        ' -' + axisPrefix + 'GLB ' + glb;
}

/**
 * Reads FT3 FN modes from header.
 *
 * @param {any} ft3Bytes - FT3 bytes
 */
function read_ft3_fnmodes_from_header(ft3Bytes) {
    try {
        const bytes = ft3Bytes instanceof Uint8Array ? ft3Bytes : new Uint8Array(ft3Bytes || []);
        if (bytes.byteLength < 2048) {
            return { indirect1Fnmode: null, indirect2Fnmode: null };
        }
        const dv = new DataView(bytes.buffer, bytes.byteOffset, 2048);
        const f1 = Math.round(dv.getFloat32(70 * 4, true));
        const f2 = Math.round(dv.getFloat32(71 * 4, true));
        return { indirect1Fnmode: f1, indirect2Fnmode: f2 };
    } catch (e) {
        return { indirect1Fnmode: null, indirect2Fnmode: null };
    }
}

/**
 * Builds NUS 3D smile command.
 *
 * @param {any} cfg - Configuration
 * @param {any} options - Options
 */
function build_nus_3d_smile_command(cfg, options) {
    const opt = options || {};
    const xT = Number.isFinite(opt.ndataIndirect1) ? opt.ndataIndirect1 : 100;
    const yT = Number.isFinite(opt.ndataIndirect2) ? opt.ndataIndirect2 : 90;
    const fn = read_ft3_fnmodes_from_header(opt.ft3Bytes);
    const phases = parse_indirect_phase_from_cfg(cfg || {});
    const xApodArgs = parse_apod_string_to_smile_axis_args((cfg && cfg.apodIndirect1) || 'none', 'x');
    const yApodArgs = parse_apod_string_to_smile_axis_args((cfg && cfg.apodIndirect2) || 'none', 'y');
    const altParts = [];

    if (fn.indirect1Fnmode === 5) {
        altParts.push('-xAlt');
    }
    if (fn.indirect2Fnmode === 5) {
        altParts.push('-yAlt');
    }

    return [
        '-in half.ft3 -fn SMILE -nDim 3 -sample nuslist -report 2 -nThread 1 -maxMem 2.0',
        xApodArgs,
        yApodArgs,
        '-xT ' + xT,
        '-xP0 ' + phases.i1p0,
        '-xP1 ' + phases.i1p1,
        '-yT ' + yT,
        '-yP0 ' + phases.i2p0,
        '-yP1 ' + phases.i2p1,
        altParts.join(' '),
        '-out smile.ft3 -ov'
    ].filter(Boolean).join(' ');
}

/**
 * Loads FID 3D file.
 * @returns {Promise<void>}
 */
async function load_fid_3d_file() {
    // Debug UI is removed; keep debug code path commented for future use.
    // const debug2Only = !!(document.getElementById('debug_load_intermediate_webass2_3d') && document.getElementById('debug_load_intermediate_webass2_3d').checked);
    // const debugStep3Direct = !!(document.getElementById('debug_run_step3_direct_3d') && document.getElementById('debug_run_step3_direct_3d').checked);
    const debug2Only = false;
    const debugStep3Direct = false;
    let acquisition_file = document.getElementById('acquisition_file').files[0];
    let acquisition_file2 = document.getElementById('acquisition_file2').files[0];
    let acquisition_file3 = document.getElementById('acquisition_file3').files[0];
    let fid_file = document.getElementById('fid_file').files[0];
    let nuslist_file = document.getElementById('nuslist_file').files[0];
    // let debug_intermediate_file = document.getElementById('debug_intermediate_file_3d').files[0];
    // let debug_smile_processed_file = document.getElementById('debug_smile_processed_file_3d').files[0];

    // if (debug2Only && debugStep3Direct) {
    //     alert('Please enable only one debug mode at a time (Debug 2 or Debug 3).');
    //     return;
    // }

    // if (debug2Only) {
    //     if (!debug_intermediate_file) {
    //         alert('Debug 2 is enabled. Please provide an intermediate .ft3 file.');
    //         return;
    //     }
    //     if (!nuslist_file) {
    //         alert('Debug 2 is enabled. Please provide nuslist file.');
    //         return;
    //     }
    //     try {
    //         document.getElementById("webassembly_message").innerText = "Debug 2: reading intermediate file and running SMILE...";
    //         const debugBuffers = await Promise.all([
    //             read_file_as_array_buffer(debug_intermediate_file),
    //             read_file_as_array_buffer(nuslist_file)
    //         ]);
    //         const intermediateBytes = new Uint8Array(debugBuffers[0]);
    //         const nuslistText = new TextDecoder().decode(debugBuffers[1]);
    //         const cfg = build_3d_worker_cfg_from_ui();
    //         const smileCommand = build_nus_3d_smile_command(cfg, { ft3Bytes: intermediateBytes });

    //         append_3d_log('[main][debug2] Sending uploaded intermediate .ft3 to SMILE worker, bytes=' + intermediateBytes.length);
    //         append_3d_log('[main][debug2] SMILE command: ' + smileCommand);
    //         debug2_smile_only_3d = true;
    //         web_worker_smile_3d.postMessage({
    //             smile_mode: 'nus_3d',
    //             spectrum_data: intermediateBytes,
    //             nuslist_as_string: nuslistText,
    //             smile_command: smileCommand
    //         }, [intermediateBytes.buffer]);
    //     } catch (err) {
    //         debug2_smile_only_3d = false;
    //         append_3d_log('[main-error][debug2] ' + (err && err.toString ? err.toString() : String(err)));
    //         document.getElementById("webassembly_message").innerText = 'Debug 2 failed: ' + err.toString();
    //     }
    //     return;
    // }

    // if (debugStep3Direct) {
    //     if (!debug_smile_processed_file) {
    //         alert('Debug 3 is enabled. Please provide a smile-processed .ft3 file.');
    //         return;
    //     }

    //     try {
    //         document.getElementById("webassembly_message").innerText = 'Debug 3: reading smile-processed spectrum...';
    //         const smileBuffer = await read_file_as_array_buffer(debug_smile_processed_file);
    //         const smileBytes = new Uint8Array(smileBuffer);
    //         const cfg = build_3d_worker_cfg_from_ui();

    //         append_3d_log('[main][debug3] Running step3 directly from uploaded smile .ft3, bytes=' + smileBytes.length);
    //         document.getElementById("webassembly_message").innerText = 'Debug 3: running indirect-only processing from uploaded smile.ft3...';
    //         web_worker_3d.postMessage({
    //             "#sym:webassembly_job ": 'process_fid_3d_nus_step3',
    //             cfg: cfg,
    //             smileFt3Bytes: smileBytes
    //         }, [smileBytes.buffer]);
    //     } catch (err) {
    //         append_3d_log('[main-error][debug3] ' + (err && err.toString ? err.toString() : String(err)));
    //         document.getElementById("webassembly_message").innerText = 'Debug 3 failed: ' + err.toString();
    //     }
    //     return;
    // }

    if (!fid_file || !acquisition_file || !acquisition_file2 || !acquisition_file3) {
        alert('Please provide fid/ser, acqus, acqu2s, and acqu3s files.');
        return;
    }

    set_loading_buttons_state(true);
    console.log('[3D][fid] Starting 3D FID processing request');
    append_3d_log('[main] Starting 3D FID processing request');

    // Reset spectral metadata and UI phase for the new experiment
    window.last_fid_full_ppm_range = null;
    window.last_fid_extract_ppm_range = null;
    window.last_fid_nuclei = { x: '', y: '', z: '' };
    update_all_plot_axis_labels();

    // Reset UI phase boxes ONLY if auto-phase is checked. 
    // If not checked, we keep the user's manual input for the FID processing.
    const autoPhaseChecked = !!(document.getElementById('normal_direct_dim_auto_phase_3d') && document.getElementById('normal_direct_dim_auto_phase_3d').checked);
    if (autoPhaseChecked) {
        const box0 = document.getElementById('phase_correction_direct_p0');
        const box1 = document.getElementById('phase_correction_direct_p1');
        if (box0) box0.value = "0.00";
        if (box1) box1.value = "0.00";
    }

    append_3d_log('[main] Files: fid=' + fid_file.name + ', acqus=' + acquisition_file.name + ', acqu2s=' + acquisition_file2.name + ', acqu3s=' + acquisition_file3.name + ', nuslist=' + (nuslist_file ? nuslist_file.name : 'none'));

    document.getElementById("webassembly_message").innerText = "Reading files...";

    let promises = [
        read_file_as_array_buffer(fid_file),
        read_file_as_array_buffer(acquisition_file),
        read_file_as_array_buffer(acquisition_file2),
        read_file_as_array_buffer(acquisition_file3),
        nuslist_file ? read_file_as_array_buffer(nuslist_file) : Promise.resolve(null)
    ];

    try {
        console.log('[3D][fid] Reading input files');
        let buffers = await Promise.all(promises);
        const fidBytes = buffers[0];
        append_3d_log('[main] Input buffers loaded. fidBytes=' + (fidBytes ? fidBytes.byteLength : 0) + ' bytes');
        const cfg = build_3d_worker_cfg_from_ui();
        current_fid_config = cfg;

        console.log('[3D][fid] cfg prepared', cfg);
        append_3d_log('[main] cfg: zf=(' + cfg.zfDirect + ',' + cfg.zfIndirect1 + ',' + cfg.zfIndirect2 + ')');

        const textInputs = {
            pulse: "",
            acqus: buffers[1] ? new TextDecoder().decode(buffers[1]) : "",
            acqu2s: buffers[2] ? new TextDecoder().decode(buffers[2]) : "",
            acqu3s: buffers[3] ? new TextDecoder().decode(buffers[3]) : "",
            nuslist: buffers[4] ? new TextDecoder().decode(buffers[4]) : ""
        };
        append_3d_log('[main] textInputs length: acqus=' + textInputs.acqus.length + ', acqu2s=' + textInputs.acqu2s.length + ', acqu3s=' + textInputs.acqu3s.length + ', nuslist=' + textInputs.nuslist.length);

        const isNus = !!(textInputs.nuslist && textInputs.nuslist.trim().length > 0);
        cfg.isNus = isNus;

        // Consolidate auto-phase logic
        const autoPhaseChecked = !!cfg.normalDirectDimAutoPhase;
        const nusDirectDimAutoPhase = isNus && autoPhaseChecked;

        const showArtifactChecked = !!(document.getElementById('show_spectrum_artifact_3d') && document.getElementById('show_spectrum_artifact_3d').checked);
        cfg.showArtifact = showArtifactChecked;
        if (showArtifactChecked) {
            cfg.debugNusRunFullProcess = true;
        }

        // Per requirement: If auto-phasing NUS, we MUST run the full process route (skip SMILE) 
        // to get a spectrum the model can phase correctly.
        if (isNus && autoPhaseChecked) {
            cfg.debugNusRunFullProcess = true;
            cfg.nusDirectDimAutoPhase = true;
            cfg.userFrqPolyOrder = [...cfg.frqPolyOrder];
            cfg.frqPolyOrder = [-1, -1, -1];
            append_3d_log('[main] NUS AutoPhase: setting frqPolyOrder to -1 -1 -1 for first-pass, caching user frqPolyOrder: ' + cfg.userFrqPolyOrder);
        } else if (!isNus && autoPhaseChecked) {
            // For non-NUS automatic phase correction, bypass baseline correction on the first pass
            cfg.userFrqPolyOrder = [...cfg.frqPolyOrder];
            cfg.frqPolyOrder = [-1, -1, -1];
            append_3d_log('[main] Non-NUS AutoPhase: setting frqPolyOrder to -1 -1 -1 for first-pass, caching user frqPolyOrder: ' + cfg.userFrqPolyOrder);
        }

        console.log('[3D][fid] Sending worker message. NUS mode=', isNus, 'AutoPhase=', nusDirectDimAutoPhase);
        append_3d_log(`[main] Posting process_fid_3d to worker (NUS=${isNus}, AutoPhase=${nusDirectDimAutoPhase}, FullProcess=${!!cfg.debugNusRunFullProcess})`);

        document.getElementById("webassembly_message").innerText = isNus
            ? (cfg.debugNusRunFullProcess
                ? "Processing 3D NUS: Full reconstruction (required for auto-phase)..."
                : "Processing 3D NUS: direct-only -> SMILE -> indirect-only...")
            : "Processing 3D FID using WebAssembly...";

        get_or_create_web_worker_3d().postMessage({
            "#sym:webassembly_job ": "process_fid_3d",
            cfg: cfg,
            textInputs: textInputs,
            fidBytes: fidBytes
        }, [fidBytes]);
    } catch (err) {
        console.error('[3D][fid] Error while reading/posting input', err);
        append_3d_log('[main-error] ' + (err && err.toString ? err.toString() : String(err)));
        document.getElementById("webassembly_message").innerText = "Error reading files: " + err.toString();
        set_loading_buttons_state(false);
    }
}

/**
 * Handles webass 3D message.
 *
 * @param {any} e - E
 * @returns {Promise<void>}
 */
async function handle_webass_3d_message(e) {
    if (e.data.error) {
        append_3d_log('[worker-error] ' + e.data.error);
        document.getElementById("webassembly_message").innerText = "Error: " + e.data.error;
        set_loading_buttons_state(false);
        return;
    }
    if (Object.prototype.hasOwnProperty.call(e.data, 'stdout')) {
        append_3d_worker_stdout(e.data.stdout);
        return;
    }
    if (e.data["#sym:webassembly_job "] === 'process_fid_3d_nus_half_ready') {
        let halfBytes = e.data.halfFt3Bytes instanceof Uint8Array
            ? e.data.halfFt3Bytes
            : new Uint8Array(e.data.halfFt3Bytes);
        pending_nus_cfg_3d = e.data.cfg || null;

        append_3d_log('[main] Received half.ft3 from direct-only step, bytes=' + halfBytes.length);

        const smileCommand = build_nus_3d_smile_command(pending_nus_cfg_3d || {}, {
            ft3Bytes: halfBytes,
            ndataIndirect1: Number(e.data.ndataIndirect1),
            ndataIndirect2: Number(e.data.ndataIndirect2)
        });

        // If NUS auto-phase is enabled, bypass SMILE and go straight to step 3 (indirect processing)
        if (current_fid_config && current_fid_config.nusDirectDimAutoPhase) {
            append_3d_log("[tfjs] NUS Auto-phase enabled: Bypassing SMILE for fast phase verification...");
            append_3d_log("[tfjs] Running indirect-only processing on NUS data (treating as fully sampled)...");
            document.getElementById("webassembly_message").innerText = 'Bypassing SMILE: Running indirect processing...';
            get_or_create_web_worker_3d().postMessage({
                "#sym:webassembly_job ": 'process_fid_3d_nus_step3',
                cfg: pending_nus_cfg_3d,
                smileFt3Bytes: halfBytes
            }, [halfBytes.buffer]);
            halfBytes = null;
            e.data.halfFt3Bytes = null;
            return;
        }

        append_3d_log('[main] Sending half.ft3 to SMILE worker');
        append_3d_log('[main] SMILE command: ' + smileCommand);
        document.getElementById("webassembly_message").innerText = 'Running SMILE on half.ft3...';
        get_or_create_web_worker_smile_3d().postMessage({
            smile_mode: 'nus_3d',
            spectrum_data: halfBytes,
            nuslist_as_string: e.data.nuslistText || '',
            smile_command: smileCommand
        }, [halfBytes.buffer]);
        halfBytes = null;
        e.data.halfFt3Bytes = null;
        return;
    }
    if (e.data["#sym:webassembly_job "] === 'pick_and_fit_3d') {
        append_3d_log('[main] Received pick_and_fit_3d result');
        release_web_worker_3d();
        document.getElementById("webassembly_message").innerText = "Peak picking & fitting complete.";
        setTimeout(() => {
            if (document.getElementById("webassembly_message").innerText === "Peak picking & fitting complete.") {
                document.getElementById("webassembly_message").innerText = "";
            }
        }, 5000);
        set_loading_buttons_state(false);

        if (e.data.success && e.data.resultString) {
            let resultString = e.data.resultString;
            let weakResultString = e.data.weakResultString;
            const cutoffInfo = window.last_3d_hn_cutoff;
            if (cutoffInfo && cutoffInfo.enabled && cutoffInfo.axis && typeof cutoffInfo.min_ppm === 'number' && typeof cutoffInfo.max_ppm === 'number') {
                resultString = filter_peaks_string_by_hn_cutoff(resultString, cutoffInfo.min_ppm, cutoffInfo.max_ppm, cutoffInfo.axis);
                if (weakResultString) {
                    weakResultString = filter_peaks_string_by_hn_cutoff(weakResultString, cutoffInfo.min_ppm, cutoffInfo.max_ppm, cutoffInfo.axis);
                }
            }
            fitted_peaks_text_data = resultString;
            set_weak_fitted_peaks_text(weakResultString);
            let dl_btn = document.getElementById("button_download_peaks_list");
            if (dl_btn) dl_btn.disabled = false;
            let toggle_btn = document.getElementById("button_toggle_peak_symbols");
            if (toggle_btn) toggle_btn.disabled = false;

            try {
                let peaks = parse_peaks_text(resultString);
                if (peaks.length === 0) {
                    alert("No valid peaks found in peak pick & fit output.");
                    return;
                }

                console.log("Loaded " + peaks.length + " fitted peaks.");
                theoretical_peaks_data = peaks;
                update_peaks_table_3d();

                let has_any_shape = peaks.some(p => p.has_shape);
                if (has_any_shape) {
                    console.log("Shape parameters found. Generating theoretical volume.");
                    generate_theoretical_volume(peaks);
                    generate_projection_spectrum();
                } else {
                    console.log("No shape parameters found. Showing peak symbols only.");
                    theoretical_spectra_3d = [];
                    theoretical_spectrum_xz = null;
                    theoretical_spectrum_yz = null;
                    theoretical_spectrum_proj = null;
                    theoretical_spectrum_proj_y = null;
                    theoretical_spectrum_proj_x = null;
                }

                // Refresh views to show overlay
                if (current_slice_index >= 0) {
                    draw_slice(current_slice_index);
                    refresh_xz_view();
                    refresh_yz_view();
                    update_3d_crosshairs();
                }

                // Refresh the 3D viewer to show the new peak spheres
                update_3d_view();

                append_3d_log(`[main] Successfully merged ${peaks.length} fitted peaks to 3D visualization workflow.`);
            } catch (err) {
                console.error("Error processing fitted peaks:", err);
                append_3d_log("[main-error] Failed to process fitted peaks: " + err.message);
                alert("Failed to process fitted peaks: " + err.message);
            }
        } else {
            alert("Peak picking & fitting failed: " + (e.data.error || "Unknown error"));
        }
        return;
    }
    if (e.data["#sym:webassembly_job "] === "process_fid_3d" || e.data["#sym:webassembly_job "] === "postprocess_ft3") {
        const jobType = e.data["#sym:webassembly_job "];
        append_3d_log('[main] Received ' + jobType + ' result');
        document.getElementById("webassembly_message").innerText = jobType === "postprocess_ft3"
            ? "3D post-processing complete. Rendering planes..."
            : "3D processing complete. Rendering planes...";
        const dims = e.data.dims;

        if (e.data.ft3Bytes) {
            window.last_processed_ft3_blob = new Blob([e.data.ft3Bytes], { type: 'application/octet-stream' });
            let btn = document.getElementById('button_download_ft3_processed');
            if (btn) {
                btn.style.display = 'inline-block';
                btn.onclick = function () {
                    if (spectra_3d && spectra_3d.length > 0) {
                        download_ft3();
                    } else if (window.last_processed_ft3_blob) {
                        const url = URL.createObjectURL(window.last_processed_ft3_blob);
                        const a = document.createElement('a');
                        a.href = url;
                        a.download = 'processed.ft3';
                        document.body.appendChild(a);
                        a.click();
                        a.remove();
                        URL.revokeObjectURL(url);
                    }
                };
            }
        }

        const nx = dims.nx;
        const ny = dims.ny;
        const nz = dims.nz;
        append_3d_log('[main] dims: nx=' + nx + ', ny=' + ny + ', nz=' + nz);
        console.log('[3D][fid] Received dims', dims);

        // Preserve nuclei captured during processing logs
        reset_3d_dataset_state(true);

        if (e.data.ft3Bytes) {
            let ft3Data = e.data.ft3Bytes;

            // Auto phase correction for normal workflow (or NUS phase check mode)
            if (e.data["#sym:webassembly_job "] !== "postprocess_ft3" && current_fid_config && (current_fid_config.normalDirectDimAutoPhase || current_fid_config.nusDirectDimAutoPhase)) {
                append_3d_log("[tfjs] Starting auto phase correction on direct dimension (Model 04, 2 rounds)...");
                try {
                    if (!tfjs_normal_model) {
                        tfjs_normal_model = await NUS3DPhasePipeline.loadModel(window.tf, 'js/model04_tfjs/model.json');
                    }
                    const result = await NUS3DPhasePipeline.runFromFt3({
                        tf: window.tf,
                        ft3ArrayBuffer: ft3Data.buffer,
                        model: tfjs_normal_model,
                        modelUrl: 'js/model04_tfjs/model.json'
                    });

                    const lr = result.final_wls_phase_left_right[0]; // Batch 0
                    const leftEdge = lr[0];
                    const rightEdge = lr[1];

                    // Read header to get spectral parameters for local scaling (construct Float32Array directly from offset)
                    const h = new Float32Array(ft3Data.buffer, ft3Data.byteOffset, 512);
                    const sw = h[100];
                    const frq = h[119];
                    const ref = h[101];
                    const x_ppm_width = sw / frq;
                    const x_ppm_start_val = (ref + sw) / frq - x_ppm_width / nx / 2;

                    // Local parameters for immediate application to the current extracted spectrum
                    const local_p0 = leftEdge;
                    const local_p1 = (rightEdge - leftEdge) * (nx - 1) / nx;
                    const local_pivot = x_ppm_start_val;

                    // NMRPipe phase parameters for extracted region
                    const p0_extract = leftEdge;
                    const p1_extract = rightEdge - leftEdge;

                    // Extrapolate to full spectrum if spectral metadata available
                    let p0_full = p0_extract;
                    let p1_full = p1_extract;
                    if (window.last_fid_full_ppm_range && window.last_fid_extract_ppm_range) {
                        const phaseMeta = get_full_spectrum_phase_correction(p0_extract, p0_extract + p1_extract, window.last_fid_full_ppm_range, window.last_fid_extract_ppm_range);
                        p0_full = phaseMeta.p0;
                        p1_full = phaseMeta.p1;
                    }

                    append_3d_log(`[tfjs] Model 04 Phase Results (NMRPipe format):`);
                    append_3d_log(`       • Extracted region: P0 (left edge) = ${p0_extract.toFixed(2)}°, P1 (total change) = ${p1_extract.toFixed(2)}°`);
                    append_3d_log(`       • Full spectrum (extrapolated): P0 = ${p0_full.toFixed(2)}°, P1 = ${p1_full.toFixed(2)}°`);

                    // Fill extrapolated values into edit boxes
                    const box0 = document.getElementById('phase_correction_direct_p0');
                    const box1 = document.getElementById('phase_correction_direct_p1');
                    if (box0) box0.value = p0_full.toFixed(2);
                    if (box1) box1.value = p1_full.toFixed(2);

                    append_3d_log(`[tfjs] Filled full spectrum P0=${p0_full.toFixed(2)}° and P1=${p1_full.toFixed(2)}° into edit boxes.`);

                    if (result && result.applied180Flip) {
                        append_3d_log("[tfjs] Notice: Spectrum polarity flipped by 180° along direct dimension for post-processing.");
                    }

                    // Internally, ALWAYS use the local parameters for the current extraction
                    trace_x_ph0 = p0_extract;
                    trace_x_ph1 = local_p1;
                    trace_x_pivot = local_pivot;

                    // Set auto_p0_3d/auto_p1_3d to non-null to trigger the application later
                    auto_p0_3d = p0_extract;
                    auto_p1_3d = local_p1;

                    if (current_fid_config && !current_fid_config.isNus && current_fid_config.normalDirectDimAutoPhase) {
                        append_3d_log("[main] Automatically running final baseline correction and phase correction in C++ post-processing...");

                        const autoCheckbox = document.getElementById('normal_direct_dim_auto_phase_3d');
                        if (autoCheckbox) {
                            autoCheckbox.checked = false;
                            autoCheckbox.dispatchEvent(new Event('change'));
                        }

                        // Reset JS phase variables so that the phase isn't double-applied on rendering/drawing
                        auto_p0_3d = null;
                        auto_p1_3d = null;
                        trace_x_ph0 = 0.0;
                        trace_x_ph1 = 0.0;
                        trace_x_pivot = null;

                        // Phase text to send: construct using calculated p0_full, p1_full and current UI values for indirect dimensions
                        const ind1_p0 = document.getElementById('phase_correction_indirect1_p0').value || "0.0";
                        const ind1_p1 = document.getElementById('phase_correction_indirect1_p1').value || "0.0";
                        const ind2_p0 = document.getElementById('phase_correction_indirect2_p0').value || "0.0";
                        const ind2_p1 = document.getElementById('phase_correction_indirect2_p1').value || "0.0";
                        const phaseTextToUse = `${local_p0} ${local_p1} ${ind1_p0} ${ind1_p1} ${ind2_p0} ${ind2_p1}`;

                        append_3d_log(`[main] Posting postprocess_ft3 to worker with direct phases local_p0=${local_p0.toFixed(2)}, local_p1=${local_p1.toFixed(2)}`);

                        document.getElementById("webassembly_message").innerText = "Running final baseline correction and phase application in C++...";

                        // Disable auto phase in config so it isn't run on final response
                        current_fid_config.normalDirectDimAutoPhase = false;

                        get_or_create_web_worker_3d().postMessage({
                            "#sym:webassembly_job ": "postprocess_ft3",
                            cfg: current_fid_config,
                            phaseTextToUse: phaseTextToUse,
                            phaseText: phaseTextToUse,
                            ft3Bytes: ft3Data
                        }, [ft3Data.buffer]);

                        ft3Data = null;
                        e.data.ft3Bytes = null;
                        return;
                    }

                    if (current_fid_config && current_fid_config.nusDirectDimAutoPhase && !current_fid_config.showArtifact) {
                        append_3d_log("[main] Automatically re-running NUS processing with calculated phase values...");

                        const autoCheckbox = document.getElementById('normal_direct_dim_auto_phase_3d');
                        if (autoCheckbox) {
                            autoCheckbox.checked = false;
                            autoCheckbox.dispatchEvent(new Event('change'));
                        }

                        auto_p0_3d = null;
                        auto_p1_3d = null;
                        trace_x_ph0 = 0.0;
                        trace_x_ph1 = 0.0;
                        trace_x_pivot = null;

                        setTimeout(() => {
                            load_fid_3d_file();
                        }, 100);

                        ft3Data = null;
                        e.data.ft3Bytes = null;
                        return;
                    }

                } catch (err) {
                    append_3d_log("[tfjs-error] " + err.message);
                    console.error(err);
                }
            }

            let header = new Float32Array(ft3Data.buffer, ft3Data.byteOffset, 512);

            let n_direct = header[99];
            let n_indirect = header[219];
            let data_types = [header[55], header[56], header[51], header[54]];
            let dimorder1 = header[24];
            let dimorder2 = header[25];
            let datatype_direct = data_types[dimorder1 - 1];
            let datatype_indirect = data_types[dimorder2 - 1];

            let parts = 1;
            if (datatype_direct === 0) parts++;
            if (datatype_indirect === 0) parts++;
            if (datatype_direct === 0 && datatype_indirect === 0) parts++;

            let n_indirect_loops = n_indirect;
            if (datatype_direct === 0 && datatype_indirect === 0) n_indirect_loops /= 2;

            let plane_float_count = n_indirect_loops * n_direct * parts;
            let plane_byte_size = plane_float_count * 4;

            let total_data_bytes = ft3Data.byteLength - 2048;

            let header_plane_count = Math.round(header[15]); // FDF3SIZE
            let num_planes = (Number.isFinite(header_plane_count) && header_plane_count > 0)
                ? header_plane_count
                : Math.floor(total_data_bytes / plane_byte_size);

            let data_start_offset = 2048;
            let residual_bytes = total_data_bytes - num_planes * plane_byte_size;
            if (residual_bytes === 2048) {
                data_start_offset += 2048;
            }

            window.master_3d_buffer = ft3Data.buffer;
            let headerUint8 = new Uint8Array(ft3Data.buffer, ft3Data.byteOffset, 2048);
            let isRealOnly = (datatype_direct !== 0 && datatype_indirect !== 0);
            let s0 = null;

            for (let i = 0; i < num_planes; i++) {
                try {
                    let start_offset = data_start_offset + i * plane_byte_size;
                    let plane_name = "plane_" + String(i + 1).padStart(3, '0');

                    if (i === 0 || !isRealOnly || !s0) {
                        let plane_buffer = new ArrayBuffer(2048 + plane_byte_size);
                        let dst = new Uint8Array(plane_buffer);
                        dst.set(headerUint8, 0);
                        dst.set(new Uint8Array(window.master_3d_buffer, start_offset, plane_byte_size), 2048);

                        let s = new spectrum();
                        s.process_ft_file(plane_buffer, plane_name, -1);
                        if (isRealOnly) {
                            s.raw_data = new Float32Array(window.master_3d_buffer, start_offset, n_indirect_loops * n_direct);
                        }
                        s.spectrum_color = document.getElementById('color_exp_pos') ? document.getElementById('color_exp_pos').value : "#0000ff";
                        s.spectrum_color_negative = document.getElementById('color_exp_neg') ? document.getElementById('color_exp_neg').value : "#00ff00";
                        s.levels = calculate_levels(s.noise_level, 1.5, 30);
                        s.negative_levels = calculate_negative_levels(s.noise_level, 1.5, 30);
                        s.visible = true;

                        spectra_3d.push(s);
                        if (i === 0) s0 = s;
                    } else {
                        let s = create_plane_spectrum_from_template(s0, window.master_3d_buffer, start_offset, plane_name, i);
                        spectra_3d.push(s);
                    }
                } catch (err) {
                    console.error("Error creating plane " + i, err);
                    append_3d_log('[main-error] plane ' + i + ' creation failed: ' + (err && err.message ? err.message : String(err)));
                }
            }
            ft3Data = null;
            e.data.ft3Bytes = null;
        } else {
            console.error("Missing ft3Bytes in process_fid_3d result.");
        }

        append_3d_log('[main] planes created: ' + spectra_3d.length);

        if (spectra_3d.length > 0) {
            let slider = document.getElementById('slice_slider');
            slider.max = spectra_3d.length - 1;
            slider.value = 0;
            document.getElementById('slice_control_area').style.display = 'block';
            document.getElementById('aux_buttons').style.display = 'block';
            document.getElementById('main_plot_area').style.display = 'flex';

            // Keep initialization behavior consistent with .ft2/.ft3 file loaders.
            init_main_plot(spectra_3d[0]);
            auto_configure_hn_cutoff_ui(spectra_3d[0]);

            update_global_noise_level();

            // Auto-apply direct phase correction if it was calculated (Normal or NUS)
            if (auto_p0_3d !== null && auto_p1_3d !== null) {
                append_3d_log("[tfjs] Applying auto phase correction to all planes...");
                // Note: trace_x_ph0, trace_x_ph1, and trace_x_pivot were already set to local values above
                apply_trace_x_phase(trace_x_ph0, trace_x_ph1, trace_x_pivot);
            }

            draw_slice(0);
            append_3d_log('[main] 3D render initialized successfully');
            set_status_message("webassembly_message", "3D FID processing and rendering finished successfully.", 5000);

            // Sync projection view if checked
            const projChecked = !!(document.getElementById('check_visualize_proj') && document.getElementById('check_visualize_proj').checked);
            if (projChecked) {
                toggle_visualize_proj(true);
            }
        } else {
            append_3d_log('[main] no planes generated from worker output');
            document.getElementById("webassembly_message").innerText = "No planes were generated.";
        }
        set_loading_buttons_state(false);
        release_web_worker_3d();
    }
}

/**
 * Handles webass smile 3D message.
 *
 * @param {any} e - E
 */
function handle_webass_smile_3d_message(e) {
    if (e.data && e.data.stdout) {
        append_3d_worker_stdout('[smile] ' + e.data.stdout);
        return;
    }

    if (e.data && e.data.spectrum_data && e.data.file_type === 'smile_3d') {
        let smileBytes = e.data.spectrum_data instanceof Uint8Array
            ? e.data.spectrum_data
            : new Uint8Array(e.data.spectrum_data);
        append_3d_log('[main] Received smile.ft3 from SMILE worker, bytes=' + smileBytes.length);

        // Debug 2 disabled in UI (kept for future use).
        // if (debug2_smile_only_3d) {
        //     debug2_smile_only_3d = false;
        //     download_binary_file(smileBytes, 'smile_debug.ft3');
        //     document.getElementById("webassembly_message").innerText = 'Debug 2 finished. SMILE output saved as smile_debug.ft3.';
        //     return;
        // }

        document.getElementById("webassembly_message").innerText = 'Running indirect-only processing from smile.ft3...';
        get_or_create_web_worker_3d().postMessage({
            "#sym:webassembly_job ": 'process_fid_3d_nus_step3',
            cfg: pending_nus_cfg_3d,
            smileFt3Bytes: smileBytes
        }, [smileBytes.buffer]);
        smileBytes = null;
        e.data.spectrum_data = null;
        release_web_worker_smile_3d();
        return;
    }

    if (e.data && e.data.error) {
        // Debug 2 disabled in UI (kept for future use).
        // debug2_smile_only_3d = false;
        append_3d_log('[smile-worker-error] ' + e.data.error);
        document.getElementById("webassembly_message").innerText = 'SMILE error: ' + e.data.error;
        set_loading_buttons_state(false);
    }
}

/**
 * Applies trace X phase.
 *
 * @param {any} p0 - P0
 * @param {any} p1 - P1
 * @param {any} pivot - Pivot
 */
function apply_trace_x_phase(p0, p1, pivot, updateBoxes) {
    if (!spectra_3d || spectra_3d.length === 0) return;
    if (!spectra_3d.every(s => s.raw_data_ri && s.raw_data_ri.length > 0)) {
        alert("Imaginary data (raw_data_ri) not available for phase correction.");
        return;
    }

    const isExplicit = (typeof p0 === 'number');
    let add_p0 = isExplicit ? p0 : trace_x_ph0;
    let add_p1 = (typeof p1 === 'number') ? p1 : trace_x_ph1;
    let apply_pivot = (typeof pivot === 'number') ? pivot : trace_x_pivot;
    let shouldUpdateBoxes = (updateBoxes !== undefined) ? !!updateBoxes : !isExplicit;

    if (add_p0 === 0 && add_p1 === 0) return;

    if (shouldUpdateBoxes) {
        const s0 = spectra_3d[0];
        const h = s0.header;
        if (h && h.length >= 512 && typeof get_full_spectrum_phase_correction === 'function') {
            let full_ppm_range, extract_ppm_range;

            if (window.last_fid_full_ppm_range && window.last_fid_extract_ppm_range) {
                full_ppm_range = window.last_fid_full_ppm_range;
                extract_ppm_range = window.last_fid_extract_ppm_range;
            } else {
                full_ppm_range = [s0.x_ppm_start, s0.x_ppm_start + (s0.n_direct - 1) * s0.x_ppm_step];
                extract_ppm_range = full_ppm_range;
            }

            const phaseMeta = get_full_spectrum_phase_correction(add_p0, add_p0 + add_p1, full_ppm_range, extract_ppm_range);
            const box0 = document.getElementById('phase_correction_direct_p0');
            const box1 = document.getElementById('phase_correction_direct_p1');
            if (box0) box0.value = (parseFloat(box0.value || 0) + phaseMeta.p0).toFixed(2);
            if (box1) box1.value = (parseFloat(box1.value || 0) + phaseMeta.p1).toFixed(2);
            append_3d_log(`[phase] Applied delta: local_p0=${add_p0.toFixed(2)}°, local_p1=${add_p1.toFixed(2)}° (Extrapolated for full FID: p0=${phaseMeta.p0.toFixed(2)}°, p1=${phaseMeta.p1.toFixed(2)}°)`);
        }
    }

    let p0_rad = add_p0 * Math.PI / 180.0;
    let p1_rad = add_p1 * Math.PI / 180.0;

    for (let z = 0; z < spectra_3d.length; z++) {
        let s = spectra_3d[z];
        let nx = s.n_direct;
        let ny = s.n_indirect;

        let new_raw_data = new Float32Array(s.raw_data.length);
        let has_ri = s.raw_data_ri && s.raw_data_ri.length > 0;
        let new_raw_data_ri = has_ri ? new Float32Array(s.raw_data_ri.length) : null;

        for (let y = 0; y < ny; y++) {
            for (let x = 0; x < nx; x++) {
                let re = s.raw_data[y * nx + x];
                let im = has_ri ? s.raw_data_ri[y * nx + x] : 0;

                const nx_full = Math.max(s.header[96], nx);
                const x1 = s.header[257] || 0;

                let phase_rad;
                if (apply_pivot === null || Math.abs(apply_pivot - s.x_ppm_start) < 1e-6) {
                    phase_rad = p0_rad + p1_rad * x / (nx - 1);
                } else {
                    const global_x = x + x1;
                    const global_pivot = Math.round((apply_pivot - s.x_ppm_start) / s.x_ppm_step) + x1;
                    phase_rad = p0_rad + p1_rad * (global_x - global_pivot) / (nx_full - 1);
                }

                new_raw_data[y * nx + x] = re * Math.cos(phase_rad) - im * Math.sin(phase_rad);
                if (has_ri) {
                    new_raw_data_ri[y * nx + x] = re * Math.sin(phase_rad) + im * Math.cos(phase_rad);
                }
            }
        }

        s.raw_data = new_raw_data;
        if (has_ri) {
            s.raw_data_ri = new_raw_data_ri;
        }

        let maxVal = -Infinity;
        let minVal = Infinity;
        for (let i = 0; i < new_raw_data.length; i++) {
            const v = new_raw_data[i];
            if (v > maxVal) maxVal = v;
            if (v < minVal) minVal = v;
        }
        s.spectral_max = maxVal;
        s.spectral_min = minVal;

        // Update header to reflect that data is now phased
        if (s.header && s.header.length >= 512) {
            s.header[109] = 0.0; // FDF2P0
            s.header[110] = 0.0; // FDF2P1
        }

        s.cached_contour_pos = null;
        s.cached_contour_neg = null;
    }

    trace_x_ph0 = 0.0;
    trace_x_ph1 = 0.0;
    trace_x_pivot = null;

    // Reset slider labels
    ['trace_x_ph0_val', 'trace_proj_x_ph0_val', 'trace_proj_y_x_ph0_val',
        'trace_x_ph1_val', 'trace_proj_x_ph1_val', 'trace_proj_y_x_ph1_val'].forEach(id => {
            let el = document.getElementById(id);
            if (el) el.innerText = '0.0';
        });
    ['trace_x_pivot_val', 'trace_proj_x_pivot_val', 'trace_proj_y_x_pivot_val'].forEach(id => {
        let el = document.getElementById(id);
        if (el) el.innerText = 'not set';
    });

    update_contour_levels();

    // Update 2D projections after phase application
    generate_projection_spectrum();

    visualize_3d();
    draw_slice(current_slice_index >= 0 ? current_slice_index : 0);

    // Update 2D orthogonal views with new phased contours
    if (main_plot_xz) refresh_xz_view();
    if (main_plot_yz) refresh_yz_view();
}
window.addEventListener('DOMContentLoaded', () => {
    let btn = document.getElementById('btn_apply_trace_x_phase');
    if (btn) {
        btn.addEventListener('click', apply_trace_x_phase);
    }

    if (typeof ResizeObserver !== 'undefined') {
        const ro = new ResizeObserver(() => {
            if (spectra_3d && spectra_3d.length > 0) {
                update_1d_traces_from_center();
            }
        });
        ['trace_z_svg', 'trace_y_svg', 'trace_x_svg', 'trace_proj_x_svg', 'trace_proj_y_x_svg', 'trace_proj_z_svg'].concat(VERT_TRACE_SVG_IDS).forEach(id => {
            const el = document.getElementById(id);
            if (el && el.parentElement) {
                ro.observe(el.parentElement);
            }
        });
    }

    setup_2d_plot_resizing();

    // Auto phase correction (Normal) checkbox pre-load
    const autoDirectNormal = document.getElementById('normal_direct_dim_auto_phase_3d');
    if (autoDirectNormal) {
        autoDirectNormal.addEventListener('change', async function () {
            if (this.checked && typeof NUS3DPhasePipeline !== 'undefined' && window.tf) {
                if (!tfjs_normal_model) {
                    append_3d_log("[tfjs] Pre-loading Model 04...");
                    try {
                        tfjs_normal_model = await NUS3DPhasePipeline.loadModel(window.tf, 'js/model04_tfjs/model.json');
                        append_3d_log("[tfjs] Model 04 loaded successfully.");
                    } catch (err) {
                        append_3d_log("[tfjs-error] Failed to pre-load Model 04: " + err.message);
                    }
                }
            }
        });

        // "Show spectrum with artifact" remains independently selectable for manual phase correction
    }

});

/**
 * Setups 2D plot resizing.
 */
function setup_2d_plot_resizing() {
    if (typeof ResizeObserver === 'undefined') return;

    const plots = [
        { parent: "vis_parent", svg: "visualization", canvas: "canvas1", vert_box: "vert_trace_box_xy", get_plot: () => typeof main_plot !== 'undefined' ? main_plot : null },
        { parent: "vis_parent_xz", svg: "visualization_xz", canvas: "canvas_xz", vert_box: "vert_trace_box_xz", get_plot: () => typeof main_plot_xz !== 'undefined' ? main_plot_xz : null },
        { parent: "vis_parent_yz", svg: "visualization_yz", canvas: "canvas_yz", vert_box: "vert_trace_box_yz", get_plot: () => typeof main_plot_yz !== 'undefined' ? main_plot_yz : null },
        { parent: "vis_parent_proj", svg: "visualization_proj", canvas: "canvas_proj", vert_box: "vert_trace_box_proj", get_plot: () => typeof main_plot_proj !== 'undefined' ? main_plot_proj : null },
        { parent: "vis_parent_proj_y", svg: "visualization_proj_y", canvas: "canvas_proj_y", vert_box: "vert_trace_box_proj_y", get_plot: () => typeof main_plot_proj_y !== 'undefined' ? main_plot_proj_y : null },
        { parent: "vis_parent_proj_x", svg: "visualization_proj_x", canvas: "canvas_proj_x", vert_box: "vert_trace_box_proj_x", get_plot: () => typeof main_plot_proj_x !== 'undefined' ? main_plot_proj_x : null }
    ];

    const ro = new ResizeObserver((entries) => {
        for (let entry of entries) {
            let el = entry.target;
            let plot_info = plots.find(p => p.parent === el.id);
            if (!plot_info) continue;

            let plot_instance = plot_info.get_plot();
            if (!plot_instance) continue;

            let cr = get_content_size(plot_info.parent);
            if (!cr || cr.width <= 0 || cr.height <= 0) continue;

            let svg_el = document.getElementById(plot_info.svg);
            if (svg_el) {
                svg_el.setAttribute("width", cr.width);
                svg_el.setAttribute("height", cr.height);
            }

            let plot_font_size = 24;
            let margins = get_3d_plot_margins(plot_font_size);
            let plot_margin_left = margins.left;
            let plot_margin_bottom = margins.bottom;
            let plot_margin_top = margins.top;
            let plot_margin_right = margins.right;

            let plot_width = cr.width - plot_margin_left - plot_margin_right;
            let plot_height = cr.height - plot_margin_top - plot_margin_bottom;

            if (plot_width > 0 && plot_height > 0) {
                let canvas_el = document.getElementById(plot_info.canvas);
                if (canvas_el) {
                    canvas_el.style.left = plot_margin_left + "px";
                    canvas_el.style.top = plot_margin_top + "px";
                    canvas_el.setAttribute("width", Math.max(0, plot_width));
                    canvas_el.setAttribute("height", Math.max(0, plot_height));
                }
            }

            // Important: update the plot scales and visuals
            plot_instance.update({
                WIDTH: cr.width,
                HEIGHT: cr.height,
                MARGINS: margins,
                fontsize: plot_font_size
            });

            if (plot_info.vert_box) {
                let vb = document.getElementById(plot_info.vert_box);
                if (vb && vb.style.height !== cr.height + "px") {
                    vb.style.height = cr.height + "px";
                }
            }

            // Redraw/move all crosshairs with updated scales
            update_3d_crosshairs();
        }
    });

    plots.forEach(p => {
        let el = document.getElementById(p.parent);
        if (el) ro.observe(el);
    });

    const ro_1d = new ResizeObserver(() => {
        if (spectra_3d && spectra_3d.length > 0) {
            update_1d_traces_from_center();
        }
    });
    ['trace_z_svg', 'trace_y_svg', 'trace_x_svg', 'trace_proj_x_svg', 'trace_proj_y_x_svg', 'trace_proj_z_svg'].concat(VERT_TRACE_SVG_IDS).forEach(id => {
        const el = document.getElementById(id);
        if (el && el.parentElement) {
            ro_1d.observe(el.parentElement);
        }
    });
}


/**
 * XY Projection Plot Logic
 */
function init_proj_plot(s) {
    if (!s) return;

    let parent = document.getElementById("vis_parent_proj");
    if (!parent) return;
    let cr = parent.getBoundingClientRect();

    let plot_font_size = 24;
    let margins = get_3d_plot_margins(plot_font_size);
    let plot_margin_left = margins.left;
    let plot_margin_bottom = margins.bottom;
    let plot_margin_top = margins.top;
    let plot_margin_right = margins.right;

    let plot_width = Math.max(0, cr.width - plot_margin_left - plot_margin_right);
    let plot_height = Math.max(0, cr.height - plot_margin_top - plot_margin_bottom);

    let cvs = document.getElementById("canvas_proj");
    let svg = document.getElementById("visualization_proj");

    if (cvs) {
        cvs.style.position = "absolute";
        cvs.style.left = plot_margin_left + "px";
        cvs.style.top = plot_margin_top + "px";
        cvs.setAttribute("width", plot_width);
        cvs.setAttribute("height", plot_height);
    }

    if (svg) { svg.setAttribute("width", cr.width); svg.setAttribute("height", cr.height); }

    let input_proj = {
        WIDTH: cr.width,
        HEIGHT: cr.height,
        MARGINS: margins,
        fontsize: plot_font_size,
        x_ppm_start: s.x_ppm_start,
        x_ppm_step: s.x_ppm_step,
        y_ppm_start: s.y_ppm_start,
        y_ppm_step: s.y_ppm_step,
        n_direct: s.n_direct,
        n_indirect: s.n_indirect,
        drawto: "#visualization_proj",
        drawto_contour: "canvas_proj",
        drawto_infor: "infor_proj",
        size: [cr.width, cr.height],
        tooldiv: tooldiv,
        on_sync_views: sync_3d_views,
        b_show_cross_section: false
    };
    main_plot_proj = new plotit(input_proj);
    main_plot_proj.draw();
    if (typeof main_plot_proj.draw_center_lines === 'function') {
        main_plot_proj.draw_center_lines();
    }
    // Disable interactive behaviors
    main_plot_proj.cross_line_pause_flag = false;
    if (typeof main_plot_proj.enable_right_click_center === 'function') {
        main_plot_proj.enable_right_click_center(true);
    } else if (typeof main_plot_proj.allow_right_click === 'function') {
        main_plot_proj.allow_right_click(false);
    }

    update_all_plot_axis_labels();
    if (typeof update_all_secondary_axes === 'function') {
        update_all_secondary_axes();
    }

    if (main_plot && main_plot.xRange && main_plot.yRange) {
        sync_plot_xy_domain(main_plot_proj, main_plot.xRange.domain(), main_plot.yRange.domain());
    }
}

/**
 * Handles projection response.
 *
 * @param {any} data - Data
 * @param {any} type - Type
 */
function handle_proj_response(data, type) {
    let spec = (type === "proj") ? spectrum_proj : theoretical_spectrum_proj;
    if (!spec) return;

    if (data.contour_sign === 0) spec.cached_contour_pos = data;
    else spec.cached_contour_neg = data;

    refresh_proj_plot();
}

/**
 * Refreshes projection plot.
 */
function refresh_proj_plot() {
    if (!main_plot_proj || !spectrum_proj) return;

    let spectra_list = [spectrum_proj];
    if (theoretical_spectrum_proj) spectra_list.push(theoretical_spectrum_proj);
    let hsqc_proj = get_hsqc_overlay_for_plot('x', 'y');
    if (hsqc_proj && hsqc_proj.cached_contour_pos) spectra_list.push(hsqc_proj);

    render_to_plot(main_plot_proj, spectra_list);
}

/**
 * Renders to plot.
 *
 * @param {any} plot - Plot
 * @param {any} spectra_list - Spectra list
 */
function render_to_plot(plot, spectra_list) {
    if (!plot) return;

    if (typeof plot.set_spectra === 'function') {
        plot.set_spectra(spectra_list);
    } else {
        plot.local_spectra = spectra_list;
    }

    let points_pos_list = [];
    let len_pos_list = [];
    let poly_pos_list = [];
    let points_neg_list = [];
    let len_neg_list = [];
    let poly_neg_list = [];
    let color_pos_list = [];
    let color_neg_list = [];
    let lbs_pos_list = [];
    let lbs_neg_list = [];
    let start_pos_list = [];
    let start_neg_list = [];
    let spectral_info_list = [];
    let spectral_order_list = [];

    let total_points = 0;

    for (let i = 0; i < spectra_list.length; i++) {
        let spec = spectra_list[i];
        if (!spec.cached_contour_pos) continue;

        let p_pos = spec.cached_contour_pos.points;
        if (!(p_pos instanceof Float32Array)) p_pos = new Float32Array(p_pos);

        let p_neg = spec.cached_contour_neg ? spec.cached_contour_neg.points : new Float32Array([]);
        if (!(p_neg instanceof Float32Array)) p_neg = new Float32Array(p_neg);

        points_pos_list.push(p_pos);
        points_neg_list.push(p_neg);

        len_pos_list.push(spec.cached_contour_pos.levels_length);
        poly_pos_list.push(spec.cached_contour_pos.polygon_length);
        len_neg_list.push(spec.cached_contour_neg ? spec.cached_contour_neg.levels_length : []);
        poly_neg_list.push(spec.cached_contour_neg ? spec.cached_contour_neg.polygon_length : []);

        color_pos_list.push(hexToRgb(spec.spectrum_color));
        color_neg_list.push(spec.spectrum_color_negative ? hexToRgb(spec.spectrum_color_negative) : [0, 0, 0, 1]);

        lbs_pos_list.push(0);
        lbs_neg_list.push(0);

        start_pos_list.push(total_points);
        total_points += p_pos.length;
        start_neg_list.push(total_points);
        total_points += p_neg.length;

        const render_idx = spectral_info_list.length;
        spectral_info_list.push({
            x_ppm_start: spec.x_ppm_start,
            x_ppm_step: spec.x_ppm_step,
            y_ppm_start: spec.y_ppm_start,
            y_ppm_step: spec.y_ppm_step,
            x_ppm_ref: 0,
            y_ppm_ref: 0
        });
        if (is_hsqc_overlay_spec(spec)) {
            spectral_order_list.unshift(render_idx);
        } else {
            spectral_order_list.push(render_idx);
        }
    }

    if (spectral_order_list.length === 0) return;

    let combined_points = new Float32Array(total_points);
    let offset = 0;
    for (let i = 0; i < points_pos_list.length; i++) {
        combined_points.set(points_pos_list[i], offset);
        offset += points_pos_list[i].length;
        combined_points.set(points_neg_list[i], offset);
        offset += points_neg_list[i].length;
    }

    plot.spectral_order = spectral_order_list;
    plot.contour_plot.spectral_order = spectral_order_list;
    plot.contour_plot.set_data(
        spectral_info_list,
        combined_points,
        start_pos_list,
        poly_pos_list,
        len_pos_list,
        color_pos_list,
        lbs_pos_list,
        start_neg_list,
        poly_neg_list,
        len_neg_list,
        color_neg_list,
        lbs_neg_list
    );

    let x_dom = plot.xRange.domain();
    let y_dom = plot.yRange.domain();
    plot.contour_plot.setCamera_ppm(x_dom[0], x_dom[1], y_dom[0], y_dom[1]);
    plot.contour_plot.drawScene();
}

/**
 * Gets the active 2D projection mode ('max' or 'mean').
 *
 * @returns {'max'|'mean'}
 */
function get_projection_mode() {
    const sel = document.getElementById('proj_mode_select');
    if (sel && (sel.value === 'max' || sel.value === 'mean')) {
        projection_mode = sel.value;
    }
    return projection_mode;
}

/**
 * Synchronizes all projection mode selectors and section titles in the UI.
 *
 * @param {'max'|'mean'} mode
 */
function update_projection_mode_ui(mode) {
    ['proj_mode_select', 'proj_z_mode_select', 'proj_y_mode_select', 'proj_x_mode_select'].forEach(id => {
        const el = document.getElementById(id);
        if (el) el.value = mode;
    });
    const modeLabel = mode === 'mean' ? 'Mean' : 'Max';
    const titleMap = {
        proj_z_title: `z-Projection (${modeLabel}) View`,
        proj_y_title: `y-Projection (${modeLabel}) View`,
        proj_x_title: `x-Projection (${modeLabel}) View`
    };
    Object.entries(titleMap).forEach(([id, text]) => {
        const el = document.getElementById(id);
        if (el) el.textContent = text;
    });
}

/**
 * Sets the 2D projection mode ('max' or 'mean') and regenerates projections if loaded.
 *
 * @param {'max'|'mean'} mode
 */
function set_projection_mode(mode) {
    const normalized = (mode === 'mean') ? 'mean' : 'max';
    projection_mode = normalized;
    update_projection_mode_ui(normalized);

    if (spectra_3d && spectra_3d.length > 0) {
        const c1 = document.getElementById('container_projection_view');
        const c2 = document.getElementById('container_projection_y_view');
        const c3 = document.getElementById('container_projection_x_view');
        const isVisible = (c1 && c1.style.display !== 'none') ||
            (c2 && c2.style.display !== 'none') ||
            (c3 && c3.style.display !== 'none');
        if (spectrum_proj || isVisible) {
            generate_projection_spectrum();
        }
    }
}

/**
 * Computes 2D projection arrays ('max' by largest absolute value preserving sign, or 'mean')
 * from a 3D stack of 2D slices.
 *
 * @param {Array<object>} slices - Array of 2D slice spectrum objects
 * @param {'x'|'y'|'z'} axis - Axis to collapse
 * @param {number} nx - Direct dimension length
 * @param {number} ny - Indirect 1 dimension length
 * @param {'max'|'mean'} mode - Projection aggregation mode
 * @param {boolean} include_ri - Whether to also project raw_data_ri
 * @returns {{ raw: Float32Array, raw_ri: Float32Array|null }}
 */
function compute_2d_projection_arrays(slices, axis, nx, ny, mode, include_ri) {
    const nz = slices ? slices.length : 0;
    const isMax = mode !== 'mean';

    if (axis === 'z') {
        const len = nx * ny;
        const raw = new Float32Array(len);
        const raw_ri = include_ri ? new Float32Array(len) : null;
        if (nx <= 0 || ny <= 0 || nz <= 0) return { raw, raw_ri };

        let firstValid = true;
        let validCount = 0;

        for (let z = 0; z < nz; z++) {
            const slice = slices[z];
            const slice_data = slice && slice.raw_data;
            if (!slice_data || slice_data.length !== len) continue;
            const slice_ri = include_ri ? slice.raw_data_ri : null;
            validCount++;

            if (isMax) {
                for (let i = 0; i < len; i++) {
                    const v = slice_data[i];
                    if (firstValid || Math.abs(v) > Math.abs(raw[i])) {
                        raw[i] = v;
                        if (raw_ri && slice_ri) raw_ri[i] = slice_ri[i];
                    }
                }
                firstValid = false;
            } else {
                for (let i = 0; i < len; i++) {
                    raw[i] += slice_data[i];
                }
                if (raw_ri && slice_ri) {
                    for (let i = 0; i < len; i++) {
                        raw_ri[i] += slice_ri[i];
                    }
                }
            }
        }
        if (!isMax && validCount > 0) {
            for (let i = 0; i < len; i++) {
                raw[i] /= validCount;
                if (raw_ri) raw_ri[i] /= validCount;
            }
        }
        return { raw, raw_ri };
    }

    if (axis === 'y') {
        const raw = new Float32Array(nx * nz);
        const raw_ri = include_ri ? new Float32Array(nx * nz) : null;
        if (nx <= 0 || ny <= 0 || nz <= 0) return { raw, raw_ri };

        for (let z = 0; z < nz; z++) {
            const slice = slices[z];
            const slice_data = slice && slice.raw_data;
            if (!slice_data || slice_data.length !== nx * ny) continue;
            const slice_ri = include_ri ? slice.raw_data_ri : null;
            const dstRow = z * nx;

            if (isMax) {
                for (let x = 0; x < nx; x++) {
                    let best = slice_data[x];
                    let bestRi = (raw_ri && slice_ri) ? slice_ri[x] : 0;
                    for (let y = 1; y < ny; y++) {
                        const srcIdx = y * nx + x;
                        const v = slice_data[srcIdx];
                        if (Math.abs(v) > Math.abs(best)) {
                            best = v;
                            if (raw_ri && slice_ri) bestRi = slice_ri[srcIdx];
                        }
                    }
                    raw[dstRow + x] = best;
                    if (raw_ri) raw_ri[dstRow + x] = bestRi;
                }
            } else {
                for (let y = 0; y < ny; y++) {
                    const srcRow = y * nx;
                    for (let x = 0; x < nx; x++) {
                        raw[dstRow + x] += slice_data[srcRow + x];
                        if (raw_ri && slice_ri) raw_ri[dstRow + x] += slice_ri[srcRow + x];
                    }
                }
            }
        }
        if (!isMax && ny > 0) {
            for (let i = 0; i < nx * nz; i++) {
                raw[i] /= ny;
                if (raw_ri) raw_ri[i] /= ny;
            }
        }
        return { raw, raw_ri };
    }

    // axis === 'x'
    const raw = new Float32Array(ny * nz);
    if (nx <= 0 || ny <= 0 || nz <= 0) return { raw, raw_ri: null };

    for (let z = 0; z < nz; z++) {
        const slice = slices[z];
        const slice_data = slice && slice.raw_data;
        if (!slice_data || slice_data.length !== nx * ny) continue;
        const dstRow = z * ny;

        for (let y = 0; y < ny; y++) {
            const srcRow = y * nx;
            if (isMax) {
                let best = slice_data[srcRow];
                for (let x = 1; x < nx; x++) {
                    const v = slice_data[srcRow + x];
                    if (Math.abs(v) > Math.abs(best)) {
                        best = v;
                    }
                }
                raw[dstRow + y] = best;
            } else {
                let sum = 0;
                for (let x = 0; x < nx; x++) {
                    sum += slice_data[srcRow + x];
                }
                raw[dstRow + y] = sum / nx;
            }
        }
    }
    return { raw, raw_ri: null };
}

/**
 * Generates projection spectrum.
 */
function generate_projection_spectrum() {
    if (!spectra_3d || spectra_3d.length === 0) return;

    const mode = get_projection_mode();
    update_projection_mode_ui(mode);

    let s0 = spectra_3d[0];
    let nx = s0.n_direct;
    let ny = s0.n_indirect;
    let nz = spectra_3d.length;
    let has_ri = spectra_3d.every(s => s.raw_data_ri && s.raw_data_ri.length > 0);

    let spec = new spectrum();
    spec.n_direct = nx;
    spec.n_indirect = ny;
    spec.x_ppm_start = s0.x_ppm_start;
    spec.x_ppm_step = s0.x_ppm_step;
    spec.y_ppm_start = s0.y_ppm_start;
    spec.y_ppm_step = s0.y_ppm_step;

    let projZ = compute_2d_projection_arrays(spectra_3d, 'z', nx, ny, mode, has_ri);
    let raw = projZ.raw;
    spec.raw_data = raw;
    if (has_ri && projZ.raw_ri) spec.raw_data_ri = projZ.raw_ri;

    // Estimate noise level for the projected 2D spectrum separately
    spec.noise_level = mathTool.estimate_noise_level(nx, ny, raw);
    adjust_proj_noise(spec, "proj_noise_level_display");

    let multiplier = parseFloat(document.getElementById("proj_contour_start_multiplier").value) || 6.0;
    let scale = parseFloat(document.getElementById("proj_contour_scale_factor").value) || 1.4;

    spec.levels = calculate_levels(spec.noise_level, scale, 30, multiplier, scale);
    spec.negative_levels = calculate_negative_levels(spec.noise_level, scale, 30, multiplier, scale);
    spec.spectrum_color = "#0000ff";
    spec.spectrum_color_negative = "#0000ff";

    spectrum_proj = spec;
    request_contour_calculation(spec, 0, 0, "proj");
    request_contour_calculation(spec, 0, 1, "proj");

    // Y-Projection (XZ Plane)
    let specY = new spectrum();
    specY.n_direct = nx;
    specY.n_indirect = nz;
    specY.x_ppm_start = s0.x_ppm_start;
    specY.x_ppm_step = s0.x_ppm_step;
    specY.y_ppm_start = s0.z_ppm_start;
    specY.y_ppm_step = s0.z_ppm_step;

    let projY = compute_2d_projection_arrays(spectra_3d, 'y', nx, ny, mode, has_ri);
    let rawY = projY.raw;
    specY.raw_data = rawY;
    if (has_ri && projY.raw_ri) specY.raw_data_ri = projY.raw_ri;

    specY.noise_level = mathTool.estimate_noise_level(nx, nz, rawY);
    adjust_proj_noise(specY, "proj_y_noise_level_display");

    let multiplierY = parseFloat(document.getElementById("proj_y_contour_start_multiplier").value) || 6.0;
    let scaleY = parseFloat(document.getElementById("proj_y_contour_scale_factor").value) || 1.4;

    specY.levels = calculate_levels(specY.noise_level, scaleY, 30, multiplierY, scaleY);
    specY.negative_levels = calculate_negative_levels(specY.noise_level, scaleY, 30, multiplierY, scaleY);
    specY.spectrum_color = "#0000ff";
    specY.spectrum_color_negative = "#0000ff";

    spectrum_proj_y = specY;
    request_contour_calculation(specY, 0, 0, "proj_y");
    request_contour_calculation(specY, 0, 1, "proj_y");

    // X-Projection (Along Direct dimension F2/z, showing F3/x vs F1/y)
    let specX = new spectrum();
    specX.n_direct = ny;
    specX.n_indirect = nz;
    specX.x_ppm_start = s0.y_ppm_start;
    specX.x_ppm_step = s0.y_ppm_step;
    specX.y_ppm_start = s0.z_ppm_start;
    specX.y_ppm_step = s0.z_ppm_step;

    let projX = compute_2d_projection_arrays(spectra_3d, 'x', nx, ny, mode, false);
    let rawX = projX.raw;
    specX.raw_data = rawX;
    specX.noise_level = mathTool.estimate_noise_level(ny, nz, rawX);
    adjust_proj_noise(specX, "proj_x_noise_level_display");

    let multiplierX = parseFloat(document.getElementById("proj_x_contour_start_multiplier").value) || 6.0;
    let scaleX = parseFloat(document.getElementById("proj_x_contour_scale_factor").value) || 1.4;

    specX.levels = calculate_levels(specX.noise_level, scaleX, 30, multiplierX, scaleX);
    specX.negative_levels = calculate_negative_levels(specX.noise_level, scaleX, 30, multiplierX, scaleX);
    specX.spectrum_color = "#0000ff";
    specX.spectrum_color_negative = "#0000ff";

    spectrum_proj_x = specX;
    request_contour_calculation(specX, 0, 0, "proj_x");
    request_contour_calculation(specX, 0, 1, "proj_x");

    // Theoretical projection
    if (theoretical_spectra_3d && theoretical_spectra_3d.length > 0) {
        let st0 = theoretical_spectra_3d[0];
        let spec_theo = new spectrum();
        spec_theo.n_direct = nx;
        spec_theo.n_indirect = ny;
        spec_theo.x_ppm_start = st0.x_ppm_start;
        spec_theo.x_ppm_step = st0.x_ppm_step;
        spec_theo.y_ppm_start = st0.y_ppm_start;
        spec_theo.y_ppm_step = st0.y_ppm_step;

        spec_theo.raw_data = compute_2d_projection_arrays(theoretical_spectra_3d, 'z', nx, ny, mode, false).raw;
        spec_theo.noise_level = spec.noise_level;
        spec_theo.levels = spec.levels;
        spec_theo.negative_levels = spec.negative_levels;
        spec_theo.spectrum_color = "#ff0000";
        spec_theo.spectrum_color_negative = "#ff0000";

        theoretical_spectrum_proj = spec_theo;
        request_contour_calculation(spec_theo, 0, 0, "proj_theo");
        request_contour_calculation(spec_theo, 0, 1, "proj_theo");

        // Theoretical Y-Projection
        let spec_theo_y = new spectrum();
        spec_theo_y.n_direct = nx;
        spec_theo_y.n_indirect = theoretical_spectra_3d.length;
        spec_theo_y.x_ppm_start = st0.x_ppm_start;
        spec_theo_y.x_ppm_step = st0.x_ppm_step;
        spec_theo_y.y_ppm_start = st0.z_ppm_start;
        spec_theo_y.y_ppm_step = st0.z_ppm_step;

        spec_theo_y.raw_data = compute_2d_projection_arrays(theoretical_spectra_3d, 'y', nx, ny, mode, false).raw;
        spec_theo_y.noise_level = specY.noise_level;
        spec_theo_y.levels = specY.levels;
        spec_theo_y.negative_levels = specY.negative_levels;
        spec_theo_y.spectrum_color = "#ff0000";
        spec_theo_y.spectrum_color_negative = "#ff0000";

        theoretical_spectrum_proj_y = spec_theo_y;
        request_contour_calculation(spec_theo_y, 0, 0, "proj_y_theo");
        request_contour_calculation(spec_theo_y, 0, 1, "proj_y_theo");

        // Theoretical X-Projection
        let spec_theo_x = new spectrum();
        spec_theo_x.n_direct = ny;
        spec_theo_x.n_indirect = theoretical_spectra_3d.length;
        spec_theo_x.x_ppm_start = st0.y_ppm_start;
        spec_theo_x.x_ppm_step = st0.y_ppm_step;
        spec_theo_x.y_ppm_start = st0.z_ppm_start;
        spec_theo_x.y_ppm_step = st0.z_ppm_step;

        spec_theo_x.raw_data = compute_2d_projection_arrays(theoretical_spectra_3d, 'x', nx, ny, mode, false).raw;
        spec_theo_x.noise_level = specX.noise_level;
        spec_theo_x.levels = specX.levels;
        spec_theo_x.negative_levels = specX.negative_levels;
        spec_theo_x.spectrum_color = "#ff0000";
        spec_theo_x.spectrum_color_negative = "#ff0000";

        theoretical_spectrum_proj_x = spec_theo_x;
        request_contour_calculation(spec_theo_x, 0, 0, "proj_x_theo");
        request_contour_calculation(spec_theo_x, 0, 1, "proj_x_theo");
    }
    update_1d_traces_from_center();
}

/**
 * Estimates projection noise.
 */
function estimate_proj_noise() {
    if (!spectrum_proj) return;
    let raw = spectrum_proj.raw_data;
    let nx = spectrum_proj.n_direct;
    let ny = spectrum_proj.n_indirect;

    spectrum_proj.noise_level = mathTool.estimate_noise_level(nx, ny, raw);
    adjust_proj_noise(spectrum_proj, "proj_noise_level_display");

    update_proj_contour_levels();
}

/**
 * Updates projection contour levels.
 */
function update_proj_contour_levels() {
    if (!spectrum_proj) return;

    let multiplier = parseFloat(document.getElementById("proj_contour_start_multiplier").value) || 6.0;
    let scale = parseFloat(document.getElementById("proj_contour_scale_factor").value) || 1.4;

    spectrum_proj.spectrum_color = "#0000ff";
    spectrum_proj.spectrum_color_negative = "#0000ff";
    spectrum_proj.levels = calculate_levels(spectrum_proj.noise_level, scale, 30, multiplier, scale);
    spectrum_proj.negative_levels = calculate_negative_levels(spectrum_proj.noise_level, scale, 30, multiplier, scale);
    spectrum_proj.cached_contour_pos = null;
    spectrum_proj.cached_contour_neg = null;

    request_contour_calculation(spectrum_proj, 0, 0, "proj");
    request_contour_calculation(spectrum_proj, 0, 1, "proj");

    if (theoretical_spectrum_proj) {
        theoretical_spectrum_proj.spectrum_color = "#ff0000";
        theoretical_spectrum_proj.spectrum_color_negative = "#ff0000";
        theoretical_spectrum_proj.levels = spectrum_proj.levels;
        theoretical_spectrum_proj.negative_levels = spectrum_proj.negative_levels;
        theoretical_spectrum_proj.cached_contour_pos = null;
        theoretical_spectrum_proj.cached_contour_neg = null;
        request_contour_calculation(theoretical_spectrum_proj, 0, 0, "proj_theo");
        request_contour_calculation(theoretical_spectrum_proj, 0, 1, "proj_theo");
    }
}

/**
 * Resets projection zoom.
 */
function reset_proj_zoom() {
    if (!main_plot_proj || !spectrum_proj) return;
    let s = spectrum_proj;
    let x_dom = [s.x_ppm_start, s.x_ppm_start + s.x_ppm_step * s.n_direct];
    let y_dom = [s.y_ppm_start, s.y_ppm_start + s.y_ppm_step * s.n_indirect];
    main_plot_proj.resetzoom(x_dom, y_dom);
}

/**
 * Y-Projection (XZ) Plot Logic
 */
function init_proj_y_plot(s) {
    if (!s) return;

    let parent = document.getElementById("vis_parent_proj_y");
    if (!parent) return;
    let cr = parent.getBoundingClientRect();

    let plot_font_size = 24;
    let margins = get_3d_plot_margins(plot_font_size);
    let plot_margin_left = margins.left;
    let plot_margin_bottom = margins.bottom;
    let plot_margin_top = margins.top;
    let plot_margin_right = margins.right;

    let plot_width = Math.max(0, cr.width - plot_margin_left - plot_margin_right);
    let plot_height = Math.max(0, cr.height - plot_margin_top - plot_margin_bottom);

    let cvs = document.getElementById("canvas_proj_y");
    let svg = document.getElementById("visualization_proj_y");

    if (cvs) {
        cvs.style.position = "absolute";
        cvs.style.left = plot_margin_left + "px";
        cvs.style.top = plot_margin_top + "px";
        cvs.setAttribute("width", plot_width);
        cvs.setAttribute("height", plot_height);
    }

    if (svg) { svg.setAttribute("width", cr.width); svg.setAttribute("height", cr.height); }

    let input_proj = {
        WIDTH: cr.width,
        HEIGHT: cr.height,
        MARGINS: margins,
        fontsize: plot_font_size,
        x_ppm_start: s.x_ppm_start,
        x_ppm_step: s.x_ppm_step,
        y_ppm_start: s.z_ppm_start, // Corrected: use Z-axis for vertical
        y_ppm_step: s.z_ppm_step,   // Corrected
        n_direct: s.n_direct,
        n_indirect: spectra_3d.length, // Corrected: number of planes
        drawto: "#visualization_proj_y",
        drawto_contour: "canvas_proj_y",
        drawto_infor: "infor_proj_y",
        size: [cr.width, cr.height],
        tooldiv: tooldiv,
        on_sync_views: sync_3d_views,
        b_show_cross_section: false
    };
    main_plot_proj_y = new plotit(input_proj);
    main_plot_proj_y.draw();
    if (typeof main_plot_proj_y.draw_center_lines === 'function') {
        main_plot_proj_y.draw_center_lines();
    }
    main_plot_proj_y.cross_line_pause_flag = false;
    if (typeof main_plot_proj_y.enable_right_click_center === 'function') {
        main_plot_proj_y.enable_right_click_center(true);
    } else if (typeof main_plot_proj_y.allow_right_click === 'function') {
        main_plot_proj_y.allow_right_click(false);
    }

    update_all_plot_axis_labels();
    if (typeof update_all_secondary_axes === 'function') {
        update_all_secondary_axes();
    }

    if (main_plot_xz && main_plot_xz.xRange && main_plot_xz.yRange) {
        sync_plot_xy_domain(main_plot_proj_y, main_plot_xz.xRange.domain(), main_plot_xz.yRange.domain());
    }
}

/**
 * Handles projection Y response.
 *
 * @param {any} data - Data
 * @param {any} type - Type
 */
function handle_proj_y_response(data, type) {
    let spec = (type === "proj_y") ? spectrum_proj_y : theoretical_spectrum_proj_y;
    if (!spec) return;

    if (data.contour_sign === 0) spec.cached_contour_pos = data;
    else spec.cached_contour_neg = data;

    refresh_proj_y_plot();
}

/**
 * Refreshes projection Y plot.
 */
function refresh_proj_y_plot() {
    if (!main_plot_proj_y || !spectrum_proj_y) return;

    let spectra_list = [spectrum_proj_y];
    if (theoretical_spectrum_proj_y) spectra_list.push(theoretical_spectrum_proj_y);
    let hsqc_proj_y = get_hsqc_overlay_for_plot('x', 'z');
    if (hsqc_proj_y && hsqc_proj_y.cached_contour_pos) spectra_list.push(hsqc_proj_y);

    render_to_plot(main_plot_proj_y, spectra_list);
}

/**
 * Estimates projection Y noise.
 */
function estimate_proj_y_noise() {
    if (!spectrum_proj_y) return;
    let raw = spectrum_proj_y.raw_data;
    let nx = spectrum_proj_y.n_direct;
    let nz = spectrum_proj_y.n_indirect;

    spectrum_proj_y.noise_level = mathTool.estimate_noise_level(nx, nz, raw);
    adjust_proj_noise(spectrum_proj_y, "proj_y_noise_level_display");

    update_proj_y_contour_levels();
}

/**
 * Updates projection Y contour levels.
 */
function update_proj_y_contour_levels() {
    if (!spectrum_proj_y) return;

    let multiplier = parseFloat(document.getElementById("proj_y_contour_start_multiplier").value) || 6.0;
    let scale = parseFloat(document.getElementById("proj_y_contour_scale_factor").value) || 1.4;

    spectrum_proj_y.spectrum_color = "#0000ff";
    spectrum_proj_y.spectrum_color_negative = "#0000ff";
    spectrum_proj_y.levels = calculate_levels(spectrum_proj_y.noise_level, scale, 30, multiplier, scale);
    spectrum_proj_y.negative_levels = calculate_negative_levels(spectrum_proj_y.noise_level, scale, 30, multiplier, scale);
    spectrum_proj_y.cached_contour_pos = null;
    spectrum_proj_y.cached_contour_neg = null;

    request_contour_calculation(spectrum_proj_y, 0, 0, "proj_y");
    request_contour_calculation(spectrum_proj_y, 0, 1, "proj_y");

    if (theoretical_spectrum_proj_y) {
        theoretical_spectrum_proj_y.spectrum_color = "#ff0000";
        theoretical_spectrum_proj_y.spectrum_color_negative = "#ff0000";
        theoretical_spectrum_proj_y.levels = spectrum_proj_y.levels;
        theoretical_spectrum_proj_y.negative_levels = spectrum_proj_y.negative_levels;
        theoretical_spectrum_proj_y.cached_contour_pos = null;
        theoretical_spectrum_proj_y.cached_contour_neg = null;
        request_contour_calculation(theoretical_spectrum_proj_y, 0, 0, "proj_y_theo");
        request_contour_calculation(theoretical_spectrum_proj_y, 0, 1, "proj_y_theo");
    }
}

/**
 * Resets projection Y zoom.
 */
function reset_proj_y_zoom() {
    if (!main_plot_proj_y || !spectrum_proj_y) return;
    let s = spectrum_proj_y;
    let x_dom = [s.x_ppm_start, s.x_ppm_start + s.x_ppm_step * s.n_direct];
    let y_dom = [s.y_ppm_start, s.y_ppm_start + s.y_ppm_step * s.n_indirect];
    main_plot_proj_y.resetzoom(x_dom, y_dom);
}

/**
 * X-Projection (Collapse Direct) Plot Logic
 */
function init_proj_x_plot(s) {
    if (!s) return;

    let parent = document.getElementById("vis_parent_proj_x");
    if (!parent) return;
    let cr = parent.getBoundingClientRect();

    let plot_font_size = 24;
    let margins = get_3d_plot_margins(plot_font_size);
    let plot_margin_left = margins.left;
    let plot_margin_bottom = margins.bottom;
    let plot_margin_top = margins.top;
    let plot_margin_right = margins.right;

    let plot_width = Math.max(0, cr.width - plot_margin_left - plot_margin_right);
    let plot_height = Math.max(0, cr.height - plot_margin_top - plot_margin_bottom);

    let cvs = document.getElementById("canvas_proj_x");
    let svg = document.getElementById("visualization_proj_x");

    if (cvs) {
        cvs.style.position = "absolute";
        cvs.style.left = plot_margin_left + "px";
        cvs.style.top = plot_margin_top + "px";
        cvs.setAttribute("width", plot_width);
        cvs.setAttribute("height", plot_height);
    }

    if (svg) { svg.setAttribute("width", cr.width); svg.setAttribute("height", cr.height); }

    let input_proj = {
        WIDTH: cr.width,
        HEIGHT: cr.height,
        MARGINS: margins,
        fontsize: plot_font_size,
        x_ppm_start: s.y_ppm_start,
        x_ppm_step: s.y_ppm_step,
        y_ppm_start: s.z_ppm_start,
        y_ppm_step: s.z_ppm_step,
        n_direct: s.n_indirect, // In X-proj, Indirect 1 is direct
        n_indirect: spectra_3d.length, // Indirect 2 is indirect
        drawto: "#visualization_proj_x",
        drawto_contour: "canvas_proj_x",
        drawto_infor: "infor_proj_x",
        size: [cr.width, cr.height],
        tooldiv: tooldiv,
        on_sync_views: sync_3d_views,
        b_show_cross_section: false
    };
    main_plot_proj_x = new plotit(input_proj);
    main_plot_proj_x.draw();
    if (typeof main_plot_proj_x.draw_center_lines === 'function') {
        main_plot_proj_x.draw_center_lines();
    }
    main_plot_proj_x.cross_line_pause_flag = false;

    if (typeof main_plot_proj_x.enable_right_click_center === 'function') {
        main_plot_proj_x.enable_right_click_center(true);
    } else if (typeof main_plot_proj_x.allow_right_click === 'function') {
        main_plot_proj_x.allow_right_click(false);
    }

    update_all_plot_axis_labels();
    if (typeof update_all_secondary_axes === 'function') {
        update_all_secondary_axes();
    }

    if (main_plot_yz && main_plot_yz.xRange && main_plot_yz.yRange) {
        sync_plot_xy_domain(main_plot_proj_x, main_plot_yz.yRange.domain(), main_plot_yz.xRange.domain());
    }
}

/**
 * Handles projection X response.
 *
 * @param {any} data - Data
 * @param {any} type - Type
 */
function handle_proj_x_response(data, type) {
    let spec = (type === "proj_x") ? spectrum_proj_x : theoretical_spectrum_proj_x;
    if (!spec) return;

    if (data.contour_sign === 0) spec.cached_contour_pos = data;
    else spec.cached_contour_neg = data;

    refresh_proj_x_plot();
}

/**
 * Refreshes projection X plot.
 */
function refresh_proj_x_plot() {
    if (!main_plot_proj_x || !spectrum_proj_x) return;

    let spectra_list = [spectrum_proj_x];
    if (theoretical_spectrum_proj_x) spectra_list.push(theoretical_spectrum_proj_x);
    let hsqc_proj_x = get_hsqc_overlay_for_plot('y', 'z');
    if (hsqc_proj_x && hsqc_proj_x.cached_contour_pos) spectra_list.push(hsqc_proj_x);

    render_to_plot(main_plot_proj_x, spectra_list);
}

/**
 * Estimates projection X noise.
 */
function estimate_proj_x_noise() {
    if (!spectrum_proj_x) return;
    let raw = spectrum_proj_x.raw_data;
    let nx = spectrum_proj_x.n_direct;
    let ny = spectrum_proj_x.n_indirect;

    spectrum_proj_x.noise_level = mathTool.estimate_noise_level(nx, ny, raw);
    adjust_proj_noise(spectrum_proj_x, "proj_x_noise_level_display");

    update_proj_x_contour_levels();
}

/**
 * Updates projection X contour levels.
 */
function update_proj_x_contour_levels() {
    if (!spectrum_proj_x) return;

    let multiplier = parseFloat(document.getElementById("proj_x_contour_start_multiplier").value) || 6.0;
    let scale = parseFloat(document.getElementById("proj_x_contour_scale_factor").value) || 1.4;

    spectrum_proj_x.spectrum_color = "#0000ff";
    spectrum_proj_x.spectrum_color_negative = "#0000ff";
    spectrum_proj_x.levels = calculate_levels(spectrum_proj_x.noise_level, scale, 30, multiplier, scale);
    spectrum_proj_x.negative_levels = calculate_negative_levels(spectrum_proj_x.noise_level, scale, 30, multiplier, scale);
    spectrum_proj_x.cached_contour_pos = null;
    spectrum_proj_x.cached_contour_neg = null;

    request_contour_calculation(spectrum_proj_x, 0, 0, "proj_x");
    request_contour_calculation(spectrum_proj_x, 0, 1, "proj_x");

    if (theoretical_spectrum_proj_x) {
        theoretical_spectrum_proj_x.spectrum_color = "#ff0000";
        theoretical_spectrum_proj_x.spectrum_color_negative = "#ff0000";
        theoretical_spectrum_proj_x.levels = spectrum_proj_x.levels;
        theoretical_spectrum_proj_x.negative_levels = spectrum_proj_x.negative_levels;
        theoretical_spectrum_proj_x.cached_contour_pos = null;
        theoretical_spectrum_proj_x.cached_contour_neg = null;
        request_contour_calculation(theoretical_spectrum_proj_x, 0, 0, "proj_x_theo");
        request_contour_calculation(theoretical_spectrum_proj_x, 0, 1, "proj_x_theo");
    }
}

/**
 * Resets projection X zoom.
 */
function reset_proj_x_zoom() {
    if (!main_plot_proj_x || !spectrum_proj_x) return;
    let s = spectrum_proj_x;
    let x_dom = [s.x_ppm_start, s.x_ppm_start + s.x_ppm_step * s.n_direct];
    let y_dom = [s.y_ppm_start, s.y_ppm_start + s.y_ppm_step * s.n_indirect];
    main_plot_proj_x.resetzoom(x_dom, y_dom);
}

/**
 * Synchronizes from projection X plot.
 *
 * @param {boolean} [is_end] - Is end Default is true.
 */
function sync_from_proj_x_plot(is_end = true) {
    if (main_plot_proj_x && main_plot_proj_x.xRange && main_plot_proj_x.yRange && main_plot_yz) {
        let y_domain = main_plot_proj_x.xRange.domain();
        let z_domain = main_plot_proj_x.yRange.domain();
        sync_plot_xy_domain(main_plot_yz, z_domain, y_domain);
        sync_from_yz_plot(is_end);
        return;
    }
    update_1d_traces_from_center();
    update_3d_crosshairs();
}

/**
 * Synchronizes from projection plot.
 *
 * @param {boolean} [is_end] - Is end Default is true.
 */
function sync_from_proj_plot(is_end = true) {
    if (main_plot_proj && main_plot_proj.xRange && main_plot_proj.yRange && main_plot) {
        let x_domain = main_plot_proj.xRange.domain();
        let y_domain = main_plot_proj.yRange.domain();
        sync_plot_xy_domain(main_plot, x_domain, y_domain);
        if (main_plot.x_cross_section_plot) {
            main_plot.x_cross_section_plot.zoom_x(main_plot.xscale);
        }
        if (main_plot.y_cross_section_plot) {
            main_plot.y_cross_section_plot.zoom_y(main_plot.yscale);
        }
        sync_sliders_to_center(is_end);
        return;
    }
    update_1d_traces_from_center();
    update_3d_crosshairs();
}

/**
 * Synchronizes from projection Y plot.
 *
 * @param {boolean} [is_end] - Is end Default is true.
 */
function sync_from_proj_y_plot(is_end = true) {
    if (main_plot_proj_y && main_plot_proj_y.xRange && main_plot_proj_y.yRange && main_plot_xz) {
        let x_domain = main_plot_proj_y.xRange.domain();
        let z_domain = main_plot_proj_y.yRange.domain();
        sync_plot_xy_domain(main_plot_xz, x_domain, z_domain);
        sync_from_xz_plot(is_end);
        return;
    }
    update_1d_traces_from_center();
    update_3d_crosshairs();
}

/**
 * Global synchronization function called by plotit instances
 * @param {object} plot_instance The plot instance that triggered the sync
 * @param {boolean} is_end True if the interaction (drag/zoom) has ended
 */
function sync_3d_views(plot_instance, is_end) {
    if (plot_instance === main_plot_proj) {
        sync_from_proj_plot(is_end);
    } else if (plot_instance === main_plot_proj_y) {
        sync_from_proj_y_plot(is_end);
    } else if (plot_instance === main_plot_proj_x) {
        sync_from_proj_x_plot(is_end);
    } else if (plot_instance === main_plot) {
        sync_sliders_to_center(is_end);
    } else if (plot_instance === main_plot_xz) {
        sync_from_xz_plot(is_end);
    } else if (plot_instance === main_plot_yz) {
        sync_from_yz_plot(is_end);
    }
}
/**
 * Applies trace phase.
 */
function apply_trace_phase() {
    if (!spectra_3d || spectra_3d.length === 0) return;
    if (!spectra_3d.every(s => s.raw_data_ri && s.raw_data_ri.length > 0)) {
        alert("RI data not available for all slices. Phase correction cannot be applied.");
        return;
    }

    let p0_rad = trace_x_ph0 * Math.PI / 180.0;
    let p1_rad = trace_x_ph1 * Math.PI / 180.0;
    let s0 = spectra_3d[0];
    let nx = s0.n_direct;
    let pivot_idx = trace_x_pivot !== null ? Math.round((trace_x_pivot - s0.x_ppm_start) / s0.x_ppm_step) : 0;

    console.log("Applying phase correction to 3D dataset...");
    for (let z = 0; z < spectra_3d.length; z++) {
        let slice = spectra_3d[z];
        let re_data = slice.raw_data;
        let im_data = slice.raw_data_ri;
        for (let i = 0; i < re_data.length; i++) {
            let x = i % nx;
            let phase_rad;
            if (trace_x_pivot === null) {
                phase_rad = p0_rad;
            } else {
                phase_rad = p0_rad + p1_rad * (x - pivot_idx) / nx;
            }
            let re = re_data[i];
            let im = im_data[i];
            re_data[i] = re * Math.cos(phase_rad) - im * Math.sin(phase_rad);
            im_data[i] = re * Math.sin(phase_rad) + im * Math.cos(phase_rad);
        }
    }

    // Reset phase parameters
    trace_x_ph0 = 0.0;
    trace_x_ph1 = 0.0;
    trace_x_pivot = null;

    // Update UI labels
    let IDs = ['trace_x_ph0_val', 'trace_proj_x_ph0_val', 'trace_proj_y_x_ph0_val', 'trace_x_ph1_val', 'trace_proj_x_ph1_val', 'trace_proj_y_x_ph1_val'];
    IDs.forEach(id => {
        let el = document.getElementById(id);
        if (el) el.innerText = "0.0";
    });
    let pivotIDs = ['trace_x_pivot_val', 'trace_proj_x_pivot_val', 'trace_proj_y_x_pivot_val'];
    pivotIDs.forEach(id => {
        let el = document.getElementById(id);
        if (el) el.innerText = "not set";
    });

    // Recalculate everything
    generate_projection_spectrum();

    // Recalculate 2D contours for all slices
    for (let z = 0; z < spectra_3d.length; z++) {
        spectra_3d[z].cached_contour_pos = null;
        spectra_3d[z].cached_contour_neg = null;
    }

    // Refresh current views
    if (main_plot) draw_slice(current_slice_index);
    if (main_plot_xz) refresh_xz_view();
    if (main_plot_yz) refresh_yz_view();

    // Update 3D visualization if it's active
    if (current_volume_data) {
        visualize_3d();
    }

    update_1d_traces_from_center();
    console.log("Phase correction applied.");
}

// --- Floating Peak List Panel for 3D Viewer ---

function toggle_peak_area_3d_minimize() {
    const peak_area = document.getElementById('peak_area_3d');
    const table_container = peak_area.querySelector('div.peak-table-scroll');
    const controls = document.getElementById('peak_area_3d_controls');
    const min_btn = document.getElementById('button_minimize_peaks_3d');

    if (!peak_area || !table_container || !min_btn || !controls) return;

    if (table_container.style.display === 'none') {
        table_container.style.display = 'block';
        controls.style.display = 'flex';
        peak_area.style.height = peak_area.dataset.lastHeight || '350px';
        peak_area.style.width = peak_area.dataset.lastWidth || '450px';
        peak_area.style.resize = 'both';
        min_btn.innerText = '—';
    } else {
        peak_area.dataset.lastHeight = peak_area.offsetHeight + 'px';
        peak_area.dataset.lastWidth = peak_area.offsetWidth + 'px';
        table_container.style.display = 'none';
        controls.style.display = 'none';
        peak_area.style.height = 'auto';
        peak_area.style.width = '250px';
        peak_area.style.resize = 'none';
        min_btn.innerText = '□';
    }
}

function make_peaks_movable() {
    const peak_area = document.getElementById("peak_area_3d");
    const header = document.getElementById("peak_area_3d_header");
    if (!peak_area || !header) return;

    let startX, startY, initialLeft, initialTop;

    header.onmousedown = function (e) {
        e = e || window.event;
        e.preventDefault();

        startX = e.clientX;
        startY = e.clientY;

        let rect = peak_area.getBoundingClientRect();
        initialLeft = rect.left;
        initialTop = rect.top;

        document.onmouseup = function () {
            document.onmouseup = null;
            document.onmousemove = null;
        };

        document.onmousemove = function (e) {
            e = e || window.event;
            e.preventDefault();

            let dx = e.clientX - startX;
            let dy = e.clientY - startY;

            peak_area.style.top = (initialTop + dy) + "px";
            peak_area.style.left = (initialLeft + dx) + "px";
            peak_area.style.right = "auto";
        };
    };
}

function update_peaks_table_3d() {
    let peak_area = document.getElementById('peak_area_3d');
    let table = document.getElementById('peak_table_3d');
    if (!peak_area || !table) return;

    // Clear table
    table.innerHTML = "";

    if (!theoretical_peaks_data || theoretical_peaks_data.length === 0) {
        peak_area.style.display = "none";
        return;
    }

    // Determine if shape / line width information exists
    let has_fwhh = theoretical_peaks_data.some(p => p.fwhh_x !== undefined);
    let has_l = theoretical_peaks_data.some(p => p.lx !== undefined);

    // Build headers
    let thead = document.createElement("thead");
    let header_row = document.createElement("tr");

    let headers = ["INDEX", "X_PPM", "Y_PPM", "Z_PPM", "AMPLITUDE"];
    if (has_fwhh) {
        headers.push("FWHH_X", "FWHH_Y", "FWHH_Z");
    }
    if (has_l) {
        headers.push("LX", "LY", "LZ");
    }

    headers.forEach(h => {
        let th = document.createElement("th");
        th.textContent = h;
        th.style.fontSize = "13px";
        th.style.padding = "6px 10px";
        th.style.textAlign = "center";
        th.style.cursor = "pointer";
        header_row.appendChild(th);
    });
    thead.appendChild(header_row);
    table.appendChild(thead);

    // Build body
    let tbody = document.createElement("tbody");
    theoretical_peaks_data.forEach((p, idx) => {
        let row = document.createElement("tr");

        let values = [
            (idx + 1).toString(),
            p.x_ppm !== undefined ? p.x_ppm.toFixed(3) : "-",
            p.y_ppm !== undefined ? p.y_ppm.toFixed(3) : "-",
            p.z_ppm !== undefined ? p.z_ppm.toFixed(3) : "-",
            p.amp !== undefined ? p.amp.toExponential(3) : "-"
        ];

        if (has_fwhh) {
            values.push(
                p.fwhh_x !== undefined ? p.fwhh_x.toFixed(3) : "-",
                p.fwhh_y !== undefined ? p.fwhh_y.toFixed(3) : "-",
                p.fwhh_z !== undefined ? p.fwhh_z.toFixed(3) : "-"
            );
        }
        if (has_l) {
            values.push(
                p.lx !== undefined ? p.lx.toFixed(3) : "-",
                p.ly !== undefined ? p.ly.toFixed(3) : "-",
                p.lz !== undefined ? p.lz.toFixed(3) : "-"
            );
        }

        values.forEach(val => {
            let td = document.createElement("td");
            td.textContent = val;
            td.style.fontSize = "13px";
            td.style.padding = "6px 10px";
            td.style.textAlign = "center";
            row.appendChild(td);
        });

        tbody.appendChild(row);
    });
    table.appendChild(tbody);

    // Make it sortable using Tablesort
    if (window.Tablesort) {
        new Tablesort(table);
    }

    // Show the floating area
    peak_area.style.display = "block";
}

function search_peak_3d() {
    let input = document.getElementById("peak_search_text_3d").value;
    let filter = input.toUpperCase();
    let table = document.getElementById("peak_table_3d");
    let tr = table.getElementsByTagName("tr");
    let found = false;
    let index;
    for (let i = 0; i < tr.length; i++) {
        let td = tr[i].getElementsByTagName("td");
        if (td.length > 0) {
            for (let j = 0; j < td.length; j++) {
                let t = td[j];
                if (t) {
                    let txtValue = t.textContent || t.innerText;
                    if (txtValue.toUpperCase().indexOf(filter) > -1) {
                        found = true;
                        tr[i].style.backgroundColor = "yellow";
                        index = i - 1; // index in terms of tbody row
                        break;
                    }
                }
            }
            if (found) {
                // Remove highlight after 3 seconds
                let matchedRow = tr[i];
                setTimeout(function () {
                    matchedRow.style.backgroundColor = "";
                }, 3000);
                
                // Scroll to the matched row
                matchedRow.scrollIntoView({
                    behavior: 'smooth',
                    block: 'center'
                });
                break;
            }
        }
    }
}

/**
 * Loads a 2D HSQC (1H-15N) spectrum (.ft2 or .ucsf) for overlaying onto matching 2D views.
 *
 * @returns {Promise<void>}
 */
async function load_hsqc_overlay_file() {
    const fileInput = document.getElementById('hsqc_overlay_file');
    if (!fileInput || !fileInput.files || fileInput.files.length === 0) {
        alert("Please select a 2D HSQC (.ft2 or .ucsf) file.");
        return;
    }

    const file = fileInput.files[0];
    try {
        const buffer = await read_file_as_buffer(file);
        if (!buffer || buffer.byteLength < 16) {
            alert("Selected HSQC file is empty or too small.");
            return;
        }

        const headerBytes = new Uint8Array(buffer, 0, Math.min(8, buffer.byteLength));
        let magic = "";
        for (let i = 0; i < headerBytes.length; i++) {
            magic += String.fromCharCode(headerBytes[i]);
        }

        const isUcsf = magic === "UCSF NMR" || file.name.toLowerCase().endsWith('.ucsf');
        const spec = new spectrum();

        if (isUcsf) {
            spec.process_sparky_file(buffer, file.name, -1);
        } else {
            spec.process_ft_file(buffer, file.name, -1);
        }

        if (spec.error || !spec.raw_data || spec.raw_data.length === 0) {
            alert("Failed to parse 2D HSQC file" + (spec.error ? (": " + spec.error) : "."));
            return;
        }

        spec._cal_shift_h = 0;
        spec._cal_shift_n = 0;
        spec._hsqc_direct_nucleus = detect_hsqc_direct_nucleus(spec);

        hsqc_overlay_spectrum = spec;
        hsqc_overlay_spectrum_transposed = null;

        const noiseDisplay = document.getElementById('hsqc_overlay_noise_display');
        if (noiseDisplay) {
            noiseDisplay.innerText = `HSQC Noise (${file.name}): ${spec.noise_level.toExponential(2)}`;
            noiseDisplay.style.color = "#555";
        }

        const cb = document.getElementById('check_show_hsqc_overlay');
        show_hsqc_overlay = cb ? !!cb.checked : true;

        update_hsqc_spectrum_info();
        update_hsqc_overlay_contours();
    } catch (err) {
        console.error("Error loading 2D HSQC file:", err);
        alert("Failed to load 2D HSQC file: " + err.message);
    }
}

/**
 * Updates 2D HSQC overlay colors and logarithmic contour levels, then recalculates contours.
 */
function update_hsqc_overlay_contours() {
    if (!hsqc_overlay_spectrum) return;

    const mulEl = document.getElementById('hsqc_contour_start_multiplier');
    const scaleEl = document.getElementById('hsqc_contour_scale_factor');
    const posColorEl = document.getElementById('color_hsqc_pos');
    const negColorEl = document.getElementById('color_hsqc_neg');

    const multiplier = (mulEl && parseFloat(mulEl.value) > 0) ? parseFloat(mulEl.value) : 6.0;
    const scale = (scaleEl && parseFloat(scaleEl.value) > 1.0) ? parseFloat(scaleEl.value) : 1.4;
    const colorPos = posColorEl ? posColorEl.value : '#ff8c00';
    const colorNeg = negColorEl ? negColorEl.value : '#ff00ff';

    hsqc_overlay_spectrum.spectrum_color = colorPos;
    hsqc_overlay_spectrum.spectrum_color_negative = colorNeg;
    hsqc_overlay_spectrum.levels = calculate_levels(hsqc_overlay_spectrum.noise_level, scale, 30, multiplier, scale);
    hsqc_overlay_spectrum.negative_levels = calculate_negative_levels(hsqc_overlay_spectrum.noise_level, scale, 30, multiplier, scale);
    hsqc_overlay_spectrum.cached_contour_pos = null;
    hsqc_overlay_spectrum.cached_contour_neg = null;
    hsqc_overlay_spectrum_transposed = null;

    request_contour_calculation(hsqc_overlay_spectrum, 0, 0, "hsqc_overlay");
    request_contour_calculation(hsqc_overlay_spectrum, 0, 1, "hsqc_overlay");
}

/**
 * Handles contour worker response for the 2D HSQC overlay spectrum.
 *
 * @param {object} data - Contour data returned by worker
 */
function handle_hsqc_overlay_response(data) {
    if (!hsqc_overlay_spectrum) return;

    if (data.contour_sign === 0) {
        hsqc_overlay_spectrum.cached_contour_pos = data;
    } else {
        hsqc_overlay_spectrum.cached_contour_neg = data;
    }
    hsqc_overlay_spectrum_transposed = null;
    refresh_hsqc_overlay_views();
}

/**
 * Toggles visibility of the 2D HSQC overlay across matching 2D and projection views.
 *
 * @param {boolean} show - True to show overlay, false to hide
 */
function toggle_hsqc_overlay(show) {
    show_hsqc_overlay = !!show;
    refresh_hsqc_overlay_views();
}

/**
 * Returns a copy of 2D contour worker data with (x, y) coordinates transposed.
 *
 * @param {object|null} contourData - Original contour response object
 * @returns {object|null}
 */
function transpose_contour_data_2d(contourData) {
    if (!contourData) return null;
    const src = contourData.points;
    const swapped = new Float32Array(src ? src.length : 0);
    if (src) {
        for (let i = 0; i + 1 < src.length; i += 2) {
            swapped[i] = src[i + 1];
            swapped[i + 1] = src[i];
        }
    }
    return {
        points: swapped,
        polygon_length: contourData.polygon_length,
        levels_length: contourData.levels_length,
        contour_sign: contourData.contour_sign
    };
}

function is_hsqc_overlay_spec(spec) {
    return Boolean(spec && (spec === hsqc_overlay_spectrum || spec === hsqc_overlay_spectrum_transposed));
}

function build_overlay_spectral_order(spectraList) {
    const order = [];
    for (let i = 0; i < spectraList.length; i++) {
        if (is_hsqc_overlay_spec(spectraList[i])) order.push(i);
    }
    for (let i = 0; i < spectraList.length; i++) {
        if (!is_hsqc_overlay_spec(spectraList[i])) order.push(i);
    }
    return order;
}

function detect_hsqc_direct_nucleus(spec) {
    if (!spec) return '1H';
    const rawDirect = (spec.nucleus_direct || '').toUpperCase();
    if (rawDirect.includes('15N') || rawDirect.includes('N15') || rawDirect === 'N' || rawDirect === 'NH') return '15N';
    if (rawDirect.includes('1H') || rawDirect.includes('H1') || rawDirect === 'H' || rawDirect === 'HN') return '1H';
    const rawIndirect = (spec.nucleus_indirect || '').toUpperCase();
    if (rawIndirect.includes('15N') || rawIndirect.includes('N15') || rawIndirect === 'N' || rawIndirect === 'NH') return '1H';
    if (rawIndirect.includes('1H') || rawIndirect.includes('H1') || rawIndirect === 'H' || rawIndirect === 'HN') return '15N';
    const centerX = spec.x_ppm_start + spec.x_ppm_step * spec.n_direct * 0.5;
    return (centerX >= 95 && centerX <= 140) ? '15N' : '1H';
}

function get_hsqc_axis_info(nucleus) {
    if (!hsqc_overlay_spectrum) return null;
    const normNuc = (String(nucleus).toUpperCase().includes('15N') || String(nucleus).toUpperCase() === 'N') ? '15N' : '1H';
    const directNuc = hsqc_overlay_spectrum._hsqc_direct_nucleus || detect_hsqc_direct_nucleus(hsqc_overlay_spectrum);
    const axis = (directNuc === normNuc) ? 'x' : 'y';
    const h = hsqc_overlay_spectrum;
    const isX = axis === 'x';
    const pts = isX ? h.n_direct : h.n_indirect;
    const frq = isX ? (h.frq1 || 0) : (h.frq2 || 0);
    const start = isX ? h.x_ppm_start : h.y_ppm_start;
    const step = isX ? h.x_ppm_step : h.y_ppm_step;
    const end = (start !== undefined && step !== undefined && pts > 0) ? (start + (pts - 1) * step) : undefined;
    const width_ppm = isX
        ? (h.x_ppm_width !== undefined ? Math.abs(h.x_ppm_width) : ((start !== undefined && end !== undefined) ? Math.abs(start - end) : 0))
        : (h.y_ppm_width !== undefined ? Math.abs(h.y_ppm_width) : ((start !== undefined && end !== undefined) ? Math.abs(start - end) : 0));
    const sw_hz = isX ? (h.sw1 || (frq > 0 ? width_ppm * frq : 0)) : (h.sw2 || (frq > 0 ? width_ppm * frq : 0));
    const cal_shift = (normNuc === '1H') ? (h._cal_shift_h || 0) : (h._cal_shift_n || 0);
    return { normNuc, axis, pts, frq, sw_hz, start, step, end, width_ppm, cal_shift };
}

function ensure_hsqc_calibration_rows() {
    if (document.getElementById('row_hsqc_h') && document.getElementById('row_hsqc_n')) {
        return;
    }
    const table = document.getElementById('table_spectrum_info_3d');
    const tbody = table ? table.querySelector('tbody') : null;
    if (!tbody) return;

    const buildRowHtml = (nuc, suffix) => {
        const isN = nuc === '15N';
        const borderTop = isN ? '' : ' border-top: 2px solid #fdba74;';
        const swButtons = isN
            ? `
                <button type="button" id="btn_shift_plus_sw_hsqc_n" onclick="apply_hsqc_sw_shift('15N', 1)" style="padding: 3px 6px; font-size: 11px; background-color: #ea580c; color: white; border: none; border-radius: 4px; cursor: pointer; font-weight: bold;" title="Quick offset 2D HSQC 15N by +1 SW">+SW</button>
                <button type="button" id="btn_shift_minus_sw_hsqc_n" onclick="apply_hsqc_sw_shift('15N', -1)" style="padding: 3px 6px; font-size: 11px; background-color: #ea580c; color: white; border: none; border-radius: 4px; cursor: pointer; font-weight: bold;" title="Quick offset 2D HSQC 15N by -1 SW">-SW</button>`
            : '';
        return `
            <tr id="row_hsqc_${suffix}" style="display: none; background-color: #fff7ed;${borderTop} border-bottom: 1px solid #fed7aa;">
                <td style="padding: 8px 12px; font-weight: bold; border: 1px solid #e2e8f0; text-align: left; color: #9a3412;">2D HSQC (${nuc})</td>
                <td id="hsqc_info_axis_${suffix}" style="padding: 8px 12px; font-weight: bold; color: #c2410c; border: 1px solid #e2e8f0;">-</td>
                <td id="hsqc_info_nuc_${suffix}" style="padding: 8px 12px; font-weight: bold; border: 1px solid #e2e8f0; color: #9a3412;">${nuc}</td>
                <td id="hsqc_info_sw_hz_${suffix}" style="padding: 8px 12px; border: 1px solid #e2e8f0;">-</td>
                <td id="hsqc_info_frq_${suffix}" style="padding: 8px 12px; border: 1px solid #e2e8f0;">-</td>
                <td id="hsqc_info_ppm_range_${suffix}" style="padding: 8px 12px; font-family: Consolas, monospace; border: 1px solid #e2e8f0;">-</td>
                <td id="hsqc_info_hz_range_${suffix}" style="padding: 8px 12px; font-family: Consolas, monospace; border: 1px solid #e2e8f0;">-</td>
                <td id="hsqc_info_points_${suffix}" style="padding: 8px 12px; border: 1px solid #e2e8f0;">-</td>
                <td style="padding: 6px 10px; border: 1px solid #e2e8f0; white-space: nowrap;">
                    <div style="display: inline-flex; align-items: center; justify-content: center; gap: 4px;">
                        <input type="number" id="shift_val_hsqc_${suffix}" step="any" placeholder="0.0" style="width: 68px; padding: 2px 6px; font-size: 12px; background-color: #ffffff; color: #0f172a; border: 1.5px solid #94a3b8; border-radius: 4px; text-align: right;" onkeydown="if(event.key==='Enter') apply_hsqc_shift('${nuc}');" title="Enter 2D HSQC ${nuc} shift amount (+ or -) and click Apply">
                        <select id="shift_unit_hsqc_${suffix}" style="padding: 2px 4px; font-size: 12px; border: 1px solid #cbd5e1; border-radius: 4px;">
                            <option value="ppm" selected>ppm</option>
                            <option value="hz">Hz</option>
                        </select>
                        <button type="button" id="btn_apply_shift_hsqc_${suffix}" onclick="apply_hsqc_shift('${nuc}')" style="padding: 3px 8px; font-size: 12px; background-color: #c2410c; color: white; border: none; border-radius: 4px; cursor: pointer; font-weight: bold;" title="Apply shift to 2D HSQC ${nuc} dimension">Apply</button>${swButtons}
                    </div>
                </td>
                <td id="hsqc_cal_offset_${suffix}" style="padding: 8px 12px; border: 1px solid #e2e8f0; color: #64748b; font-size: 12px; font-family: Consolas, monospace;">Total: 0.000 ppm</td>
            </tr>`;
    };

    if (!document.getElementById('row_hsqc_h')) {
        tbody.insertAdjacentHTML('beforeend', buildRowHtml('1H', 'h'));
    }
    if (!document.getElementById('row_hsqc_n')) {
        tbody.insertAdjacentHTML('beforeend', buildRowHtml('15N', 'n'));
    }
}

function update_hsqc_spectrum_info() {
    ensure_hsqc_calibration_rows();
    const rowH = document.getElementById('row_hsqc_h');
    const rowN = document.getElementById('row_hsqc_n');
    if (!rowH || !rowN) return;

    if (!hsqc_overlay_spectrum) {
        rowH.style.display = 'none';
        rowN.style.display = 'none';
        return;
    }

    rowH.style.display = '';
    rowN.style.display = '';

    const formatNumber = (num, decimals = 2) => {
        if (num === undefined || num === null || isNaN(num)) return '-';
        return Number(num).toLocaleString(undefined, { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
    };

    for (const [nuc, suffix] of [['1H', 'h'], ['15N', 'n']]) {
        const info = get_hsqc_axis_info(nuc);
        if (!info) continue;
        const axisEl = document.getElementById(`hsqc_info_axis_${suffix}`);
        const nucEl = document.getElementById(`hsqc_info_nuc_${suffix}`);
        const swEl = document.getElementById(`hsqc_info_sw_hz_${suffix}`);
        const frqEl = document.getElementById(`hsqc_info_frq_${suffix}`);
        const ppmEl = document.getElementById(`hsqc_info_ppm_range_${suffix}`);
        const hzEl = document.getElementById(`hsqc_info_hz_range_${suffix}`);
        const ptsEl = document.getElementById(`hsqc_info_points_${suffix}`);
        const offsetEl = document.getElementById(`hsqc_cal_offset_${suffix}`);

        if (axisEl) axisEl.innerText = info.axis;
        if (nucEl) nucEl.innerText = info.normNuc;
        if (ptsEl) ptsEl.innerText = info.pts ? info.pts.toLocaleString() : '-';
        if (swEl) swEl.innerText = info.sw_hz > 0 ? `${formatNumber(info.sw_hz, 2)} Hz` : '-';
        if (frqEl) frqEl.innerText = info.frq > 0 ? `${formatNumber(info.frq, 3)} MHz` : '-';
        if (ppmEl) {
            if (info.start !== undefined && info.end !== undefined) {
                ppmEl.innerText = `${info.start.toFixed(3)} to ${info.end.toFixed(3)} ppm (Δ ${info.width_ppm.toFixed(3)} ppm)`;
            } else {
                ppmEl.innerText = '-';
            }
        }
        if (hzEl) {
            if (info.start !== undefined && info.end !== undefined && info.frq > 0) {
                hzEl.innerText = `${formatNumber(info.start * info.frq, 1)} to ${formatNumber(info.end * info.frq, 1)} Hz (SW: ${formatNumber(info.sw_hz, 1)} Hz)`;
            } else {
                hzEl.innerText = info.sw_hz > 0 ? `SW: ${formatNumber(info.sw_hz, 1)} Hz` : '-';
            }
        }
        if (offsetEl) {
            const sign = info.cal_shift > 0 ? '+' : '';
            const shiftText = `Total: ${sign}${info.cal_shift.toFixed(3)} ppm`;
            if (Math.abs(info.cal_shift) > 1e-6) {
                offsetEl.style.color = '#9a3412';
                offsetEl.innerHTML = `${shiftText} <button type="button" onclick="reset_hsqc_shift('${info.normNuc}')" style="margin-left:4px; padding:1px 5px; font-size:11px; background:#fee2e2; color:#991b1b; border:1px solid #fca5a5; border-radius:3px; cursor:pointer;" title="Reset ${info.normNuc} calibration">Reset</button>`;
            } else {
                offsetEl.style.color = '#64748b';
                offsetEl.textContent = shiftText;
            }
        }
    }
}
window.update_hsqc_spectrum_info = update_hsqc_spectrum_info;

function apply_hsqc_delta_ppm(nucleus, delta_ppm, delta_hz) {
    const info = get_hsqc_axis_info(nucleus);
    if (!info || !hsqc_overlay_spectrum) return;

    if (info.axis === 'x') {
        hsqc_overlay_spectrum.x_ppm_start += delta_ppm;
        if (typeof hsqc_overlay_spectrum.ref1 === 'number') hsqc_overlay_spectrum.ref1 += delta_hz;
    } else {
        hsqc_overlay_spectrum.y_ppm_start += delta_ppm;
        if (typeof hsqc_overlay_spectrum.ref2 === 'number') hsqc_overlay_spectrum.ref2 += delta_hz;
    }

    if (info.normNuc === '1H') {
        hsqc_overlay_spectrum._cal_shift_h = (hsqc_overlay_spectrum._cal_shift_h || 0) + delta_ppm;
    } else {
        hsqc_overlay_spectrum._cal_shift_n = (hsqc_overlay_spectrum._cal_shift_n || 0) + delta_ppm;
    }

    hsqc_overlay_spectrum_transposed = null;
    refresh_hsqc_overlay_views();
    update_hsqc_spectrum_info();

    const statusElem = document.getElementById('shift_status_msg');
    const signPpm = delta_ppm >= 0 ? `+${delta_ppm.toFixed(4)}` : delta_ppm.toFixed(4);
    const signHz = delta_hz >= 0 ? `+${delta_hz.toFixed(2)}` : delta_hz.toFixed(2);
    const msg = `Applied ${signPpm} ppm (${signHz} Hz) shift to 2D HSQC (${info.normNuc}).`;
    if (statusElem) {
        statusElem.style.color = '#15803d';
        statusElem.innerText = msg;
    }
    if (typeof append_3d_log === 'function') {
        append_3d_log(`[hsqc-shift] ${msg}`);
    }
}

function apply_hsqc_shift(nucleus) {
    if (!hsqc_overlay_spectrum) {
        alert("No 2D HSQC overlay spectrum is loaded.");
        return;
    }

    const info = get_hsqc_axis_info(nucleus);
    if (!info) return;

    const suffix = (info.normNuc === '1H') ? 'h' : 'n';
    const inputElem = document.getElementById(`shift_val_hsqc_${suffix}`);
    const unitElem = document.getElementById(`shift_unit_hsqc_${suffix}`);
    const statusElem = document.getElementById('shift_status_msg');
    if (!inputElem) return;

    const rawVal = inputElem.value.trim();
    if (rawVal === '') {
        if (statusElem) {
            statusElem.style.color = '#b91c1c';
            statusElem.innerText = 'Please enter a shift amount.';
        }
        return;
    }

    const shiftVal = parseFloat(rawVal);
    if (isNaN(shiftVal)) {
        if (statusElem) {
            statusElem.style.color = '#b91c1c';
            statusElem.innerText = 'Please enter a valid numeric shift value.';
        }
        return;
    }
    if (shiftVal === 0) {
        if (statusElem) {
            statusElem.style.color = '#475569';
            statusElem.innerText = 'Shift amount is 0; no change applied.';
        }
        return;
    }

    const unit = unitElem ? unitElem.value.toLowerCase() : 'ppm';
    let delta_ppm = 0;
    let delta_hz = 0;
    if (unit === 'ppm') {
        delta_ppm = shiftVal;
        delta_hz = (info.frq > 0) ? (delta_ppm * info.frq) : 0;
    } else if (unit === 'hz') {
        if (!(info.frq > 0)) {
            const errMsg = `Cannot apply Hz shift: Spectrometer frequency is missing for 2D HSQC ${info.normNuc}.`;
            if (statusElem) {
                statusElem.style.color = '#b91c1c';
                statusElem.innerText = errMsg;
            }
            alert(errMsg);
            return;
        }
        delta_hz = shiftVal;
        delta_ppm = delta_hz / info.frq;
    } else {
        return;
    }

    apply_hsqc_delta_ppm(info.normNuc, delta_ppm, delta_hz);
    inputElem.value = '';
}
window.apply_hsqc_shift = apply_hsqc_shift;

function apply_hsqc_sw_shift(nucleus, multiplier) {
    if (!hsqc_overlay_spectrum) {
        alert("No 2D HSQC overlay spectrum is loaded.");
        return;
    }
    const info = get_hsqc_axis_info(nucleus);
    if (!info) return;
    const sw_ppm = info.width_ppm > 0 ? info.width_ppm : ((info.frq > 0 && info.sw_hz > 0) ? (info.sw_hz / info.frq) : 0);
    if (!(sw_ppm > 0)) {
        alert(`Spectral width is unavailable for 2D HSQC ${info.normNuc}.`);
        return;
    }
    const delta_ppm = multiplier * sw_ppm;
    const delta_hz = (info.frq > 0) ? (delta_ppm * info.frq) : (multiplier * info.sw_hz);
    apply_hsqc_delta_ppm(info.normNuc, delta_ppm, delta_hz);
}
window.apply_hsqc_sw_shift = apply_hsqc_sw_shift;

function reset_hsqc_shift(nucleus) {
    const info = get_hsqc_axis_info(nucleus);
    if (!info || Math.abs(info.cal_shift) <= 1e-9) return;
    const delta_ppm = -info.cal_shift;
    const delta_hz = (info.frq > 0) ? (delta_ppm * info.frq) : 0;
    apply_hsqc_delta_ppm(info.normNuc, delta_ppm, delta_hz);
}
window.reset_hsqc_shift = reset_hsqc_shift;

/**
 * Returns the 2D HSQC spectrum (oriented to match plotDimX/plotDimY) if visible and
 * the target plot represents the 1H-15N plane; otherwise returns null.
 *
 * @param {string} plotDimX - 3D dimension on the plot's X axis ('x', 'y', or 'z')
 * @param {string} plotDimY - 3D dimension on the plot's Y axis ('x', 'y', or 'z')
 * @returns {object|null}
 */
function get_hsqc_overlay_for_plot(plotDimX, plotDimY) {
    if (!hsqc_overlay_spectrum || !show_hsqc_overlay || !spectra_3d || spectra_3d.length === 0) {
        return null;
    }

    const s0 = spectra_3d[0];
    if (!is_1h_15n_2d_plot(plotDimX, plotDimY, s0)) {
        return null;
    }

    const plotNucX = get_3d_dim_nucleus_type(plotDimX, s0);
    const hsqcNucX = hsqc_overlay_spectrum._hsqc_direct_nucleus || detect_hsqc_direct_nucleus(hsqc_overlay_spectrum);

    if (plotNucX === hsqcNucX) {
        return hsqc_overlay_spectrum;
    }

    if (!hsqc_overlay_spectrum_transposed) {
        const h = hsqc_overlay_spectrum;
        hsqc_overlay_spectrum_transposed = {
            n_direct: h.n_indirect,
            n_indirect: h.n_direct,
            x_ppm_start: h.y_ppm_start,
            x_ppm_step: h.y_ppm_step,
            x_ppm_width: h.y_ppm_width,
            x_ppm_ref: h.y_ppm_ref || 0,
            y_ppm_start: h.x_ppm_start,
            y_ppm_step: h.x_ppm_step,
            y_ppm_width: h.x_ppm_width,
            y_ppm_ref: h.x_ppm_ref || 0,
            noise_level: h.noise_level,
            levels: h.levels,
            negative_levels: h.negative_levels,
            spectrum_color: h.spectrum_color,
            spectrum_color_negative: h.spectrum_color_negative,
            visible: true,
            cached_contour_pos: transpose_contour_data_2d(h.cached_contour_pos),
            cached_contour_neg: transpose_contour_data_2d(h.cached_contour_neg)
        };
    }

    return hsqc_overlay_spectrum_transposed;
}

/**
 * Refreshes all 2D slice and projection plots so HSQC overlay changes take effect immediately.
 */
function refresh_hsqc_overlay_views() {
    if (spectra_3d && current_slice_index >= 0 && spectra_3d[current_slice_index]) {
        refresh_current_view(spectra_3d[current_slice_index]);
    }
    if (typeof main_plot_xz !== 'undefined' && main_plot_xz && spectrum_xz) {
        refresh_ortho_plot("xz");
    }
    if (typeof main_plot_yz !== 'undefined' && main_plot_yz && spectrum_yz) {
        refresh_ortho_plot("yz");
    }
    if (typeof refresh_proj_plot === 'function') refresh_proj_plot();
    if (typeof refresh_proj_y_plot === 'function') refresh_proj_y_plot();
    if (typeof refresh_proj_x_plot === 'function') refresh_proj_x_plot();
}
