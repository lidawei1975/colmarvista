(function () {
    let windowsUiActive = document.documentElement.classList.contains("windows-ui-2d3d");
    let controlsVisible = true;
    let controlsCollapsed = false;

    const SLIDER_FORMATS = {
        rotation_x: v => `${v}°`,
        rotation_z: v => `${v}°`,
        scale_z: v => Number(v).toFixed(1),
        scale_y: v => Number(v).toFixed(1),
        light_tilt: v => `${v}°`,
        light_orientation: v => `${v}°`
    };

    const DEFAULT_VIEW = {
        rotation_x: "-45",
        rotation_z: "0",
        scale_z: "1",
        scale_y: "1",
        light_tilt: "0",
        light_orientation: "120"
    };

    const commandButtons = new Map();
    document.querySelectorAll("[data-2d3d-command]").forEach(button => {
        commandButtons.set(button.dataset["2d3dCommand"], button);
    });

    function setExpanded(command, expanded) {
        const button = commandButtons.get(command);
        if (button) button.setAttribute("aria-expanded", String(expanded));
    }

    function setPressed(command, pressed) {
        const button = commandButtons.get(command);
        if (button) button.setAttribute("aria-pressed", String(pressed));
    }

    function updateSliderReadouts() {
        for (const [id, formatter] of Object.entries(SLIDER_FORMATS)) {
            const input = document.getElementById(id);
            const badge = document.querySelector(`.control-value[data-value-for="${id}"]`);
            if (input && badge) {
                badge.textContent = formatter(input.value);
            }
        }
    }

    function setStatus(text, stateClass = "status-ready") {
        const statusEl = document.getElementById("statusbar-message");
        if (!statusEl) return;
        statusEl.textContent = text;
        statusEl.className = stateClass;
    }

    function refreshCanvasSize() {
        window.requestAnimationFrame(() => {
            const container = document.getElementById("canvas_container");
            if (!container || typeof window.resize_main_plot !== "function") return;
            window.resize_main_plot(container.clientWidth, container.clientHeight);
        });
    }

    function setFileModalOpen(open, restoreFocus = true) {
        const fileArea = document.getElementById("file_area");
        if (!fileArea) return;
        const wasOpen = fileArea.classList.contains("windows-2d3d-panel-open");
        const shouldOpen = Boolean(open) && windowsUiActive;
        if (shouldOpen) {
            fileArea.style.removeProperty("display");
        }
        fileArea.classList.toggle("windows-2d3d-panel-open", shouldOpen);
        document.documentElement.classList.toggle("windows-2d3d-file-open", shouldOpen);
        setExpanded("load-ft2", shouldOpen);

        if (shouldOpen) {
            document.getElementById("button_close_2d3d_file")?.focus();
        } else if (wasOpen && restoreFocus) {
            commandButtons.get("load-ft2")?.focus();
        }
    }

    function setControlsVisible(visible) {
        controlsVisible = Boolean(visible);
        document.documentElement.classList.toggle("windows-controls-hidden", !controlsVisible);
        setExpanded("controls", controlsVisible);
        setPressed("controls", controlsVisible);
        refreshCanvasSize();
    }

    function setControlsCollapsed(collapsed) {
        controlsCollapsed = Boolean(collapsed);
        document.documentElement.classList.toggle("windows-controls-collapsed", controlsCollapsed);
        const toggle = document.getElementById("button_toggle_sidebar");
        if (toggle) {
            toggle.setAttribute("aria-expanded", String(!controlsCollapsed));
            toggle.title = controlsCollapsed ? "Expand 3D controls sidebar" : "Collapse 3D controls sidebar";
            const icon = toggle.querySelector(".windows-sidebar-toggle-icon");
            if (icon) icon.textContent = controlsCollapsed ? ">" : "<";
        }
        refreshCanvasSize();
    }

    function resetView() {
        for (const [id, value] of Object.entries(DEFAULT_VIEW)) {
            const input = document.getElementById(id);
            if (input) input.value = value;
        }
        updateSliderReadouts();

        const plot = window.main_plot;
        if (!plot) return;

        plot.rotation_x = Number(DEFAULT_VIEW.rotation_x);
        plot.rotation_y = 0;
        plot.rotation_z = Number(DEFAULT_VIEW.rotation_z);
        plot.scale_z = Number(DEFAULT_VIEW.scale_z);
        plot.scale_y = Number(DEFAULT_VIEW.scale_y);
        plot.light_tilt = Number(DEFAULT_VIEW.light_tilt);
        plot.light_orientation = Number(DEFAULT_VIEW.light_orientation);

        if (typeof plot._initialTx === "number") plot.translation_x = plot._initialTx;
        if (typeof plot._initialTy === "number") plot.translation_y = plot._initialTy;
        if (typeof plot._initialFov === "number") plot.fov = plot._initialFov;

        plot.drawScene();
        setStatus("View reset to defaults", "status-ready");
    }

    function installFilePanelHeader() {
        const fileArea = document.getElementById("file_area");
        if (!fileArea || fileArea.querySelector(":scope > .windows-panel-header")) return;

        const header = document.createElement("div");
        header.className = "windows-panel-header";

        const title = document.createElement("strong");
        title.textContent = "Load FT2 & 3D Options";

        const close = document.createElement("button");
        close.id = "button_close_2d3d_file";
        close.type = "button";
        close.className = "windows-close-btn";
        close.textContent = "Close";
        close.setAttribute("aria-label", "Close Load FT2 dialog");
        close.addEventListener("click", () => setFileModalOpen(false));

        header.append(title, close);
        fileArea.insertBefore(header, fileArea.firstChild);
    }

    function syncUiModeControls(useWindowsUi) {
        const topToggle = document.getElementById("ui-mode-toggle-2d3d");
        if (topToggle) topToggle.checked = useWindowsUi;
        const navToggle = document.getElementById("navbar_windows_ui_checkbox");
        if (navToggle) navToggle.checked = useWindowsUi;
    }

    function switchUiMode(useWindowsUi, force = false) {
        const nextMode = Boolean(useWindowsUi);
        if (!force && nextMode === windowsUiActive) {
            syncUiModeControls(windowsUiActive);
            return true;
        }

        windowsUiActive = nextMode;
        document.documentElement.classList.toggle("windows-ui-2d3d", windowsUiActive);
        document.documentElement.classList.toggle("legacy-ui-mode", !windowsUiActive);

        const container = document.getElementById("canvas_container");
        const fileArea = document.getElementById("file_area");

        if (windowsUiActive) {
            setFileModalOpen(false, false);
            if (container) {
                container.style.width = "";
                container.style.height = "";
            }
            if (fileArea) {
                fileArea.style.removeProperty("display");
            }
            document.title = "COLMARvista 2D (3D view) - Windows UI";
        } else {
            if (fileArea) {
                fileArea.classList.remove("windows-2d3d-panel-open");
                fileArea.style.display = window.main_plot ? "none" : "block";
            }
            document.documentElement.classList.remove("windows-2d3d-file-open");
            setExpanded("load-ft2", false);
            if (container) {
                if (window.main_plot) {
                    container.style.width = "900px";
                    container.style.height = "900px";
                } else {
                    container.style.width = "1200px";
                    container.style.height = "";
                }
            }
            document.title = "Colmar Viewer 3D";
        }

        syncUiModeControls(windowsUiActive);

        const url = new URL(window.location.href);
        if (windowsUiActive) url.searchParams.delete("ui");
        else url.searchParams.set("ui", "legacy");
        window.history.replaceState(null, "", url);

        refreshCanvasSize();
        window.dispatchEvent(new Event("resize"));
        return true;
    }

    window.colmar2d3dSwitchUiMode = switchUiMode;
    window.colmar2d3dIsWindowsUiActive = () => windowsUiActive;

    function runCommand(command) {
        switch (command) {
            case "load-ft2": {
                const fileArea = document.getElementById("file_area");
                const isOpen = Boolean(fileArea && fileArea.classList.contains("windows-2d3d-panel-open"));
                setFileModalOpen(!isOpen);
                break;
            }
            case "controls":
                setControlsVisible(!controlsVisible);
                break;
            case "reset-view":
                resetView();
                break;
            case "download":
                if (typeof window.download_figure === "function") {
                    window.download_figure();
                }
                break;
        }
    }

    function setupDropTargets() {
        const canvasStage = document.getElementById("canvas_stage");
        const fileArea = document.getElementById("file_area");
        const targets = [canvasStage, fileArea].filter(Boolean);

        for (const target of targets) {
            target.addEventListener("dragover", event => {
                if (!windowsUiActive) return;
                event.preventDefault();
            });
            target.addEventListener("drop", event => {
                if (!windowsUiActive) return;
                const files = event.dataTransfer && event.dataTransfer.files;
                if (!files || files.length === 0) return;
                event.preventDefault();
                const userfile = document.getElementById("userfile");
                const form = document.getElementById("ft2_file_form");
                if (!userfile) return;
                const dt = new DataTransfer();
                dt.items.add(files[0]);
                userfile.files = dt.files;
                if (target === canvasStage && form) {
                    if (typeof form.requestSubmit === "function") form.requestSubmit();
                    else form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
                } else {
                    setStatus(`Selected ${files[0].name} — click Upload and process spectra`, "status-ready");
                }
            });
        }
    }

    function observeContourMessage() {
        const messageEl = document.getElementById("contour_message");
        if (!messageEl) return;

        const syncFromMessage = () => {
            const text = messageEl.textContent.trim();
            if (!text) {
                setStatus(window.main_plot ? "3D plot ready" : "Application ready", "status-ready");
                return;
            }
            const lower = text.toLowerCase();
            if (lower.includes("error") || lower.includes("only ") || lower.includes("must be") || lower.includes("transposed")) {
                setStatus(text, "status-error");
            } else if (lower.includes("finished")) {
                setStatus(text, "status-ready");
            } else {
                setStatus(text, "status-busy");
            }
        };

        new MutationObserver(syncFromMessage).observe(messageEl, {
            childList: true,
            characterData: true,
            subtree: true
        });
    }

    installFilePanelHeader();
    updateSliderReadouts();
    observeContourMessage();
    setupDropTargets();

    for (const id of Object.keys(SLIDER_FORMATS)) {
        const input = document.getElementById(id);
        if (input) {
            input.addEventListener("input", updateSliderReadouts);
            input.addEventListener("change", updateSliderReadouts);
        }
    }

    document.querySelectorAll("[data-2d3d-command]").forEach(button => {
        button.addEventListener("click", () => runCommand(button.dataset["2d3dCommand"]));
    });

    const sidebarToggle = document.getElementById("button_toggle_sidebar");
    if (sidebarToggle) {
        sidebarToggle.addEventListener("click", () => setControlsCollapsed(!controlsCollapsed));
    }

    const backdrop = document.getElementById("windows-2d3d-backdrop");
    if (backdrop) {
        backdrop.addEventListener("click", () => setFileModalOpen(false));
    }

    document.addEventListener("keydown", event => {
        if (event.key === "Escape" && document.documentElement.classList.contains("windows-2d3d-file-open")) {
            setFileModalOpen(false);
        }
    });

    const topToggle = document.getElementById("ui-mode-toggle-2d3d");
    if (topToggle) {
        topToggle.checked = windowsUiActive;
        topToggle.addEventListener("change", () => switchUiMode(topToggle.checked));
    }

    document.addEventListener("click", event => {
        const target = event.target instanceof Element ? event.target : event.target.parentElement;
        const link = target && target.closest("[data-2d3d-mode]");
        if (link) {
            event.preventDefault();
            switchUiMode(link.dataset["2d3dMode"] === "windows");
        }
    });

    document.addEventListener("colmar:2d3d-processing-started", event => {
        if (windowsUiActive) {
            setFileModalOpen(false, false);
            const name = event.detail && event.detail.filename ? event.detail.filename : "spectrum";
            setStatus(`Processing ${name}...`, "status-busy");
        }
    });

    document.addEventListener("colmar:2d3d-processing-error", event => {
        if (windowsUiActive) {
            const error = event.detail && event.detail.error ? event.detail.error : "Failed to load .ft2 file";
            setStatus(error, "status-error");
        }
    });

    document.addEventListener("colmar:2d3d-plot-ready", () => {
        if (window.main_plot) {
            window.main_plot._initialTx = window.main_plot.translation_x;
            window.main_plot._initialTy = window.main_plot.translation_y;
            window.main_plot._initialFov = window.main_plot.fov;
        }
        if (windowsUiActive) {
            setFileModalOpen(false, false);
            setStatus("3D plot ready", "status-ready");
            refreshCanvasSize();
        }
    });

    switchUiMode(windowsUiActive, true);
})();

