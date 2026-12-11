// `pages` in `vite dev` (docs/pages.md, "Dev server"): the same pipeline as production, with nothing prerendered. Every route is `fallback: 'blocking'`: a shell is built
// on the first request for a path, from the page modules `ssrLoadModule` loads now, and thrown away when a file changes (the browser is told to reload).
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { createPages } from './pages.js';
import { routeKey } from './pages-shared.js';

/** @returns {import('vite').Connect.NextHandleFunction} */
export function devPagesMiddleware(server, pages, root, runtimeFile) {
  const entry = pages.entry ?? '/src/entry-server.ts';
  const templateFile = resolve(root, pages.template ?? 'index.html');
  let current = null;
  let building = null;
  server.watcher.on('all', (event, file) => {
    if (!/\.(?:[cm]?[jt]sx?|css|scss|sass|less|html)$/.test(file) || file.includes('node_modules')) return;
    if (current === null && building === null) return;
    const inGraph = (server.moduleGraph.getModulesByFile(file)?.size ?? 0) > 0 || file === templateFile;
    if (!inGraph) return;
    current = null;
    building = null;
    server.ws.send({ type: 'full-reload' });
  });
  const load = () => {
    building ??= (async () => {
      // The previous load's modules are stale: the graph is invalidated, the components register again (a tag is overwritten, not an error).
      server.moduleGraph.invalidateAll();
      const { createStringRenderer } = await server.ssrLoadModule(runtimeFile);
      const render = await createStringRenderer(() => server.ssrLoadModule(entry), { lazyDefine: pages.lazyDefine });
      const table = {
        v: 1,
        holeStride: pages.holeStride ?? 1000,
        ld: pages.lazyDefine === undefined ? 'wake' : pages.lazyDefine,
        routes: render.pages().map(({ tag, options, cls }) => ({ route: options.route, key: routeKey(options.route), tag, fallback: 'blocking', streaming: options.streaming ?? 'in-order', hasGuard: typeof cls.guard === 'function', hasLoad: typeof cls.load === 'function', hasDynamicHead: typeof cls.dynamicHead === 'function', shells: {} })),
      };
      const template = await server.transformIndexHtml('/', readFileSync(templateFile, 'utf8'));
      return createPages({ dir: join(root, 'node_modules/.stencilrs-pages'), table, renderer: render, template, onError: pages.onError });
    })().catch((e) => {
      building = null;
      throw e;
    });
    return building;
  };
  return async (req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    // Vite's html fallback has rewritten `req.url` to /index.html by now: the page's own path is the original.
    const url = req.originalUrl ?? req.url ?? '/';
    if (/^\/(?:@|node_modules\/|__)|\.[a-z0-9]+(?:\?|$)/i.test(url)) return next();
    try {
      current ??= await load();
      req.url = url;
      current.handle(req, res, next);
    } catch (e) {
      server.ssrFixStacktrace?.(e);
      next(e);
    }
  };
}
