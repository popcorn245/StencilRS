// Spike (docs/spike-html-weight.md, section 4): the 500-card page rendered three ways (false, 'ids', true, 'lists', and the 'auto' default for a fragment and for a document) into
// ../dist-load-v-<variant>/ (the client bundle is shared), with raw, gzip and brotli sizes of the body.
//   node bench/load/spike-lists.mjs        (LAZY_DEFINE=null: no lazy define, what spike-check.mjs expects; sizes in the docs are with the default 'wake')
import { cpSync, readFileSync, writeFileSync } from 'node:fs';
import { brotliCompressSync, constants, gzipSync } from 'node:zlib';
import { createRenderer } from '@popcorn245/stencilrs/runtime/server';

const bench = new URL('..', import.meta.url);
// The hybrid renderer: a fragment is rendered by the string renderer, a complete document by happy-dom (the string renderer does not take a document).
const render = await createRenderer(new URL('../dist-load-stencilrs-server/entry-server.js', import.meta.url), { renderer: 'string', lazyDefine: process.env.LAZY_DEFINE === 'null' ? null : process.env.LAZY_DEFINE || undefined });
const shell = readFileSync(new URL('dist-load-stencilrs/index.html', bench), 'utf8');
const rows = [];
// 'autofragment' and 'autodocument' pass no compactIds: the default ('auto') decides from the markup (a fragment keeps 'lists', a complete document gets bare ids).
const DOC = '<!doctype html><html><head></head><body><load-app></load-app></body></html>';
for (const [name, opt, input] of [['default', false], ['ids', 'ids'], ['lists', true], ['listsonly', 'lists'], ['autofragment', undefined], ['autodocument', undefined, DOC]]) {
  const body = await render(input ?? '<load-app></load-app>', opt === undefined ? {} : { compactIds: opt });
  const dir = new URL(`dist-load-v-${name}/`, bench);
  cpSync(new URL('dist-load-stencilrs/', bench), dir, { recursive: true });
  writeFileSync(new URL('index.html', dir), shell.replace('<!--app-->', body));
  const buf = Buffer.from(body);
  rows.push({ variant: name, raw: buf.length, gzip: gzipSync(buf, { level: 9 }).length, brotli: brotliCompressSync(buf, { params: { [constants.BROTLI_PARAM_QUALITY]: 11, [constants.BROTLI_PARAM_LGWIN]: 22, [constants.BROTLI_PARAM_SIZE_HINT]: buf.length } }).length });
}
console.table(rows);
