// How many times each compile @imports a file under themes/ (Sass @import does not dedupe).
//   node spike/sass/count-imports.mjs /tmp/sheets.txt
import { readFileSync, existsSync } from 'node:fs';
import { dirname, join, basename } from 'node:path';

const sheets = readFileSync(process.argv[2], 'utf8').trim().split('\n');
const resolveImport = (from, spec) => {
  const abs = join(dirname(from), spec);
  for (const c of [abs + '.scss', join(dirname(abs), '_' + basename(abs) + '.scss'), abs, join(abs, 'index.scss')]) if (existsSync(c)) return c;
  return null;
};
const rows = [];
for (const f of sheets) {
  let total = 0, theme = 0;
  const walk = (file) => {
    total++;
    if (file.includes('/themes/')) theme++;
    const src = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    for (const m of src.matchAll(/@import\s+([^;]+);/g))
      for (const part of m[1].split(',')) {
        const spec = part.trim().replace(/^["']|["']$/g, '');
        if (/^(url\(|https?:)|\.css$/.test(spec)) continue;
        const r = resolveImport(file, spec);
        if (r) walk(r);
      }
  };
  walk(f);
  rows.push({ f, total, theme });
}
const sum = (k) => rows.reduce((a, r) => a + r[k], 0);
const sorted = [...rows].sort((a, b) => b.theme - a.theme);
console.log(`sheets ${rows.length}, file loads ${sum('total')}, of them themes/ ${sum('theme')} (unique theme files: 10)`);
console.log('theme loads per sheet, median', sorted[Math.floor(rows.length / 2)].theme, 'max', sorted[0].theme, sorted[0].f.split('/src/')[1]);
const hist = {};
for (const r of rows) hist[r.theme] = (hist[r.theme] ?? 0) + 1;
console.log('histogram theme loads -> sheets', hist);
