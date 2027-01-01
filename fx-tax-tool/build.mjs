// Bundles the app, its libraries and the OCR engine into one offline HTML file.
import { build } from 'esbuild';
import { readFileSync, writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
const nm = (p) => new URL(`./node_modules/${p}`, import.meta.url);
const out = await build({ entryPoints: ['src/app.js'], bundle: true, minify: true, write: false, format: 'iife', platform: 'browser', target: 'chrome110', legalComments: 'inline', define: { 'import.meta.url': '""' }, external: ['canvg', 'html2canvas', 'dompurify'], logLevel: 'error' });
const js = out.outputFiles[0].text.replace(/<\/script/gi, '<\\/script').replace(/<!--/g, '<\\!--');
const gz = (p) => gzipSync(readFileSync(nm(p)), { level: 9 }).toString('base64');
const parts = { WORKER: gz('tesseract.js/dist/worker.min.js'), CORE: gz('tesseract.js-core/tesseract-core-simd-lstm.wasm.js'), LANG: readFileSync(nm('@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz')).toString('base64'), APP: js };
const html = readFileSync('src/template.html', 'utf8').replace(/%%(\w+)%%/g, (_, k) => parts[k]);
writeFileSync('fx-tax-analyser.html', html);
console.log(`fx-tax-analyser.html ${(html.length / 1048576).toFixed(1)} MB`);
