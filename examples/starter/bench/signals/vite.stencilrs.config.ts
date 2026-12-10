import { join } from 'node:path';
import stencilrs from '@popcorn245/stencilrs/vite';
import { defineConfig } from 'vite';

export default defineConfig({
  root: import.meta.dirname,
  plugins: [stencilrs({ runtime: 'stencilrs', signals: true })],
  build: { outDir: 'dist-stencilrs', emptyOutDir: true, rollupOptions: { input: join(import.meta.dirname, 'stencilrs.html') } },
  logLevel: 'warn',
});
