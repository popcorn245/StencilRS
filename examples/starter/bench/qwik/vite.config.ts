// Qwik, for comparison: the same table and cells as ../src, client-rendered (`csr`), built with
// Qwik's own optimizer. Qwik's strength, resuming server HTML without hydration, is not what
// this table measures; the DOM update cases are.
import { qwikVite } from '@builder.io/qwik/optimizer';
import { defineConfig, type Plugin } from 'vite';

// Client rendering has no server HTML to carry Qwik's event loader, and without it no onClick$ fires: the page loads the
// loader chunk the build already emits.
const loader: Plugin = {
  name: 'bench-qwikloader',
  transformIndexHtml: {
    order: 'post',
    handler(_, { bundle }) {
      const file = Object.keys(bundle!).find((name) => /qwikloader.*\.js$/.test(name));
      if (!file) throw new Error('no qwikloader chunk');
      return [{ tag: 'script', attrs: { type: 'module', src: `/${file}` }, injectTo: 'head' }];
    },
  },
};

export default defineConfig({
  root: import.meta.dirname,
  plugins: [qwikVite({ csr: true }), loader],
  build: { outDir: '../dist-qwik', emptyOutDir: true },
  logLevel: 'warn',
});
