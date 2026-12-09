// Experiment: within one compilation, @import each shared partial (files matching --shared, default /themes/) only once.
// Sass @import does not dedupe: an Ionic component sheet evaluates the theme globals 14 times (median). A custom
// importer resolves every load itself; the second and later load of a shared file gets a distinct canonical URL whose
// contents are empty. Compares output (byte-equal) and time against the builtin file importer.
//   node spike/sass/dedupe.mjs /tmp/sheets.txt [reps] [limit]
import { readFileSync, existsSync, statSync } from 'node:fs';
import { dirname, basename, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const [listFile, repsArg = '5', limitArg = '4'] = process.argv.slice(2);
const reps = Number(repsArg), limit = Number(limitArg);
const sheets = readFileSync(listFile, 'utf8').trim().split('\n');
const shared = /\/themes\//;
const silenceDeprecations = ['import', 'global-builtin', 'color-functions', 'if-function'];
const optsFor = (f) => ({ style: f.includes('/src/css/') ? 'compressed' : 'expanded', silenceDeprecations });
const med = (a) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];
const fmt = (a) => `${Math.round(med(a))} ms (${Math.round(Math.min(...a))}-${Math.round(Math.max(...a))})`;
const runPool = async (items, n, fn) => {
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (i < items.length) { const k = i++; await fn(items[k], k); } }));
};

// Resolution like Sass' filesystem importer for @import: x.scss, _x.scss, x.import.scss, x/index.scss, x.css.
const isFile = (p) => { try { return statSync(p).isFile(); } catch { return false; } };
const resolvePath = (p) => {
  const ext = p.endsWith('.scss') || p.endsWith('.sass') || p.endsWith('.css');
  const cands = ext ? [p, join(dirname(p), '_' + basename(p))] : [p + '.scss', join(dirname(p), '_' + basename(p) + '.scss'), p + '.sass', join(dirname(p), '_' + basename(p) + '.sass'), p + '.css', join(p, 'index.scss'), join(p, '_index.scss')];
  return cands.find(isFile) ?? null;
};
const contentsCache = new Map();
const read = (p) => { let c = contentsCache.get(p); if (c === undefined) contentsCache.set(p, (c = readFileSync(p, 'utf8'))); return c; };

const makeImporter = () => {
  // A file @imported into a scope that already has it is emptied. A scope is the entry or a module loaded with @use /
  // @forward (its own namespace): the scope of a load is its parent's, unless it is not an @import.
  const seen = new Set(); // scope + path
  const scopeOf = new Map(); // canonical href -> scope id
  let n = 0;
  return {
    stats: () => n,
    canonicalize(url, ctx) {
      if (!url.startsWith('file:')) return null;
      const p = resolvePath(fileURLToPath(url.split('?')[0]));
      if (!p) return null;
      const href = pathToFileURL(p).href + `?n=${++n}`; // unique: Sass then calls `load` for every import, in order
      // Sass resolves relative URLs before calling us, so there is no containing URL: only @import loads (one shared
      // global scope) are deduplicated; a @use / @forward load is its own module and always gets the file.
      scopeOf.set(href, ctx?.fromImport ? 'import' : href);
      return new URL(href);
    },
    load(canonical) {
      const p = fileURLToPath(canonical.href.split('?')[0]);
      const syntax = p.endsWith('.sass') ? 'indented' : p.endsWith('.css') ? 'css' : 'scss';
      if (shared.test(p)) {
        const key = scopeOf.get(canonical.href) + '\0' + p;
        if (seen.has(key)) return { contents: '', syntax };
        seen.add(key);
      }
      return { contents: read(p), syntax };
    },
  };
};

const sass = await import('sass-embedded');
const c = await sass.initAsyncCompiler();
const builtin = (f) => c.compileAsync(f, optsFor(f));
const deduped = (f) => {
  const imp = makeImporter();
  // The entry goes through the importer too, so relative @imports from it reach `canonicalize`.
  const url = imp.canonicalize(pathToFileURL(f).href);
  return c.compileStringAsync(read(f), { ...optsFor(f), url, importer: imp });
};

// Correctness: every sheet, both ways.
const base = [], dd = [];
await runPool(sheets, limit, async (f, k) => { base[k] = (await builtin(f)).css; });
await runPool(sheets, limit, async (f, k) => { dd[k] = (await deduped(f)).css; });
const diff = sheets.filter((_, k) => base[k] !== dd[k]);
console.log(`byte-equal: ${sheets.length - diff.length}/${sheets.length}`);
for (const f of diff.slice(0, 10)) console.log('  differs:', f.split('/src/')[1]);

const tb = [], td = [];
for (let r = 0; r < reps; r++) {
  let t = performance.now();
  await runPool(sheets, limit, builtin);
  tb.push(performance.now() - t);
  t = performance.now();
  await runPool(sheets, limit, deduped);
  td.push(performance.now() - t);
}
console.log(`${limit} in flight, all ${sheets.length} sheets: builtin ${fmt(tb)} | dedupe importer ${fmt(td)}`);
await c.dispose();
