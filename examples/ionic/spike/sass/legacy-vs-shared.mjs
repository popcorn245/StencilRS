// The three ways to compile Ionic's component sheets with sass-embedded, outside any build (n reps, interleaved):
//   legacy:  @stencil/sass's call: legacy render({data, includePaths, importer}) per sheet, 8 in flight (Stencil's maxConcurrentWorkers default)
//   oneshot: the modern top-level compileStringAsync per sheet (also a new compiler process each), 8 in flight
//   shared:  one initAsyncCompiler(), compileStringAsync with the sheet's URL, 4 in flight (config/stencil-sass.ts)
//   node spike/sass/legacy-vs-shared.mjs /tmp/sheets.txt [reps]
import { readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { pathToFileURL } from 'node:url';
import * as sass from 'sass-embedded';
const [list, repsArg = '3'] = process.argv.slice(2);
const sheets = [...new Set(readFileSync(list, 'utf8').trim().split('\n'))].filter((f) => f.includes('/components/'));
const silenceDeprecations = ['import', 'global-builtin', 'color-functions', 'if-function', 'legacy-js-api'];
const pool = async (n, fn) => { let i = 0; await Promise.all(Array.from({ length: n }, async () => { while (i < sheets.length) await fn(sheets[i++]); })); };
let importerCalls = 0;
const variants = {
  legacy: () => pool(8, (f) => new Promise((res, rej) => sass.render({ data: readFileSync(f, 'utf8'), includePaths: [dirname(f)], silenceDeprecations, importer: [(url, prev, done) => { importerCalls++; done({ file: url }); }] }, (e, r) => (e ? rej(e) : res(r))))),
  oneshot: () => pool(8, (f) => sass.compileStringAsync(readFileSync(f, 'utf8'), { url: pathToFileURL(f), silenceDeprecations })),
  shared: async () => { const c = await sass.initAsyncCompiler(); await pool(4, (f) => c.compileStringAsync(readFileSync(f, 'utf8'), { url: pathToFileURL(f), silenceDeprecations })); await c.dispose(); },
};
const t = Object.fromEntries(Object.keys(variants).map((k) => [k, []]));
for (let r = 0; r < Number(repsArg); r++) for (const [k, fn] of Object.entries(variants)) { importerCalls = 0; const s = performance.now(); await fn(); t[k].push(performance.now() - s); if (k === 'legacy' && r === 0) console.log(`legacy importer callbacks for ${sheets.length} sheets: ${importerCalls}`); }
const med = (a) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];
for (const [k, v] of Object.entries(t)) console.log(`${k.padEnd(8)} ${Math.round(med(v))} ms (${Math.round(Math.min(...v))}-${Math.round(Math.max(...v))}) for ${sheets.length} sheets`);
