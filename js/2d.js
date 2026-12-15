/**
 * Workflows:
 * 1. Read ft2 or read fid files. If FID, run webassembly_worker to process the FID (webassembly_worker2 for NUS) 
 * 2. Once ft2 files are read or generated from FID, call functions pair: process_ft_file and draw_spectrum
 * 3. Draw_spectrum will push the new spectrum object to hsqc_spectra array. Order in the array depends on who is generated first (ft2 may jump before fid even if fid is read first)
 * 4. Draw_spectrum will call contour_worker to generate contour plot from the spectrum object
 * 5. When all contour (pos and neg) are generated, contour_worker will send the data back to the main thread to show call and add_to_list()
 */


/**
 * Make sure we can load WebWorker
*/

const WEBASSEMBLY_JOB_KEY = Colmar2D.WEBASSEMBLY_JOB_KEY;

function get_webassembly_job_flag(data) {
    return Colmar2D.getWebAssemblyJobFlag(data);
}
function clear_webassembly_message_after_delay(delay_ms = 5000) {
    window.setTimeout(function () {
        const message_div = document.getElementById("webassembly_message");
        if (message_div) {
            message_div.innerText = "";
        }
    }, delay_ms);
}

if (Colmar2D.state.worker_initialization_error) {
    alert("Failed to load WebWorker, probably due to browser incompatibility. Please use a modern browser, if you run this program locally, please read the instructions titled 'How to run COLMAR Viewer locally'");
}

function restore_fid_parameters_to_default() {
    const wsEl = document.getElementById("water_suppression");
    if (wsEl) wsEl.checked = false;

    const p0DirectEl = document.getElementById("phase_correction_direct_p0");
    if (p0DirectEl) p0DirectEl.value = 0;

    const p1DirectEl = document.getElementById("phase_correction_direct_p1");
    if (p1DirectEl) p1DirectEl.value = 0;

    const autoDirectEl = document.getElementById("auto_direct");
    if (autoDirectEl) {
        autoDirectEl.checked = true;
        autoDirectEl.disabled = false;
    }

    const annAutoDirectEl = document.getElementById("ann_auto_direct");
    if (annAutoDirectEl) {
        annAutoDirectEl.checked = true;
        annAutoDirectEl.disabled = false;
    }

    const delImagDirectEl = document.getElementById("delete_imaginary");
    if (delImagDirectEl) delImagDirectEl.checked = false;

    const flattBaselineEl = document.getElementById("nus_flatt_baseline");
    if (flattBaselineEl) flattBaselineEl.checked = false;

    const nusProcessNormalEl = document.getElementById("nus_process_as_normal");
    if (nusProcessNormalEl) nusProcessNormalEl.checked = false;

    const extractFromEl = document.getElementById("extract_direct_from");
    if (extractFromEl) extractFromEl.value = 1000.0;

    const extractToEl = document.getElementById("extract_direct_to");
    if (extractToEl) extractToEl.value = -1000.0;

    const p0IndirectEl = document.getElementById("phase_correction_indirect_p0");
    if (p0IndirectEl) p0IndirectEl.value = 0;

    const p1IndirectEl = document.getElementById("phase_correction_indirect_p1");
    if (p1IndirectEl) p1IndirectEl.value = 0;

    const autoIndirectEl = document.getElementById("auto_indirect");
    if (autoIndirectEl) {
        autoIndirectEl.checked = true;
        autoIndirectEl.disabled = false;
    }

    const delImagIndirectEl = document.getElementById("delete_imaginary_indirect");
    if (delImagIndirectEl) delImagIndirectEl.checked = false;

    const firstOnlyRadio = document.getElementById("first_only");
    if (firstOnlyRadio) firstOnlyRadio.checked = true;

    const allPlanesRadio = document.getElementById("all_planes");
    if (allPlanesRadio) allPlanesRadio.checked = false;

    // Note: apodization_direct, apodization_indirect, zf_direct, zf_indirect,
    // and neg_imaginary are intentionally preserved and NOT restored to defaults.
}
window.restore_fid_parameters_to_default = restore_fid_parameters_to_default;

/**
 * Default var in peaks to color-map the peaks symbols
 */
/**
 * Corresponding color map limits for the color_map_list
 * Save length of color_map_list.
 */
/**
 * DOM div for the processing message
 */

let draggedItem = null;

/**
 * Read a file as array buffer
 * @param {*} file: file object
 * @returns 
 */
const read_file = (file) => {
    return new Promise((resolve, reject) => {
        const releaseRead = typeof window.colmarBeginFileRead === "function"
            ? window.colmarBeginFileRead()
            : () => {};
        var reader = new FileReader();
        reader.onload = function () {
            releaseRead();
            return resolve(reader.result);
        };
        reader.onerror = function (e) {
            releaseRead();
            reject("Error reading file");
        };
        try {
            reader.readAsArrayBuffer(file);
        } catch (error) {
            releaseRead();
            reject(error);
        }
    });
};

/**
 * Read a file as text
 */
const read_file_text = (file) => {
    return new Promise((resolve, reject) => {
        const releaseRead = typeof window.colmarBeginFileRead === "function"
            ? window.colmarBeginFileRead()
            : () => {};
        var reader = new FileReader();
        reader.onload = function () {
            releaseRead();
            return resolve(reader.result);
        };
        reader.onerror = function (e) {
            releaseRead();
            reject("Error reading file");
        };
        try {
            reader.readAsText(file);
        } catch (error) {
            releaseRead();
            reject(error);
        }
    });
};

function track_file_reader(reader) {
    if (typeof window.colmarBeginFileRead === "function") {
        const releaseRead = window.colmarBeginFileRead();
        reader.addEventListener("loadend", releaseRead, { once: true });
    }
    return reader;
}
// updateBaseline2DUI was removed as 2D baseline settings were moved to standalone controls


$(document).ready(function () {

    fetch('navbar.html?v=20261127_2')
        .then(response => response.text())
        .then(data => {
            document.getElementById('navbar-placeholder').innerHTML = data;
        });

    /**
     * This is the main information output area
     */
    oOutput = document.getElementById("infor");

    /**
     * Tooltip div. Set the opacity to 0
     */
    tooldiv = document.getElementById("information_bar");
    tooldiv.style.opacity = 0;

    /**
     * clear hsqc_spectra array
     */
    hsqc_spectra = [];

    pseudo3d_fitted_peaks_error = [];

    /**
     * Initialize the big plot
     */
    resize_main_plot(1200, 800, 20, 90, 20, 20, 20);

    /**
     * Resize observer for the big plot
     */
    plot_div_resize_observer.observe(document.getElementById("vis_parent"));

    /**
     * ft2 file drop processor
     */
    ft2_file_drop_processor = new file_drop_processor()
        .drop_area('file_area') /** id of dropzone */
        .files_name([]) /** file names to be searched from upload. It is empty because we will use file_extension*/
        .file_extension(["ft2", "ft3", "txt", "ucsf", "pipe"])  /** file extensions to be searched from upload */
        .files_id(["userfile", "userfile", "userfile", "userfile", "userfile"]) /** Corresponding file element IDs */
        .init();

    /**
    * INitialize the file drop processor for the time domain spectra
    */
    fid_drop_process = new file_drop_processor()
        .drop_area('input_files') /** id of dropzone */
        .files_name(["acqu2s", "acqu3s", "acqus", "ser", "fid", "nuslist", "acqus2"])  /** file names to be searched from upload */
        .files_id(["acquisition_file2", "acquisition_file3", "acquisition_file", "fid_file", "fid_file", "nuslist_file", "acquisition_file2"]) /** Corresponding file element IDs */
        .file_extension([])  /** file extensions to be searched from upload */
        .required_files([0, 2, 3])
        .click_to_select_folder() /** Enable click on drop zone background to open a folder picker (for ChromeOS) */
        .init();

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

    const file_area = document.getElementById("file_area");
    if (file_area) {
        file_area.addEventListener("dragenter", (e) => {
            e.preventDefault();
            const btn = document.getElementById("button_minimize_file_area");
            if (btn && btn.innerText === "+") {
                minimize_file_area(btn);
            }
        });
        file_area.addEventListener("dragover", (e) => {
            e.preventDefault();
        });
    }

    // Tutorial Implementation
    var tutorial = null;

    function startTutorial() {
        if (typeof SimpleTutorial === 'undefined') {
            alert("Tutorial script not loaded.");
            console.error("SimpleTutorial class is missing.");
            return;
        }

        // Restore fid area if minimized
        const btn = document.getElementById('button_minimize_fid_area');
        if (btn && btn.innerText === '+') {
            minimize_fid_area(btn);
        }
        const annElem = document.getElementById('ann_auto_direct');
        if (annElem) {
            annElem.checked = false;
        }

        if (tutorial) {
            tutorial.cancel();
            tutorial = null;
        }

        const steps = [
            {
                elementId: 'input_options',
                message: "<strong>Welcome!</strong><br>For this tutorial, please <strong>do not change</strong> any of these processing parameters. Keep them at their default values.",
                triggerEvent: null
            },
            {
                elementId: 'input_files',
                message: "<strong>Step 1:</strong> Drag and drop your Bruker data folder (containing <code>fid</code> or <code>ser</code>, <code>acqus</code>, and <code>acqu2s</code>) into this area. <br>Or select files manually.",
                triggerEvent: ['drop', 'change'],
                hideNext: true,
                validate: (e) => {
                    const fidFiles = document.getElementById('fid_file').files;
                    const acqusFiles = document.getElementById('acquisition_file').files;
                    const acqus2Files = document.getElementById('acquisition_file2').files;
                    return fidFiles.length > 0 && acqusFiles.length > 0 && acqus2Files.length > 0;
                }
            },
            {
                elementId: 'button_fid_process',
                message: "<strong>Step 2:</strong> Click to upload experimental files and process.",
                triggerEvent: 'click',
                hideNext: true
            },
            {
                elementId: 'vis_parent',
                message: "<strong>Processing...</strong> Please wait for the 2D spectrum to appear.",
                triggerEvent: 'colmar:processing_finished',
                hideNext: true,
                validate: () => (typeof hsqc_spectra !== 'undefined' && hsqc_spectra.length > 0)
            },
            {
                elementId: 'vis_parent',
                message: "<strong>Step 3:</strong> <strong>Zoom</strong> by brushing (dragging mouse) over the plot area. <br><br><strong>Zoom Back</strong>: Click 'Zoom Back' or 'Reset all Zoom' in the Control panel.",
                triggerEvent: ['mouseup', 'click'],
            },
            {
                elementId: 'cross_section_x',
                message: "<strong>Step 4:</strong> Use the mouse wheel or click/drag on these <strong>1D cross-section plots</strong> to Pan and Zoom the main 2D view.<br><br>Click <strong>Next</strong> to continue.",
                triggerEvent: null
            },
            {
                innerText: 'Download ft2',
                message: "<strong>Step 5:</strong> Click here to <strong>Download</strong> the processed data (.ft2).",
                triggerEvent: 'click'
            },
            {
                elementId: null,
                message: "<strong>Tutorial Complete!</strong><br>You have completed the 2D tutorial.",
                triggerEvent: null
            }
        ];

        tutorial = new SimpleTutorial(steps, () => {
            const startBtn = document.getElementById('start_tutorial');
            if (startBtn) startBtn.style.display = 'none';
            const ann = document.getElementById('ann_auto_direct');
            if (ann) {
                ann.checked = true;
                const autoDirectEl = document.getElementById("auto_direct");
                const deleteImaginaryEl = document.getElementById("delete_imaginary");
                if (autoDirectEl) autoDirectEl.checked = true;
                if (deleteImaginaryEl) deleteImaginaryEl.checked = false;
            }
            tutorial = null;
        });

        tutorial.start();
    }
    window.startTutorial = startTutorial;

    const startTutBtn = document.getElementById('start_tutorial');
    if (startTutBtn) {
        startTutBtn.addEventListener('click', startTutorial);
    }


    /**
     * Upload pseudo 3D fitting result file 
     * Instead of running pseudo 3D fitting, this is useful when size is too large to run pseudo 3D fitting in browser
     */
    document.getElementById('pseudo3d_file').addEventListener('change', function (e) {
        let file = document.getElementById('pseudo3d_file').files[0];
        if (file) {
            var reader = track_file_reader(new FileReader());
            reader.onload = function () {
                pseudo3d_fitted_peaks_object = new cpeaks();
                pseudo3d_fitted_peaks_object.process_peaks_tab(reader.result);
                /**
                 * Enable the download fitted peaks button and show the fitted peaks button
                 */
                document.getElementById("button_download_fitted_peaks").disabled = false;
                document.getElementById("show_pseudo3d_peaks").disabled = false;
            };
            reader.onerror = function (e) {
                console.log("Error reading pseudo 3D peak fitting file");
            };
            reader.readAsText(file);
        }
    });

    /**
     * Upload a file with assignment information. 
     * Assignment will be transfer to current showing fitted peaks
     */
    const assignmentFileInput = document.getElementById('assignment_file');
    if (assignmentFileInput) {
        assignmentFileInput.addEventListener('change', function (e) {
            load_assignment_file(this);
        });
    }

    // Synchronize direct dimension phase correction checkboxes:
    // 1. If "ANN Auto PC" (ann_auto_direct) is checked:
    //    - "Automated PC" (auto_direct) must be checked.
    //    - "Delete imaginary data" (delete_imaginary) must be unchecked.
    // 2. If "Automated PC" (auto_direct) is unchecked:
    //    - "ANN Auto PC" (ann_auto_direct) must be unchecked.
    // 3. If "Delete imaginary data" (delete_imaginary) is checked:
    //    - "ANN Auto PC" (ann_auto_direct) must be unchecked.
    const autoDirectEl = document.getElementById("auto_direct");
    const annAutoDirectEl = document.getElementById("ann_auto_direct");
    const deleteImaginaryEl = document.getElementById("delete_imaginary");

    if (annAutoDirectEl) {
        annAutoDirectEl.addEventListener("change", function () {
            if (annAutoDirectEl.checked) {
                if (autoDirectEl) autoDirectEl.checked = true;
                if (deleteImaginaryEl) deleteImaginaryEl.checked = false;
            }
        });
    }

    if (autoDirectEl) {
        autoDirectEl.addEventListener("change", function () {
            if (!autoDirectEl.checked) {
                if (annAutoDirectEl) annAutoDirectEl.checked = false;
            }
        });
    }

    if (deleteImaginaryEl) {
        deleteImaginaryEl.addEventListener("change", function () {
            if (deleteImaginaryEl.checked) {
                if (annAutoDirectEl) annAutoDirectEl.checked = false;
            }
        });
    }

    // Invalidate ChemEx generated manifest when parameters change
    ['cest_b1_inh_inf', 'cest_b1', 'time_t1', 'cest_offsets'].forEach(function (id) {
        let el = document.getElementById(id);
        if (el) {
            el.addEventListener('change', function () { chemex_generated_manifest = null; });
            el.addEventListener('input', function () { chemex_generated_manifest = null; });
        }
    });

    // When preparing for a new FID processing after a previous one, restore FID processing parameters
    // to default, except for apodization, zero filling, and negative imaginary data.
    ['fid_file', 'acquisition_file', 'acquisition_file2', 'acquisition_file3', 'nuslist_file'].forEach(function (id) {
        let el = document.getElementById(id);
        if (el) {
            el.addEventListener('change', function () {
                if (has_processed_fid) {
                    restore_fid_parameters_to_default();
                    has_processed_fid = false;
                }
                if (current_reprocess_spectrum_index !== -1) {
                    current_reprocess_spectrum_index = -1;
                    if (main_plot) main_plot.current_reprocess_spectrum_index = -1;
                    let fidBtn = document.getElementById("button_fid_process");
                    if (fidBtn) fidBtn.value = "Upload experimental files and process";
                    let fileArea = document.getElementById("file_area");
                    if (fileArea) fileArea.style.display = "block";
                    let inputFiles = document.getElementById("input_files");
                    if (inputFiles) inputFiles.style.display = "flex";
                    let editBtns = document.querySelectorAll(".button_edit_fid");
                    editBtns.forEach(function (b) {
                        if (b.innerText.toLowerCase().includes("quit")) {
                            b.innerText = "Edit FID processing";
                        }
                    });
                }
            });
        }
    });

    let fidDropArea = document.getElementById("input_files");
    if (fidDropArea) {
        fidDropArea.addEventListener('drop', function () {
            if (has_processed_fid) {
                restore_fid_parameters_to_default();
                has_processed_fid = false;
            }
            if (current_reprocess_spectrum_index !== -1) {
                current_reprocess_spectrum_index = -1;
                if (main_plot) main_plot.current_reprocess_spectrum_index = -1;
                let fidBtn = document.getElementById("button_fid_process");
                if (fidBtn) fidBtn.value = "Upload experimental files and process";
                let fileArea = document.getElementById("file_area");
                if (fileArea) fileArea.style.display = "block";
                let inputFiles = document.getElementById("input_files");
                if (inputFiles) inputFiles.style.display = "flex";
                let editBtns = document.querySelectorAll(".button_edit_fid");
                editBtns.forEach(function (b) {
                    if (b.innerText.toLowerCase().includes("quit")) {
                        b.innerText = "Edit FID processing";
                    }
                });
            }
        });
    }


    /**
     * When use selected a file, read the file and process it
     */
    document.getElementById('ft2_file_form').addEventListener('submit', function (e) {
        e.preventDefault();

        /**
         * Clear file_drop_processor container
         * clearData() does not work ???
         */
        ft2_file_drop_processor.container = new DataTransfer();

        /**
         * Collect all files and file names
         */
        let fileInput = this.querySelector('input[type="file"]');
        let files_to_process = fileInput ? Array.from(fileInput.files) : [];
        let file_names = files_to_process.map(f => f.name);

        /**
         * Sort the file names, keep the index
         */
        let index_array = Array.from(Array(file_names.length).keys());
        index_array.sort(function (a, b) {
            return file_names[a].localeCompare(file_names[b]);
        });

        console.log(index_array);

        /**
         * To keep order, we will read the files one by one using a chain of promises
         */
        let chain = Promise.resolve();
        for (let i = 0; i < files_to_process.length; i++) {
            let ii = index_array[i];
            let current_file = files_to_process[ii];

            chain = chain.then(() => {
                console.log("read file", current_file.name);
                /**
                 * If not a .ft2 file or .ft3 file, resolve the promise
                 */
                const lowerName = current_file.name.toLowerCase();
                if (lowerName.endsWith(".ft2")
                    || lowerName.endsWith(".ft3")
                    || lowerName.endsWith(".ucsf")
                    || lowerName.endsWith(".pipe")) {
                    return read_file(current_file);
                }
                else if (lowerName.endsWith(".txt")) {
                    return read_file_text(current_file);
                }
                else {
                    return Promise.resolve(null);
                }
            }).then((file_data) => {
                /**
                 * If the file is a ft2 file (file_data is a array buffer), process it
                 */
                if (file_data !== null && file_data !== undefined) {
                    /**
                     * If read as text file, 
                     */
                    if (typeof file_data === "string") {
                        /**
                         * Get field strength from the html input field with id "field_strength" if it exists
                         */
                        let field_strength = 850.0; //default field strength
                        if (document.getElementById("field_strength") !== null) {
                            field_strength = parseFloat(document.getElementById("field_strength").value);
                        }
                        let result_spectrum = new spectrum();
                        result_spectrum.process_topspin_file(file_data, current_file.name, field_strength);
                        draw_spectrum([result_spectrum], false/**from fid */, false/** re-process of fid or ft2 */);
                    }
                    else {
                        /**
                         * Get first float32 number of the file_data. 
                         * If it is "0.0", it is a nmrPipe file, otherwise consider it as Sparky .ucsf file 
                         */
                        let first_float32 = new Float32Array(file_data, 0, 1)[0];
                        let result_spectrum;
                        if (first_float32 === 0.0) {
                            result_spectrum = new spectrum();
                            result_spectrum.process_ft_file(file_data, current_file.name, -1);
                        }
                        else {
                            result_spectrum = new spectrum();
                            result_spectrum.process_sparky_file(file_data, current_file.name, -1);
                        }
                        draw_spectrum([result_spectrum], false/**from fid */, false/** re-process of fid or ft2 */);
                    }
                }
                /**
                 * If it is the last file, clear the file input
                 */
                if (i === files_to_process.length - 1) {
                    document.getElementById('userfile').value = "";
                }
            }).catch((err) => {
                console.log(err);
            });
        }
    });


    /**
     * When user click submit button, read the time domain spectra and process it
     */
    document.getElementById('fid_file_form').addEventListener('submit', function (e) {

        let current_fid_files;
        let acqu3s_as_string = "";
        current_process_fid_files_fn = process_fid_files;


        /**
         * Function to process the file
         */
        function process_fid_files(processing_flag, spectrum_index) {

            /**
             * Get html checkbox water_suppression checked: true or false
             */
            let water_suppression = document.getElementById("water_suppression").checked;

            /**
             * Get 2D baseline correction parameter: -2 for NONE, -1 for PARAMETRIC SMOOTHING, or 0-4 for POLYNORMIAL order
             */
            let polynomial = -2;

            /**
             * Get HTML text input apodization_direct
             */
            let apodization_direct = document.getElementById("apodization_direct").value;

            /**
             * Get HTML select zf_direct value: "2" or "4" or "8"
             */
            let zf_direct = document.getElementById("zf_direct").value;

            /**
             * Get HTML number input phase_correction_direct_p0 and phase_correction_direct_p1
             * and checkbox auto_direct checked: true or false
             * and checkbox delete_direct checked: true or false
             */
            let phase_correction_direct_p0 = parseFloat(document.getElementById("phase_correction_direct_p0").value);
            let phase_correction_direct_p1 = parseFloat(document.getElementById("phase_correction_direct_p1").value);
            let auto_direct = document.getElementById("auto_direct").checked; //true or false
            let ann_auto_direct = document.getElementById("ann_auto_direct") && document.getElementById("ann_auto_direct").checked;
            let delete_direct = document.getElementById("delete_imaginary").checked; //true or false
            let nus_flatt_baseline = document.getElementById("nus_flatt_baseline") ? document.getElementById("nus_flatt_baseline").checked : false;
            let save_debug_ft3 = document.getElementById("save_debug_ft3") ? document.getElementById("save_debug_ft3").checked : false;
            let nus_process_as_normal = document.getElementById("nus_process_as_normal") ? document.getElementById("nus_process_as_normal").checked : false;

            // For code logic, if ANN Auto PC is checked, Automated PC must be true and Delete imaginary must be false
            if (ann_auto_direct) {
                auto_direct = true;
                delete_direct = false;
            }
            let delete_direct_worker = ann_auto_direct ? false : delete_direct;

            /**
             * Get HTML text input extract_direct_from and extract_direct_to in ppm.
             */
            let extract_direct_from = parseFloat(document.getElementById("extract_direct_from").value);
            let extract_direct_to = parseFloat(document.getElementById("extract_direct_to").value);

            /**
             * Get HTML text input apodization_indirect
             */
            let apodization_indirect = document.getElementById("apodization_indirect").value;

            /**
             * Get HTML select zf_indirect value: "2" or "4" or "8"
             */
            let zf_indirect = document.getElementById("zf_indirect").value;


            /**
             * Get HTML number input phase_correction_indirect_p0 and phase_correction_indirect_p1
             * and checkbox auto_indirect checked: true or false
             * and checkbox delete_indirect checked: true or false
             */
            let phase_correction_indirect_p0 = parseFloat(document.getElementById("phase_correction_indirect_p0").value);
            let phase_correction_indirect_p1 = parseFloat(document.getElementById("phase_correction_indirect_p1").value);
            let auto_indirect = document.getElementById("auto_indirect").checked; //true or false
            let delete_indirect = document.getElementById("delete_imaginary_indirect").checked; //true or false


            /**
             * Get HTML checkbox "neg_imaginary".checked: true or false. Convert to "yes" or "no" for the worker
             */
            let neg_imaginary = document.getElementById("neg_imaginary").checked ? "yes" : "no";

            /**
             * Get radio group "Pseudo-3D-process" value: first_only or all_planes
             */
            let pseudo3d_process = document.querySelector('input[name="Pseudo-3D-process"]:checked').value;

            /**
             * Normal or NUS processing 
             */
            let webassembly_job = "process_fid";
            let nus_auto_phase_prep = false;
            if (current_fid_files.length === 4 && !nus_process_as_normal) {
                if (auto_direct || ann_auto_direct) {
                    webassembly_job = "process_fid";
                    nus_auto_phase_prep = true;
                } else {
                    webassembly_job = "nus_step1";
                }
            }

            fid_process_parameters = {
                [WEBASSEMBLY_JOB_KEY]: webassembly_job,
                water_suppression: water_suppression,
                polynomial: polynomial,
                file_data: current_fid_files,
                acqu3s_content: acqu3s_as_string,
                pseudo3d_process: nus_auto_phase_prep ? 'first_only' : pseudo3d_process,
                neg_imaginary: neg_imaginary,
                apodization_direct: apodization_direct,
                apodization_indirect: apodization_indirect,
                auto_direct: nus_auto_phase_prep ? false : auto_direct,
                auto_indirect: nus_auto_phase_prep ? false : auto_indirect,
                ann_auto_direct: nus_auto_phase_prep ? false : ann_auto_direct,
                delete_direct: nus_auto_phase_prep ? false : delete_direct_worker,
                delete_direct_after_ann: delete_direct,
                delete_indirect: nus_auto_phase_prep ? false : delete_indirect,
                phase_correction_direct_p0: phase_correction_direct_p0,
                phase_correction_direct_p1: phase_correction_direct_p1,
                phase_correction_indirect_p0: phase_correction_indirect_p0,
                phase_correction_indirect_p1: phase_correction_indirect_p1,
                zf_direct: zf_direct,
                zf_indirect: zf_indirect,
                extract_direct_from: extract_direct_from,
                extract_direct_to: extract_direct_to,
                processing_flag: processing_flag, //0: process, 1: reprocess
                spectrum_index: spectrum_index, //not used if not reprocessing
                nus_auto_phase_prep: nus_auto_phase_prep,
                nus_flatt_baseline: nus_flatt_baseline,
                save_debug_ft3: save_debug_ft3,
                nus_process_as_normal: nus_process_as_normal
            };

            if (processing_flag == 1) {
                fid_process_parameters.pseudo3d_children = hsqc_spectra[spectrum_index].pseudo3d_children;
                restart_webassembly_worker();
                restart_webassembly_worker2();
            }
            else {
                fid_process_parameters.pseudo3d_children = [];
            }

            /**
             * Note. Add below 2 for reprocessing
             * spectrum_index: spectrum_index, 
             * flag: 1 (reprocess)
             */
            webassembly_worker.postMessage(fid_process_parameters);
            document.dispatchEvent(new CustomEvent("colmar:fid-processing-started"));
            /**
             * Let user know the processing is started
             */
            document.getElementById("webassembly_message").innerText = "Processing time domain spectra, please wait...";
        }

        e.preventDefault();
        /**
         * The default value of the button is "Upload experimental files and process"
         * For reprocessing, the button value is set to "Reprocess" by JS code.
         */
        let button_value = (e.submitter && e.submitter.value) ? e.submitter.value : (document.getElementById("button_fid_process") ? document.getElementById("button_fid_process").value : "");


        if (button_value === "Reprocess") {
            current_fid_files = hsqc_spectra[current_reprocess_spectrum_index].fid_process_parameters.file_data;
            acqu3s_as_string = hsqc_spectra[current_reprocess_spectrum_index].fid_process_parameters.acqu3s_content || "";

            process_fid_files(1, current_reprocess_spectrum_index);
        }

        else {
            if (has_processed_fid) {
                restore_fid_parameters_to_default();
                has_processed_fid = false;
            }
            /**
             * UN-highlight the input_options div
             */
            document.getElementById("input_options").style.backgroundColor = "white";

            let acquisition_file = document.getElementById('acquisition_file').files[0];
            let acquisition_file2 = document.getElementById('acquisition_file2').files[0];
            let acquisition_file3 = document.getElementById('acquisition_file3').files[0];
            let fid_file = document.getElementById('fid_file').files[0];
            /**
             * Nuslist file is optional (for non-uniform sampling)
             * If it is not selected, it will be null
             */
            let nuslist_file = document.getElementById('nuslist_file').files[0];

            let promises = [
                read_file(acquisition_file),
                read_file(acquisition_file2),
                read_file(fid_file),
                nuslist_file ? read_file(nuslist_file) : Promise.resolve(null),
                acquisition_file3 ? read_file_text(acquisition_file3) : Promise.resolve("")
            ];

            Promise.all(promises)
                .then((result) => {
                    const acqus_buf = result[0];
                    const acqu2s_buf = result[1];
                    const fid_buf = result[2];
                    const nuslist_buf = result[3];
                    const acqu3s_text = result[4];

                    /**
                     * For each element in result (raw data of the files), we will convert it to Uint8Array
                     * so that they can be transferred to the worker
                     */
                    if (nuslist_buf === null) {
                        current_fid_files = [new Uint8Array(acqus_buf), new Uint8Array(acqu2s_buf), new Uint8Array(fid_buf)];
                    }
                    else {
                        current_fid_files = [new Uint8Array(acqus_buf), new Uint8Array(acqu2s_buf), new Uint8Array(fid_buf), new Uint8Array(nuslist_buf)];
                        /**
                         * convert nuslist file content (arrayBuffer) to string
                         */
                        let nuslist_array = new Uint8Array(nuslist_buf);
                        nuslist_as_string = String.fromCharCode.apply(null, nuslist_array);
                    }

                    acqu3s_as_string = acqu3s_text || "";

                    /**
                     * Clear file input
                     */
                    document.getElementById('acquisition_file').value = "";
                    document.getElementById('acquisition_file2').value = "";
                    const acqu3El = document.getElementById('acquisition_file3');
                    if (acqu3El) acqu3El.value = "";
                    document.getElementById('fid_file').value = "";
                    document.getElementById('nuslist_file').value = "";

                    process_fid_files(0, 0);

                })
                .catch((err) => {
                    console.log(err);
                });
        }

    });

    document.getElementById("show_peak_label").addEventListener("change", update_peak_labels_from_controls);
    const peakLabelField = document.getElementById("labels");
    const skipUnassignedPeakLabels = document.getElementById("skip_unassigned_peak_labels");
    peakLabelField.addEventListener("change", () => {
        skipUnassignedPeakLabels.disabled = peakLabelField.value !== "ASS";
    });
    for (const id of ["labels", "skip_unassigned_peak_labels", "min_distance", "max_distance", "repulsive_force", "peak_label_size"]) {
        document.getElementById(id).addEventListener("change", () => {
            if (document.getElementById("show_peak_label").checked) update_peak_labels_from_controls();
        });
    }

    /**
     * These 3 checkbox can only be triggered when the checkboxes are enabled
     * which means the main_plot is already defined
     * and current spectrum is an experimental spectrum
     * and current showing peaks are picked peaks (not fitted peaks)
     */

    /** 
     * Add event listener to the allow_brush_to_remove checkbox
     */
    document.getElementById("allow_brush_to_remove").addEventListener('change', function () {
        if (this.checked) {
            main_plot.allow_brush_to_remove = true;
        }
        else {
            /**
             * Disable the peak editing in main plot
             */
            main_plot.allow_brush_to_remove = false;
        }
    });

    /**
     * Event listener for the allow_drag_and_drop checkbox
     */
    document.getElementById("allow_drag_and_drop").addEventListener('change', function () {
        if (this.checked) {
            main_plot.allow_peak_dragging(true);
        }
        else {
            main_plot.allow_peak_dragging(false);
        }
    });

    /**
     * Event listener for the allow_click_to_add_peak checkbox
    */
    document.getElementById("allow_click_to_add_peak").addEventListener('change', function () {
        if (this.checked) {
            main_plot.allow_click_to_add_peak(true);
        }
        else {
            main_plot.allow_click_to_add_peak(false);
        }
    });

    /**
     * On click event for the show_peaks checkbox
     */
    document.getElementById("show_pseudo3d_peaks").addEventListener('change', function () {
        if (this.checked) {
            /**
             * Show the picked peaks
             */
            show_hide_peaks(-2, 'fitted', true);
        }
        else {
            /**
             * Hide the picked peaks
             */
            show_hide_peaks(-2, 'picked', false);
        }
    });

    /**
     * Event listener for file input "load_file"
     */
    document.getElementById('load_file').addEventListener('change', function (e) {
        let file = document.getElementById('load_file').files[0];
        if (file) {
            var reader = track_file_reader(new FileReader());
            reader.onload = function () {
                /**
                 * Read as array buffer
                 */
                loadBinaryAndJsonWithLength(reader.result);
            };
            reader.onerror = function (e) {
                console.log("Error reading file");
            };
            /**
             * Read as binary file
             */
            reader.readAsArrayBuffer(file);
        }
    });

    /**
     * Event listener for the checkbox enable_magnifying_glass
     */
    document.getElementById("enable_magnifying_glass").addEventListener('change', function () {
        if (this.checked) {
            enable_magnifying_glass(true);
            /**
             * Event listener for magnifying_glass_size and magnifying_glass_ratio
             * when the checkbox is checked
            */
            document.getElementById("magnifying_glass_size").addEventListener('change', enable_magnifying_glass);
            document.getElementById("magnifying_glass_ratio").addEventListener('change', enable_magnifying_glass);
        }
        else {
            main_plot.enable_magnifying_glass(false);
            /**
             * Remove the event listener for magnifying_glass_size and magnifying_glass_ratio
             */
            document.getElementById("magnifying_glass_size").removeEventListener('change', enable_magnifying_glass);
            document.getElementById("magnifying_glass_ratio").removeEventListener('change', enable_magnifying_glass);
        }
    });

    /**
     * Event listener function for enable_magnifying_glass, magnifying_glass_size, magnifying_glass_ratio
     */
    function enable_magnifying_glass() {
        let magnifying_glass_size = parseFloat(document.getElementById("magnifying_glass_size").value);
        let magnifying_glass_ratio = parseFloat(document.getElementById("magnifying_glass_ratio").value);
        main_plot.enable_magnifying_glass(true, magnifying_glass_ratio, magnifying_glass_size);
    }

    /**
     * Add event listener for radio group "select_plot_1d"
     */
    document.querySelectorAll('input[name="select_plot_1d"]').forEach(function (elem) {
        elem.addEventListener('change', function (event) {
            if (event.target.value === 'projection') {
                show_projection();
            }
            else if (event.target.value === 'cross_section') {
                show_cross_section();
            }
        });
    });

    /**
     * Event listener for number input with ID "plot_font_size"
     */
    document.getElementById("plot_font_size").addEventListener('change', function () {
        plot_font_size = parseInt(this.value);
        if (main_plot) {

            let cr = get_content_size("vis_parent");

            /**
             * We need update margin as well to prevent font size from overlapping with the plot area
             */
            plot_margin_left = 30 + plot_font_size * 5;
            plot_margin_bottom = 30 + plot_font_size * 3;


            let canvas_height = cr.height - (plot_margin_top + plot_margin_bottom);
            let canvas_width = cr.width - (plot_margin_left + plot_margin_right);

            /**
             * Set canvas1 and canvas_parent to the correct size and position.
             */
            document.getElementById('canvas_parent').style.top = (plot_padding + plot_margin_top).toFixed(0).concat('px');
            document.getElementById('canvas_parent').style.left = (plot_padding + plot_margin_left).toFixed(0).concat('px');
            document.getElementById('canvas1').setAttribute("height", canvas_height.toString());
            document.getElementById('canvas1').setAttribute("width", canvas_width.toString());


            main_plot.update({
                MARGINS: {
                    left: plot_margin_left,
                    right: plot_margin_right,
                    top: plot_margin_top,
                    bottom: plot_margin_bottom
                },
                fontsize: plot_font_size,
            });
        }
    });
});




/**
 * When user click button to run pseudo 3D fitting
 */
function run_pseudo3d(flag) {

    /**
     * Get initial peaks from current_spectrum_index_of_peaks and current_flag_of_peaks
     */
    if (current_spectrum_index_of_peaks === -1) {
        alert("Please select a initial peak list to run pseudo 3D fitting");
        return;
    }

    let peaks_source = current_flag_of_peaks === 'picked'
        ? hsqc_spectra[current_spectrum_index_of_peaks].picked_peaks_object
        : hsqc_spectra[current_spectrum_index_of_peaks].fitted_peaks_object;

    if (!peaks_source || !peaks_source.columns || peaks_source.columns.length === 0 || peaks_source.columns[0].length === 0) {
        alert("Please select a valid initial peak list to run pseudo 3D fitting");
        return;
    }

    let peaks_copy = new cpeaks();
    peaks_copy.copy_data(peaks_source);

    if (main_plot && typeof main_plot.get_visible_region === "function") {
        let [x_ppm_visible_start, x_ppm_visible_end, y_ppm_visible_start, y_ppm_visible_end] = main_plot.get_visible_region();
        let x_min = Math.min(x_ppm_visible_start, x_ppm_visible_end);
        let x_max = Math.max(x_ppm_visible_start, x_ppm_visible_end);
        let y_min = Math.min(y_ppm_visible_start, y_ppm_visible_end);
        let y_max = Math.max(y_ppm_visible_start, y_ppm_visible_end);

        peaks_copy.filter_by_column_range("X_PPM", x_min, x_max);
        peaks_copy.filter_by_column_range("Y_PPM", y_min, y_max);

        if (peaks_copy.columns.length === 0 || peaks_copy.columns[0].length === 0) {
            alert("No peaks in current visible region to run pseudo 3D fitting.");
            return;
        }
    }

    let initial_peaks = peaks_copy.save_peaks_tab();

    /**
     * Get input number "max_round" value (number type)
     */
    let max_round = parseInt(document.getElementById("max_round").value);

    /**
     * Check all spectra, collect the ones that are experimental
     * Save their header and raw data like this:
     * Combine hsqc_spectra[index].raw_data and hsqc_spectra[index].header into one Float32Array
     * Convert to Uint8Array to be transferred to the worker: let data_uint8 = new Uint8Array(data.buffer);
     */
    let all_files = [];
    let all_spectra_indices = [];
    let all_spectra_raw_data = [];
    for (let i = 0; i < hsqc_spectra.length; i++) {
        if (hsqc_spectra[i].spectrum_origin === -1 || hsqc_spectra[i].spectrum_origin === -2 || hsqc_spectra[i].spectrum_origin >= 10000) {
            let data = new Float32Array(hsqc_spectra[i].header.length + hsqc_spectra[i].raw_data.length);
            let temp_header = new Float32Array(hsqc_spectra[i].header);
            /**
             * Set temp_header to 1.0 to indicate it is real data (not complex data) because we only send raw_data (not raw_data_ri, ..)
             */
            if (temp_header[55] == 0.0 && temp_header[56] == 0.0) {
                temp_header[219] /= 2.0; //when both are complex, nmrPipe set 219 to 2 times true indirect size   
            }
            temp_header[55] = 1;
            temp_header[56] = 1;
            data.set(temp_header, 0);
            data.set(hsqc_spectra[i].raw_data, hsqc_spectra[i].header.length);
            let data_uint8 = new Uint8Array(data.buffer);
            all_files.push(data_uint8);
            all_spectra_indices.push(i);
            all_spectra_raw_data.push(hsqc_spectra[i].raw_data);
        }
    }

    let pseudo3d_regions = null;
    let peak_comments = [];
    let peak_xppm = [];
    let peak_yppm = [];

    if (typeof SpectrumFitter !== "undefined") {
        try {
            let peaks_for_partition = new cpeaks();
            peaks_for_partition.process_peaks_tab(initial_peaks);

            peak_comments = peaks_for_partition.get_column_by_header("ASS");
            peak_xppm = peaks_for_partition.get_column_by_header("X_PPM");
            peak_yppm = peaks_for_partition.get_column_by_header("Y_PPM");

            let reference_spectrum = hsqc_spectra[all_spectra_indices[0]];
            let pseudo3d_spectrum = {
                spectra: all_spectra_raw_data,
                n_direct: reference_spectrum.n_direct,
                n_indirect: reference_spectrum.n_indirect,
                x_ppm_start: reference_spectrum.x_ppm_start,
                y_ppm_start: reference_spectrum.y_ppm_start,
                x_ppm_step: reference_spectrum.x_ppm_step,
                y_ppm_step: reference_spectrum.y_ppm_step,
                noise_level: hsqc_spectra[current_spectrum_index_of_peaks].noise_level,
            };

            // Keep peak-shape enum consistent with v2 worker path:
            // 0=Gaussian, 1=Voigt, 3=Voigt-Lorentzian
            let peak_shape = 1;
            if (flag === 1) {
                peak_shape = 0;
            }
            else if (flag === 2) {
                peak_shape = 3;
            }
            let fitter = new SpectrumFitter(null);
            pseudo3d_regions = fitter.prepareRegionsForWorker(pseudo3d_spectrum, peaks_for_partition, {
                userScale2: hsqc_spectra[current_spectrum_index_of_peaks].scale2,
                maxround: max_round,
                peakShape: peak_shape,
            });

            console.log("Pseudo3D partition prepared on main thread. Regions:", pseudo3d_regions ? pseudo3d_regions.length : 0);
        }
        catch (partitionError) {
            console.log("Pseudo3D main-thread partition failed, worker may fall back:", partitionError);
            pseudo3d_regions = null;
        }
    }

    /**
     * Disable the download fitted peaks buttons to run pseudo 3D fitting
     */
    document.getElementById("button_run_pseudo3d_gaussian").disabled = true;
    document.getElementById("button_run_pseudo3d_voigt").disabled = true;

    /**
     * Show the processing message to let user know the fitting is running
     */
    if (Array.isArray(pseudo3d_regions) && pseudo3d_regions.length > 0) {
        document.getElementById("webassembly_message").innerText = "Running pseudo 3D fitting, please wait... 0/" + pseudo3d_regions.length;
    }
    else {
        document.getElementById("webassembly_message").innerText = "Running pseudo 3D fitting, please wait...";
    }

    /**
     * Send the initial peaks, all_files to the worker
     */
    webassembly_worker.postMessage({
        [WEBASSEMBLY_JOB_KEY]: "pseudo3d_fitting",
        initial_peaks: initial_peaks,
        all_files: all_files,
        all_spectra_indices: all_spectra_indices, //indices of the spectra in hsqc_spectra
        noise_level: hsqc_spectra[current_spectrum_index_of_peaks].noise_level,
        scale: hsqc_spectra[current_spectrum_index_of_peaks].scale,
        scale2: hsqc_spectra[current_spectrum_index_of_peaks].scale2,
        flag: flag, //0: voigt, 1: Gaussian
        maxround: max_round,
        regions: pseudo3d_regions,
        peak_comments: peak_comments,
        peak_xppm: peak_xppm,
        peak_yppm: peak_yppm,
    }, all_files.map(f => f.buffer));
    document.dispatchEvent(new CustomEvent("colmar:pseudo3d-processing-started"));
}

function release_webassembly_worker2() {
    if (webassembly_worker2) {
        webassembly_worker2.terminate();
        webassembly_worker2 = null;
        console.log("SMILE worker (webassembly_worker2) terminated and released.");
    }
}

function get_or_create_webassembly_worker2() {
    release_webassembly_worker2();
    webassembly_worker2 = new Worker('./js/webass_smile.js');
    webassembly_worker2.onmessage = handle_webassembly_worker2_message;
    webassembly_worker2.onerror = function (err) {
        console.error("SMILE worker error:", err);
        const msg = (err && err.message) ? err.message : String(err);
        const logEl = document.getElementById("log");
        if (logEl) {
            logEl.value += "SMILE worker error: " + msg + "\n";
            logEl.scrollTop = logEl.scrollHeight;
        }
        const msgEl = document.getElementById("webassembly_message");
        if (msgEl) {
            msgEl.innerText = "SMILE worker error: " + msg;
        }
        release_webassembly_worker2();
    };
    return webassembly_worker2;
}

function handle_webassembly_worker2_message(e) {

    /**
     * if result is stdout, it is the processing message
     */
    if (e.data.stdout) {

        /**
         * Append e.data.stdout to textarea with ID "log"
         * and add a new line
         */
        document.getElementById("log").value += e.data.stdout + "\n";
        document.getElementById("log").scrollTop = document.getElementById("log").scrollHeight;
    }
    /**
     * If result is spectrum_data, it is the processed spectrum
     */
    else if (e.data.spectrum_data) {
        console.log("Processed smile spectrum data received");
        let spectrum_data = new Uint8Array(e.data.spectrum_data);

        /**
         * Release SMILE worker and its WebAssembly memory immediately after reconstruction
         */
        release_webassembly_worker2();

        // Always pass primitive values to the worker to avoid cloning DOM objects.
        const phaseCorrectionIndirectP0 = parseFloat(document.getElementById("phase_correction_indirect_p0").value);
        const phaseCorrectionIndirectP1 = parseFloat(document.getElementById("phase_correction_indirect_p1").value);
        const apodizationIndirectValue = document.getElementById("apodization_indirect").value;
        const zfIndirectValue = document.getElementById("zf_indirect").value;

        /**
         * Send e.data.spectrum_data to webassembly_worker to process it
         */
        webassembly_worker.postMessage({
            [WEBASSEMBLY_JOB_KEY]: "nus_step2",
            file_data: [spectrum_data],
            spectrum_index: e.data.spectrum_index,
            phase_correction_indirect_p0: phaseCorrectionIndirectP0,
            phase_correction_indirect_p1: phaseCorrectionIndirectP1,
            apodization_indirect: apodizationIndirectValue,
            zf_indirect: zfIndirectValue,
            processing_flag: e.data.processing_flag,
            pseudo3d_process: e.data.pseudo3d_process || (typeof fid_process_parameters !== 'undefined' ? fid_process_parameters.pseudo3d_process : undefined),
            pseudo3d_children: e.data.pseudo3d_children || (typeof fid_process_parameters !== 'undefined' ? fid_process_parameters.pseudo3d_children : undefined),
        }, [spectrum_data.buffer]);
    }
    else if (e.data.error) {
        console.error("SMILE worker reported error:", e.data.error);
        const logEl = document.getElementById("log");
        if (logEl) {
            logEl.value += "SMILE error: " + e.data.error + "\n";
            logEl.scrollTop = logEl.scrollHeight;
        }
        const msgEl = document.getElementById("webassembly_message");
        if (msgEl) {
            msgEl.innerText = "SMILE error: " + e.data.error;
        }
        release_webassembly_worker2();
    }
}

function restart_webassembly_worker2() {
    release_webassembly_worker2();
}

function finalize_peak_fitter_v2_if_done(spectrum_index) {
    if (!hsqc_spectra[spectrum_index]) {
        return;
    }

    const s = hsqc_spectra[spectrum_index];
    const total = s.total_peak_fitting_jobs || 0;
    const done = s.completed_peak_fitting_jobs || 0;
    const failed = s.failed_peak_fitting_jobs || 0;

    if (total <= 0 || done < total) {
        return;
    }

    disable_enable_peak_buttons(spectrum_index, 1);

    const has_fitted = s.fitted_peaks_object
        && s.fitted_peaks_object.columns
        && s.fitted_peaks_object.columns.length > 0
        && s.fitted_peaks_object.columns[0].length > 0;

    if (has_fitted) {
        disable_enable_fitted_peak_buttons(spectrum_index, 1);
        document.getElementById("show_fitted_peaks-".concat(spectrum_index)).checked = false;
        document.getElementById("show_fitted_peaks-".concat(spectrum_index)).click();

        if (!s.recon_generation_requested_v2) {
            s.recon_generation_requested_v2 = true;
            const fitted = s.fitted_peaks_object;

            const is_gaussian = (fitted.column_headers.indexOf("GAMMAX") === -1);
            const inten_col = is_gaussian ? "HEIGHT" : "VOL";
            const sigma_conversion = 2.354822; // FWHH = 2 * sqrt(2 * ln(2)) * sigma

            webassembly_worker.postMessage({
                [WEBASSEMBLY_JOB_KEY]: "generate_recon_spectrum_v2",
                spectrum_index: spectrum_index,
                xdim_local: s.n_direct,
                ydim_local: s.n_indirect,
                inten: Float64Array.from(fitted.get_column_by_header(inten_col)),
                sigmax: Float64Array.from(is_gaussian
                    ? fitted.get_column_by_header("XW").map(v => v / sigma_conversion)
                    : fitted.get_column_by_header("SIGMAX")),
                sigmay: Float64Array.from(is_gaussian
                    ? fitted.get_column_by_header("YW").map(v => v / sigma_conversion)
                    : fitted.get_column_by_header("SIGMAY")),
                gammax: Float64Array.from(is_gaussian ? new Float64Array(fitted.columns[0].length).fill(0) : fitted.get_column_by_header("GAMMAX")),
                gammay: Float64Array.from(is_gaussian ? new Float64Array(fitted.columns[0].length).fill(0) : fitted.get_column_by_header("GAMMAY")),
                centerx: Float64Array.from(fitted.get_column_by_header("X_AXIS").map(v => v - 1)),
                centery: Float64Array.from(fitted.get_column_by_header("Y_AXIS").map(v => v - 1)),
                peak_shape: is_gaussian ? "gaussian" : "voigt"
            });

            if (failed > 0) {
                document.getElementById("webassembly_message").innerText = "Peak fitting (spectrum_fit) finished with " + failed + " failed region(s). Generating reconstructed spectrum...";
            }
            else {
                document.getElementById("webassembly_message").innerText = "Peak fitting (spectrum_fit) finished. Generating reconstructed spectrum...";
            }
            return;
        }

        if (s.recon_generated_v2) {
            if (failed > 0) {
                document.getElementById("webassembly_message").innerText = "Peak fitting (v2) finished with " + failed + " failed region(s). Fitted peaks and reconstructed spectrum updated.";
            }
            else {
                document.getElementById("webassembly_message").innerText = "Peak fitting (v2) finished. Fitted peaks and reconstructed spectrum updated.";
            }
            return;
        }
    }

    if (failed > 0) {
        document.getElementById("webassembly_message").innerText = "Peak fitting (v2) finished with " + failed + " failed region(s).";
    }
    else if (!has_fitted) {
        document.getElementById("webassembly_message").innerText = "Peak fitting (v2) finished. No fitted peaks found.";
    }
}

function handle_webassembly_worker_message(e) {
    return (async function() {
        const webassembly_job = get_webassembly_job_flag(e.data);

    /**
     * if result is stdout, it is the processing message
     */
    if (e.data.stdout) {

        /**
         * Append e.data.stdout to textarea with ID "log"
         * and add a new line
         */
        document.getElementById("log").value += e.data.stdout + "\n";
        document.getElementById("log").scrollTop = document.getElementById("log").scrollHeight;
    }
    /**
     * e.data.stdout is defined but empty, it is the end of the processing message
     */
    else if (typeof e.data.stdout !== "undefined" && e.data.stdout === "") {
    }

    else if (e.data.error) {
        document.getElementById("webassembly_message").innerText = e.data.error;
        if (e.data.error.startsWith("peak_fitter_v2_spectrum_fit:")) {
            document.getElementById("webassembly_message").innerText = "Peak fitting error: " + e.data.error;
            if (typeof e.data.spectrum_index !== "undefined" && hsqc_spectra[e.data.spectrum_index]) {
                const s = hsqc_spectra[e.data.spectrum_index];
                s.failed_peak_fitting_jobs = 1;
                s.completed_peak_fitting_jobs = 1;
                finalize_peak_fitter_v2_if_done(e.data.spectrum_index);
            }
        }
        else if (e.data.error.startsWith("generate_recon_spectrum_v2:")) {
            const idx = e.data.spectrum_index;
            if (typeof idx !== "undefined" && hsqc_spectra[idx]) {
                hsqc_spectra[idx].recon_generated_v2 = false;
                document.getElementById("webassembly_message").innerText = "Peak fitting (v2) finished. Fitted peaks updated, but reconstructed spectrum generation failed.";
            }
        }
    }

    /**
     * Result handler for the high-level spectrum_fit C++ peak fitting job.
     * The worker returns a complete NMRPipe .tab string via print_peaks_as_string().
     * Parse it into fitted_peaks_object using cpeaks.process_peaks_tab(), then finalize.
     */
    else if (webassembly_job === "peak_fitter_v2_spectrum_fit") {
        const spectrum_index = e.data.spectrum_index;
        const s = hsqc_spectra[spectrum_index];
        if (!s) { return; }

        try {
            const fittedTab = String(e.data.fitted_peaks_tab || '');
            if (!fittedTab) {
                throw new Error('No fitted_peaks_tab returned from worker');
            }
            const fittedPeaks = new cpeaks();
            fittedPeaks.process_peaks_tab(fittedTab);
            s.fitted_peaks_object = fittedPeaks;
        } catch (parseErr) {
            console.error('[peak_fitter_v2_spectrum_fit] Failed to parse fitted peaks:', parseErr);
            s.failed_peak_fitting_jobs = 1;
        }

        s.completed_peak_fitting_jobs = 1;
        s.failed_peak_fitting_jobs = 0; // Reset failures for high-level fitting
        finalize_peak_fitter_v2_if_done(spectrum_index);
    }

    else if (webassembly_job === "generate_recon_spectrum_v2") {
        const spectrum_index = e.data.spectrum_index;
        if (!hsqc_spectra[spectrum_index]) {
            return;
        }

        const recon_raw_data = new Float32Array(e.data.recon_raw_data);
        const source = hsqc_spectra[spectrum_index];
        const expected_size = source.n_direct * source.n_indirect;

        if (recon_raw_data.length !== expected_size) {
            source.recon_generated_v2 = false;
            document.getElementById("webassembly_message").innerText = "Peak fitting (v2) finished. Reconstructed spectrum size mismatch.";
            return;
        }

        const header = new Float32Array(source.header);
        header[55] = 1.0;
        header[56] = 1.0;
        header[99] = source.n_direct;
        header[219] = header[98];

        const ft2_data = Float32Concat(header, recon_raw_data);
        const arrayBuffer = ft2_data.buffer.slice(0);

        let result_spectrum_name = "recon-".concat(spectrum_index.toString(), ".ft2");
        let result_spectrum = new spectrum();
        result_spectrum.process_ft_file(arrayBuffer, result_spectrum_name, spectrum_index);

        result_spectrum.header = header;
        result_spectrum.noise_level = source.noise_level;
        result_spectrum.levels = source.levels;
        result_spectrum.negative_levels = source.negative_levels;
        result_spectrum.spectral_max = source.spectral_max;
        result_spectrum.spectral_min = source.spectral_min;
        result_spectrum.picked_peaks_object = source.picked_peaks_object;
        result_spectrum.fitted_peaks_object = source.fitted_peaks_object;
        result_spectrum.scale = source.scale;
        result_spectrum.scale2 = source.scale2;
        result_spectrum.nucleus_direct = result_spectrum.nucleus_direct || source.nucleus_direct;
        result_spectrum.nucleus_indirect = result_spectrum.nucleus_indirect || source.nucleus_indirect;

        draw_spectrum([result_spectrum], false, false);

        source.recon_generated_v2 = true;
        document.getElementById("webassembly_message").innerText = "Peak fitting (v2) finished. Fitted peaks and reconstructed spectrum updated.";
        clear_webassembly_message_after_delay(5000);
    }

    else if (webassembly_job === "peak_picker_2d") {
        let peaks = new cpeaks();
        peaks.process_peaks_tab(e.data.picked_peaks_tab);
        hsqc_spectra[e.data.spectrum_index].picked_peaks_object = peaks;

        hsqc_spectra[e.data.spectrum_index].fitted_peaks_object = null;
        disable_enable_fitted_peak_buttons(e.data.spectrum_index, 0);

        hsqc_spectra[e.data.spectrum_index].scale = e.data.scale;
        hsqc_spectra[e.data.spectrum_index].scale2 = e.data.scale2;

        disable_enable_peak_buttons(e.data.spectrum_index, 1);

        let show_pk = document.getElementById("show_peaks-".concat(e.data.spectrum_index));
        if (show_pk) {
            show_pk.checked = false;
            show_pk.click();
        }

        document.getElementById("webassembly_message").innerText = "";
    }

    else if (webassembly_job === "baseline_correction") {
        const spectrum_index = e.data.spectrum_index;
        const s = hsqc_spectra[spectrum_index];
        if (s) {
            try {
                const arrayBuffer = (e.data.file_data && e.data.file_data.buffer) ? e.data.file_data.buffer : new Uint8Array(e.data.file_data).buffer;
                const result_spectrum = new spectrum();
                result_spectrum.process_ft_file(arrayBuffer, s.filename, s.spectrum_origin);

                // Copy properties from original spectrum
                result_spectrum.spectrum_index = spectrum_index;
                result_spectrum.spectrum_color = s.spectrum_color;
                result_spectrum.spectrum_color_negative = s.spectrum_color_negative;
                result_spectrum.visible = s.visible;
                result_spectrum.noise_level = s.noise_level;
                result_spectrum.levels = s.levels;
                result_spectrum.negative_levels = s.negative_levels;
                result_spectrum.spectral_max = s.spectral_max;
                result_spectrum.spectral_min = s.spectral_min;
                result_spectrum.picked_peaks_object = s.picked_peaks_object;
                result_spectrum.fitted_peaks_object = s.fitted_peaks_object;
                result_spectrum.scale = s.scale;
                result_spectrum.scale2 = s.scale2;
                result_spectrum.fid_process_parameters = s.fid_process_parameters;
                result_spectrum.pseudo3d_children = s.pseudo3d_children;
                result_spectrum.parent = s.parent;
                result_spectrum.default_collapsed = s.default_collapsed;
                result_spectrum.contour_calculated = s.contour_calculated;
                result_spectrum.reconstructed_indices = s.reconstructed_indices;

                hsqc_spectra[spectrum_index] = result_spectrum;

                // Clear cross section plot because it becomes invalid
                if (main_plot.current_spectral_index === spectrum_index) {
                    main_plot.y_cross_section_plot.clear();
                    main_plot.x_cross_section_plot.clear();
                }

                refresh_contours_for_spectrum(spectrum_index);
                refresh_cross_sections_after_phase(spectrum_index);

                // Restore peak/fitted peak buttons to correct enabled/disabled status
                restore_spectrum_buttons_status(spectrum_index);

                baseline_correction_batch_completed++;
                if (baseline_correction_batch_total > 1) {
                    if (baseline_correction_batch_completed < baseline_correction_batch_total) {
                        document.getElementById("webassembly_message").innerText =
                            "Applying baseline correction: " + baseline_correction_batch_completed + " of " + baseline_correction_batch_total + " planes complete...";
                    } else {
                        document.getElementById("webassembly_message").innerText =
                            "Baseline correction complete for all " + baseline_correction_batch_total + " planes!";
                        clear_webassembly_message_after_delay(5000);
                        baseline_correction_batch_total = 0;
                        baseline_correction_batch_completed = 0;
                        update_baseline_button_status(main_plot.current_spectral_index);
                    }
                } else {
                    document.getElementById("webassembly_message").innerText = "Baseline correction complete!";
                    clear_webassembly_message_after_delay(5000);
                    baseline_correction_batch_total = 0;
                    baseline_correction_batch_completed = 0;
                    update_baseline_button_status(main_plot.current_spectral_index);
                }
            } catch (err) {
                console.error('[baseline_correction] Failed to process:', err);
                document.getElementById("webassembly_message").innerText = "Baseline correction failed: " + err.message;
                // Restore buttons on failure as well
                restore_spectrum_buttons_status(spectrum_index);
                baseline_correction_batch_completed++;
                if (baseline_correction_batch_completed >= baseline_correction_batch_total) {
                    baseline_correction_batch_total = 0;
                    baseline_correction_batch_completed = 0;
                    update_baseline_button_status(main_plot.current_spectral_index);
                }
            }
        }
    }

    else if (webassembly_job === "pseudo3d_progress") {
        const done = Number.isFinite(Number(e.data.done)) ? Number(e.data.done) : 0;
        const total = Number.isFinite(Number(e.data.total)) ? Number(e.data.total) : 0;
        if (total > 0) {
            document.getElementById("webassembly_message").innerText = "Running pseudo 3D fitting, please wait... " + done + "/" + total;
        }
    }

    /**
     * If result is peaks
     */
    else if (e.data.peaks) {
        let peaks = new cpeaks();
        peaks.process_peaks_tab(e.data.picked_peaks_tab);
        hsqc_spectra[e.data.spectrum_index].picked_peaks_object = peaks;


        /**
         * when picked peaks are received, fitted peaks need to be reset
         */
        hsqc_spectra[e.data.spectrum_index].fitted_peaks_object = null;

        /**
         * Disable the download fitted peaks button. Uncheck the show fitted peaks checkbox, disable it too
         */
        disable_enable_fitted_peak_buttons(e.data.spectrum_index, 0);

        /**
         * Need to save its scale and scale2 used to run deep picker
         * because we will need them to run peak fitting
         */
        hsqc_spectra[e.data.spectrum_index].scale = e.data.scale;
        hsqc_spectra[e.data.spectrum_index].scale2 = e.data.scale2;

        disable_enable_peak_buttons(e.data.spectrum_index, 1);

        let show_pk2 = document.getElementById("show_peaks-".concat(e.data.spectrum_index));
        if (show_pk2) {
            show_pk2.checked = false;
            show_pk2.click();
        }

        /**
         * Clear the processing message
         */
        document.getElementById("webassembly_message").innerText = "";
    }

    /**
     * If result is fitted_peaks and recon_spectrum
     */
    else if (e.data.fitted_peaks && e.data.recon_spectrum) {
        console.log("Fitted peaks and recon_spectrum received");

        /**
         * Define a new class peaks object, process e.data.fitted_peaks_tab
         */
        let peaks = new cpeaks();
        peaks.process_peaks_tab(e.data.fitted_peaks_tab);
        hsqc_spectra[e.data.spectrum_origin].fitted_peaks_object = peaks;

        /**
         * Enable the download fitted peaks button and show the fitted peaks button
         */
        disable_enable_fitted_peak_buttons(e.data.spectrum_origin, 1);

        /**
         * Uncheck the show_peaks checkbox then simulate a click event to show the peaks (with updated peaks from fitted_peaks)
         */
        document.getElementById("show_fitted_peaks-".concat(e.data.spectrum_origin)).checked = false;
        document.getElementById("show_fitted_peaks-".concat(e.data.spectrum_origin)).click();

        /**
         * Treat the received recon_spectrum as a frequency domain spectrum
         */
        let arrayBuffer = new Uint8Array(e.data.recon_spectrum).buffer;

        /**
         * Process the frequency domain spectrum, spectrum name is "recon-".spectrum_origin.".ft2"
         */
        let result_spectrum_name = "recon-".concat(e.data.spectrum_origin.toString(), ".ft2");
        let result_spectrum = new spectrum();
        result_spectrum.process_ft_file(arrayBuffer, result_spectrum_name, e.data.spectrum_origin);

        /**
         * Replace its header with the header of the original spectrum (with modifications for reconstructed spectrum)
         * and noise_level, levels, negative_levels, spectral_max and spectral_min with the original spectrum
         */
        let header = new Float32Array(hsqc_spectra[e.data.spectrum_origin].header);
        header[55] = 1.0;
        header[56] = 1.0;
        header[219] = header[98];
        result_spectrum.header = header;
        result_spectrum.noise_level = hsqc_spectra[e.data.spectrum_origin].noise_level;
        result_spectrum.levels = hsqc_spectra[e.data.spectrum_origin].levels;
        result_spectrum.negative_levels = hsqc_spectra[e.data.spectrum_origin].negative_levels;
        result_spectrum.spectral_max = hsqc_spectra[e.data.spectrum_origin].spectral_max;
        result_spectrum.spectral_min = hsqc_spectra[e.data.spectrum_origin].spectral_min;

        /**
         * Copy picked_peaks_object and fitted_peaks_object from the original spectrum
         */
        result_spectrum.picked_peaks_object = hsqc_spectra[e.data.spectrum_origin].picked_peaks_object;
        result_spectrum.fitted_peaks_object = hsqc_spectra[e.data.spectrum_origin].fitted_peaks_object;

        /**
         * Also copy scale and scale2 from the original spectrum, which are used to run deep picker and peak fitting
         */
        result_spectrum.scale = e.data.scale;
        result_spectrum.scale2 = e.data.scale2;
        if (hsqc_spectra[e.data.spectrum_origin]) {
            result_spectrum.nucleus_direct = result_spectrum.nucleus_direct || hsqc_spectra[e.data.spectrum_origin].nucleus_direct;
            result_spectrum.nucleus_indirect = result_spectrum.nucleus_indirect || hsqc_spectra[e.data.spectrum_origin].nucleus_indirect;
        }
        draw_spectrum([result_spectrum], false/**from fid */, false/**re-process of fid or ft2 */);

        /**
         * Clear the processing message
         */
        document.getElementById("webassembly_message").innerText = "";
    }

    /**
     * IF result is file_data and file_type is "direct", it is a hybrid spectrum
     * (direct dimension only processing) from a NUS experiment
     */
    else if (e.data.file_data && e.data.file_type && e.data.file_type === 'direct') {
        /**
         * Update direct dimension phase correction values
         * from e.data.phasing_data
         */
        let current_phase_correction = e.data.phasing_data.split(/\s+/).map(Number);
        document.getElementById("phase_correction_direct_p0").value = current_phase_correction[0];
        document.getElementById("phase_correction_direct_p1").value = current_phase_correction[1];

        /**
         * NUS step1 returns an ft2 buffer in Float32 format.
         * Log payload and parsed header size information for debugging.
         */
        const directBytes = new Uint8Array(e.data.file_data);
        const directFloats = new Float32Array(directBytes.buffer, directBytes.byteOffset, Math.floor(directBytes.byteLength / 4));
        const headerFloats = directFloats.subarray(0, Math.min(512, directFloats.length));
        const nDirectFromHeader = headerFloats.length > 99 ? Math.round(headerFloats[99]) : NaN;
        const nIndirectFromHeader = headerFloats.length > 219 ? Math.round(headerFloats[219]) : NaN;
        const payloadFloats = Math.max(0, directFloats.length - 512);
        const expectedPayloadFloats = Number.isFinite(nDirectFromHeader) && Number.isFinite(nIndirectFromHeader)
            ? nDirectFromHeader * nIndirectFromHeader
            : NaN;

        console.log('[NUS step1] Received direct file_data (Float32 ft2):', {
            byteLength: directBytes.byteLength,
            float32Count: directFloats.length,
            headerFloat32Count: headerFloats.length,
            payloadFloat32Count: payloadFloats,
            n_direct_header99: nDirectFromHeader,
            n_indirect_header219: nIndirectFromHeader,
            expectedPayloadFloat32Count: expectedPayloadFloats,
            datatype_direct_header55: headerFloats.length > 55 ? headerFloats[55] : NaN,
            datatype_indirect_header56: headerFloats.length > 56 ? headerFloats[56] : NaN,
        });

        if (e.data.save_debug_ft3 || (document.getElementById("save_debug_ft3") && document.getElementById("save_debug_ft3").checked)) {
            const isPseudo3D = (e.data.pseudo3d_process === 'all_planes');
            const fileName = isPseudo3D ? 'debug_direct_processed.ft3' : 'debug_direct_processed.ft2';
            console.log('[Debug] Saving direct-only processed buffer to file:', fileName);
            const blob = new Blob([directBytes], { type: 'application/octet-stream' });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = fileName;
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            URL.revokeObjectURL(url);
        }

        /**
         * Send e.data.file_data as Unit8Array to webass_smile (smile) worker to process it.
         * Also need:
         * nuslist file as a string
         * apodization_direct as a string
         * indirect phase correction p0 and p1 as numbers
        */
        let arrayBuffer = directBytes;

        const smileWorker = get_or_create_webassembly_worker2();
        smileWorker.postMessage({
            spectrum_data: arrayBuffer,
            nuslist_as_string: nuslist_as_string, //saved as global variable
            apodization_direct: fid_process_parameters.apodization_direct,
            phase_correction_indirect_p0: fid_process_parameters.phase_correction_indirect_p0,
            phase_correction_indirect_p1: fid_process_parameters.phase_correction_indirect_p1,
            /**
             * Pass the current spectrum index to the worker
             */
            spectrum_index: e.data.spectrum_index,
            processing_flag: e.data.processing_flag,
            pseudo3d_process: e.data.pseudo3d_process || fid_process_parameters.pseudo3d_process,
        }, [arrayBuffer.buffer]);
    }

    /**
     * If result is file_data and phasing_data, it is the frequency domain spectrum returned from the worker
     * from the time domain spectrum
     */
    else if (e.data.file_data && e.data.file_type && (e.data.file_type === 'full' || e.data.file_type === 'indirect') && e.data.phasing_data) {
        if (e.data.nus_auto_phase_prep) {
            let arrayBuffer = (e.data.file_data && e.data.file_data.buffer) ? e.data.file_data.buffer : new Uint8Array(e.data.file_data).buffer;
            let result_spectrum = new spectrum();
            result_spectrum.process_ft_file(arrayBuffer, "from_fid.ft2", -2);
            result_spectrum.fid_process_parameters = fid_process_parameters;

            const msgDiv = document.getElementById("webassembly_message");
            if (msgDiv) {
                msgDiv.innerText = "Running ANN automatic phase correction on full spectrum...";
            }

            // Run ANN phase correction to predict correct direct phase correction
            await run_ann_phase_correction_for_spectrum(result_spectrum);

            // Turn off auto phase checks to prevent infinite loops in the next execution
            document.getElementById("auto_direct").checked = false;
            if (document.getElementById("ann_auto_direct")) {
                document.getElementById("ann_auto_direct").checked = false;
            }

            if (msgDiv) {
                msgDiv.innerText = "Direct dimension phase correction obtained. Running direct-only processing, NUS reconstruction, and indirect processing...";
            }

            // Run actual NUS workflow with the predicted phase values (now populated in UI)
            if (typeof current_process_fid_files_fn === "function") {
                current_process_fid_files_fn(e.data.processing_flag, e.data.spectrum_index);
            }
            return;
        }

        /**
         * e.data.phasing_data is a string with 4 numbers separated by space(s)
         * Firstly replace all space(s) with a single space
         * Then convert it to an array of 4 numbers
         */
        let current_phase_correction = e.data.phasing_data.split(/\s+/).map(Number);

        /**
        * Fill HTML filed with id "phase_correction_direct_p0" and "phase_correction_direct_p1" with the first two numbers
        * and "phase_correction_indirect_p0" and "phase_correction_indirect_p1" with the last two numbers
        * IF these numbers are already filled (then send to the worker), they will be returned without change,
        * that is, there is no need to fill them again, but won't hurt to fill them again (because they are the same)
        */
        if (e.data.file_type === 'full') {
            document.getElementById("phase_correction_direct_p0").value = current_phase_correction[0];
            document.getElementById("phase_correction_direct_p1").value = current_phase_correction[1];
            document.getElementById("phase_correction_indirect_p0").value = current_phase_correction[2];
            document.getElementById("phase_correction_indirect_p1").value = current_phase_correction[3];
            /**
             * In case of full, also need to update apodization_indirect because auto phase correction may change it
             */
            apodization_indirect = e.data.apodization_indirect;
            document.getElementById("apodization_indirect").value = apodization_indirect;

            /**
             * Save the phase correction values to fid_process_parameters
             */
            fid_process_parameters.phase_correction_direct_p0 = current_phase_correction[0];
            fid_process_parameters.phase_correction_direct_p1 = current_phase_correction[1];
            fid_process_parameters.phase_correction_indirect_p0 = current_phase_correction[2];
            fid_process_parameters.phase_correction_indirect_p1 = current_phase_correction[3];
            fid_process_parameters.apodization_indirect = apodization_indirect;
        }

        /**
         * Determine whether this is a re-process or a new process
         * if b_reprocess is true, we will replace the current spectrum
         * if b_reprocess is false, we will add the spectrum to the hsqc_spectra array
         * Both are done in draw_spectrum function
         */
        let arrayBuffer = (e.data.file_data && e.data.file_data.buffer) ? e.data.file_data.buffer : new Uint8Array(e.data.file_data).buffer;
        let result_spectrum = new spectrum();
        result_spectrum.process_ft_file(arrayBuffer, "from_fid.ft2", -2);
        let b_reprocess = e.data.processing_flag == 1 ? true : false;

        result_spectrum.spectrum_index = e.data.spectrum_index; //only used when reprocess
        result_spectrum.fid_process_parameters = fid_process_parameters;
        let result_spectra = [result_spectrum];

        /**
         * Process additional ft2 files (send back from webass worker) in case of pseudo 3D processing
         */
        if (typeof e.data.pseudo3d_files !== "undefined" && Array.isArray(e.data.pseudo3d_files)) {
            console.log("Additional pseudo 3D ft2 files received:", e.data.pseudo3d_files.length);
            for (let i = 0; i < e.data.pseudo3d_files.length; i++) {
                let arrayBuffer = (e.data.pseudo3d_files[i] && e.data.pseudo3d_files[i].buffer) ? e.data.pseudo3d_files[i].buffer : new Uint8Array(e.data.pseudo3d_files[i]).buffer;
                let result_spectrum = new spectrum();
                result_spectrum.process_ft_file(arrayBuffer, "pseudo3d-".concat((i + 1).toString(), ".ft2"), -4);
                result_spectra.push(result_spectrum);
            }
        }

        // If ANN auto PC is checked, run the automatic phase correction now before drawing contours
        if (fid_process_parameters.ann_auto_direct) {
            const msgDiv = document.getElementById("webassembly_message");
            if (msgDiv) {
                msgDiv.innerText = "Running additional ANN automatic phase correction...";
            }
            const phases = await run_ann_phase_correction_for_spectrum(result_spectrum);
            if (phases) {
                for (let i = 1; i < result_spectra.length; i++) {
                    apply_phase_correction_in_place(result_spectra[i], [[phases[0], phases[1]], [0.0, 0.0]]);
                }
            }
            // Delete direct imaginary data if requested after ANN has run
            if (fid_process_parameters.delete_direct_after_ann) {
                for (let i = 0; i < result_spectra.length; i++) {
                    result_spectra[i].raw_data_ri = new Float32Array(0);
                    result_spectra[i].datatype_direct = 1;
                    result_spectra[i].header[55] = 1.0;
                }
                fid_process_parameters.delete_direct = true;
            }
        }

        if (result_spectra.length > 1) {
            draw_spectrum(result_spectra, true/**from fid */, b_reprocess, e.data.pseudo3d_children);
        }
        else {
            draw_spectrum(result_spectra, true/**from fid */, b_reprocess);
        }
        const visParentEl = document.getElementById('vis_parent');
        if (visParentEl) {
            visParentEl.dispatchEvent(new CustomEvent('colmar:processing_finished', { bubbles: true }));
        }
        const fidBtn = document.getElementById('button_fid_process');
        if (fidBtn) {
            fidBtn.dispatchEvent(new CustomEvent('colmar:processing_finished', { bubbles: true }));
        }

        /**
         * Clear the processing message
         */
        document.getElementById("webassembly_message").innerText = "";
        /**
         * Unselect auto phase correction
         */
        document.getElementById("auto_direct").checked = false;
        document.getElementById("auto_indirect").checked = false;
        if (document.getElementById("ann_auto_direct")) {
            document.getElementById("ann_auto_direct").checked = false;
        }
        has_processed_fid = true;
    }

    /**
     * If result is pseudo3d_fitted_peaks, it is from the pseudo 3D fitting
     */
    else if (e.data.pseudo3d_fitted_peaks_tab) {
        console.log("Pseudo 3D fitted peaks received");
        pseudo3d_fitted_peaks_object = new cpeaks();
        pseudo3d_fitted_peaks_object.process_peaks_tab(e.data.pseudo3d_fitted_peaks_tab);

        /**
         * Enable the download fitted peaks button and show the fitted peaks button
         */
        document.getElementById("button_download_fitted_peaks").disabled = false;
        document.getElementById("show_pseudo3d_peaks").disabled = false;

        /**
         * Uncheck all other show peaks checkboxes
         */
        for (let i = 0; i < hsqc_spectra.length; i++) {
            /**
             * -3 means removed spectrum, all DOM element for removed spectrum is also removed
             */
            if (hsqc_spectra[i].spectrum_origin !== -3) {
                let sp = document.getElementById("show_peaks-".concat(i));
                if (sp) sp.checked = false;
                let sfp = document.getElementById("show_fitted_peaks-".concat(i));
                if (sfp) sfp.checked = false;
            }
        }

        /**
         * Uncheck the show_peaks checkbox then simulate a click event to show the peaks (with updated peaks from fitted_peaks)
         */
        document.getElementById("show_pseudo3d_peaks").checked = false;
        document.getElementById("show_pseudo3d_peaks").click();

        /**
         * Clear the processing message
         */
        document.getElementById("webassembly_message").innerText = "";
        /**
         * Re-enable the run pseudo 3D buttons
         */
        document.getElementById("button_run_pseudo3d_gaussian").disabled = false;
        document.getElementById("button_run_pseudo3d_voigt").disabled = false;
        /**
         * Enable the assignment_file
         */
        document.getElementById("assignment_file").disabled = false;
    }

    else if (e.data.matched_peaks_tab) {
        console.log("Assignment transfer received.");
        /**
         * Update pseudo3d_fitted_peaks_object with the assignment
         */
        pseudo3d_fitted_peaks_object.process_peaks_tab(e.data.matched_peaks_tab);
    }

    else if (webassembly_job === "spin_optimization") {
        process_spin_optimization_result(e.data.spin_system);
    }

    else {
        console.log(e.data);
    }
    })();
}

webassembly_worker.onmessage = handle_webassembly_worker_message;

function restart_webassembly_worker() {
    /**
     * Workers are ephemeral: terminate cancels the running and queued jobs, and
     * the next job is run in a brand new worker.
     */
    if (webassembly_worker) {
        webassembly_worker.terminate();
    }
}

var plot_div_resize_observer = new ResizeObserver(entries => {
    for (let entry of entries) {

        const cr = entry.contentRect;
        resize_main_plot(cr.width, cr.height);
    }
});

function manual_resize_plot(scale) {

    /**
     * Get current width and height of the vis_parent div
     */
    let cr = get_content_size("vis_parent");
    document.getElementById('vis_parent').style.height = (cr.height * scale).toString().concat('px');
    document.getElementById('vis_parent').style.width = (cr.width * scale).toString().concat('px');

    /**
     * Rescale font size of the main plot
     */
    plot_font_size = Math.round(plot_font_size * scale);
    plot_margin_left = 30 + plot_font_size * 5;
    plot_margin_bottom = 30 + plot_font_size * 3;

    resize_main_plot(cr.width * scale, cr.height * scale);
}



function resize_main_plot(wid, height) {
    /**
     * same size for svg_parent (parent of visualization), canvas_parent (parent of canvas1), canvas1, 
     * and vis_parent (parent of visualization and canvas_parent)
     */
    document.getElementById('svg_parent').style.height = height.toString().concat('px');
    document.getElementById('svg_parent').style.width = wid.toString().concat('px');
    document.getElementById('svg_parent').style.top = plot_padding.toFixed(0).concat('px');
    document.getElementById('svg_parent').style.left = plot_padding.toFixed(0).concat('px');

    /**
     * Set the size of the visualization div to be the same as its parent
     */
    document.getElementById('visualization').style.height = height.toString().concat('px');
    document.getElementById('visualization').style.width = wid.toString().concat('px');

    /**
     * canvas is shifted 50px to the right, 20 px to the bottom.
     * It is also shortened by 20px in width on the right and 50px in height on the bottom.
     */
    let canvas_height = height - (plot_margin_top + plot_margin_bottom);
    let canvas_width = wid - (plot_margin_left + plot_margin_right);

    // document.getElementById('canvas_parent').style.height = canvas_height.toString().concat('px');
    // document.getElementById('canvas_parent').style.width = canvas_width.toString().concat('px');
    document.getElementById('canvas_parent').style.top = (plot_padding + plot_margin_top).toFixed(0).concat('px');
    document.getElementById('canvas_parent').style.left = (plot_padding + plot_margin_left).toFixed(0).concat('px');
    document.getElementById('canvas1').setAttribute("height", canvas_height.toString());
    document.getElementById('canvas1').setAttribute("width", canvas_width.toString());

    let input = {
        WIDTH: wid,
        HEIGHT: height,
        MARGINS: {
            left: plot_margin_left,
            top: plot_margin_top,
            right: plot_margin_right,
            bottom: plot_margin_bottom
        },
        fontsize: plot_font_size,
    };

    if (main_plot !== null) {
        main_plot.update(input);
        // Dispatch event for tutorial step
        const fidBtn = document.getElementById('button_fid_process');
        if (fidBtn) {
            fidBtn.dispatchEvent(new CustomEvent('colmar:processing_finished', { bubbles: true }));
        }
        const visParentEl = document.getElementById('vis_parent');
        if (visParentEl) {
            visParentEl.dispatchEvent(new CustomEvent('colmar:processing_finished', { bubbles: true }));
        }
    }

    /**
     * Also resize cross_section_x width to be the same as the width of the visualization div
     * and cross_section_y height to be the same as the height of the visualization div
     */
    document.getElementById('cross_section_x').style.width = wid.toString().concat('px');
    document.getElementById('cross_section_svg_x').setAttribute("width", wid.toString().concat('px'));
    document.getElementById('cross_section_y').style.height = height.toString().concat('px');
    document.getElementById('cross_section_svg_y').setAttribute("height", height.toString().concat('px'));
}

/**
 * Drag and drop spectra to reorder them 
 */
const sortableList = document.getElementById("spectra_list_ol");

sortableList.addEventListener(
    "dragstart",
    (e) => {
        if (!e.target || !e.target.classList || !e.target.classList.contains("draggable")) {
            return;
        }
        /**
         * We will move the parent element (div)'s parent (li) of the dragged item
         */
        draggedItem = e.target.closest("#spectra_list_ol > li") || e.target.parentElement.parentElement;
        if (!draggedItem) return;

        if (e.dataTransfer) {
            e.dataTransfer.effectAllowed = "move";
            e.dataTransfer.setData("text/plain", "");
        }

        draggedItem.classList.add("dragging");
        setTimeout(() => {
            if (draggedItem && draggedItem.querySelector("div")) {
                draggedItem.querySelector("div").style.display = "none";
            } else if (e.target && e.target.parentElement) {
                e.target.parentElement.style.display = "none";
            }
        }, 0);
    });

sortableList.addEventListener(
    "dragend",
    (e) => {
        setTimeout(() => {
            if (draggedItem) {
                draggedItem.classList.remove("dragging");
                if (draggedItem.querySelector("div")) {
                    draggedItem.querySelector("div").style.display = "";
                }
            }
            if (e.target && e.target.parentElement) {
                e.target.parentElement.style.display = "";
            }
            draggedItem = null;
        }, 0);

        /**
         * Get the index of the new order
         */
        let new_order = [];
        let list_items = spectra_list_ol.querySelectorAll("li");
        for (let i = 0; i < list_items.length; i++) {
            if (!list_items[i].id || !list_items[i].id.startsWith("spectrum-")) continue;
            let index = parseInt(list_items[i].id.split("-")[1]); //ID is spectrum-index
            if (!isNaN(index) && !new_order.includes(index)) {
                new_order.push(index);
            }
        }

        // Include any remaining indices from main_plot.spectral_order that weren't in DOM
        if (main_plot && Array.isArray(main_plot.spectral_order)) {
            for (let idx of main_plot.spectral_order) {
                if (!new_order.includes(idx)) {
                    new_order.push(idx);
                }
            }
        }

        update_all_minimized_spectra_display();

        if (main_plot && Array.isArray(main_plot.spectral_order)) {
            if (new_order.length === main_plot.spectral_order.length) {
                main_plot.spectral_order = new_order;
                main_plot.redraw_contour_order();
            } else {
                let attempts = 0;
                let interval_id = setInterval(() => {
                    attempts++;
                    if (new_order.length === main_plot.spectral_order.length) {
                        clearInterval(interval_id);
                        main_plot.spectral_order = new_order;
                        main_plot.redraw_contour_order();
                    } else if (attempts > 10) {
                        clearInterval(interval_id);
                    }
                }, 500);
            }
        }
    });

sortableList.addEventListener(
    "dragover",
    (e) => {
        e.preventDefault();
        /**
         * If draggedItem is null, return (user is dragging something else)
         */
        if (draggedItem === null) {
            return;
        }
        const afterElement =
            getDragAfterElement(
                sortableList,
                e.clientY);
        // const currentElement =document.querySelector(".dragging").parentElement;

        if (afterElement == null) {
            sortableList.appendChild(
                draggedItem
            );
        }
        else {
            sortableList.insertBefore(
                draggedItem,
                afterElement
            );
        }
    });

const getDragAfterElement = (container, y) => {
    const draggableElements = [
        ...container.querySelectorAll(
            ":scope > li:not(.dragging)"
        ),
    ].filter(el => el.style.display !== "none");

    return draggableElements.reduce(
        (closest, child) => {
            const box =
                child.getBoundingClientRect();
            const offset =
                y - box.top - box.height / 2;
            if (
                offset < 0 &&
                offset > closest.offset) {
                return {
                    offset: offset,
                    element: child,
                };
            }
            else {
                return closest;
            }
        },
        {
            offset: Number.NEGATIVE_INFINITY,
        }
    ).element;
};

function minimize_fid_area(self) {
    /**
     * Get button text
     */
    let button_text = self.innerText;
    /**
     * if button_text is "+", change it to "-"
     * and set the height of the fid_file_area to 3rem, clip the overflow
     */
    if (button_text === "-") {
        self.innerText = "+";
        document.getElementById("fid_file_area").style.height = "3rem";
        document.getElementById("fid_file_area").style.overflow = "clip";
    }
    /**
     * if button_text is "-", change it to "+". Set the height of the fid_file_area to auto, visible overflow
     */
    else {
        self.innerText = "-";
        document.getElementById("fid_file_area").style.height = "auto";
        document.getElementById("fid_file_area").style.overflow = "visible";
    }
}

function minimize_pseudo3d_area(self) {
    /**
     * Get button text
     */
    let button_text = self.innerText;
    /**
     * if button_text is "+", change it to "-"
     * and set the height of the pseudo3d_area to 3rem, clip the overflow
     */
    if (button_text === "-") {
        self.innerText = "+";
        document.getElementById("pseudo3d_area").style.height = "3rem";
        document.getElementById("pseudo3d_area").style.overflow = "clip";
    }
    else {
        self.innerText = "-";
        document.getElementById("pseudo3d_area").style.height = "auto";
        document.getElementById("pseudo3d_area").style.overflow = "visible";
    }
}

function minimize_file_area(self) {
    /**
     * Get button text
     */
    let button_text = self.innerText;
    /**
     * if button_text is "+", change it to "-"
     * and set the height of the file_area to 3rem, clip the overflow
     */
    if (button_text === "-") {
        self.innerText = "+";
        document.getElementById("file_area").style.height = "3rem";
        document.getElementById("file_area").style.overflow = "clip";
    }
    /**
     * if button_text is "-", change it to "+". Set the height of the file_area to auto, visible overflow
    */
    else {
        self.innerText = "-";
        document.getElementById("file_area").style.height = "auto";
        document.getElementById("file_area").style.overflow = "visible";
    }
}

function minimize_dosy_area(self) {
    let button_text = self.innerText.trim();
    let content = document.getElementById("dosy_area_content");
    let container = document.getElementById("dosy_area");
    if (button_text === "-") {
        self.innerText = "+";
        if (content) content.style.display = "none";
        if (container) {
            container.style.height = "auto";
            container.style.overflow = "clip";
        }
    }
    else {
        self.innerText = "-";
        if (content) content.style.display = "block";
        if (container) {
            container.style.height = "auto";
            container.style.overflow = "visible";
        }
    }
}

function minimize_cest_area(self) {
    let button_text = self.innerText.trim();
    let content = document.getElementById("cest_area_content");
    let container = document.getElementById("cest_area");
    if (button_text === "-") {
        self.innerText = "+";
        if (content) content.style.display = "none";
        if (container) {
            container.style.height = "auto";
            container.style.overflow = "clip";
        }
    }
    else {
        self.innerText = "-";
        if (content) content.style.display = "block";
        if (container) {
            container.style.height = "auto";
            container.style.overflow = "visible";
        }
    }
}

function minimize_assignment_area(self) {
    let button_text = self.innerText.trim();
    let content = document.getElementById("assignment_area_content");
    let container = document.getElementById("assignment_area");
    if (button_text === "-") {
        cancel_assignment_transfer();
        self.innerText = "+";
        if (content) content.style.display = "none";
        if (container) {
            container.style.height = "auto";
            container.style.overflow = "clip";
        }
    }
    else {
        self.innerText = "-";
        if (content) content.style.display = "block";
        if (container) {
            container.style.height = "auto";
            container.style.overflow = "visible";
        }
    }
}


/**
 * Returns the index of the first plane (parent) for pseudo-3D spectra.
 * If the spectrum is not part of a pseudo-3D dataset, returns the given index.
 */
function get_pseudo3d_first_spectrum_index(index) {
    if (index === null || index === undefined || index < 0 || typeof hsqc_spectra === "undefined" || index >= hsqc_spectra.length || !hsqc_spectra[index]) {
        return index;
    }
    const s = hsqc_spectra[index];
    // Reconstructed spectra have origin >= 0 && < 10000; they are not pseudo-3D planes
    if (s.spectrum_origin >= 0 && s.spectrum_origin < 10000) {
        return index;
    }
    // Check explicit parent reference
    if (typeof s.parent === "number" && s.parent >= 0 && s.parent < hsqc_spectra.length) {
        if (s.spectrum_origin >= 10000 || (hsqc_spectra[s.parent] && hsqc_spectra[s.parent].pseudo3d_children && hsqc_spectra[s.parent].pseudo3d_children.length > 0)) {
            return s.parent;
        }
    }
    // Check spectrum_origin (>= 10000 means pseudo-3D plane, first plane is origin - 10000)
    if (s.spectrum_origin >= 10000) {
        return s.spectrum_origin - 10000;
    }
    // If it has children, it is the 1st plane
    if (s.pseudo3d_children && s.pseudo3d_children.length > 0) {
        return index;
    }
    return index;
}

/**
 * Checks if a spectrum belongs to a pseudo-3D dataset (either 1st plane or a child plane).
 */
function is_pseudo3d_spectrum(index) {
    if (index === null || index === undefined || index < 0 || typeof hsqc_spectra === "undefined" || index >= hsqc_spectra.length || !hsqc_spectra[index]) {
        return false;
    }
    const s = hsqc_spectra[index];
    if (s.spectrum_origin >= 0 && s.spectrum_origin < 10000) return false;
    if (s.spectrum_origin >= 10000) return true;
    if (s.pseudo3d_children && s.pseudo3d_children.length > 0) return true;
    if (typeof s.parent === "number" && s.parent >= 0 && s.parent < hsqc_spectra.length) {
        const p = hsqc_spectra[s.parent];
        if (p && p.pseudo3d_children && p.pseudo3d_children.length > 0) return true;
    }
    return false;
}

function is_pseudo3d_sixth_or_later(index) {
    if (!hsqc_spectra[index]) return false;
    const s = hsqc_spectra[index];
    if (s.spectrum_origin >= 0 && s.spectrum_origin < 10000) return false;
    let parent_index = get_pseudo3d_first_spectrum_index(index);
    if (parent_index !== index && hsqc_spectra[parent_index]) {
        let parent = hsqc_spectra[parent_index];
        if (parent && parent.pseudo3d_children && parent.pseudo3d_children.length > 0) {
            let child_idx = parent.pseudo3d_children.indexOf(index);
            if (child_idx !== -1) {
                // plane 0 is parent, child_idx 0 is plane 1, ..., child_idx 4 is plane 5 (the 6th plane)
                return child_idx >= 4;
            }
        }
        if (index - parent_index >= 5) {
            return true;
        }
    }
    return false;
}

function calculate_contour_for_spectrum(index) {
    let spec = hsqc_spectra[index];
    if (!spec || !spec.raw_data) return;
    if (spec.contour_calculated === true || spec.contour_calculated === "calculating") return;
    spec.contour_calculated = "calculating";

    let msg = document.getElementById("contour_message");
    if (msg) {
        msg.innerText = "Calculating contours for spectrum " + index + "...";
    }

    let spectrum_information = {
        n_direct: spec.n_direct,
        n_indirect: spec.n_indirect,
        levels: spec.levels,
        spectrum_type: "full",
        spectrum_index: index,
        spectrum_origin: spec.spectrum_origin,
        contour_sign: 0
    };
    my_contour_worker.postMessage({ response_value: spec.raw_data, spectrum: spectrum_information });

    let spectrum_information_neg = {
        n_direct: spec.n_direct,
        n_indirect: spec.n_indirect,
        levels: spec.negative_levels,
        spectrum_type: "full",
        spectrum_index: index,
        spectrum_origin: spec.spectrum_origin,
        contour_sign: 1
    };
    my_contour_worker.postMessage({ response_value: spec.raw_data, spectrum: spectrum_information_neg });
}

function flush_pending_pseudo3d_spectra() {
    if (!main_plot || !main_plot.levels_length || !main_plot.levels_length_negative) return;
    if (pending_pseudo3d_uncalculated_spectra.length === 0) return;

    let flushed_any = false;
    while (pending_pseudo3d_uncalculated_spectra.length > 0 &&
           main_plot.levels_length.length === pending_pseudo3d_uncalculated_spectra[0] &&
           main_plot.levels_length_negative.length === pending_pseudo3d_uncalculated_spectra[0]) {
        let uncalc_index = pending_pseudo3d_uncalculated_spectra.shift();
        main_plot.levels_length.push([]);
        main_plot.polygon_length.push([]);
        main_plot.colors.push(hexToRgb(hsqc_spectra[uncalc_index].spectrum_color));
        main_plot.contour_lbs.push(0);
        main_plot.points_start.push(main_plot.points.length);
        main_plot.spectral_information.push({
            n_direct: hsqc_spectra[uncalc_index].n_direct,
            n_indirect: hsqc_spectra[uncalc_index].n_indirect,
            x_ppm_start: hsqc_spectra[uncalc_index].x_ppm_start,
            x_ppm_step: hsqc_spectra[uncalc_index].x_ppm_step,
            y_ppm_start: hsqc_spectra[uncalc_index].y_ppm_start,
            y_ppm_step: hsqc_spectra[uncalc_index].y_ppm_step,
            x_ppm_ref: hsqc_spectra[uncalc_index].x_ppm_ref,
            y_ppm_ref: hsqc_spectra[uncalc_index].y_ppm_ref,
        });
        main_plot.levels_length_negative.push([]);
        main_plot.polygon_length_negative.push([]);
        main_plot.colors_negative.push(hexToRgb(hsqc_spectra[uncalc_index].spectrum_color_negative));
        main_plot.contour_lbs_negative.push(0);
        main_plot.points_start_negative.push(main_plot.points.length);
        main_plot.spectral_order.push(uncalc_index);

        add_to_list(uncalc_index);
        flushed_any = true;
    }
    if (flushed_any) {
        last_calculated_spectrum_index = -1;
        main_plot.redraw_contour();
        update_all_minimized_spectra_display();
    }
}

function get_total_spectra_count() {
    let list_ol = document.getElementById("spectra_list_ol");
    let dom_count = list_ol ? list_ol.querySelectorAll(":scope > li").length : 0;
    let exp_count = (typeof total_number_of_experimental_spectra !== "undefined") ? total_number_of_experimental_spectra : 0;
    let hsqc_count = (typeof hsqc_spectra !== "undefined") ? hsqc_spectra.filter(s => s && s.spectrum_origin !== -3).length : 0;
    return Math.max(dom_count, exp_count, hsqc_count);
}

function update_all_minimized_spectra_display() {
    let list_ol = document.getElementById("spectra_list_ol");
    if (!list_ol) return;

    let items = list_ol.querySelectorAll(":scope > li");
    let val = 1;
    for (let li of items) {
        let child_id = li.id;
        if (!child_id || !child_id.startsWith("spectrum-")) continue;
        if (li.style.display === "none") continue;
        li.value = val++;
        let index = parseInt(child_id.split("-")[1]);
        let btn = document.getElementById("minimize-" + index);
        if (!btn) continue;
        let is_minimized = (btn.innerText.trim().startsWith("+")) || li.classList.contains("spectrum-minimized-compact");
        let spectrum_div = li.querySelector(":scope > div:not(.windows-spectrum-actions)");

        if (is_minimized) {
            li.classList.add("spectrum-minimized-compact");
            if (spectrum_div) {
                spectrum_div.style.height = "";
                spectrum_div.style.overflow = "";
            }
            btn.innerText = is_pseudo3d_spectrum(index) ? ("+ " + (index + 1)) : "+";
            if (hsqc_spectra[index] && hsqc_spectra[index].filename) {
                btn.title = "Restore: " + hsqc_spectra[index].filename + " (Plane: " + (index + 1) + ")";
            }
        } else {
            li.classList.remove("spectrum-minimized-compact");
            if (spectrum_div) {
                spectrum_div.style.height = "auto";
                spectrum_div.style.overflow = "";
            }
            btn.innerText = "-";
            btn.removeAttribute("title");
        }
    }
}

function minimize_spectrum(button, index) {
    if (typeof button === 'number' && index === undefined) {
        index = button;
        button = null;
    }
    let spec_el = document.getElementById("spectrum-".concat(index));
    if (!spec_el) return;
    let spectrum_div = spec_el.querySelector(":scope > div:not(.windows-spectrum-actions)");
    let minimize_button = button || document.getElementById("minimize-" + index);
    if (!minimize_button) return;

    let is_minimized = spec_el.classList.contains("spectrum-minimized-compact") || (minimize_button.innerText.trim().startsWith("+"));

    if (!is_minimized) {
        // Current state: expanded -> Action: Minimize
        minimize_button.innerText = is_pseudo3d_spectrum(index) ? ("+ " + (index + 1)) : "+";
        spec_el.classList.add("spectrum-minimized-compact");
        if (spectrum_div) {
            spectrum_div.style.height = "";
            spectrum_div.style.overflow = "";
        }

        if (hsqc_spectra[index] && hsqc_spectra[index].filename) {
            minimize_button.title = "Restore: " + hsqc_spectra[index].filename + " (Plane: " + (index + 1) + ")";
        }
        /**
         * Also set lbs to hide all contours for this spectrum
         */
        if (hsqc_spectra[index]) {
            hsqc_spectra[index].visible = false;
        }

        /**
         * Loop all spectra, find children of this spectrum, hide them too
         */
        for (let i = 0; i < hsqc_spectra.length; i++) {
            if (hsqc_spectra[i].spectrum_origin === index) {
                hsqc_spectra[i].visible = false;
            }
        }
    }
    else {
        // Current state: minimized -> Action: Restore
        minimize_button.innerText = "-";
        minimize_button.removeAttribute("title");
        spec_el.classList.remove("spectrum-minimized-compact");
        if (spectrum_div) {
            spectrum_div.style.height = "auto";
            spectrum_div.style.overflow = "";
        }
        if (hsqc_spectra[index]) {
            hsqc_spectra[index].visible = true;
        }

        /**
         * Loop all spectra, find children of this spectrum, show them too
         */
        for (let i = 0; i < hsqc_spectra.length; i++) {
            if (hsqc_spectra[i].spectrum_origin === index) {
                hsqc_spectra[i].visible = true;
            }
        }

        if (hsqc_spectra[index] && hsqc_spectra[index].contour_calculated === false) {
            calculate_contour_for_spectrum(index);
        }
    }
    if (main_plot) {
        main_plot.redraw_contour();
        if (main_plot.b_show_projection) {
            main_plot.show_projection();
        } else if (main_plot.b_show_cross_section) {
            main_plot.show_cross_section();
        } else {
            main_plot.redraw_1d();
        }
    }
    update_all_minimized_spectra_display();
}

/**
 * Main function to add a new spectrum to the list (with all the buttons, etc)
 * @param {*} index: spectrum index in hsqc_spectra
 * IMPORTANT: This function is called AFTER contour is drawn
 */
function add_to_list(index) {
    if (!hsqc_spectra[index]) {
        return;
    }
    if (document.getElementById("spectrum-".concat(index))) {
        return;
    }
    let new_spectrum = hsqc_spectra[index];
    let new_spectrum_div_list = document.createElement("li");
    let new_spectrum_div = document.createElement("div");

    /**
     * Assign a ID to the new spectrum div
     */
    new_spectrum_div_list.id = "spectrum-".concat(index);

    /**
     * If this is a removed spectrum, keep an empty hidden placeholder in the list
     * just like remove_spectrum() does, so indexing and main_plot.spectral_order stay in sync.
     */
    if (new_spectrum.spectrum_origin === -3) {
        new_spectrum_div_list.style.display = "none";
        let list_ol = document.getElementById("spectra_list_ol");
        if (list_ol) {
            list_ol.appendChild(new_spectrum_div_list);
        }
        return;
    }

    let b_collapsed = (new_spectrum.default_collapsed === true) || is_pseudo3d_sixth_or_later(index);

    /**
     * Add a draggable div to the new spectrum div, only if the spectrum is experimental
     */
    if (new_spectrum.spectrum_origin === -1 || new_spectrum.spectrum_origin === -2 || new_spectrum.spectrum_origin >= 10000) {
        /**
         * Also add an minimize button to the new spectrum div
         */
        let minimize_button = document.createElement("button");
        minimize_button.id = "minimize-".concat(index);
        minimize_button.innerText = b_collapsed ? (is_pseudo3d_spectrum(index) ? ("+ " + (index + 1)) : "+") : "-";
        minimize_button.onclick = function () { minimize_spectrum(this, index); };
        new_spectrum_div.appendChild(minimize_button);

        let draggable_span = document.createElement("span");
        draggable_span.draggable = true;
        draggable_span.setAttribute("draggable", "true");
        draggable_span.classList.add("draggable");
        draggable_span.appendChild(document.createTextNode("\u2195 Drag me. "));
        draggable_span.style.cursor = "move";
        new_spectrum_div.appendChild(draggable_span);

        if (b_collapsed) {
            new_spectrum_div_list.classList.add("spectrum-minimized-compact");
            new_spectrum.visible = false;
            if (new_spectrum.filename) {
                minimize_button.title = "Restore: " + new_spectrum.filename + " (Plane: " + (index + 1) + ")";
            }
        }
    }

    /**
     * 1. spectrum_origin == -2 (experimental spectrum from fid, and must be first if from pseudo 3D)
     * TODO: 2. spectrum_origin == -1 (experimental spectrum from ft2) && raw_data_ri or raw_data_ir is not empty
     */
    if (new_spectrum.spectrum_origin === -2) {
        let reprocess_button = document.createElement("button");
        reprocess_button.className = "button_edit_fid";
        reprocess_button.innerText = "Edit FID processing";
        reprocess_button.title = "Load this spectrum's FID data and its previous processing parameters back into the FID processing section above, so you can adjust them. This does NOT reprocess anything yet; click the \"Reprocess\" button in that section to run the processing again.";
        reprocess_button.onclick = function () { reprocess_spectrum(this, index); };
        new_spectrum_div.appendChild(reprocess_button);
    }

    /**
     * If this is a reconstructed spectrum, add a title, visibility checkbox, and "Remove me" button
     */
    if (new_spectrum.spectrum_origin >= 0 && new_spectrum.spectrum_origin < 10000) {
        let remove_button = document.createElement("button");
        remove_button.innerText = "Remove me";
        remove_button.onclick = function () { remove_spectrum_caller(index); };
        new_spectrum_div.appendChild(remove_button);

        let recon_name = new_spectrum.filename || ("recon-" + new_spectrum.spectrum_origin + ".ft2");
        let recon_span = document.createElement("span");
        recon_span.style.fontWeight = "bold";
        recon_span.innerText = " " + recon_name + " (fitted from plane " + (new_spectrum.spectrum_origin + 1) + ") ";
        new_spectrum_div.appendChild(recon_span);

        let show_recon_checkbox = document.createElement("input");
        show_recon_checkbox.setAttribute("type", "checkbox");
        show_recon_checkbox.setAttribute("id", "show_recon-" + index);
        show_recon_checkbox.checked = (new_spectrum.visible !== false);
        show_recon_checkbox.onchange = function () {
            new_spectrum.visible = this.checked;
            if (this.checked && new_spectrum.contour_calculated === false) {
                calculate_contour_for_spectrum(index);
            }
            if (main_plot) main_plot.redraw_contour();
        };
        let show_recon_label = document.createElement("label");
        show_recon_label.setAttribute("for", "show_recon-" + index);
        show_recon_label.innerText = " Show reconstructed spectrum ";
        new_spectrum_div.appendChild(show_recon_checkbox);
        new_spectrum_div.appendChild(show_recon_label);
    }

    if (new_spectrum.spectrum_origin === -1 || new_spectrum.spectrum_origin === -2 || new_spectrum.spectrum_origin >= 10000) {
        /**
         * The new DIV will have the following children:
         * A original index (which is different from the index in the list, because of the order change by drag and drop)
         */
        let span_for_index = document.createElement("span");
        let original_index_node = document.createTextNode("Original index: ".concat(index.toString(), ", "));
        span_for_index.appendChild(original_index_node);
        new_spectrum_div.appendChild(span_for_index);
        /**
         * Make this one the default selected spectrum only if not default collapsed,
         * and for pseudo-3D datasets, always keep the 1st one as current.
         */
        let is_p3d = is_pseudo3d_spectrum(index);
        let p3d_first_index = get_pseudo3d_first_spectrum_index(index);
        let is_p3d_child = is_p3d && (index !== p3d_first_index);

        if (!b_collapsed && !is_p3d_child) {
            if (main_plot.current_spectral_index >= 0 && main_plot.current_spectral_index < hsqc_spectra.length) {
                let current_spectrum_div = document.getElementById("spectrum-".concat(main_plot.current_spectral_index));
                if (current_spectrum_div) {
                    current_spectrum_div.querySelector("div").style.backgroundColor = "white";
                }
            }
            main_plot.current_spectral_index = index;
            update_automatic_pc_button_status(index);
            update_baseline_button_status(index);
            update_flip_indirect_button_status(index);
            update_plot_axis_labels(index);
            /**
             * Highlight the current spectrum in the list
             */
            new_spectrum_div.style.backgroundColor = "lightblue";
        }
        else {
            new_spectrum_div.style.backgroundColor = "white";
            // For pseudo-3D children, ensure the 1st plane is kept as current
            if (is_p3d_child && (main_plot.current_spectral_index === -1 || !hsqc_spectra[main_plot.current_spectral_index])) {
                set_current_spectrum(p3d_first_index);
            }
        }

        /**
         * Add a onclick function to the new spectrum div to set the current spectrum index.
         * For pseudo-3D, set_current_spectrum will always resolve to and keep the 1st plane as current.
         */
        span_for_index.onclick = function () {
            set_current_spectrum(index);
        }
        /**
         * Add filename as a text node
         */
        let fname_text = document.createTextNode(" File name: " + hsqc_spectra[index].filename + " ");
        new_spectrum_div.appendChild(fname_text);
        new_spectrum_div.appendChild(document.createElement("br"));


        new_spectrum_div.appendChild(document.createTextNode("Noise: " + new_spectrum.noise_level.toExponential(4) + ","));
        /**
         * Add two input text element with ID ref1 and ref2, default value is 0 and 0
         * They also have a label element with text "Ref direct: " and "Ref indirect: "
         * They also have an onblur event to update the ref_direct and ref_indirect values
         */
        let ref_direct_label = document.createElement("label");
        ref_direct_label.setAttribute("for", "ref1-".concat(index));
        ref_direct_label.innerText = " Ref direct: ";
        let ref_direct_input = document.createElement("input");
        ref_direct_input.setAttribute("type", "text");
        ref_direct_input.setAttribute("id", "ref1-".concat(index));
        ref_direct_input.setAttribute("size", "4");
        ref_direct_input.setAttribute("value", "0.0");
        ref_direct_input.onblur = function () { adjust_ref(index, 0); };
        new_spectrum_div.appendChild(ref_direct_label);
        new_spectrum_div.appendChild(ref_direct_input);

        let ref_indirect_label = document.createElement("label");
        ref_indirect_label.setAttribute("for", "ref2-".concat(index));
        ref_indirect_label.innerText = " Ref indirect: ";
        let ref_indirect_input = document.createElement("input");
        ref_indirect_input.setAttribute("type", "text");
        ref_indirect_input.setAttribute("id", "ref2-".concat(index));
        ref_indirect_input.setAttribute("size", "4");
        ref_indirect_input.setAttribute("value", "0.0");
        ref_indirect_input.onblur = function () { adjust_ref(index, 1); };
        new_spectrum_div.appendChild(ref_indirect_label);
        new_spectrum_div.appendChild(ref_indirect_input);
    }


    /**
     * Add a download button to download the spectrum 
     * Allow download of from fid and from reconstructed spectrum
     */
    let download_button = document.createElement("button");
    download_button.innerText = "Download ft2";
    download_button.onclick = function () { download_spectrum(index, 'original'); };
    new_spectrum_div.appendChild(download_button);

    let flip_indirect_btn = document.createElement("button");
    flip_indirect_btn.innerText = "Flip indirect";
    flip_indirect_btn.title = "Flip indirect dimension data for this spectrum without re-processing";
    flip_indirect_btn.onclick = function () { flip_indirect_dimension_for_spectrum(index); };
    new_spectrum_div.appendChild(flip_indirect_btn);
    /**
     * Add a different spectrum download button for reconstructed spectrum only
     */
    if (new_spectrum.spectrum_origin >= 0 && new_spectrum.spectrum_origin < 10000) {
        let download_button = document.createElement("button");
        download_button.innerText = "Download diff.ft2";
        download_button.onclick = function () { download_spectrum(index, 'diff'); };
        new_spectrum_div.appendChild(download_button);
    }
    new_spectrum_div.appendChild(document.createElement("br"));


    /**
     * If the spectrum is experimental, add a run_DEEP_Picker, run Voigt fitter, run Gaussian fitter, and download peaks button
     */
    if (new_spectrum.spectrum_origin === -1 || new_spectrum.spectrum_origin === -2 || new_spectrum.spectrum_origin >= 10000) {
        /**
         * Add a file input field to upload a peak list, with a label "Load peak list: "
         */
        let load_peak_list_label = document.createElement("label");
        load_peak_list_label.setAttribute("for", "run_load_peak_list-".concat(index));
        load_peak_list_label.innerText = " Load peak list: ";
        let peak_list_input = document.createElement("input");
        peak_list_input.setAttribute("type", "file");
        peak_list_input.setAttribute("id", "run_load_peak_list-".concat(index));
        peak_list_input.onchange = function () { load_peak_list(index); };
        new_spectrum_div.appendChild(load_peak_list_label);
        new_spectrum_div.appendChild(peak_list_input);

        /**
         * Add a "remove t1 noise" checkbox to remove t1 noise from the spectrum when run DEEP picker
         */
        let remove_t1_noise_checkbox = document.createElement("input");
        remove_t1_noise_checkbox.setAttribute("type", "checkbox");
        remove_t1_noise_checkbox.setAttribute("id", "remove_t1_noise-".concat(index));
        remove_t1_noise_checkbox.checked = false; // Default
        let remove_t1_noise_label = document.createElement("label");
        remove_t1_noise_label.setAttribute("for", "remove_t1_noise-".concat(index));
        remove_t1_noise_label.innerText = " Remove T1 noise ";
        new_spectrum_div.appendChild(remove_t1_noise_checkbox);
        new_spectrum_div.appendChild(remove_t1_noise_label);

        /**
         * Add a run_DEEP_Picker button to run DEEP picker. Default is enabled
         */
        let deep_picker_button = document.createElement("button");
        deep_picker_button.setAttribute("id", "run_deep_picker-".concat(index));
        deep_picker_button.innerText = "DEEP Picker";
        deep_picker_button.onclick = function () { run_DEEP_Picker(index, 0); };
        new_spectrum_div.appendChild(deep_picker_button);

        /**
         * Add a run_Simple_Picker button to run simple picker. Default is enabled
         */
        let simple_picker_button = document.createElement("button");
        simple_picker_button.setAttribute("id", "run_simple_picker-".concat(index));
        simple_picker_button.innerText = "Simple Picker";
        simple_picker_button.onclick = function () { run_DEEP_Picker(index, 1); };
        new_spectrum_div.appendChild(simple_picker_button);

        new_spectrum_div.appendChild(document.createElement("br"));

        /**
         * Add a combine_peak cutoff input filed with ID "combine_peak_cutoff-".concat(index)
         * run_Voigt_fitter() will read this value and send to wasm to combine peaks in the fitting
         */
        let combine_peak_cutoff_label = document.createElement("label");
        combine_peak_cutoff_label.setAttribute("for", "combine_peak_cutoff-".concat(index));
        combine_peak_cutoff_label.innerText = " Combine peak cutoff: ";
        let combine_peak_cutoff_input = document.createElement("input");
        combine_peak_cutoff_input.setAttribute("type", "number");
        combine_peak_cutoff_input.setAttribute("step", "0.01");
        combine_peak_cutoff_input.setAttribute("min", "0.00");
        combine_peak_cutoff_input.setAttribute("id", "combine_peak_cutoff-".concat(index));
        combine_peak_cutoff_input.setAttribute("size", "1");
        combine_peak_cutoff_input.setAttribute("value", "0.1");
        new_spectrum_div.appendChild(combine_peak_cutoff_label);
        new_spectrum_div.appendChild(combine_peak_cutoff_input);

        /**
         * Add a maxround input filed (type: int number) with ID "maxround-".concat(index)
         */
        let maxround_label = document.createElement("label");
        maxround_label.setAttribute("for", "maxround-".concat(index));
        maxround_label.innerText = " Max round: ";
        let maxround_input = document.createElement("input");
        maxround_input.setAttribute("type", "number");
        maxround_input.setAttribute("step", "1");
        maxround_input.setAttribute("min", "1");
        maxround_input.setAttribute("id", "maxround-".concat(index));
        maxround_input.setAttribute("size", "1");
        maxround_input.setAttribute("value", "50"); //Default value is 50
        new_spectrum_div.appendChild(maxround_label);
        new_spectrum_div.appendChild(maxround_input);

        /**
         * Add one buttons to call run_Voigt_fitter, with option 0,1, or 2
         * Disabled (enabled) if hsqc_spectra[index].picked_peaks_object is empty (not empty)
         */
        let run_voigt_fitter_select = document.createElement("select");
        run_voigt_fitter_select.setAttribute("id", "run_voigt_fitter_select-".concat(index));
        let run_voigt_fitter_select_label = document.createElement("label");
        run_voigt_fitter_select_label.setAttribute("for", "run_voigt_fitter_select-".concat(index));
        run_voigt_fitter_select_label.innerText = " Peak profile: ";
        /**
         * Add three options: Voigt, Gaussian, and Voigt_Lorentzian
         */
        let voigt_option = document.createElement("option");
        voigt_option.setAttribute("value", "0");
        voigt_option.innerText = "Voigt";
        run_voigt_fitter_select.appendChild(voigt_option);

        let gaussian_option = document.createElement("option");
        gaussian_option.setAttribute("value", "1");
        gaussian_option.innerText = "Gaussian";
        run_voigt_fitter_select.appendChild(gaussian_option);

        let voigt_lorentzian_option = document.createElement("option");
        voigt_lorentzian_option.setAttribute("value", "2");
        voigt_lorentzian_option.innerText = "Voigt_Lorentzian";
        run_voigt_fitter_select.appendChild(voigt_lorentzian_option);


        new_spectrum_div.appendChild(run_voigt_fitter_select_label);
        new_spectrum_div.appendChild(run_voigt_fitter_select);

        let run_voigt_fitter_button0 = document.createElement("button");
        run_voigt_fitter_button0.innerText = "Peak Fitting";
        run_voigt_fitter_button0.onclick = function () {
            /**
             * Get the value of run_voigt_fitter_options: 0, 1, or 2
             */
            let index = parseInt(this.id.split("-")[1]);
            let run_voigt_fitter_select = document.getElementById("run_voigt_fitter_select-".concat(index));
            let option = parseInt(run_voigt_fitter_select.value);
            run_Voigt_fitter_v2(index, option);
        };
        if (!hsqc_spectra[index].picked_peaks_object || !hsqc_spectra[index].picked_peaks_object.column_headers || hsqc_spectra[index].picked_peaks_object.column_headers.length === 0) {
            run_voigt_fitter_button0.disabled = true;
        }
        run_voigt_fitter_button0.setAttribute("id", "run_voigt_fitter-".concat(index));
        new_spectrum_div.appendChild(run_voigt_fitter_button0);


        /**
         * Add a new line
         */
        new_spectrum_div.appendChild(document.createElement("br"));
    }

    /**
     * Add a download button to download the picked peaks. 
     * Disabled (enabled) if hsqc_spectra[index].picked_peaks_object is empty (not empty)
     */
    let download_peaks_button = document.createElement("button");
    download_peaks_button.innerText = "Download picked peaks";
    download_peaks_button.setAttribute("id", "download_peaks-".concat(index));
    download_peaks_button.onclick = function () { download_peaks(index, 'picked'); };
    new_spectrum_div.appendChild(download_peaks_button);

    /**
     * Add a download button to download the fitted peaks.
     * Disabled (enabled) if hsqc_spectra[index].fitted_peaks_object is empty (not empty)
     */
    let download_fitted_peaks_button = document.createElement("button");
    download_fitted_peaks_button.innerText = "Download fitted peaks";
    download_fitted_peaks_button.setAttribute("id", "download_fitted_peaks-".concat(index));
    download_fitted_peaks_button.onclick = function () { download_peaks(index, 'fitted'); };
    new_spectrum_div.appendChild(download_fitted_peaks_button);

    /**
     * Add a checkbox to show or hide the picked peaks. Default is unchecked
     * It has an event listener to show or hide the peaks
     */
    let show_peaks_checkbox = document.createElement("input");
    show_peaks_checkbox.setAttribute("type", "checkbox");
    show_peaks_checkbox.setAttribute("id", "show_peaks-".concat(index));
    show_peaks_checkbox.onclick = function (e) {
        /**
         * If the checkbox is checked, show the peaks
         */
        if (e.target.checked) {
            show_hide_peaks(index, 'picked', true);
        }
        else {
            show_hide_peaks(index, 'picked', false);
        }
    }
    new_spectrum_div.appendChild(show_peaks_checkbox);
    let show_peaks_label = document.createElement("label");
    show_peaks_label.setAttribute("for", "show_peaks-".concat(index));
    show_peaks_label.innerText = "Show picked peaks";
    new_spectrum_div.appendChild(show_peaks_label);

    /**
     * Add a checkbox to show or hide the fitted peaks. Default is unchecked
     */
    let show_fitted_peaks_checkbox = document.createElement("input");
    show_fitted_peaks_checkbox.setAttribute("type", "checkbox");
    show_fitted_peaks_checkbox.setAttribute("id", "show_fitted_peaks-".concat(index));
    show_fitted_peaks_checkbox.onclick = function (e) {
        /**
         * If the checkbox is checked, show the peaks
         */
        if (e.target.checked) {
            show_hide_peaks(index, 'fitted', true);
        }
        else {
            show_hide_peaks(index, 'fitted', false);
        }
    }

    /**
     * Disable the download or show picked or fitted peaks buttons, depending on the state of the picked or fitted peaks
     */
    if (!hsqc_spectra[index].picked_peaks_object || !hsqc_spectra[index].picked_peaks_object.column_headers || hsqc_spectra[index].picked_peaks_object.column_headers.length === 0) {
        show_peaks_checkbox.disabled = true;
        download_peaks_button.disabled = true;
    }
    if (!hsqc_spectra[index].fitted_peaks_object || !hsqc_spectra[index].fitted_peaks_object.column_headers || hsqc_spectra[index].fitted_peaks_object.column_headers.length === 0) {
        show_fitted_peaks_checkbox.disabled = true;
        download_fitted_peaks_button.disabled = true;
    }

    new_spectrum_div.appendChild(show_fitted_peaks_checkbox);
    let show_fitted_peaks_label = document.createElement("label");
    show_fitted_peaks_label.setAttribute("for", "show_fitted_peaks-".concat(index));
    show_fitted_peaks_label.innerText = "Show fitted peaks";
    new_spectrum_div.appendChild(show_fitted_peaks_label);

    /**
     * Add a new line
    */
    new_spectrum_div.appendChild(document.createElement("br"));


    /**
     * Positive contour levels first
     * A input text element with the lowest contour level for contour calculation, whose ID is "contour0-".concat(index)
     */
    let contour0_input_label = document.createElement("label");
    contour0_input_label.setAttribute("for", "contour0-".concat(index));
    contour0_input_label.innerText = "Lowest: ";
    let contour0_input = document.createElement("input");
    contour0_input.setAttribute("type", "text");
    contour0_input.setAttribute("id", "contour0-".concat(index));
    contour0_input.setAttribute("size", "8");
    contour0_input.setAttribute("min", 0.001);
    contour0_input.setAttribute("value", new_spectrum.levels[0].toExponential(4));
    new_spectrum_div.appendChild(contour0_input_label);
    new_spectrum_div.appendChild(contour0_input);


    let reduce_contour_button = document.createElement("button");
    /**
     * Create a text node with the text ">" and class rotate90
     */
    let textnode = document.createTextNode(">");
    let textdiv = document.createElement("div");
    textdiv.appendChild(textnode);
    textdiv.classList.add("rotate90");

    reduce_contour_button.appendChild(textdiv);
    reduce_contour_button.onclick = function () { reduce_contour(index, 0); };
    reduce_contour_button.style.marginLeft = "1em";
    reduce_contour_button.style.marginRight = "1em";
    reduce_contour_button.setAttribute("id", "reduce_contour-".concat(index));
    /**
     * Add a tooltip to the button
     */
    reduce_contour_button.setAttribute("title", "Insert a new level, which is the current level divided by the logarithmic scale. This is more efficient than full recalculation.");
    new_spectrum_div.appendChild(reduce_contour_button);



    /**
     * A input text element with the logarithmic scale for contour calculation, whose ID is "logarithmic_scale-".concat(index)
     */
    let logarithmic_scale_input_label = document.createElement("label");
    logarithmic_scale_input_label.setAttribute("for", "logarithmic_scale-".concat(index));
    logarithmic_scale_input_label.innerText = "Scale: ";
    let logarithmic_scale_input = document.createElement("input");
    logarithmic_scale_input.setAttribute("type", "text");
    logarithmic_scale_input.setAttribute("id", "logarithmic_scale-".concat(index));
    logarithmic_scale_input.setAttribute("value", "1.5");
    logarithmic_scale_input.setAttribute("size", "3");
    logarithmic_scale_input.setAttribute("min", 1.05);
    new_spectrum_div.appendChild(logarithmic_scale_input_label);
    new_spectrum_div.appendChild(logarithmic_scale_input);

    /**
     * A button to update the contour plot with the new lowest level and logarithmic scale
     */
    let update_contour_button = document.createElement("button");
    update_contour_button.innerText = "Recalculate";
    update_contour_button.onclick = function () { update_contour0_or_logarithmic_scale(index, 0); };
    update_contour_button.setAttribute("title", "Update the contour plot with the new lowest level and logarithmic scale. This process might be slow.");
    update_contour_button.style.marginLeft = "1em";
    update_contour_button.style.marginRight = "1em";
    new_spectrum_div.appendChild(update_contour_button);

    /**
     * A input number element with the number of contour levels,for linear contour levels
     * whose ID is "number_of_contours-".concat(index). Default value is 30
     */
    let number_of_contours_label = document.createElement("label");
    number_of_contours_label.setAttribute("for", "number_of_contours-".concat(index));
    number_of_contours_label.innerText = " # of linear contours: ";
    let number_of_contours_input = document.createElement("input");
    number_of_contours_input.setAttribute("type", "number");
    number_of_contours_input.setAttribute("min", "10");
    number_of_contours_input.setAttribute("max", "50");
    number_of_contours_input.setAttribute("value", "30");
    number_of_contours_input.setAttribute("id", "number_of_contours-".concat(index));
    /**
     * A button to update the contour plot with the new number of linear contour levels
     */
    let update_contour_button_linear = document.createElement("button");
    update_contour_button_linear.innerText = "Recalculate";
    update_contour_button_linear.onclick = function () { update_linear_scale(index, 0); };
    update_contour_button_linear.setAttribute("title", "Update the contour plot with the new number of linear contour levels. This process might be slow.");
    update_contour_button_linear.style.marginLeft = "1em";
    update_contour_button_linear.style.marginRight = "1em";
    new_spectrum_div.appendChild(number_of_contours_label);
    new_spectrum_div.appendChild(number_of_contours_input);
    new_spectrum_div.appendChild(update_contour_button_linear);

    /**
     * Add a new line and a slider for the contour level
     * Add a event listener to update the contour level
     */
    let contour_slider = document.createElement("input");
    contour_slider.setAttribute("type", "range");
    contour_slider.setAttribute("id", "contour-slider-".concat(index));
    contour_slider.setAttribute("min", "1");
    contour_slider.setAttribute("max", hsqc_spectra[index].levels.length.toString());
    contour_slider.style.width = "10%";
    contour_slider.addEventListener("input", (e) => { update_contour_slider(e, index, 'positive'); });

    /**
     * A span element with the current contour level, whose ID is "contour_level-".concat(index)
     */
    let contour_level_span = document.createElement("span");
    contour_level_span.setAttribute("id", "contour_level-".concat(index));
    contour_level_span.classList.add("information");

    if (total_number_of_experimental_spectra <= 4 || b_collapsed) {
        contour_slider.setAttribute("value", "1");
        contour_level_span.innerText = new_spectrum.levels[0].toExponential(4);
    }
    else {
        contour_slider.setAttribute("value", (hsqc_spectra[index].levels.length).toString());
        contour_level_span.innerText = new_spectrum.levels[hsqc_spectra[index].levels.length - 1].toExponential(4);
    }
    new_spectrum_div.appendChild(contour_slider);
    new_spectrum_div.appendChild(contour_level_span);


    /**
     * Add some spaces
     */
    new_spectrum_div.appendChild(document.createTextNode("  "));

    /**
     * A color picker element with the color of the contour plot, whose ID is "contour_color-".concat(index)
     * Set the color of the picker to the color of the spectrum
     * Also add an event listener to update the color of the contour plot
     */
    let contour_color_label = document.createElement("label");
    contour_color_label.setAttribute("for", "contour_color-".concat(index));
    contour_color_label.innerText = "Color: ";
    let contour_color_input = document.createElement("input");
    contour_color_input.setAttribute("type", "color");
    contour_color_input.setAttribute("value", new_spectrum.spectrum_color);
    contour_color_input.setAttribute("id", "contour_color-".concat(index));
    contour_color_input.addEventListener("change", (e) => { update_contour_color(e, index, 0); });
    let contour_color_control = document.createElement("span");
    contour_color_control.classList.add("windows-contour-color-control");
    contour_color_control.append(contour_color_label, contour_color_input);
    new_spectrum_div.appendChild(contour_color_control);

    let contour_colormap_checkbox = document.createElement("input");
    contour_colormap_checkbox.setAttribute("type", "checkbox");
    contour_colormap_checkbox.setAttribute("id", "contour_colormap-".concat(index));
    contour_colormap_checkbox.style.marginLeft = "0.5em";
    contour_colormap_checkbox.checked = Boolean(new_spectrum.use_contour_colormap);
    contour_colormap_checkbox.addEventListener("change", (e) => { toggle_spectrum_contour_colormap(index, e.target.checked); });
    let contour_colormap_label = document.createElement("label");
    contour_colormap_label.setAttribute("for", "contour_colormap-".concat(index));
    contour_colormap_label.innerText = " Colormap";
    contour_colormap_label.title = "Show positive contours of this spectrum in colormap (using log of contour level) instead of solid color";
    new_spectrum_div.appendChild(contour_colormap_checkbox);
    new_spectrum_div.appendChild(contour_colormap_label);

    /**
     * Add a line break
     */
    new_spectrum_div.appendChild(document.createElement("br"));



    /**
     * Negative contour levels first
     * A input text element with the lowest contour level for contour calculation
     */
    let contour0_input_label_negative = document.createElement("label");
    contour0_input_label_negative.setAttribute("for", "contour0_negative-".concat(index));
    contour0_input_label_negative.innerText = "Lowest: ";
    let contour0_input_negative = document.createElement("input");
    contour0_input_negative.setAttribute("type", "text");
    contour0_input_negative.setAttribute("id", "contour0_negative-".concat(index));
    contour0_input_negative.setAttribute("size", "8");
    contour0_input_negative.setAttribute("min", 0.001);
    contour0_input_negative.setAttribute("value", new_spectrum.negative_levels[0].toExponential(4));
    new_spectrum_div.appendChild(contour0_input_label_negative);
    new_spectrum_div.appendChild(contour0_input_negative);


    let reduce_contour_button_negative = document.createElement("button");
    /**
     * Create a text node with the text ">" and class rotate90
     */
    let textnode_negative = document.createTextNode(">");
    let textdiv_negative = document.createElement("div");
    textdiv_negative.appendChild(textnode_negative);
    textdiv_negative.classList.add("rotate90");

    reduce_contour_button_negative.appendChild(textdiv_negative);
    reduce_contour_button_negative.onclick = function () { reduce_contour(index, 1); };
    reduce_contour_button_negative.style.marginLeft = "1em";
    reduce_contour_button_negative.style.marginRight = "1em";
    reduce_contour_button_negative.setAttribute("id", "reduce_contour_negative-".concat(index));
    /**
     * Add a tooltip to the button
     */
    reduce_contour_button_negative.setAttribute("title", "Insert a new level, which is the current level divided by the logarithmic scale. This is more efficient than full recalculation.");
    new_spectrum_div.appendChild(reduce_contour_button_negative);



    /**
     * A input text element with the logarithmic scale for contour calculation, whose ID is "logarithmic_scale-".concat(index)
     */
    let logarithmic_scale_input_label_negative = document.createElement("label");
    logarithmic_scale_input_label_negative.setAttribute("for", "logarithmic_scale_negative-".concat(index));
    logarithmic_scale_input_label_negative.innerText = "Scale: ";
    let logarithmic_scale_input_negative = document.createElement("input");
    logarithmic_scale_input_negative.setAttribute("type", "text");
    logarithmic_scale_input_negative.setAttribute("id", "logarithmic_scale_negative-".concat(index));
    logarithmic_scale_input_negative.setAttribute("value", "1.5");
    logarithmic_scale_input_negative.setAttribute("size", "3");
    logarithmic_scale_input_negative.setAttribute("min", 1.05);
    new_spectrum_div.appendChild(logarithmic_scale_input_label_negative);
    new_spectrum_div.appendChild(logarithmic_scale_input_negative);

    /**
     * A button to update the contour plot with the new lowest level and logarithmic scale
     */
    let update_contour_button_negative = document.createElement("button");
    update_contour_button_negative.innerText = "Recalculate";
    update_contour_button_negative.onclick = function () { update_contour0_or_logarithmic_scale(index, 1); };
    update_contour_button_negative.setAttribute("title", "Update the contour plot with the new lowest level and logarithmic scale. This process might be slow.");
    update_contour_button_negative.style.marginLeft = "1em";
    update_contour_button_negative.style.marginRight = "1em";
    new_spectrum_div.appendChild(update_contour_button_negative);


    /**
    * A input number element with the number of negative contour levels,for linear contour levels
    * whose ID is "number_of_negative_contours-".concat(index). Default value is 30
    */
    let number_of_negative_contours_label = document.createElement("label");
    number_of_negative_contours_label.setAttribute("for", "number_of_negative_contours-".concat(index));
    number_of_negative_contours_label.innerText = " # of linear contours: ";
    let number_of_negative_contours_input = document.createElement("input");
    number_of_negative_contours_input.setAttribute("type", "number");
    number_of_negative_contours_input.setAttribute("min", "10");
    number_of_negative_contours_input.setAttribute("max", "60");
    number_of_negative_contours_input.setAttribute("value", "30");
    number_of_negative_contours_input.setAttribute("id", "number_of_negative_contours-".concat(index));
    /**
     * A button to update the contour plot with the new number of linear contour levels
     */
    let update_contour_button_linear_negative = document.createElement("button");
    update_contour_button_linear_negative.innerText = "Recalculate";
    update_contour_button_linear_negative.onclick = function () { update_linear_scale(index, 1); };
    update_contour_button_linear_negative.setAttribute("title", "Update the contour plot with the new number of linear contour levels. This process might be slow.");
    update_contour_button_linear_negative.style.marginLeft = "1em";
    update_contour_button_linear_negative.style.marginRight = "1em";
    new_spectrum_div.appendChild(number_of_negative_contours_label);
    new_spectrum_div.appendChild(number_of_negative_contours_input);
    new_spectrum_div.appendChild(update_contour_button_linear_negative);


    /**
     * Add a new line and a slider for the contour level
     * Add a event listener to update the contour level
     */
    let contour_slider_negative = document.createElement("input");
    contour_slider_negative.setAttribute("type", "range");
    contour_slider_negative.setAttribute("id", "contour-slider_negative-".concat(index));
    contour_slider_negative.setAttribute("min", "1");
    contour_slider_negative.setAttribute("max", hsqc_spectra[index].negative_levels.length.toString());
    contour_slider_negative.style.width = "10%";
    contour_slider_negative.addEventListener("input", (e) => { update_contour_slider(e, index, 'negative'); });


    /**
     * A span element with the current contour level, whose ID is "contour_level-".concat(index)
     */
    let contour_level_span_negative = document.createElement("span");
    contour_level_span_negative.setAttribute("id", "contour_level_negative-".concat(index));
    contour_level_span_negative.classList.add("information");

    if (total_number_of_experimental_spectra <= 4 || b_collapsed) {
        contour_slider_negative.setAttribute("value", "1");
        contour_level_span_negative.innerText = new_spectrum.negative_levels[0].toExponential(4);
    }
    else {
        contour_slider_negative.setAttribute("value", (hsqc_spectra[index].negative_levels.length).toString());
        contour_level_span_negative.innerText = new_spectrum.negative_levels[hsqc_spectra[index].negative_levels.length - 1].toExponential(4);
    }

    new_spectrum_div.appendChild(contour_slider_negative);
    new_spectrum_div.appendChild(contour_level_span_negative);

    /**
     * Add some spaces
     */
    new_spectrum_div.appendChild(document.createTextNode("  "));

    /**
     * A color picker element with the color of the contour plot, whose ID is "contour_color-".concat(index)
     * Set the color of the picker to the color of the spectrum
     * Also add an event listener to update the color of the contour plot
     */
    let contour_color_label_negative = document.createElement("label");
    contour_color_label_negative.setAttribute("for", "contour_color_negative-".concat(index));
    contour_color_label_negative.innerText = "Color: ";
    let contour_color_input_negative = document.createElement("input");
    contour_color_input_negative.setAttribute("type", "color");
    contour_color_input_negative.setAttribute("value", new_spectrum.spectrum_color_negative);
    contour_color_input_negative.setAttribute("id", "contour_color_negative-".concat(index));
    contour_color_input_negative.addEventListener("change", (e) => { update_contour_color(e, index, 1); });
    let contour_color_control_negative = document.createElement("span");
    contour_color_control_negative.classList.add("windows-contour-color-control");
    contour_color_control_negative.append(contour_color_label_negative, contour_color_input_negative);
    new_spectrum_div.appendChild(contour_color_control_negative);

    /**
     * For experimental spectra:
     * Add a h5 element to hold the title of "Reconstructed spectrum"
     * Add a ol element to hold reconstructed spectrum
     */
    if (new_spectrum.spectrum_origin < 0 || new_spectrum.spectrum_origin >= 10000) {
        let reconstructed_spectrum_h5 = document.createElement("h5");
        reconstructed_spectrum_h5.innerText = "Reconstructed spectrum";
        new_spectrum_div.appendChild(reconstructed_spectrum_h5);
        let reconstructed_spectrum_ol = document.createElement("ol");
        reconstructed_spectrum_ol.setAttribute("id", "reconstructed_spectrum_ol-".concat(index));
        new_spectrum_div.appendChild(reconstructed_spectrum_ol);
    }

    new_spectrum_div_list.appendChild(new_spectrum_div);

    /**
     * Add the new spectrum div to the list of spectra if it is from experimental data
    */
    if (hsqc_spectra[index].spectrum_origin < 0 || hsqc_spectra[index].spectrum_origin >= 10000) {
        let list_ol = document.getElementById("spectra_list_ol");
        let inserted = false;
        let children = list_ol.children;
        for (let i = 0; i < children.length; i++) {
            let child_id = children[i].id;
            if (child_id && child_id.startsWith("spectrum-")) {
                let child_idx = parseInt(child_id.split("-")[1]);
                if (child_idx > index) {
                    list_ol.insertBefore(new_spectrum_div_list, children[i]);
                    inserted = true;
                    break;
                }
            }
        }
        if (!inserted) {
            list_ol.appendChild(new_spectrum_div_list);
        }
    }
    /**
     * If the spectrum is reconstructed, add the new spectrum div to the reconstructed spectrum list
     */
    else {
        let recon_ol = document.getElementById("reconstructed_spectrum_ol-".concat(hsqc_spectra[index].spectrum_origin));
        if (recon_ol) {
            recon_ol.appendChild(new_spectrum_div_list);
        } else {
            let list_ol = document.getElementById("spectra_list_ol");
            if (list_ol) list_ol.appendChild(new_spectrum_div_list);
        }
    }

    if (new_spectrum.spectrum_origin === -1 || new_spectrum.spectrum_origin === -2 || new_spectrum.spectrum_origin >= 10000) {
        total_number_of_experimental_spectra += 1;
        /**
         * If we have 2 or more experimental spectra, we enable the run_Voigt_fitter button
         */
        if (total_number_of_experimental_spectra >= 2) {
            document.getElementById("button_run_pseudo3d_gaussian").disabled = false;
            document.getElementById("button_run_pseudo3d_voigt").disabled = false;
        }

        /**
         * For experimental spectrum, switch default to show cross section
         * Only call for uncollapsed spectra to prevent UI freezing on large pseudo3D datasets
         */
        if (!b_collapsed) {
            show_cross_section();
        }
    }
    if (!pending_pseudo3d_uncalculated_spectra || pending_pseudo3d_uncalculated_spectra.length === 0) {
        update_all_minimized_spectra_display();
    }
}

my_contour_worker.onmessage = (e) => {

    if (typeof e.data.message !== "undefined") {
        document.getElementById("contour_message").innerText = e.data.message;
        return;
    }
    else if (typeof e.data.remove_spectrum !== "undefined") {
        remove_spectrum(e.data.remove_spectrum);
        return;
    }

    /**
     * If the message is not a message, it is a result from the worker.
     */

    console.log("Message received from worker, spectral type: " + e.data.spectrum_type);

    flush_pending_pseudo3d_spectra();

    if (e.data.spectrum_type === "full" && e.data.spectrum_index > main_plot.levels_length_negative.length) {
        /**
         * This is impossible unless there is a bug in the code
         */
        console.log("Error: spectrum_index is larger than main_plot.levels_length_negative.length");
    }

    /**
     * Type is full and spectrum_index === main_plot.levels_length_negative.length, we are adding spectrum
     */
    else if (e.data.spectrum_type === "full" && e.data.spectrum_index === main_plot.levels_length_negative.length) {

        if (e.data.contour_sign === 0) {
            /**
             * Append data to main_plot
             */
            main_plot.levels_length.push(e.data.levels_length);
            main_plot.polygon_length.push(e.data.polygon_length);
            main_plot.colors.push(hexToRgb(hsqc_spectra[e.data.spectrum_index].spectrum_color));

            /**
             * Default contour level is 0, when total_number_of_experimental_spectra <=5
             */
            if (total_number_of_experimental_spectra <= 4) {
                main_plot.contour_lbs.push(0);
            }
            else {
                /**
                 * Set to highest level to avoid too many contour plots
                 */
                let highest_level = hsqc_spectra[e.data.spectrum_index].levels.length - 1;
                main_plot.contour_lbs.push(highest_level);
            }

            /**
             * Keep track of the start of the points array (Float32Array)
             */
            main_plot.points_start.push(main_plot.points.length);
            main_plot.points = Float32Concat(main_plot.points, new Float32Array(e.data.points));

            main_plot.spectral_information.push({
                n_direct: hsqc_spectra[e.data.spectrum_index].n_direct,
                n_indirect: hsqc_spectra[e.data.spectrum_index].n_indirect,
                x_ppm_start: hsqc_spectra[e.data.spectrum_index].x_ppm_start,
                x_ppm_step: hsqc_spectra[e.data.spectrum_index].x_ppm_step,
                y_ppm_start: hsqc_spectra[e.data.spectrum_index].y_ppm_start,
                y_ppm_step: hsqc_spectra[e.data.spectrum_index].y_ppm_step,
                x_ppm_ref: hsqc_spectra[e.data.spectrum_index].x_ppm_ref,
                y_ppm_ref: hsqc_spectra[e.data.spectrum_index].y_ppm_ref,
            });
            add_to_list(e.data.spectrum_index);
            /**
             * For experimental spectra, we add the index to the end of main_plot.spectral_order array
             */
            if (e.data.spectrum_origin < 0 || e.data.spectrum_origin >= 10000) {
                if (main_plot.spectral_order.indexOf(e.data.spectrum_index) === -1) {
                    main_plot.spectral_order.push(e.data.spectrum_index);
                }
            }
            /**
             * For reconstructed spectra, we first find location of the spectrum_origin in main_plot.spectral_order array
             * Then insert the index of the new spectrum after the location
             */
            else {
                if (main_plot.spectral_order.indexOf(e.data.spectrum_index) === -1) {
                    let index = main_plot.spectral_order.indexOf(e.data.spectrum_origin);
                    if (index !== -1) {
                        main_plot.spectral_order.splice(index + 1, 0, e.data.spectrum_index);
                    } else {
                        main_plot.spectral_order.push(e.data.spectrum_index);
                    }
                }
            }
            main_plot.redraw_contour();
            flush_pending_pseudo3d_spectra();
        }
        else if (e.data.contour_sign === 1) {
            /**
             * Append data to main_plot
             */
            main_plot.levels_length_negative.push(e.data.levels_length);
            main_plot.polygon_length_negative.push(e.data.polygon_length);
            main_plot.colors_negative.push(hexToRgb(hsqc_spectra[e.data.spectrum_index].spectrum_color_negative));

            if (total_number_of_experimental_spectra <= 4) {
                main_plot.contour_lbs_negative.push(0);
            }
            else {
                let highest_level = hsqc_spectra[e.data.spectrum_index].negative_levels.length - 1;
                main_plot.contour_lbs_negative.push(highest_level);
            }

            /**
             * Keep track of the start of the points array (Float32Array)
             */
            main_plot.points_start_negative.push(main_plot.points.length);
            main_plot.points = Float32Concat(main_plot.points, new Float32Array(e.data.points));

            /**
             * IMPORTANT: We always calculate positive contour first, then negative contour.
             * So no need to update spectral_information array again
             */
            main_plot.redraw_contour();

            flush_pending_pseudo3d_spectra();
        }
    }

    /**
     * Type is full and  hsqc_spectra.length === main_plot.levels_length.length
     * We are updating an existing overlay to the main plot
     * IMPORTANT: if might be a recalculated spectrum, so we need to update the spectral_information array
     * it can also be a recalculation of the contour of the same spectrum, which doesn't change the spectral_information array
     */
    else if (e.data.spectrum_type === "full" && e.data.spectrum_index < main_plot.levels_length.length) {
        let new_points = new Float32Array();

        /**
         * If contour_sign is 0, 
         * we keep the first main_plot.points[ main_plot.points_start[e.data.spectrum_index]]
         * we replace main_plot.points[ main_plot.points_start[e.data.spectrum_index]:main_plot.points_start_negative[e.data.spectrum_index]]
         * with new points data
         */
        if (e.data.contour_sign === 0) {
            new_points = main_plot.points.slice(0, main_plot.points_start[e.data.spectrum_index]);
            new_points = Float32Concat(new_points, new Float32Array(e.data.points));
            new_points = Float32Concat(new_points, main_plot.points.slice(main_plot.points_start_negative[e.data.spectrum_index]));
            /**
             * After calculate the length change, we update the points_start array from index+1 to the end and points_start_negative array from index to the end
             */
            let length_change = e.data.points.length - (main_plot.points_start_negative[e.data.spectrum_index] - main_plot.points_start[e.data.spectrum_index]);
            main_plot.points_start_negative[e.data.spectrum_index] += length_change;
            for (let i = e.data.spectrum_index + 1; i < main_plot.points_start.length; i++) {
                main_plot.points_start[i] += length_change;
                main_plot.points_start_negative[i] += length_change;
            }
        }
        /**
         * if contour_sign is 1,
         * we keep the first main_plot.points[ main_plot.points_start_negative[e.data.spectrum_index]]
         * we replace main_plot.points[ main_plot.points_start_negative[e.data.spectrum_index]:main_plot.points_start[e.data.spectrum_index+1]]
         */
        else if (e.data.contour_sign === 1) {
            new_points = Float32Concat(new_points, main_plot.points.slice(0, main_plot.points_start_negative[e.data.spectrum_index]));
            new_points = Float32Concat(new_points, new Float32Array(e.data.points));
            if (e.data.spectrum_index + 1 < main_plot.points_start.length) {
                new_points = Float32Concat(new_points, main_plot.points.slice(main_plot.points_start[e.data.spectrum_index + 1]));
            }
            /**
             * After calculate the length change, we update the points_start array from index+1 to the end and points_start_negative array from index to the end
             */
            let length_change = 0;
            if (e.data.spectrum_index + 1 < main_plot.points_start.length) {
                length_change = e.data.points.length - (main_plot.points_start[e.data.spectrum_index + 1] - main_plot.points_start_negative[e.data.spectrum_index]);
            }
            else {
                length_change = e.data.points.length - (main_plot.points.length - main_plot.points_start_negative[e.data.spectrum_index]);
            }
            for (let i = e.data.spectrum_index + 1; i < main_plot.points_start.length; i++) {
                main_plot.points_start[i] += length_change;
                main_plot.points_start_negative[i] += length_change;
            }
        }

        main_plot.points = new_points;

        /**
         * Step 2, update the levels_length array and polygon_length array
         */
        if (e.data.contour_sign === 0) {
            main_plot.levels_length[e.data.spectrum_index] = e.data.levels_length;
            main_plot.polygon_length[e.data.spectrum_index] = e.data.polygon_length;
        }
        else if (e.data.contour_sign === 1) {
            main_plot.levels_length_negative[e.data.spectrum_index] = e.data.levels_length;
            main_plot.polygon_length_negative[e.data.spectrum_index] = e.data.polygon_length;
            if (hsqc_spectra[e.data.spectrum_index]) {
                hsqc_spectra[e.data.spectrum_index].contour_calculated = true;
            }
            let msg = document.getElementById("contour_message");
            if (msg && msg.innerText.indexOf("spectrum " + e.data.spectrum_index) !== -1) {
                msg.innerText = "";
            }
            flush_pending_pseudo3d_spectra();
        }

        /**
         * Reprocess may change the spectral information, so we update the spectral_information array
         * so that we can redraw the contour plot correctly
         */
        main_plot.spectral_information[e.data.spectrum_index] = {
            n_direct: hsqc_spectra[e.data.spectrum_index].n_direct,
            n_indirect: hsqc_spectra[e.data.spectrum_index].n_indirect,
            x_ppm_start: hsqc_spectra[e.data.spectrum_index].x_ppm_start,
            x_ppm_step: hsqc_spectra[e.data.spectrum_index].x_ppm_step,
            y_ppm_start: hsqc_spectra[e.data.spectrum_index].y_ppm_start,
            y_ppm_step: hsqc_spectra[e.data.spectrum_index].y_ppm_step,
            x_ppm_ref: hsqc_spectra[e.data.spectrum_index].x_ppm_ref,
            y_ppm_ref: hsqc_spectra[e.data.spectrum_index].y_ppm_ref,
        };

        /**
         * Step 3, update the contour plot
         */
        main_plot.redraw_contour();
    }
    /**
    * Type is partial, we are updating the contour plot with a new level (at the beginning of the levels array)
    */
    else if (e.data.spectrum_type === "partial") {

        let index = e.data.spectrum_index;
        let new_points = new Float32Array();

        if (e.data.contour_sign === 0) {
            if (index > 0) {
                new_points = main_plot.points.slice(0, main_plot.points_start[index]);
            }
            /**
            * For positive contour, we then add the new points 
            * and then add the rest of the points from main_plot.points_start[index]
            */
            new_points = Float32Concat(new_points, new Float32Array(e.data.points));
            new_points = Float32Concat(new_points, main_plot.points.slice(main_plot.points_start[index]));
            let length_change = e.data.points.length;
            main_plot.points_start_negative[index] += length_change;
            for (let i = index + 1; i < main_plot.points_start.length; i++) {
                main_plot.points_start[i] += length_change;
                main_plot.points_start_negative[i] += length_change;
            }
        }
        else if (e.data.contour_sign === 1) {
            new_points = main_plot.points.slice(0, main_plot.points_start_negative[index]);
            /**
             * Copy main_plot.points upto main_plot.points_start_negative[0] to new_points
             */
            new_points = Float32Concat(new_points, new Float32Array(e.data.points));
            new_points = Float32Concat(new_points, main_plot.points.slice(main_plot.points_start_negative[index]));
            let length_change = e.data.points.length;
            for (let i = index + 1; i < main_plot.points_start.length; i++) {
                main_plot.points_start[i] += length_change;
                main_plot.points_start_negative[i] += length_change;
            }
        }
        main_plot.points = new_points;


        if (e.data.contour_sign === 0) {
            /**
             * Step 2, concat the new polygon_length and current polygon_length 
             * Before that, add e.data.polygon_length[last_element] to each element of main_plot.polygon_length
             */
            let polygon_shift = e.data.polygon_length[e.data.polygon_length.length - 1];
            for (let i = 0; i < main_plot.polygon_length[index].length; i++) {
                main_plot.polygon_length[index][i] += polygon_shift;
            }
            main_plot.polygon_length[index] = e.data.polygon_length.concat(main_plot.polygon_length[index]);

            /**
             * Step 3, concat the new levels_length and current levels_length
             * Before that, add e.data.levels_length[last_element] to each element of mainplot.levels_length
             */
            let levels_shift = e.data.levels_length[e.data.levels_length.length - 1];
            for (let i = 0; i < main_plot.levels_length[index].length; i++) {
                main_plot.levels_length[index][i] += levels_shift;
            }
            main_plot.levels_length[index] = e.data.levels_length.concat(main_plot.levels_length[index]);
        }
        else {
            /**
             * Step 2, concat the new polygon_length and current polygon_length 
             * Before that, add e.data.polygon_length[last_element] to each element of main_plot.polygon_length
             */
            let polygon_shift = e.data.polygon_length[e.data.polygon_length.length - 1];
            for (let i = 0; i < main_plot.polygon_length_negative[index].length; i++) {
                main_plot.polygon_length_negative[index][i] += polygon_shift;
            }
            main_plot.polygon_length_negative[index] = e.data.polygon_length.concat(main_plot.polygon_length_negative[index]);

            /**
             * Step 3, concat the new levels_length and current levels_length
             * Before that, add e.data.levels_length[last_element] to each element of mainplot.levels_length
             */
            let levels_shift = e.data.levels_length[e.data.levels_length.length - 1];
            for (let i = 0; i < main_plot.levels_length_negative[index].length; i++) {
                main_plot.levels_length_negative[index][i] += levels_shift;
            }
            main_plot.levels_length_negative[index] = e.data.levels_length.concat(main_plot.levels_length_negative[index]);
        }
        main_plot.redraw_contour();
    }



    document.getElementById("contour_message").innerText = "";
};

/**
 * This function should be called only once when the first spectrum is loaded
 * to initialize the big plot
 * @param {obj} input an spectrum object. 
 */
function init_plot(input) {

    if (b_plot_initialized) {
        return;
    }
    b_plot_initialized = true;

    /**
     * main_plot need to know the size of the plot with ID visualization
     */
    let current_width = document.getElementById("visualization").style.width;
    let current_height = document.getElementById("visualization").style.height;

    /**
     * Remove px from the width and height
     */
    current_width = current_width.substring(0, current_width.length - 2);
    current_height = current_height.substring(0, current_height.length - 2);

    input.PointData = [];
    input.WIDTH = current_width;
    input.HEIGHT = current_height;
    input.MARGINS = { top: plot_margin_top, right: plot_margin_right, bottom: plot_margin_bottom, left: plot_margin_left };
    input.drawto = "#visualization";
    input.drawto_legend = "#legend";
    input.drawto_peak = "#peaklist";
    input.drawto_contour = "canvas1"; //webgl background as contour plot
    input.fontsize = 24;
    input.spectra = hsqc_spectra;
    input.tooldiv = tooldiv;
    input.current_reprocess_spectrum_index = current_reprocess_spectrum_index;

    /**
     * Check whether checkbox Horizontal_cross_section and Vertical_cross_section are checked
     */
    input.horizontal = false;
    input.vertical = false;

    /**
     * When initializing the plot, we also initialize the BroadcastChannel
     */
    inter_window_channel = new BroadcastChannel('plot_ppm_region');
    /**
     * Listen to channel message from other windows
     */
    inter_window_channel.onmessage = (event) => {
        /**
         * Get plot_group number (from 1 to 10)
         */
        let peak_group = document.getElementById("plot_group").value;

        if (event.data.type === '2d_zoom' && event.data.peak_group === peak_group) {
            if (main_plot !== null) {
                main_plot.zoom_to(event.data.xscale, event.data.yscale);
            }
        }

        else if (event.data.type === '1d_zoom' && event.data.peak_group === peak_group) {
            if (main_plot !== null) {
                let y_scale = main_plot.yscale;
                let x_scale = [event.data.xscale[1], event.data.xscale[0]];
                main_plot.zoom_to(x_scale, y_scale);
            }
        }

        else if (event.data.type === 'cross_line' && event.data.peak_group === peak_group) {
            if (main_plot !== null) {
                main_plot.show_cross_section(event.data.x_ppm, event.data.y_ppm);
            }
        }
    }
    input.inter_window_channel = inter_window_channel;

    input.xlabel = typeof input.get_x_axis_label === "function" ? input.get_x_axis_label() : (input.nucleus_direct ? `${input.nucleus_direct} (ppm)` : (input.xlabel || "Chemical Shift (ppm)"));
    input.ylabel = typeof input.get_y_axis_label === "function" ? input.get_y_axis_label() : (input.nucleus_indirect ? `${input.nucleus_indirect} (ppm)` : (input.ylabel || "Chemical Shift (ppm)"));

    main_plot = new plotit(input);
    main_plot.draw();
    update_plot_axis_labels(0);



    /**
     * INitialize the contour plot with empty data
     */
    main_plot.polygon_length = [];
    main_plot.polygon_length_negative = [];
    main_plot.levels_length = [];
    main_plot.levels_length_negative = [];
    main_plot.colors = [];
    main_plot.colors_negative = [];
    main_plot.contour_lbs = [];
    main_plot.contour_lbs_negative = [];
    main_plot.spectral_information = [];
    main_plot.spectral_order = [];
    main_plot.points_start = [];
    main_plot.points_start_negative = [];
    main_plot.points = new Float32Array();

    const showMatchedAssignments = document.getElementById("show_matched_assignments");
    main_plot.show_matched_assignments = showMatchedAssignments.checked;
    showMatchedAssignments.addEventListener('change', function () {
        main_plot.show_matched_assignments = this.checked;
        main_plot.draw_assignment_overlay();
    });

    /**
     * Event listeners for peak marker colors, size and thickness
     */
    document.getElementById("peak_color").addEventListener('change', function () {
        main_plot.peak_color = this.value;
        main_plot.redraw_peaks();
    });

    document.getElementById("assigned_peak_color").addEventListener('change', function () {
        main_plot.assigned_peak_color = this.value;
        main_plot.redraw_peaks();
    });

    document.getElementById("peak_size").addEventListener('change', function () {
        main_plot.peak_size = parseInt(this.value);
        main_plot.redraw_peaks();
    });

    document.getElementById("peak_thickness").addEventListener('change', function () {
        main_plot.peak_thickness = parseInt(this.value);
        main_plot.redraw_peaks();
    });

    document.getElementById("filled_peaks").addEventListener('change', function (e) {
        main_plot.filled_peaks = e.target.checked;
        main_plot.redraw_peaks();
    });

    document.getElementById("peak_colormap").addEventListener('change', function (e) {
        main_plot.peak_color_flag = e.target.value;
        let index = e.target.selectedIndex;
        if (index > 0) { main_plot.peak_color_flag_limit = color_map_limit[index - 1]; } //index 0 is solid, not in the list
        main_plot.redraw_peaks();
    });

};

function update_automatic_pc_button_status(index) {
    const btn = document.getElementById("automatic_pc");
    if (!btn) return;

    let disabled = true;
    if (hsqc_spectra[index] && hsqc_spectra[index].raw_data_ri && hsqc_spectra[index].raw_data_ri.length > 0) {
        if (main_plot && main_plot.b_show_projection) {
            const is_from_fid = hsqc_spectra[index].spectrum_origin === -2 || hsqc_spectra[index].fid_process_parameters;
            const not_reprocessing = current_reprocess_spectrum_index === -1;
            if (is_from_fid && not_reprocessing) {
                disabled = false;
            }
        } else {
            disabled = false;
        }
    }
    btn.disabled = disabled;
}

function show_cross_section() {
    main_plot.b_show_cross_section = true;
    main_plot.b_show_projection = false;
    /**
     * If current spectrum has imaginary part, we will enable automatic phase correction
     */
    const index = main_plot.current_spectral_index;
    update_automatic_pc_button_status(index);
    if (hsqc_spectra[index] && hsqc_spectra[index].raw_data_ri && hsqc_spectra[index].raw_data_ri.length > 0) {
        /**
         * If there is only one spectrum, we will also enable apply phase correction,
         * because we allow manual phase correction in this case.
         */
        if (hsqc_spectra.length === 1) {
            document.getElementById("button_apply_ps").disabled = false;
        }
    }
    main_plot.show_cross_section();
}

function show_projection() {
    main_plot.b_show_cross_section = false;
    main_plot.b_show_projection = true;
    const index = main_plot.current_spectral_index;
    update_automatic_pc_button_status(index);
    document.getElementById("button_apply_ps").disabled = true;
    main_plot.show_projection();
}



function resetzoom() {

    /**
     * this.xscale = [input.x_ppm_start, input.x_ppm_start + input.x_ppm_step * input.n_direct];
     * this.yscale = [input.y_ppm_start, input.y_ppm_start + input.y_ppm_step * input.n_indirect];
     */

    /**
     * Loop through all the spectra to get 
     * max of x_ppm_start and min of x_ppm_end (x_ppm_start + x_ppm_step * n_direct)
     * max of y_ppm_start and min of y_ppm_end (y_ppm_start + y_ppm_step * n_indirect)
     */
    let x_ppm_start = -1000.0;
    let x_ppm_end = 1000.0;
    let y_ppm_start = -1000.0;
    let y_ppm_end = 1000.0;

    for (let i = 0; i < hsqc_spectra.length; i++) {
        if (hsqc_spectra[i].x_ppm_start + hsqc_spectra[i].x_ppm_ref > x_ppm_start) {
            x_ppm_start = hsqc_spectra[i].x_ppm_start + + hsqc_spectra[i].x_ppm_ref;
        }
        if (hsqc_spectra[i].x_ppm_start + hsqc_spectra[i].x_ppm_ref + hsqc_spectra[i].x_ppm_step * hsqc_spectra[i].n_direct < x_ppm_end) {
            x_ppm_end = hsqc_spectra[i].x_ppm_start + hsqc_spectra[i].x_ppm_step * hsqc_spectra[i].n_direct + hsqc_spectra[i].x_ppm_ref;
        }
        if (hsqc_spectra[i].y_ppm_start + hsqc_spectra[i].y_ppm_ref > y_ppm_start) {
            y_ppm_start = hsqc_spectra[i].y_ppm_start + hsqc_spectra[i].y_ppm_ref;
        }
        if (hsqc_spectra[i].y_ppm_start + hsqc_spectra[i].y_ppm_step * hsqc_spectra[i].n_indirect + hsqc_spectra[i].y_ppm_ref < y_ppm_end) {
            y_ppm_end = hsqc_spectra[i].y_ppm_start + hsqc_spectra[i].y_ppm_step * hsqc_spectra[i].n_indirect + hsqc_spectra[i].y_ppm_ref;
        }
    }

    main_plot.resetzoom([x_ppm_start, x_ppm_end], [y_ppm_start, y_ppm_end]);
}

function popzoom() {
    main_plot.popzoom();
}

function zoomout() {
    main_plot.zoomout();
}

function toggle_contour() {
    main_plot.toggle_contour();
}

function toggle_peak() {
    main_plot.toggle_peak();
}

/**
 * Event listener for onblur event of ref1 and ref2 input fields
 */
function adjust_ref(index, flag) {

    if (flag === 0) {
        let new_ref = parseFloat(document.getElementById("ref1".concat("-").concat(index)).value);

        hsqc_spectra[index].update_x_ppm_ref(new_ref);
        /**
         * spectral_information is required to redraw the contour plot by myplot_webgl.js
         */
        main_plot.spectral_information[index].x_ppm_ref = new_ref;
        if (index === 0) main_plot.x_ppm_ref = new_ref;
    }
    else if (flag === 1) {
        let new_ref = parseFloat(document.getElementById("ref2".concat("-").concat(index)).value);

        hsqc_spectra[index].update_y_ppm_ref(new_ref);
        main_plot.spectral_information[index].y_ppm_ref = new_ref;
        if (index === 0) main_plot.y_ppm_ref = new_ref;
    }
    /**
     * Redraw the contour plot
     */
    main_plot.redraw_contour();
    /**
     * Update the cross section with the new reference
     */
    main_plot.update_cross_section(index, flag);
    /**
     * Redraw the peak list. Need to call draw_peaks() to update the peak list because the reference has changed
     */
    main_plot.draw_peaks();
}


/**
 * Event listener for button reduce_contour
 */
function reduce_contour(index, flag) {

    /**
    * Setup the spectrum_information object to be sent to the worker
    */
    let spectrum_information = {
        n_direct: hsqc_spectra[index].n_direct,
        n_indirect: hsqc_spectra[index].n_indirect,
        spectrum_type: "partial",
        spectrum_index: index,
        spectrum_origin: hsqc_spectra[index].spectrum_origin,
        contour_sign: flag
    };

    if (flag == 0) {
        /**
         * Get current lowest level from input field contour0
         * and current scale from input field logarithmic_scale
         */
        let current_level = parseFloat(document.getElementById('contour0-' + index.toFixed(0)).value);
        let scale = parseFloat(document.getElementById('logarithmic_scale-' + index.toFixed(0)).value);

        /**
         * Reduce the level by scale
         */
        current_level /= scale;

        /**
         * Update the input field contour0
         */
        document.getElementById('contour0-' + index.toFixed(0)).value = current_level;

        /**
         * Update hsqc_spectrum.levels (add the new level to the beginning of the array)
         */
        hsqc_spectra[index].levels.unshift(current_level);

        spectrum_information.levels = [current_level];

        /**
         * Update slider.
         */
        document.getElementById("contour-slider-".concat(index)).max = hsqc_spectra[index].levels.length;
        document.getElementById("contour-slider-".concat(index)).value = 1;
        document.getElementById("contour_level-".concat(index)).innerText = hsqc_spectra[index].levels[0].toExponential(4);
        if (main_plot && main_plot.contour_lbs) main_plot.contour_lbs[index] = 0;
        refresh_contour_colormap_bounds_if_active(index);
    }
    else if (flag == 1) {
        /**
         * Get current lowest level from input field contour0_negative
         *  and current scale from input field logarithmic_scale_negative
         */
        let current_level = parseFloat(document.getElementById('contour0_negative-' + index.toFixed(0)).value);
        let scale = parseFloat(document.getElementById('logarithmic_scale_negative-' + index.toFixed(0)).value);

        /**
         * Reduce the level by scale
         */
        current_level /= scale;

        /**
         * Update the input field contour0_negative
         */
        document.getElementById('contour0_negative-' + index.toFixed(0)).value = current_level;

        /**
         * Update hsqc_spectrum.levels (add the new level to the beginning of the array)
         */
        hsqc_spectra[index].negative_levels.unshift(current_level);

        spectrum_information.levels = [current_level];

        /**
         * Update slider.
         */
        document.getElementById("contour-slider_negative-".concat(index)).max = hsqc_spectra[index].negative_levels.length;
        document.getElementById("contour-slider_negative-".concat(index)).value = 1;
        document.getElementById("contour_level_negative-".concat(index)).innerText = hsqc_spectra[index].negative_levels[0].toExponential(4);
    }

    my_contour_worker.postMessage({ response_value: hsqc_spectra[index].raw_data, spectrum: spectrum_information });

}

/**
 * Called on button to update logarithmic scale contour
 */
function update_contour0_or_logarithmic_scale(index, flag) {

    let hsqc_spectrum = hsqc_spectra[index];

    let spectrum_information = {
        n_direct: hsqc_spectrum.n_direct,
        n_indirect: hsqc_spectrum.n_indirect,
        spectrum_type: "full",
        spectrum_index: index,
        spectrum_origin: hsqc_spectrum.spectrum_origin,
        contour_sign: flag,
    };

    if (flag == 0) {
        let current_level = parseFloat(document.getElementById('contour0-' + index.toFixed(0)).value);
        let scale = parseFloat(document.getElementById('logarithmic_scale-' + index.toFixed(0)).value);

        /**
         * Recalculate the hsqc_spectrum.levels
         */
        hsqc_spectrum.levels[0] = current_level;
        for (let i = 1; i < 40; i++) {
            hsqc_spectrum.levels[i] = hsqc_spectrum.levels[i - 1] * scale;
            if (hsqc_spectrum.levels[i] > hsqc_spectrum.spectral_max) {
                hsqc_spectrum.levels = hsqc_spectrum.levels.slice(0, i + 1);
                break;
            }
        }
        hsqc_spectra[index].positive_contour_type = "logarithmic";
        /**
         * Enable reduce_contour button
         */
        document.getElementById("reduce_contour-".concat(index)).disabled = false;

        spectrum_information.levels = hsqc_spectrum.levels;

        /**
         * Update slider.
         */
        document.getElementById("contour-slider-".concat(index)).max = hsqc_spectrum.levels.length;
        document.getElementById("contour-slider-".concat(index)).value = 1;
        document.getElementById("contour_level-".concat(index)).innerText = hsqc_spectrum.levels[0].toExponential(4);
        if (main_plot && main_plot.contour_lbs) main_plot.contour_lbs[index] = 0;
        refresh_contour_colormap_bounds_if_active(index);
    }
    else if (flag == 1) {
        let current_level = parseFloat(document.getElementById('contour0_negative-' + index.toFixed(0)).value);
        let scale = parseFloat(document.getElementById('logarithmic_scale_negative-' + index.toFixed(0)).value);

        /**
         * Recalculate the hsqc_spectrum.levels
         */
        hsqc_spectrum.negative_levels[0] = current_level;
        for (let i = 1; i < 40; i++) {
            hsqc_spectrum.negative_levels[i] = hsqc_spectrum.negative_levels[i - 1] * scale;
            if (hsqc_spectrum.negative_levels[i] < hsqc_spectrum.spectral_min) {
                hsqc_spectrum.negative_levels = hsqc_spectrum.negative_levels.slice(0, i + 1);
                break;
            }
        }
        hsqc_spectra[index].negative_contour_type = "logarithmic";
        /**
         * Enable reduce_contour button
         */
        document.getElementById("reduce_contour_negative-".concat(index)).disabled = false;

        /**
         * Update slider.
         */
        document.getElementById("contour-slider_negative-".concat(index)).max = hsqc_spectrum.negative_levels.length;
        document.getElementById("contour-slider_negative-".concat(index)).value = 1;
        document.getElementById("contour_level_negative-".concat(index)).innerText = hsqc_spectrum.negative_levels[0].toExponential(4);

        spectrum_information.levels = hsqc_spectrum.negative_levels;
    }


    my_contour_worker.postMessage({ response_value: hsqc_spectrum.raw_data, spectrum: spectrum_information });

}


/**
 * Called on button to update linear scale contour
 * @param {int} index index of the spectrum
 * @param {int} flag 0 for positive contour, 1 for negative contour
 */
function update_linear_scale(index, flag) {

    let hsqc_spectrum = hsqc_spectra[index];

    let spectrum_information = {
        n_direct: hsqc_spectrum.n_direct,
        n_indirect: hsqc_spectrum.n_indirect,
        spectrum_type: "full",
        spectrum_index: index,
        spectrum_origin: hsqc_spectrum.spectrum_origin,
        contour_sign: flag,
    };

    /**
     * Recalculate the hsqc_spectrum.levels
     * levels[0] = hsqc_spectrum.spectral_max/number_of_contours
     * levels[1] = 2*levels[0]
     * levels[2] = 3*levels[0]
     */
    if (flag == 0) {
        let number_of_contours = parseInt(document.getElementById('number_of_contours-'.concat(index)).value);

        hsqc_spectrum.levels = [];
        hsqc_spectrum.levels.push(hsqc_spectrum.spectral_max / number_of_contours);
        for (let i = 1; i < number_of_contours; i++) {
            hsqc_spectrum.levels.push((i + 1) * hsqc_spectrum.levels[0]);
        }
        hsqc_spectra[index].positive_contour_type = "linear";
        /**
         * Disable reduce_contour button
         */
        document.getElementById("reduce_contour-".concat(index)).disabled = true;

        spectrum_information.levels = hsqc_spectrum.levels;

        /**
         * Update slider.
         */
        document.getElementById("contour-slider-".concat(index)).max = hsqc_spectrum.levels.length;
        document.getElementById("contour-slider-".concat(index)).value = 1;
        document.getElementById("contour_level-".concat(index)).innerText = hsqc_spectrum.levels[0].toExponential(4);
        if (main_plot && main_plot.contour_lbs) main_plot.contour_lbs[index] = 0;
        refresh_contour_colormap_bounds_if_active(index);
    }
    else if (flag == 1) {
        let number_of_contours = parseInt(document.getElementById('number_of_negative_contours-'.concat(index)).value);

        hsqc_spectrum.negative_levels = [];
        hsqc_spectrum.negative_levels.push(hsqc_spectrum.spectral_min / number_of_contours);
        for (let i = 1; i < number_of_contours; i++) {
            hsqc_spectrum.negative_levels.push((i + 1) * hsqc_spectrum.negative_levels[0]);
        }
        hsqc_spectra[index].negative_contour_type = "linear";
        /**
         * Disable reduce_contour button
         */
        document.getElementById("reduce_contour_negative-".concat(index)).disabled = true;

        spectrum_information.levels = hsqc_spectrum.negative_levels;

        /**
         * Update slider.
         */
        document.getElementById("contour-slider_negative-".concat(index)).max = hsqc_spectrum.negative_levels.length;
        document.getElementById("contour-slider_negative-".concat(index)).value = 1;
        document.getElementById("contour_level_negative-".concat(index)).innerText = hsqc_spectrum.negative_levels[0].toExponential(4);
    }

    my_contour_worker.postMessage({ response_value: hsqc_spectrum.raw_data, spectrum: spectrum_information });
};

/**
 * Event listener for slider contour-slider
 */
function update_contour_slider(e, index, flag) {

    /**
     * Get new level from the slider value
     */
    let level = parseInt(e.target.value);

    if (flag === 'positive') {
        /**
         * Update text of corresponding contour_level
         */
        document.getElementById("contour_level-".concat(index)).innerText = hsqc_spectra[index].levels[level - 1].toExponential(4);

        /**
         * Update the current lowest shown level in main_plot
         */
        main_plot.contour_lbs[index] = level - 1;
        refresh_contour_colormap_bounds_if_active(index);

        /**
         * Update peaks only if current index is the same as current spectrum index of peaks
         * and current spectrum has picked peaks and is visible
         */
        if (current_spectrum_index_of_peaks === index) {
            let level = hsqc_spectra[index].levels[main_plot.contour_lbs[index]];
            main_plot.set_peak_level(level);
            main_plot.redraw_peaks();
        }

    }
    else if (flag === 'negative') {
        /**
         * Update text of corresponding contour_level
         */
        document.getElementById("contour_level_negative-".concat(index)).innerText = hsqc_spectra[index].levels[level - 1].toExponential(4);

        /**
         * Update the current lowest shown level in main_plot
         */
        main_plot.contour_lbs_negative[index] = level - 1;
        /**
         * Update peaks only if current index is the same as current spectrum index of peaks
         * and current spectrum has picked peaks and is visible
         */
        if (current_spectrum_index_of_peaks === index) {
            let level_negative = hsqc_spectra[index].negative_levels[main_plot.contour_lbs_negative[index]];
            main_plot.set_peak_level_negative(level_negative);
            main_plot.redraw_peaks();
        }
    }

    main_plot.redraw_contour();

}


/**
 * Event listener for color picker contour_color
 */
function update_contour_color(e, index, flag) {

    let color = e.target.value;

    /**
     * Update the color of the spectrum
    */
    if (flag == 0) {
        hsqc_spectra[index].spectrum_color = color;
        main_plot.colors[index] = hexToRgb(color);
    }
    else if (flag == 1) {
        hsqc_spectra[index].spectrum_color_negative = color;
        main_plot.colors_negative[index] = hexToRgb(color);
    }

    /**
     * Update the color of the contour plot
     */

    main_plot.redraw_contour();
    main_plot.redraw_1d();
}




/**
 * Download spectrum
 *
 */
function download_spectrum(index, flag) {

    let data;
    let filename;

    if (flag === 'original') {
        filename = hsqc_spectra[index].filename;
        /**
         * if filename has no extension, add .ft2
         */
        if (!filename.match(/\.\w+$/)) {
            filename += ".ft2";
        }
        /**
         * If extension is not ft2, replace it with .ft2
         */
        else if (!filename.toLowerCase().endsWith('.ft2')) {
            filename = filename.replace(/\.\w+$/, ".ft2");
        }


        /**
         * generate a blob, which is hsqc_spectra[index].header + hsqc_spectra[index].raw_data
         * case 1: both are real
         */
        if (hsqc_spectra[index].datatype_direct === 1 && hsqc_spectra[index].datatype_indirect === 1) {
            data = Float32Concat(hsqc_spectra[index].header, hsqc_spectra[index].raw_data);
        }
        /**
         * One or two dimension(s) are complex
         */
        else {
            let n_size = hsqc_spectra[index].n_direct * hsqc_spectra[index].n_indirect;
            if (hsqc_spectra[index].datatype_direct === 0 && hsqc_spectra[index].datatype_indirect === 0) {
                n_size *= 4;
            }
            else if (hsqc_spectra[index].datatype_direct === 0 || hsqc_spectra[index].datatype_indirect === 0) {
                n_size *= 2;
            }

            data = new Float32Array(512 + n_size);
            let current_position = 0;
            data.set(hsqc_spectra[index].header, current_position);
            current_position += 512;
            for (let i = 0; i < hsqc_spectra[index].n_indirect; i++) {
                data.set(hsqc_spectra[index].raw_data.subarray(i * hsqc_spectra[index].n_direct, (i + 1) * hsqc_spectra[index].n_direct), current_position);
                current_position += hsqc_spectra[index].n_direct;

                if (hsqc_spectra[index].datatype_direct === 0) {
                    data.set(hsqc_spectra[index].raw_data_ri.subarray(i * hsqc_spectra[index].n_direct, (i + 1) * hsqc_spectra[index].n_direct), current_position);
                    current_position += hsqc_spectra[index].n_direct;
                }
                if (hsqc_spectra[index].datatype_indirect === 0) {
                    data.set(hsqc_spectra[index].raw_data_ir.subarray(i * hsqc_spectra[index].n_direct, (i + 1) * hsqc_spectra[index].n_direct), current_position);
                    current_position += hsqc_spectra[index].n_direct;
                }
                if (hsqc_spectra[index].datatype_direct === 0 && hsqc_spectra[index].datatype_indirect === 0) {
                    data.set(hsqc_spectra[index].raw_data_ii.subarray(i * hsqc_spectra[index].n_direct, (i + 1) * hsqc_spectra[index].n_direct), current_position);
                    current_position += hsqc_spectra[index].n_direct;
                }
            }
        }
    }
    else if (flag === 'diff') {
        /**
         * Replace recon with diff in the filename, if not found, add diff- to the filename at the beginning
         */
        filename = hsqc_spectra[index].filename.replace('recon', 'diff');
        if (filename === hsqc_spectra[index].filename) {
            filename = 'diff-'.concat(hsqc_spectra[index].filename);
        }

        /**
         * Get the original spectrum index
         */
        let spectrum_origin = hsqc_spectra[index].spectrum_origin;
        /**
         * Calcualte difference spectrum, which is hsqc_spectra[index].raw_data - hsqc_spectra[spectrum_origin].raw_data
         */
        let diff_data = new Float32Array(hsqc_spectra[index].raw_data.length);
        for (let i = 0; i < hsqc_spectra[index].raw_data.length; i++) {
            diff_data[i] = hsqc_spectra[index].raw_data[i] - hsqc_spectra[spectrum_origin].raw_data[i];
        }
        /**
         * generate a blob, which is hsqc_spectra[index].header + diff_data
         * First, make a copy of the header and then concatenate with diff_data
         */
        let header = new Float32Array(hsqc_spectra[index].header);
        /**
         * Set datatype to 1, since the difference spectrum is always real
         */
        header[55] = 1.0;
        header[56] = 1.0;
        header[219] = hsqc_spectra[index].n_direct;
        data = Float32Concat(header, diff_data);
    }


    let blob = new Blob([data], { type: 'application/octet-stream' });
    let url = URL.createObjectURL(blob);
    let a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
}

/**
 * Add a new spectrum to the list and update the contour plot. When contour is updated, add_to_list() is called to update the list of spectra
 * in the uses interface
 * @param {*} result_spectra: an array of object of hsqc_spectrum
 * @param {*} b_from_fid: boolean, whether the spectrum is from a fid file
 * @param {*} b_reprocess: boolean, whether this is a new spectrum or a reprocessed spectrum
 * @param {*} pseudo3d_children: array of indices of pseudo 3D children's previous spectrum_index, only valid if b_reprocess is true and b_from_fid is true
 * @returns 
 */
function draw_spectrum(result_spectra, b_from_fid, b_reprocess, pseudo3d_children = []) {

    let spectrum_index;

    if (b_from_fid == false && b_reprocess === false) {
        /**
         * New spectrum from ft2, set its index (current length of the spectral array) and color
         * It is also possible this is a reconstructed spectrum from peak fitting
         */
        spectrum_index = hsqc_spectra.length;
        result_spectra[0].spectrum_index = spectrum_index;
        result_spectra[0].parent = (result_spectra[0].spectrum_origin >= 0) ? result_spectra[0].spectrum_origin : spectrum_index;
        result_spectra[0].pseudo3d_children = [];
        result_spectra[0].spectrum_color = rgbToHex(color_list[(spectrum_index * 2) % color_list.length]);
        result_spectra[0].spectrum_color_negative = rgbToHex(color_list[(spectrum_index * 2 + 1) % color_list.length]);
        hsqc_spectra.push(result_spectra[0]);

        /**
         * If result_spectra[0].spectrum_origin >=0, it means this is a reconstructed spectrum
         * we update the original spectrum's reconstructed_indices
         */
        if (result_spectra[0].spectrum_origin >= 0) {
            hsqc_spectra[result_spectra[0].spectrum_origin].reconstructed_indices.push(spectrum_index);
        }
    }
    else if (b_from_fid === true && b_reprocess === false) {
        /**
         * New spectra from fid, set its index (current length of the spectral array) and color
         * It is possible that there are multiple spectra from a single fid file (pseudo 3D)
         */
        let first_spectrum_index = -1;
        for (let i = 0; i < result_spectra.length; i++) {
            result_spectra[i].spectrum_index = hsqc_spectra.length;
            result_spectra[i].spectrum_color = rgbToHex(color_list[(result_spectra[i].spectrum_index * 2) % color_list.length]);
            result_spectra[i].spectrum_color_negative = rgbToHex(color_list[(result_spectra[i].spectrum_index * 2 + 1) % color_list.length]);

            /**
             * For spectrum from fid, we need to include all FID files and processing parameters in the result_spectra object
             */
            if (i == 0) {
                result_spectra[i].fid_process_parameters = fid_process_parameters;
                first_spectrum_index = result_spectra[i].spectrum_index;
                result_spectra[i].spectrum_origin = -2; //from fid
                result_spectra[i].parent = first_spectrum_index;
                result_spectra[i].pseudo3d_children = [];
            }
            else {
                result_spectra[i].spectrum_origin = 10000 + first_spectrum_index;
                result_spectra[i].parent = first_spectrum_index;
                result_spectra[i].pseudo3d_children = [];
                hsqc_spectra[first_spectrum_index].pseudo3d_children.push(result_spectra[i].spectrum_index);
            }

            hsqc_spectra.push(result_spectra[i]);
        }
    }
    else if (b_reprocess === true) {
        /**
         * Reprocessed spectrum, get its index and update the spectrum. 
         * Also, update the fid_process_parameters
         */
        spectrum_index = result_spectra[0].spectrum_index;
        result_spectra[0].parent = spectrum_index;
        if (!result_spectra[0].pseudo3d_children || result_spectra[0].pseudo3d_children.length === 0) {
            result_spectra[0].pseudo3d_children = Array.isArray(pseudo3d_children) ? pseudo3d_children.slice() : [];
        }
        result_spectra[0].fid_process_parameters = fid_process_parameters;
        result_spectra[0].spectrum_color = rgbToHex(color_list[(spectrum_index * 2) % color_list.length]);
        result_spectra[0].spectrum_color_negative = rgbToHex(color_list[(spectrum_index * 2 + 1) % color_list.length]);
        if (hsqc_spectra[spectrum_index]) {
            if (Array.isArray(hsqc_spectra[spectrum_index].reconstructed_indices) && hsqc_spectra[spectrum_index].reconstructed_indices.length > 0) {
                result_spectra[0].reconstructed_indices = hsqc_spectra[spectrum_index].reconstructed_indices.slice();
            }
            hsqc_spectra[spectrum_index].raw_data = null;
            hsqc_spectra[spectrum_index].raw_data_ri = null;
            hsqc_spectra[spectrum_index].raw_data_ir = null;
            hsqc_spectra[spectrum_index].raw_data_ii = null;
            hsqc_spectra[spectrum_index].header = null;
        }
        hsqc_spectra[spectrum_index] = result_spectra[0];

        /**
         * If the spectrum is the current spectrum of the main plot, clear its cross section plot because it becomes invalid
         */
        if (main_plot.current_spectral_index === spectrum_index) {
            /**
             * clear main_plot.y_cross_section_plot and x_cross_section_plot
             */
            main_plot.y_cross_section_plot.clear();
            main_plot.x_cross_section_plot.clear();
        }

        /**
         * For pseudo-3D, there several cases:
         * 1. Reprocessed all spectra, and previously also processed all spectra,
         *    so pseudo3d_children.length === result_spectra.length-1
         */
        if (result_spectra.length - 1 == pseudo3d_children.length) {
            for (let i = 1; i < result_spectra.length; i++) {
                let new_spectrum_index = pseudo3d_children[i - 1];
                result_spectra[i].spectrum_index = new_spectrum_index;
                result_spectra[i].spectrum_origin = 10000 + spectrum_index;
                result_spectra[i].parent = spectrum_index;
                result_spectra[i].pseudo3d_children = [];
                /**
                 * Copy previous colors
                 */
                result_spectra[i].spectrum_color = hsqc_spectra[new_spectrum_index].spectrum_color;
                result_spectra[i].spectrum_color_negative = hsqc_spectra[new_spectrum_index].spectrum_color_negative;
                if (hsqc_spectra[new_spectrum_index]) {
                    if (Array.isArray(hsqc_spectra[new_spectrum_index].reconstructed_indices) && hsqc_spectra[new_spectrum_index].reconstructed_indices.length > 0) {
                        result_spectra[i].reconstructed_indices = hsqc_spectra[new_spectrum_index].reconstructed_indices.slice();
                    }
                    hsqc_spectra[new_spectrum_index].raw_data = null;
                    hsqc_spectra[new_spectrum_index].raw_data_ri = null;
                    hsqc_spectra[new_spectrum_index].raw_data_ir = null;
                    hsqc_spectra[new_spectrum_index].raw_data_ii = null;
                    hsqc_spectra[new_spectrum_index].header = null;
                }
                hsqc_spectra[new_spectrum_index] = result_spectra[i];
            }
        }
        else if (pseudo3d_children.length === 0 && result_spectra.length > 1) {
            /**
             * Reprocessed all spectra, and previously only processed the first spectrum
             */
            for (let i = 1; i < result_spectra.length; i++) {
                const new_spectrum_index = hsqc_spectra.length;
                result_spectra[i].spectrum_index = new_spectrum_index;
                result_spectra[i].spectrum_color = rgbToHex(color_list[(new_spectrum_index * 2) % color_list.length]);
                result_spectra[i].spectrum_color_negative = rgbToHex(color_list[(new_spectrum_index * 2 + 1) % color_list.length]);
                result_spectra[i].spectrum_origin = 10000 + spectrum_index;
                result_spectra[i].parent = spectrum_index;
                result_spectra[i].pseudo3d_children = [];
                hsqc_spectra[spectrum_index].pseudo3d_children.push(new_spectrum_index);
                hsqc_spectra.push(result_spectra[i]);
            }
        }
        else {
            /**
             * Do nothing. Error or unexpected case
             * Or reprocessed only first spectrum and previously processed all spectra or first spectrum
             */
        }

    }


    /**
     * initialize the plot with the first spectrum. This function only run once
     */
    init_plot(hsqc_spectra[0]);
    if (main_plot) {
        let cur_idx = (main_plot.current_spectral_index >= 0 && main_plot.current_spectral_index < hsqc_spectra.length)
            ? main_plot.current_spectral_index : 0;
        update_plot_axis_labels(cur_idx);
    }

    let is_pseudo3d = (result_spectra.length > 1) || (pseudo3d_children && pseudo3d_children.length > 0);
    pending_pseudo3d_uncalculated_spectra = [];
    last_calculated_spectrum_index = -1;

    for (let i = 0; i < result_spectra.length; i++) {
        let is_sixth_or_later = is_pseudo3d && (i >= 5);

        if (is_sixth_or_later) {
            result_spectra[i].contour_calculated = false;
            result_spectra[i].visible = false;
            result_spectra[i].default_collapsed = true;

            let spec_idx = result_spectra[i].spectrum_index;
            let spec_div = document.getElementById("spectrum-" + spec_idx);
            if (!spec_div) {
                pending_pseudo3d_uncalculated_spectra.push(spec_idx);
            }
            else {
                if (main_plot && main_plot.levels_length && spec_idx < main_plot.levels_length.length) {
                    main_plot.levels_length[spec_idx] = [];
                }
                if (main_plot && main_plot.levels_length_negative && spec_idx < main_plot.levels_length_negative.length) {
                    main_plot.levels_length_negative[spec_idx] = [];
                }
                if (main_plot && main_plot.polygon_length && spec_idx < main_plot.polygon_length.length) {
                    main_plot.polygon_length[spec_idx] = [];
                }
                if (main_plot && main_plot.polygon_length_negative && spec_idx < main_plot.polygon_length_negative.length) {
                    main_plot.polygon_length_negative[spec_idx] = [];
                }
                let btn = document.getElementById("minimize-" + spec_idx);
                if (btn) {
                    btn.innerText = "+ " + (spec_idx + 1);
                    if (result_spectra[i] && result_spectra[i].filename) {
                        btn.title = "Restore: " + result_spectra[i].filename + " (Plane: " + (spec_idx + 1) + ")";
                    }
                }
                spec_div.classList.add("spectrum-minimized-compact");
                if (spec_div.querySelector("div")) {
                    spec_div.querySelector("div").style.overflow = "";
                    spec_div.querySelector("div").style.whiteSpace = "";
                }
            }
            continue;
        }

        result_spectra[i].contour_calculated = true;
        result_spectra[i].default_collapsed = false;
        last_calculated_spectrum_index = result_spectra[i].spectrum_index;

        /**
         * Positive contour calculation for the spectrum
         */
        let spectrum_information = {
            /**
             * n_direct,n_indirect, and levels are required for contour calculation
             */
            n_direct: result_spectra[i].n_direct,
            n_indirect: result_spectra[i].n_indirect,
            levels: result_spectra[i].levels,

            /**
             * These are flags to be send back to the main thread
             * so that the main thread know which part to update
             * @var spectrum_type: "full": all contour levels or "partial": new level added at the beginning
             * @var spectrum_index: index of the spectrum in the hsqc_spectra array
             * @var contour_sign: 0: positive contour, 1: negative contour
             */
            spectrum_type: "full",
            spectrum_index: result_spectra[i].spectrum_index,
            spectrum_origin: result_spectra[i].spectrum_origin,
            contour_sign: 0
        };
        my_contour_worker.postMessage({ response_value: result_spectra[i].raw_data, spectrum: spectrum_information });

        /**
         * Negative contour calculation for the spectrum
         */
        spectrum_information.contour_sign = 1;
        spectrum_information.levels = result_spectra[i].negative_levels;
        my_contour_worker.postMessage({ response_value: result_spectra[i].raw_data, spectrum: spectrum_information });
    }

    if (last_calculated_spectrum_index === -1 && pending_pseudo3d_uncalculated_spectra.length > 0) {
        flush_pending_pseudo3d_spectra();
    }
    update_all_minimized_spectra_display();
}

/**
 * Calculate contour and draw them when loading previous sessions. 
 * Similar to draw_spectrum() but no need to update hsqc_spectra array (we loaded it)
 */
function draw_spectrum_from_loading() {
    for (let i = 0; i < hsqc_spectra.length; i++) {
        let s = hsqc_spectra[i];
        if (!s.nucleus_direct && typeof s.read_nmrpipe_label === "function" && s.direct_ndx) {
            let raw_d = s.read_nmrpipe_label(s.direct_ndx);
            s.nucleus_direct = s.normalize_nucleus_name(raw_d, s.frq1, s.frq1);
        }
        if (!s.nucleus_indirect && typeof s.read_nmrpipe_label === "function" && s.indirect_ndx) {
            let raw_ind = s.read_nmrpipe_label(s.indirect_ndx);
            s.nucleus_indirect = s.normalize_nucleus_name(raw_ind, s.frq2, s.frq1);
        }
    }
    init_plot(hsqc_spectra[0]);
    let initial_idx = (main_plot && main_plot.current_spectral_index >= 0) ? main_plot.current_spectral_index : 0;
    update_plot_axis_labels(initial_idx);

    pending_pseudo3d_uncalculated_spectra = [];
    last_calculated_spectrum_index = -1;

    let spectra_to_calculate = [];
    for (let i = 0; i < hsqc_spectra.length; i++) {
        if (is_pseudo3d_sixth_or_later(i)) {
            hsqc_spectra[i].contour_calculated = false;
            hsqc_spectra[i].visible = false;
            hsqc_spectra[i].default_collapsed = true;
            pending_pseudo3d_uncalculated_spectra.push(i);
        } else {
            hsqc_spectra[i].contour_calculated = true;
            hsqc_spectra[i].default_collapsed = false;
            spectra_to_calculate.push(i);
            last_calculated_spectrum_index = i;
        }
    }

    if (last_calculated_spectrum_index === -1 && pending_pseudo3d_uncalculated_spectra.length > 0) {
        flush_pending_pseudo3d_spectra();
    }
    update_all_minimized_spectra_display();

    for (let k = 0; k < spectra_to_calculate.length; k++) {
        let i = spectra_to_calculate[k];

        /**
         * Positive contour calculation for the spectrum
         */
        let spectrum_information = {
            /**
             * n_direct,n_indirect, and levels are required for contour calculation
             */
            n_direct: hsqc_spectra[i].n_direct,
            n_indirect: hsqc_spectra[i].n_indirect,
            levels: (hsqc_spectra[i].levels && Array.isArray(hsqc_spectra[i].levels)) ? hsqc_spectra[i].levels : [],

            /**
             * These are flags to be send back to the main thread
             * so that the main thread know which part to update
             * @var spectrum_type: "full": all contour levels or "partial": new level added at the beginning
             * @var spectrum_index: index of the spectrum in the hsqc_spectra array
             * @var contour_sign: 0: positive contour, 1: negative contour
             */
            spectrum_type: "full",
            spectrum_index: hsqc_spectra[i].spectrum_index,
            spectrum_origin: hsqc_spectra[i].spectrum_origin,
            contour_sign: 0
        };
        my_contour_worker.postMessage({ response_value: hsqc_spectra[i].raw_data, spectrum: spectrum_information });

        /**
         * Negative contour calculation for the spectrum
         */
        spectrum_information.contour_sign = 1;
        spectrum_information.levels = (hsqc_spectra[i].negative_levels && Array.isArray(hsqc_spectra[i].negative_levels)) ? hsqc_spectra[i].negative_levels : [];
        my_contour_worker.postMessage({ response_value: hsqc_spectra[i].raw_data, spectrum: spectrum_information });
    }
}


/**
 * Concat two float32 arrays into one
 * @returns the concatenated array
 */
function Float32Concat(first, second) {
    var firstLength = first.length,
        result = new Float32Array(firstLength + second.length);

    result.set(first);
    result.set(second, firstLength);

    return result;
}



/**
 * Convert an RGB array to a hexadecimal string
 */
function rgbToHex(rgb) {
    return "#" + ((1 << 24) + (Math.round(rgb[0] * 255) << 16) + (Math.round(rgb[1] * 255) << 8) + Math.round(rgb[2] * 255)).toString(16).slice(1);
}

/**
 * Convert a hexadecimal string to an RGB array
 */
function hexToRgb(hex) {

    /**
     * Backward compatibility for old hex color format
     * In old version, hex might be [0,0,1,1] (rgba)
     * then we return as [0,0, ]
     */
    if (hex.length === 4) {
        return hex;
    }



    let r = parseInt(hex.substring(1, 3), 16) / 255;
    let g = parseInt(hex.substring(3, 5), 16) / 255;
    let b = parseInt(hex.substring(5, 7), 16) / 255;
    return [r, g, b, 1.0];
}

/**
 * Convert SVG to PNG code
 */
const dataHeader = 'data:image/svg+xml;charset=utf-8';


const loadImage = async url => {
    const $img = document.createElement('img')
    $img.src = url
    return new Promise((resolve, reject) => {
        $img.onload = () => resolve($img)
        $img.onerror = reject
    })
}

const serializeAsXML = $e => (new XMLSerializer()).serializeToString($e);
const encodeAsUTF8 = s => `${dataHeader},${encodeURIComponent(s)}`;

/**
 * Calculate the ratio of two spectra (numbers from the input fields, starting from 1)
 * and show it as a red-blue heatmap below the contours (webgl).
 */
function compute_contour_log_bounds(b) {
    const sb = hsqc_spectra ? hsqc_spectra[b] : null;
    if (!sb || !Array.isArray(sb.levels) || sb.levels.length === 0) {
        return null;
    }
    const start_m = (main_plot && main_plot.contour_lbs && main_plot.contour_lbs[b] !== undefined)
        ? Math.max(0, Math.min(main_plot.contour_lbs[b], sb.levels.length - 1))
        : 0;
    let min_log = Infinity;
    let max_log = -Infinity;
    for (let m = start_m; m < sb.levels.length; m++) {
        const lv = sb.levels[m];
        if (Number.isFinite(lv) && lv > 0) {
            const lg = Math.log(lv);
            if (lg < min_log) min_log = lg;
            if (lg > max_log) max_log = lg;
        }
    }
    if (!Number.isFinite(min_log) || !Number.isFinite(max_log)) {
        return null;
    }
    if (min_log === max_log) {
        max_log = min_log + 1.0;
    }
    return [min_log, max_log];
}

function update_active_contour_colormaps(reset_display_range) {
    if (!main_plot || !main_plot.contour_plot || !hsqc_spectra) {
        return;
    }
    const active_indices = [];
    let min_log = Infinity;
    let max_log = -Infinity;
    for (let i = 0; i < hsqc_spectra.length; i++) {
        const s = hsqc_spectra[i];
        if (s && s.spectrum_origin !== -3 && s.use_contour_colormap) {
            const bounds = compute_contour_log_bounds(i);
            if (bounds) {
                active_indices.push(i);
                if (bounds[0] < min_log) min_log = bounds[0];
                if (bounds[1] > max_log) max_log = bounds[1];
            }
        }
    }

    if (active_indices.length === 0) {
        if (main_plot.contour_plot.ratio_heatmap && main_plot.contour_plot.ratio_heatmap.mode === "contour") {
            main_plot.contour_plot.clear_ratio_heatmap();
            main_plot.contour_plot.drawScene();
            init_ratio_range_slider();
            update_ratio_colorbar_labels();
        }
        return;
    }

    if (min_log === max_log) {
        max_log = min_log + 1.0;
    }

    const prev_hm = main_plot.contour_plot.ratio_heatmap;
    if (!reset_display_range && prev_hm && prev_hm.mode === "contour") {
        const was_full_min = Math.abs(prev_hm.display_min - prev_hm.min_ratio) <= 1e-6;
        const was_full_max = Math.abs(prev_hm.display_max - prev_hm.max_ratio) <= 1e-6;
        prev_hm.index = active_indices[0];
        prev_hm.indices = active_indices;
        prev_hm.min_ratio = min_log;
        prev_hm.max_ratio = max_log;
        prev_hm.display_min = was_full_min ? min_log : Math.max(min_log, Math.min(max_log, prev_hm.display_min));
        prev_hm.display_max = was_full_max ? max_log : Math.max(min_log, Math.min(max_log, prev_hm.display_max));
        if (prev_hm.display_min > prev_hm.display_max) {
            prev_hm.display_min = min_log;
            prev_hm.display_max = max_log;
        }
    } else {
        main_plot.contour_plot.set_contour_colormap(active_indices, min_log, max_log);
    }

    main_plot.contour_plot.set_ratio_colormap(parseInt(document.getElementById("ratio_colormap").value));
    main_plot.contour_plot.setCamera_ppm(main_plot.xscale[0], main_plot.xscale[1], main_plot.yscale[0], main_plot.yscale[1]);
    main_plot.contour_plot.drawScene();
    init_ratio_range_slider();
    const hm = main_plot.contour_plot.ratio_heatmap;
    const min_input = document.getElementById("ratio_range_min");
    const max_input = document.getElementById("ratio_range_max");
    if (hm && min_input && max_input) {
        update_ratio_slider_fill(hm.display_min, hm.display_max, hm.min_ratio, hm.max_ratio);
    }
    update_ratio_colorbar_labels();
}

function toggle_spectrum_contour_colormap(index, checked) {
    if (!hsqc_spectra || !hsqc_spectra[index]) {
        return;
    }
    hsqc_spectra[index].use_contour_colormap = Boolean(checked);
    update_active_contour_colormaps(true);
}

function refresh_contour_colormap_bounds_if_active(index) {
    if (!main_plot || !main_plot.contour_plot || !main_plot.contour_plot.ratio_heatmap) {
        return;
    }
    const hm = main_plot.contour_plot.ratio_heatmap;
    if (hm.mode !== "contour") {
        return;
    }
    if ((Array.isArray(hm.indices) && hm.indices.indexOf(index) !== -1) || hm.index === index) {
        update_active_contour_colormaps(false);
    }
}

function uncheck_all_contour_colormaps() {
    if (!hsqc_spectra) return;
    for (let i = 0; i < hsqc_spectra.length; i++) {
        if (hsqc_spectra[i]) {
            hsqc_spectra[i].use_contour_colormap = false;
        }
        const cb = document.getElementById("contour_colormap-" + i);
        if (cb) {
            cb.checked = false;
        }
    }
}

function calculate_spectrum_ratio() {
    if (!main_plot || !main_plot.contour_plot) {
        alert("Please load spectra first.");
        return;
    }
    const a = parseInt(document.getElementById("ratio_spectrum_a").value);
    const b = parseInt(document.getElementById("ratio_spectrum_b").value);
    const sa = hsqc_spectra[a];
    const sb = hsqc_spectra[b];
    if (!sa || !sb || !sa.raw_data || !sb.raw_data || sa.raw_data.length === 0 || sb.raw_data.length === 0) {
        alert("Invalid spectrum index/indices, or spectrum data not available.");
        return;
    }
    if (sa.n_direct !== sb.n_direct || sa.n_indirect !== sb.n_indirect) {
        alert("The two spectra must have the same dimensions.");
        return;
    }
    if (!main_plot.spectral_information[a]) {
        alert("Spectrum " + a + " has no contour information yet.");
        return;
    }

    /**
     * Noise threshold: lowest contour level of either spectrum, otherwise 1% of the maximum.
     */
    const lowest_level = (s) => (Array.isArray(s.levels) && s.levels.length > 0) ? Math.min(...s.levels) : NaN;
    let threshold = Math.min(lowest_level(sa), lowest_level(sb));
    if (!Number.isFinite(threshold) || threshold <= 0) {
        let max_abs = 0;
        for (let i = 0; i < sa.raw_data.length; i++) {
            max_abs = Math.max(max_abs, Math.abs(sa.raw_data[i]), Math.abs(sb.raw_data[i]));
        }
        threshold = 0.01 * max_abs;
    }

    if (!main_plot.contour_plot.set_ratio_heatmap(sa.raw_data, sb.raw_data, sa.n_direct, sa.n_indirect, a, b, threshold)) {
        alert("Cannot create the ratio heatmap: the spectrum is too large for a WebGL texture, or this device lacks float texture / highp shader support.");
        return;
    }
    uncheck_all_contour_colormaps();
    main_plot.contour_plot.set_ratio_colormap(parseInt(document.getElementById("ratio_colormap").value));
    main_plot.contour_plot.setCamera_ppm(main_plot.xscale[0], main_plot.xscale[1], main_plot.yscale[0], main_plot.yscale[1]);
    main_plot.contour_plot.drawScene();

    // Initialize double slider limits and update colorbar min/max labels
    init_ratio_range_slider();
    update_ratio_colorbar_labels();
}

function format_ratio_val(v) {
    return (Math.abs(v) >= 100 || (Math.abs(v) < 0.01 && v !== 0)) ? v.toExponential(2) : v.toFixed(3);
}

function init_ratio_range_slider() {
    const min_input = document.getElementById("ratio_range_min");
    const max_input = document.getElementById("ratio_range_max");
    const num_min_el = document.getElementById("ratio_input_min");
    const num_max_el = document.getElementById("ratio_input_max");
    const fill_el = document.getElementById("ratio_slider_fill");
    if (!min_input || !max_input) return;

    if (main_plot && main_plot.contour_plot && main_plot.contour_plot.ratio_heatmap) {
        const hm = main_plot.contour_plot.ratio_heatmap;
        min_input.disabled = false;
        max_input.disabled = false;
        min_input.min = hm.min_ratio;
        min_input.max = hm.max_ratio;
        min_input.value = hm.display_min;
        max_input.min = hm.min_ratio;
        max_input.max = hm.max_ratio;
        max_input.value = hm.display_max;
        if (num_min_el) {
            num_min_el.disabled = false;
            num_min_el.min = hm.min_ratio;
            num_min_el.max = hm.max_ratio;
            num_min_el.value = format_ratio_val(hm.display_min);
        }
        if (num_max_el) {
            num_max_el.disabled = false;
            num_max_el.min = hm.min_ratio;
            num_max_el.max = hm.max_ratio;
            num_max_el.value = format_ratio_val(hm.display_max);
        }
        if (fill_el) {
            fill_el.style.left = "0%";
            fill_el.style.width = "100%";
        }
    } else {
        min_input.disabled = true;
        max_input.disabled = true;
        min_input.min = 0;
        min_input.max = 1;
        min_input.value = 0;
        max_input.min = 0;
        max_input.max = 1;
        max_input.value = 1;
        if (num_min_el) {
            num_min_el.disabled = true;
            num_min_el.min = 0;
            num_min_el.max = 1;
            num_min_el.value = "0";
        }
        if (num_max_el) {
            num_max_el.disabled = true;
            num_max_el.min = 0;
            num_max_el.max = 1;
            num_max_el.value = "1";
        }
        if (fill_el) {
            fill_el.style.left = "0%";
            fill_el.style.width = "100%";
        }
    }
}

function update_ratio_slider_fill(val_min, val_max, min_limit, max_limit) {
    const fill_el = document.getElementById("ratio_slider_fill");
    if (!fill_el) return;
    const span = max_limit - min_limit;
    const left_pct = span > 0 ? ((val_min - min_limit) / span) * 100 : 0;
    const right_pct = span > 0 ? ((val_max - min_limit) / span) * 100 : 100;
    fill_el.style.left = left_pct + "%";
    fill_el.style.width = Math.max(0, right_pct - left_pct) + "%";
}

function update_ratio_range_slider(which) {
    const min_input = document.getElementById("ratio_range_min");
    const max_input = document.getElementById("ratio_range_max");
    const num_min_el = document.getElementById("ratio_input_min");
    const num_max_el = document.getElementById("ratio_input_max");
    if (!min_input || !max_input) return;

    const min_limit = parseFloat(min_input.min);
    const max_limit = parseFloat(min_input.max);
    let val_min = parseFloat(min_input.value);
    let val_max = parseFloat(max_input.value);

    if (which === "min") {
        if (val_min > val_max) {
            val_min = val_max;
            min_input.value = val_min;
        }
        min_input.style.zIndex = "5";
        max_input.style.zIndex = "4";
    } else {
        if (val_max < val_min) {
            val_max = val_min;
            max_input.value = val_max;
        }
        max_input.style.zIndex = "5";
        min_input.style.zIndex = "4";
    }
    if (val_min >= max_limit) {
        min_input.style.zIndex = "6";
    } else if (val_max <= min_limit) {
        max_input.style.zIndex = "6";
    }

    if (num_min_el) num_min_el.value = format_ratio_val(val_min);
    if (num_max_el) num_max_el.value = format_ratio_val(val_max);

    update_ratio_slider_fill(val_min, val_max, min_limit, max_limit);

    if (main_plot && main_plot.contour_plot && main_plot.contour_plot.ratio_heatmap) {
        main_plot.contour_plot.set_ratio_range(val_min, val_max);
        update_ratio_colorbar_labels();
        main_plot.contour_plot.drawScene();
    }
}

function update_ratio_range_from_inputs(which) {
    const min_input = document.getElementById("ratio_range_min");
    const max_input = document.getElementById("ratio_range_max");
    const num_min_el = document.getElementById("ratio_input_min");
    const num_max_el = document.getElementById("ratio_input_max");
    if (!min_input || !max_input || !num_min_el || !num_max_el) return;

    const min_limit = parseFloat(min_input.min);
    const max_limit = parseFloat(min_input.max);
    let val_min = parseFloat(num_min_el.value);
    let val_max = parseFloat(num_max_el.value);

    if (!Number.isFinite(val_min)) val_min = parseFloat(min_input.value);
    if (!Number.isFinite(val_max)) val_max = parseFloat(max_input.value);

    val_min = Math.max(min_limit, Math.min(max_limit, val_min));
    val_max = Math.max(min_limit, Math.min(max_limit, val_max));

    if (which === "min" && val_min > val_max) {
        val_min = val_max;
    } else if (which === "max" && val_max < val_min) {
        val_max = val_min;
    }

    min_input.value = val_min;
    max_input.value = val_max;
    num_min_el.value = format_ratio_val(val_min);
    num_max_el.value = format_ratio_val(val_max);

    update_ratio_slider_fill(val_min, val_max, min_limit, max_limit);

    if (main_plot && main_plot.contour_plot && main_plot.contour_plot.ratio_heatmap) {
        main_plot.contour_plot.set_ratio_range(val_min, val_max);
        update_ratio_colorbar_labels();
        main_plot.contour_plot.drawScene();
    }
}

function update_ratio_colorbar_labels() {
    const min_el = document.getElementById("ratio_colorbar_min");
    const max_el = document.getElementById("ratio_colorbar_max");
    if (!min_el || !max_el) return;
    if (main_plot && main_plot.contour_plot && main_plot.contour_plot.ratio_heatmap) {
        const hm = main_plot.contour_plot.ratio_heatmap;
        const dmin = Number.isFinite(hm.display_min) ? hm.display_min : hm.min_ratio;
        const dmax = Number.isFinite(hm.display_max) ? hm.display_max : hm.max_ratio;
        min_el.innerText = format_ratio_val(dmin);
        max_el.innerText = format_ratio_val(dmax);
    } else {
        min_el.innerText = "0";
        max_el.innerText = "1";
    }
}

/**
 * CPU versions of the heatmap colormaps (must match the fragment shader in myplot_webgl.js).
 * @param {number} id - colormap id; @param {number} s - value in [0, 1]; returns [r, g, b] in 0..255
 */
function ratio_colormap_rgb(id, s) {
    const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);
    const poly = (c, t) => c[0].map((_, k) => {
        let v = c[6][k];
        for (let j = 5; j >= 0; j--) v = c[j][k] + t * v;
        return v;
    });
    let rgb;
    switch (id) {
        case 1: {
            const cold = [0.23, 0.30, 0.75], mid = [0.87, 0.87, 0.87], hot = [0.71, 0.02, 0.15];
            rgb = s >= 0.5 ? mix(mid, hot, (s - 0.5) * 2) : mix(cold, mid, s * 2);
            break;
        }
        case 2:
            rgb = poly([[0.2777273272234177, 0.005407344544966578, 0.3340998053353061],
            [0.1050930431085774, 1.404613529898575, 1.384590162594685],
            [-0.3308618287255563, 0.214847559468213, 0.09509516302823659],
            [-4.634230498983486, -5.799100973351585, -19.33244095627987],
            [6.228269936347081, 14.17993336680509, 56.69055260068105],
            [4.776384997670288, -13.74514537774601, -65.35303263337234],
            [-5.435455855934631, 4.645852612178535, 26.3124352495832]], s);
            break;
        case 3:
            rgb = poly([[0.05873234392399702, 0.02333670892565664, 0.5433401826748754],
            [2.176514634195958, 0.2383834171260182, 0.7539604599784036],
            [-2.689460476458034, -7.455851135738909, 3.110799939717086],
            [6.130348345893603, 42.3461881477227, -28.51885465332158],
            [-11.10743619062271, -82.66631109428045, 60.13984767418263],
            [10.02306557647065, 71.41361770095349, -54.07218655560067],
            [-3.658713842777788, -22.93153465461149, 18.19190778539828]], s);
            break;
        case 4:
            rgb = [1.5 - Math.abs(4 * s - 3), 1.5 - Math.abs(4 * s - 2), 1.5 - Math.abs(4 * s - 1)];
            break;
        case 5:
            rgb = [s, s, s];
            break;
        default: {
            const red = [0.70, 0.09, 0.17], blue = [0.13, 0.40, 0.67], white = [1, 1, 1];
            rgb = s >= 0.5 ? mix(white, red, (s - 0.5) * 2) : mix(white, blue, (0.5 - s) * 2);
        }
    }
    return rgb.map(v => Math.round(Math.max(0, Math.min(1, v)) * 255));
}

/**
 * Draw the horizontal colorbar of the selected ratio colormap (0 at left, 1 at right).
 */
function draw_ratio_colorbar() {
    const canvas = document.getElementById("ratio_colorbar");
    const select = document.getElementById("ratio_colormap");
    if (!canvas || !select) {
        return;
    }
    const id = parseInt(select.value);
    const ctx = canvas.getContext("2d");
    for (let x = 0; x < canvas.width; x++) {
        const [r, g, b] = ratio_colormap_rgb(id, x / (canvas.width - 1));
        ctx.fillStyle = "rgb(" + r + "," + g + "," + b + ")";
        ctx.fillRect(x, 0, 1, canvas.height);
    }
}
document.addEventListener("DOMContentLoaded", draw_ratio_colorbar);
draw_ratio_colorbar();

function change_ratio_colormap() {
    draw_ratio_colorbar();
    if (!main_plot || !main_plot.contour_plot) {
        return;
    }
    main_plot.contour_plot.set_ratio_colormap(parseInt(document.getElementById("ratio_colormap").value));
    main_plot.contour_plot.drawScene();
}

function clear_spectrum_ratio() {
    if (!main_plot || !main_plot.contour_plot) {
        return;
    }
    uncheck_all_contour_colormaps();
    main_plot.contour_plot.clear_ratio_heatmap();
    main_plot.contour_plot.drawScene();
    init_ratio_range_slider();
    update_ratio_colorbar_labels();
}

function toggle_contour_shadow() {
    if (!main_plot || !main_plot.contour_plot) {
        return;
    }
    const cp = main_plot.contour_plot;
    // Cycle: OFF -> Bold -> Subtle -> OFF
    if (!cp.contour_shadow_enabled) {
        cp.contour_shadow_enabled = true;
        cp.contour_shadow_mode = 'bold';
    } else if (cp.contour_shadow_mode === 'bold') {
        cp.contour_shadow_enabled = true;
        cp.contour_shadow_mode = 'subtle';
    } else {
        cp.contour_shadow_enabled = false;
        cp.contour_shadow_mode = false;
    }

    const btn = document.getElementById("button_contour_shadow");
    if (btn) {
        if (!cp.contour_shadow_enabled) {
            btn.innerText = "Relief shadow: OFF";
            btn.style.fontWeight = "normal";
            btn.style.backgroundColor = "";
            btn.title = "Toggle relief drop shadow for the 1st contour (Click to turn ON)";
        } else if (cp.contour_shadow_mode === 'bold') {
            btn.innerText = "Relief shadow: Bold";
            btn.style.fontWeight = "bold";
            btn.style.backgroundColor = "#bae6fd";
            btn.title = "Relief shadow: Bold (Click to switch to Subtle)";
        } else {
            btn.innerText = "Relief shadow: Subtle";
            btn.style.fontWeight = "bold";
            btn.style.backgroundColor = "#e0f2fe";
            btn.title = "Relief shadow: Subtle (Click to turn OFF)";
        }
    }

    cp.drawScene();
}

function toggle_hillshading() {
    if (!main_plot || !main_plot.contour_plot) {
        return;
    }
    const cp = main_plot.contour_plot;
    cp.hillshading_enabled = !cp.hillshading_enabled;

    const btn = document.getElementById("button_hillshading");
    if (btn) {
        if (cp.hillshading_enabled) {
            btn.innerText = "Hillshading: ON";
            btn.style.fontWeight = "bold";
            btn.style.backgroundColor = "#dcfce7";
            btn.title = "Hillshading: ON (Click to turn OFF)";
        } else {
            btn.innerText = "Hillshading: OFF";
            btn.style.fontWeight = "normal";
            btn.style.backgroundColor = "";
            btn.title = "Toggle continuous 3D topographical hillshading for the 1st visible spectrum (Click to turn ON)";
        }
    }

    cp.drawScene();
}

async function download_plot() {
    async function generate_and_download() {
        const format = 'png';

        const $svg = document.getElementById('visualization');

        /**
         * Generate an Image (from canvas1) 
         */
        var contour_image = new Image();
        contour_image.src = main_plot.contour_plot.drawScene(1);

        /**
         * Create a canvas element
         */

        const svgData = encodeAsUTF8(serializeAsXML($svg))

        const img = await loadImage(svgData);

        const $canvas = document.createElement('canvas')
        $canvas.width = $svg.clientWidth
        $canvas.height = $svg.clientHeight
        $canvas.getContext('2d').fillStyle = "white";
        $canvas.getContext('2d').fillRect(0, 0, $svg.clientWidth, $svg.clientHeight);
        $canvas.getContext('2d').drawImage(contour_image, plot_margin_left, plot_margin_top, $svg.clientWidth - plot_margin_left - plot_margin_right, $svg.clientHeight - plot_margin_top - plot_margin_bottom);
        $canvas.getContext('2d').drawImage(img, 0, 0, $svg.clientWidth, $svg.clientHeight)

        const dataURL = await $canvas.toDataURL(`image/${format}`, 1.0)

        const $img = document.createElement('img');
        $img.src = dataURL;

        /**
         * Download the image
         */
        const a = document.createElement('a');
        a.href = dataURL;
        a.download = 'nmr_plot.' + format;
        a.click();
    }

    /**
     * If checkbox "high_resolution_download" is checked. We will
     * (1) save current size of element "vis_parent"
     * (2) set the size of element "vis_parent" to user defined size (in download_width and download_height)
     * (3) redraw the plot and download.
     * (4) restore the size of element "vis_parent"
     */

    let scale = parseInt(document.getElementById("plot_scale_up_factor").value);

    if (scale > 1) {

        let cr = get_content_size("vis_parent");

        /**
         * Define a maximum scale factor, so that the plot does not become too large
         * cr.width*scale * cr.height*scale should be less than 24 M
         */
        if (cr.width * scale * cr.height * scale > 24e6) {
            let new_scale = Math.floor(Math.sqrt(24e6 / (cr.width * cr.height)));
            alert("The scale factor is too large. It has been set to " + new_scale + " to avoid too large image size.");
            scale = new_scale;
        }

        manual_resize_plot(scale);

        /**
         * Must wait for the plot to be redrawn, downloaded before we restore the original size
         */
        await generate_and_download();

        /**
         * Restore the original size of vis_parent
         */
        manual_resize_plot(1.0 / scale);
    }
    else {
        /**
         * If scale is 1, we can directly download the plot
         */
        await generate_and_download();
    }

}

/**
 * Load a peak list to a spectrum
 */
function load_peak_list(spectrum_index) {
    /**
     * Get the file input element with ID "run_load_peak_list-"+spectrum_index
     */
    let file_input = document.getElementById("run_load_peak_list-" + spectrum_index);
    if (file_input.files.length === 0) {
        return;
    }

    let file = file_input.files[0];
    let reader = track_file_reader(new FileReader());
    reader.onload = function (e) {
        let peak_list = new cpeaks();
        /**
         * Check file name extension, if it is .tab, load it as tab file, else if it is .list, load it as
         */
        if (file.name.endsWith(".tab") || file.name.endsWith(".list")) {
            if (file.name.endsWith(".tab")) {
                peak_list.process_peaks_tab(e.target.result);
            }
            else {
                peak_list.process_peaks_list(e.target.result);
            }
            hsqc_spectra[spectrum_index].picked_peaks_object = peak_list;

            /**
             * when picked peaks are received, fitted peaks need to be reset
             */
            hsqc_spectra[spectrum_index].fitted_peaks_object = null;
            /**
             * Disable the download fitted peaks button. Uncheck the show fitted peaks checkbox, disable it too
             */
            disable_enable_fitted_peak_buttons(spectrum_index, 0);
            /**
             * When peaks are loaded, set default scale and scale2 for peak fitting
             */
            hsqc_spectra[spectrum_index].scale = 5.5;
            hsqc_spectra[spectrum_index].scale2 = 3.5;

            disable_enable_peak_buttons(spectrum_index, 1);

            document.getElementById("show_peaks-".concat(spectrum_index)).checked = false;
            document.getElementById("show_peaks-".concat(spectrum_index)).click();
        }
        else {
            console.log("Unsupported peak file format");
        }
    };
    reader.readAsText(file);
}

/**
 * Disable or enable buttons of download_peaks-, run_deep_picker-, run_voigt_fitter-, show_peaks-
 */
function disable_enable_peak_buttons(spectrum_index, flag) {
    let dp_btn = document.getElementById("download_peaks-".concat(spectrum_index));
    let rlp_btn = document.getElementById("run_load_peak_list-".concat(spectrum_index));
    let rsp_btn = document.getElementById("run_simple_picker-".concat(spectrum_index));
    let rdp_btn = document.getElementById("run_deep_picker-".concat(spectrum_index));
    let rvf_btn = document.getElementById("run_voigt_fitter-".concat(spectrum_index));
    let sp_btn = document.getElementById("show_peaks-".concat(spectrum_index));

    if (flag === 0 || flag === 2) {
        if (dp_btn) dp_btn.disabled = true;
        if (rlp_btn) rlp_btn.disabled = true;
        if (rsp_btn) rsp_btn.disabled = true;
        if (rdp_btn) rdp_btn.disabled = true;
        if (rvf_btn) rvf_btn.disabled = true;
        if (flag === 0 && sp_btn) {
            sp_btn.disabled = true;
            sp_btn.checked = false;
        }
    }
    else if (flag === 1) {
        if (dp_btn) dp_btn.disabled = false;
        if (rlp_btn) rlp_btn.disabled = false;
        if (rsp_btn) rsp_btn.disabled = false;
        if (rdp_btn) rdp_btn.disabled = false;
        if (rvf_btn) rvf_btn.disabled = false;
        if (sp_btn) sp_btn.disabled = false;
    }
}

/**
 * Disable or enable buttons for download_fitted_peaks and show_fitted_peaks
 */
function disable_enable_fitted_peak_buttons(spectrum_index, flag) {
    let dfp_btn = document.getElementById("download_fitted_peaks-".concat(spectrum_index));
    let sfp_btn = document.getElementById("show_fitted_peaks-".concat(spectrum_index));
    let rlp_btn = document.getElementById("run_load_peak_list-".concat(spectrum_index));
    let rsp_btn = document.getElementById("run_simple_picker-".concat(spectrum_index));
    let rdp_btn = document.getElementById("run_deep_picker-".concat(spectrum_index));
    let rvf_btn = document.getElementById("run_voigt_fitter-".concat(spectrum_index));

    if (flag == 0) {
        if (dfp_btn) dfp_btn.disabled = true;
        if (sfp_btn) {
            sfp_btn.disabled = true;
            sfp_btn.checked = false;
        }
    }
    else if (flag == 1) {
        if (dfp_btn) dfp_btn.disabled = false;
        if (sfp_btn) sfp_btn.disabled = false;
        if (rlp_btn) rlp_btn.disabled = false;
        if (rsp_btn) rsp_btn.disabled = false;
        if (rdp_btn) rdp_btn.disabled = false;
        if (rvf_btn) rvf_btn.disabled = false;
    }
}

/**
 * Restore the correct enabled/disabled status of peak/fitted peak buttons for a spectrum
 */
function restore_spectrum_buttons_status(spectrum_index) {
    const s = hsqc_spectra[spectrum_index];
    if (!s) return;

    const has_picked = s.picked_peaks_object && s.picked_peaks_object.column_headers && s.picked_peaks_object.column_headers.length > 0;
    const has_fitted = s.fitted_peaks_object && s.fitted_peaks_object.columns && s.fitted_peaks_object.columns.length > 0 && s.fitted_peaks_object.columns[0].length > 0;

    const run_deep_picker = document.getElementById("run_deep_picker-".concat(spectrum_index));
    const run_simple_picker = document.getElementById("run_simple_picker-".concat(spectrum_index));
    const run_load_peak_list = document.getElementById("run_load_peak_list-".concat(spectrum_index));
    const run_voigt_fitter = document.getElementById("run_voigt_fitter-".concat(spectrum_index));
    const download_peaks = document.getElementById("download_peaks-".concat(spectrum_index));
    const show_peaks = document.getElementById("show_peaks-".concat(spectrum_index));
    const download_fitted_peaks = document.getElementById("download_fitted_peaks-".concat(spectrum_index));
    const show_fitted_peaks = document.getElementById("show_fitted_peaks-".concat(spectrum_index));

    if (run_deep_picker) run_deep_picker.disabled = false;
    if (run_simple_picker) run_simple_picker.disabled = false;
    if (run_load_peak_list) run_load_peak_list.disabled = false;

    if (run_voigt_fitter) run_voigt_fitter.disabled = !has_picked;
    if (download_peaks) download_peaks.disabled = !has_picked;
    if (show_peaks) show_peaks.disabled = !has_picked;

    if (download_fitted_peaks) download_fitted_peaks.disabled = !has_fitted;
    if (show_fitted_peaks) show_fitted_peaks.disabled = !has_fitted;
}


/**
 * Call DEEP Picker to run peaks picking the spectrum
 * @param {int} spectrum_index: index of the spectrum in hsqc_spectra array
 * @param {int} flag: 0 for DEEP Picker, 1 for Simple Picker
 */
function run_DEEP_Picker(spectrum_index, flag) {
    disable_enable_peak_buttons(spectrum_index, 0);
    disable_enable_fitted_peak_buttons(spectrum_index, 0);

    /**
     * Combine hsqc_spectra[0].raw_data and hsqc_spectra[0].header into one Float32Array
     * Need to copy the header first, modify complex flag (doesn't hurt even when not necessary), then concatenate with raw_data
     */
    let header = new Float32Array(hsqc_spectra[spectrum_index].header);
    header[55] = 1.0; //keep real part only
    header[56] = 1.0; //keep real part only
    header[219] = hsqc_spectra[spectrum_index].n_indirect; //size of indirect dimension of the input spectrum
    let data = Float32Concat(header, hsqc_spectra[spectrum_index].raw_data);
    /**
     * Convert to Uint8Array to be transferred to the worker
     */
    let data_uint8 = new Uint8Array(data.buffer);

    /**
     * Get noise_level of the spectrum
     * And current lowest contour level of the spectrum
     * Calculate scale as lowest contour level / noise_level
     * and scale2 as 0.6 * scale
     */
    let noise_level = hsqc_spectra[spectrum_index].noise_level;
    let level = hsqc_spectra[spectrum_index].levels[main_plot.contour_lbs[spectrum_index]];
    let level_negative = hsqc_spectra[spectrum_index].negative_levels[main_plot.contour_lbs_negative[spectrum_index]];
    let scale = level / noise_level;
    let scale2 = 0.6 * scale;
    let scale_negative = Math.abs(level_negative) / noise_level;
    let scale2_negative = 0.6 * scale_negative;

    /**
     * Check checkbox for "remove_t1_noise-${spectrum_index}"
     * set remove_t1_noise to "yes" or "no" based on the checkbox state
     */
    let remove_t1_noise = document.getElementById("remove_t1_noise-" + spectrum_index).checked ? "yes" : "no";

    /**
     * Flag: 0 = DEEP Picker (model 2), 1 = Simple local maxima picker
     * Simple picker runs synchronously on main thread since it's very fast
     */
    if (flag === 1) {
        // Simple local maxima peak picking - run directly on main thread
        try {
            const spectrum_meta = {
                n_direct: hsqc_spectra[spectrum_index].n_direct,
                n_indirect: hsqc_spectra[spectrum_index].n_indirect,
                x_ppm_start: hsqc_spectra[spectrum_index].x_ppm_start,
                x_ppm_step: hsqc_spectra[spectrum_index].x_ppm_step,
                y_ppm_start: hsqc_spectra[spectrum_index].y_ppm_start,
                y_ppm_step: hsqc_spectra[spectrum_index].y_ppm_step
            };
            const peaks_tab = simplePeakPickingWorker(data_uint8, noise_level, scale, spectrum_meta);
            console.log('[run_DEEP_Picker] Simple picker returned tab, length:', peaks_tab.length);

            // Simulate worker callback to process results
            let peaks = new cpeaks();
            peaks.process_peaks_tab(peaks_tab);
            console.log('[run_DEEP_Picker] Processed peaks. column_headers:', peaks.column_headers);
            console.log('[run_DEEP_Picker] Peak columns:', peaks.columns.length > 0 ? 'has ' + peaks.columns[0].length + ' peaks' : 'empty');

            hsqc_spectra[spectrum_index].picked_peaks_object = peaks;

            /**
             * Reset fitted peaks when new picked peaks are received
             */
            hsqc_spectra[spectrum_index].fitted_peaks_object = null;
            disable_enable_fitted_peak_buttons(spectrum_index, 0);

            /**
             * Save scale and scale2 used for picking (needed later for peak fitting)
             */
            hsqc_spectra[spectrum_index].scale = scale;
            hsqc_spectra[spectrum_index].scale2 = scale2;

            disable_enable_peak_buttons(spectrum_index, 1);

            // Instead of using checkbox click which may have timing issues, 
            // call show_hide_peaks directly and update checkbox
            document.getElementById("show_peaks-".concat(spectrum_index)).checked = true;
            show_hide_peaks(spectrum_index, 'picked', true);

            document.getElementById("webassembly_message").innerText = "";
        }
        catch (error) {
            console.error('Simple peak picking error:', error);
            document.getElementById("webassembly_message").innerText = "Simple peak picking failed: " + error.message;
            disable_enable_peak_buttons(spectrum_index, 1);
        }
    }
    else {
        // DEEP Picker - use web worker (slower but more sophisticated)
        webassembly_worker.postMessage({
            [WEBASSEMBLY_JOB_KEY]: "peak_picker_2d",
            spectrum_data: data_uint8,
            spectrum_index: spectrum_index,
            scale: scale,
            scale2: scale2,
            scale_negative: scale_negative,
            scale2_negative: scale2_negative,
            noise_level: noise_level,
            remove_t1_noise: remove_t1_noise,
            flag: flag
        }, [data_uint8.buffer]);
        document.getElementById("webassembly_message").innerText = "Run DEEP Picker, please wait...";
    }

}

/**
 * Call Voigt fitter to run peak fitting on the spectrum
 * @param {int} spectrum_index: index of the spectrum in hsqc_spectra array
 */
function run_Voigt_fitter(spectrum_index, flag) {
    document.getElementById("webassembly_message").innerText = "Legacy peak fitter is removed. Please use Peak fitting (v2).";

}

/**
 * v2 peak fitting workflow: partition 2D spectrum into regions and fit region-wise via webassembly_worker.
 * Keep run_Voigt_fitter() for the legacy full-spectrum fitting path.
 */
function run_Voigt_fitter_v2(spectrum_index, flag) {
    disable_enable_peak_buttons(spectrum_index, 2);
    disable_enable_fitted_peak_buttons(spectrum_index, 0);

    let maxround = parseInt(document.getElementById("maxround-" + spectrum_index).value);
    let combine_peak_cutoff = parseFloat(document.getElementById("combine_peak_cutoff-" + spectrum_index).value);

    let selected_spectrum = hsqc_spectra[spectrum_index];
    if (selected_spectrum === undefined || selected_spectrum.picked_peaks_object === null) {
        disable_enable_peak_buttons(spectrum_index, 1);
        document.getElementById("webassembly_message").innerText = "No picked peaks found for fitting.";
        return;
    }

    let [x_ppm_visible_start, x_ppm_visible_end, y_ppm_visible_start, y_ppm_visible_end] = main_plot.get_visible_region();

    let picked_peaks_copy = new cpeaks();
    picked_peaks_copy.copy_data(selected_spectrum.picked_peaks_object);
    picked_peaks_copy.filter_by_column_range("X_PPM", x_ppm_visible_start, x_ppm_visible_end);
    picked_peaks_copy.filter_by_column_range("Y_PPM", y_ppm_visible_start, y_ppm_visible_end);

    if (picked_peaks_copy.columns.length === 0 || picked_peaks_copy.columns[0].length === 0) {
        disable_enable_peak_buttons(spectrum_index, 1);
        document.getElementById("webassembly_message").innerText = "No picked peaks in current visible region.";
        return;
    }

    // Keep assignment array aligned with filtered peaks for downstream result assembly.
    selected_spectrum.peak_assignments = picked_peaks_copy.get_column_by_header("ASS");

    let peak_shape = 1; // Voigt
    if (flag === 1) {
        peak_shape = 0; // Gaussian
    }
    else if (flag === 2) {
        peak_shape = 3; // Voigt_Lorentzian
    }

    selected_spectrum.fitted_peaks_object = null;
    selected_spectrum.total_peak_fitting_jobs = 0;
    selected_spectrum.completed_peak_fitting_jobs = 0;
    selected_spectrum.failed_peak_fitting_jobs = 0;
    selected_spectrum.recon_generation_requested_v2 = false;
    selected_spectrum.recon_generated_v2 = false;

    let scale2_for_v2 = Number.isFinite(selected_spectrum.scale2) ? selected_spectrum.scale2 : 3.0;
    let scale_for_v2 = Number.isFinite(selected_spectrum.scale) ? selected_spectrum.scale : 5.5;

    /**
     * Build and send a single peak_fitter_v2_spectrum_fit worker message.
     * The C++ spectrum_fit class handles partitioning and fitting entirely.
     */
    const header = new Float32Array(hsqc_spectra[spectrum_index].header);
    header[55] = 1.0; // keep real part only
    header[56] = 1.0; // keep real part only
    header[219] = hsqc_spectra[spectrum_index].n_indirect;

    const spectrumFloat32 = Float32Concat(header, hsqc_spectra[spectrum_index].raw_data);
    const spectrumUint8 = new Uint8Array(spectrumFloat32.buffer);

    const pickedPeaksTab = picked_peaks_copy.save_peaks_tab();

    /**
     * Determine i_method from flag: 0=Voigt(2), 1=Gaussian(1), 2=Voigt-Lorentz(3)
     */
    let i_method = 2;
    if (flag === 1) {
        i_method = 1;
    } else if (flag === 2) {
        i_method = 3;
    }

    selected_spectrum.total_peak_fitting_jobs = 1; // single job

    webassembly_worker.postMessage({
        [WEBASSEMBLY_JOB_KEY]: "peak_fitter_v2_spectrum_fit",
        spectrum_index: spectrum_index,
        spectrum_buffers: [spectrumUint8],
        picked_peaks_tab: pickedPeaksTab,
        maxround: maxround,
        removal_cutoff: combine_peak_cutoff,
        too_near_cutoff: combine_peak_cutoff,
        i_method: i_method,
        scale: scale_for_v2,
        scale2: scale2_for_v2,
        noise_level: selected_spectrum.noise_level,
        wx: 0.0, // 0 = auto from input peaks
        wy: 0.0,
    }, [spectrumUint8.buffer]);

    document.getElementById("webassembly_message").innerText = "Run Peak fitting (v2), please wait...";
}

/**
 * Show or hide peaks on the plot
 */
function show_hide_peaks(index, flag, b_show) {
    console.log('[show_hide_peaks] Called with index:', index, 'flag:', flag, 'b_show:', b_show);

    /**
     * Disable main_plot.allow_brush_to_remove and checkbox:
     * allow_brush_to_remove
     * allow_drag_and_drop
     * allow_click_to_add_peak
     */
    main_plot.allow_brush_to_remove = false;
    document.getElementById("allow_brush_to_remove").checked = false;
    document.getElementById("allow_brush_to_remove").disabled = true;
    document.getElementById("allow_drag_and_drop").checked = false;
    document.getElementById("allow_drag_and_drop").disabled = true;
    document.getElementById("allow_click_to_add_peak").checked = false;
    document.getElementById("allow_click_to_add_peak").disabled = true;

    /**
     * Turn off checkbox of all other spectra
     */
    for (let i = 0; i < hsqc_spectra.length; i++) {
        if (i !== index) {
            /**
             * If spectrum is deleted or DOM element not created, these checkboxes are not available.
             * So we need to check if they are available
             */
            if (hsqc_spectra[i].spectrum_origin !== -3) {
                let sp = document.getElementById("show_peaks-" + i);
                if (sp) sp.checked = false;
                let sfp = document.getElementById("show_fitted_peaks-" + i);
                if (sfp) sfp.checked = false;
            }
        }
        /**
         * uncheck the checkbox of the current spectrum
         */
        else {
            if (flag === 'picked') {
                let sfp = document.getElementById("show_fitted_peaks-" + i);
                if (sfp) sfp.checked = false;
            }
            else if (flag === 'fitted') {
                let sp = document.getElementById("show_peaks-" + i);
                if (sp) sp.checked = false;
            }
        }
    }

    /**
     * If index is not -2, we need to uncheck the checkbox of pseudo 3D peaks
     */
    if (index !== -2) {
        let p3d = document.getElementById("show_pseudo3d_peaks");
        if (p3d) p3d.checked = false;
    }

    /**
     * -2 means pseudo 3D peaks
     */
    if (index == -2 && b_show) {
        current_spectrum_index_of_peaks = index;
        current_flag_of_peaks = 'fitted';
        show_peak_table();
        // If CEST analysis results are present, switch to highlight mode automatically
        if (typeof cest_multi_peak_indices !== 'undefined' && cest_multi_peak_indices.length > 0) {
            apply_multi_peak_highlights();
            let btnHeader = document.getElementById("button_peak_area_filter_multi");
            if (btnHeader) {
                btnHeader.style.display = 'inline-block';
                btnHeader.disabled = false;
                let total_peaks = (pseudo3d_fitted_peaks_object && pseudo3d_fitted_peaks_object.columns && pseudo3d_fitted_peaks_object.columns[0])
                    ? pseudo3d_fitted_peaks_object.columns[0].length : '';
                btnHeader.textContent = cest_filter_multi_peaks_only
                    ? `Show All Peaks (${total_peaks})`
                    : `Show ≥2 Peaks Only (${cest_multi_peak_indices.length})`;
            }
        }
        /**
         * flag is always 'fitted' for pseudo 3D peaks.
         * First define a dummy hsqc_spectrum object. When flag is fitted, main_plot will only use fitted_peaks of the spectrum
         */
        let pseudo3d_spectrum = new spectrum();
        pseudo3d_spectrum.fitted_peaks_object = pseudo3d_fitted_peaks_object;

        /**
         * If we have DOSY in column_headers, add it to peak_properties.
         */
        if (pseudo3d_fitted_peaks_object.column_headers.indexOf('DOSY') !== -1) {
            /**
             * Get all column_headers that starts with Z_A (such as Z_A0,Z_A1, ... )
             */
            let dosy_headers = pseudo3d_fitted_peaks_object.column_headers.filter(function (header) {
                return header.startsWith('Z_A');
            });

            /**
             * Make a header list
             */
            let header_list = ['INDEX', 'X_PPM', 'Y_PPM', 'HEIGHT', 'INDEX', 'ASS', 'DOSY'];

            /**
             * If with error estimation, add DOSY_STD 
             */
            if (pseudo3d_fitted_peaks_object.column_headers.indexOf('DOSY_STD') != -1) {
                header_list.push('DOSY_STD');
            }

            main_plot.add_peaks(pseudo3d_spectrum, 'fitted', header_list.concat(dosy_headers), 'SOLID');

            /**
             * For pseudo3D only, main_plot need to know the pseudo-3D plane 
             * name: "Gradient"
             * value: pseudo3d_fitted_peaks_object.gradients^2;
             * y_value: dosy_headers
             */

            main_plot.pseudo3d_plane_name = "Gradient";
            main_plot.pseudo3d_plane_value = pseudo3d_fitted_peaks_object.gradients.map(d => d * d);
            main_plot.pseudo3d_plane_y_value = dosy_headers;
            main_plot.pseudo3d_x_label = "Gradient^2";
            main_plot.pseudo3d_y_label = "ln(Z)";
            main_plot.pseudo3d_slope_factor = -1.0 / pseudo3d_fitted_peaks_object.scale_constant;

            main_plot.allow_hover_on_peaks(true);


            /**
             * Insert ASS and DOSY into HTML select with ID labels
             */
            update_label_select(['DOSY', 'HEIGHT']);

            color_map_list = ['HEIGHT', 'DOSY'];
            color_map_limit = [get_peak_limit(pseudo3d_fitted_peaks_object, 'HEIGHT'), get_peak_limit(pseudo3d_fitted_peaks_object, 'DOSY')];
            update_colormap_select();

        }
        else {
            main_plot.add_peaks(pseudo3d_spectrum, 'fitted', ['INDEX', 'X_PPM', 'Y_PPM', 'HEIGHT', 'INDEX', 'ASS'], 'SOLID');
            update_label_select(['HEIGHT']);
            color_map_list = ['HEIGHT'];
            color_map_limit = [get_peak_limit(pseudo3d_fitted_peaks_object, 'HEIGHT')];
            update_colormap_select();
            main_plot.allow_hover_on_peaks(false);
        }
    }

    else if (b_show) {
        current_spectrum_index_of_peaks = index;
        set_current_spectrum(index);
        current_flag_of_peaks = flag;
        let btnHeader = document.getElementById("button_peak_area_filter_multi");
        if (btnHeader) btnHeader.style.display = 'none';
        show_peak_table();

        /**
         * Get current lowest contour level of the spectrum
         */
        let level = hsqc_spectra[index].levels[main_plot.contour_lbs[index]];
        main_plot.set_peak_level(level);
        let level_negative = hsqc_spectra[index].negative_levels[main_plot.contour_lbs_negative[index]];
        main_plot.set_peak_level_negative(level_negative);

        if (flag === 'picked') {
            /**
             * Only for picked peaks of an experimental spectrum, allow user to make changes
             */
            if (hsqc_spectra[index].spectrum_origin === -1 || hsqc_spectra[index].spectrum_origin === -2 || hsqc_spectra[index].spectrum_origin >= 10000) {
                document.getElementById("allow_brush_to_remove").disabled = false;
                document.getElementById("allow_drag_and_drop").disabled = false;
                document.getElementById("allow_click_to_add_peak").disabled = false;
            }
        }

        // Remove old peaks first before adding new ones
        main_plot.remove_picked_peaks();

        console.log('[show_hide_peaks] Calling main_plot.add_peaks with flag:', flag, 'spectrum_index:', index);
        console.log('[show_hide_peaks] picked_peaks_object:', hsqc_spectra[index].picked_peaks_object ? 'exists' : 'null');
        if (hsqc_spectra[index].picked_peaks_object) {
            console.log('[show_hide_peaks] column_headers:', hsqc_spectra[index].picked_peaks_object.column_headers);
            console.log('[show_hide_peaks] columns:', hsqc_spectra[index].picked_peaks_object.columns.map(c => c.length + ' items'));
        }

        main_plot.add_peaks(hsqc_spectra[index], flag, ['INDEX', 'X_PPM', 'Y_PPM', 'HEIGHT', 'INDEX', 'ASS'], 'SOLID');
        update_label_select(['INDEX', 'HEIGHT']);
        color_map_list = ['HEIGHT'];
        let p_obj = (flag === 'fitted' && hsqc_spectra[index].fitted_peaks_object) ? hsqc_spectra[index].fitted_peaks_object : hsqc_spectra[index].picked_peaks_object;
        color_map_limit = [get_peak_limit(p_obj, 'HEIGHT')];
        update_colormap_select();
        main_plot.allow_hover_on_peaks(false);

        if (flag === 'fitted') {
            let recon_indices = [];
            if (hsqc_spectra[index] && hsqc_spectra[index].reconstructed_indices) {
                recon_indices = recon_indices.concat(hsqc_spectra[index].reconstructed_indices);
            }
            for (let i = 0; i < hsqc_spectra.length; i++) {
                if (hsqc_spectra[i] && hsqc_spectra[i].spectrum_origin === index && recon_indices.indexOf(i) === -1) {
                    recon_indices.push(i);
                }
            }
            if (hsqc_spectra[index] && hsqc_spectra[index].spectrum_origin >= 0 && hsqc_spectra[index].spectrum_origin < 10000) {
                if (recon_indices.indexOf(index) === -1) {
                    recon_indices.push(index);
                }
            }
            for (let r = 0; r < recon_indices.length; r++) {
                let r_idx = recon_indices[r];
                if (hsqc_spectra[r_idx]) {
                    hsqc_spectra[r_idx].visible = true;
                    if (hsqc_spectra[r_idx].contour_calculated === false) {
                        calculate_contour_for_spectrum(r_idx);
                    }
                    let r_cb = document.getElementById("show_recon-" + r_idx);
                    if (r_cb) r_cb.checked = true;
                }
            }
            if (main_plot) main_plot.redraw_contour();
        }
    }
    else {
        if (flag === 'fitted' && typeof index === 'number' && index >= 0 && hsqc_spectra[index]) {
            let recon_indices = [];
            if (hsqc_spectra[index].reconstructed_indices) {
                recon_indices = recon_indices.concat(hsqc_spectra[index].reconstructed_indices);
            }
            for (let i = 0; i < hsqc_spectra.length; i++) {
                if (hsqc_spectra[i] && hsqc_spectra[i].spectrum_origin === index && recon_indices.indexOf(i) === -1) {
                    recon_indices.push(i);
                }
            }
            if (hsqc_spectra[index].spectrum_origin >= 0 && hsqc_spectra[index].spectrum_origin < 10000) {
                if (recon_indices.indexOf(index) === -1) {
                    recon_indices.push(index);
                }
            }
            for (let r = 0; r < recon_indices.length; r++) {
                let r_idx = recon_indices[r];
                if (hsqc_spectra[r_idx]) {
                    hsqc_spectra[r_idx].visible = false;
                    let r_cb = document.getElementById("show_recon-" + r_idx);
                    if (r_cb) r_cb.checked = false;
                }
            }
            if (main_plot) main_plot.redraw_contour();
        }
        current_spectrum_index_of_peaks = -1; // -1 means no spectrum is selected. flag is not important
        main_plot.remove_picked_peaks();
        color_map_list = [];
        color_map_limit = [];
        update_colormap_select();
        main_plot.allow_hover_on_peaks(false);
        remove_peak_table();
    }
    /**
     * There is no need to redraw the contour plot
     */
    if (document.getElementById("show_peak_label").checked) update_peak_labels_from_controls();
}

/**
 * User clicked button to run dosy fitting
 */
function run_dosy() {
    /**
     * Convert space(s) delimited string (From dosy_gradient) to array of floats
     */
    let dosy_gradient_text = document.getElementById("dosy_gradient").value;
    let dosy_gradient_weight_text = document.getElementById("dosy_gradient_weight").value;
    let dosy_rescale = parseFloat(document.getElementById("dosy_rescale").value);
    let gradients = dosy_gradient_text.trim().split(/\s+/).map(Number).filter(function (value) { return !isNaN(value); });
    let weights = dosy_gradient_weight_text.trim().split(/\s+/).map(Number).filter(function (value) { return !isNaN(value); });

    /**
     * If size of gradients !== # of Z_A* field of pseudo3d_fitted_peaks_object
     */
    if (gradients.length !== pseudo3d_fitted_peaks_object.column_headers.filter(function (header) {
        return header.startsWith('Z_A') && !header.endsWith('_STD');
    }).length) {
        alert("Number of gradients must be equal to number of Z_A* fields in the peak list");
        return;
    }

    let dosy_result = pseudo3d_fitted_peaks_object.run_dosy_fitting(gradients, weights, dosy_rescale);

    /**
     * If pseudo3d_fitted_peaks_error is not empty, run dosy on them as well
     */
    if (typeof pseudo3d_fitted_peaks_error !== 'undefined' && pseudo3d_fitted_peaks_error.length !== 0) {
        for (let i = 0; i < pseudo3d_fitted_peaks_error.length; i++) {
            pseudo3d_fitted_peaks_error[i].run_dosy_fitting(gradients, weights, dosy_rescale);
        }
    }

    /**
     * Run error estimation on pseudo3d_fitted_peaks_error (calcualte RMSD of selected columns from pseudo3d_fitted_peaks_error)
     * Pre-step: Add Z_A1, Z_A2, Z_A3, upto Z_A{n} to pseudo3d_fitted_peaks_error, where n is the number of gradients - 1
     * then add DOSY column to the end
     */
    let selected_columns = [];
    for (let i = 1; i < gradients.length; i++) {
        selected_columns.push('Z_A' + i);
    }
    selected_columns.push('DOSY');

    dosy_error_est = new cpeaks();
    dosy_error_est.error_estimate(pseudo3d_fitted_peaks_error, selected_columns);

    /**
     * Attach the error estimation to the pseudo3d_fitted_peaks_object.
     * But first, remove previous _STD columns
     */
    pseudo3d_fitted_peaks_object.remove_error_columns();
    pseudo3d_fitted_peaks_object.append_columns(dosy_error_est);

    /**
     * Let user know DOSY result is ready
     */
    document.getElementById("dosy_result").textContent = dosy_result.message;

    /**
     * Redraw the peak table to show the updated DOSY and error columns
     */
    if (current_spectrum_index_of_peaks === -2) {
        // Peak table is currently showing pseudo3D peaks, redraw it
        show_peak_table();
    }
}

/**
 * Download pseudo 3D peak fitting result
 */
function download_pseudo3d() {
    let pseudo3d_fitted_peaks_tab = pseudo3d_fitted_peaks_object.save_peaks_tab();
    let blob = new Blob([pseudo3d_fitted_peaks_tab], { type: 'text/plain' });

    let url = URL.createObjectURL(blob);
    let a = document.createElement('a');
    a.href = url;
    a.download = "pseudo3d.tab";
    a.click();
}


/**
 * Generate a list of peaks in nmrPipe .tab format
 */
function download_peaks(spectrum_index, flag) {
    let file_buffer;

    if (flag === 'picked') {
        file_buffer = hsqc_spectra[spectrum_index].picked_peaks_object.save_peaks_tab();
    }
    else if (flag === 'fitted') {
        file_buffer = hsqc_spectra[spectrum_index].fitted_peaks_object.save_peaks_tab();
    }

    let blob = new Blob([file_buffer], { type: 'text/plain' });
    let url = URL.createObjectURL(blob);
    let a = document.createElement('a');
    a.href = url;
    a.download = hsqc_spectra[spectrum_index].filename + ".tab";
    a.click();

    /**
     * Remove the url and a
     */
    URL.revokeObjectURL(url);
    a.remove();
}

/**
 * Remove a reconstructed spectrum from the list and data.
 * This function will send a message to the contour worker,
 * The contour worker will send it back to the main thread 
 * then the main thread will call remove_spectrum(index) to remove the spectrum
 * This is to make sure that the contour plot is updated correctly (single thread for the contour plot)
 */
function remove_spectrum_caller(index) {
    /**
     * Send a message to the contour worker to remove the spectrum
     */
    my_contour_worker.postMessage({ remove_spectrum: index });
}

/**
 * 
 * ACtually remove a reconstructed spectrum from the list and data
 */
function remove_spectrum(index) {
    /**
     * Remove all children of the <li> element with id "spectrum-index"
     * but keep the <li> element, because main_plot.spectrum_order can't reduce the length
     * Also set it hidden
     */
    document.getElementById("spectrum-".concat(index)).innerHTML = "";
    document.getElementById("spectrum-".concat(index)).style.display = "none";

    /**
     * Because we make extensive use of spectrum index and we don't want to change the index of the spectrum
     * So we remove its data (array member only), but keep the object in the array
     */
    hsqc_spectra[index].raw_data = new Float32Array();
    hsqc_spectra[index].header = new Float32Array();
    hsqc_spectra[index].levels = [];
    hsqc_spectra[index].negative_levels = [];
    /**
     * Remove this spectrum from its original spectrum's reconstructed_indices
     */
    if (hsqc_spectra[index].spectrum_origin >= 0) {
        let origin_index = hsqc_spectra[index].spectrum_origin;
        hsqc_spectra[origin_index].reconstructed_indices.splice(hsqc_spectra[origin_index].reconstructed_indices.indexOf(index), 1);
    }

    hsqc_spectra[index].spectrum_origin = -3; // -3 means the spectrum is removed
    hsqc_spectra[index].visible = false; // set visible to false
    hsqc_spectra[index].picked_peaks_object = null;
    hsqc_spectra[index].fitted_peaks_object = null;

    /**
     * Remove its contour data from main_plot and redraw the contour plot
     */
    main_plot.levels_length[index] = [];
    main_plot.polygon_length[index] = [];
    main_plot.levels_length_negative[index] = [];
    main_plot.polygon_length_negative[index] = [];
    /**
     * Now remove main_plot.points (type is Float32Array)
     * from the  main_plot.points_start[index] main_plot.points_start[index+1]
     * (This means we also removed the negative contour points)
     */
    if (index === hsqc_spectra.length - 1) //last spectrum
    {
        main_plot.points = main_plot.points.slice(0, main_plot.points_start[index]);
    }
    else {
        const n_removed = main_plot.points_start[index + 1] - main_plot.points_start[index];
        main_plot.points = Float32Concat(main_plot.points.slice(0, main_plot.points_start[index]), main_plot.points.slice(main_plot.points_start[index + 1]));
        /**
         * We need to update main_plot.points_start and main_plot.points_start_negative from index+1
         */
        for (let i = index + 1; i < main_plot.points_start.length; i++) {
            main_plot.points_start[i] -= n_removed;
            main_plot.points_start_negative[i] -= n_removed;
        }
    }
    main_plot.points_start_negative[index] = main_plot.points_start[index];

    main_plot.redraw_contour();
    update_baseline_button_status(main_plot.current_spectral_index);
    update_all_minimized_spectra_display();
}


function apply_phase_correction_in_place(spectrum_obj, phase_deg) {
    const n_direct = spectrum_obj.n_direct;
    const n_indirect = spectrum_obj.n_indirect;
    const total_points = n_direct * n_indirect;

    const has_ri = spectrum_obj.datatype_direct === 0 && spectrum_obj.raw_data_ri.length === total_points;
    const has_ir = spectrum_obj.datatype_indirect === 0 && spectrum_obj.raw_data_ir.length === total_points;
    const has_ii = has_ri && has_ir && spectrum_obj.raw_data_ii.length === total_points;

    const p0_direct = phase_deg[0][0];
    const p1_direct = phase_deg[0][1];
    const p0_indirect = phase_deg[1][0];
    const p1_indirect = phase_deg[1][1];

    for (let ind = 0; ind < n_indirect; ind++) {
        const cos_indirect = Math.cos((p0_indirect + p1_indirect * (ind / n_indirect)) * Math.PI / 180.0);
        const sin_indirect = Math.sin((p0_indirect + p1_indirect * (ind / n_indirect)) * Math.PI / 180.0);

        for (let f = 0; f < n_direct; f++) {
            const idx = ind * n_direct + f;
            const cos_direct = Math.cos((p0_direct + p1_direct * (f / n_direct)) * Math.PI / 180.0);
            const sin_direct = Math.sin((p0_direct + p1_direct * (f / n_direct)) * Math.PI / 180.0);

            let rr = spectrum_obj.raw_data[idx];
            let ri = has_ri ? spectrum_obj.raw_data_ri[idx] : 0.0;
            let ir = has_ir ? spectrum_obj.raw_data_ir[idx] : 0.0;
            let ii = has_ii ? spectrum_obj.raw_data_ii[idx] : 0.0;

            // Direct phasing: rotate along direct-complex axis.
            {
                const rr_d = rr * cos_direct - ri * sin_direct;
                const ri_d = rr * sin_direct + ri * cos_direct;
                const ir_d = ir * cos_direct - ii * sin_direct;
                const ii_d = ir * sin_direct + ii * cos_direct;
                rr = rr_d;
                ri = ri_d;
                ir = ir_d;
                ii = ii_d;
            }

            // Indirect phasing: rotate along indirect-complex axis.
            {
                const rr_i = rr * cos_indirect - ir * sin_indirect;
                const ir_i = rr * sin_indirect + ir * cos_indirect;
                const ri_i = ri * cos_indirect - ii * sin_indirect;
                const ii_i = ri * sin_indirect + ii * cos_indirect;
                rr = rr_i;
                ir = ir_i;
                ri = ri_i;
                ii = ii_i;
            }

            spectrum_obj.raw_data[idx] = rr;
            if (has_ri) {
                spectrum_obj.raw_data_ri[idx] = ri;
            }
            if (has_ir) {
                spectrum_obj.raw_data_ir[idx] = ir;
            }
            if (has_ii) {
                spectrum_obj.raw_data_ii[idx] = ii;
            }
        }
    }

    // Keep min/max in sync for contour and UI scaling.
    let max_v = spectrum_obj.raw_data[0];
    let min_v = spectrum_obj.raw_data[0];
    for (let i = 1; i < spectrum_obj.raw_data.length; i++) {
        if (spectrum_obj.raw_data[i] > max_v) {
            max_v = spectrum_obj.raw_data[i];
        }
        if (spectrum_obj.raw_data[i] < min_v) {
            min_v = spectrum_obj.raw_data[i];
        }
    }
    spectrum_obj.spectral_max = max_v;
    spectrum_obj.spectral_min = min_v;
}

function refresh_contours_for_spectrum(index) {
    const s = hsqc_spectra[index];
    if (!s || s.contour_calculated === false) return;
    let spectrum_information = {
        n_direct: s.n_direct,
        n_indirect: s.n_indirect,
        levels: s.levels,
        spectrum_type: "full",
        spectrum_index: index,
        spectrum_origin: s.spectrum_origin,
        contour_sign: 0
    };
    my_contour_worker.postMessage({ response_value: s.raw_data, spectrum: spectrum_information });

    spectrum_information = {
        n_direct: s.n_direct,
        n_indirect: s.n_indirect,
        levels: s.negative_levels,
        spectrum_type: "full",
        spectrum_index: index,
        spectrum_origin: s.spectrum_origin,
        contour_sign: 1
    };
    my_contour_worker.postMessage({ response_value: s.raw_data, spectrum: spectrum_information });
}

function refresh_cross_sections_after_phase(index) {
    if (!main_plot || !main_plot.b_show_cross_section) {
        return;
    }

    let x_ppm = main_plot.vline_ppm;
    let y_ppm = main_plot.hline_ppm;
    if (x_ppm === null || y_ppm === null) {
        let max_pt = (typeof main_plot.get_maximal_spectrum_point === "function") ? main_plot.get_maximal_spectrum_point() : null;
        if (x_ppm === null) {
            x_ppm = (max_pt && max_pt.x_ppm !== undefined) ? max_pt.x_ppm : (main_plot.xscale[0] + main_plot.xscale[1]) / 2.0;
        }
        if (y_ppm === null) {
            y_ppm = (max_pt && max_pt.y_ppm !== undefined) ? max_pt.y_ppm : (main_plot.yscale[0] + main_plot.yscale[1]) / 2.0;
        }
    }

    const single_manual_mode = (hsqc_spectra[index].spectrum_origin == -2 || hsqc_spectra[index].spectrum_origin == -1)
        && (current_reprocess_spectrum_index == index || hsqc_spectra.length == 1);

    if (single_manual_mode && hsqc_spectra[index].visible !== false) {
        main_plot.setup_cross_line_from_ppm(x_ppm, y_ppm, index, 1);
        return;
    }

    main_plot.show_cross_section(x_ppm, y_ppm);
}

/**
 * When flag ==0, apply manual phase correction
 * Get current manual phase correction values from main_plot
 * apply it to current spectrum.
 * If it is form fid, update the fid_process_parameters as well
 * 
 * When flag ==1, run automatic phase correction
 * @returns 
 */
async function run_ann_phase_correction_for_spectrum(s, options) {
    if (!s || !s.raw_data_ri || s.raw_data_ri.length === 0) {
        return null;
    }

    const opts = options || {};
    const numRounds = opts.numRounds !== undefined ? opts.numRounds : 2;

    const original_console_log = console.log;
    const original_console_error = console.error;
    const log_div = document.getElementById("log");

    // Redirect console.log and console.error to the log div during processing
    const redirect_log = function (...args) {
        original_console_log.apply(console, args);
        if (log_div) {
            log_div.value += args.map(arg => typeof arg === 'object' ? JSON.stringify(arg) : arg).join(' ') + "\n";
            log_div.scrollTop = log_div.scrollHeight;
        }
    };
    const redirect_error = function (...args) {
        original_console_error.apply(console, args);
        if (log_div) {
            log_div.value += "[ERROR] " + args.map(arg => typeof arg === 'object' ? JSON.stringify(arg) : arg).join(' ') + "\n";
            log_div.scrollTop = log_div.scrollHeight;
        }
    };

    console.log = redirect_log;
    console.error = redirect_error;

    try {
        console.log(`Starting automatic 2D phase correction using ANN Model 17 (${numRounds} round(s))...`);
        let n_size = s.n_direct * s.n_indirect;
        if (s.datatype_direct === 0 && s.datatype_indirect === 0) {
            n_size *= 4;
        } else if (s.datatype_direct === 0 || s.datatype_indirect === 0) {
            n_size *= 2;
        }

        const data = new Float32Array(512 + n_size);
        let current_position = 0;
        if (s.header && s.header.length > 0) {
            data.set(s.header.subarray(0, Math.min(512, s.header.length)), current_position);
        }
        if (!(data[24] >= 1 && data[24] <= 4)) data[24] = 2;
        if (!(data[25] >= 1 && data[25] <= 4)) data[25] = 1;
        if (Math.round(data[24]) === 2 && (!(data[100] > 0) || !(data[119] > 0)) && s.frq1 > 0 && s.x_ppm_width > 0 && s.x_ppm_step < 0) {
            data[119] = s.frq1;
            data[100] = s.x_ppm_width * s.frq1;
            data[101] = ((s.x_ppm_start + (s.x_ppm_ref || 0)) - s.x_ppm_width - s.x_ppm_step) * s.frq1;
            if (!(data[218] > 0) && s.frq2 > 0) {
                data[218] = s.frq2;
                if (s.y_ppm_width > 0) data[229] = s.y_ppm_width * s.frq2;
            }
            if (data[16] === 0 && s.nucleus_direct) {
                const labelBytes = new TextEncoder().encode(String(s.nucleus_direct).slice(0, 8));
                new Uint8Array(data.buffer, 16 * 4, 8).set(labelBytes);
            }
        }
        data[55] = (s.datatype_indirect === 0) ? 0.0 : 1.0;
        data[56] = (s.datatype_direct === 0) ? 0.0 : 1.0;
        data[99] = s.n_direct;
        data[219] = (s.datatype_direct === 0 && s.datatype_indirect === 0) ? (s.n_indirect * 2) : s.n_indirect;
        data[221] = 0.0;
        current_position += 512;
        for (let i = 0; i < s.n_indirect; i++) {
            data.set(s.raw_data.subarray(i * s.n_direct, (i + 1) * s.n_direct), current_position);
            current_position += s.n_direct;

            if (s.datatype_direct === 0) {
                data.set(s.raw_data_ri.subarray(i * s.n_direct, (i + 1) * s.n_direct), current_position);
                current_position += s.n_direct;
            }
            if (s.datatype_indirect === 0) {
                data.set(s.raw_data_ir.subarray(i * s.n_direct, (i + 1) * s.n_direct), current_position);
                current_position += s.n_direct;
            }
            if (s.datatype_direct === 0 && s.datatype_indirect === 0) {
                data.set(s.raw_data_ii.subarray(i * s.n_direct, (i + 1) * s.n_direct), current_position);
                current_position += s.n_direct;
            }
        }

        const ft2ArrayBuffer = data.buffer;

        const { p0, p1, valid } = await Colmar2D.runTfjsPhaseCorrection(ft2ArrayBuffer, numRounds);

        if (!valid) {
            console.warn("[ANN Reprocess] Auto phase prediction returned NaN or invalid values. Falling back to 0.0 direct phase correction.");
            if (log_div) {
                log_div.value += "[WARNING] Auto phase prediction returned NaN or invalid values. Falling back to 0.0 direct phase correction.\n";
                log_div.scrollTop = log_div.scrollHeight;
            }
        } else {
            console.log(`[ANN Phase] Applied P0=${p0.toFixed(2)}°, P1=${p1.toFixed(2)}°`);
        }

        const phase_deg = [[p0, p1], [0.0, 0.0]];
        apply_phase_correction_in_place(s, phase_deg);

        // Update UI text boxes with total phase correction (WebAssembly phase + ANN phase prediction)
        let v0 = parseFloat(document.getElementById("phase_correction_direct_p0").value);
        if (!Number.isFinite(v0)) v0 = 0.0;
        const final_p0 = v0 + p0;

        let v1 = parseFloat(document.getElementById("phase_correction_direct_p1").value);
        if (!Number.isFinite(v1)) v1 = 0.0;
        const final_p1 = v1 + p1;

        document.getElementById("phase_correction_direct_p0").value = final_p0.toFixed(1);
        if (s.fid_process_parameters) {
            s.fid_process_parameters.phase_correction_direct_p0 = final_p0;
        }

        document.getElementById("phase_correction_direct_p1").value = final_p1.toFixed(1);
        if (s.fid_process_parameters) {
            s.fid_process_parameters.phase_correction_direct_p1 = final_p1;
        }

        document.getElementById("auto_direct").checked = false;
        if (s.fid_process_parameters) {
            s.fid_process_parameters.auto_direct = false;
            s.fid_process_parameters.ann_auto_direct = false;
        }
        if (document.getElementById("ann_auto_direct")) {
            document.getElementById("ann_auto_direct").checked = false;
        }

        document.getElementById("pc_info").innerText = "Phase correction: " + final_p0.toFixed(1) + " " + final_p1.toFixed(1) + " 0.0 0.0";
        return [p0, p1];
    } catch (error) {
        console.error("[ANN Reprocess] Error running pipeline:", error);
        return null;
    } finally {
        console.log = original_console_log;
        console.error = original_console_error;
    }
}

async function apply_current_pc_or_auto_pc(flag) {
    let current_ps = [[0.0, 0.0], [0.0, 0.0]]; //all 0.0 means auto phase correction
    if (flag == 0) {
        /**
         * Get the current PS from main_plot. array of 2 elements [p0,p1] in radian
         */
        current_ps = main_plot.get_phase_correction();
        /**
         * Convert to degree from radian
         */
        current_ps[0][0] *= 180.0 / Math.PI;
        current_ps[0][1] *= 180.0 / Math.PI;
        current_ps[1][0] *= 180.0 / Math.PI;
        current_ps[1][1] *= 180.0 / Math.PI;

        /**
         * If all are zero, do nothing
         */
        if (current_ps[0][0] === 0.0 && current_ps[0][1] === 0.0 && current_ps[1][0] === 0.0 && current_ps[1][1] === 0.0) {
            console.log('All phase correction are zero, do nothing');
            return;
        }


        /**
         * If main_plot.current_spectrum_index == current_reprocess_spectrum_index, we have fid data for the spectrum,
         * we need to update the phase correction for the fid data processing as well
         */
        if (main_plot.current_spectral_index === current_reprocess_spectrum_index) {
            let v;
            v = parseFloat(document.getElementById("phase_correction_direct_p0").value) + current_ps[0][0];
            document.getElementById("phase_correction_direct_p0").value = v.toFixed(1);
            hsqc_spectra[current_reprocess_spectrum_index].fid_process_parameters.phase_correction_direct_p0 = v;

            v = parseFloat(document.getElementById("phase_correction_direct_p1").value) + current_ps[0][1];
            document.getElementById("phase_correction_direct_p1").value = v.toFixed(1);
            hsqc_spectra[current_reprocess_spectrum_index].fid_process_parameters.phase_correction_direct_p1 = v;

            v = parseFloat(document.getElementById("phase_correction_indirect_p0").value) + current_ps[1][0];
            document.getElementById("phase_correction_indirect_p0").value = v.toFixed(1);
            hsqc_spectra[current_reprocess_spectrum_index].fid_process_parameters.phase_correction_indirect_p0 = v;

            v = parseFloat(document.getElementById("phase_correction_indirect_p1").value) + current_ps[1][1];
            document.getElementById("phase_correction_indirect_p1").value = v.toFixed(1);
            hsqc_spectra[current_reprocess_spectrum_index].fid_process_parameters.phase_correction_indirect_p1 = v;
            /**
             * To be safe, uncheck auto phase correction
             */
            document.getElementById("auto_direct").checked = false;
            document.getElementById("auto_indirect").checked = false;
            hsqc_spectra[current_reprocess_spectrum_index].fid_process_parameters.auto_direct = false;
            hsqc_spectra[current_reprocess_spectrum_index].fid_process_parameters.auto_indirect = false;
        }

        /**
         * Update span pc_info
         */
        document.getElementById("pc_info").innerText = "Phase correction: " + current_ps[0][0].toFixed(1) + " " + current_ps[0][1].toFixed(1) + " " + current_ps[1][0].toFixed(1) + " " + current_ps[1][1].toFixed(1);
    }

    /**
     * Run webass worker to apply phase correction.
     * First, pass the spectrum as a file. 
     */
    let index = get_pseudo3d_first_spectrum_index(main_plot.current_spectral_index);

    // Manual phase correction is fast enough to run on main thread.
    if (flag == 0) {
        apply_phase_correction_in_place(hsqc_spectra[index], current_ps);
        refresh_contours_for_spectrum(index);

        const s = hsqc_spectra[index];
        if (s && s.pseudo3d_children && s.pseudo3d_children.length > 0) {
            for (let i = 0; i < s.pseudo3d_children.length; i++) {
                const child_idx = s.pseudo3d_children[i];
                if (hsqc_spectra[child_idx]) {
                    apply_phase_correction_in_place(hsqc_spectra[child_idx], current_ps);
                    refresh_contours_for_spectrum(child_idx);
                }
            }
        }

        refresh_cross_sections_after_phase(index);
        document.getElementById("webassembly_message").innerText = "";
        return;
    }

    if (flag == 1) {
        const msgDiv = document.getElementById("webassembly_message");
        if (msgDiv) {
            msgDiv.innerText = "Loading TF.js model and running automatic phase correction pipeline...";
        }
        const phases = await run_ann_phase_correction_for_spectrum(hsqc_spectra[index]);
        if (phases) {
            const s = hsqc_spectra[index];
            if (s && s.pseudo3d_children && s.pseudo3d_children.length > 0) {
                for (let i = 0; i < s.pseudo3d_children.length; i++) {
                    const child_idx = s.pseudo3d_children[i];
                    if (hsqc_spectra[child_idx]) {
                        apply_phase_correction_in_place(hsqc_spectra[child_idx], [[phases[0], phases[1]], [0.0, 0.0]]);
                        refresh_contours_for_spectrum(child_idx);
                    }
                }
            }
        }
        refresh_contours_for_spectrum(index);
        refresh_cross_sections_after_phase(index);

        if (msgDiv) {
            msgDiv.innerText = "Automatic Phase Correction Complete!";
            clear_webassembly_message_after_delay(5000);
        }
    }
}

/**
 * Flip indirect dimension for a given spectrum index, all spectra belonging to the same
 * pseudo-3D experiment, and any associated reconstructed spectra, in frequency domain
 * without re-processing from time domain FID.
 * @param {number} spec_index - Index of the spectrum to flip
 */
function flip_indirect_dimension_for_spectrum(spec_index) {
    if (typeof hsqc_spectra === "undefined" || !hsqc_spectra || hsqc_spectra.length === 0) {
        console.warn("flip_indirect_dimension_for_spectrum: No spectra available.");
        return;
    }
    if (spec_index < 0 || spec_index >= hsqc_spectra.length || !hsqc_spectra[spec_index] || hsqc_spectra[spec_index].spectrum_origin === -3) {
        console.warn("flip_indirect_dimension_for_spectrum: No valid spectrum at index", spec_index);
        return;
    }

    // 1. If spec_index is a reconstructed spectrum (0 <= spectrum_origin < 10000),
    //    resolve to its source experimental spectrum first.
    let exp_index = spec_index;
    const init_spec = hsqc_spectra[spec_index];
    if (init_spec.spectrum_origin >= 0 && init_spec.spectrum_origin < 10000) {
        const orig = init_spec.spectrum_origin;
        if (hsqc_spectra[orig] && hsqc_spectra[orig].spectrum_origin !== -3) {
            exp_index = orig;
        }
    }

    // 2. Resolve the first plane of the pseudo-3D experiment (if part of pseudo-3D).
    const index = (typeof get_pseudo3d_first_spectrum_index === "function")
        ? get_pseudo3d_first_spectrum_index(exp_index)
        : exp_index;
    if (index === -1 || !hsqc_spectra[index] || !hsqc_spectra[index].raw_data || hsqc_spectra[index].raw_data.length === 0) {
        console.warn("flip_indirect_dimension_for_spectrum: No valid spectrum at index", spec_index);
        return;
    }

    // 3. Collect all experimental planes that belong to the same pseudo-3D experiment.
    const s = hsqc_spectra[index];
    const exp_indices = [index];
    const add_exp_index = (idx) => {
        if (typeof idx === "number" && idx >= 0 && idx < hsqc_spectra.length && hsqc_spectra[idx] && hsqc_spectra[idx].spectrum_origin !== -3) {
            if (exp_indices.indexOf(idx) === -1) {
                exp_indices.push(idx);
            }
        }
    };

    if (s && Array.isArray(s.pseudo3d_children)) {
        for (let i = 0; i < s.pseudo3d_children.length; i++) {
            add_exp_index(s.pseudo3d_children[i]);
        }
    }
    for (let i = 0; i < hsqc_spectra.length; i++) {
        const cand = hsqc_spectra[i];
        if (!cand || cand.spectrum_origin === -3) continue;
        // Skip reconstructed spectra when gathering experimental pseudo-3D planes
        if (cand.spectrum_origin >= 0 && cand.spectrum_origin < 10000) continue;
        if (cand.spectrum_origin === 10000 + index || cand.parent === index ||
            (typeof get_pseudo3d_first_spectrum_index === "function" && get_pseudo3d_first_spectrum_index(i) === index)) {
            add_exp_index(i);
        }
    }

    // 4. Collect all reconstructed spectra associated with any of the experimental planes.
    const recon_indices = [];
    const add_recon_index = (r_idx) => {
        if (typeof r_idx === "number" && r_idx >= 0 && r_idx < hsqc_spectra.length && hsqc_spectra[r_idx] && hsqc_spectra[r_idx].spectrum_origin !== -3) {
            if (exp_indices.indexOf(r_idx) === -1 && recon_indices.indexOf(r_idx) === -1) {
                recon_indices.push(r_idx);
            }
        }
    };

    for (let e = 0; e < exp_indices.length; e++) {
        const e_idx = exp_indices[e];
        const e_spec = hsqc_spectra[e_idx];
        if (e_spec && Array.isArray(e_spec.reconstructed_indices)) {
            for (let r = 0; r < e_spec.reconstructed_indices.length; r++) {
                add_recon_index(e_spec.reconstructed_indices[r]);
            }
        }
        for (let i = 0; i < hsqc_spectra.length; i++) {
            const cand = hsqc_spectra[i];
            if (!cand || cand.spectrum_origin === -3) continue;
            if (cand.spectrum_origin === e_idx ||
                (cand.spectrum_origin >= 0 && cand.spectrum_origin < 10000 && cand.parent === e_idx)) {
                add_recon_index(i);
            }
        }
    }
    if (init_spec.spectrum_origin >= 0 && init_spec.spectrum_origin < 10000) {
        add_recon_index(spec_index);
    }

    const target_indices = exp_indices.concat(recon_indices);
    const flipped_peak_objects = new Set();
    const toggled_fid_params = new Set();

    // 5. Flip each target spectrum and its unique peak objects
    for (let i = 0; i < target_indices.length; i++) {
        const t_idx = target_indices[i];
        const spec = hsqc_spectra[t_idx];
        if (!spec || !spec.raw_data || spec.raw_data.length === 0) continue;

        if (typeof spec.flip_indirect === "function") {
            spec.flip_indirect(false);
        }

        if (spec.picked_peaks_object && !flipped_peak_objects.has(spec.picked_peaks_object)) {
            if (typeof spec.picked_peaks_object.flip_indirect === "function") {
                spec.picked_peaks_object.flip_indirect(spec.n_indirect, spec.y_ppm_start, spec.y_ppm_step);
            }
            flipped_peak_objects.add(spec.picked_peaks_object);
        }
        if (spec.fitted_peaks_object && !flipped_peak_objects.has(spec.fitted_peaks_object)) {
            if (typeof spec.fitted_peaks_object.flip_indirect === "function") {
                spec.fitted_peaks_object.flip_indirect(spec.n_indirect, spec.y_ppm_start, spec.y_ppm_step);
            }
            flipped_peak_objects.add(spec.fitted_peaks_object);
        }

        // Toggle fid_process_parameters.neg_imaginary once per unique parameter object
        if (spec.fid_process_parameters && !toggled_fid_params.has(spec.fid_process_parameters)) {
            const currentVal = spec.fid_process_parameters.neg_imaginary;
            spec.fid_process_parameters.neg_imaginary = (currentVal === "yes") ? "no" : "yes";
            toggled_fid_params.add(spec.fid_process_parameters);
        }

        // Refresh contours
        if (spec.contour_calculated === true) {
            refresh_contours_for_spectrum(t_idx);
        } else if (spec.contour_calculated === false && spec.visible !== false) {
            if (typeof calculate_contour_for_spectrum === "function") {
                calculate_contour_for_spectrum(t_idx);
            }
        }
    }

    // 6. If this is a pseudo-3D experiment, also flip pseudo3d_fitted_peaks_object (and error objects) if present
    const is_p3d = exp_indices.length > 1 || (typeof is_pseudo3d_spectrum === "function" && is_pseudo3d_spectrum(index));
    if (is_p3d && typeof pseudo3d_fitted_peaks_object !== "undefined" && pseudo3d_fitted_peaks_object && !flipped_peak_objects.has(pseudo3d_fitted_peaks_object)) {
        if (typeof pseudo3d_fitted_peaks_object.flip_indirect === "function") {
            pseudo3d_fitted_peaks_object.flip_indirect(s.n_indirect, s.y_ppm_start, s.y_ppm_step);
        }
        flipped_peak_objects.add(pseudo3d_fitted_peaks_object);
        if (typeof pseudo3d_fitted_peaks_error !== "undefined" && Array.isArray(pseudo3d_fitted_peaks_error)) {
            for (let i = 0; i < pseudo3d_fitted_peaks_error.length; i++) {
                const errObj = pseudo3d_fitted_peaks_error[i];
                if (errObj && !flipped_peak_objects.has(errObj) && typeof errObj.flip_indirect === "function") {
                    errObj.flip_indirect(s.n_indirect, s.y_ppm_start, s.y_ppm_step);
                    flipped_peak_objects.add(errObj);
                }
            }
        }
    }

    // 7. Synchronize HTML checkbox if current spectrum has fid parameters
    if (index === current_reprocess_spectrum_index || hsqc_spectra.length === 1) {
        const negCheckbox = document.getElementById("neg_imaginary");
        if (negCheckbox) {
            negCheckbox.checked = !negCheckbox.checked;
        }
    }

    // 8. Refresh cross sections, projections, displayed peaks, and ratio heatmap
    if (typeof refresh_cross_sections_after_phase === "function") {
        refresh_cross_sections_after_phase(index);
    }
    if (typeof main_plot !== "undefined" && main_plot) {
        if (main_plot.b_show_projection && typeof main_plot.show_projection === "function") {
            main_plot.show_projection();
        }

        if (typeof current_spectrum_index_of_peaks !== "undefined") {
            if (current_spectrum_index_of_peaks >= 0 && target_indices.indexOf(current_spectrum_index_of_peaks) !== -1) {
                show_hide_peaks(current_spectrum_index_of_peaks, current_flag_of_peaks, true);
            } else if (current_spectrum_index_of_peaks === -2 && is_p3d && pseudo3d_fitted_peaks_object) {
                show_hide_peaks(-2, 'fitted', true);
            }
        }

        if (main_plot.contour_plot && main_plot.contour_plot.ratio_heatmap) {
            const hm = main_plot.contour_plot.ratio_heatmap;
            if (target_indices.indexOf(hm.index) !== -1 ||
                (hm.index_b !== undefined && target_indices.indexOf(hm.index_b) !== -1)) {
                if (typeof calculate_spectrum_ratio === "function") {
                    calculate_spectrum_ratio();
                }
            }
        }
    }

    const msgDiv = document.getElementById("webassembly_message") || document.getElementById("contour_message");
    const expCount = exp_indices.length;
    const reconCount = recon_indices.length;
    const specName = s.filename ? ` (${s.filename})` : "";
    const reconSuffix = reconCount > 0
        ? ` and ${reconCount} reconstructed spectrum${reconCount > 1 ? "s" : ""}`
        : "";
    const msg = expCount > 1
        ? `Indirect dimension flipped for ${expCount} planes of pseudo-3D spectrum ${index + 1}${specName}${reconSuffix}.`
        : `Indirect dimension flipped for spectrum ${index + 1}${specName}${reconSuffix}.`;
    console.log(msg);
    if (msgDiv) {
        msgDiv.innerText = msg;
        if (typeof clear_webassembly_message_after_delay === "function") {
            clear_webassembly_message_after_delay(4000);
        }
    }
}

/**
 * Handle "Flip Indirect" button click on the frequency domain spectrum plot.
 */
function flip_indirect_dimension() {
    if (typeof main_plot === "undefined" || !main_plot) return;
    let current_idx = main_plot.current_spectral_index;
    if ((current_idx < 0 || current_idx >= hsqc_spectra.length) && hsqc_spectra && hsqc_spectra.length > 0) {
        current_idx = 0;
    }
    if (current_idx < 0 || !hsqc_spectra || current_idx >= hsqc_spectra.length) {
        console.warn("flip_indirect_dimension: No spectrum currently selected.");
        return;
    }
    flip_indirect_dimension_for_spectrum(current_idx);
}

/**
 * Clear the textarea log
 */
function clear_log() {
    document.getElementById("log").value = "";
}

/**
 * Save the current textarea log to a file
 */
function download_log() {
    let log = document.getElementById("log").value;
    let blob = new Blob([log], { type: 'text/plain' });
    let url = URL.createObjectURL(blob);
    let a = document.createElement('a');
    a.href = url;
    a.download = "log.txt";
    a.click();

    /**
     * Remove the url and a
     */
    URL.revokeObjectURL(url);
    a.remove();
}


function update_peak_labels_from_controls() {
    if (!main_plot) return;
    const numberValue = id => {
        const input = document.getElementById(id);
        return Number.isFinite(input.valueAsNumber) ? input.valueAsNumber : Number(input.defaultValue);
    };
    main_plot.update_peak_labels(
        document.getElementById("show_peak_label").checked && current_spectrum_index_of_peaks !== -1,
        numberValue("min_distance"),
        numberValue("max_distance"),
        numberValue("repulsive_force"),
        numberValue("peak_label_size"),
        document.getElementById("peak_color").value,
        document.getElementById("labels").value,
        document.getElementById("skip_unassigned_peak_labels").checked
    );
}

function update_label_select(labels) {
    /**
     * Remove all except 1st 
     */
    let selectElement = document.getElementById('labels');
    let i = selectElement.options.length - 1;
    while (i > 0) {
        selectElement.remove(i);
        i--;
    }

    for (let i = 0; i < labels.length; i++) {
        const option = document.createElement("option");
        option.value = labels[i];
        option.text = labels[i];
        selectElement.add(option);
    }
    document.getElementById("skip_unassigned_peak_labels").disabled = selectElement.value !== "ASS";
}

function update_colormap_select() {
    /**
     * Remove all except 1st (which is Solid: means solid color, not colormap
     */
    let selectElement = document.getElementById('peak_colormap');
    let i = selectElement.options.length - 1;
    while (i > 0) {
        selectElement.remove(i);
        i--;
    }
    for (let i = 0; i < color_map_list.length; i++) {
        const option = document.createElement("option");
        option.value = color_map_list[i];
        option.text = color_map_list[i];
        selectElement.add(option);
    }
}

function get_peak_limit(peak_object, header) {
    let values = peak_object.get_column_by_header(header);
    let min = values[0];
    let max = values[0];

    for (let i = 1; i < values.length; i++) {
        if (values[i] < min) {
            min = values[i];
        }
        if (values[i] > max) {
            max = values[i];
        }
    }
    return [min, max];
}

/**
 * User click on the button to reprocess the spectrum
 */
function reprocess_spectrum(self, spectrum_index) {
    function set_fid_parameters(fid_process_parameters) {
        if (!fid_process_parameters) return;
        if (fid_process_parameters.water_suppression !== undefined) document.getElementById("water_suppression").checked = fid_process_parameters.water_suppression;
        // baseline form controls removed, bypass restoring polynomial order to form
        if (fid_process_parameters.apodization_direct !== undefined) document.getElementById("apodization_direct").value = fid_process_parameters.apodization_direct;
        if (fid_process_parameters.zf_direct !== undefined) document.getElementById("zf_direct").value = fid_process_parameters.zf_direct;
        if (fid_process_parameters.phase_correction_direct_p0 !== undefined) document.getElementById("phase_correction_direct_p0").value = fid_process_parameters.phase_correction_direct_p0;
        if (fid_process_parameters.phase_correction_direct_p1 !== undefined) document.getElementById("phase_correction_direct_p1").value = fid_process_parameters.phase_correction_direct_p1;
        if (fid_process_parameters.auto_direct !== undefined) document.getElementById("auto_direct").checked = fid_process_parameters.auto_direct;
        if (document.getElementById("ann_auto_direct")) {
            document.getElementById("ann_auto_direct").checked = fid_process_parameters.ann_auto_direct || false;
        }
        if (fid_process_parameters.delete_direct !== undefined) document.getElementById("delete_imaginary").checked = fid_process_parameters.delete_direct;
        if (fid_process_parameters.extract_direct_from !== undefined) document.getElementById("extract_direct_from").value = fid_process_parameters.extract_direct_from;
        if (fid_process_parameters.extract_direct_to !== undefined) document.getElementById("extract_direct_to").value = fid_process_parameters.extract_direct_to;
        if (fid_process_parameters.apodization_indirect !== undefined) document.getElementById("apodization_indirect").value = fid_process_parameters.apodization_indirect;
        if (fid_process_parameters.zf_indirect !== undefined) document.getElementById("zf_indirect").value = fid_process_parameters.zf_indirect;
        if (fid_process_parameters.phase_correction_indirect_p0 !== undefined) document.getElementById("phase_correction_indirect_p0").value = fid_process_parameters.phase_correction_indirect_p0;
        if (fid_process_parameters.phase_correction_indirect_p1 !== undefined) document.getElementById("phase_correction_indirect_p1").value = fid_process_parameters.phase_correction_indirect_p1;
        if (fid_process_parameters.auto_indirect !== undefined) document.getElementById("auto_indirect").checked = fid_process_parameters.auto_indirect;
        if (fid_process_parameters.delete_indirect !== undefined) document.getElementById("delete_imaginary_indirect").checked = fid_process_parameters.delete_indirect;
        if (fid_process_parameters.neg_imaginary !== undefined) document.getElementById("neg_imaginary").checked = fid_process_parameters.neg_imaginary === "yes" ? true : false;
    }

    function set_default_fid_parameters() {
        restore_fid_parameters_to_default();
        has_processed_fid = false;
    }
    /**
     * Get button text
     */
    let button_text = self.innerText;
    /**
     * If the button text is "Edit FID processing", we need to prepare for reprocess the spectrum
     */
    if (button_text === "Edit FID processing") {
        /**
         * Expand fid_file_area if minimized so the user can see parameters and Reprocess button
         */
        let btn_min = document.getElementById("button_minimize_fid_area");
        if (btn_min && btn_min.innerText.trim() === "+") {
            minimize_fid_area(btn_min);
        }

        /**
         * hide input fid files
         */
        document.getElementById("input_files").style.display = "none";

        /**
         * Set hsqc_spectra[spectrum_index] as the current spectrum
         */
        document.getElementById("spectrum-" + spectrum_index).querySelector("div").style.backgroundColor = "lightblue";
        document.getElementById("input_options").style.backgroundColor = "lightblue";
        /**
         * Change button text to "Quit editing"
         */
        self.innerText = "Quit editing";
        self.title = "Leave FID parameter editing mode and restore the default FID processing section. The spectrum is left unchanged.";
        /**
         * Hide div "file_area" and "input_files" (of fid_file_area). 
         * Change the button "button_fid_process" text to "Reprocess"
         */
        document.getElementById("file_area").style.display = "none";
        document.getElementById("input_files").style.display = "none";
        document.getElementById("button_fid_process").value = "Reprocess";

        /**
         * Set html elements with the fid_process_parameters of the spectrum
         */
        set_fid_parameters(hsqc_spectra[spectrum_index].fid_process_parameters);

        /**
         * Switch to cross section mode for current spectrum by simulating a click event
         */
        current_reprocess_spectrum_index = spectrum_index;
        if (main_plot) main_plot.current_reprocess_spectrum_index = spectrum_index;
        set_current_spectrum(spectrum_index);
        document.dispatchEvent(new CustomEvent("colmar:fid-edit-started"));


        /**
         * Enable apply_phase_correction button
         */
        document.getElementById("button_apply_ps").disabled = false;
    }
    else {
        /**
         * Undo hide of input fid files
         */
        document.getElementById("input_files").style.display = "flex";

        /**
         * Reset the spectrum color
         */
        document.getElementById("spectrum-" + spectrum_index).style.backgroundColor = "white";
        document.getElementById("input_options").style.backgroundColor = "white";
        /**
         * Change button text back to "Edit FID processing"
         */
        self.innerText = "Edit FID processing";
        self.title = "Load this spectrum's FID data and its previous processing parameters back into the FID processing section above, so you can adjust them. This does NOT reprocess anything yet; click the \"Reprocess\" button in that section to run the processing again.";
        /**
         * Show div "file_area" and "input_files" (of fid_file_area).
         * Change the button "button_fid_process"text back to "Upload experimental files and process"
         */
        document.getElementById("file_area").style.display = "block";
        document.getElementById("input_files").style.display = "flex";
        document.getElementById("button_fid_process").value = "Upload experimental files and process";
        current_reprocess_spectrum_index = -1;
        if (main_plot) main_plot.current_reprocess_spectrum_index = -1;

        /**
         * Restore default values for html elements
         */
        set_default_fid_parameters();
        /**
         * Disable apply_phase_correction button
         */
        document.getElementById("button_apply_ps").disabled = true;
    }
}

/**
 * Onclick event from save button
*/
function save_to_file() {
    try {
        const include_fid_data = document.getElementById("save_fid_data") ? document.getElementById("save_fid_data").checked : false;

        /**
         * Step 1, prepare the json data. Convert hsqc_spectra to a hsqc_spectra_copy
         * where in each spectrum object, we call create_shallow_copy_wo_float32 to have a shallow (modified) copy of the spectrum
         */
        let hsqc_spectra_copy = [];
        for (let i = 0; i < hsqc_spectra.length; i++) {
            let spectrum_copy = hsqc_spectra[i].create_shallow_copy_wo_float32(include_fid_data);
            hsqc_spectra_copy.push(spectrum_copy);
        }

        if (pseudo3d_fitted_peaks_object !== null) {
            let cestOffsetsInput = document.getElementById("cest_offsets");
            if (cestOffsetsInput && cestOffsetsInput.value.trim().length > 0) {
                pseudo3d_fitted_peaks_object.cest_offsets = cestOffsetsInput.value.trim();
            }
            let cestB1Input = document.getElementById("cest_b1");
            if (cestB1Input && cestB1Input.value.trim().length > 0) {
                pseudo3d_fitted_peaks_object.cest_b1 = parseFloat(cestB1Input.value);
            }
            let timeT1Input = document.getElementById("time_t1");
            if (timeT1Input && timeT1Input.value.trim().length > 0) {
                pseudo3d_fitted_peaks_object.time_t1 = parseFloat(timeT1Input.value);
            }
            pseudo3d_fitted_peaks_object.cest_multi_peak_indices = cest_multi_peak_indices;
        }

        let currPeakObj = (typeof get_current_peak_object === 'function') ? get_current_peak_object() : null;
        let saved_chemex_results = (pseudo3d_fitted_peaks_object && pseudo3d_fitted_peaks_object.chemex_results)
            ? pseudo3d_fitted_peaks_object.chemex_results
            : ((currPeakObj && currPeakObj.chemex_results) ? currPeakObj.chemex_results : null);

        let to_save = {
            hsqc_spectra: hsqc_spectra_copy,
            pseudo3d_fitted_peaks_object: pseudo3d_fitted_peaks_object,
            pseudo3d_fitted_peaks_error: pseudo3d_fitted_peaks_error,
            cest_multi_peak_indices: cest_multi_peak_indices,
            chemex_results: saved_chemex_results
        };

        /**
         * Step 2, prepare the binaryData, which is a concatenation of all 
         *  header, raw_data, raw_data_ri, raw_data_ir, raw_data_ii in all hsqc_spectra elements,
         *  and raw FID time-domain file buffers if include_fid_data is true
         */
        let totalFloat32Length = 0;
        let totalFidBytes = 0;
        for (let i = 0; i < hsqc_spectra.length; i++) {
            const s = hsqc_spectra[i];
            totalFloat32Length += (s.header ? s.header.length : 0) +
                (s.raw_data ? s.raw_data.length : 0) +
                (s.raw_data_ri ? s.raw_data_ri.length : 0) +
                (s.raw_data_ir ? s.raw_data_ir.length : 0) +
                (s.raw_data_ii ? s.raw_data_ii.length : 0);
            if (include_fid_data && s.fid_process_parameters && Array.isArray(s.fid_process_parameters.file_data)) {
                for (let f = 0; f < s.fid_process_parameters.file_data.length; f++) {
                    const fb = s.fid_process_parameters.file_data[f];
                    if (fb) {
                        totalFidBytes += (fb.byteLength !== undefined ? fb.byteLength : (fb.length || 0));
                    }
                }
            }
        }

        const jsonString = JSON.stringify(to_save);
        const jsonBytes = new TextEncoder().encode(jsonString);
        const jsonLength = jsonBytes.length;

        // Create a DataView to write the length as an Int32:
        const lengthBuffer = new ArrayBuffer(4);
        const lengthView = new DataView(lengthBuffer);
        lengthView.setInt32(0, jsonLength, true); // true for little-endian

        // Combine length, JSON, and binary data:
        const totalBinaryBytes = totalFloat32Length * Float32Array.BYTES_PER_ELEMENT + totalFidBytes;
        const combinedBuffer = new ArrayBuffer(4 + jsonLength + totalBinaryBytes);
        const combinedView = new Uint8Array(combinedBuffer);

        combinedView.set(new Uint8Array(lengthBuffer), 0);
        combinedView.set(jsonBytes, 4);

        /**
         * Step 3, copy all binary data into combinedView
         */
        let offset = 4 + jsonLength;
        for (let i = 0; i < hsqc_spectra.length; i++) {
            const s = hsqc_spectra[i];
            if (s.header && s.header.length > 0) {
                combinedView.set(new Uint8Array(s.header.buffer, s.header.byteOffset, s.header.byteLength), offset);
                offset += s.header.length * Float32Array.BYTES_PER_ELEMENT;
            }
            if (s.raw_data && s.raw_data.length > 0) {
                combinedView.set(new Uint8Array(s.raw_data.buffer, s.raw_data.byteOffset, s.raw_data.byteLength), offset);
                offset += s.raw_data.length * Float32Array.BYTES_PER_ELEMENT;
            }
            if (s.raw_data_ri && s.raw_data_ri.length > 0) {
                combinedView.set(new Uint8Array(s.raw_data_ri.buffer, s.raw_data_ri.byteOffset, s.raw_data_ri.byteLength), offset);
                offset += s.raw_data_ri.length * Float32Array.BYTES_PER_ELEMENT;
            }
            if (s.raw_data_ir && s.raw_data_ir.length > 0) {
                combinedView.set(new Uint8Array(s.raw_data_ir.buffer, s.raw_data_ir.byteOffset, s.raw_data_ir.byteLength), offset);
                offset += s.raw_data_ir.length * Float32Array.BYTES_PER_ELEMENT;
            }
            if (s.raw_data_ii && s.raw_data_ii.length > 0) {
                combinedView.set(new Uint8Array(s.raw_data_ii.buffer, s.raw_data_ii.byteOffset, s.raw_data_ii.byteLength), offset);
                offset += s.raw_data_ii.length * Float32Array.BYTES_PER_ELEMENT;
            }
            if (include_fid_data && s.fid_process_parameters && Array.isArray(s.fid_process_parameters.file_data)) {
                for (let f = 0; f < s.fid_process_parameters.file_data.length; f++) {
                    const fb = s.fid_process_parameters.file_data[f];
                    if (fb) {
                        let u8 = (fb instanceof Uint8Array) ? fb :
                            (fb instanceof ArrayBuffer) ? new Uint8Array(fb) :
                            (ArrayBuffer.isView(fb)) ? new Uint8Array(fb.buffer, fb.byteOffset, fb.byteLength) : null;
                        if (u8 && u8.byteLength > 0) {
                            combinedView.set(u8, offset);
                            offset += u8.byteLength;
                        }
                    }
                }
            }
        }

        // Create Blob and download:
        const blob = new Blob([combinedBuffer], { type: "application/octet-stream" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = "colmarvista_save.bin";
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
    } catch (err) {
        console.error("Error saving session to file:", err);
        alert("Failed to save session: " + err.message);
    }
};

/**
 * Async function to load hsqc_spectra from a file
 */
async function loadBinaryAndJsonWithLength(arrayBuffer) {

    const uint8Array = new Uint8Array(arrayBuffer);

    // Read the length of the JSON data (first 4 bytes)
    const jsonLength = new DataView(arrayBuffer).getInt32(0, true); // true for little-endian

    // Extract the JSON data
    const jsonBytes = uint8Array.slice(4, 4 + jsonLength);
    const jsonString = new TextDecoder().decode(jsonBytes);
    let to_save = JSON.parse(jsonString);

    hsqc_spectra = to_save.hsqc_spectra;
    pseudo3d_fitted_peaks_object = to_save.pseudo3d_fitted_peaks_object;
    if (typeof to_save.pseudo3d_fitted_peaks_error === 'undefined') {
        pseudo3d_fitted_peaks_error = [];
    }
    else {
        pseudo3d_fitted_peaks_error = to_save.pseudo3d_fitted_peaks_error;
    }

    // Reset UI state, peak tables, and plot arrays for a clean session load
    total_number_of_experimental_spectra = 0;
    current_spectrum_index_of_peaks = -1;
    current_flag_of_peaks = 'picked';
    cest_multi_peak_indices = [];
    if (typeof remove_peak_table === "function") {
        remove_peak_table();
    }

    let spectra_list_ol = document.getElementById("spectra_list_ol");
    if (spectra_list_ol) {
        spectra_list_ol.innerHTML = "";
    }

    let show_pseudo3d = document.getElementById("show_pseudo3d_peaks");
    if (show_pseudo3d) show_pseudo3d.checked = false;

    current_reprocess_spectrum_index = -1;
    if (main_plot) {
        main_plot.current_reprocess_spectrum_index = -1;
        if (typeof main_plot.set_spectra === "function") {
            main_plot.set_spectra(hsqc_spectra);
        }
        if (typeof main_plot.remove_picked_peaks === "function") {
            main_plot.remove_picked_peaks();
        }
        main_plot.polygon_length = [];
        main_plot.polygon_length_negative = [];
        main_plot.levels_length = [];
        main_plot.levels_length_negative = [];
        main_plot.colors = [];
        main_plot.colors_negative = [];
        main_plot.contour_lbs = [];
        main_plot.contour_lbs_negative = [];
        main_plot.spectral_information = [];
        main_plot.spectral_order = [];
        main_plot.points_start = [];
        main_plot.points_start_negative = [];
        main_plot.points = new Float32Array();
        main_plot.current_spectral_index = 0;
        main_plot.vline_ppm = null;
        main_plot.hline_ppm = null;
        if (hsqc_spectra[0]) {
            let x_range = [hsqc_spectra[0].x_ppm_start, hsqc_spectra[0].x_ppm_start + hsqc_spectra[0].x_ppm_step * hsqc_spectra[0].n_direct];
            let y_range = [hsqc_spectra[0].y_ppm_start, hsqc_spectra[0].y_ppm_start + hsqc_spectra[0].y_ppm_step * hsqc_spectra[0].n_indirect];
            if (typeof main_plot.zoom_to === "function") {
                main_plot.zoom_to(x_range, y_range);
            }
        }
    }

    /**
     * Helper to restore peak_profile prototype methods on deserialized peak_profiles
     */
    function rehydrate_cpeaks_profiles(peaks_obj) {
        if (!peaks_obj || !peaks_obj.peak_profiles || typeof peak_profile !== 'function') return;
        for (let k in peaks_obj.peak_profiles) {
            let prof = peaks_obj.peak_profiles[k];
            if (prof && typeof prof.fit_negative_pseudo_voigt_em !== 'function') {
                Object.setPrototypeOf(prof, peak_profile.prototype);
            }
        }
    }

    /**
     * Reattach methods defined in spectrum.js to all hsqc_spectra objects
     */
    for (let i = 0; i < hsqc_spectra.length; i++) {
        hsqc_spectra[i].spectrum_index = i;
        if (!hsqc_spectra[i].levels || !Array.isArray(hsqc_spectra[i].levels)) {
            hsqc_spectra[i].levels = [];
        }
        if (!hsqc_spectra[i].negative_levels || !Array.isArray(hsqc_spectra[i].negative_levels)) {
            hsqc_spectra[i].negative_levels = [];
        }
        if (!hsqc_spectra[i].spectrum_color) {
            hsqc_spectra[i].spectrum_color = rgbToHex(color_list[(i * 2) % color_list.length]);
        }
        if (!hsqc_spectra[i].spectrum_color_negative) {
            hsqc_spectra[i].spectrum_color_negative = rgbToHex(color_list[(i * 2 + 1) % color_list.length]);
        }
        /**
         * Loop all methods of class spectrum and attach them to the hsqc_spectra[i] object
         */
        if (typeof spectrum !== 'undefined' && spectrum.prototype) {
            let spectrum_methods = Object.getOwnPropertyNames(spectrum.prototype);
            for (let j = 0; j < spectrum_methods.length; j++) {
                if (spectrum_methods[j] !== 'constructor') {
                    hsqc_spectra[i][spectrum_methods[j]] = spectrum.prototype[spectrum_methods[j]];
                }
            }
        }

        /**
         * For hsqc_spectra[i].fitted_peaks_object and picked_peaks_object, we need to reattach methods as well
         */
        if (typeof cpeaks !== 'undefined' && cpeaks.prototype) {
            let peaks_methods = Object.getOwnPropertyNames(cpeaks.prototype);
            if (hsqc_spectra[i].picked_peaks_object !== null && hsqc_spectra[i].picked_peaks_object.column_headers && hsqc_spectra[i].picked_peaks_object.column_headers.length > 0) {
                for (let j = 0; j < peaks_methods.length; j++) {
                    if (peaks_methods[j] !== 'constructor') {
                        hsqc_spectra[i].picked_peaks_object[peaks_methods[j]] = cpeaks.prototype[peaks_methods[j]];
                    }
                }
            }
            if (hsqc_spectra[i].fitted_peaks_object !== null && hsqc_spectra[i].fitted_peaks_object.column_headers && hsqc_spectra[i].fitted_peaks_object.column_headers.length > 0) {
                for (let j = 0; j < peaks_methods.length; j++) {
                    if (peaks_methods[j] !== 'constructor') {
                        hsqc_spectra[i].fitted_peaks_object[peaks_methods[j]] = cpeaks.prototype[peaks_methods[j]];
                    }
                }
            }
        }
        rehydrate_cpeaks_profiles(hsqc_spectra[i].picked_peaks_object);
        rehydrate_cpeaks_profiles(hsqc_spectra[i].fitted_peaks_object);

        // Ensure parent and pseudo3d_children are properly tracked
        if (typeof hsqc_spectra[i].parent === "undefined" || hsqc_spectra[i].parent === null) {
            if (hsqc_spectra[i].spectrum_origin >= 10000) {
                hsqc_spectra[i].parent = hsqc_spectra[i].spectrum_origin - 10000;
            } else if (hsqc_spectra[i].pseudo3d_children && hsqc_spectra[i].pseudo3d_children.length > 0) {
                hsqc_spectra[i].parent = i;
            } else if (hsqc_spectra[i].spectrum_origin >= 0) {
                hsqc_spectra[i].parent = hsqc_spectra[i].spectrum_origin;
            } else {
                hsqc_spectra[i].parent = i;
            }
        }
        if (!hsqc_spectra[i].pseudo3d_children) {
            hsqc_spectra[i].pseudo3d_children = [];
        }
        if (!hsqc_spectra[i].reconstructed_indices) {
            hsqc_spectra[i].reconstructed_indices = [];
        }
        if (hsqc_spectra[i].spectrum_origin >= 10000) {
            let p_idx = hsqc_spectra[i].spectrum_origin - 10000;
            if (hsqc_spectra[p_idx] && hsqc_spectra[p_idx].pseudo3d_children) {
                if (hsqc_spectra[p_idx].pseudo3d_children.indexOf(i) === -1) {
                    hsqc_spectra[p_idx].pseudo3d_children.push(i);
                }
            }
        }
        if (hsqc_spectra[i].spectrum_origin >= 0 && hsqc_spectra[i].spectrum_origin < 10000) {
            let orig = hsqc_spectra[i].spectrum_origin;
            if (hsqc_spectra[orig]) {
                if (!hsqc_spectra[orig].reconstructed_indices) {
                    hsqc_spectra[orig].reconstructed_indices = [];
                }
                if (hsqc_spectra[orig].reconstructed_indices.indexOf(i) === -1) {
                    hsqc_spectra[orig].reconstructed_indices.push(i);
                }
            }
        }
    }

    /**
     * If pseudo3d_fitted_peaks_object is not null, we need to reattach methods as well
     */
    if (pseudo3d_fitted_peaks_object !== null) {
        if (typeof cpeaks !== 'undefined' && cpeaks.prototype) {
            let peaks_methods = Object.getOwnPropertyNames(cpeaks.prototype);
            for (let j = 0; j < peaks_methods.length; j++) {
                if (peaks_methods[j] !== 'constructor') {
                    pseudo3d_fitted_peaks_object[peaks_methods[j]] = cpeaks.prototype[peaks_methods[j]];
                    if (typeof pseudo3d_fitted_peaks_error !== 'undefined' && pseudo3d_fitted_peaks_error !== null) {
                        for (let i = 0; i < pseudo3d_fitted_peaks_error.length; i++) {
                            pseudo3d_fitted_peaks_error[i][peaks_methods[j]] = cpeaks.prototype[peaks_methods[j]];
                        }
                    }
                }
            }
        }
        rehydrate_cpeaks_profiles(pseudo3d_fitted_peaks_object);
    }

    /**
     * Set initial visibility and collapsed states:
     * First 5 planes (or non-pseudo3D) are visible and expanded;
     * 6th plane onwards in pseudo3D are initially hidden and collapsed to protect memory.
     */
    for (let i = 0; i < hsqc_spectra.length; i++) {
        if (is_pseudo3d_sixth_or_later(i)) {
            hsqc_spectra[i].visible = false;
            hsqc_spectra[i].contour_calculated = false;
            hsqc_spectra[i].default_collapsed = true;
        } else {
            hsqc_spectra[i].visible = true;
            hsqc_spectra[i].default_collapsed = false;
        }
    }

    // Now we need to extract the binary data
    let offset = 4 + jsonLength;
    for (let i = 0; i < hsqc_spectra.length; i++) {
        let h_len = hsqc_spectra[i].header_length || 0;
        let rd_len = hsqc_spectra[i].raw_data_length || 0;
        let ri_len = hsqc_spectra[i].raw_data_ri_length || 0;
        let ir_len = hsqc_spectra[i].raw_data_ir_length || 0;
        let ii_len = hsqc_spectra[i].raw_data_ii_length || 0;

        if (h_len > 0) {
            hsqc_spectra[i].header = new Float32Array(arrayBuffer.slice(offset, offset + h_len * Float32Array.BYTES_PER_ELEMENT));
            offset += h_len * Float32Array.BYTES_PER_ELEMENT;
        } else {
            hsqc_spectra[i].header = new Float32Array(0);
        }

        if (rd_len > 0) {
            hsqc_spectra[i].raw_data = new Float32Array(arrayBuffer.slice(offset, offset + rd_len * Float32Array.BYTES_PER_ELEMENT));
            offset += rd_len * Float32Array.BYTES_PER_ELEMENT;
        } else {
            hsqc_spectra[i].raw_data = new Float32Array(0);
        }

        if (ri_len > 0) {
            hsqc_spectra[i].raw_data_ri = new Float32Array(arrayBuffer.slice(offset, offset + ri_len * Float32Array.BYTES_PER_ELEMENT));
            offset += ri_len * Float32Array.BYTES_PER_ELEMENT;
        } else {
            hsqc_spectra[i].raw_data_ri = new Float32Array(0);
        }

        if (ir_len > 0) {
            hsqc_spectra[i].raw_data_ir = new Float32Array(arrayBuffer.slice(offset, offset + ir_len * Float32Array.BYTES_PER_ELEMENT));
            offset += ir_len * Float32Array.BYTES_PER_ELEMENT;
        } else {
            hsqc_spectra[i].raw_data_ir = new Float32Array(0);
        }

        if (ii_len > 0) {
            hsqc_spectra[i].raw_data_ii = new Float32Array(arrayBuffer.slice(offset, offset + ii_len * Float32Array.BYTES_PER_ELEMENT));
            offset += ii_len * Float32Array.BYTES_PER_ELEMENT;
        } else {
            hsqc_spectra[i].raw_data_ii = new Float32Array(0);
        }

        let fid_lengths = hsqc_spectra[i].fid_file_lengths || (hsqc_spectra[i].fid_process_parameters && hsqc_spectra[i].fid_process_parameters.fid_file_lengths);
        if (Array.isArray(fid_lengths) && fid_lengths.length > 0) {
            let restored_files = [];
            for (let f = 0; f < fid_lengths.length; f++) {
                let f_len = fid_lengths[f];
                if (f_len > 0) {
                    restored_files.push(new Uint8Array(arrayBuffer.slice(offset, offset + f_len)));
                    offset += f_len;
                } else {
                    restored_files.push(new Uint8Array(0));
                }
            }
            if (!hsqc_spectra[i].fid_process_parameters) {
                hsqc_spectra[i].fid_process_parameters = {};
            }
            hsqc_spectra[i].fid_process_parameters.file_data = restored_files;
            hsqc_spectra[i].spectrum_origin = -2;
        }

        if (typeof hsqc_spectra[i].calculate_projections === "function") {
            hsqc_spectra[i].calculate_projections();
        }
    }
    draw_spectrum_from_loading();
    if (hsqc_spectra.some(s => s && s.fid_process_parameters)) {
        has_processed_fid = true;
    }
    /**
     * process pseudo-3D buttons and dosy information
     */
    if (pseudo3d_fitted_peaks_object !== null) {
        if (pseudo3d_fitted_peaks_object.gradients && Array.isArray(pseudo3d_fitted_peaks_object.gradients)) {
            document.getElementById("dosy_gradient").value = pseudo3d_fitted_peaks_object.gradients.join(' ');
            document.getElementById("dosy_rescale").value = pseudo3d_fitted_peaks_object.scale_constant;
            document.getElementById("dosy_result").textContent = "Dosy result is available";
        }
        if (pseudo3d_fitted_peaks_object.cest_offsets !== undefined) {
            let cestOffsetsInput = document.getElementById("cest_offsets");
            if (cestOffsetsInput) cestOffsetsInput.value = pseudo3d_fitted_peaks_object.cest_offsets;
        }
        if (pseudo3d_fitted_peaks_object.cest_b1 !== undefined) {
            let cestB1Input = document.getElementById("cest_b1");
            if (cestB1Input) cestB1Input.value = pseudo3d_fitted_peaks_object.cest_b1;
        }
        if (pseudo3d_fitted_peaks_object.time_t1 !== undefined) {
            let timeT1Input = document.getElementById("time_t1");
            if (timeT1Input) timeT1Input.value = pseudo3d_fitted_peaks_object.time_t1;
        }
        document.getElementById("button_download_fitted_peaks").disabled = false;
        document.getElementById("show_pseudo3d_peaks").disabled = false;

        // Restore cest_multi_peak_indices
        if (Array.isArray(to_save.cest_multi_peak_indices) && to_save.cest_multi_peak_indices.length > 0) {
            cest_multi_peak_indices = to_save.cest_multi_peak_indices;
        } else if (Array.isArray(pseudo3d_fitted_peaks_object.cest_multi_peak_indices) && pseudo3d_fitted_peaks_object.cest_multi_peak_indices.length > 0) {
            cest_multi_peak_indices = pseudo3d_fitted_peaks_object.cest_multi_peak_indices;
        } else {
            cest_multi_peak_indices = [];
            if (pseudo3d_fitted_peaks_object.peak_profiles) {
                for (let k in pseudo3d_fitted_peaks_object.peak_profiles) {
                    let p = pseudo3d_fitted_peaks_object.peak_profiles[k];
                    if (p && p.fit_result && (p.fit_result.num_peaks >= 2 || (p.fit_result.peaks && p.fit_result.peaks.length >= 2))) {
                        let kNum = parseInt(k);
                        if (!isNaN(kNum) && !cest_multi_peak_indices.includes(kNum)) {
                            cest_multi_peak_indices.push(kNum);
                        }
                    }
                }
                cest_multi_peak_indices.sort((a, b) => a - b);
            }
        }

        // Restore chemex_results and peak_profile.chemex_fit
        if (!pseudo3d_fitted_peaks_object.chemex_results && to_save.chemex_results) {
            pseudo3d_fitted_peaks_object.chemex_results = to_save.chemex_results;
        }
        if (pseudo3d_fitted_peaks_object.chemex_results && pseudo3d_fitted_peaks_object.chemex_results.profiles) {
            let chemProf = pseudo3d_fitted_peaks_object.chemex_results.profiles;
            for (let resKey in chemProf) {
                let pNum = parseInt(resKey);
                if (!isNaN(pNum) && typeof pseudo3d_fitted_peaks_object.get_peak_profile === 'function') {
                    let profInst = pseudo3d_fitted_peaks_object.get_peak_profile(pNum);
                    if (profInst && !profInst.chemex_fit) {
                        profInst.chemex_fit = chemProf[resKey];
                    }
                }
            }
        }

        // Update pre-analysis UI & highlights
        if (cest_multi_peak_indices && cest_multi_peak_indices.length > 0) {
            let total_peaks = (pseudo3d_fitted_peaks_object.columns && pseudo3d_fitted_peaks_object.columns[0]) ? pseudo3d_fitted_peaks_object.columns[0].length : 0;
            let statusEl = document.getElementById("cest_pre_analysis_status");
            if (statusEl) {
                statusEl.innerHTML = `<strong>Pre-analysis complete:</strong> Found <b style="color: #e65100;">${cest_multi_peak_indices.length}</b> peak${cest_multi_peak_indices.length === 1 ? '' : 's'} with ≥2 components${total_peaks > 0 ? ` (out of ${total_peaks} peaks)` : ''}.`;
            }
            let btnFilter = document.getElementById("button_cest_filter_multi_peaks");
            if (btnFilter) {
                btnFilter.disabled = false;
                btnFilter.textContent = `Show ≥2 Peaks Only (${cest_multi_peak_indices.length})`;
            }
            let btnHeaderFilter = document.getElementById("button_peak_area_filter_multi");
            if (btnHeaderFilter) {
                btnHeaderFilter.style.display = 'inline-block';
                btnHeaderFilter.disabled = false;
                btnHeaderFilter.textContent = `Show ≥2 Peaks Only (${cest_multi_peak_indices.length})`;
                btnHeaderFilter.style.backgroundColor = "#fff3e0";
            }
            let btnGen = document.getElementById("button_gen_chemex_input");
            if (btnGen) btnGen.disabled = false;
            let btnRun = document.getElementById("button_run_chemex");
            if (btnRun) btnRun.disabled = false;

            apply_multi_peak_highlights();
        }

        // Update ChemEx UI
        if (pseudo3d_fitted_peaks_object.chemex_results) {
            let cr = pseudo3d_fitted_peaks_object.chemex_results;
            let gParams = (cr.fitted_params && cr.fitted_params.global) ? cr.fitted_params.global : {};
            let pb_val = (gParams.PB && typeof gParams.PB.value === 'number') ? gParams.PB.value : null;
            let kex_val = (gParams.KEX_AB && typeof gParams.KEX_AB.value === 'number') ? gParams.KEX_AB.value : null;
            let summaryStr = `ChemEx fit results loaded`;
            if (pb_val !== null) summaryStr += ` | pB: ${(pb_val * 100).toFixed(1)}%`;
            if (kex_val !== null) summaryStr += ` | kex: ${kex_val.toFixed(0)} s⁻¹`;
            let statusEl = document.getElementById("cest_result");
            if (statusEl) {
                statusEl.innerHTML = `<span style="color: #2e7d32; font-weight: bold;">${summaryStr}</span>`;
            }
            let btnDl = document.getElementById("button_download_cest");
            if (btnDl) btnDl.disabled = false;
        }
    }
};

function zoom_to_peak(index) {
    let peaks_object = get_current_peak_object();

    /**
     * Get the peak position (column X_PPM and Y_PPM)
     */
    let x_ppm = peaks_object.get_column_by_header('X_PPM')[index];
    let y_ppm = peaks_object.get_column_by_header('Y_PPM')[index];

    let x_ppm_scale = [x_ppm + 0.5, x_ppm - 0.5];
    let y_ppm_scale = [y_ppm + 5, y_ppm - 5];

    main_plot.zoom_to(x_ppm_scale, y_ppm_scale);

}


let current_selected_peak_row = null;
let current_selected_peak_index = null;
let current_pseudo3d_profile_peak_index = null;
let pseudo3d_profile_plot_instance = null;
let pseudo3d_profile_resize_observer = null;
let chemex_virtual_files_synced = false;
let sim_debounce_timer = null;
let sim_debounce_release = null;
let sim_panel_events_initialized = false;

function is_pseudo3d_active() {
    if (current_spectrum_index_of_peaks === -2) return true;
    let peaks_object = get_current_peak_object();
    if (peaks_object && peaks_object.column_headers) {
        let has_za = peaks_object.column_headers.some(h => h.startsWith('Z_A') && !h.endsWith('_STD'));
        if (has_za) return true;
    }
    if (typeof main_plot !== "undefined" && main_plot !== null && typeof is_pseudo3d_spectrum === "function") {
        if (is_pseudo3d_spectrum(main_plot.current_spectral_index)) return true;
    }
    return false;
}

function get_pseudo3d_peak_profile_data(peak_index, peaks_obj) {
    let peaks_object = peaks_obj || get_current_peak_object() || pseudo3d_fitted_peaks_object;
    let idx = peak_index - 1;
    let profile = [];

    // Method 1: If peaks_object has Z_A columns (fitted pseudo-3D peaks)
    if (peaks_object && peaks_object.column_headers) {
        let za_headers = [];
        peaks_object.column_headers.forEach((h, ndx) => {
            if (h.startsWith('Z_A') && !h.endsWith('_STD')) {
                za_headers.push({ name: h, colIndex: ndx });
            }
        });

        if (za_headers.length > 0 && idx >= 0 && peaks_object.columns[0] && idx < peaks_object.columns[0].length) {
            za_headers.forEach((h, planeIdx) => {
                let val = parseFloat(peaks_object.columns[h.colIndex][idx]);
                let stdVal = undefined;
                let stdHeader = h.name + '_STD';
                let stdColIdx = peaks_object.column_headers.indexOf(stdHeader);
                if (stdColIdx !== -1) {
                    let s = parseFloat(peaks_object.columns[stdColIdx][idx]);
                    if (!isNaN(s)) stdVal = s;
                }
                profile.push({
                    plane: planeIdx + 1,
                    label: h.name,
                    value: isNaN(val) ? 0 : val,
                    std: stdVal
                });
            });
            return profile;
        }
    }

    // Method 2: If hsqc_spectra has pseudo-3D child planes
    if (peaks_object && idx >= 0 && typeof hsqc_spectra !== "undefined" && hsqc_spectra && hsqc_spectra.length > 0) {
        let x_col = peaks_object.get_column_by_header('X_PPM');
        let y_col = peaks_object.get_column_by_header('Y_PPM');
        if (x_col && y_col && idx < x_col.length) {
            let x_ppm = x_col[idx];
            let y_ppm = y_col[idx];

            let active_spec_idx = (typeof main_plot !== "undefined" && main_plot !== null && main_plot.current_spectral_index !== undefined)
                ? main_plot.current_spectral_index : 0;
            let first_idx = get_pseudo3d_first_spectrum_index(active_spec_idx);
            let parent_spec = hsqc_spectra[first_idx] || hsqc_spectra[0];
            if (parent_spec && parent_spec.pseudo3d_children && parent_spec.pseudo3d_children.length > 0) {
                let plane_indices = [first_idx, ...parent_spec.pseudo3d_children];
                plane_indices.forEach((specIdx, pIdx) => {
                    let spec = hsqc_spectra[specIdx];
                    let val = 0;
                    if (spec && spec.raw_data && spec.n_direct && spec.n_indirect) {
                        let y_pos = Math.floor((y_ppm - spec.y_ppm_ref - spec.y_ppm_start) / spec.y_ppm_step);
                        let x_pos = Math.floor((x_ppm - spec.x_ppm_ref - spec.x_ppm_start) / spec.x_ppm_step);
                        if (x_pos >= 0 && x_pos < spec.n_direct && y_pos >= 0 && y_pos < spec.n_indirect) {
                            val = spec.raw_data[y_pos * spec.n_direct + x_pos];
                        }
                    }
                    profile.push({
                        plane: pIdx + 1,
                        label: 'Plane ' + (pIdx + 1),
                        value: val
                    });
                });
                return profile;
            }
        }
    }

    return profile;
}

/**
 * Map curveData generated from peak_profile (plane units 1..N) to Hz offsets
 * excluding reference points (|offset| >= 10,000 Hz) to prevent collapsing the X axis.
 */
function map_curve_data_to_offsets(curveData, explicit_x) {
    if (!curveData || !explicit_x || explicit_x.length === 0) return curveData;

    // Collect on-resonance planes (exclude reference points with |offset| >= 10,000 Hz)
    let on_res = [];
    for (let i = 0; i < explicit_x.length; i++) {
        if (Math.abs(explicit_x[i]) < 10000) {
            on_res.push({ plane: i + 1, offset: explicit_x[i] });
        }
    }
    if (on_res.length < 2) return curveData;

    function plane_to_offset(p) {
        if (p <= on_res[0].plane) return on_res[0].offset;
        if (p >= on_res[on_res.length - 1].plane) return on_res[on_res.length - 1].offset;
        for (let j = 0; j < on_res.length - 1; j++) {
            if (p >= on_res[j].plane && p <= on_res[j + 1].plane) {
                let span = on_res[j + 1].plane - on_res[j].plane;
                let frac = span > 0 ? (p - on_res[j].plane) / span : 0;
                return on_res[j].offset + frac * (on_res[j + 1].offset - on_res[j].offset);
            }
        }
        return on_res[on_res.length - 1].offset;
    }

    // Map total_curve points
    let mapped_total = [];
    if (curveData.total_curve) {
        for (let pt of curveData.total_curve) {
            if (pt.x >= on_res[0].plane && pt.x <= on_res[on_res.length - 1].plane) {
                mapped_total.push({
                    x: plane_to_offset(pt.x),
                    y: pt.y
                });
            }
        }
        mapped_total.sort((a, b) => b.x - a.x);
    }

    // Map components
    let mapped_components = [];
    if (curveData.components) {
        for (let comp of curveData.components) {
            let mapped_pts = [];
            for (let pt of comp.points) {
                if (pt.x >= on_res[0].plane && pt.x <= on_res[on_res.length - 1].plane) {
                    mapped_pts.push({
                        x: plane_to_offset(pt.x),
                        y: pt.y
                    });
                }
            }
            mapped_pts.sort((a, b) => b.x - a.x);
            mapped_components.push({
                ...comp,
                points: mapped_pts
            });
        }
    }

    // Map peak centers
    let mapped_centers = [];
    if (curveData.peak_centers) {
        for (let pc of curveData.peak_centers) {
            let halfW = (pc.fwhm || 2.0) / 2.0;
            let fwhm_hz = Math.abs(plane_to_offset(pc.x0 + halfW) - plane_to_offset(pc.x0 - halfW));
            mapped_centers.push({
                ...pc,
                x0: plane_to_offset(pc.x0),
                fwhm: (fwhm_hz && !isNaN(fwhm_hz) && fwhm_hz > 0) ? fwhm_hz : pc.fwhm
            });
        }
    }

    let min_off = on_res[0].offset;
    let max_off = on_res[on_res.length - 1].offset;
    if (min_off > max_off) {
        let tmp = min_off; min_off = max_off; max_off = tmp;
    }

    return {
        ...curveData,
        total_curve: mapped_total,
        components: mapped_components,
        peak_centers: mapped_centers,
        fit_range: [min_off, max_off]
    };
}

/**
 * Retrieve 1H spectrometer frequency (MHz), 15N indirect dimension carrier (ppm),
 * and calculated 15N Larmor frequency (MHz) using IUPAC ratio 0.101329118.
 * Formula for ppm: ppm = carrier + (offset_hz / n15_mhz)
 */
function get_cest_spectrometer_params() {
    let h_larmor_frq = 600.0;
    let carrier = 118.5;
    let s = null;
    if (typeof main_plot !== 'undefined' && main_plot && typeof main_plot.current_spectral_index === 'number' && main_plot.current_spectral_index >= 0) {
        if (typeof hsqc_spectra !== 'undefined' && hsqc_spectra && hsqc_spectra[main_plot.current_spectral_index]) {
            s = hsqc_spectra[main_plot.current_spectral_index];
        }
    }
    if (!s && typeof hsqc_spectra !== 'undefined' && hsqc_spectra && hsqc_spectra[0]) {
        s = hsqc_spectra[0];
    }
    if (s) {
        if (typeof s.frq1 === 'number' && s.frq1 > 50.0) {
            h_larmor_frq = s.frq1;
        } else if (s.header && s.header.length >= 220 && s.header[119] > 50.0) {
            h_larmor_frq = s.header[119];
        }
        if (s.header && s.header.length >= 220 && s.header[67] > 10.0 && s.header[67] < 200.0) {
            carrier = s.header[67];
        } else if (typeof s.y_ppm_start === 'number' && typeof s.y_ppm_step === 'number' && s.n_indirect) {
            carrier = s.y_ppm_start + (s.y_ppm_step * s.n_indirect) / 2.0;
        } else if (typeof s.y_ppm_start === 'number' && typeof s.y_ppm_end === 'number') {
            carrier = (s.y_ppm_start + s.y_ppm_end) / 2.0;
        }
    }
    let n15_mhz = h_larmor_frq * 0.101329118;
    return { h_larmor_frq, carrier, n15_mhz };
}

function show_pseudo3d_peak_profile(peak_index) {
    let modal = document.getElementById('pseudo3d_profile_modal');
    let container = document.getElementById('pseudo3d_profile_plot_container');
    if (!modal || !container) return;

    let profileData = get_pseudo3d_peak_profile_data(peak_index);
    if (!profileData || profileData.length === 0) {
        hide_pseudo3d_peak_profile();
        return;
    }

    let peaks_object = get_current_peak_object();
    let x_str = '';
    let y_str = '';
    let x_val_ppm = null;
    let y_val_ppm = null;
    if (peaks_object && peak_index - 1 >= 0) {
        let x_col = peaks_object.get_column_by_header('X_PPM');
        let y_col = peaks_object.get_column_by_header('Y_PPM');
        if (x_col && y_col && x_col[peak_index - 1] !== undefined) {
            x_val_ppm = x_col[peak_index - 1];
            y_val_ppm = y_col[peak_index - 1];
            x_str = x_val_ppm.toFixed(2);
            y_str = y_val_ppm.toFixed(2);
        }
    }

    // Check if explicit CEST saturation offsets (Hz) are provided
    let cestOffsetsInput = document.getElementById("cest_offsets");
    let explicit_x = null;
    if (cestOffsetsInput && cestOffsetsInput.value.trim().length > 0) {
        let parsed = cestOffsetsInput.value.trim().split(/\s+/).map(Number).filter(v => !isNaN(v));
        if (parsed.length === profileData.length) {
            explicit_x = parsed;
        }
    }

    let plotData = profileData;
    let xLabel = 'Plane';
    if (explicit_x) {
        plotData = profileData.map((d, i) => ({
            ...d,
            plane: explicit_x[i]
        }));
        xLabel = 'Offset (Hz)';

        // Exclude reference points (|offset| >= 10,000 Hz, e.g. -1e6 Hz or -100 kHz) to prevent collapse of X axis
        plotData = plotData.filter(d => Math.abs(d.plane) < 10000);
        // Follow NMR convention: descending order (large positive on left, smaller/negative on right)
        plotData.sort((a, b) => b.plane - a.plane);
    }

    // Spectrometer parameters for Hz <-> ppm conversion
    let spec_params = get_cest_spectrometer_params();
    let ppm_converter = explicit_x ? {
        carrier: spec_params.carrier,
        n15_mhz: spec_params.n15_mhz,
        h_larmor_frq: spec_params.h_larmor_frq
    } : null;

    // Retrieve or instantiate peak_profile and run negative pseudo-Voigt EM fit
    let profile_instance = null;
    let curveData = null;
    let fitResult = null;
    let voigtCurveData = null;
    let voigtBadge = '';
    let chemexCurveData = null;
    let chemexBadge = '';
    let simCurveData = null;
    let simBadge = '';
    if (typeof peak_profile === 'function') {
        if (peaks_object && typeof peaks_object.get_peak_profile === 'function') {
            profile_instance = peaks_object.get_peak_profile(peak_index);
        }
        if (profile_instance && typeof profile_instance.fit_negative_pseudo_voigt_em !== 'function') {
            Object.setPrototypeOf(profile_instance, peak_profile.prototype);
        }
        if (!profile_instance || typeof profile_instance.fit_negative_pseudo_voigt_em !== 'function' || !profile_instance.x || profile_instance.x.length === 0) {
            profile_instance = new peak_profile(peak_index, profileData, {
                x_ppm: x_val_ppm,
                y_ppm: y_val_ppm,
                x_coords: null,
                fit_window: 20,
                asym_factor: 2.0
            });
            if (peaks_object && typeof peaks_object.set_peak_profile === 'function') {
                peaks_object.set_peak_profile(peak_index, profile_instance);
            }
        }

        voigtCurveData = null;
        voigtBadge = '';
        if (profile_instance && typeof profile_instance.fit_negative_pseudo_voigt_em === 'function') {
            fitResult = profile_instance.fit_negative_pseudo_voigt_em();
            if (fitResult && typeof profile_instance.get_fitted_curve_points === 'function') {
                voigtCurveData = profile_instance.get_fitted_curve_points(350);
                if (explicit_x) {
                    voigtCurveData = map_curve_data_to_offsets(voigtCurveData, explicit_x);
                }
            }
        }

        if (fitResult && fitResult.num_peaks >= 2 && voigtCurveData && voigtCurveData.peak_centers && voigtCurveData.peak_centers.length >= 2 && explicit_x && spec_params.n15_mhz) {
            let pc = voigtCurveData.peak_centers;
            let dip1 = pc[0], dip2 = pc[1];
            if (fitResult.peaks && fitResult.peaks.length >= 2) {
                let sorted_p = [...fitResult.peaks].sort((a, b) => {
                    let vA = (a.A || 0) * (a.fwhm || 0);
                    let vB = (b.A || 0) * (b.fwhm || 0);
                    return vB - vA;
                });
                let p1 = pc.find(p => Math.abs(p.A - sorted_p[0].A) < 1e-4) || pc[0];
                let p2 = pc.find(p => Math.abs(p.A - sorted_p[1].A) < 1e-4) || pc[1];
                dip1 = p1; dip2 = p2;
            }
            let dw_ppm = (dip2.x0 - dip1.x0) / spec_params.n15_mhz;
            voigtBadge = `Voigt Fit | 2 Dips | Δω: ${dw_ppm.toFixed(2)} ppm | R²: ${(fitResult.r2 || 0).toFixed(3)}`;
            if (!voigtCurveData.stats) voigtCurveData.stats = {};
            voigtCurveData.stats.custom_badge = voigtBadge;
        } else if (fitResult && typeof fitResult.r2 === 'number' && voigtCurveData) {
            voigtBadge = `Voigt Fit | ${fitResult.num_peaks || 1} Dip${(fitResult.num_peaks || 1) > 1 ? 's' : ''} | R²: ${fitResult.r2.toFixed(3)}`;
            if (!voigtCurveData.stats) voigtCurveData.stats = {};
            voigtCurveData.stats.custom_badge = voigtBadge;
        }

        // Check if ChemEx fit result exists for this peak
        let chemex_profile = (profile_instance && profile_instance.chemex_fit)
            ? profile_instance.chemex_fit
            : (peaks_object && peaks_object.chemex_results && peaks_object.chemex_results.profiles
                ? peaks_object.chemex_results.profiles[peak_index + 'N']
                : null);

        chemexCurveData = null;
        chemexBadge = '';
        if (chemex_profile && chemex_profile.calc && chemex_profile.calc.length > 0) {
            let base_intensity = 1.0;
            if (fitResult && typeof fitResult.y0 === 'number') {
                base_intensity = fitResult.y0;
            } else if (plotData && plotData.length > 0) {
                base_intensity = d3.max(plotData, d => d.value) || 1.0;
            }

            let calc_max = d3.max(chemex_profile.calc, d => d.y) || 1.0;
            let scale_factor = 1.0;
            // ChemEx calc points are already on the experimental data scale (e.g. baseline ~0.67).
            // Only apply a scale factor if the calculated curve is normalized (e.g. ~1.0) while exp data is not.
            if (calc_max > 0 && Math.abs(calc_max - base_intensity) / Math.max(base_intensity, 1e-6) > 0.08) {
                scale_factor = base_intensity / calc_max;
            }

            let scaled_total_curve = chemex_profile.calc.map(pt => ({
                x: pt.x,
                y: pt.y * scale_factor
            }));

            let pb_val = (chemex_profile.fitted_params && chemex_profile.fitted_params.PB)
                ? chemex_profile.fitted_params.PB.value
                : (chemex_profile.params && chemex_profile.params.PB ? chemex_profile.params.PB : 0.02);
            let kex_val = (chemex_profile.fitted_params && chemex_profile.fitted_params.KEX_AB)
                ? chemex_profile.fitted_params.KEX_AB.value
                : (chemex_profile.params && chemex_profile.params.KEX_AB ? chemex_profile.params.KEX_AB : 100);
            let dw_val = (chemex_profile.fitted_params && chemex_profile.fitted_params.DW_AB)
                ? chemex_profile.fitted_params.DW_AB.value
                : (chemex_profile.params && chemex_profile.params.DW_AB ? chemex_profile.params.DW_AB : 0);

            chemexBadge = `ChemEx Fit | pB: ${(pb_val * 100).toFixed(1)}% | kex: ${kex_val.toFixed(0)} s⁻¹ | Δω: ${dw_val.toFixed(2)} ppm`;

            chemexCurveData = {
                total_curve: scaled_total_curve,
                components: [],
                peak_centers: [],
                fit_range: [d3.min(scaled_total_curve, d => d.x), d3.max(scaled_total_curve, d => d.x)],
                baseline: base_intensity,
                stats: {
                    custom_badge: chemexBadge,
                    num_peaks: 2
                }
            };
        }

        let sim_profile = (profile_instance && profile_instance.chemex_sim)
            ? profile_instance.chemex_sim
            : null;

        simCurveData = null;
        simBadge = '';
        if (sim_profile && sim_profile.calc && sim_profile.calc.length > 0) {
            let base_intensity = 1.0;
            if (fitResult && typeof fitResult.y0 === 'number') {
                base_intensity = fitResult.y0;
            } else if (plotData && plotData.length > 0) {
                base_intensity = d3.max(plotData, d => d.value) || 1.0;
            }

            let calc_max = d3.max(sim_profile.calc, d => d.y) || 1.0;
            let scale_factor = 1.0;
            if (calc_max > 0 && Math.abs(calc_max - base_intensity) / Math.max(base_intensity, 1e-6) > 0.08) {
                scale_factor = base_intensity / calc_max;
            }

            let scaled_sim_curve = sim_profile.calc.map(pt => ({
                x: pt.x,
                y: pt.y * scale_factor
            }));

            let pb_val = (sim_profile.params && sim_profile.params.PB !== undefined) ? sim_profile.params.PB : 0.02;
            let kex_val = (sim_profile.params && sim_profile.params.KEX_AB !== undefined) ? sim_profile.params.KEX_AB : 100;
            let dw_val = (sim_profile.params && sim_profile.params.DW_AB !== undefined) ? sim_profile.params.DW_AB : 0;

            simBadge = `Sim | pB: ${(pb_val * 100).toFixed(1)}% | kex: ${kex_val.toFixed(0)} s⁻¹ | Δω: ${dw_val.toFixed(2)} ppm`;

            simCurveData = {
                total_curve: scaled_sim_curve,
                components: [],
                peak_centers: [],
                fit_range: [d3.min(scaled_sim_curve, d => d.x), d3.max(scaled_sim_curve, d => d.x)],
                baseline: base_intensity,
                stats: {
                    custom_badge: simBadge,
                    num_peaks: 2
                }
            };
        }

        curveData = {
            voigt: voigtCurveData,
            chemex: chemexCurveData,
            sim: simCurveData
        };
    }

    current_pseudo3d_profile_peak_index = peak_index;

    let titleEl = document.getElementById('pseudo3d_profile_title');
    if (titleEl) {
        let fitSummaries = [];
        if (voigtBadge) fitSummaries.push(voigtBadge);
        if (chemexBadge) fitSummaries.push(chemexBadge);
        if (simBadge) fitSummaries.push(simBadge);
        let fitSummary = fitSummaries.length > 0 ? (' | ' + fitSummaries.join(' | ')) : '';
        let countUnit = explicit_x ? 'Offsets (Hz)' : 'Planes';
        let assBadge = '';
        if (peaks_object && peak_index - 1 >= 0) {
            let assCol = peaks_object.get_column_by_header('ASS');
            if (assCol && assCol[peak_index - 1]) {
                assBadge = ` [${assCol[peak_index - 1]}]`;
            }
        }
        titleEl.textContent = `Pseudo-3D Peak #${peak_index}${assBadge} Profile (${x_str}, ${y_str} ppm) - ${profileData.length} ${countUnit}${fitSummary}`;
    }

    modal.style.display = 'flex';

    let bodyEl = document.getElementById('pseudo3d_profile_body');
    let minBtn = document.getElementById('pseudo3d_profile_minimize_btn');
    if (bodyEl && bodyEl.style.display === 'none') {
        bodyEl.style.display = 'flex';
        modal.style.height = modal.dataset.lastHeight || '360px';
        modal.style.width = modal.dataset.lastWidth || '780px';
        modal.style.resize = 'both';
        if (minBtn) {
            minBtn.innerText = '—';
            minBtn.title = 'Minimize';
        }
    }

    let plotContainer = document.getElementById('pseudo3d_profile_plot_container');

    if (!pseudo3d_profile_plot_instance && typeof pseudo3d_profile_plot === 'function') {
        pseudo3d_profile_plot_instance = new pseudo3d_profile_plot('#pseudo3d_profile_plot_container', {
            xLabel: xLabel,
            yLabel: 'Peak Intensity',
            ppmConverter: ppm_converter,
            invertX: !!(explicit_x && ppm_converter)
        });

        if (window.ResizeObserver && !pseudo3d_profile_resize_observer && plotContainer) {
            pseudo3d_profile_resize_observer = new ResizeObserver(entries => {
                for (let entry of entries) {
                    const cr = entry.contentRect;
                    if (pseudo3d_profile_plot_instance && cr.width > 50 && cr.height > 50) {
                        pseudo3d_profile_plot_instance.resize(cr.width, cr.height);
                    }
                }
            });
            pseudo3d_profile_resize_observer.observe(plotContainer);
        }

        modal.addEventListener('mouseup', function () {
            if (pseudo3d_profile_plot_instance && plotContainer) {
                pseudo3d_profile_plot_instance.resize(plotContainer.clientWidth, plotContainer.clientHeight);
            }
        });

        setup_pseudo3d_profile_modal_drag();

        if (minBtn) {
            minBtn.onclick = toggle_pseudo3d_profile_minimize;
        }

        let resetBtn = document.getElementById('pseudo3d_profile_reset_btn');
        if (resetBtn) {
            resetBtn.onclick = function () {
                if (pseudo3d_profile_plot_instance) {
                    pseudo3d_profile_plot_instance.reset_view();
                }
            };
        }

        let autozoomBtn = document.getElementById('pseudo3d_profile_autozoom_btn');
        if (autozoomBtn) {
            autozoomBtn.onclick = function () {
                if (pseudo3d_profile_plot_instance) {
                    pseudo3d_profile_plot_instance.toggle_autozoom();
                }
            };
        }

        let voigtBtn = document.getElementById('pseudo3d_profile_toggle_voigt_btn');
        if (voigtBtn) {
            voigtBtn.onclick = function () {
                if (pseudo3d_profile_plot_instance) {
                    let isVis = pseudo3d_profile_plot_instance.toggle_voigt_fit();
                    voigtBtn.innerText = isVis ? 'Voigt: ON' : 'Voigt: OFF';
                    voigtBtn.style.opacity = isVis ? '1.0' : '0.6';
                    voigtBtn.style.background = isVis ? '#e3f2fd' : '#eceff1';
                    voigtBtn.style.color = isVis ? '#1565c0' : '#546e7a';
                    voigtBtn.style.borderColor = isVis ? '#1976d2' : '#b0bec5';
                }
            };
        }

        let chemexBtn = document.getElementById('pseudo3d_profile_toggle_chemex_btn');
        if (chemexBtn) {
            chemexBtn.onclick = function () {
                if (pseudo3d_profile_plot_instance) {
                    let isVis = pseudo3d_profile_plot_instance.toggle_chemex_fit();
                    chemexBtn.innerText = isVis ? 'ChemEx: ON' : 'ChemEx: OFF';
                    chemexBtn.style.opacity = isVis ? '1.0' : '0.6';
                    chemexBtn.style.background = isVis ? '#ffebee' : '#eceff1';
                    chemexBtn.style.color = isVis ? '#c62828' : '#546e7a';
                    chemexBtn.style.borderColor = isVis ? '#d32f2f' : '#b0bec5';
                }
            };
        }

        let toggleFitBtn = document.getElementById('pseudo3d_profile_toggle_fit_btn');
        if (toggleFitBtn) {
            toggleFitBtn.onclick = function () {
                if (pseudo3d_profile_plot_instance) {
                    let isVis = pseudo3d_profile_plot_instance.toggle_fit_visibility();
                    toggleFitBtn.innerText = isVis ? 'Fit: ON' : 'Fit: OFF';
                    toggleFitBtn.style.opacity = isVis ? '1.0' : '0.6';
                }
            };
        }
    }

    // Update toggle button states according to availability for this peak
    let hasVoigt = !!(voigtCurveData && voigtCurveData.total_curve && voigtCurveData.total_curve.length > 0);
    let hasChemex = !!(chemexCurveData && chemexCurveData.total_curve && chemexCurveData.total_curve.length > 0);

    let voigtBtn = document.getElementById('pseudo3d_profile_toggle_voigt_btn');
    if (voigtBtn) {
        voigtBtn.disabled = !hasVoigt;
        let isVis = pseudo3d_profile_plot_instance ? pseudo3d_profile_plot_instance.showVoigtFit : true;
        if (!hasVoigt) {
            voigtBtn.innerText = 'Voigt: N/A';
            voigtBtn.style.opacity = '0.4';
            voigtBtn.style.background = '#eceff1';
            voigtBtn.style.color = '#90a4ae';
            voigtBtn.style.borderColor = '#cfd8dc';
        } else {
            voigtBtn.innerText = isVis ? 'Voigt: ON' : 'Voigt: OFF';
            voigtBtn.style.opacity = isVis ? '1.0' : '0.6';
            voigtBtn.style.background = isVis ? '#e3f2fd' : '#eceff1';
            voigtBtn.style.color = isVis ? '#1565c0' : '#546e7a';
            voigtBtn.style.borderColor = isVis ? '#1976d2' : '#b0bec5';
        }
    }

    let chemexBtn = document.getElementById('pseudo3d_profile_toggle_chemex_btn');
    if (chemexBtn) {
        chemexBtn.disabled = !hasChemex;
        let isVis = pseudo3d_profile_plot_instance ? pseudo3d_profile_plot_instance.showChemexFit : true;
        if (!hasChemex) {
            chemexBtn.innerText = 'ChemEx: N/A';
            chemexBtn.style.opacity = '0.4';
            chemexBtn.style.background = '#eceff1';
            chemexBtn.style.color = '#90a4ae';
            chemexBtn.style.borderColor = '#cfd8dc';
        } else {
            chemexBtn.innerText = isVis ? 'ChemEx: ON' : 'ChemEx: OFF';
            chemexBtn.style.opacity = isVis ? '1.0' : '0.6';
            chemexBtn.style.background = isVis ? '#ffebee' : '#eceff1';
            chemexBtn.style.color = isVis ? '#c62828' : '#546e7a';
            chemexBtn.style.borderColor = isVis ? '#d32f2f' : '#b0bec5';
        }
    }

    if (pseudo3d_profile_plot_instance && plotContainer) {
        let w = plotContainer.clientWidth || 460;
        let h = plotContainer.clientHeight || 280;
        pseudo3d_profile_plot_instance.resize(w, h);
        if (typeof pseudo3d_profile_plot_instance.set_ppm_converter === 'function') {
            pseudo3d_profile_plot_instance.set_ppm_converter(ppm_converter, !!(explicit_x && ppm_converter));
        }
        if (typeof pseudo3d_profile_plot_instance.set_invert_x === 'function') {
            pseudo3d_profile_plot_instance.set_invert_x(!!(explicit_x && ppm_converter));
        }
        if (typeof pseudo3d_profile_plot_instance.set_x_label === 'function') {
            pseudo3d_profile_plot_instance.set_x_label(xLabel);
        }
        pseudo3d_profile_plot_instance.set_data(plotData, curveData, ppm_converter, !!(explicit_x && ppm_converter));
    }

    init_single_peak_sim_panel(peak_index);
}

function hide_pseudo3d_peak_profile() {
    let modal = document.getElementById('pseudo3d_profile_modal');
    if (modal) {
        modal.style.display = 'none';
    }
}

/**
 * Minimizes or restores the floating pseudo-3D peak profile window.
 */
function toggle_pseudo3d_profile_minimize() {
    const modal = document.getElementById('pseudo3d_profile_modal');
    const body = document.getElementById('pseudo3d_profile_body');
    const minBtn = document.getElementById('pseudo3d_profile_minimize_btn');
    if (!modal || !body || !minBtn) return;

    if (body.style.display === 'none') {
        body.style.display = 'flex';
        modal.style.height = modal.dataset.lastHeight || '360px';
        modal.style.width = modal.dataset.lastWidth || '780px';
        modal.style.resize = 'both';
        minBtn.innerText = '—';
        minBtn.title = 'Minimize';
        let plotContainer = document.getElementById('pseudo3d_profile_plot_container');
        if (pseudo3d_profile_plot_instance && plotContainer) {
            pseudo3d_profile_plot_instance.resize(plotContainer.clientWidth, plotContainer.clientHeight);
        }
    } else {
        modal.dataset.lastHeight = modal.offsetHeight + 'px';
        modal.dataset.lastWidth = modal.offsetWidth + 'px';
        body.style.display = 'none';
        modal.style.height = 'auto';
        modal.style.width = '300px';
        modal.style.resize = 'none';
        minBtn.innerText = '□';
        minBtn.title = 'Restore';
    }
}

function setup_pseudo3d_profile_modal_drag() {
    let header = document.getElementById('pseudo3d_profile_header');
    let modal = document.getElementById('pseudo3d_profile_modal');
    if (!header || !modal || header.dataset.dragInitialized) return;
    header.dataset.dragInitialized = 'true';

    let isDragging = false;
    let initialX = 0;
    let initialY = 0;

    header.addEventListener('mousedown', function (e) {
        if (e.target.tagName === 'BUTTON') return;
        isDragging = true;
        initialX = e.clientX - modal.offsetLeft;
        initialY = e.clientY - modal.offsetTop;
        header.style.cursor = 'grabbing';
    });

    window.addEventListener('mousemove', function (e) {
        if (!isDragging) return;
        e.preventDefault();
        modal.style.left = (e.clientX - initialX) + 'px';
        modal.style.top = (e.clientY - initialY) + 'px';
        modal.style.right = 'auto';
    });

    window.addEventListener('mouseup', function () {
        if (isDragging) {
            isDragging = false;
            header.style.cursor = 'move';
        }
    });
}

/**
 * Toggles the ChemEx Simulation & Single-Peak Fit side panel in the profile window.
 */
function toggle_pseudo3d_profile_side_panel() {
    const sidePanel = document.getElementById('pseudo3d_profile_side_panel');
    const modal = document.getElementById('pseudo3d_profile_modal');
    const btn = document.getElementById('pseudo3d_profile_toggle_panel_btn');
    const plotContainer = document.getElementById('pseudo3d_profile_plot_container');
    if (!sidePanel || !modal) return;

    const isHidden = (sidePanel.style.display === 'none');
    if (isHidden) {
        sidePanel.style.display = 'flex';
        if (modal.offsetWidth < 680) {
            modal.style.width = '780px';
        }
        if (btn) {
            btn.style.background = '#f5f3ff';
            btn.style.color = '#6d28d9';
            btn.style.borderColor = '#7c3aed';
        }
    } else {
        sidePanel.style.display = 'none';
        if (modal.offsetWidth >= 700) {
            modal.style.width = '520px';
        }
        if (btn) {
            btn.style.background = '#f1f5f9';
            btn.style.color = '#64748b';
            btn.style.borderColor = '#cbd5e1';
        }
    }

    if (pseudo3d_profile_plot_instance && plotContainer) {
        setTimeout(() => {
            pseudo3d_profile_plot_instance.resize(plotContainer.clientWidth, plotContainer.clientHeight);
        }, 50);
    }
}

/**
 * Reads the current simulation/initial-guess parameter values from the side panel.
 */
function get_single_peak_sim_params_from_ui() {
    const pbInput = document.getElementById('chemex_input_pb');
    const kexInput = document.getElementById('chemex_input_kex');
    const csaInput = document.getElementById('chemex_input_csa');
    const dwInput = document.getElementById('chemex_input_dw');

    const pb = pbInput ? Math.max(0.0001, Math.min(0.49, parseFloat(pbInput.value) || 0.02)) : 0.02;
    const kex = kexInput ? Math.max(1.0, Math.min(10000.0, parseFloat(kexInput.value) || 100.0)) : 100.0;
    const csa = csaInput ? (parseFloat(csaInput.value) || 118.0) : 118.0;
    const dw = dwInput ? (parseFloat(dwInput.value) || 3.0) : 3.0;

    return {
        PB: parseFloat(pb.toFixed(4)),
        KEX_AB: parseFloat(kex.toFixed(1)),
        CS_A: parseFloat(csa.toFixed(3)),
        DW_AB: parseFloat(dw.toFixed(2))
    };
}

/**
 * Writes parameter values to the side panel inputs and sliders.
 */
function set_single_peak_sim_params_to_ui(params) {
    if (!params) return;

    // 1. PB
    if (params.PB !== undefined && params.PB !== null) {
        const pb = parseFloat(params.PB);
        const pbInput = document.getElementById('chemex_input_pb');
        const pbSlider = document.getElementById('chemex_slider_pb');
        if (pbInput) pbInput.value = pb.toFixed(3);
        if (pbSlider) {
            if (pb > parseFloat(pbSlider.max)) {
                pbSlider.max = Math.min(0.49, Math.ceil(pb * 1.5 * 100) / 100).toFixed(3);
            }
            pbSlider.value = pb;
        }
    }

    // 2. KEX_AB
    if (params.KEX_AB !== undefined && params.KEX_AB !== null) {
        const kex = parseFloat(params.KEX_AB);
        const kexInput = document.getElementById('chemex_input_kex');
        const kexSlider = document.getElementById('chemex_slider_kex');
        if (kexInput) kexInput.value = Math.round(kex);
        if (kexSlider) {
            if (kex > parseFloat(kexSlider.max)) {
                kexSlider.max = Math.ceil(kex * 1.5 / 100) * 100;
            }
            kexSlider.value = Math.round(kex);
        }
    }

    // 3. CS_A
    if (params.CS_A !== undefined && params.CS_A !== null) {
        const csa = parseFloat(params.CS_A);
        const csaInput = document.getElementById('chemex_input_csa');
        const csaSlider = document.getElementById('chemex_slider_csa');
        if (csaInput) csaInput.value = csa.toFixed(2);
        if (csaSlider) {
            csaSlider.min = (csa - 5.0).toFixed(2);
            csaSlider.max = (csa + 5.0).toFixed(2);
            csaSlider.value = csa.toFixed(2);
        }
    }

    // 4. DW_AB
    if (params.DW_AB !== undefined && params.DW_AB !== null) {
        const dw = parseFloat(params.DW_AB);
        const dwInput = document.getElementById('chemex_input_dw');
        const dwSlider = document.getElementById('chemex_slider_dw');
        if (dwInput) dwInput.value = dw.toFixed(2);
        if (dwSlider) {
            if (dw < parseFloat(dwSlider.min)) dwSlider.min = Math.floor(dw - 5);
            if (dw > parseFloat(dwSlider.max)) dwSlider.max = Math.ceil(dw + 5);
            dwSlider.value = dw.toFixed(2);
        }
    }
}

/**
 * Attaches event listeners for sliders and inputs in the simulation side panel.
 */
function setup_sim_panel_events() {
    if (sim_panel_events_initialized) return;
    sim_panel_events_initialized = true;

    function bindPair(sliderId, inputId, isInt, isFloat2) {
        const slider = document.getElementById(sliderId);
        const input = document.getElementById(inputId);
        if (!slider || !input) return;

        slider.addEventListener('input', function () {
            let val = parseFloat(slider.value);
            input.value = isInt ? Math.round(val) : (isFloat2 ? val.toFixed(2) : val.toFixed(3));
            trigger_single_peak_simulation(current_pseudo3d_profile_peak_index);
        });

        input.addEventListener('change', function () {
            let val = parseFloat(input.value);
            if (isNaN(val)) return;
            if (val > parseFloat(slider.max)) slider.max = val * 1.3;
            if (val < parseFloat(slider.min)) slider.min = val * 0.7;
            slider.value = val;
            trigger_single_peak_simulation(current_pseudo3d_profile_peak_index);
        });
    }

    bindPair('chemex_slider_pb', 'chemex_input_pb', false, false);
    bindPair('chemex_slider_kex', 'chemex_input_kex', true, false);
    bindPair('chemex_slider_csa', 'chemex_input_csa', false, true);
    bindPair('chemex_slider_dw', 'chemex_input_dw', false, true);

    const fitBtn = document.getElementById('btn_fit_single_peak');
    if (fitBtn) {
        fitBtn.onclick = function () {
            run_single_peak_chemex_fit(current_pseudo3d_profile_peak_index);
        };
    }

    const resetBtn = document.getElementById('btn_reset_single_peak_params');
    if (resetBtn) {
        resetBtn.onclick = function () {
            reset_single_peak_params(current_pseudo3d_profile_peak_index);
        };
    }
}

/**
 * Ensures ChemEx virtual files are generated and synced into the Pyodide MEMFS.
 */
async function ensure_chemex_files_synced(worker) {
    if (!chemex_generated_manifest || !chemex_generated_manifest.files) {
        let gen = generate_chemex_input();
        if (!gen) throw new Error("Could not generate ChemEx input files. Please verify CEST offsets.");
    }
    if (chemex_virtual_files_synced) return true;

    return new Promise((resolve, reject) => {
        const handler = function (e) {
            const msg = e.data || {};
            if (msg.type === "virtual_files_synced") {
                worker.removeEventListener("message", handler);
                chemex_virtual_files_synced = true;
                resolve(true);
            } else if (msg.type === "sync_error") {
                worker.removeEventListener("message", handler);
                reject(new Error(msg.error));
            }
        };
        worker.addEventListener("message", handler);
        worker.postMessage({
            type: "sync_virtual_files",
            files: chemex_generated_manifest.files,
            baseDir: "."
        });
    });
}

/**
 * Debounced live ChemEx simulation triggered on slider or input adjustment.
 */
function trigger_single_peak_simulation(peakIndex) {
    if (!peakIndex) peakIndex = current_pseudo3d_profile_peak_index;
    if (!peakIndex) return;

    if (sim_debounce_timer) {
        clearTimeout(sim_debounce_timer);
    }
    if (sim_debounce_release) {
        sim_debounce_release();
        sim_debounce_release = null;
    }
    const releasePendingSimulation = typeof window.colmarBeginChemexJob === "function"
        ? window.colmarBeginChemexJob()
        : () => {};
    sim_debounce_release = releasePendingSimulation;

    sim_debounce_timer = setTimeout(async () => {
        sim_debounce_timer = null;
        const releaseChemexJob = sim_debounce_release || (() => {});
        sim_debounce_release = null;
        const params = get_single_peak_sim_params_from_ui();
        const badge = document.getElementById('chemex_sim_status_badge');
        const notice = document.getElementById('chemex_sim_notice');

        if (badge) {
            badge.innerText = 'Simulating...';
            badge.style.background = '#fef3c7';
            badge.style.color = '#b45309';
        }

        // Cache modified params on profile instance
        let peaks_object = get_current_peak_object() || pseudo3d_fitted_peaks_object;
        let prof_inst = (peaks_object && typeof peaks_object.get_peak_profile === 'function')
            ? peaks_object.get_peak_profile(peakIndex)
            : null;
        if (prof_inst) {
            prof_inst.sim_params = params;
        }

        try {
            const worker = await get_or_init_chemex_worker();
            await ensure_chemex_files_synced(worker);

            const simHandler = function (e) {
                const msg = e.data || {};
                if (msg.type === "simulation_update_result" && msg.residue === (peakIndex + "N")) {
                    worker.removeEventListener("message", simHandler);
                    try {
                        apply_simulation_result_to_plot(peakIndex, msg.data, params);
                    } finally {
                        releaseChemexJob();
                    }
                } else if (msg.type === "simulation_update_error" && msg.residue === (peakIndex + "N")) {
                    worker.removeEventListener("message", simHandler);
                    releaseChemexJob();
                    console.warn("Simulation error for peak #" + peakIndex + ":", msg.error);
                    if (badge) {
                        badge.innerText = 'Sim Error';
                        badge.style.background = '#fee2e2';
                        badge.style.color = '#b91c1c';
                    }
                    if (notice) {
                        notice.style.display = 'block';
                        notice.style.background = '#fee2e2';
                        notice.style.color = '#b91c1c';
                        notice.innerText = 'Sim: ' + (msg.error || 'Unknown error');
                    }
                }
            };
            worker.addEventListener("message", simHandler);
            worker.addEventListener("error", releaseChemexJob, { once: true });

            worker.postMessage({
                type: "simulate_residue",
                residue: peakIndex + "N",
                params: params,
                baseDir: "."
            });
        } catch (err) {
            releaseChemexJob();
            console.error("Failed to run live simulation:", err);
            if (badge) {
                badge.innerText = 'Initial Guess';
                badge.style.background = '#e0f2fe';
                badge.style.color = '#0369a1';
            }
        }
    }, 200);
}

/**
 * Updates the plot with newly computed simulation points while preserving user zoom.
 */
function apply_simulation_result_to_plot(peakIndex, simData, params) {
    let peaks_object = get_current_peak_object() || pseudo3d_fitted_peaks_object;
    let prof_inst = (peaks_object && typeof peaks_object.get_peak_profile === 'function')
        ? peaks_object.get_peak_profile(peakIndex)
        : null;

    if (!simData || !simData.calc || simData.calc.length === 0) return;

    if (prof_inst) {
        prof_inst.chemex_sim = {
            calc: simData.calc,
            params: params
        };
    }

    const badge = document.getElementById('chemex_sim_status_badge');
    const notice = document.getElementById('chemex_sim_notice');
    if (badge) {
        badge.innerText = 'Simulated (Live)';
        badge.style.background = '#f3e8ff';
        badge.style.color = '#6b21a8';
    }
    if (notice) {
        notice.style.display = 'none';
    }

    // If currently viewing this peak, update the plot curve
    if (current_pseudo3d_profile_peak_index === peakIndex && pseudo3d_profile_plot_instance) {
        let profData = get_pseudo3d_peak_profile_data(peakIndex, peaks_object);
        let base_intensity = 1.0;
        if (prof_inst && prof_inst.fit_result && typeof prof_inst.fit_result.y0 === 'number') {
            base_intensity = prof_inst.fit_result.y0;
        } else if (profData && profData.length > 0) {
            base_intensity = d3.max(profData, d => d.value) || 1.0;
        }

        let calc_max = d3.max(simData.calc, d => d.y) || 1.0;
        let scale_factor = 1.0;
        if (calc_max > 0 && Math.abs(calc_max - base_intensity) / Math.max(base_intensity, 1e-6) > 0.08) {
            scale_factor = base_intensity / calc_max;
        }

        let scaled_sim_curve = simData.calc.map(pt => ({
            x: pt.x,
            y: pt.y * scale_factor
        }));

        let pb_val = (params && params.PB !== undefined) ? params.PB : 0.02;
        let kex_val = (params && params.KEX_AB !== undefined) ? params.KEX_AB : 100;
        let dw_val = (params && params.DW_AB !== undefined) ? params.DW_AB : 0;

        let simBadge = `Sim | pB: ${(pb_val * 100).toFixed(1)}% | kex: ${kex_val.toFixed(0)} s⁻¹ | Δω: ${dw_val.toFixed(2)} ppm`;

        let simCurveData = {
            total_curve: scaled_sim_curve,
            components: [],
            peak_centers: [],
            fit_range: [d3.min(scaled_sim_curve, d => d.x), d3.max(scaled_sim_curve, d => d.x)],
            baseline: base_intensity,
            stats: {
                custom_badge: simBadge,
                num_peaks: 2
            }
        };

        if (!pseudo3d_profile_plot_instance.fitData) {
            pseudo3d_profile_plot_instance.fitData = {};
        }
        pseudo3d_profile_plot_instance.fitData.sim = simCurveData;
        pseudo3d_profile_plot_instance.update_fit_data_preserve_zoom(pseudo3d_profile_plot_instance.fitData);
    }
}

/**
 * Runs ChemEx fit for the single currently selected peak.
 */
async function run_single_peak_chemex_fit(peakIndex) {
    if (!peakIndex) peakIndex = current_pseudo3d_profile_peak_index;
    if (!peakIndex) {
        alert("Please select a peak profile first.");
        return;
    }
    if (chemex_is_running) {
        alert("A ChemEx fitting job is already running. Please wait for it to complete.");
        return;
    }

    const fitBtn = document.getElementById('btn_fit_single_peak');
    const badge = document.getElementById('chemex_sim_status_badge');
    const notice = document.getElementById('chemex_sim_notice');

    const params = get_single_peak_sim_params_from_ui();
    const releaseChemexJob = typeof window.colmarBeginChemexJob === "function"
        ? window.colmarBeginChemexJob()
        : () => {};

    if (fitBtn) {
        fitBtn.disabled = true;
        fitBtn.innerText = '⏳ Fitting Peak #' + peakIndex + '...';
        fitBtn.style.background = '#94a3b8';
    }
    if (badge) {
        badge.innerText = 'Fitting...';
        badge.style.background = '#fef3c7';
        badge.style.color = '#b45309';
    }
    if (notice) {
        notice.style.display = 'block';
        notice.style.background = '#eff6ff';
        notice.style.color = '#1d4ed8';
        notice.innerText = `Fitting peak #${peakIndex} (${peakIndex}N) with ChemEx in WebAssembly...`;
    }

    try {
        const worker = await get_or_init_chemex_worker();
        await ensure_chemex_files_synced(worker);

        const residue = peakIndex + "N";

        const singleFitHandler = function (e) {
            const msg = e.data || {};
            if (msg.type === "fit_complete_with_params" && msg.residue === residue) {
                worker.removeEventListener("message", singleFitHandler);
                releaseChemexJob();
                if (fitBtn) {
                    fitBtn.disabled = false;
                    fitBtn.innerText = '⚡ Fit This Peak Only';
                    fitBtn.style.background = '#4f46e5';
                }

                const resData = msg.data || {};
                let peaks_object = get_current_peak_object() || pseudo3d_fitted_peaks_object;
                if (peaks_object) {
                    if (!peaks_object.chemex_results) {
                        peaks_object.chemex_results = { profiles: {}, fitted_params: { global: {}, all: {} } };
                    }
                    peaks_object.chemex_results.profiles[residue] = resData;

                    let prof_inst = (typeof peaks_object.get_peak_profile === 'function')
                        ? peaks_object.get_peak_profile(peakIndex)
                        : null;
                    if (prof_inst) {
                        prof_inst.chemex_fit = resData;
                        prof_inst.chemex_sim = null;
                        prof_inst.sim_params = null;
                    }
                }

                // Update inputs/sliders to the newly fitted parameter values
                let fp = resData.fitted_params || {};
                let fittedVals = {};
                if (fp.PB) fittedVals.PB = fp.PB.value;
                if (fp.KEX_AB) fittedVals.KEX_AB = fp.KEX_AB.value;
                if (fp.CS_A) fittedVals.CS_A = fp.CS_A.value;
                if (fp.DW_AB) fittedVals.DW_AB = fp.DW_AB.value;
                set_single_peak_sim_params_to_ui(fittedVals);

                // Update status badge
                let pb_str = fp.PB ? (fp.PB.value * 100).toFixed(1) + '%' : 'N/A';
                let kex_str = fp.KEX_AB ? fp.KEX_AB.value.toFixed(0) + ' s⁻¹' : 'N/A';
                if (badge) {
                    badge.innerText = `Fit Complete (${pb_str}, ${kex_str})`;
                    badge.style.background = '#dcfce7';
                    badge.style.color = '#15803d';
                }
                if (notice) {
                    notice.style.display = 'block';
                    notice.style.background = '#dcfce7';
                    notice.style.color = '#15803d';
                    notice.innerText = `Fitted Peak #${peakIndex}: pB=${pb_str}, kex=${kex_str}`;
                }

                // Enable Download CEST results
                let btnDl = document.getElementById("button_download_cest");
                if (btnDl) btnDl.disabled = false;

                // Log the fit
                append_chemex_log(`\n> [ChemEx Single Peak Fit Complete] Peak #${peakIndex} (${residue}): pB=${pb_str}, kex=${kex_str}\n`);

                // Re-render the plot to display the updated ChemEx fit line
                show_pseudo3d_peak_profile(peakIndex);

            } else if (msg.type === "user_fit_error" && msg.residue === residue) {
                worker.removeEventListener("message", singleFitHandler);
                releaseChemexJob();
                if (fitBtn) {
                    fitBtn.disabled = false;
                    fitBtn.innerText = '⚡ Fit This Peak Only';
                    fitBtn.style.background = '#4f46e5';
                }
                if (badge) {
                    badge.innerText = 'Fit Failed';
                    badge.style.background = '#fee2e2';
                    badge.style.color = '#b91c1c';
                }
                if (notice) {
                    notice.style.display = 'block';
                    notice.style.background = '#fee2e2';
                    notice.style.color = '#b91c1c';
                    notice.innerText = 'Fit error: ' + (msg.error || 'Unknown error');
                }
                alert("ChemEx fit error for peak #" + peakIndex + ": " + msg.error);
            }
        };

        worker.addEventListener("message", singleFitHandler);
    worker.addEventListener("error", releaseChemexJob, { once: true });

        worker.postMessage({
            type: "fit_from_user_params",
            residue: residue,
            params: params,
            outputDir: "Output",
            baseDir: "."
        });

    } catch (err) {
        releaseChemexJob();
        if (fitBtn) {
            fitBtn.disabled = false;
            fitBtn.innerText = '⚡ Fit This Peak Only';
            fitBtn.style.background = '#4f46e5';
        }
        if (notice) {
            notice.style.display = 'block';
            notice.style.background = '#fee2e2';
            notice.style.color = '#b91c1c';
            notice.innerText = 'Worker error: ' + (err.message || err);
        }
        alert("Failed to run ChemEx fit: " + (err.message || err));
    }
}

/**
 * Resets user modifications back to the baseline initial guess or fitted result.
 */
function reset_single_peak_params(peakIndex) {
    if (!peakIndex) peakIndex = current_pseudo3d_profile_peak_index;
    if (!peakIndex) return;

    let peaks_object = get_current_peak_object() || pseudo3d_fitted_peaks_object;
    let prof_inst = (peaks_object && typeof peaks_object.get_peak_profile === 'function')
        ? peaks_object.get_peak_profile(peakIndex)
        : null;

    if (prof_inst) {
        prof_inst.sim_params = null;
        prof_inst.chemex_sim = null;
    }

    const notice = document.getElementById('chemex_sim_notice');
    if (notice) notice.style.display = 'none';

    init_single_peak_sim_panel(peakIndex);
    show_pseudo3d_peak_profile(peakIndex);
}

/**
 * Initializes values, ranges, and badges in the side panel for peak_index.
 */
function init_single_peak_sim_panel(peakIndex) {
    if (!peakIndex) return;

    let peaks_object = get_current_peak_object() || pseudo3d_fitted_peaks_object;
    let prof_inst = (peaks_object && typeof peaks_object.get_peak_profile === 'function')
        ? peaks_object.get_peak_profile(peakIndex)
        : null;

    let residue = peakIndex + "N";
    let badge = document.getElementById('chemex_sim_status_badge');
    let notice = document.getElementById('chemex_sim_notice');
    if (notice) notice.style.display = 'none';

    let x_col = (peaks_object && typeof peaks_object.get_column_by_header === 'function') ? peaks_object.get_column_by_header('X_PPM') : null;
    let y_col = (peaks_object && typeof peaks_object.get_column_by_header === 'function') ? peaks_object.get_column_by_header('Y_PPM') : null;
    let spec_params = get_cest_spectrometer_params();
    let carrier = spec_params.carrier || 118.0;
    let y_ppm = (y_col && y_col[peakIndex - 1] !== undefined) ? y_col[peakIndex - 1] : carrier;

    // Check Case 1: Fitted params
    let chemex_fit = (prof_inst && prof_inst.chemex_fit)
        ? prof_inst.chemex_fit
        : (peaks_object && peaks_object.chemex_results && peaks_object.chemex_results.profiles
            ? peaks_object.chemex_results.profiles[residue]
            : null);

    let pb_val = 0.02;
    let kex_val = 100.0;
    let csa_val = y_ppm;
    let dw_val = 3.0;
    let badgeText = "Initial Guess";
    let badgeBg = "#e0f2fe";
    let badgeColor = "#0369a1";

    if (chemex_fit && chemex_fit.fitted_params) {
        let fp = chemex_fit.fitted_params;
        let p_obj = chemex_fit.params || {};
        if (fp.PB) pb_val = fp.PB.value;
        else if (p_obj.PB !== undefined) pb_val = p_obj.PB;

        if (fp.KEX_AB) kex_val = fp.KEX_AB.value;
        else if (p_obj.KEX_AB !== undefined) kex_val = p_obj.KEX_AB;

        if (fp.CS_A) csa_val = fp.CS_A.value;
        else if (p_obj.CS_A !== undefined) csa_val = p_obj.CS_A;

        if (fp.DW_AB) dw_val = fp.DW_AB.value;
        else if (p_obj.DW_AB !== undefined) dw_val = p_obj.DW_AB;

        badgeText = `ChemEx Fit (${(pb_val * 100).toFixed(1)}%, ${kex_val.toFixed(0)} s⁻¹)`;
        badgeBg = "#dcfce7";
        badgeColor = "#15803d";
    } else if (prof_inst && prof_inst.sim_params) {
        // Case 2: Modified user params
        pb_val = prof_inst.sim_params.PB !== undefined ? prof_inst.sim_params.PB : pb_val;
        kex_val = prof_inst.sim_params.KEX_AB !== undefined ? prof_inst.sim_params.KEX_AB : kex_val;
        csa_val = prof_inst.sim_params.CS_A !== undefined ? prof_inst.sim_params.CS_A : csa_val;
        dw_val = prof_inst.sim_params.DW_AB !== undefined ? prof_inst.sim_params.DW_AB : dw_val;

        badgeText = "Modified Initial Guess";
        badgeBg = "#fef3c7";
        badgeColor = "#b45309";
    } else {
        // Case 3: Initial guess from pre-analysis or defaults
        let b1 = parseFloat(document.getElementById("cest_b1") ? document.getElementById("cest_b1").value : 25) || 25.0;
        let cestOffsetsInput = document.getElementById("cest_offsets");
        let offsets_str = cestOffsetsInput ? cestOffsetsInput.value.trim() : "";
        let offsets = offsets_str ? offsets_str.split(/\s+/).map(Number).filter(v => !isNaN(v)) : [];

        let fitResult = prof_inst ? prof_inst.fit_result : null;
        let peaksArr = (fitResult && Array.isArray(fitResult.peaks)) ? fitResult.peaks : (prof_inst && prof_inst.fitted_peaks ? prof_inst.fitted_peaks : null);

        if (peaksArr && peaksArr.length >= 2 && offsets.length > 0 && spec_params.n15_mhz) {
            let sorted_peaks = [...peaksArr].sort((a, b) => {
                let vA = (a.A || 0) * (a.fwhm || 0);
                let vB = (b.A || 0) * (b.fwhm || 0);
                return vB - vA;
            });
            let dip1 = sorted_peaks[0];
            let dip2 = sorted_peaks[1];

            let on_res = [];
            for (let i = 0; i < offsets.length; i++) {
                if (Math.abs(offsets[i]) < 10000) on_res.push({ plane: i + 1, offset: offsets[i] });
            }
            function p2off_local(p) {
                if (on_res.length === 0) return 0;
                if (on_res.length === 1) return on_res[0].offset;
                if (p <= on_res[0].plane) {
                    let slope = (on_res[1].offset - on_res[0].offset) / (on_res[1].plane - on_res[0].plane);
                    return on_res[0].offset + (p - on_res[0].plane) * slope;
                }
                let last = on_res.length - 1;
                if (p >= on_res[last].plane) {
                    let slope = (on_res[last].offset - on_res[last - 1].offset) / (on_res[last].plane - on_res[last - 1].plane);
                    return on_res[last].offset + (p - on_res[last].plane) * slope;
                }
                for (let j = 0; j < last; j++) {
                    if (p >= on_res[j].plane && p <= on_res[j + 1].plane) {
                        let sp = on_res[j + 1].plane - on_res[j].plane;
                        return on_res[j].offset + ((p - on_res[j].plane) / sp) * (on_res[j + 1].offset - on_res[j].offset);
                    }
                }
                return on_res[last].offset;
            }

            let hz1 = p2off_local(dip1.x0);
            let hz2 = p2off_local(dip2.x0);
            let diff_ppm = (hz2 - hz1) / spec_params.n15_mhz;
            if (Math.abs(diff_ppm) > 0.01 && Math.abs(diff_ppm) < 50.0) {
                dw_val = parseFloat(diff_ppm.toFixed(2));
                if (Object.is(dw_val, -0)) dw_val = 0.0;
            }

            let p_left = dip2.x0 - dip2.fwhm / 2.0;
            let p_right = dip2.x0 + dip2.fwhm / 2.0;
            let w_hz = Math.abs(p2off_local(p_right) - p2off_local(p_left));
            let kex_diff = w_hz - 2.0 * b1;
            kex_val = (kex_diff > 0) ? (Math.PI * kex_diff) : Math.max(10.0, Math.PI * Math.abs(kex_diff));
            kex_val = parseFloat(kex_val.toFixed(1));

            let vol1 = (dip1.A || 0) * (dip1.fwhm || 0);
            let vol2 = (dip2.A || 0) * (dip2.fwhm || 0);
            if (vol1 > 0 && kex_val > 0) {
                let rel_vol = vol2 / vol1;
                pb_val = parseFloat((rel_vol * (1.0 / kex_val)).toPrecision(3));
                pb_val = Math.max(0.0001, Math.min(0.49, pb_val));
            }
        }

        badgeText = "Initial Guess";
        badgeBg = "#e0f2fe";
        badgeColor = "#0369a1";
    }

    if (badge) {
        badge.innerText = badgeText;
        badge.style.background = badgeBg;
        badge.style.color = badgeColor;
    }

    set_single_peak_sim_params_to_ui({
        PB: pb_val,
        KEX_AB: kex_val,
        CS_A: csa_val,
        DW_AB: dw_val
    });

    setup_sim_panel_events();
}

/**
 * Run CEST pre-analysis: negative peak picking/fitting along the profile of all pseudo3D peaks.
 * Highlights peaks with >= 2 peaks in their profile.
 * Note: Does not add overlay rings to main_plot per user specification.
 */
function run_cest_pre_analysis(is_manual = false) {
    let peaks_object = get_current_peak_object();
    // If no peaks currently displayed, or displayed peaks have no pseudo3D data, check pseudo3d_fitted_peaks_object
    if (!peaks_object || !peaks_object.columns || peaks_object.columns.length === 0 || !peaks_object.columns[0] || peaks_object.columns[0].length === 0) {
        peaks_object = pseudo3d_fitted_peaks_object;
        if (peaks_object) {
            current_spectrum_index_of_peaks = -2;
            current_flag_of_peaks = 'fitted';
        }
    } else {
        // If current peaks don't have Z_A headers and don't have pseudo3d profile, fallback to pseudo3d_fitted_peaks_object
        let testProfile = get_pseudo3d_peak_profile_data(1, peaks_object);
        if ((!testProfile || testProfile.length < 3) && pseudo3d_fitted_peaks_object && pseudo3d_fitted_peaks_object.columns && pseudo3d_fitted_peaks_object.columns[0] && pseudo3d_fitted_peaks_object.columns[0].length > 0) {
            peaks_object = pseudo3d_fitted_peaks_object;
            current_spectrum_index_of_peaks = -2;
            current_flag_of_peaks = 'fitted';
        }
    }

    if (!peaks_object || !peaks_object.columns || peaks_object.columns.length === 0 || !peaks_object.columns[0] || peaks_object.columns[0].length === 0) {
        if (is_manual) alert("No pseudo-3D peak data found. Please load or fit pseudo-3D peaks first.");
        return;
    }

    let testProfile = get_pseudo3d_peak_profile_data(1, peaks_object);
    if (!testProfile || testProfile.length < 3) {
        if (is_manual) alert("Current peak dataset does not contain pseudo-3D profile data (e.g. Z_A columns).");
        return;
    }

    let statusEl = document.getElementById("cest_pre_analysis_status");
    let btnPre = document.getElementById("button_cest_pre_analysis");
    if (statusEl) {
        statusEl.innerHTML = '<span style="color: #1976d2;">Running pre-analysis fitting...</span>';
    }
    if (btnPre) btnPre.disabled = true;

    // Reset filter state
    cest_filter_multi_peaks_only = false;

    // In case of rerun preanalysis, clear previous result first:
    cest_multi_peak_indices = [];
    if (peaks_object) {
        peaks_object.cest_multi_peak_indices = [];
        if (peaks_object.peak_profiles) {
            for (let k in peaks_object.peak_profiles) {
                if (peaks_object.peak_profiles[k]) {
                    peaks_object.peak_profiles[k].fit_result = null;
                }
            }
        }
    }
    if (pseudo3d_fitted_peaks_object && pseudo3d_fitted_peaks_object !== peaks_object) {
        pseudo3d_fitted_peaks_object.cest_multi_peak_indices = [];
        if (pseudo3d_fitted_peaks_object.peak_profiles) {
            for (let k in pseudo3d_fitted_peaks_object.peak_profiles) {
                if (pseudo3d_fitted_peaks_object.peak_profiles[k]) {
                    pseudo3d_fitted_peaks_object.peak_profiles[k].fit_result = null;
                }
            }
        }
    }

    apply_multi_peak_highlights();
    let btnFilter = document.getElementById("button_cest_filter_multi_peaks");
    if (btnFilter) {
        btnFilter.disabled = true;
        btnFilter.textContent = "Show ≥2 Peaks Only";
        btnFilter.style.backgroundColor = "";
    }
    let btnHeaderFilter = document.getElementById("button_peak_area_filter_multi");
    if (btnHeaderFilter) {
        btnHeaderFilter.style.display = 'none';
        btnHeaderFilter.disabled = true;
    }

    if (pseudo3d_profile_plot_instance && current_pseudo3d_profile_peak_index) {
        show_pseudo3d_peak_profile(current_pseudo3d_profile_peak_index);
    }

    // If using pseudo3d_fitted_peaks_object, make sure the checkbox is checked
    if (peaks_object === pseudo3d_fitted_peaks_object) {
        let p3dCheck = document.getElementById("show_pseudo3d_peaks");
        if (p3dCheck) p3dCheck.checked = true;
    }

    setTimeout(() => {
        try {
            const total_peaks = peaks_object.columns[0].length;
            cest_multi_peak_indices = [];

            let cestOffsetsInput = document.getElementById("cest_offsets");
            let explicit_x = null;
            if (cestOffsetsInput && cestOffsetsInput.value.trim().length > 0) {
                let parsed = cestOffsetsInput.value.trim().split(/\s+/).map(Number).filter(v => !isNaN(v));
                if (parsed.length === testProfile.length) {
                    explicit_x = parsed;
                }
            }

            let x_col = peaks_object.get_column_by_header('X_PPM');
            let y_col = peaks_object.get_column_by_header('Y_PPM');

            for (let k = 1; k <= total_peaks; k++) {
                let profileData = get_pseudo3d_peak_profile_data(k, peaks_object);
                if (!profileData || profileData.length < 3) continue;

                let x_val = (x_col && x_col[k - 1] !== undefined) ? x_col[k - 1] : null;
                let y_val = (y_col && y_col[k - 1] !== undefined) ? y_col[k - 1] : null;

                let prof = null;
                if (typeof peaks_object.get_peak_profile === 'function') {
                    prof = peaks_object.get_peak_profile(k);
                }
                if (prof && typeof prof.fit_negative_pseudo_voigt_em !== 'function' && typeof peak_profile === 'function') {
                    Object.setPrototypeOf(prof, peak_profile.prototype);
                }
                if (!prof || typeof prof.fit_negative_pseudo_voigt_em !== 'function' || !prof.x || prof.x.length === 0) {
                    prof = new peak_profile(k, profileData, {
                        x_ppm: x_val,
                        y_ppm: y_val,
                        x_coords: null,
                        fit_window: 20,
                        asym_factor: 2.0,
                        max_intensity: 0.98
                    });
                    if (typeof peaks_object.set_peak_profile === 'function') {
                        peaks_object.set_peak_profile(k, prof);
                    }
                } else {
                    prof.fit_result = null;
                }

                let fitResult = (prof && typeof prof.fit_negative_pseudo_voigt_em === 'function')
                    ? prof.fit_negative_pseudo_voigt_em({ force_refit: true })
                    : null;
                let num_peaks = 0;
                if (fitResult && typeof fitResult.num_peaks === 'number') {
                    num_peaks = fitResult.num_peaks;
                } else if (prof && prof.fitted_peaks && Array.isArray(prof.fitted_peaks)) {
                    num_peaks = prof.fitted_peaks.length;
                }

                if (num_peaks >= 2) {
                    cest_multi_peak_indices.push(k);
                }
            }

            // Update status display
            if (statusEl) {
                statusEl.innerHTML = `<strong>Pre-analysis complete:</strong> Found <b style="color: #e65100;">${cest_multi_peak_indices.length}</b> peak${cest_multi_peak_indices.length === 1 ? '' : 's'} with ≥2 components (out of ${total_peaks} peaks).`;
            }

            // Enable filter button in CEST section
            let btnFilter = document.getElementById("button_cest_filter_multi_peaks");
            if (btnFilter) {
                btnFilter.disabled = false;
                btnFilter.textContent = `Show ≥2 Peaks Only (${cest_multi_peak_indices.length})`;
                btnFilter.style.backgroundColor = "";
            }

            let btnGen = document.getElementById("button_gen_chemex_input");
            if (btnGen) {
                btnGen.disabled = false;
            }
            let btnRun = document.getElementById("button_run_chemex");
            if (btnRun) {
                btnRun.disabled = false;
            }

            // Enable and display quick filter button in peak table header
            let btnHeaderFilter = document.getElementById("button_peak_area_filter_multi");
            if (btnHeaderFilter) {
                btnHeaderFilter.style.display = 'inline-block';
                btnHeaderFilter.disabled = false;
                btnHeaderFilter.textContent = `Show ≥2 Peaks Only (${cest_multi_peak_indices.length})`;
                btnHeaderFilter.style.backgroundColor = "#fff3e0";
            }

            // Show or refresh the peak table
            show_peak_table();
            apply_multi_peak_highlights();
        } finally {
            if (btnPre) btnPre.disabled = false;
        }
    }, 10);
}

/**
 * Apply highlighting to table rows for all peaks with >= 2 components.
 */
function apply_multi_peak_highlights() {
    let table = document.getElementById("peak_table");
    if (!table) return;
    let tbody = table.querySelector("tbody");
    if (!tbody) return;

    let rows = tbody.querySelectorAll("tr");
    rows.forEach(row => {
        let tds = row.querySelectorAll("td");
        if (tds.length === 0) return;
        let peakIndex = parseInt(row.getAttribute('data-peak-index') || tds[0].innerText);
        if (isNaN(peakIndex)) return;

        if (cest_multi_peak_indices.includes(peakIndex)) {
            row.classList.add("multi_peak_row");
            row.style.backgroundColor = "#ffe0b2";
            for (let c = 0; c < tds.length; c++) {
                tds[c].style.backgroundColor = "#ffe0b2";
            }
        } else {
            row.classList.remove("multi_peak_row");
            row.style.backgroundColor = "";
            for (let c = 0; c < tds.length; c++) {
                tds[c].style.backgroundColor = "";
            }
        }
        let badge = row.querySelector(".badge_multi_peak");
        if (badge) badge.remove();
    });
}

/**
 * Toggle peak list filtering to show only peaks with >= 2 components or show all peaks.
 */
function toggle_cest_filter_multi_peaks() {
    cest_filter_multi_peaks_only = !cest_filter_multi_peaks_only;

    let table = document.getElementById("peak_table");
    let rows = table ? table.querySelectorAll("tbody tr") : [];
    let peaks_object = get_current_peak_object() || pseudo3d_fitted_peaks_object;
    let total_count = (peaks_object && peaks_object.columns && peaks_object.columns[0]) ? peaks_object.columns[0].length : rows.length;
    let multi_count = cest_multi_peak_indices.length;

    rows.forEach(row => {
        let tds = row.querySelectorAll("td");
        if (tds.length === 0) return;
        let peakIndex = parseInt(row.getAttribute('data-peak-index') || tds[0].innerText);
        if (isNaN(peakIndex)) return;

        if (cest_filter_multi_peaks_only) {
            if (cest_multi_peak_indices.includes(peakIndex)) {
                row.style.display = "";
            } else {
                row.style.display = "none";
            }
        } else {
            row.style.display = "";
        }
    });

    let btnCest = document.getElementById("button_cest_filter_multi_peaks");
    let btnHeader = document.getElementById("button_peak_area_filter_multi");

    let text, bgColor;
    if (cest_filter_multi_peaks_only) {
        text = `Show All Peaks (${total_count})`;
        bgColor = "#ffe0b2";
    } else {
        text = `Show ≥2 Peaks Only (${multi_count})`;
        bgColor = "";
    }

    if (btnCest) {
        btnCest.textContent = text;
        btnCest.style.backgroundColor = bgColor;
    }
    if (btnHeader) {
        btnHeader.textContent = text;
        btnHeader.style.backgroundColor = bgColor || "#fff3e0";
    }
}

/**
 * Load CEST saturation offsets from an uploaded text/list/tab file and fill in #cest_offsets
 * @param {HTMLInputElement} inputEl
 */
function load_cest_offsets_file(inputEl) {
    if (!inputEl || !inputEl.files || inputEl.files.length === 0) return;
    const file = inputEl.files[0];
    const reader = track_file_reader(new FileReader());

    reader.onload = function (e) {
        const text = e.target.result;
        if (!text || typeof text !== 'string') return;

        const lines = text.split(/\r?\n/);
        let numbers = [];

        // Filter comment lines and empty lines
        let validLines = [];
        for (let line of lines) {
            let trimmed = line.trim();
            if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith(';') || trimmed.startsWith('//') || trimmed.startsWith('/*')) {
                continue;
            }
            validLines.push(trimmed);
        }

        // Check if 2-column table format (index, offset)
        let isTwoColumn = validLines.length > 1 && validLines.every(l => {
            let parts = l.split(/[\s,]+/);
            return parts.length === 2 && !isNaN(Number(parts[0])) && !isNaN(Number(parts[1]));
        });

        if (isTwoColumn) {
            let firstCols = validLines.map(l => Number(l.split(/[\s,]+/)[0]));
            let isIndex = firstCols.every((v, i) => v === i + 1 || v === i);
            if (isIndex) {
                numbers = validLines.map(l => Number(l.split(/[\s,]+/)[1]));
            } else {
                numbers = validLines.flatMap(l => l.split(/[\s,]+/).map(Number).filter(v => !isNaN(v)));
            }
        } else {
            for (let line of validLines) {
                let tokens = line.split(/[\s,]+/);
                for (let tok of tokens) {
                    let num = Number(tok);
                    if (!isNaN(num) && isFinite(num)) {
                        numbers.push(num);
                    }
                }
            }
        }

        if (numbers.length === 0) {
            alert("No numeric offset values found in the uploaded file: " + file.name);
            inputEl.value = "";
            return;
        }

        const offsetsInput = document.getElementById("cest_offsets");
        if (offsetsInput) {
            offsetsInput.value = numbers.join(' ');
        }

        const statusEl = document.getElementById("cest_pre_analysis_status");
        if (statusEl) {
            statusEl.innerHTML = `<span style="color: #2e7d32; font-weight: bold;">Loaded ${numbers.length} offsets (Hz) from ${file.name}</span>`;
        }

        console.log(`Loaded ${numbers.length} CEST offsets from ${file.name}:`, numbers);

        if (typeof pseudo3d_fitted_peaks_object !== 'undefined' && pseudo3d_fitted_peaks_object) {
            pseudo3d_fitted_peaks_object.cest_offsets = offsetsInput ? offsetsInput.value : numbers.join(' ');
        }

        chemex_generated_manifest = null;
        let btnGen = document.getElementById("button_gen_chemex_input");
        if (btnGen) {
            btnGen.disabled = false;
        }
        let btnRun = document.getElementById("button_run_chemex");
        if (btnRun) {
            btnRun.disabled = false;
        }

        inputEl.value = "";

        // If profile modal is open, refresh current peak profile plot
        if (typeof current_selected_peak_index === 'number' && current_selected_peak_index > 0) {
            let modal = document.getElementById('pseudo3d_profile_modal');
            if (modal && modal.style.display !== 'none') {
                show_pseudo3d_peak_profile(current_selected_peak_index);
            }
        }
    };

    reader.onerror = function (err) {
        console.error("Error reading offset file:", err);
        alert("Failed to read file: " + file.name);
        inputEl.value = "";
    };

    reader.readAsText(file);
}

// ==========================================
// ChemEx CEST Fitting Integration
// ==========================================
let chemex_worker = null;
let chemex_worker_ready = false;
let chemex_is_running = false;
let chemex_generated_manifest = null;

// Lightweight Pure JS ZIP Archive Builder (Preserves folder hierarchies, STORE mode)
let chemex_crc32_table = null;
function get_chemex_crc32_table() {
    if (!chemex_crc32_table) {
        let table = [];
        for (let n = 0; n < 256; n++) {
            let c = n;
            for (let k = 0; k < 8; k++) {
                c = ((c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1));
            }
            table[n] = c;
        }
        chemex_crc32_table = table;
    }
    return chemex_crc32_table;
}

function calc_chemex_crc32(bytes) {
    const table = get_chemex_crc32_table();
    let crc = 0 ^ (-1);
    for (let i = 0; i < bytes.length; i++) {
        crc = (crc >>> 8) ^ table[(crc ^ bytes[i]) & 0xFF];
    }
    return (crc ^ (-1)) >>> 0;
}

function create_zip_archive(filesMap) {
    const encoder = new TextEncoder();
    const localHeaders = [];
    const centralEntries = [];
    let offset = 0;

    const dirs = new Set();
    for (const rawPath of Object.keys(filesMap)) {
        const parts = rawPath.replace(/\\/g, '/').split('/');
        for (let i = 1; i < parts.length; i++) {
            dirs.add(parts.slice(0, i).join('/') + '/');
        }
    }

    const allEntries = [];
    for (const d of dirs) {
        allEntries.push({ path: d, content: new Uint8Array(0), isDir: true });
    }
    for (const [p, c] of Object.entries(filesMap)) {
        allEntries.push({ path: p.replace(/\\/g, '/'), content: c, isDir: false });
    }

    for (const entry of allEntries) {
        const nameBytes = encoder.encode(entry.path);
        const dataBytes = entry.isDir ? new Uint8Array(0) : ((typeof entry.content === 'string') ? encoder.encode(entry.content) : new Uint8Array(entry.content));
        const dataCrc = entry.isDir ? 0 : calc_chemex_crc32(dataBytes);
        const dataLen = dataBytes.length;

        // DOS date/time (2026-01-01 00:00:00)
        const dosTime = 0;
        const dosDate = ((2026 - 1980) << 9) | (1 << 5) | 1;

        // Local Header (30 bytes + name + data)
        const lh = new Uint8Array(30 + nameBytes.length + dataBytes.length);
        const lhView = new DataView(lh.buffer);
        lhView.setUint32(0, 0x04034b50, true);
        lhView.setUint16(4, 20, true);
        lhView.setUint16(6, 0x0800, true);     // bit 11 = UTF-8
        lhView.setUint16(8, 0, true);          // STORE (no compression)
        lhView.setUint16(10, dosTime, true);
        lhView.setUint16(12, dosDate, true);
        lhView.setUint32(14, dataCrc, true);
        lhView.setUint32(18, dataLen, true);
        lhView.setUint32(22, dataLen, true);
        lhView.setUint16(26, nameBytes.length, true);
        lhView.setUint16(28, 0, true);
        lh.set(nameBytes, 30);
        lh.set(dataBytes, 30 + nameBytes.length);
        localHeaders.push(lh);

        // Central Directory Entry (46 bytes + name)
        const cd = new Uint8Array(46 + nameBytes.length);
        const cdView = new DataView(cd.buffer);
        cdView.setUint32(0, 0x02014b50, true);
        cdView.setUint16(4, 20, true);
        cdView.setUint16(6, 20, true);
        cdView.setUint16(8, 0x0800, true);
        cdView.setUint16(10, 0, true);
        cdView.setUint16(12, dosTime, true);
        cdView.setUint16(14, dosDate, true);
        cdView.setUint32(16, dataCrc, true);
        cdView.setUint32(20, dataLen, true);
        cdView.setUint32(24, dataLen, true);
        cdView.setUint16(28, nameBytes.length, true);
        cdView.setUint16(30, 0, true);
        cdView.setUint16(32, 0, true);
        cdView.setUint16(34, 0, true);
        cdView.setUint16(36, 0, true);
        cdView.setUint32(38, entry.isDir ? 0x10 : 0x20, true);
        cdView.setUint32(42, offset, true);
        cd.set(nameBytes, 46);
        centralEntries.push(cd);

        offset += lh.length;
    }

    const cdOffset = offset;
    let cdSize = 0;
    for (const cd of centralEntries) cdSize += cd.length;

    const eocd = new Uint8Array(22);
    const eocdView = new DataView(eocd.buffer);
    eocdView.setUint32(0, 0x06054b50, true);
    eocdView.setUint16(4, 0, true);
    eocdView.setUint16(6, 0, true);
    eocdView.setUint16(8, centralEntries.length, true);
    eocdView.setUint16(10, centralEntries.length, true);
    eocdView.setUint32(12, cdSize, true);
    eocdView.setUint32(16, cdOffset, true);
    eocdView.setUint16(20, 0, true);

    const totalLen = cdOffset + cdSize + 22;
    const out = new Uint8Array(totalLen);
    let p = 0;
    for (const lh of localHeaders) {
        out.set(lh, p);
        p += lh.length;
    }
    for (const cd of centralEntries) {
        out.set(cd, p);
        p += cd.length;
    }
    out.set(eocd, p);
    return out;
}

function append_chemex_log(msg) {
    const logEl = document.getElementById("log");
    if (logEl) {
        logEl.value += msg;
        logEl.scrollTop = logEl.scrollHeight;
    }
}

function get_or_init_chemex_worker() {
    return new Promise((resolve, reject) => {
        if (chemex_worker && chemex_worker_ready) {
            resolve(chemex_worker);
            return;
        }

        const statusEl = document.getElementById("cest_result");
        if (statusEl) {
            statusEl.innerHTML = '<span style="color: #1976d2;">Initializing ChemEx (loading Pyodide & Python packages)...</span>';
        }
        append_chemex_log("\n[ChemEx] Initializing WebAssembly environment (Pyodide v0.28.0)...\n");

        if (!chemex_worker) {
            chemex_worker = new Worker("js/chemex_worker.js?v=" + Date.now());

            chemex_worker.onmessage = function (e) {
                const msg = e.data || {};
                if (msg.type === "stdout" || msg.type === "stderr") {
                    append_chemex_log(msg.text);
                } else if (msg.type === "status") {
                    append_chemex_log(`> [ChemEx Status] ${msg.text}\n`);
                    if (statusEl) {
                        statusEl.innerHTML = `<span style="color: #1976d2;">${msg.text}</span>`;
                    }
                } else if (msg.type === "ready") {
                    chemex_worker_ready = true;
                    append_chemex_log(`> [ChemEx Ready] Python ${msg.pythonVersion}, ChemEx v${msg.chemexVersion} loaded.\n`);
                    if (statusEl) {
                        statusEl.innerHTML = '<span style="color: #2e7d32;">ChemEx ready</span>';
                    }
                    resolve(chemex_worker);
                } else if (msg.type === "init_error") {
                    chemex_worker_ready = false;
                    append_chemex_log(`> [ChemEx Init Error] ${msg.error}\n`);
                    if (statusEl) {
                        statusEl.innerHTML = `<span style="color: #d32f2f;">ChemEx Init Error: ${msg.error}</span>`;
                    }
                    reject(new Error(msg.error));
                }
            };

            chemex_worker.onerror = function (err) {
                console.error("ChemEx Worker Error:", err);
                append_chemex_log(`> [ChemEx Worker Error] ${err.message || err}\n`);
                if (statusEl) {
                    statusEl.innerHTML = `<span style="color: #d32f2f;">ChemEx worker error: ${err.message || err}</span>`;
                }
                reject(err);
            };

            chemex_worker.postMessage({ type: "init" });
        } else {
            const readyHandler = function (e) {
                if (e.data && e.data.type === "ready") {
                    chemex_worker.removeEventListener("message", readyHandler);
                    resolve(chemex_worker);
                } else if (e.data && e.data.type === "init_error") {
                    chemex_worker.removeEventListener("message", readyHandler);
                    reject(new Error(e.data.error));
                }
            };
            chemex_worker.addEventListener("message", readyHandler);
        }
    });
}

function generate_chemex_input() {
    let peaks_object = get_current_peak_object();
    if (!peaks_object || !peaks_object.columns || peaks_object.columns.length === 0 || !peaks_object.columns[0] || peaks_object.columns[0].length === 0) {
        peaks_object = pseudo3d_fitted_peaks_object;
        if (peaks_object) {
            current_spectrum_index_of_peaks = -2;
            current_flag_of_peaks = 'fitted';
        }
    }
    if (!peaks_object || !peaks_object.columns || peaks_object.columns.length === 0 || !peaks_object.columns[0] || peaks_object.columns[0].length === 0) {
        alert("No pseudo-3D peak data found. Please load or fit pseudo-3D peaks first.");
        return null;
    }

    let testProfile = get_pseudo3d_peak_profile_data(1, peaks_object);
    if (!testProfile || testProfile.length < 3) {
        alert("Current peak dataset does not contain pseudo-3D profile data (e.g. Z_A columns).");
        return null;
    }

    let cestOffsetsInput = document.getElementById("cest_offsets");
    let offsets_str = cestOffsetsInput ? cestOffsetsInput.value.trim() : "";
    if (!offsets_str) {
        alert("Please provide CEST saturation offsets in Hz (or click 'Upload offset file').");
        return null;
    }
    let offsets = offsets_str.split(/\s+/).map(Number).filter(v => !isNaN(v));
    if (offsets.length !== testProfile.length) {
        alert(`Mismatch: You provided ${offsets.length} saturation offsets, but the profile has ${testProfile.length} planes.`);
        return null;
    }

    let x_col = (typeof peaks_object.get_column_by_header === 'function') ? peaks_object.get_column_by_header('X_PPM') : null;
    let y_col = (typeof peaks_object.get_column_by_header === 'function') ? peaks_object.get_column_by_header('Y_PPM') : null;

    // Determine target peaks: fit all peaks where preprocessing shows >= 2 dips
    let target_peaks = [];
    if (Array.isArray(cest_multi_peak_indices) && cest_multi_peak_indices.length > 0) {
        target_peaks = [...cest_multi_peak_indices];
    } else {
        const total_peaks = peaks_object.columns[0].length;
        for (let k = 1; k <= total_peaks; k++) {
            let profData = get_pseudo3d_peak_profile_data(k, peaks_object);
            if (!profData || profData.length < 3) continue;
            let x_val = (x_col && x_col[k - 1] !== undefined) ? x_col[k - 1] : null;
            let y_val = (y_col && y_col[k - 1] !== undefined) ? y_col[k - 1] : null;
            let prof = null;
            if (typeof peaks_object.get_peak_profile === 'function') prof = peaks_object.get_peak_profile(k);
            if (prof && typeof prof.fit_negative_pseudo_voigt_em !== 'function' && typeof peak_profile === 'function') {
                Object.setPrototypeOf(prof, peak_profile.prototype);
            }
            if ((!prof || typeof prof.fit_negative_pseudo_voigt_em !== 'function' || !prof.x || prof.x.length === 0) && typeof peak_profile === 'function') {
                prof = new peak_profile(k, profData, { x_ppm: x_val, y_ppm: y_val, x_coords: null, fit_window: 20, asym_factor: 2.0 });
                if (typeof peaks_object.set_peak_profile === 'function') peaks_object.set_peak_profile(k, prof);
            }
            if (prof && typeof prof.fit_negative_pseudo_voigt_em === 'function') {
                let fitResult = prof.fit_negative_pseudo_voigt_em();
                let num_peaks = (fitResult && typeof fitResult.num_peaks === 'number') ? fitResult.num_peaks : (prof.fitted_peaks ? prof.fitted_peaks.length : 0);
                if (num_peaks >= 2) target_peaks.push(k);
            }
        }
        cest_multi_peak_indices = target_peaks;
        apply_multi_peak_highlights();
    }

    if (target_peaks.length === 0) {
        alert("Pre-analysis found no peaks with ≥2 dips along their CEST profile. Please verify your offsets or peak picking.");
        return null;
    }

    let b1 = parseFloat(document.getElementById("cest_b1").value) || 25.0;
    let time_t1 = parseFloat(document.getElementById("time_t1").value) || 1.0;
    let b1_inh_inf = document.getElementById("cest_b1_inh_inf") ? document.getElementById("cest_b1_inh_inf").checked : false;

    // Retrieve spectrometer frequency and carrier
    let spec_params = get_cest_spectrometer_params();
    let h_larmor_frq = spec_params.h_larmor_frq;
    let carrier = spec_params.carrier;
    let n15_mhz = spec_params.n15_mhz;

    // Helper to calculate pseudo-Voigt dip integrated volume / area:
    function calc_dip_volume(p) {
        if (!p) return 0;
        let A = Math.abs(p.A || 0);
        let fwhm = Math.max(p.fwhm || 0, 1e-6);
        let lf = Math.min(1.0, Math.max(0.0, (typeof p.lfrac === 'number') ? p.lfrac : 0.5));
        // Pseudo-Voigt area: A * fwhm * ((1 - lf)*sqrt(pi/(4*ln2)) + lf*(pi/2))
        let g_factor = 1.064467019;
        let l_factor = 1.570796327;
        return A * fwhm * ((1.0 - lf) * g_factor + lf * l_factor);
    }

    // Collect on-resonance planes for interpolation
    let on_res = [];
    for (let i = 0; i < offsets.length; i++) {
        if (Math.abs(offsets[i]) < 10000) {
            on_res.push({ plane: i + 1, offset: offsets[i] });
        }
    }
    function p2off(p) {
        if (on_res.length === 0) return 0;
        if (on_res.length === 1) return on_res[0].offset;
        if (p <= on_res[0].plane) {
            let slope = (on_res[1].offset - on_res[0].offset) / (on_res[1].plane - on_res[0].plane);
            return on_res[0].offset + (p - on_res[0].plane) * slope;
        }
        let last = on_res.length - 1;
        if (p >= on_res[last].plane) {
            let slope = (on_res[last].offset - on_res[last - 1].offset) / (on_res[last].plane - on_res[last - 1].plane);
            return on_res[last].offset + (p - on_res[last].plane) * slope;
        }
        for (let j = 0; j < last; j++) {
            if (p >= on_res[j].plane && p <= on_res[j + 1].plane) {
                let sp = on_res[j + 1].plane - on_res[j].plane;
                return on_res[j].offset + ((p - on_res[j].plane) / sp) * (on_res[j + 1].offset - on_res[j].offset);
            }
        }
        return on_res[last].offset;
    }

    let hasRefPoint = offsets.some(off => Math.abs(off) > 10000);
    let filesManifest = {};
    let profilesDictToml = "";
    let csaToml = "";
    let dwToml = "";
    let sampleDataPreview = "";
    let all_rel_vols = [];
    let all_w = [];
    let all_kex = [];
    let all_pb = [];
    let dipSummaryLines = [];

    for (let peakIndex of target_peaks) {
        let residue = peakIndex + "N";
        let profData = get_pseudo3d_peak_profile_data(peakIndex, peaks_object);
        if (!profData || profData.length === 0) continue;

        let y_ppm = (y_col && y_col[peakIndex - 1] !== undefined) ? y_col[peakIndex - 1] : carrier;

        let dw_est = 3.0;
        let peak_rel_vol = null;
        let prof_inst = typeof peaks_object.get_peak_profile === 'function' ? peaks_object.get_peak_profile(peakIndex) : null;
        if (prof_inst && typeof prof_inst.fit_negative_pseudo_voigt_em !== 'function' && typeof peak_profile === 'function') {
            Object.setPrototypeOf(prof_inst, peak_profile.prototype);
        }
        if ((!prof_inst || typeof prof_inst.fit_negative_pseudo_voigt_em !== 'function' || !prof_inst.x || prof_inst.x.length === 0) && typeof peak_profile === 'function') {
            let x_val = (x_col && x_col[peakIndex - 1] !== undefined) ? x_col[peakIndex - 1] : null;
            let y_val = (y_col && y_col[peakIndex - 1] !== undefined) ? y_col[peakIndex - 1] : null;
            prof_inst = new peak_profile(peakIndex, profData, { x_ppm: x_val, y_ppm: y_val, x_coords: null, fit_window: 20, asym_factor: 2.0 });
            if (typeof peaks_object.set_peak_profile === 'function') peaks_object.set_peak_profile(peakIndex, prof_inst);
        }

        let fitResult = (prof_inst && prof_inst.fit_result) ? prof_inst.fit_result : (prof_inst && typeof prof_inst.fit_negative_pseudo_voigt_em === 'function' ? prof_inst.fit_negative_pseudo_voigt_em() : null);
        let peaksArr = (fitResult && Array.isArray(fitResult.peaks)) ? fitResult.peaks : (prof_inst && prof_inst.fitted_peaks ? prof_inst.fitted_peaks : null);

        if (peaksArr && peaksArr.length >= 2) {
            // Sort dips descending by volume so dip1 is major (ground state A), dip2 is minor (excited state B)
            let sorted_peaks = [...peaksArr].sort((a, b) => calc_dip_volume(b) - calc_dip_volume(a));
            let dip1 = sorted_peaks[0]; // 1st one: major dip
            let dip2 = sorted_peaks[1]; // 2nd one: minor dip

            let vol1 = calc_dip_volume(dip1);
            let vol2 = calc_dip_volume(dip2);
            if (vol1 > 0) {
                peak_rel_vol = vol2 / vol1;
                all_rel_vols.push(peak_rel_vol);
            }

            let hz1 = p2off(dip1.x0);
            let hz2 = p2off(dip2.x0);

            // Dip distance in unit of ppm, keeping correct algebraic sign:
            // Delta_omega_AB = (offset_B - offset_A) / (15N frequency in MHz)
            let diff_hz = hz2 - hz1;
            let diff_ppm = diff_hz / n15_mhz;
            if (Math.abs(diff_ppm) > 0.01 && Math.abs(diff_ppm) < 50.0) {
                dw_est = parseFloat(diff_ppm.toFixed(2));
                if (Object.is(dw_est, -0)) dw_est = 0.0;
            }

            // Calculate minor peak width w (in Hz):
            let p_left = dip2.x0 - dip2.fwhm / 2.0;
            let p_right = dip2.x0 + dip2.fwhm / 2.0;
            let w_hz = Math.abs(p2off(p_right) - p2off(p_left));
            all_w.push(w_hz);

            // Initial guess of KEX_AB for this peak: pi * (w - 2 * b1)
            let kex_diff = w_hz - 2.0 * b1;
            let kex_peak = (kex_diff > 0) ? (Math.PI * kex_diff) : Math.max(10.0, Math.PI * Math.abs(kex_diff));
            all_kex.push(kex_peak);

            // Initial guess of Pb for this peak: (peak volume ratio) * (1 / KEX_AB)
            let pb_peak = null;
            if (peak_rel_vol !== null && kex_peak > 0) {
                pb_peak = peak_rel_vol * (1.0 / kex_peak);
                all_pb.push(pb_peak);
            }

            let relPctStr = peak_rel_vol !== null ? (peak_rel_vol * 100).toFixed(2) + "%" : "N/A";
            let pbStr = pb_peak !== null ? (pb_peak * 100).toFixed(3) + "%" : "N/A";
            dipSummaryLines.push(`  Peak #${peakIndex} (${residue}): Dip 1 @ ${hz1.toFixed(1)} Hz (vol: ${vol1.toFixed(3)}), Dip 2 @ ${hz2.toFixed(1)} Hz (vol: ${vol2.toFixed(3)}, w: ${w_hz.toFixed(1)} Hz) -> DW_AB = ${dw_est >= 0 ? '+' : ''}${dw_est.toFixed(2)} ppm, vol_ratio = ${relPctStr}, KEX_AB = ${kex_peak.toFixed(1)} s⁻¹, pB = ${pbStr}`);
        } else {
            dipSummaryLines.push(`  Peak #${peakIndex} (${residue}): <2 dips resolved, using default DW_AB = ${dw_est.toFixed(2)} ppm`);
        }

        profilesDictToml += `${residue} = "${residue}.out"\n`;
        csaToml += `${residue} = ${y_ppm.toFixed(3)}\n`;
        dwToml += `${residue} = ${dw_est.toFixed(2)}\n`;

        let baseline_intensity = 1.0;
        if (prof_inst && prof_inst.fit_result && typeof prof_inst.fit_result.y0 === 'number') {
            baseline_intensity = prof_inst.fit_result.y0;
        } else {
            baseline_intensity = d3.max(profData, d => d.value) || 1.0;
        }
        let noise_est = Math.abs(baseline_intensity) * 0.01;

        let outLines = ["#Offset (Hz)        Intensity    Uncertainty"];
        if (!hasRefPoint) {
            outLines.push(` -1.00000000e+05  ${baseline_intensity.toExponential(7)}  ${noise_est.toExponential(7)}`);
        }

        for (let i = 0; i < profData.length; i++) {
            let off = offsets[i];
            let val = profData[i].value;
            let err = (typeof profData[i].std === 'number' && profData[i].std > 0) ? profData[i].std : noise_est;
            outLines.push(`  ${off.toExponential(7)}  ${val.toExponential(7)}  ${err.toExponential(7)}`);
        }

        let dataContent = outLines.join("\n") + "\n";
        filesManifest[`Data/${residue}.out`] = dataContent;

        if (!sampleDataPreview) {
            sampleDataPreview = `--- File: Data/${residue}.out (Peak #${peakIndex}, ${outLines.length - 1} points) ---\n` +
                outLines.slice(0, 8).join("\n") + "\n  ...\n";
        }
    }

    // Global initial guess for KEX_AB: pi * (w - 2*b1)
    let kex_input = 100.0;
    if (all_kex.length > 0) {
        all_kex.sort((a, b) => a - b);
        let mid = Math.floor(all_kex.length / 2);
        let median_kex = (all_kex.length % 2 !== 0)
            ? all_kex[mid]
            : (all_kex[mid - 1] + all_kex[mid]) / 2.0;
        kex_input = Math.max(5.0, Math.min(10000.0, median_kex));
        kex_input = parseFloat(kex_input.toFixed(1));
    }

    // Global initial guess for PB: (peak volume ratio) * (1 / KEX_AB)
    let pb_input = 0.03;
    if (all_pb.length > 0) {
        all_pb.sort((a, b) => a - b);
        let mid = Math.floor(all_pb.length / 2);
        let median_pb = (all_pb.length % 2 !== 0)
            ? all_pb[mid]
            : (all_pb[mid - 1] + all_pb[mid]) / 2.0;
        pb_input = Math.max(0.0001, Math.min(0.49, median_pb));
        pb_input = parseFloat(pb_input.toPrecision(4));
    } else if (all_rel_vols.length > 0 && kex_input > 0) {
        all_rel_vols.sort((a, b) => a - b);
        let mid = Math.floor(all_rel_vols.length / 2);
        let median_rel = (all_rel_vols.length % 2 !== 0)
            ? all_rel_vols[mid]
            : (all_rel_vols[mid - 1] + all_rel_vols[mid]) / 2.0;
        pb_input = Math.max(0.0001, Math.min(0.49, median_rel * (1.0 / kex_input)));
        pb_input = parseFloat(pb_input.toPrecision(4));
    }

    // b1_inh_scale = inf removes b1_distribution = { type = "dephasing" }
    let b1_dist_toml = b1_inh_inf ? "" : 'b1_distribution = { type = "dephasing" }\n';

    let expToml = `[experiment]
name = "cest_15n"
time_t1 = ${time_t1}
carrier = ${carrier.toFixed(3)}
b1_frq = ${b1.toFixed(1)}
${b1_dist_toml}
[conditions]
h_larmor_frq = ${h_larmor_frq.toFixed(3)}

[data]
path = "../Data/"
error = "scatter"

[data.profiles]
${profilesDictToml}`;

    let paramToml = `[GLOBAL]
PB = ${pb_input}
KEX_AB = ${kex_input}

[CS_A]
${csaToml}
[DW_AB]
${dwToml}`;

    filesManifest["Experiments/cest_15n.toml"] = expToml;
    filesManifest["Parameters/parameters.toml"] = paramToml;

    chemex_generated_manifest = {
        files: filesManifest,
        target_peaks: target_peaks,
        peaks_object: peaks_object
    };
    chemex_virtual_files_synced = false;

    let b1_inh_log = b1_inh_inf ? "inf (ideal / dephasing disabled)" : "dephasing enabled";
    let logMsg = "\n" +
        "================================================================================\n" +
        `[ChemEx] Generated Input Files for ${target_peaks.length} Multi-Dip Peak(s):\n` +
        `Target Peaks: ${target_peaks.map(p => '#' + p).join(', ')}\n` +
        `Spectrometer: 1H ${h_larmor_frq.toFixed(1)} MHz (15N ${n15_mhz.toFixed(3)} MHz), Carrier: ${carrier.toFixed(2)} ppm, B1: ${b1.toFixed(1)} Hz, Delay: ${time_t1} s\n` +
        `B1 Inhomogeneity: ${b1_inh_log}\n` +
        `Global Initial KEX_AB: ${kex_input} s⁻¹ (derived from π * (w - 2*b1) with B1 = ${b1.toFixed(1)} Hz)\n` +
        `Global Initial PB: ${pb_input} (${(pb_input * 100).toFixed(3)}% derived from vol_ratio * (1/KEX_AB))\n` +
        "--------------------------------------------------------------------------------\n" +
        "Dip Analysis per Peak:\n" +
        dipSummaryLines.join("\n") + "\n" +
        "================================================================================\n" +
        "--- File: Experiments/cest_15n.toml ---\n" +
        expToml + "\n\n" +
        "--- File: Parameters/parameters.toml ---\n" +
        paramToml + "\n\n" +
        sampleDataPreview +
        "================================================================================\n";
    append_chemex_log(logMsg);

    let btnSave = document.getElementById("button_save_chemex_input");
    if (btnSave) btnSave.disabled = false;
    let btnRun = document.getElementById("button_run_chemex");
    if (btnRun) btnRun.disabled = false;

    let statusEl = document.getElementById("cest_result");
    if (statusEl) {
        statusEl.innerHTML = `<span style="color: #2e7d32;">Generated ChemEx input for ${target_peaks.length} peak(s).</span>`;
    }

    return chemex_generated_manifest;
}

function save_chemex_input() {
    if (!chemex_generated_manifest || !chemex_generated_manifest.files) {
        let gen = generate_chemex_input();
        if (!gen) return;
    }

    let filesMap = chemex_generated_manifest.files;
    let fileCount = Object.keys(filesMap).length;
    let zipBytes = create_zip_archive(filesMap);

    let blob = new Blob([zipBytes], { type: "application/zip" });
    let url = URL.createObjectURL(blob);
    let a = document.createElement("a");
    a.href = url;
    a.download = "chemex_input.zip";
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);

    let statusEl = document.getElementById("cest_result");
    if (statusEl) {
        statusEl.innerHTML = `<span style="color: #2e7d32; font-weight: bold;">Saved chemex_input.zip (${fileCount} files)</span>`;
    }
    append_chemex_log(`> [ChemEx] Saved ${fileCount} input file(s) as chemex_input.zip\n`);
}

function run_chemex_only() {
    if (chemex_is_running) {
        alert("ChemEx fitting is already in progress. Please wait for the current run to finish.");
        return;
    }

    if (!chemex_generated_manifest || !chemex_generated_manifest.files) {
        let gen = generate_chemex_input();
        if (!gen) return;
    }

    let filesManifest = chemex_generated_manifest.files;
    let target_peaks = chemex_generated_manifest.target_peaks;
    let peaks_object = chemex_generated_manifest.peaks_object;

    // In case of rerun chemex, clear previous result first:
    if (peaks_object) {
        peaks_object.chemex_results = null;
        if (peaks_object.peak_profiles) {
            for (let k in peaks_object.peak_profiles) {
                if (peaks_object.peak_profiles[k]) {
                    peaks_object.peak_profiles[k].chemex_fit = null;
                }
            }
        }
    }
    if (pseudo3d_fitted_peaks_object && pseudo3d_fitted_peaks_object !== peaks_object) {
        pseudo3d_fitted_peaks_object.chemex_results = null;
        if (pseudo3d_fitted_peaks_object.peak_profiles) {
            for (let k in pseudo3d_fitted_peaks_object.peak_profiles) {
                if (pseudo3d_fitted_peaks_object.peak_profiles[k]) {
                    pseudo3d_fitted_peaks_object.peak_profiles[k].chemex_fit = null;
                }
            }
        }
    }

    let btnDl = document.getElementById("button_download_cest");
    if (btnDl) btnDl.disabled = true;

    // Refresh open profile plot if open to remove old ChemEx curve while running
    if (pseudo3d_profile_plot_instance && current_pseudo3d_profile_peak_index) {
        show_pseudo3d_peak_profile(current_pseudo3d_profile_peak_index);
    }

    chemex_is_running = true;
    window.colmarChemexBusy = true;
    let btnRun = document.getElementById("button_run_chemex");
    let btnGen = document.getElementById("button_gen_chemex_input");
    let statusEl = document.getElementById("cest_result");
    if (btnRun) btnRun.disabled = true;
    if (btnGen) btnGen.disabled = true;
    if (statusEl) statusEl.innerHTML = '<span style="color: #1976d2;">Launching ChemEx Web Worker...</span>';

    get_or_init_chemex_worker().then(worker => {
        if (statusEl) statusEl.innerHTML = '<span style="color: #1976d2;">Writing dataset to virtual filesystem...</span>';

        const fitHandler = function (e) {
            const msg = e.data || {};
            if (msg.type === "fit_all_complete") {
                chemex_worker.removeEventListener("message", fitHandler);
                chemex_is_running = false;
                window.colmarChemexBusy = false;
                chemex_virtual_files_synced = true;
                if (btnRun) btnRun.disabled = false;
                if (btnGen) btnGen.disabled = false;

                const resultData = msg.data || {};
                peaks_object.chemex_results = resultData;

                // Cache fitted profiles on peak_profile instances
                if (resultData.profiles) {
                    for (let resKey in resultData.profiles) {
                        let pNum = parseInt(resKey);
                        if (!isNaN(pNum) && typeof peaks_object.get_peak_profile === 'function') {
                            let profInst = peaks_object.get_peak_profile(pNum);
                            if (profInst) {
                                profInst.chemex_fit = resultData.profiles[resKey];
                            }
                        }
                    }
                }

                let gParams = (resultData.fitted_params && resultData.fitted_params.global) ? resultData.fitted_params.global : {};
                let pb_val = (gParams.PB && typeof gParams.PB.value === 'number') ? gParams.PB.value : null;
                let kex_val = (gParams.KEX_AB && typeof gParams.KEX_AB.value === 'number') ? gParams.KEX_AB.value : null;

                let summaryStr = `ChemEx fit finished for ${target_peaks.length} peak(s)`;
                if (pb_val !== null) summaryStr += ` | pB: ${(pb_val * 100).toFixed(1)}%`;
                if (kex_val !== null) summaryStr += ` | kex: ${kex_val.toFixed(0)} s⁻¹`;

                if (statusEl) {
                    statusEl.innerHTML = `<span style="color: #2e7d32; font-weight: bold;">${summaryStr}</span>`;
                }
                append_chemex_log(`\n> [ChemEx Fit Complete] ${summaryStr}\n`);

                let btnDl = document.getElementById("button_download_cest");
                if (btnDl) btnDl.disabled = false;

                // Overlap result to pop-up profile map:
                // If profile modal is open for a peak, update that peak; otherwise open modal for first multi-dip peak
                let activePeak = current_pseudo3d_profile_peak_index || current_selected_peak_index;
                if (!activePeak || !target_peaks.includes(activePeak)) {
                    activePeak = target_peaks[0];
                }
                show_pseudo3d_peak_profile(activePeak);
            } else if (msg.type === "fit_all_error") {
                chemex_worker.removeEventListener("message", fitHandler);
                chemex_is_running = false;
                window.colmarChemexBusy = false;
                if (btnRun) btnRun.disabled = false;
                if (btnGen) btnGen.disabled = false;
                if (statusEl) {
                    statusEl.innerHTML = `<span style="color: #d32f2f;">Fit error: ${msg.error}</span>`;
                }
                append_chemex_log(`\n> [ChemEx Error] ${msg.error}\n`);
                alert("ChemEx fitting failed: " + msg.error);
            }
        };

        worker.addEventListener("message", fitHandler);

        // 1. Sync virtual files into Pyodide MEMFS
        worker.postMessage({
            type: "sync_virtual_files",
            files: filesManifest,
            baseDir: "."
        });

        // 2. Execute ChemEx fit
        worker.postMessage({
            type: "run_chemex_fit_all",
            outputDir: "Output",
            baseDir: "."
        });
    }).catch(err => {
        chemex_is_running = false;
        window.colmarChemexBusy = false;
        if (btnRun) btnRun.disabled = false;
        if (btnGen) btnGen.disabled = false;
        if (statusEl) {
            statusEl.innerHTML = `<span style="color: #d32f2f;">Failed to start ChemEx: ${err.message || err}</span>`;
        }
        append_chemex_log(`\n> [ChemEx Worker Failed] ${err.message || err}\n`);
    });
}

function run_chemex_cest_fitting() {
    return run_chemex_only();
}

function download_chemex_cest_results() {
    if (!chemex_worker || !chemex_worker_ready) {
        alert("No ChemEx results available to download.");
        return;
    }
    let statusEl = document.getElementById("cest_result");
    if (statusEl) statusEl.innerHTML = '<span style="color: #1976d2;">Packaging results into zip...</span>';

    const zipHandler = function (e) {
        const msg = e.data || {};
        if (msg.type === "output_zip_ready") {
            chemex_worker.removeEventListener("message", zipHandler);
            window.colmarChemexBusy = false;
            if (statusEl) statusEl.innerHTML = '<span style="color: #2e7d32;">Results zip downloaded.</span>';

            let byteCharacters = atob(msg.zipBase64);
            let byteNumbers = new Array(byteCharacters.length);
            for (let i = 0; i < byteCharacters.length; i++) {
                byteNumbers[i] = byteCharacters.charCodeAt(i);
            }
            let byteArray = new Uint8Array(byteNumbers);
            let blob = new Blob([byteArray], { type: "application/zip" });
            let url = URL.createObjectURL(blob);
            let a = document.createElement("a");
            a.href = url;
            a.download = "chemex_cest_results.zip";
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            URL.revokeObjectURL(url);
        } else if (msg.type === "zip_error") {
            chemex_worker.removeEventListener("message", zipHandler);
            window.colmarChemexBusy = false;
            if (statusEl) statusEl.innerHTML = `<span style="color: #d32f2f;">Zip packaging error: ${msg.error}</span>`;
            alert("Failed to package ChemEx results: " + msg.error);
        }
    };

    chemex_worker.addEventListener("message", zipHandler);
    window.colmarChemexBusy = true;
    chemex_worker.postMessage({ type: "get_output_zip", outputDir: "Output" });
}

function unselect_peak_row() {
    if (current_selected_peak_row) {
        current_selected_peak_row.classList.remove('selected_peak_row');
        let isMulti = current_selected_peak_row.classList.contains('multi_peak_row');
        let bg = isMulti ? "#ffe0b2" : "";
        current_selected_peak_row.style.backgroundColor = bg;
        let tds = current_selected_peak_row.querySelectorAll("td");
        tds.forEach(td => td.style.backgroundColor = bg);
    }
    let peak_table = document.getElementById("peak_table");
    if (peak_table) {
        let highlighted = peak_table.querySelectorAll(".selected_peak_row");
        highlighted.forEach(r => {
            r.classList.remove("selected_peak_row");
            let isMulti = r.classList.contains('multi_peak_row');
            let bg = isMulti ? "#ffe0b2" : "";
            r.style.backgroundColor = bg;
            let tds = r.querySelectorAll("td");
            tds.forEach(td => td.style.backgroundColor = bg);
        });
    }
    current_selected_peak_row = null;
    current_selected_peak_index = null;
    if (main_plot && typeof main_plot.remove_selected_peak_cross === "function") {
        main_plot.remove_selected_peak_cross();
    }
    hide_pseudo3d_peak_profile();
}

function select_peak_row(row, peak_index) {
    unselect_peak_row();

    current_selected_peak_row = row;
    current_selected_peak_index = peak_index;

    row.classList.add('selected_peak_row');
    row.style.backgroundColor = "lightblue";
    let tds = row.querySelectorAll("td");
    tds.forEach(td => td.style.backgroundColor = "lightblue");

    let peaks_object = get_current_peak_object();
    if (peaks_object && main_plot) {
        let x_col = peaks_object.get_column_by_header('X_PPM');
        let y_col = peaks_object.get_column_by_header('Y_PPM');
        let idx = peak_index - 1;
        if (x_col && y_col && idx >= 0 && idx < x_col.length) {
            let x_ppm = x_col[idx];
            let y_ppm = y_col[idx];
            if (typeof main_plot.draw_selected_peak_cross === "function") {
                main_plot.draw_selected_peak_cross(x_ppm, y_ppm);
            }
        }
    }

    if (is_pseudo3d_active()) {
        show_pseudo3d_peak_profile(peak_index);
    }
}

function remove_peak_table() {
    unselect_peak_row();
    let peak_area = document.getElementById('peak_area');
    let table = peak_area.getElementsByTagName('table')[0];
    let btnHeader = document.getElementById("button_peak_area_filter_multi");
    if (btnHeader) btnHeader.style.display = 'none';

    /**
     * Remove all children from the table
     */
    table.removeEventListener('click', table_click_handler);
    while (table.firstChild) {
        table.removeChild(table.firstChild);
    }

    /**
     * Hide the peak_area
     */
    peak_area.style.display = "none";
}

function get_current_peak_object() {
    let peaks_object;
    if (current_spectrum_index_of_peaks === -1) {
        return;
    }
    else if (current_spectrum_index_of_peaks === -2) {
        peaks_object = pseudo3d_fitted_peaks_object;
    }
    else {
        if (current_flag_of_peaks === 'picked') {
            peaks_object = hsqc_spectra[current_spectrum_index_of_peaks].picked_peaks_object;
        }
        else if (current_flag_of_peaks === 'fitted') {
            peaks_object = hsqc_spectra[current_spectrum_index_of_peaks].fitted_peaks_object;
        }
    }
    return peaks_object;
}


function show_peak_table() {
    let peak_area = document.getElementById('peak_area');
    if (window.colmarWindowsPeakTableEnabled === false) {
        if (peak_area) peak_area.style.display = "none";
        return;
    }

    unselect_peak_row();
    /**
     * Step 1, clear current peak_table.
     * Get peak_area's all table children and remove them
     */
    let table = peak_area.getElementsByTagName('table')[0];
    let peaks_object = get_current_peak_object();

    /**
     * Remove old event listener
     */
    table.removeEventListener('click', table_click_handler);
    /**
     * Remove all children from the table
     */
    while (table.firstChild) {
        table.removeChild(table.firstChild);
    }

    /**
     * Create a new table from peaks_object
     * all children of the table will be replaced
     * @param peaks_object: the peaks object to be displayed
     * @param table: the HTML table element to be replaced
     */
    const previewLabels = get_assignment_preview_labels(peaks_object);
    if (previewLabels) {
        const previewPeaks = new cpeaks();
        previewPeaks.column_headers = peaks_object.column_headers.slice();
        previewPeaks.column_formats = peaks_object.column_formats.slice();
        previewPeaks.columns = peaks_object.columns.slice();
        set_peak_assignment_column(previewPeaks, previewLabels);
        createTable_from_peak(previewPeaks, table, false);
    } else {
        createTable_from_peak(peaks_object, table);
    }
    new Tablesort(table); //make all rows sortable


    /**
     * Add new event listener
     * This will call table_click_handler when a row is clicked
     */
    table.addEventListener('click', table_click_handler);

    /**
     * Show the peak_area. If its height is too larger > 600px, set it to 600px
     */
    peak_area.style.display = "block";
    if (peak_area.clientHeight > 600) {
        peak_area.style.height = "600px";
    }
    else {
        peak_area.style.height = "auto";
    }
}

function table_click_handler(event) {
    const row = event.target.closest('tr'); // Find the closest 'tr' element
    if (row) {
        // Row was clicked!
        let tds = row.getElementsByTagName("td");
        if (tds.length < 1) {
            /**
             * If the clicked row has no td elements, do nothing
             * (such as the header row)
             */
            return;
        }
        /**
         * Get the clicked cell. If classes of the cell includes "editable_cell", convert it to input
         * to update the value.
         */
        let cell = event.target.closest('td');
        if (cell && cell.classList.contains("editable_cell")) {
            const originalText = cell.textContent;
            const input = document.createElement('input');
            input.value = originalText;

            cell.innerHTML = '';
            cell.appendChild(input);
            input.focus();

            input.addEventListener('blur', handleEdit);
            input.addEventListener('keydown', (e) => {
                if (e.key === 'Enter') {
                    handleEdit(e);
                }
            });

            function handleEdit(event) {
                const newText = event.target.value;
                cell.textContent = newText;
                /**
                 * Need to update the peaks_object as well
                 */
                let peak_index = parseInt(row.getAttribute('data-peak-index') || tds[0].innerText);
                let peaks_object = get_current_peak_object();
                if (peak_index > 0) {
                    peaks_object.set_column_row_value('ASS', peak_index - 1, newText);
                    /**
                     * Need to ask main_plot to update as well.
                     * Because main_plot.new_peaks is a copy of peaks_object
                     */
                    if (main_plot !== null) {
                        main_plot.update_peak_assignments(new Map([[peak_index, newText]]));
                    }
                }
            }
        }
        else if (cell && cell === tds[0]) {
            /**
             * Only index cell (1st column) is clickable for peak selection
             */
            let peak_index = parseInt(row.getAttribute('data-peak-index') || tds[0].innerText);
            console.log('peak_index:', peak_index);
            if (isNaN(peak_index)) {
                return;
            }

            // Click on same row / peak toggles selection off
            if (row.classList.contains('selected_peak_row') || current_selected_peak_index === peak_index) {
                unselect_peak_row();
            }
            else {
                // Select peak, add cross to label it, highlight row, and zoom/pan to center it
                select_peak_row(row, peak_index);
                zoom_to_peak(peak_index - 1);
            }
        }

    }
};

/**
 * Search text from all fields of the peak_table
 * scrollToTableRow if found and highlight the row with yellow background color then remove it after 3 seconds
 */
function search_peak() {
    let input = document.getElementById("peak_search_text").value;
    let filter = input.toUpperCase();
    let table = document.getElementById("peak_table");
    let tr = table.getElementsByTagName("tr");
    let found = false;
    let index;
    for (let i = 0; i < tr.length; i++) {
        let td = tr[i].getElementsByTagName("td");
        if (td.length > 0) {
            let j;
            for (j = 0; j < td.length; j++) {
                let t = td[j];
                if (t) {
                    txtValue = t.textContent || t.innerText;
                    if (txtValue.toUpperCase().indexOf(filter) > -1) {
                        found = true;
                        tr[i].style.backgroundColor = "yellow";
                        index = i;
                        break;
                    }
                }
            }
            if (found) {
                break;
            }
        }
    }
    if (found) {
        scrollToTableRow('peak_table', index);
        setTimeout(function () {
            tr[index].style.backgroundColor = "";
        }, 5000);
        /**
         * Ask main_plot to zoom to the peak
         * Notice that index is the row index, we need to get the peak index from the table
         */
        if (index > 0) {
            /**
             * When user sort tables by column,
             * Row index is not the same as peak index
             * We need to get the peak index from the table
             */
            let td = tr[index].getElementsByTagName("td");
            let peak_index = parseInt(td[0].innerText);
            zoom_to_peak(peak_index - 1);
        }
    }
};

/**
 * ============================================================================
 * CURRENT (ACTIVE / HIGHLIGHTED) SPECTRUM MANAGEMENT
 * ============================================================================
 * In the 2D spectral list, one spectrum is designated as the "current"
 * spectrum (tracked via main_plot.current_spectral_index and visually highlighted
 * with a light blue background).
 *
 * 1. Purpose of the "Current" Spectrum:
 *    - Targets global/top toolbar actions:
 *      * Baseline Correction: 'Apply Baseline Correction' (apply_baseline_correction())
 *        operates on main_plot.current_spectral_index.
 *      * Phase Correction: Top-level manual phasing and 'Automated PC'
 *        (run_phase_correction()) operate on main_plot.current_spectral_index.
 *      * Button state synchronization: update_baseline_button_status() and
 *        update_automatic_pc_button_status() enable or disable the top toolbar
 *        buttons based on whether the current spectrum has FID parameters/imaginary data.
 *      * FID Reprocessing: Tracks the active FID data being adjusted.
 *
 * 2. What it does NOT control:
 *    - Contour rendering, peak picking (DEEP / Simple Picker), Voigt fitting,
 *      and peak table downloads operate on their own respective spectrum indices.
 *    - 2D contour display and 1D cross section / projection render all visible
 *      (non-collapsed) spectra independently of which spectrum is current.
 *
 * 3. Pseudo-3D Rule:
 *    - For pseudo-3D datasets, all planes share the FID parameters, phase, and
 *      processing origin of the first plane.
 *    - Each spectrum keeps track of its parent (via .parent property and
 *      spectrum_origin >= 10000), and the first plane keeps track of its child
 *      planes (via .pseudo3d_children).
 *    - The first plane is ALWAYS kept as the current spectrum. Child planes cannot
 *      become current; any attempt to set a child plane as current resolves to its first plane.
 *    - When running baseline correction or applying manual/automated phase correction,
 *      the operation is automatically applied across ALL planes of the pseudo-3D dataset.
 * ============================================================================
 */
function set_current_spectrum(spectrum_index) {
    if (spectrum_index === null || spectrum_index === undefined) return;

    // For pseudo-3D datasets, always resolve to and keep the 1st plane as current
    let target_index = get_pseudo3d_first_spectrum_index(spectrum_index);
    if (target_index === undefined || target_index === null || target_index < 0 || target_index >= hsqc_spectra.length) {
        target_index = spectrum_index;
    }

    if (main_plot.current_spectral_index >= 0 && main_plot.current_spectral_index < hsqc_spectra.length) {
        if (main_plot.current_spectral_index !== target_index) {
            let prev_el = document.getElementById("spectrum-" + main_plot.current_spectral_index);
            if (prev_el && prev_el.querySelector("div")) {
                prev_el.querySelector("div").style.backgroundColor = "white";
            }
        }
    }
    main_plot.current_spectral_index = target_index;
    let target_el = document.getElementById("spectrum-" + target_index);
    if (target_el && target_el.querySelector("div")) {
        target_el.querySelector("div").style.backgroundColor = "lightblue";
    }
    update_baseline_button_status(target_index);
    update_automatic_pc_button_status(target_index);
    update_flip_indirect_button_status(target_index);
    update_plot_axis_labels(target_index);
    if (main_plot && main_plot.b_show_cross_section) {
        if (current_reprocess_spectrum_index !== -1 || (hsqc_spectra.length === 1 && hsqc_spectra[0].raw_data_ri && hsqc_spectra[0].raw_data_ri.length > 0)) {
            main_plot.show_cross_section();
        }
    }
    if (main_plot && main_plot.contour_plot && main_plot.contour_plot.contour_shadow_enabled) {
        main_plot.contour_plot.drawScene();
    }
}


function get_content_size(element_id) {
    const el = document.getElementById(element_id);
    const rect = el.getBoundingClientRect();
    const style = window.getComputedStyle(el);

    // Parse padding and border values
    const paddingLeft = parseFloat(style.paddingLeft);
    const paddingRight = parseFloat(style.paddingRight);
    const paddingTop = parseFloat(style.paddingTop);
    const paddingBottom = parseFloat(style.paddingBottom);

    const borderLeft = parseFloat(style.borderLeftWidth);
    const borderRight = parseFloat(style.borderRightWidth);
    const borderTop = parseFloat(style.borderTopWidth);
    const borderBottom = parseFloat(style.borderBottomWidth);

    // Subtract padding and border from total size
    const contentWidth = rect.width - paddingLeft - paddingRight - borderLeft - borderRight;
    const contentHeight = rect.height - paddingTop - paddingBottom - borderTop - borderBottom;

    console.log('Content Width:', contentWidth);
    console.log('Content Height:', contentHeight);
    return { width: contentWidth, height: contentHeight, boundingClientRectWidth: rect.width, boundingClientRectHeight: rect.height };
}

/**
 * Disable UI controls when a background job is running.
 */
let active_background_jobs = 0;
function set_background_processing(is_running) {
    if (is_running) {
        active_background_jobs = 1; // Use 1 and 0 to avoid overlaps if messages are out of order
    } else {
        active_background_jobs = 0;
    }

    const disable = active_background_jobs > 0;

    if (disable) {
        document.body.classList.add('processing-background-job');
    } else {
        document.body.classList.remove('processing-background-job');
    }

    const selectors = [
        "#load_and_save input", "#load_and_save button",
        "#fid_file_area input", "#fid_file_area select", "#fid_file_area button",
        "#file_area input", "#file_area select", "#file_area button",
        "#pseudo3d_area input", "#pseudo3d_area select", "#pseudo3d_area button",
        "#spectra_list input", "#spectra_list select", "#spectra_list button",
        "#peak_area input", "#peak_area select", "#peak_area button",
        "#automatic_pc", "#button_apply_ps"
    ];

    const exceptions = [
        "start_tutorial",
        "button_save",
        "save_fid_data",
        "button_minimize_fid_area",
        "button_minimize_file_area",
        "button_minimize_preudo3d_area"
    ];

    let style = document.getElementById('processing-style');
    if (!style) {
        style = document.createElement('style');
        style.id = 'processing-style';
        document.head.appendChild(style);

        let css = '';
        selectors.forEach(sel => {
            css += `body.processing-background-job ${sel} { pointer-events: none; opacity: 0.6; }\n`;
        });
        exceptions.forEach(id => {
            css += `body.processing-background-job #${id} { pointer-events: auto !important; opacity: 1 !important; }\n`;
        });

        css += `body.processing-background-job #fid_file_area, body.processing-background-job #file_area, body.processing-background-job #pseudo3d_area { pointer-events: none; }\n`;
        style.innerHTML = css;
    }

    selectors.forEach(selector => {
        const elements = document.querySelectorAll(selector);
        elements.forEach(el => {
            if (exceptions.includes(el.id)) return;

            if (disable) {
                if (!el.hasAttribute("data-original-tabindex")) {
                    el.setAttribute("data-original-tabindex", el.getAttribute("tabindex") || "");
                }
                el.setAttribute("tabindex", "-1");
                el.blur();
            } else {
                if (el.hasAttribute("data-original-tabindex")) {
                    const orig = el.getAttribute("data-original-tabindex");
                    if (orig === "") {
                        el.removeAttribute("tabindex");
                    } else {
                        el.setAttribute("tabindex", orig);
                    }
                    el.removeAttribute("data-original-tabindex");
                }
            }
        });
    });
}

const wa_msg_observer_target = document.getElementById("webassembly_message");
if (wa_msg_observer_target) {
    const observer = new MutationObserver(function (mutations) {
        const text = wa_msg_observer_target.innerText.toLowerCase();
        // check if running or finished
        const is_running = text.includes("wait") || text.includes("processing") || text.includes("running");
        const is_finished = text === "" || text.includes("finished") || text.includes("error") || text.includes("failed") || text.includes("complete");

        if (is_running) {
            set_background_processing(true);
        } else if (is_finished) {
            set_background_processing(false);
        }
    });
    observer.observe(wa_msg_observer_target, { childList: true, characterData: true, subtree: true });
}

/**
 * Shows or hides the floating background log area.
 */
function toggle_log_visibility() {
    const log_area = document.getElementById("log_area");
    const toggle_button = document.getElementById("button_toggle_log");
    if (!log_area || !toggle_button) return;

    const is_visible = window.getComputedStyle(log_area).display !== "none";
    log_area.style.display = is_visible ? "none" : "flex";
    toggle_button.textContent = is_visible ? "Show log" : "Hide log";
    toggle_button.setAttribute("aria-expanded", String(!is_visible));
}

/**
 * Minimizes or restores the floating background log area.
 */
function toggle_log_minimize() {
    const log_area = document.getElementById('log_area');
    const log_textarea = document.getElementById('log');
    const min_btn = document.getElementById('button_minimize_log');

    if (!log_area || !log_textarea || !min_btn) return;

    if (log_textarea.style.display === 'none') {
        log_textarea.style.display = 'block';
        log_area.style.height = log_area.dataset.lastHeight || '300px';
        log_area.style.width = log_area.dataset.lastWidth || '500px';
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
 * Makes the floating background log area draggable by its header.
 */
function make_log_movable() {
    const log_area = document.getElementById("log_area");
    const header = log_area ? log_area.querySelector(".log-header") : null;
    if (!log_area || !header) return;

    header.onpointerdown = function (event) {
        if (event.button !== 0 || event.target.closest("button")) {
            return;
        }
        event.preventDefault();

        const rect = log_area.getBoundingClientRect();
        const grabX = event.clientX - rect.left;
        const grabY = event.clientY - rect.top;
        const pointerId = event.pointerId;

        log_area.style.top = `${rect.top}px`;
        log_area.style.left = `${rect.left}px`;
        log_area.style.right = "auto";
        log_area.style.bottom = "auto";

        if (typeof header.setPointerCapture === "function") {
            header.setPointerCapture(pointerId);
        }

        const moveLog = moveEvent => {
            if (moveEvent.pointerId !== pointerId) return;
            const maxLeft = Math.max(0, window.innerWidth - log_area.offsetWidth);
            const maxTop = Math.max(0, window.innerHeight - log_area.offsetHeight);
            const left = Math.min(maxLeft, Math.max(0, moveEvent.clientX - grabX));
            const top = Math.min(maxTop, Math.max(0, moveEvent.clientY - grabY));
            log_area.style.left = `${left}px`;
            log_area.style.top = `${top}px`;
        };

        const stopMovingLog = endEvent => {
            if (endEvent.pointerId !== pointerId) return;
            header.removeEventListener("pointermove", moveLog);
            header.removeEventListener("pointerup", stopMovingLog);
            header.removeEventListener("pointercancel", stopMovingLog);
            if (header.hasPointerCapture(pointerId)) {
                header.releasePointerCapture(pointerId);
            }
        };

        header.addEventListener("pointermove", moveLog);
        header.addEventListener("pointerup", stopMovingLog);
        header.addEventListener("pointercancel", stopMovingLog);
    };
}

// Call this once to initialize log dragging
setTimeout(make_log_movable, 100);

function toggle_baseline_order_visibility() {
    const method = document.getElementById("baseline_method").value;
    const container = document.getElementById("baseline_order_container");
    if (container) {
        container.style.display = (method === "POLYNORMIAL") ? "inline" : "none";
    }
}

function update_flip_indirect_button_status(index) {
    const btn = document.getElementById("button_flip_indirect");
    if (!btn) return;
    btn.disabled = !(index >= 0 && index < hsqc_spectra.length && hsqc_spectra[index]
        && hsqc_spectra[index].spectrum_origin !== -3
        && hsqc_spectra[index].raw_data && hsqc_spectra[index].raw_data.length > 0);
}

/**
 * Updates plot axis labels with nuclear names (e.g. "1H (ppm)", "13C (ppm)", "15N (ppm)")
 * from the active spectrum.
 * @param {number} index - Spectrum index in hsqc_spectra
 */
function update_plot_axis_labels(index) {
    if (index === null || index === undefined || !hsqc_spectra || hsqc_spectra.length === 0) return;
    let target_index = get_pseudo3d_first_spectrum_index(index);
    if (target_index === undefined || target_index === null || target_index < 0 || target_index >= hsqc_spectra.length) {
        target_index = index;
    }
    const spec = hsqc_spectra[target_index];
    if (!spec) return;

    let xlabel = typeof spec.get_x_axis_label === "function" ? spec.get_x_axis_label() : (spec.nucleus_direct ? `${spec.nucleus_direct} (ppm)` : "Chemical Shift (ppm)");
    let ylabel = typeof spec.get_y_axis_label === "function" ? spec.get_y_axis_label() : (spec.nucleus_indirect ? `${spec.nucleus_indirect} (ppm)` : "Chemical Shift (ppm)");

    if (main_plot && typeof main_plot.set_labels === "function") {
        main_plot.set_labels(xlabel, ylabel);
    }
}

function update_baseline_button_status(index) {
    const btn = document.getElementById("button_apply_baseline");
    if (btn) {
        if (baseline_correction_batch_total > 0 && baseline_correction_batch_completed < baseline_correction_batch_total) {
            btn.disabled = true;
        } else {
            btn.disabled = !(index >= 0 && index < hsqc_spectra.length && hsqc_spectra[index] && hsqc_spectra[index].spectrum_origin !== -3);
        }
    }
    update_flip_indirect_button_status(index);
}

async function apply_baseline_correction() {
    const index = get_pseudo3d_first_spectrum_index(main_plot.current_spectral_index);
    if (index === -1 || !hsqc_spectra[index]) {
        console.error("No active spectrum to apply baseline correction.");
        return;
    }

    const s = hsqc_spectra[index];
    const target_indices = [index];
    if (s && s.pseudo3d_children && s.pseudo3d_children.length > 0) {
        for (let i = 0; i < s.pseudo3d_children.length; i++) {
            const child_idx = s.pseudo3d_children[i];
            if (hsqc_spectra[child_idx]) {
                target_indices.push(child_idx);
            }
        }
    }

    const valid_indices = target_indices.filter(idx => hsqc_spectra[idx] && hsqc_spectra[idx].raw_data && hsqc_spectra[idx].raw_data.length > 0);
    if (valid_indices.length === 0) {
        console.error("No valid spectra data to apply baseline correction.");
        return;
    }

    const method = document.getElementById("baseline_method").value;
    let polyOrder = -2; // NONE
    if (method === "PARAMETRIC") {
        polyOrder = -1;
    } else if (method === "POLYNORMIAL") {
        polyOrder = parseInt(document.getElementById("baseline_order").value, 10);
    }

    if (polyOrder === -2) {
        document.getElementById("webassembly_message").innerText = "NONE baseline selected. No correction applied.";
        return;
    }

    const is_multi_plane = valid_indices.length > 1;
    document.getElementById("webassembly_message").innerText = is_multi_plane
        ? "Applying baseline correction to all " + valid_indices.length + " planes, please wait..."
        : "Applying baseline correction, please wait...";

    const btn = document.getElementById("button_apply_baseline");
    if (btn) btn.disabled = true;

    baseline_correction_batch_total = valid_indices.length;
    baseline_correction_batch_completed = 0;

    for (const plane_idx of valid_indices) {
        disable_enable_peak_buttons(plane_idx, 0);
        disable_enable_fitted_peak_buttons(plane_idx, 0);

        const current_s = hsqc_spectra[plane_idx];
        const header = new Float32Array(current_s.header);
        header[55] = 1.0; // quad flag: real
        header[56] = 1.0; // quad flag: real
        header[219] = current_s.n_indirect;
        const spectrumFloat32 = Float32Concat(header, current_s.raw_data);
        const inputFt2FileBytes = new Uint8Array(spectrumFloat32.buffer);

        webassembly_worker.postMessage({
            [WEBASSEMBLY_JOB_KEY]: "baseline_correction",
            file_data: inputFt2FileBytes,
            polynomial_order: polyOrder,
            spectrum_index: plane_idx
        }, [inputFt2FileBytes.buffer]);
    }
}

/**
 * ============================================================================
 * Assignment Transfer Tool (using Hungarian algorithm from HuangarianInt32.js)
 * ============================================================================
 */

/**
 * Parse a Sparky .list, NMRPipe .tab, or plain-text assignment table, including Index/AA/H/N tables
 * @param {string} content - Raw text content of the assignment file
 * @param {cpeaks} [target_peaks] - Optional target peak object to aid coordinate heuristic
 * @returns {Array<{label: string, x: number, y: number}>} Array of parsed assignment objects
 */
function parse_assignment_text(content, target_peaks) {
    if (!content || typeof content !== 'string') return [];

    const lines = content.split(/\r?\n/);
    let headerAssIdx = -1;
    let headerW1Idx = -1;
    let headerW2Idx = -1;
    let residueColumns = null;
    let dataStartIndex = 0;

    // Scan for header line
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i].trim();
        if (!line || line.startsWith('#') || line.startsWith('!') || line.startsWith('REMARK') || line.startsWith('DATA')) continue;

        const tokens = line.split(/\s+/);
        const lower = tokens.map(t => t.toLowerCase());

        const assIdx = lower.findIndex(t => t.includes('ass') || t === 'assignment' || t === 'label' || t === 'name');
        const w1Idx = lower.findIndex(t => t === 'w1' || t === 'y_ppm' || t === '15n' || t === '13c' || t === 'y');
        const w2Idx = lower.findIndex(t => t === 'w2' || t === 'x_ppm' || t === '1h' || t === 'hn' || t === 'x');

        if (assIdx !== -1 || (w1Idx !== -1 && w2Idx !== -1)) {
            headerAssIdx = assIdx;
            headerW1Idx = w1Idx;
            headerW2Idx = w2Idx;
            dataStartIndex = i + 1;
            break;
        }

        const tabDelimited = lines[i].includes('\t');
        const residueHeader = tabDelimited ? lines[i].split('\t').map(t => t.trim().toLowerCase()) : lower;
        const index = residueHeader.indexOf('index');
        const aa = residueHeader.indexOf('aa');
        const h = residueHeader.indexOf('h');
        const n = residueHeader.indexOf('n');
        if (index !== -1 && aa !== -1 && h !== -1 && n !== -1) {
            residueColumns = { index, aa, h, n, tabDelimited };
            dataStartIndex = i + 1;
            break;
        }
    }

    // Determine reference PPM ranges if available
    let avgTargetX = null;
    let avgTargetY = null;
    if (target_peaks && target_peaks.column_headers && target_peaks.columns) {
        let xIdx = target_peaks.column_headers.indexOf('X_PPM');
        let yIdx = target_peaks.column_headers.indexOf('Y_PPM');
        if (xIdx !== -1 && target_peaks.columns[xIdx] && target_peaks.columns[xIdx].length > 0) {
            let xArr = target_peaks.columns[xIdx];
            avgTargetX = xArr.reduce((a, b) => a + b, 0) / xArr.length;
        }
        if (yIdx !== -1 && target_peaks.columns[yIdx] && target_peaks.columns[yIdx].length > 0) {
            let yArr = target_peaks.columns[yIdx];
            avgTargetY = yArr.reduce((a, b) => a + b, 0) / yArr.length;
        }
    }

    const records = [];
    for (let i = dataStartIndex; i < lines.length; i++) {
        const line = lines[i].trim();
        if (!line || line.startsWith('#') || line.startsWith('!') || line.startsWith('REMARK') || line.startsWith('DATA') || line.startsWith('VARS') || line.startsWith('FORMAT')) continue;

        if (residueColumns) {
            const fields = residueColumns.tabDelimited ? lines[i].split('\t').map(t => t.trim()) : line.split(/\s+/);
            const index = fields[residueColumns.index];
            const aa = fields[residueColumns.aa];
            const h = fields[residueColumns.h];
            const n = fields[residueColumns.n];
            if (!/^[+-]?\d+$/.test(index) || !aa || !h || !n) continue;

            const x = Number(h);
            const y = Number(n);
            if (Number.isFinite(x) && Number.isFinite(y)) {
                records.push({ label: `${index}${aa}`, x, y });
            }
            continue;
        }

        const tokens = line.split(/\s+/);
        if (tokens.length < 3) continue;

        let label = '';
        let w1 = NaN; // Heteronucleus (indirect, Y_PPM)
        let w2 = NaN; // 1H (direct, X_PPM)

        if (headerAssIdx !== -1 && headerW1Idx !== -1 && headerW2Idx !== -1 &&
            tokens.length > Math.max(headerAssIdx, headerW1Idx, headerW2Idx)) {
            label = tokens[headerAssIdx];
            w1 = parseFloat(tokens[headerW1Idx]);
            w2 = parseFloat(tokens[headerW2Idx]);
        } else {
            // Heuristic detection when explicit headers are absent or incomplete
            // Find token that is a string label (contains non-numeric characters)
            let strIdx = tokens.findIndex(t => isNaN(Number(t)));
            if (strIdx === -1) strIdx = 0;
            label = tokens[strIdx];

            const numIndices = tokens.map((t, idx) => idx).filter(idx => idx !== strIdx && !isNaN(parseFloat(tokens[idx])));
            if (numIndices.length >= 2) {
                const val0 = parseFloat(tokens[numIndices[0]]);
                const val1 = parseFloat(tokens[numIndices[1]]);

                if (avgTargetX !== null && avgTargetY !== null) {
                    let d0_to_x = Math.abs(val0 - avgTargetX);
                    let d1_to_x = Math.abs(val1 - avgTargetX);
                    if (d0_to_x < d1_to_x) {
                        w2 = val0;
                        w1 = val1;
                    } else {
                        w2 = val1;
                        w1 = val0;
                    }
                } else {
                    // Standard NMR heuristic: 1H (w2) < 25 ppm, 15N/13C (w1) > 25 ppm
                    if (val0 < val1) {
                        w2 = val0;
                        w1 = val1;
                    } else {
                        w2 = val1;
                        w1 = val0;
                    }
                }
            }
        }

        if (label && !isNaN(w1) && !isNaN(w2)) {
            records.push({ label: label.trim(), x: w2, y: w1 });
        }
    }
    return records;
}

/**
 * Transfer assignments from assignment file text to the current peak list using the Hungarian algorithm
 * @param {string} content - Raw text content of assignment file
 * @param {boolean} estimateShift - Estimate both global offsets before matching a newly loaded file.
 */
function transfer_assignments_from_text(content, estimateShift = false) {
    let statusEl = document.getElementById("assignment_transfer_status");

    // Step 1: Identify target peak object
    let target_obj = get_current_peak_object();
    let target_name = "current peak list";

    if (!target_obj || !target_obj.columns || target_obj.columns.length === 0 || !target_obj.columns[0] || target_obj.columns[0].length === 0) {
        if (pseudo3d_fitted_peaks_object && pseudo3d_fitted_peaks_object.columns && pseudo3d_fitted_peaks_object.columns[0] && pseudo3d_fitted_peaks_object.columns[0].length > 0) {
            target_obj = pseudo3d_fitted_peaks_object;
            target_name = "Pseudo-3D fitted peaks";
        } else if (typeof hsqc_spectra !== 'undefined' && Array.isArray(hsqc_spectra)) {
            for (let i = 0; i < hsqc_spectra.length; i++) {
                let s = hsqc_spectra[i];
                if (s && s.spectrum_origin !== -3) {
                    if (s.fitted_peaks_object && s.fitted_peaks_object.columns && s.fitted_peaks_object.columns[0] && s.fitted_peaks_object.columns[0].length > 0) {
                        target_obj = s.fitted_peaks_object;
                        target_name = `Spectrum #${i + 1} fitted peaks`;
                        break;
                    }
                    if (s.picked_peaks_object && s.picked_peaks_object.columns && s.picked_peaks_object.columns[0] && s.picked_peaks_object.columns[0].length > 0) {
                        target_obj = s.picked_peaks_object;
                        target_name = `Spectrum #${i + 1} picked peaks`;
                        break;
                    }
                }
            }
        }
    } else {
        if (current_spectrum_index_of_peaks === -2) {
            target_name = "Pseudo-3D fitted peaks";
        } else if (current_spectrum_index_of_peaks >= 0) {
            target_name = `Spectrum #${current_spectrum_index_of_peaks + 1} (${current_flag_of_peaks || 'peaks'})`;
        }
    }

    if (!target_obj || !target_obj.columns || !target_obj.columns[0] || target_obj.columns[0].length === 0) {
        report_assignment_transfer_error("No peak list found. Please pick or load 2D peaks or pseudo-3D peaks first.");
        return;
    }

    let x_col_idx = target_obj.column_headers.indexOf('X_PPM');
    let y_col_idx = target_obj.column_headers.indexOf('Y_PPM');
    if (x_col_idx === -1 || y_col_idx === -1) {
        report_assignment_transfer_error("Target peak list is missing X_PPM or Y_PPM columns.");
        return;
    }

    // Step 2: Parse assignment file
    const assignments = parse_assignment_text(content, target_obj);
    if (!assignments || assignments.length === 0) {
        report_assignment_transfer_error("No valid assignment records found in the uploaded file.");
        return;
    }

    // Step 3: Check Hungarian solver availability
    if (typeof solveHungarianInt32 !== 'function') {
        report_assignment_transfer_error("Hungarian algorithm solver (HuangarianInt32.js) is not available.");
        return;
    }

    // Step 4: Build cost matrix
    last_loaded_assignment_text = content;
    const retryBtn = document.getElementById("button_retry_assignment");
    if (retryBtn) retryBtn.disabled = false;

    const R = assignments.length;
    const C = target_obj.columns[0].length;
    const peak_x = target_obj.columns[x_col_idx];
    const peak_y = target_obj.columns[y_col_idx];

    const cutoff_h_input = document.getElementById("assignment_cutoff_h");
    const cutoff_hetero_input = document.getElementById("assignment_cutoff_hetero");
    const CUTOFF_X = (cutoff_h_input && !isNaN(parseFloat(cutoff_h_input.value)) && parseFloat(cutoff_h_input.value) > 0)
        ? parseFloat(cutoff_h_input.value) : 0.02; // 1H cutoff (ppm)
    const CUTOFF_Y = (cutoff_hetero_input && !isNaN(parseFloat(cutoff_hetero_input.value)) && parseFloat(cutoff_hetero_input.value) > 0)
        ? parseFloat(cutoff_hetero_input.value) : 0.20; // Heteronucleus cutoff (ppm)

    const shift_h_input = document.getElementById("assignment_shift_h");
    const shift_hetero_input = document.getElementById("assignment_shift_hetero");
    let SHIFT_X = parseFloat(shift_h_input?.value) || 0;
    let SHIFT_Y = parseFloat(shift_hetero_input?.value) || 0;
    let calibrationInfo = '';
    if (estimateShift) {
        const targetPeaks = Array.from(peak_x, (x, i) => ({ h_ppm: x, n_ppm: peak_y[i] }))
            .filter(p => Number.isFinite(p.h_ppm) && Number.isFinite(p.n_ppm));
        const referencePeaks = assignments.filter(p => Number.isFinite(p.x) && Number.isFinite(p.y))
            .map(p => ({ h_ppm: p.x, n_ppm: p.y }));
        const estimate = window.AssignCalibration.computeHNCalibration(targetPeaks, referencePeaks, {
            skipClustering: true,
            useHungarian: false
        });
        const minSupport = Math.max(2, Math.ceil(Math.min(targetPeaks.length, referencePeaks.length) * 0.2));
        const hasEstimate = estimate.success && estimate.matchedCount >= minSupport
            && estimate.rmsdH <= 0.025 && estimate.rmsdN <= 0.20;
        SHIFT_X = hasEstimate ? Number(estimate.deltaH.toFixed(3)) : 0;
        SHIFT_Y = hasEstimate ? Number(estimate.deltaN.toFixed(3)) : 0;
        if (shift_h_input) shift_h_input.value = SHIFT_X.toFixed(3);
        if (shift_hetero_input) shift_hetero_input.value = SHIFT_Y.toFixed(3);
        calibrationInfo = hasEstimate ? ' Global shifts estimated from the peak lists.'
            : ' Global shifts could not be estimated reliably. Used 0 ppm for both axes.';
    }

    const ass_calib_x = assignments.map(a => a.x + SHIFT_X);
    const ass_calib_y = assignments.map(a => a.y + SHIFT_Y);

    const N = Math.max(R, C);
    const matrix = new Int32Array(N * N);
    const COST_SCALE = 10000;
    const COST_DUMMY = 100000;
    const COST_FAR = 200000;

    for (let i = 0; i < N; i++) {
        for (let j = 0; j < N; j++) {
            let cost = 0;
            if (i < R && j < C) {
                let dx = Math.abs(ass_calib_x[i] - peak_x[j]);
                let dy = Math.abs(ass_calib_y[i] - peak_y[j]);
                if (dx <= CUTOFF_X && dy <= CUTOFF_Y) {
                    let d = Math.sqrt((dx / CUTOFF_X) ** 2 + (dy / CUTOFF_Y) ** 2);
                    cost = Math.round(d * COST_SCALE);
                } else {
                    cost = COST_FAR;
                }
            } else if (i < R && j >= C) {
                cost = COST_DUMMY;
            } else if (i >= R && j < C) {
                cost = COST_DUMMY;
            } else {
                cost = 0;
            }
            matrix[i * N + j] = cost;
        }
    }

    // Step 5: Solve Hungarian assignment
    const match = solveHungarianInt32(matrix, N);

    // Step 6: Build the preview without updating the target peak list.
    const peakLabels = new Array(C).fill('peak');
    let matched_count = 0;
    const overlay_items = assignments.map((assignment, i) => {
        const j = match[i];
        const x = ass_calib_x[i];
        const y = ass_calib_y[i];
        const matched = j < C && Math.abs(x - peak_x[j]) <= CUTOFF_X && Math.abs(y - peak_y[j]) <= CUTOFF_Y;
        if (matched) {
            peakLabels[j] = assignment.label;
            matched_count++;
        }
        return {
            label: assignment.label,
            x,
            y,
            orig_x: assignment.x,
            orig_y: assignment.y,
            matched,
            peak_x: matched ? peak_x[j] : undefined,
            peak_y: matched ? peak_y[j] : undefined
        };
    });
    pending_assignment_transfer = { target: target_obj, peakLabels, x: Array.from(peak_x), y: Array.from(peak_y) };

    // Step 7: Show the proposed assignments in the table and label each reference peak on the plot.
    if (target_obj === pseudo3d_fitted_peaks_object) {
        let p3dCheck = document.getElementById("show_pseudo3d_peaks");
        if (p3dCheck) p3dCheck.checked = true;
        show_hide_peaks(-2, 'fitted', true);
    } else if (get_current_peak_object()) {
        show_peak_table();
    }
    main_plot?.show_assignment_overlay(overlay_items);

    const finBtn = document.getElementById("button_finalize_assignment");
    if (finBtn) finBtn.disabled = false;

    let unassigned_peaks = C - matched_count;
    let unmatched_file = R - matched_count;
    let fileInfo = last_loaded_assignment_filename ? ` (${last_loaded_assignment_filename})` : '';
    let shiftInfo = (SHIFT_X !== 0 || SHIFT_Y !== 0)
        ? ` [shift: Δ1H=${SHIFT_X >= 0 ? '+' : ''}${SHIFT_X} ppm, Δhetero=${SHIFT_Y >= 0 ? '+' : ''}${SHIFT_Y} ppm]`
        : '';
    let summaryMsg = `Preview: ${matched_count} assignments${fileInfo} for ${target_name}${shiftInfo} [cutoffs: 1H ≤ ${CUTOFF_X} ppm, hetero ≤ ${CUTOFF_Y} ppm] (${unassigned_peaks} peaks unassigned, ${unmatched_file} file entries outside cutoff/unmatched).${calibrationInfo}`;
    console.log('[Assignment Transfer]', summaryMsg);

    if (statusEl) {
        statusEl.textContent = summaryMsg;
    }
}

let last_loaded_assignment_text = null;
let last_loaded_assignment_filename = null;
let pending_assignment_transfer = null;
let assignment_file_reader = null;

function get_assignment_preview_labels(target) {
    const preview = pending_assignment_transfer;
    if (!preview || preview.target !== target) return null;
    const x = target.get_column_by_header('X_PPM');
    const y = target.get_column_by_header('Y_PPM');
    if (x.length !== preview.x.length || y.length !== preview.y.length ||
        !x.every((value, row) => Object.is(value, preview.x[row]) && Object.is(y[row], preview.y[row]))) {
        return null;
    }
    return preview.peakLabels;
}

function set_peak_assignment_column(target, labels) {
    const column = target.column_headers.indexOf('ASS');
    if (column !== -1) {
        target.columns[column] = labels.slice();
        return;
    }
    const position = target.column_headers.indexOf('Y_PPM') + 1;
    target.column_headers.splice(position, 0, 'ASS');
    target.column_formats.splice(position, 0, '%12s');
    target.columns.splice(position, 0, labels.slice());
}

function clear_assignment_preview() {
    const target = pending_assignment_transfer?.target;
    pending_assignment_transfer = null;
    main_plot?.clear_assignment_overlay();
    const finBtn = document.getElementById("button_finalize_assignment");
    if (finBtn) finBtn.disabled = true;
    if (target && target === get_current_peak_object()) show_peak_table();
}

function cancel_assignment_transfer() {
    if (!pending_assignment_transfer && !assignment_file_reader) return;
    const reader = assignment_file_reader;
    assignment_file_reader = null;
    reader?.abort();
    clear_assignment_preview();
    document.getElementById("assignment_transfer_status").textContent = '';
}

function report_assignment_transfer_error(message) {
    clear_assignment_preview();
    document.getElementById("assignment_transfer_status").textContent = message;
    alert(message);
}

/**
 * Commit the displayed transfer to the peak list and clear the preview.
 */
function finalize_assignments() {
    if (!pending_assignment_transfer) return;
    const { target } = pending_assignment_transfer;
    const labels = get_assignment_preview_labels(target);
    const targetExists = target === pseudo3d_fitted_peaks_object || hsqc_spectra.some(s =>
        s && s.spectrum_origin !== -3 && (s.picked_peaks_object === target || s.fitted_peaks_object === target));
    const statusEl = document.getElementById("assignment_transfer_status");
    if (!targetExists || !labels) {
        clear_assignment_preview();
        statusEl.textContent = 'The target peak list changed. Re-run the transfer before finalizing.';
        return;
    }

    set_peak_assignment_column(target, labels);
    clear_assignment_preview();
    if (main_plot && target === get_current_peak_object()) {
        const indexes = target.get_column_by_header('INDEX');
        main_plot.update_peak_assignments(new Map(indexes.map((index, row) => [Number(index), labels[row]])));
    }
    statusEl.textContent = statusEl.textContent.replace(/^Preview: /, 'Finalized: ');
}

/**
 * Retry assignment transfer using the cached assignment file content and the current cutoffs
 */
function retry_assignment_transfer() {
    if (!last_loaded_assignment_text) {
        report_assignment_transfer_error("No assignment file has been loaded yet. Please click 'Load assignment file' first.");
        return;
    }
    transfer_assignments_from_text(last_loaded_assignment_text);
}

/**
 * File input handler to load assignment file
 * @param {HTMLInputElement} inputElement 
 */
function load_assignment_file(inputElement) {
    if (!inputElement || !inputElement.files || inputElement.files.length === 0) return;
    const file = inputElement.files[0];
    inputElement.value = ''; // Allow re-uploading the same file.
    assignment_file_reader?.abort();
    const reader = track_file_reader(new FileReader());
    assignment_file_reader = reader;
    reader.onload = function (e) {
        if (assignment_file_reader !== reader) return;
        assignment_file_reader = null;
        last_loaded_assignment_text = e.target.result;
        last_loaded_assignment_filename = file.name;
        const retryBtn = document.getElementById("button_retry_assignment");
        if (retryBtn) retryBtn.disabled = false;
        transfer_assignments_from_text(last_loaded_assignment_text, true);
    };
    reader.onerror = function (err) {
        if (assignment_file_reader !== reader) return;
        assignment_file_reader = null;
        console.error("Error reading assignment file:", err);
        clear_assignment_preview();
        document.getElementById("assignment_transfer_status").textContent = `Failed to read file: ${file.name}`;
    };
    reader.readAsText(file);
}

// Bind Enter key on cutoff and shift inputs to retry assignment transfer
(function setupAssignmentCutoffInputs() {
    function bindInput(id) {
        let el = document.getElementById(id);
        if (el) {
            el.addEventListener("keydown", function (e) {
                if (e.key === "Enter") {
                    retry_assignment_transfer();
                }
            });
        }
    }
    if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", function () {
            bindInput("assignment_cutoff_h");
            bindInput("assignment_cutoff_hetero");
            bindInput("assignment_shift_h");
            bindInput("assignment_shift_hetero");
        });
    } else {
        bindInput("assignment_cutoff_h");
        bindInput("assignment_cutoff_hetero");
        bindInput("assignment_shift_h");
        bindInput("assignment_shift_hetero");
    }
})();
