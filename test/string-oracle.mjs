// The happy-dom renderer's output for every page of test/string-fixtures.mjs, as JSON on stdout. A child process,
// because the DOM renderer installs window globals and one runtime instance serves one window.
//   node test/string-oracle.mjs <urls: JSON array of component module URLs>
import { createRenderer } from '../runtime-server.js';
import { PAGES } from './string-fixtures.mjs';

const urls = JSON.parse(process.argv[2]);
// The eager output: the string tests compare it with a string renderer made with `lazyDefine: null` (the default is 'wake').
const render = await createRenderer(() => Promise.all(urls.map((u) => import(u))), { lazyDefine: null });
const out = [];
for (const [, html, opts] of PAGES) out.push(await render(html, opts));
// The same pages with `compactIds: true` (a second list, after the first).
for (const [, html, opts] of PAGES) out.push(await render(html, { ...opts, compactIds: true }));
// And with `compactIds: 'ids'` (ids and state only).
for (const [, html, opts] of PAGES) out.push(await render(html, { ...opts, compactIds: 'ids' }));
// And with `compactIds: false` (every mark, the format before lists became the default), and `'lists'` (the default, spelled out).
for (const [, html, opts] of PAGES) out.push(await render(html, { ...opts, compactIds: false }));
for (const [, html, opts] of PAGES) out.push(await render(html, { ...opts, compactIds: 'lists' }));
process.stdout.write(JSON.stringify(out), () => process.exit(0));
