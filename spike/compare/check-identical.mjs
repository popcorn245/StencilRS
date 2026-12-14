// Byte-identity of the string renderer against a git ref: every fixture page of test/string-fixtures.mjs and the 500-card
// bench page, rendered by the copy of runtime-string.js at the ref and by this tree, in one process each, over
// compactIds false/'lists'/'ids'/true/'auto', document and fragment input, resumable false/true, nonce, lazyDefine
// null/default. A page that falls back must fall back for the same reason in both.
//   node spike/compare/check-identical.mjs [baseRef=github/next]
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { PAGES, writeBundle } from '../../test/string-fixtures.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const ref = process.argv[2] ?? 'github/next';
const dir = mkdtempSync(join(tmpdir(), 'rs-base-'));
for (const f of ['runtime-string.js', 'nonce.js', 'compact-ids.js', 'runtime-string-dom.js', 'hydrate-chunk.js']) writeFileSync(join(dir, f), execFileSync('git', ['show', `${ref}:${f}`], { cwd: root, maxBuffer: 1 << 26 }));
const baseUrl = pathToFileURL(join(dir, 'runtime-string.js')).href;
const thisUrl = pathToFileURL(join(root, 'runtime-string.js')).href;
const benchEntry = join(root, 'examples/starter/bench/dist-load-stencilrs-server/string/entry-server.js');
writeFileSync(join(dir, 'entry-server.js'), readFileSync(benchEntry, 'utf8').replace('"@popcorn245/stencilrs/runtime/string"', JSON.stringify(pathToFileURL(join(dir, 'runtime-string.js')).href)));

const make = async (runtimeUrl, bench, rtOpts) => {
  const { createStringRenderer } = await import(runtimeUrl);
  const load = bench ? () => import(pathToFileURL(bench)) : writeBundle(runtimeUrl).load;
  return createStringRenderer(load, rtOpts);
};
const one = async (render, html, opts) => {
  try {
    return await render(html, opts);
  } catch (e) {
    return `FALLBACK ${e.name}: ${e.message}`;
  }
};
// Text and a comment around the page's markup: what a document's body gives the single pass besides elements.
const pad = (body) => `\n  ${body}\n  <!-- end --> & tail\n`;
const doc = (body) => `<!doctype html><html><head><title>t</title></head><body>${body}</body></html>`;
let n = 0, bad = 0, skipped = 0;
const check = async (label, a, b, html, opts) => {
  const [x, y] = [await one(a, html, opts), await one(b, html, opts)];
  // A page whose components count in a global that both renderers share depends on the history of renders: skip it.
  if (x !== (await one(a, html, opts)) || y !== (await one(b, html, opts))) return void skipped++;
  n++;
  if (x !== y) {
    bad++;
    if (bad < 6) console.log(`DIFF ${label} ${JSON.stringify(opts)}: ${x.length} vs ${y.length} chars`);
  }
};
const modes = [false, 'lists', 'ids', true, 'auto'];
const optsList = [];
for (const compactIds of modes) for (const resumable of [true, false]) for (const nonce of [undefined, 'abc']) optsList.push({ compactIds, resumable, nonce });
for (const lazyDefine of [null, undefined]) {
  const [a, b] = [await make(baseUrl, null, { lazyDefine }), await make(thisUrl, null, { lazyDefine })];
  for (const [name, html, popts] of PAGES) {
    for (const o of optsList) {
      for (const [shape, h] of [['fragment', html], ['document', doc(html)], ['padded', pad(html)]]) await check(`${name} (${shape}, lazyDefine ${lazyDefine})`, a, b, h, { ...popts, ...o });
    }
    await check(`${name} (defaults)`, a, b, html, popts);
  }
  const [ba, bb] = [await make(baseUrl, join(dir, 'entry-server.js'), { lazyDefine }), await make(thisUrl, benchEntry, { lazyDefine })];
  for (const o of optsList) for (const h of ['<load-app></load-app>', doc('<load-app></load-app>'), pad('<load-app></load-app>')]) await check(`bench page (lazyDefine ${lazyDefine})`, ba, bb, h, o);
  await check('bench page (defaults)', ba, bb, '<load-app></load-app>', {});
  // render.sync too
  for (const o of optsList) if (ba.sync('<load-app></load-app>', o) !== bb.sync('<load-app></load-app>', o)) (bad++, console.log('DIFF bench sync', o));
}
console.log(`${n} renders compared (${skipped} history-dependent skipped) against ${ref}: ${bad ? `${bad} DIFFER` : 'all byte-identical'}`);
process.exit(bad ? 1 : 0);
