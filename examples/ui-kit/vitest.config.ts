// The ui-kit specs on real compiled components.
//   COMPILER=stencilrs (default): @popcorn245/stencilrs/vite, falling back per file to Stencil
//   COMPILER=stencil:             @stencil/unplugin alone (Stencil v5's transpileSync), the baseline
//   COMPILER=runtime:             stencilrs with the experimental stencilrs runtime (no Stencil runtime)
//
// Spec files share a worker's jsdom and loaded components (`isolate: false`); a file that replaces a module or a global gets its own.
// SPECS=isolated: every file its own, Vitest's default, about 3 times slower here.
import { globSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import stencilrs from '@popcorn245/stencilrs/vite';
import { stencilVite } from '@stencil/unplugin';
import { defineConfig } from 'vitest/config';

import { usedComponents } from './harness/used-components.ts';

const compiler = process.env.COMPILER === 'stencil' ? 'stencil' : process.env.COMPILER === 'runtime' ? 'runtime' : 'stencilrs';
const vendor = (p: string) => fileURLToPath(new URL(`./vendor/${p}/index.ts`, import.meta.url));

export const include = ['src/**/*.spec.ts', 'src/**/*.spec.tsx'];
const root = fileURLToPath(new URL('.', import.meta.url));
const ownWorker = globSync(include, { cwd: root })
  .filter((f) => /\bvi\.(mock|doMock|stubGlobal)\(/.test(readFileSync(new URL(f, import.meta.url), 'utf8')))
  .map((f) => f.replaceAll('\\', '/'));
const projects = [
  { extends: true as const, test: { name: 'shared', isolate: false, include, exclude: ownWorker } },
  { extends: true as const, test: { name: 'isolated', include: ownWorker } },
];

export default defineConfig({
  plugins: [usedComponents(root), ...(compiler === 'stencil' ? [stencilVite()] : [stencilrs({ verbose: true, ...(compiler === 'runtime' ? { runtime: 'stencilrs' } : {}) })])],
  resolve: {
    alias: {
      '@popcorn245/cards-core': vendor('cards-core'),
      '@popcorn245/floorplan-core': vendor('floorplan-core'),
    },
  },
  test: {
    environment: 'jsdom',
    setupFiles: ['./vitest.setup.ts'],
    globals: true,
    // A project adds to these options, `include` too: it is here only when there are no projects.
    ...(process.env.SPECS === 'isolated' ? { include } : { projects }),
    // One JSON report per compiler, for compare.mjs.
    reporters: ['default', ['json', { outputFile: `results/${compiler}.json` }]],
    // Fake timers leave requestAnimationFrame real: Stencil renders on animation frames, so
    // components keep rendering while a spec's setTimeout / setInterval / Date are frozen.
    fakeTimers: { toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] },
    // Some specs leave timers or open handles behind; keep runs bounded.
    testTimeout: 10_000,
  },
});
