// The happy-dom renderer's output for every page of test/ssr-compiled-fixtures.mjs, as JSON on stdout (a child process: it installs window globals).
//   node test/ssr-compiled-oracle.mjs <urls: JSON array of component module URLs>
import { createRenderer } from '../runtime-server.js';
import { PAGES } from './ssr-compiled-fixtures.mjs';

const render = await createRenderer(() => Promise.all(JSON.parse(process.argv[2]).map((u) => import(u))), { lazyDefine: null });
const out = [];
for (const compactIds of [undefined, true, 'ids', false, 'lists']) for (const [, html] of PAGES) out.push(await render(html, { compactIds }));
process.stdout.write(JSON.stringify(out), () => process.exit(0));
