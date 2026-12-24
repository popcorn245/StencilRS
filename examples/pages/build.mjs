// Two builds: the browser bundle (dist/client, with the hydration chunk), then the server bundle, its string variant and the prerendered
// pages (dist/pages: routes.json, one shell per path, precompressed copies).
//   node build.mjs [outDir]
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import stencilrs from '@popcorn245/stencilrs/vite';
import { build } from 'vite';

const root = fileURLToPath(new URL('.', import.meta.url)).replace(/[\\/]$/, '');

export const buildAll = async (outDir = join(root, 'dist')) => {
  await build({
    root,
    configFile: false,
    logLevel: 'warn',
    plugins: [stencilrs({ runtime: 'stencilrs', lazyHydration: true, lazy: 'auto' })],
    build: { outDir: join(outDir, 'client'), emptyOutDir: true },
  });
  await build({
    root,
    configFile: false,
    logLevel: 'warn',
    plugins: [stencilrs({ runtime: 'stencilrs', stringRenderer: true, pages: true })],
    build: { ssr: true, outDir: join(outDir, 'server'), emptyOutDir: true, rollupOptions: { input: { 'entry-server': join(root, 'src/entry-server.ts') } } },
  });
  return { client: join(outDir, 'client'), server: join(outDir, 'server'), pages: join(outDir, 'pages') };
};

if (process.argv[1] === fileURLToPath(import.meta.url)) console.log(await buildAll(process.argv[2] ? resolve(process.argv[2]) : undefined));
