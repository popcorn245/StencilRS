// Bytes allocated per render.sync of the 500-card page: the heap growth over 60 renders with the young generation too large
// to scavenge, so it is the allocation (strings included) and not the live set.
//   node --min-semi-space-size=1024 --max-semi-space-size=1024 spike/compare/alloc.mjs [ref]   (no ref: this tree)
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const ref = process.argv[2];
const entry = join(root, 'examples/starter/bench/dist-load-stencilrs-server/string/entry-server.js');
let rt = join(root, 'runtime-string.js'), e = entry;
if (ref) {
  const dir = mkdtempSync(join(tmpdir(), 'rs-base-'));
  for (const f of ['runtime-string.js', 'nonce.js', 'compact-ids.js', 'runtime-string-dom.js']) writeFileSync(join(dir, f), execFileSync('git', ['show', `${ref}:${f}`], { cwd: root, maxBuffer: 1 << 26 }));
  writeFileSync(join(dir, 'entry-server.js'), readFileSync(entry, 'utf8').replace('"@popcorn245/stencilrs/runtime/string"', JSON.stringify(join(dir, 'runtime-string.js'))));
  rt = join(dir, 'runtime-string.js');
  e = join(dir, 'entry-server.js');
}
const render = await (await import(pathToFileURL(rt))).createStringRenderer(() => import(pathToFileURL(e)));
const P = '<load-app></load-app>';
for (let i = 0; i < 30; i++) render.sync(P);
globalThis.gc?.();
const N = 60;
const keep = [];
const a = process.memoryUsage().heapUsed;
for (let i = 0; i < N; i++) { const h = render.sync(P); h.charCodeAt(h.length >> 1); keep.push(h.length); }
const b = process.memoryUsage().heapUsed;
console.log(`${ref ?? 'this tree'}: ${((b - a) / N / 1e6).toFixed(2)} MB allocated per render (heapUsed delta; a negative number means a scavenge ran)`);
