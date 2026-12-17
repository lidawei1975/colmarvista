# Using PPM from JavaScript (WebAssembly)

The WebAssembly build of `ppm` predicts protein chemical shifts in a browser or in Node.js.
It has no virtual file system. You pass the PDB file to it **as a text string**, and it returns
the predicted chemical shifts **as a text string** in NMR-STAR format.

---

## 1. Build

Build in its own folder, separate from the native `build/` folder:

```bash
source /root/emsdk/emsdk_env.sh          # puts emcc/em++ on PATH
mkdir -p build_wasm && cd build_wasm
emcmake cmake .. -DCMAKE_BUILD_TYPE=Release   # only needed the first time
make
```

Output files:

| File       | What it is                                         |
|------------|----------------------------------------------------|
| `ppm.js`   | JavaScript loader. Defines the factory `createPPM()` |
| `ppm.wasm` | The compiled program (~2.2 MB)                     |

Always deploy both files together, in the same folder.

Emscripten settings used, from `CMakeLists.txt`:

| Setting                            | Why                                                     |
|------------------------------------|---------------------------------------------------------|
| `-std=c++17`                       | Needed by embind (the native build stays on C++11)      |
| `--bind`                           | embind, which exposes `predict` / `predictDefault` to JS |
| `-fexceptions`                     | C++ errors come back as an error message, not an abort  |
| `-sFILESYSTEM=0`                   | No virtual file system; all input and output are strings |
| `-sMODULARIZE=1 -sEXPORT_NAME=createPPM` | The module is created by calling `createPPM()`    |
| `-sALLOW_MEMORY_GROWTH=1`          | Large PDBs and trajectories can use more memory         |
| `-sENVIRONMENT=web,worker,node`    | Runs in a browser page, a Web Worker or Node.js         |

---

## 2. Load the module

### Browser

```html
<script src="ppm.js"></script>
<script>
  createPPM().then((ppm) => {
    // ppm.predict(...) is ready to use
  });
</script>
```

Serve the page over HTTP, for example with `python3 -m http.server`. Browsers will not load
`.wasm` files from `file://` URLs. A complete working page is in `ppm_wasm_example.html`.

### Node.js

```js
const createPPM = require('./build_wasm/ppm.js');
const ppm = await createPPM();
```

### Console output from ppm

ppm prints progress messages, warnings and, when you supply experimental shifts, RMSD values.
By default these go to `console.log` / `console.error`. To capture or hide them, pass
`print` / `printErr` when you create the module:

```js
const log = [];
const ppm = await createPPM({
  print:    (line) => log.push(line),   // C++ std::cout
  printErr: (line) => log.push(line),   // C++ std::cerr
});
```

Create the module once and reuse it for many predictions. Each call is independent.

---

## 3. API

### `ppm.predict(pdbText, bmrbText, model, begin, stop, dihe, hbond, ani, ring)`

You must pass **all 9 arguments**, in this order. embind throws a JS error if the number of
arguments is wrong.

| # | Argument   | JS type | Native flag | Default (native) | Meaning |
|---|------------|---------|-------------|------------------|---------|
| 1 | `pdbText`  | string  | `-pdb`      | `pdb.pdb`        | **Content** of the PDB file, not its name. Can hold several `MODEL`/`ENDMDL` blocks (an ensemble or trajectory); all models must have the same atoms. Water (`HOH`/`WAT`) is ignored, and missing hydrogens are added automatically. |
| 2 | `bmrbText` | string  | `-bmrb`     | `bmrb.dat`       | **Content** of an experimental chemical-shift file in NMR-STAR format, or `""` if you have none. It is aligned to the PDB by sequence and used only to compare predictions with experiment: RMSDs are printed to the console (see §2). It does **not** change the predicted values. |
| 3 | `model`    | string  | `-model`    | `"ann"`          | Prediction algorithm: `"ann"` (neural network, static structure; recommended), `"linear"` (linear model, static structure) or `"ppm"` (the earlier PPM parameters, for MD ensembles). Any other value returns an error. |
| 4 | `begin`    | number (int) | `-begin` | `0`            | Index of the first model (snapshot) to use, counting from 0. |
| 5 | `stop`     | number (int) | `-stop`  | `0`            | Index of the last model to use. `0` means the last model in the file. |
| 6 | `dihe`     | boolean | `-dihe`     | `true` (`yes`)   | Use dihedral-angle terms. |
| 7 | `hbond`    | boolean | `-hbond`    | `true` (`yes`)   | Use hydrogen-bond terms. |
| 8 | `ani`      | boolean | `-ani`      | `true` (`yes`)   | Use magnetic-anisotropy terms. |
| 9 | `ring`     | boolean | `-ring`     | `true` (`yes`)   | Use ring-current terms. |

For a single-structure PDB, use `begin = 0` and `stop = 0`.

**Return value:** a plain JS object.

```js
{
  prediction: string,  // predicted shifts in NMR-STAR format ("" if there was an error)
  error:      string,  // "" on success, otherwise a description of the problem
  nconf:      number   // number of models (snapshots) read from the PDB (0 if there was an error)
}
```

`predict` does not throw for bad input; check `error`.

### `ppm.predictDefault(pdbText)`

This is the same as the native defaults, i.e.

```js
ppm.predict(pdbText, "", "ann", 0, 0, true, true, true, true)
```

### Native flags that the WebAssembly build does not support

| Native flag | In WebAssembly |
|-------------|----------------|
| `-pre`      | Not needed. The prediction is returned in `result.prediction` instead of being written to a file. |
| `-detail`   | Not supported. It only wrote extra per-snapshot detail files. |
| `-h`        | Not applicable. This document is the help. |

The native program also writes `bb_predict.dat`, `proton_predict.dat` and `cs_rmsd.dat`.
The WebAssembly build has no file system, so it skips these.

---

## 4. Examples

### Minimal

```js
const ppm = await createPPM();
const r = ppm.predictDefault(pdbText);
if (r.error) {
  console.error(r.error);
} else {
  console.log(r.prediction);
}
```

### All options, with a file picked by the user (browser)

```js
const pdbText  = await document.getElementById('pdb').files[0].text();
const bmrbFile = document.getElementById('bmrb').files[0];
const bmrbText = bmrbFile ? await bmrbFile.text() : "";

const r = ppm.predict(
  pdbText,   // PDB content
  bmrbText,  // experimental shifts (NMR-STAR) or ""
  "ann",     // model: "ann" | "linear" | "ppm"
  0,         // begin: first model, 0-based
  0,         // stop: last model, 0 = last one
  true,      // dihe
  true,      // hbond
  true,      // ani
  true       // ring
);
```

### MD ensemble with the earlier PPM parameters, models 10 to 100, without ring-current terms

```js
const r = ppm.predict(trajPdbText, "", "ppm", 10, 100, true, true, true, false);
console.log(`used ${r.nconf} models`);
```

### Fetching a PDB from a URL

```js
const pdbText = await (await fetch('https://files.rcsb.org/download/1D3Z.pdb')).text();
const r = ppm.predictDefault(pdbText);
```

### Node.js script

```js
const fs = require('fs');
const createPPM = require('./build_wasm/ppm.js');

(async () => {
  const ppm = await createPPM({ print: () => {}, printErr: () => {} });   // quiet
  const r = ppm.predict(fs.readFileSync('protein.pdb', 'utf8'), '', 'ann', 0, 0, true, true, true, true);
  if (r.error) { console.error(r.error); process.exit(1); }
  fs.writeFileSync('bmrb_pre.dat', r.prediction);
})();
```

The text in `r.prediction` is byte-for-byte the same as the `bmrb_pre.dat` that the native
command `ppm -pdb protein.pdb -model ann` writes.

---

## 5. Output format

`result.prediction` is NMR-STAR text with two loops: the residue list, then one line per
predicted atom.

```
loop_
    _Residue_seq_code
     _Residue_label
 1 MET
 2 GLN 3 ILE 4 PHE
 ...
      stop_
loop_
    _Residue_seq_code
     _Residue_label
       1        1      MET      HB2      HB2    2.081 . 1
       2        1      MET      HB3      HB3    2.081 . 1
 ...
       6        2      GLN        N        N  121.339 . 1
 ...
      stop_
```

Columns in the atom lines: atom index, residue number (from the PDB), residue name, atom name,
atom name (repeated), predicted shift in ppm, error (`.`), ambiguity code (`1`).

---

## 6. Errors

| `error` text | Cause |
|--------------|-------|
| `No ATOM/HETATM records found in the input PDB` | Empty string, or the text is not a PDB file. A common mistake is passing the file name instead of its content. |
| `PPM failed, input is probably not a valid PDB file (...)` | A malformed PDB, for example truncated `ATOM` lines or broken columns. |
| `Unrecognized model: xyz` | `model` is not `"ann"`, `"linear"` or `"ppm"`. |
| `No atoms/coordinates found in the input PDB` | No coordinates could be read. |

A JS `TypeError`/`BindingError` (thrown, not returned) means the call itself was wrong:
the wrong number of arguments, or the wrong types (e.g. a `File` object instead of a string).

---

## 7. Tips

- **Keep the page responsive:** prediction for a typical protein takes 20 to 120 ms, but large
  ensembles can take much longer. For those, run the module in a Web Worker so the page doesn't freeze.
- **Ensembles:** every `MODEL` must list the same atoms in the same order. Reading stops at the
  first `ENDMDL` for topology; coordinates are read from all models.
- **Hydrogens:** PDBs without hydrogens work; missing hydrogens are added before prediction.
  Warnings about missing protons are printed to the console and can be ignored.
