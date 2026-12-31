// The Vite plugin's `pages.prefetch` (docs/pages.md, "Prefetch"). Its own file: a build registers its pages in the process.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';

import { paramsHash } from '../pages-shared.js';
import stencilrs from '../vite.js';
import { documents, run } from './pages-prefetch-run.mjs';

test('the Vite plugin passes pages.prefetch to the prerender, and refuses another value', { timeout: 60000 }, async (t) => {
  assert.throws(() => stencilrs({ runtime: 'stencilrs', stringRenderer: true, pages: { prefetch: 'all' } }), /pages\.prefetch: true, false or 'chunks'/);
  const root = mkdtempSync(join(dirname(fileURLToPath(import.meta.url)), '.pages-prefetch-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, 'entry-server.ts'), "import './x-home';\nimport './x-next';\n");
  for (const [name, route, body] of [['x-home', '/', '<a href="/next">next</a>'], ['x-next', '/next', '<p>next</p>']]) {
    writeFileSync(join(root, `${name}.tsx`), `import { Component, h } from '@stencil/core';\nimport { Page } from '@popcorn245/stencilrs/page';\n@Page({ route: '${route}' })\n@Component({ tag: '${name}' }) export class ${name.replace('-', '_')} { render() { return ${body}; } }`);
  }
  await build({ root, configFile: false, logLevel: 'silent', plugins: [stencilrs({ runtime: 'stencilrs', stringRenderer: true, pages: { prefetch: true } })], build: { ssr: true, outDir: join(root, 'dist/server'), rollupOptions: { input: { 'entry-server': join(root, 'entry-server.ts') } } } });
  const html = readFileSync(join(root, 'dist/pages/index', `${paramsHash({})}.html`), 'utf8');
  assert.deepEqual(documents(run(html)), ['/next']);
});
