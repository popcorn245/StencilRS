// The three builds the Express benchmark and its tests need, from the same components (src/):
//
//   node build.mjs [outDir]
//
//   <outDir>/hydrate/index.js          the hydrate app of Stencil's runtime (`buildHydrate`, `@popcorn245/stencilrs/ssr`): what `stencilEngine` rendered with before
//   <outDir>/server/entry-server.js    the SSR build of the stencilrs runtime, and <outDir>/server/string/entry-server.js, its string variant (`stringRenderer: true`)
//   <outDir>/client/main.js            the stencilrs runtime's client bundle: it hydrates (and resumes) what the string renderer wrote
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { buildHydrate } from '@popcorn245/stencilrs/ssr';
import stencilrs from '@popcorn245/stencilrs/vite';
import { build } from 'vite';

const root = fileURLToPath(new URL('.', import.meta.url)).replace(/[\\/]$/, '');

export const buildAll = async (outDir = join(root, 'dist'), { client = true, hydrate = true } = {}) => {
  const files = {};
  if (hydrate) files.hydrate = (await buildHydrate({ root, outDir: join(outDir, 'hydrate'), namespace: 'bx' })).file;
  await build({
    root,
    configFile: false,
    logLevel: 'warn',
    plugins: [stencilrs({ runtime: 'stencilrs', stringRenderer: true })],
    build: { ssr: true, outDir: join(outDir, 'server'), emptyOutDir: true, rollupOptions: { input: { 'entry-server': join(root, 'src/entry-server.ts') } } },
  });
  files.server = join(outDir, 'server/entry-server.js');
  if (client) {
    await build({
      root,
      configFile: false,
      logLevel: 'warn',
      plugins: [stencilrs({ runtime: 'stencilrs' })],
      build: { outDir: join(outDir, 'client'), emptyOutDir: true, lib: { entry: join(root, 'src/main.ts'), formats: ['es'], fileName: 'main' } },
    });
    files.client = join(outDir, 'client/main.js');
  }
  return files;
};

if (process.argv[1] === fileURLToPath(import.meta.url)) console.log(await buildAll(process.argv[2] ? resolve(process.argv[2]) : undefined));
