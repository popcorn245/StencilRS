// Solid, for comparison: the same table and cells as ../src, as custom elements with shadow roots (what solid-element does at its
// core), so the DOM work matches the Stencil and stencilrs rows: the table and every cell render into their own shadow root.
import solid from 'vite-plugin-solid';
import { defineConfig } from 'vite';

export default defineConfig({
  root: import.meta.dirname,
  plugins: [solid()],
  build: { outDir: '../dist-solid', emptyOutDir: true, target: 'es2022', modulePreload: { polyfill: false } },
  logLevel: 'warn',
});
