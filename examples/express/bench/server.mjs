// Child process of bench.mjs: one Express app, GET / -> res.render of the page through stencilEngine.
//   node server.mjs <hydrate> <runtime> <page> <port> <workers> [cache]
// GET /__fallbacks answers whether a diagnostic said the string renderer fell back to happy-dom (the benchmark needs none: otherwise
// it would be timing the slow path).
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { stencilEngine } from '@popcorn245/stencilrs/express';
import express from 'express';

import { PAGES } from './pages.mjs';

const [hydrate, runtime, page, port, workers, ...flags] = process.argv.slice(2);
if (PAGES[page] === undefined) throw new Error(`unknown page ${page}`);
let fellBack = false;
const views = mkdtempSync(join(tmpdir(), 'express-bench-'));
writeFileSync(join(views, 'page.html'), PAGES[page]);

const engine = stencilEngine({
  hydrate,
  runtime,
  workers: workers === 'auto' ? 'auto' : Number(workers || 0),
  renderCache: flags.includes('cache'),
  shadowStyleLinks: false, // a link needs sheets served: the benchmark times the renderer, in both rows
  // A fixed id, else each Stencil render stamps a random data-stencil-build. The stencilrs runtime has no such option and ignores it.
  renderOptions: { buildId: 'bench' },
  // A fallback is reported once per reason (the engine's diagnostics are unique), once is enough to know
  onDiagnostic: (d) => {
    if (/fell back to happy-dom/.test(d.messageText)) fellBack = true;
    else console.error(`[bench] ${d.messageText}`);
  },
});
const app = express();
app.disable('x-powered-by');
app.set('etag', false); // hashing the body per request is Express's cost, not the renderer's
app.set('views', views);
app.set('view cache', true); // the file is read once, as in production
app.engine('html', engine);
app.get('/', (_req, res, next) => res.render('page.html', {}, (err, out) => (err ? next(err) : res.send(out))));
app.get('/__fallbacks', (_req, res) => res.json({ fellBack }));
await engine.ready; // every worker has loaded the app before the run starts
app.listen(Number(port), '127.0.0.1', () => console.log('listening'));
