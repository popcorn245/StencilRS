// The @Page app (pages/) in the modes bench-pages.mjs compares, each into dist-pages/<mode>/ (client/: the browser build, pages/: the prerendered pages):
//   node scripts/build-pages.mjs [single] [lazy] [page-aware]     (default: all)
//   single      one bundle: every component in ionic.js
//   lazy        `lazy: true`: one module per tag and a loader as ionic.js
//   page-aware  `lazy: 'auto'`: chunks planned from the page graph of the @Page components (no usage file), modulepreload links in the shells
import { execFileSync } from 'node:child_process';
import { existsSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import stencilrs from '@popcorn245/stencilrs/vite';
import { root } from './paths.mjs';

export const MODES = { single: {}, lazy: { IONIC_LAZY: '1' }, 'page-aware': { IONIC_LAZY: '1', IONIC_LAZY_AUTO: '1' } };

// The server build runs a second Vite build from inside the plugin (the string variant), with the Vite the plugin resolves. With the plugin linked from
// the repository root that can be another installed copy than this folder's, and plugins given to one copy fail in the other ("Cannot redefine property: order"):
// so the server build is started with the plugin's Vite.
const plugin = fileURLToPath(import.meta.resolve('@popcorn245/stencilrs/vite'));
const vitePackage = createRequire(plugin).resolve('vite/package.json');
const { build } = await import(pathToFileURL(join(dirname(vitePackage), 'dist/node/index.js')).href);

export async function buildPages(mode) {
  const out = join(root, 'dist-pages', mode);
  const client = join(out, 'client');
  rmSync(out, { recursive: true, force: true });
  // The browser build is the harness's own (vite.config.ts) on the stencilrs runtime, with the page components added to the entry.
  execFileSync(process.execPath, [join(root, 'node_modules/vite/bin/vite.js'), 'build', '--config', join(root, 'vite.config.ts'), '--logLevel', 'warn'], {
    cwd: root,
    stdio: 'inherit',
    env: { ...process.env, ...MODES[mode], IONIC_RUNTIME: 'stencilrs', IONIC_PAGES: '1', IONIC_OUT_DIR: client },
  });
  const src = join(root, 'migrated/src');
  await build({
    root: join(root, 'pages'),
    configFile: false,
    logLevel: 'warn',
    resolve: { alias: [{ find: /^@utils\//, replacement: `${join(src, 'utils')}/` }, { find: /^@global\//, replacement: `${join(src, 'global')}/` }, { find: /^src\//, replacement: `${src}/` }] },
    plugins: [stencilrs({ runtime: 'stencilrs', stringRenderer: true, pages: { template: join(root, 'pages/index.html'), out: join(out, 'pages') } })],
    build: { ssr: true, outDir: join(out, 'server'), emptyOutDir: true, rollupOptions: { input: { 'entry-server': join(root, 'pages/entry-server.ts') } } },
  });
  return out;
}

if (!existsSync(join(root, 'migrated/stencil.config.ts'))) {
  console.error('migrated/ is missing: run `npm run fetch && npm run migrate` first');
  process.exit(1);
}
const modes = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(MODES);
for (const mode of modes) {
  if (!MODES[mode]) {
    console.error(`unknown mode ${mode} (${Object.keys(MODES).join(', ')})`);
    process.exit(2);
  }
  console.log(`${mode} -> ${await buildPages(mode)}`);
}
