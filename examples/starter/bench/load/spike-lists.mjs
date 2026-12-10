// Spike (docs/spike-html-weight.md, section 4): the 500-card page rendered three ways (default, compactIds: 'ids', compactIds: true) into
// ../dist-load-v-<variant>/ (the client bundle is shared), with raw, gzip and brotli sizes of the body.
//   node bench/load/spike-lists.mjs
import { cpSync, readFileSync, writeFileSync } from 'node:fs';
import { brotliCompressSync, constants, gzipSync } from 'node:zlib';
import { createStringRenderer } from '@popcorn245/stencilrs/runtime/string';

const bench = new URL('..', import.meta.url);
const render = await createStringRenderer(() => import('../dist-load-stencilrs-server/string/entry-server.js'));
const shell = readFileSync(new URL('dist-load-stencilrs/index.html', bench), 'utf8');
const rows = [];
for (const [name, opt] of [['default', false], ['ids', 'ids'], ['lists', true], ['listsonly', 'lists']]) {
  const body = await render('<load-app></load-app>', { compactIds: opt });
  const dir = new URL(`dist-load-v-${name}/`, bench);
  cpSync(new URL('dist-load-stencilrs/', bench), dir, { recursive: true });
  writeFileSync(new URL('index.html', dir), shell.replace('<!--app-->', body));
  const buf = Buffer.from(body);
  rows.push({ variant: name, raw: buf.length, gzip: gzipSync(buf, { level: 9 }).length, brotli: brotliCompressSync(buf, { params: { [constants.BROTLI_PARAM_QUALITY]: 11, [constants.BROTLI_PARAM_LGWIN]: 22, [constants.BROTLI_PARAM_SIZE_HINT]: buf.length } }).length });
}
console.table(rows);
