// Sass compile throughput on Ionic's 182 sheets, sass-embedded, outside Vite.
//   node spike/sass/warm-par.mjs /tmp/sheets.txt <experiment> [reps]
// experiments:
//   conc     one compiler process; in-flight limit 1, 2, 4, 8, 16, all; 3 passes per process (pass 1 = fresh process)
//   procs    K compiler processes (1, 2, 4), sheets dealt round-robin, 4 in flight per process
//   prelude  per component sheet, a stub that only @imports the theme globals the sheet uses, vs the full sheet
//   sync     the `sass` (dart2js) package, compile() one at a time, in-process
import { readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { createRequire } from 'node:module';

const [listFile, exp = 'conc', repsArg = '3'] = process.argv.slice(2);
const reps = Number(repsArg);
const sheets = readFileSync(listFile, 'utf8').trim().split('\n');
const require = createRequire(import.meta.url);
const silenceDeprecations = ['import', 'global-builtin', 'color-functions', 'if-function'];
const optsFor = (f) => ({ style: f.includes('/src/css/') ? 'compressed' : 'expanded', silenceDeprecations });
const med = (a) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];
const fmt = (a) => `${Math.round(med(a))} ms (${Math.round(Math.min(...a))}-${Math.round(Math.max(...a))})`;

const runPool = async (items, limit, fn) => {
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) await fn(items[i++]);
  }));
};

const embedded = await import('sass-embedded');

if (exp === 'conc') {
  for (const limit of [1, 2, 4, 8, 16, sheets.length]) {
    const start = [], passes = [[], [], []];
    for (let r = 0; r < reps; r++) {
      let t = performance.now();
      const c = await embedded.initAsyncCompiler();
      start.push(performance.now() - t);
      for (let p = 0; p < 3; p++) {
        t = performance.now();
        await runPool(sheets, limit, (f) => c.compileAsync(f, optsFor(f)));
        passes[p].push(performance.now() - t);
      }
      await c.dispose();
    }
    console.log(`conc ${String(limit).padStart(3)}: spawn ${fmt(start)} | pass1 ${fmt(passes[0])} | pass2 ${fmt(passes[1])} | pass3 ${fmt(passes[2])}`);
  }
} else if (exp === 'procs') {
  for (const k of [1, 2, 4]) for (const per of [2, 4]) {
    const cold = [], warm = [];
    for (let r = 0; r < reps; r++) {
      let t = performance.now();
      const cs = await Promise.all(Array.from({ length: k }, () => embedded.initAsyncCompiler()));
      const buckets = cs.map(() => []);
      sheets.forEach((f, i) => buckets[i % k].push(f));
      const pass = () => Promise.all(cs.map((c, j) => runPool(buckets[j], per, (f) => c.compileAsync(f, optsFor(f)))));
      await pass();
      cold.push(performance.now() - t);
      t = performance.now();
      await pass();
      warm.push(performance.now() - t);
      await Promise.all(cs.map((c) => c.dispose()));
    }
    console.log(`procs ${k} x ${per} in flight: cold (incl. spawn) ${fmt(cold)} | warm pass ${fmt(warm)}`);
  }
} else if (exp === 'prelude') {
  // The stub: every @import line of the sheet whose target lives under themes/ (the shared globals), nothing else.
  const comp = sheets.filter((f) => f.includes('/components/'));
  const c = await embedded.initAsyncCompiler();
  await runPool(sheets, 4, (f) => c.compileAsync(f, optsFor(f))); // warm-up
  const full = [], stub = [], stubOnly = [], one = [];
  const stubs = comp.map((f) => {
    // Follow the sheet's local imports one level to find the theme import (most sheets reach it via ./<name>.scss).
    const seen = new Set();
    const themeImports = new Set();
    const visit = (file, depth) => {
      if (seen.has(file) || depth > 4) return;
      seen.add(file);
      let src;
      try { src = readFileSync(file, 'utf8'); } catch { return; }
      for (const m of src.matchAll(/@import\s+["']([^"']+)["']/g)) {
        const spec = m[1];
        const abs = join(dirname(file), spec);
        if (abs.includes('/themes/')) themeImports.add(abs);
        else for (const cand of [abs + '.scss', join(dirname(abs), '_' + abs.split('/').pop() + '.scss')]) visit(cand, depth + 1);
      }
    };
    visit(f, 0);
    return { f, src: [...themeImports].map((p) => `@import "${relative(dirname(f), p)}";`).join('\n') + '\n' };
  });
  for (let r = 0; r < reps; r++) {
    let t = performance.now();
    await runPool(comp, 4, (f) => c.compileAsync(f, optsFor(f)));
    full.push(performance.now() - t);
    t = performance.now();
    await runPool(stubs, 4, (s) => c.compileStringAsync(s.src, { ...optsFor(s.f), url: new URL('file://' + s.f) }));
    stub.push(performance.now() - t);
    t = performance.now();
    for (const f of comp.slice(0, 40)) await c.compileAsync(f, optsFor(f));
    one.push((performance.now() - t) / 40);
    t = performance.now();
    for (const s of stubs.slice(0, 40)) await c.compileStringAsync(s.src, { ...optsFor(s.f), url: new URL('file://' + s.f) });
    stubOnly.push((performance.now() - t) / 40);
  }
  await c.dispose();
  const noTheme = stubs.filter((s) => !s.src.trim()).length;
  console.log(`component sheets: ${comp.length} (${noTheme} reach no theme import)`);
  console.log(`full sheets, 4 in flight:        ${fmt(full)}`);
  console.log(`theme-imports-only stubs, 4 i.f.: ${fmt(stub)}`);
  console.log(`serial, per sheet: full ${one.map((x) => x.toFixed(1)).join('/')} ms, stub ${stubOnly.map((x) => x.toFixed(1)).join('/')} ms`);
} else if (exp === 'sync') {
  const sass = require('sass');
  const all = [];
  for (let r = 0; r < reps; r++) {
    const t = performance.now();
    for (const f of sheets) sass.compile(f, optsFor(f));
    all.push(performance.now() - t);
  }
  console.log(`sass (dart2js) serial in-process: ${fmt(all)}`);
}
