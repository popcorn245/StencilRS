// Page-load bench, Solid side (see ../../load/run.mjs): `vite build` (client), `vite build --ssr src/entry-server.jsx`, then `node render.mjs`.
import { defineConfig } from 'vite';
import solid from 'vite-plugin-solid';

export default defineConfig(({ isSsrBuild }) => ({
  root: import.meta.dirname,
  plugins: [solid({ ssr: true })],
  ssr: { noExternal: true }, // solid-js bundled in, so render.mjs runs from anywhere
  build: isSsrBuild ? { outDir: '../../dist-load-solid-server', emptyOutDir: true } : { outDir: '../../dist-load-solid', emptyOutDir: true },
  logLevel: 'warn',
}));
