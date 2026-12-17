/**
 * ppm_worker.js
 *
 * Web Worker wrapper around the PPM WebAssembly module (ppm.js + ppm.wasm, see PPM_WASM.md).
 * Runs chemical shift prediction off the main thread.
 *
 * Message in:  { type: 'predict', id, pdbText, model, begin, stop }
 * Message out: { type: 'result', id, prediction, error, nconf, log, elapsedMs }
 *              { type: 'error',  id, error, log }
 */

/* global createPPM */
importScripts('ppm.js');

let ppmPromise = null;
let logLines = [];

function getPPM() {
    if (!ppmPromise) {
        ppmPromise = createPPM({
            print: line => logLines.push(String(line)),
            printErr: line => logLines.push(String(line))
        }).catch(err => {
            ppmPromise = null; // allow a retry after a failed load
            throw err;
        });
    }
    return ppmPromise;
}

self.onmessage = async function (e) {
    const msg = e.data || {};
    if (msg.type !== 'predict') return;
    const id = msg.id;
    logLines = [];
    try {
        const ppm = await getPPM();
        const model = ['ann', 'linear', 'ppm'].includes(msg.model) ? msg.model : 'ann';
        const begin = Number.isInteger(msg.begin) && msg.begin >= 0 ? msg.begin : 0;
        const stop = Number.isInteger(msg.stop) && msg.stop >= 0 ? msg.stop : 0;
        const t0 = performance.now();
        const r = ppm.predict(String(msg.pdbText || ''), '', model, begin, stop, true, true, true, true);
        const elapsedMs = performance.now() - t0;
        self.postMessage({
            type: 'result',
            id,
            prediction: r.prediction || '',
            error: r.error || '',
            nconf: r.nconf || 0,
            log: logLines.slice(),
            elapsedMs
        });
    } catch (err) {
        self.postMessage({
            type: 'error',
            id,
            error: (err && err.message) ? err.message : String(err),
            log: logLines.slice()
        });
    }
};
