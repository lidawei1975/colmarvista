/**
 * Make a fixed-position panel movable by dragging its handle.
 * Resizing is provided by CSS (resize: both) on the panel itself.
 */
window.makeFloatingPanel = function (panel, handle) {
    if (!panel || !handle || panel.dataset.floatingReady) return;
    panel.dataset.floatingReady = "true";
    handle.classList.add("floating-panel-handle");

    handle.addEventListener("pointerdown", event => {
        if (event.button !== 0 || event.target.closest("input, button, select, textarea, a")) return;
        const rect = panel.getBoundingClientRect();
        const offsetX = event.clientX - rect.left;
        const offsetY = event.clientY - rect.top;
        handle.setPointerCapture(event.pointerId);
        event.preventDefault();

        const move = e => {
            const left = Math.min(Math.max(0, e.clientX - offsetX), Math.max(0, window.innerWidth - 60));
            const top = Math.min(Math.max(0, e.clientY - offsetY), Math.max(0, window.innerHeight - 30));
            panel.style.left = left + "px";
            panel.style.top = top + "px";
            panel.style.right = "auto";
            panel.style.transform = "none";
        };
        const stop = e => {
            handle.removeEventListener("pointermove", move);
            handle.removeEventListener("pointerup", stop);
            handle.removeEventListener("pointercancel", stop);
            if (handle.hasPointerCapture(e.pointerId)) handle.releasePointerCapture(e.pointerId);
        };
        handle.addEventListener("pointermove", move);
        handle.addEventListener("pointerup", stop);
        handle.addEventListener("pointercancel", stop);
    });
};

document.addEventListener("DOMContentLoaded", () => {
    const peakArea = document.getElementById("peak_area");
    if (peakArea) window.makeFloatingPanel(peakArea, peakArea.querySelector(":scope > .header_sticky"));
});
