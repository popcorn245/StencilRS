import stencilrs from '@popcorn245/stencilrs/vite';
import { defineConfig } from 'vite';

// The same component sources as the native build (../demo), on the stencilrs runtime: the
// compiled templates both sides start from are identical.
export default defineConfig({
  base: './',
  plugins: [stencilrs({ runtime: 'stencilrs' })],
  server: { fs: { allow: ['..'] } },
  build: { outDir: '../android/app/src/main/assets/web', emptyOutDir: true, target: 'es2022' },
});
