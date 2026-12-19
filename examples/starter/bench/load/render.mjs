// Server-renders the stencilrs page into ../dist-load-stencilrs/index.html.
import { readFileSync, writeFileSync } from 'node:fs';
import { createRenderer } from '@popcorn245/stencilrs/runtime/server';

const render = await createRenderer(() => import('../dist-load-stencilrs-server/entry-server.js'), { lazyDefine: process.env.LAZY_DEFINE || null });
const file = new URL(`../${process.env.OUT_DIR || 'dist-load-stencilrs'}/index.html`, import.meta.url);
// The whole document in one call, as an app serves it: `compactIds: 'auto'` then writes bare ids and the positional state.
const html = await render(readFileSync(file, 'utf8').replace('<!--app-->', '<load-app></load-app>'));
writeFileSync(file, html);
console.log(`stencilrs page: ${html.length} B`);
process.exit(0);
