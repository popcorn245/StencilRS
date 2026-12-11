// The dev server: `npm run dev`. Pages are built on the first request and thrown away when a file changes.
import stencilrs from '@popcorn245/stencilrs/vite';
import { createServer } from 'vite';

const server = await createServer({
  root: new URL('.', import.meta.url).pathname,
  configFile: false,
  plugins: [stencilrs({ runtime: 'stencilrs', stringRenderer: true, pages: true })],
  optimizeDeps: { noDiscovery: true },
  server: { port: Number(process.argv[2] ?? 5173) },
});
await server.listen();
server.printUrls();
