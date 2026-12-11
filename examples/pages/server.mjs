// Express app: @Page routes through `pages.middleware()`, the browser assets from dist/client, and /baseline/:id, the same page rendered whole.
//   npm run build && node server.mjs [port]
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { createPages } from '@popcorn245/stencilrs/pages';
import { createStringRenderer } from '@popcorn245/stencilrs/runtime/string';
import express from 'express';

const root = fileURLToPath(new URL('.', import.meta.url)).replace(/[\\/]$/, '');

export async function createApp({ dir = join(root, 'dist'), baseline = true } = {}) {
  const pages = await createPages({ dir: join(dir, 'pages') });
  const app = express();
  app.disable('x-powered-by');
  app.use('/assets', express.static(join(dir, 'client/assets'), { immutable: true, maxAge: '1y' }));
  app.get('/favicon.ico', (_req, res) => res.status(204).end());
  app.use(pages.middleware());
  if (baseline) {
    // The same page with no @Page: one string render per request, in the document of the same template (the benchmark's other side).
    const render = await createStringRenderer(() => import(pathToFileURL(join(dir, 'server/string/entry-server.js')).href), { lazyDefine: 'wake' });
    const template = readFileSync(join(dir, 'client/index.html'), 'utf8');
    const { stockFor: stock, deliveryDays } = await import(pathToFileURL(join(dir, 'server/string/entry-server.js')).href);
    app.get('/baseline/:id', async (req, res, next) => {
      try {
        const cookie = (n, d) => new RegExp(`(?:^|;\\s*)${n}=([^;]+)`).exec(req.headers.cookie ?? '')?.[1] ?? d;
        const region = cookie('region', 'eu');
        const [s, days] = await Promise.all([stock(req.params.id, region, Number(cookie('delay', 20))), deliveryDays(region, Number(cookie('eta', 60)))]);
        const body = await render(`<product-full pid="${req.params.id}" level="${s.level}" units="${s.units}" days="${days}"></product-full>`);
        res.type('html').send(template.replace('<!--rs-head-->', '').replace('<!--rs-page-->', body));
      } catch (e) {
        next(e);
      }
    });
  }
  app.pages = pages;
  return app;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const app = await createApp();
  const port = Number(process.argv[2] ?? 3000);
  app.listen(port, () => console.log(`http://localhost:${port}/products/1`));
}
