(function () {
    const worker = window.webassembly_1d_worker_2;
    const pendingWorkerJobs = new Set();
    let nextWorkerJobId = 0;
    let pendingFileReads = 0;
    let pendingBackgroundJobs = 0;
    let windowsUiActive = false;
    let peakTableEnabled = false;
    window.colmar1dPeakTableEnabled = false;

    window.colmar1dBeginFileRead = function () {
        pendingFileReads += 1;
        let finished = false;
        return function () {
            if (finished) return;
            finished = true;
            pendingFileReads = Math.max(0, pendingFileReads - 1);
        };
    };

    window.colmar1dBeginBackgroundJob = function () {
        pendingBackgroundJobs += 1;
        let finished = false;
        return function () {
            if (finished) return;
            finished = true;
            pendingBackgroundJobs = Math.max(0, pendingBackgroundJobs - 1);
        };
    };

    window.colmar1dIsIdle = function () {
        return pendingWorkerJobs.size === 0
            && pendingFileReads === 0
            && pendingBackgroundJobs === 0
            && !(document.body && document.body.classList.contains("processing-background-job"));
    };

    if (worker && typeof worker.postMessage === "function") {
        const postMessage = worker.postMessage.bind(worker);
        const jobKey = "#sym:webassembly_job ";
        worker.postMessage = function (message, transferList) {
            const jobType = message && (message[jobKey] || message.webassembly_job);
            if (!jobType || jobType === "test_1d") return postMessage(message, transferList);
            const jobId = ++nextWorkerJobId;
            pendingWorkerJobs.add(jobId);
            try {
                return postMessage(Object.assign({}, message, { __colmar_1d_job_id: jobId }), transferList);
            } catch (error) {
                pendingWorkerJobs.delete(jobId);
                throw error;
            }
        };
        worker.addEventListener("message", event => {
            const jobId = event.data && event.data.__colmar_1d_job_complete;
            if (typeof jobId === "number") pendingWorkerJobs.delete(jobId);
        });
        worker.addEventListener("error", () => pendingWorkerJobs.clear());
    }

    const commandButtons = new Map();
    document.querySelectorAll("[data-one-d-command]").forEach(button => {
        commandButtons.set(button.dataset.oneDCommand, button);
    });

    function setExpanded(command, expanded) {
        const button = commandButtons.get(command);
        if (button) button.setAttribute("aria-expanded", String(expanded));
    }

    function closeButton(label, onClose) {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "one-d-close";
        button.textContent = "Close";
        button.setAttribute("aria-label", `Close ${label}`);
        button.addEventListener("click", onClose);
        return button;
    }

    function installPanelHeader(panel, label, closePanel) {
        if (!panel || panel.querySelector(":scope > .one-d-panel-header")) return;
        const header = document.createElement("div");
        header.className = "one-d-panel-header";
        const title = document.createElement("strong");
        title.textContent = label;
        header.append(title, closeButton(label, closePanel));
        panel.insertBefore(header, panel.firstChild);
    }

    function initializeSpectrumSidebar() {
        const list = document.getElementById("spectra_list_ol");
        if (!list || list.dataset.windows1dReady) return;
        list.dataset.windows1dReady = "true";

        const host = document.createElement("section");
        host.id = "windows-1d-spectrum-dialog";
        host.setAttribute("role", "dialog");
        host.setAttribute("aria-modal", "true");
        host.setAttribute("aria-hidden", "true");
        host.setAttribute("aria-labelledby", "windows-1d-spectrum-title");
        const header = document.createElement("header");
        header.className = "one-d-spectrum-dialog-header";
        const title = document.createElement("strong");
        title.id = "windows-1d-spectrum-title";
        const close = closeButton("spectrum details", () => closeDetails());
        header.append(title, close);
        const content = document.createElement("div");
        content.id = "windows-1d-spectrum-dialog-content";
        host.append(header, content);
        document.body.appendChild(host);

        const controlsByRow = new WeakMap();
        let activeDetails = null;

        function closeDetails(restoreFocus = true) {
            if (!activeDetails) return;
            const { row, controls, placeholder, trigger } = activeDetails;
            if (placeholder.parentNode) {
                placeholder.parentNode.insertBefore(controls, placeholder);
                placeholder.remove();
            } else {
                controls.remove();
            }
            row.classList.remove("windows-1d-spectrum-details-open");
            trigger.setAttribute("aria-expanded", "false");
            host.classList.remove("windows-1d-spectrum-dialog-open");
            host.setAttribute("aria-hidden", "true");
            activeDetails = null;
            if (restoreFocus && trigger.isConnected) trigger.focus();
        }

        function updateVisibility(row) {
            const index = Number.parseInt(row.id.slice("spectrum-".length), 10);
            const spectrum = all_spectra[index];
            const button = row.querySelector(":scope > .windows-1d-spectrum-actions .windows-1d-visibility-toggle");
            if (!button) return;
            const visible = !spectrum || spectrum.visible !== false;
            button.setAttribute("aria-pressed", String(visible));
            button.title = `${visible ? "Hide" : "Show"} this spectrum and its reconstructed traces`;
            const status = button.querySelector(".windows-1d-spectrum-status");
            const statusText = visible ? "●" : "○";
            if (status && status.textContent !== statusText) status.textContent = statusText;
            row.classList.toggle("windows-1d-spectrum-hidden", !visible);
        }

        function toggleVisibility(row) {
            const index = Number.parseInt(row.id.slice("spectrum-".length), 10);
            const spectrum = all_spectra[index];
            if (!spectrum) return;
            if (activeDetails) closeDetails(false);
            const minimizeButton = document.getElementById(`minimize-${index}`);
            if (!minimizeButton) return;
            minimizeButton.click();
            for (const spectrumRow of list.querySelectorAll("li.windows-1d-spectrum-row")) {
                updateVisibility(spectrumRow);
            }
        }

        function decorateRows() {
            for (const row of list.querySelectorAll("li[id^='spectrum-']")) {
                const controls = row.querySelector(":scope > div:not(.windows-1d-spectrum-actions)");
                if (!controls) continue;
                const isChild = row.parentElement !== list;
                row.classList.toggle("windows-1d-spectrum-child", isChild);
                controls.classList.add("windows-1d-spectrum-controls");
                row.classList.add("windows-1d-spectrum-row");
                controlsByRow.set(row, controls);

                let actions = row.querySelector(":scope > .windows-1d-spectrum-actions");
                if (!actions) {
                    actions = document.createElement("div");
                    actions.className = "windows-1d-spectrum-actions";
                    row.appendChild(actions);
                }

                // Show reconstructed spectra under the parent row instead of inside its hidden controls
                const reconList = controls.querySelector(":scope > ol[id^='reconstructed_spectrum_ol-']");
                if (reconList) {
                    reconList.classList.add("windows-1d-reconstructed-list");
                    row.appendChild(reconList);
                }

                let visibilityButton = actions.querySelector(".windows-1d-visibility-toggle");
                if (!visibilityButton) {
                    visibilityButton = document.createElement("button");
                    visibilityButton.type = "button";
                    visibilityButton.className = "windows-1d-visibility-toggle";
                    const indexLabel = document.createElement("span");
                    indexLabel.className = "windows-1d-spectrum-index";
                    indexLabel.textContent = String(Number.parseInt(row.id.slice("spectrum-".length), 10) + 1);
                    const nameLabel = document.createElement("span");
                    nameLabel.className = "windows-1d-spectrum-name";
                    const text = controls.textContent.replace(/\s+/g, " ").trim();
                    const filename = text.match(/File name:\s*(.+?)(?=\s+Noise:|$)/i);
                    nameLabel.textContent = filename ? filename[1] : `Spectrum ${indexLabel.textContent}`;
                    const status = document.createElement("span");
                    status.className = "windows-1d-spectrum-status";
                    visibilityButton.append(indexLabel, nameLabel, status);
                    actions.appendChild(visibilityButton);
                }
                updateVisibility(row);

                if (!actions.querySelector(".windows-1d-details-button")) {
                    const details = document.createElement("button");
                    details.type = "button";
                    details.className = "windows-1d-details-button";
                    details.textContent = "Details";
                    details.setAttribute("aria-haspopup", "dialog");
                    details.setAttribute("aria-expanded", "false");
                    details.setAttribute("aria-label", `Show controls for ${visibilityButton.querySelector(".windows-1d-spectrum-name").textContent}`);
                    actions.appendChild(details);
                }
            }
        }

        list.addEventListener("click", event => {
            const visibility = event.target.closest(".windows-1d-visibility-toggle");
            if (visibility) {
                const row = visibility.closest("li");
                if (row) toggleVisibility(row);
                return;
            }
            const details = event.target.closest(".windows-1d-details-button");
            if (!details) return;
            const row = details.closest("li");
            const controls = row && controlsByRow.get(row);
            if (!row || !controls) return;
            closeDetails(false);
            const index = Number.parseInt(row.id.slice("spectrum-".length), 10);
            if (typeof window.set_current_spectrum === "function") window.set_current_spectrum(index);
            const placeholder = document.createComment("1d-spectrum-controls");
            controls.parentNode.insertBefore(placeholder, controls);
            content.replaceChildren(controls);
            title.textContent = row.querySelector(".windows-1d-spectrum-name").textContent;
            activeDetails = { row, controls, placeholder, trigger: details };
            row.classList.add("windows-1d-spectrum-details-open");
            details.setAttribute("aria-expanded", "true");
            host.classList.add("windows-1d-spectrum-dialog-open");
            host.setAttribute("aria-hidden", "false");
            close.focus();
        });

        document.addEventListener("keydown", event => {
            if (event.key === "Escape" && activeDetails) closeDetails();
        });
        document.addEventListener("click", event => {
            if (event.target === host) closeDetails();
        });
        const observer = new MutationObserver(decorateRows);
        observer.observe(list, { childList: true, subtree: true });
        decorateRows();
        window.colmar1dCloseSpectrumDetails = () => closeDetails(false);
    }

    function setPanelOpen(id, open, command) {
        const panel = document.getElementById(id);
        if (!panel) return;
        panel.classList.toggle("windows-1d-panel-open", open);
        panel.classList.toggle("windows-1d-panel-hidden", !open);
        setExpanded(command, open);

        if (open && id === "fid_file_area") {
            const minimize = document.getElementById("button_minimize_fid_area");
            if (minimize && minimize.innerText.trim() === "+") minimize.click();
        }
        if (open && id === "file_area") {
            const minimize = document.getElementById("button_minimize_file_area");
            if (minimize && minimize.innerText.trim() === "+") minimize.click();
        }
    }

    function setPlotControlsOpen(open) {
        const plot = document.getElementById("plot");
        if (!plot) return;
        plot.classList.toggle("windows-1d-controls-open", open);
        setExpanded("plot-controls", open);
        if (open) document.getElementById("button_close_1d_plot_controls")?.focus();
        else commandButtons.get("plot-controls")?.focus();
    }

    function syncPeakTableState(enabled) {
        peakTableEnabled = enabled;
        window.colmar1dPeakTableEnabled = enabled;
        const button = commandButtons.get("peaks");
        if (button) button.setAttribute("aria-pressed", String(enabled));
    }
    window.colmar1dSyncPeakTableState = syncPeakTableState;

    function setPeakTableEnabled(enabled) {
        syncPeakTableState(enabled);
        const peakArea = document.getElementById("peak_area");
        if (peakArea) {
            peakArea.classList.toggle("windows-1d-panel-open", enabled);
            peakArea.classList.toggle("windows-1d-panel-hidden", !enabled);
        }
        if (!enabled) {
            // Hiding the peak table also hides the peaks on the plot
            const shown = window.current_spectrum_index_of_peaks;
            if (shown >= 0 && typeof window.show_hide_peaks === "function") window.show_hide_peaks(shown, window.current_flag_of_peaks, false);
            if (typeof window.remove_peak_table === "function") window.remove_peak_table();
            return;
        }
        let shown = false;
        if (window.current_spectrum_index_of_peaks === -1 && typeof window.show_peaks_of_current_spectrum === "function") {
            shown = window.show_peaks_of_current_spectrum();
        } else if (window.current_spectrum_index_of_peaks !== -1 && typeof window.show_peak_table === "function") {
            window.show_peak_table();
            shown = true;
        }
        if (!shown && peakArea) {
            syncPeakTableState(false);
            peakArea.classList.remove("windows-1d-panel-open");
            peakArea.classList.add("windows-1d-panel-hidden");
        }
    }

    function toggleLog(open) {
        const log = document.getElementById("log_area");
        if (!log) return;
        log.classList.toggle("windows-1d-panel-open", open);
        log.classList.toggle("windows-1d-panel-hidden", !open);
        setExpanded("log", open);
    }

    function closeAllPanels() {
        ["load_and_save", "fid_file_area", "file_area", "peak_area"].forEach(id => {
            const panel = document.getElementById(id);
            if (panel) {
                panel.classList.remove("windows-1d-panel-open");
                panel.classList.add("windows-1d-panel-hidden");
            }
        });
        toggleLog(false);
        setPlotControlsOpen(false);
        for (const command of ["load", "session", "fid", "spectrum"]) setExpanded(command, false);
    }

    function openNativeFilePicker(panelId, inputId) {
        const panel = document.getElementById(panelId);
        const input = document.getElementById(inputId);
        if (!panel || !input) return;

        const wasHidden = panel.classList.contains("windows-1d-panel-hidden");
        if (wasHidden) {
            panel.classList.remove("windows-1d-panel-hidden");
            panel.classList.add("windows-1d-panel-open");
            panel.getBoundingClientRect();
        }
        input.click();
        if (wasHidden) {
            panel.classList.remove("windows-1d-panel-open");
            panel.classList.add("windows-1d-panel-hidden");
        }
    }

    function switchUiMode(useWindowsUi, force = false) {
        if (useWindowsUi === windowsUiActive) return true;
        if (!force && !window.colmar1dIsIdle()) {
            const toggle = document.getElementById("ui-mode-toggle-1d");
            if (toggle) toggle.checked = windowsUiActive;
            const navToggle = document.querySelector("#navbar-placeholder .navbar input[type='checkbox']");
            if (navToggle) navToggle.checked = windowsUiActive;
            window.alert("Wait for 1D processing to finish before switching UI.");
            return false;
        }

        closeAllPanels();
        if (typeof window.colmar1dCloseSpectrumDetails === "function") {
            window.colmar1dCloseSpectrumDetails();
        }
        windowsUiActive = useWindowsUi;
        document.documentElement.classList.toggle("windows-ui-1d", useWindowsUi);
        document.documentElement.classList.toggle("legacy-ui-mode", !useWindowsUi);
        document.body.classList.toggle("windows-ui-1d", useWindowsUi);
        document.body.classList.toggle("legacy-ui-mode", !useWindowsUi);
        const toggle = document.getElementById("ui-mode-toggle-1d");
        if (toggle) toggle.checked = useWindowsUi;
        const navToggle = document.querySelector("#navbar-placeholder .navbar input[type='checkbox']");
        if (navToggle) navToggle.checked = useWindowsUi;
        const url = new URL(window.location.href);
        if (useWindowsUi) url.searchParams.set("ui", "windows");
        else url.searchParams.set("ui", "legacy");
        window.history.replaceState(null, "", url);
        document.title = useWindowsUi ? "COLMARvista 1D - Windows UI" : "COLMARvista1D";
        if (useWindowsUi && peakTableEnabled) {
            setPeakTableEnabled(true);
        }
        window.dispatchEvent(new Event("resize"));
        return true;
    }

    window.colmar1dSwitchUiMode = switchUiMode;

    function initializePanels() {
        const panels = [
            ["load_and_save", "Session files", "session"],
            ["fid_file_area", "FID processing", "fid"],
            ["file_area", "Load FT1 spectrum", "spectrum"]
        ];
        for (const [id, label, command] of panels) {
            const panel = document.getElementById(id);
            if (!panel) continue;
            panel.classList.add("windows-1d-panel", "windows-1d-panel-hidden");
            installPanelHeader(panel, label, () => setPanelOpen(id, false, command));
        }

        const peakArea = document.getElementById("peak_area");
        if (peakArea) {
            peakArea.classList.add("windows-1d-panel", "windows-1d-panel-hidden");
            const header = peakArea.querySelector(":scope > .header_sticky");
            if (header) header.appendChild(closeButton("peak table", () => setPeakTableEnabled(false)));
        }

        const logArea = document.getElementById("log_area");
        if (logArea) {
            logArea.classList.add("windows-1d-panel", "windows-1d-panel-hidden");
            const actions = logArea.querySelector(".log-actions");
            if (actions) actions.appendChild(closeButton("processing log", () => toggleLog(false)));
        }

        const plot = document.getElementById("plot");
        const plotControls = plot && plot.querySelector(":scope > div:first-child");
        if (plotControls && !document.getElementById("button_close_1d_plot_controls")) {
            const close = closeButton("plot controls", () => setPlotControlsOpen(false));
            close.id = "button_close_1d_plot_controls";
            close.style.float = "right";
            plotControls.insertBefore(close, plotControls.firstChild);
        }
    }

    function runCommand(command) {
        switch (command) {
            case "save":
                if (typeof window.save_to_file === "function") window.save_to_file();
                break;
            case "load":
                openNativeFilePicker("load_and_save", "load_file");
                break;
            case "session":
                setPanelOpen("load_and_save", true, "session");
                break;
            case "fid":
                setPanelOpen("fid_file_area", true, "fid");
                break;
            case "spectrum":
                openNativeFilePicker("file_area", "userfile");
                break;
            case "plot-controls":
                const plot = document.getElementById("plot");
                if (plot) setPlotControlsOpen(!plot.classList.contains("windows-1d-controls-open"));
                break;
            case "peaks":
                setPeakTableEnabled(!peakTableEnabled);
                break;
            case "log":
                toggleLog(document.getElementById("log_area").classList.contains("windows-1d-panel-hidden"));
                break;
        }
    }

    initializePanels();
    // Processing disables the process button; close the FID dialog at that point in the Windows UI
    const fidProcessButton = document.getElementById("button_fid_process");
    if (fidProcessButton) {
        new MutationObserver(() => {
            if (fidProcessButton.disabled && document.documentElement.classList.contains("windows-ui-1d")) {
                setPanelOpen("fid_file_area", false, "fid");
            }
        }).observe(fidProcessButton, { attributes: true, attributeFilter: ["disabled"] });
    }    document.addEventListener("colmar:1d-fid-edit-started", () => setPanelOpen("fid_file_area", true, "fid"));
    if (typeof window.initializeWindows1dSpectrumView === "function") {
        window.initializeWindows1dSpectrumView();
    }
    document.querySelectorAll("[data-one-d-command]").forEach(button => {
        button.addEventListener("click", () => runCommand(button.dataset.oneDCommand));
    });

    const modeToggle = document.getElementById("ui-mode-toggle-1d");
    if (modeToggle) modeToggle.addEventListener("change", () => switchUiMode(modeToggle.checked));
    document.addEventListener("click", event => {
        const target = event.target instanceof Element ? event.target : event.target.parentElement;
        const link = target && target.closest("[data-one-d-mode]");
        if (link) {
            event.preventDefault();
            switchUiMode(link.dataset.oneDMode === "windows");
            return;
        }
        if (target && target.closest('#navbar-placeholder .navbar input[type="checkbox"]')) {
            event.preventDefault();
            const checkbox = target.closest('input[type="checkbox"]');
            switchUiMode(checkbox.checked);
        }
    });

    if (new URLSearchParams(window.location.search).get("ui") === "windows") {
        switchUiMode(true, true);
    }
})();