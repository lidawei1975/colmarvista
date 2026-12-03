(function () {
    function initializeWindows1dSpectrumView() {
        const container = document.getElementById("spectra_list");
        const legacyList = document.getElementById("spectra_list_ol");
        if (!container || !legacyList) return;

        const list = document.createElement("ol");
        list.id = "windows-1d-spectra-list";
        list.setAttribute("aria-label", "Spectra");
        container.appendChild(list);

        const dialog = document.createElement("section");
        dialog.id = "windows-1d-spectrum-dialog";
        dialog.setAttribute("role", "dialog");
        dialog.setAttribute("aria-modal", "true");
        dialog.setAttribute("aria-labelledby", "windows-1d-spectrum-title");
        dialog.setAttribute("aria-hidden", "true");
        const header = document.createElement("header");
        header.className = "one-d-spectrum-dialog-header";
        const title = document.createElement("strong");
        title.id = "windows-1d-spectrum-title";
        const close = document.createElement("button");
        close.type = "button";
        close.className = "one-d-close";
        close.textContent = "Close";
        close.setAttribute("aria-label", "Close spectrum details");
        header.append(title, close);
        const content = document.createElement("div");
        content.id = "windows-1d-spectrum-dialog-content";
        dialog.append(header, content);
        document.body.appendChild(dialog);

        let activeIndex = null;
        let trigger = null;
        const processing = document.getElementById("spectrum_processing_controls");
        const processingHome = processing && processing.parentNode;
        const processingAnchor = processing && processing.nextSibling;

        function restoreProcessingControls() {
            if (processing && processingHome && processing.parentNode !== processingHome) {
                processingHome.insertBefore(processing, processingAnchor && processingAnchor.parentNode === processingHome ? processingAnchor : null);
            }
        }

        function closeDetails(restoreFocus = true) {
            restoreProcessingControls();
            dialog.classList.remove("windows-1d-spectrum-dialog-open");
            dialog.setAttribute("aria-hidden", "true");
            if (trigger) trigger.setAttribute("aria-expanded", "false");
            if (restoreFocus && trigger && trigger.isConnected) trigger.focus();
            activeIndex = null;
            trigger = null;
            content.replaceChildren();
        }

        function addButton(parent, text, action, disabled) {
            const button = document.createElement("button");
            button.type = "button";
            button.textContent = text;
            button.disabled = Boolean(disabled);
            button.addEventListener("click", action);
            parent.appendChild(button);
            return button;
        }

        function addSetting(parent, index, labelText, name, type, attributes) {
            const label = document.createElement("label");
            label.append(document.createTextNode(labelText + " "));
            const input = document.createElement("input");
            input.type = type;
            input.value = String(get_1d_spectrum_settings(index)[name]);
            for (const [key, value] of Object.entries(attributes || {})) input.setAttribute(key, value);
            input.addEventListener("input", () => {
                const value = input.valueAsNumber;
                if (Number.isFinite(value)) set_1d_spectrum_setting(index, name, value);
            });
            label.appendChild(input);
            parent.appendChild(label);
        }

        function addPeakToggle(parent, index, labelText, flag, disabled) {
            const label = document.createElement("label");
            const checkbox = document.createElement("input");
            checkbox.type = "checkbox";
            checkbox.checked = current_spectrum_index_of_peaks === index && current_flag_of_peaks === flag;
            checkbox.disabled = Boolean(disabled);
            checkbox.addEventListener("change", () => show_hide_peaks(index, flag, checkbox.checked));
            label.append(checkbox, document.createTextNode(" " + labelText));
            parent.appendChild(label);
        }

        function renderDetails() {
            const spectrum = all_spectra[activeIndex];
            if (!spectrum || spectrum.spectrum_origin === -3) {
                closeDetails(false);
                return;
            }
            const index = activeIndex;
            const settings = get_1d_spectrum_settings(index);
            const experimental = spectrum.spectrum_origin < 0 || spectrum.spectrum_origin >= 10000;
            const reconstructed = spectrum.spectrum_origin >= 0 && spectrum.spectrum_origin < 10000;
            const hasPicked = Boolean(spectrum.picked_peaks_object && spectrum.picked_peaks_object.column_headers && spectrum.picked_peaks_object.column_headers.length);
            const hasFitted = Boolean(spectrum.fitted_peaks_object && spectrum.fitted_peaks_object.column_headers && spectrum.fitted_peaks_object.column_headers.length);
            const busy = settings.peakButtonsState === 0 || settings.peakButtonsState === 2;
            const focused = document.activeElement;
            // Keep text-like inputs intact while typing; checkboxes and buttons must refresh to show the current state
            if (focused && content.contains(focused) && focused.matches("input[type='number'], input[type='text'], select")) return;
            restoreProcessingControls();
            content.replaceChildren();
            title.textContent = spectrum.filename || `Spectrum ${index + 1}`;

            const appearance = document.createElement("div");
            const colorLabel = document.createElement("label");
            colorLabel.append(document.createTextNode("Color "));
            const color = document.createElement("input");
            color.type = "color";
            color.value = spectrum.spectrum_color || "#000000";
            color.addEventListener("input", () => update_line_color({ target: color }, index));
            colorLabel.appendChild(color);
            appearance.appendChild(colorLabel);
            addSetting(appearance, index, "Line width", "lineWidth", "number", { min: "1", step: "1" });
            appearance.lastElementChild.querySelector("input").addEventListener("change", event => update_line_width(event, index));
            addButton(appearance, "Download FT1", () => download_spectrum(index, "original"));
            content.appendChild(appearance);

            if (spectrum.spectrum_origin === -2 && spectrum.fid_process_parameters) {
                addButton(content, current_reprocess_spectrum_index === index ? "Quit editing" : "Edit FID processing", () => {
                    begin_1d_fid_edit(index);
                    closeDetails(false);
                    if (current_reprocess_spectrum_index === index) {
                        document.dispatchEvent(new CustomEvent("colmar:1d-fid-edit-started"));
                    }
                });
            }

            if (experimental) {
                const picking = document.createElement("div");
                const fileLabel = document.createElement("label");
                fileLabel.append(document.createTextNode("Load peak list "));
                const fileInput = document.createElement("input");
                fileInput.type = "file";
                fileInput.accept = ".tab,.list";
                fileInput.disabled = busy;
                fileInput.addEventListener("change", () => {
                    if (fileInput.files.length) load_peak_list(index, fileInput.files[0]);
                });
                fileLabel.appendChild(fileInput);
                picking.appendChild(fileLabel);
                addSetting(picking, index, "Scale", "pickerScale", "number", { min: "4", step: "0.1" });
                addButton(picking, "DEEP Picker", () => run_DEEP_Picker(index, 0), busy);
                content.appendChild(picking);

                const fitting = document.createElement("div");
                addSetting(fitting, index, "Combine peak cutoff", "fitCutoff", "number", { min: "0", step: "0.01" });
                addSetting(fitting, index, "Max round", "fitMaxround", "number", { min: "1", step: "1" });
                const profileLabel = document.createElement("label");
                profileLabel.append(document.createTextNode("Peak profile "));
                const profile = document.createElement("select");
                for (const [value, text] of [["0", "Voigt"], ["1", "Gaussian"]]) {
                    const option = document.createElement("option");
                    option.value = value;
                    option.textContent = text;
                    profile.appendChild(option);
                }
                profile.value = String(settings.fitProfile);
                profile.addEventListener("change", () => set_1d_spectrum_setting(index, "fitProfile", Number(profile.value)));
                profileLabel.appendChild(profile);
                fitting.appendChild(profileLabel);
                addButton(fitting, "Peak Fitting", () => run_Voigt_fitter(index, get_1d_spectrum_settings(index).fitProfile), busy || !hasPicked);
                content.appendChild(fitting);
            }

            const peaks = document.createElement("div");
            addButton(peaks, "Download picked peaks", () => download_peaks(index, "picked"), !hasPicked);
            addPeakToggle(peaks, index, "Show picked peaks", "picked", !hasPicked || settings.peakButtonsState === 0);
            if (reconstructed) {
                addButton(peaks, "Download fitted peaks", () => download_peaks(index, "fitted"), !hasFitted);
                addPeakToggle(peaks, index, "Show fitted peaks", "fitted", !hasFitted || settings.fittedPeaksEnabled === false);
            }
            content.appendChild(peaks);

            // Phase and baseline controls act on the current spectrum, which is the one whose details are open
            if (experimental && processing) content.appendChild(processing);
        }

        // Display and plot stacking order follow main_plot.spectral_order (later entries are drawn on top)
        function getOrderedIndices() {
            const seq = [];
            const plotOrder = main_plot && Array.isArray(main_plot.spectral_order) ? main_plot.spectral_order : [];
            plotOrder.forEach(i => { if (all_spectra[i] && !seq.includes(i)) seq.push(i); });
            all_spectra.forEach((s, i) => { if (s && !seq.includes(i)) seq.push(i); });
            return seq;
        }

        function applySpectrumOrder(newOrder) {
            const kept = main_plot.spectral_order.filter(i => !newOrder.includes(i));
            main_plot.spectral_order = newOrder.concat(kept);
            main_plot.redraw_order();
            // Keep the legacy list in the same order so the classic UI stays consistent
            newOrder.forEach(i => {
                const legacyRow = document.getElementById("spectrum-" + i);
                if (legacyRow && legacyRow.parentNode === legacyList) legacyList.appendChild(legacyRow);
            });
            renderList();
        }

        let draggedSpectrum = null;
        function clearDropMarks() {
            list.querySelectorAll(".windows-1d-drop-before, .windows-1d-drop-after").forEach(li => li.classList.remove("windows-1d-drop-before", "windows-1d-drop-after"));
        }
        // Parents move together with their reconstructed children; children only reorder within the same parent
        function moveSpectrum(dragged, target, after) {
            const isRecon = i => all_spectra[i].spectrum_origin >= 0 && all_spectra[i].spectrum_origin < 10000;
            const seq = getOrderedIndices().filter(i => all_spectra[i].spectrum_origin !== -3);
            const groupOf = i => seq.filter(j => j === i || (isRecon(j) && all_spectra[j].spectrum_origin === i));
            let moving;
            let anchorMembers;
            if (!isRecon(dragged) && isRecon(target)) target = all_spectra[target].spectrum_origin;
            if (isRecon(dragged) || isRecon(target)) {
                if (!isRecon(dragged) || !isRecon(target) || all_spectra[dragged].spectrum_origin !== all_spectra[target].spectrum_origin) return;
                moving = [dragged];
                anchorMembers = [target];
            }
            else {
                moving = groupOf(dragged);
                anchorMembers = groupOf(target);
            }
            if (moving.includes(target)) return;
            const rest = seq.filter(i => !moving.includes(i));
            const anchor = after ? Math.max(...anchorMembers.map(i => rest.indexOf(i))) + 1 : Math.min(...anchorMembers.map(i => rest.indexOf(i)));
            rest.splice(anchor, 0, ...moving);
            applySpectrumOrder(rest);
        }

        function renderList() {
            const fragment = document.createDocumentFragment();
            const isRecon = spectrum => spectrum.spectrum_origin >= 0 && spectrum.spectrum_origin < 10000;
            // Reconstructed spectra are listed right after their parent experimental spectrum
            const order = [];
            const sequence = getOrderedIndices();
            sequence.forEach(index => {
                const spectrum = all_spectra[index];
                if (!spectrum || spectrum.spectrum_origin === -3 || isRecon(spectrum)) return;
                order.push(index);
                sequence.forEach(childIndex => {
                    const child = all_spectra[childIndex];
                    if (child && child.spectrum_origin === index && isRecon(child)) order.push(childIndex);
                });
            });
            sequence.forEach(index => {
                const spectrum = all_spectra[index];
                if (spectrum && isRecon(spectrum) && !order.includes(index) && spectrum.spectrum_origin !== -3) order.push(index);
            });
            order.forEach(index => {
                const spectrum = all_spectra[index];
                const row = document.createElement("li");
                row.draggable = true;
                row.addEventListener("dragstart", event => {
                    draggedSpectrum = index;
                    event.dataTransfer.effectAllowed = "move";
                    event.dataTransfer.setData("text/plain", String(index));
                    row.classList.add("windows-1d-dragging");
                });
                row.addEventListener("dragend", () => {
                    draggedSpectrum = null;
                    row.classList.remove("windows-1d-dragging");
                    clearDropMarks();
                });
                row.addEventListener("dragover", event => {
                    if (draggedSpectrum === null || draggedSpectrum === index) return;
                    event.preventDefault();
                    const rect = row.getBoundingClientRect();
                    clearDropMarks();
                    row.classList.add(event.clientY > rect.top + rect.height / 2 ? "windows-1d-drop-after" : "windows-1d-drop-before");
                });
                row.addEventListener("drop", event => {
                    if (draggedSpectrum === null) return;
                    event.preventDefault();
                    const rect = row.getBoundingClientRect();
                    const dragged = draggedSpectrum;
                    draggedSpectrum = null;
                    clearDropMarks();
                    moveSpectrum(dragged, index, event.clientY > rect.top + rect.height / 2);
                });
                row.classList.toggle("windows-1d-spectrum-current", typeof main_plot !== "undefined" && main_plot && main_plot.current_spectrum_index === index);
                if (isRecon(spectrum)) row.classList.add("windows-1d-spectrum-child");
                const actions = document.createElement("div");
                actions.className = "windows-1d-spectrum-actions";
                const visibility = document.createElement("button");
                visibility.type = "button";
                visibility.className = "windows-1d-visibility-toggle";
                visibility.setAttribute("aria-pressed", String(spectrum.visible !== false));
                visibility.setAttribute("aria-label", `${spectrum.visible === false ? "Show" : "Hide"} ${spectrum.filename || `spectrum ${index + 1}`}`);
                const number = document.createElement("span");
                number.className = "windows-1d-spectrum-index";
                number.textContent = String(index + 1);
                const name = document.createElement("span");
                name.className = "windows-1d-spectrum-name";
                name.textContent = spectrum.filename || `Spectrum ${index + 1}`;
                const status = document.createElement("span");
                status.className = "windows-1d-spectrum-status";
                status.textContent = spectrum.visible === false ? "○" : "●";
                visibility.append(number, name, status);
                row.classList.toggle("windows-1d-spectrum-hidden", spectrum.visible === false);
                visibility.addEventListener("click", () => {
                    const show = spectrum.visible === false;
                    set_spectrum_visibility(index, show);
                    if (show) {
                        set_current_spectrum(index);
                        return;
                    }
                    // Hiding the current spectrum (or its parent) moves the current to the first visible one, if any
                    const current = main_plot.current_spectrum_index;
                    const currentSpectrum = all_spectra[current];
                    if (current === index || (currentSpectrum && currentSpectrum.spectrum_origin === index)) {
                        const next = all_spectra.findIndex(s => s && s.spectrum_origin !== -3 && s.visible !== false);
                        if (next !== -1) set_current_spectrum(next);
                    }
                });
                const details = document.createElement("button");
                details.type = "button";
                details.className = "windows-1d-details-button";
                details.textContent = "Details";
                details.setAttribute("aria-haspopup", "dialog");
                details.setAttribute("aria-label", `Show controls for ${name.textContent}`);
                details.addEventListener("click", () => {
                    set_current_spectrum(index);
                    activeIndex = index;
                    trigger = details;
                    details.setAttribute("aria-expanded", "true");
                    renderDetails();
                    dialog.classList.add("windows-1d-spectrum-dialog-open");
                    dialog.setAttribute("aria-hidden", "false");
                    close.focus();
                });
                actions.append(visibility, details);
                row.appendChild(actions);
                fragment.appendChild(row);
            });
            list.replaceChildren(fragment);
        }

        close.addEventListener("click", () => closeDetails());
        document.addEventListener("keydown", event => {
            if (event.key === "Escape" && activeIndex !== null) closeDetails();
        });
        document.addEventListener("colmar:1d-spectrum-changed", () => {
            renderList();
            if (activeIndex !== null) renderDetails();
        });
        const observer = new MutationObserver(renderList);
        observer.observe(legacyList, { childList: true, subtree: true });
        renderList();
        window.colmar1dCloseSpectrumDetails = () => closeDetails(false);
    }

    window.initializeWindows1dSpectrumView = initializeWindows1dSpectrumView;
})();