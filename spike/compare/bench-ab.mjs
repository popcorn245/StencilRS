// A/B of the string renderer on the 500-card page, interleaved in one process (the order rotates), against the
// copy of runtime-string.js at a git ref, and (when `npm install` was run in this folder and build-solid.mjs) Lit and Solid.
// Every result is flattened (a string built by concatenation is a rope until something reads it) and the clock is
// wall time, so on a shared box compare ratios and the p25/min columns, not the absolutes.
//   node spike/compare/bench-ab.mjs [n=300] [baseRef=github/next]
import { execFileSync } from 'node:child_process';
import { mkdtempSync, copyFileSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { gzipSync } from 'node:zlib';

const root = fileURLToPath(new URL('../../', import.meta.url));
const N = Number(process.argv[2] ?? 300);
const ref = process.argv[3] ?? 'github/next';
const entry = join(root, 'examples/starter/bench/dist-load-stencilrs-server/string/entry-server.js');
const here = join(root, 'runtime-string.js');

// The baseline: its runtime-string.js (and what it imports) from the ref, and the same server bundle pointed at it.
const dir = mkdtempSync(join(tmpdir(), 'rs-base-'));
for (const f of ['runtime-string.js', 'nonce.js', 'compact-ids.js', 'runtime-string-dom.js', 'hydrate-chunk.js']) writeFileSync(join(dir, f), execFileSync('git', ['show', `${ref}:${f}`], { cwd: root, maxBuffer: 1 << 26 }));
writeFileSync(join(dir, 'entry-server.js'), readFileSync(entry, 'utf8').replace('"@popcorn245/stencilrs/runtime/string"', JSON.stringify(pathToFileURL(join(dir, 'runtime-string.js')).href)));

const mk = async (rt, e) => (await import(pathToFileURL(rt))).createStringRenderer(() => import(pathToFileURL(e)));
const before = await mk(join(dir, 'runtime-string.js'), join(dir, 'entry-server.js'));
const after = await mk(here, entry);
const P = '<load-app></load-app>';
const R = {
  [`stencilrs string, ${ref} (render)`]: () => before(P),
  'stencilrs string, this tree (render)': () => after(P),
  [`stencilrs string, ${ref} (render.sync)`]: async () => before.sync(P),
  'stencilrs string, this tree (render.sync)': async () => after.sync(P),
};
if (existsSync(join(root, 'spike/compare/dist/solid-page.mjs')) && existsSync(join(root, 'spike/compare/node_modules'))) {
  const { renderLit, renderLitTemplates } = await import('./lit-page.mjs');
  const { renderSolid } = await import('./dist/solid-page.mjs');
  R['Lit SSR (element per card)'] = async () => renderLit();
  R['Lit SSR (templates only)'] = async () => renderLitTemplates();
  R['solid-js renderToString'] = async () => renderSolid();
}
const names = Object.keys(R);
const t = Object.fromEntries(names.map((n) => [n, []]));
const html = {};
const flat = async (n) => {
  const h = String(await R[n]());
  h.charCodeAt(h.length >> 1);
  return h;
};
for (const n of names) for (let i = 0; i < 20; i++) html[n] = await flat(n);
for (let i = 0; i < N; i++)
  for (let k = 0; k < names.length; k++) {
    const n = names[(i + k) % names.length];
    const s = performance.now();
    html[n] = await flat(n);
    t[n].push(performance.now() - s);
  }
const q = (x, p) => [...x].sort((a, b) => a - b)[Math.floor(x.length * p)];
console.log(`n=${N}; stencilrs HTML identical to ${ref}: ${html[names[0]] === html[names[1]]}`);
console.log('| renderer | median ms | p25 ms | min ms | HTML bytes | gzip bytes |\n|---|---:|---:|---:|---:|---:|');
for (const n of names) console.log(`| ${n} | ${q(t[n], 0.5).toFixed(2)} | ${q(t[n], 0.25).toFixed(2)} | ${q(t[n], 0).toFixed(2)} | ${Buffer.byteLength(html[n])} | ${gzipSync(html[n]).length} |`);
const [a, b] = [names[2], names[3]];
console.log(`render.sync ratio (this tree / ${ref}): median ${(q(t[b], 0.5) / q(t[a], 0.5)).toFixed(3)}, p25 ${(q(t[b], 0.25) / q(t[a], 0.25)).toFixed(3)}, min ${(q(t[b], 0) / q(t[a], 0)).toFixed(3)}`);
process.exit(0);
