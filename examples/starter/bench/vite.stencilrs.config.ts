import { join } from 'node:path';
import stencilrs from '@popcorn245/stencilrs/vite';
import { defineConfig } from 'vite';

export default defineConfig({
  root: import.meta.dirname,
  // RS_ALL=1: the whole runtime, every feature on (`runtimeFeatures: false`), built to dist-stencilrs-all.
  // `lazy: false`: one bundle, as the other runtimes' builds are.
  plugins: [stencilrs({ runtime: 'stencilrs', lazy: false, ...(process.env.RS_ALL ? { runtimeFeatures: false } : {}) })],
  // `live`: bench-live-cell as its own entry, so the bundle sizes compare the runtimes without Stencil's signals library.
  build: { outDir: process.env.RS_ALL ? 'dist-stencilrs-all' : 'dist-stencilrs', emptyOutDir: true, rollupOptions: { input: { index: join(import.meta.dirname, 'index.html'), live: join(import.meta.dirname, 'src/bench-live-cell.tsx') } } },
  logLevel: 'warn',
});
