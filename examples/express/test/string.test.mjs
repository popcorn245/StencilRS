// stencilEngine on an app built with the stencilrs runtime (bench/: the benchmark's components, built by bench/build.mjs): the string renderer behind
// Express, with the inner engine, workers, renderCache, shadowStyleLinks, early hints and streaming, and a Chromium check that the page hydrates.
// npm test   (the build of bench/dist is made here when it is not there)
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { stencilEngine, streamView } from '@popcorn245/stencilrs/express';
import ejs from 'ejs';
import express from 'express';

import { buildAll } from '../bench/build.mjs';
import { page } from '../bench/pages.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const dist = join(here, '../bench/dist');
const server = join(dist, 'server/entry-server.js');
const hydrateApp = join(dist, 'hydrate/index.js');

const views = mkdtempSync(join(tmpdir(), 'stencilrs-express-string-'));
writeFileSync(join(views, 'list.html'), page('list-50', { script: true }));
writeFileSync(join(views, 'scoped.html'), page('list-50-scoped', { script: true }));
writeFileSync(
  join(views, 'hello.ejs'),
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Hello, <%= user %></title></head><body><h1>Hello, <%= user %></h1><bx-badge count="<%= count %>"></bx-badge><script type="module" src="/client/main.js"></script></body></html>`,
);

const servers = [];
const engines = [];
const listen = (app) =>
  new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${s.address().port}`));
    servers.push(s);
  });
const get = async (base, path) => {
  const res = await fetch(base + path);
  return { status: res.status, text: await res.text(), headers: res.headers };
};
const createApp = (config = {}) => {
  const app = express();
  app.disable('x-powered-by');
  app.set('views', views);
  const html = stencilEngine({ hydrate: server, ...config });
  const withEjs = stencilEngine({ hydrate: server, engine: ejs.renderFile, ...config });
  engines.push(html, withEjs);
  app.engine('html', html);
  app.engine('ejs', withEjs);
  app.use('/client', express.static(join(dist, 'client')));
  app.get('/favicon.ico', (_req, res) => res.status(204).end()); // else a 404 lands in the browser's console errors
  app.get('/', (_req, res) => res.render('list.html'));
  app.get('/scoped', (_req, res) => res.render('scoped.html'));
  app.get('/hello', (_req, res) => res.render('hello.ejs', { user: 'Ada <ada@example.com>', count: 42 }));
  app.get('/stream', (req, res, next) => streamView(html, 'list.html', {})(req, res, next));
  app.use((err, _req, res, _next) => res.status(500).type('text').send(`render failed: ${err.message}`));
  return { app, html, withEjs };
};
after(async () => {
  servers.forEach((s) => s.close());
  await Promise.all(engines.map((e) => e.close()));
});
before(async () => {
  if (!existsSync(server)) await buildAll(dist);
});

describe('views through Express, rendered by the string renderer', () => {
  test('the build is the stencilrs runtime\'s, found by its string variant', () => {
    assert.ok(existsSync(join(dist, 'server/string/entry-server.js')));
  });

  test('a list-50 page: shadow DOM components, the stencilrs marks, the client script kept', async () => {
    const { status, text } = await get(await listen(createApp().app), '/');
    assert.equal(status, 200);
    assert.equal(text.match(/<bx-item\b/g).length, 50);
    assert.match(text, /<bx-badge[^>]* slot="end" count="1"[^>]* s-rs/);
    assert.match(text, /<template shadowrootmode="open"><style sty-id="bx-badge">/);
    assert.match(text, /<script type="rs\/state"[^>]*>\[0,/);
    assert.match(text, /<script type="module" src="\/client\/main\.js"><\/script>\n<script type="rs\/state"/);
    assert.doesNotMatch(text, /s-id=|c-id=/); // no Stencil hydrate marks
  });

  test('scoped components: their styles are in the head', async () => {
    const { text } = await get(await listen(createApp().app), '/scoped');
    assert.equal(text.match(/<bxs-item\b/g).length, 50);
    const head = text.slice(0, text.indexOf('</head>'));
    assert.match(head, /<style sty-id="bxs-item">/);
    assert.doesNotMatch(text.slice(text.indexOf('</head>')), /<style sty-id/);
  });

  test('EJS fills the locals in, then the components render', async () => {
    const { text } = await get(await listen(createApp().app), '/hello');
    assert.match(text, /Hello, Ada &lt;ada@example\.com&gt;/);
    assert.match(text, /<span r:n="1"><!--\^t3-->42/);
  });

  test('workers, renderCache and in-process write the same page', async () => {
    const norm = (t) => t.replace(/\d+/g, '#');
    const a = (await get(await listen(createApp().app), '/')).text;
    const pooled = createApp({ workers: 2, renderCache: true });
    const base = await listen(pooled.app);
    const first = await get(base, '/');
    const [b2, b3] = await Promise.all([get(base, '/'), get(base, '/')]);
    for (const r of [first, b2, b3]) assert.equal(norm(r.text), norm(a));
    assert.equal(b2.text, first.text);
    assert.equal(pooled.html.renderCache.stats().hits, 2);
  });

  test('shadowStyleLinks, `Link` headers and early hints', async () => {
    const { app, html } = createApp({ shadowStyleLinks: { minUses: 3, preload: 'header' }, earlyHints: true });
    app.use(html.shadowStyles.base, html.shadowStyles.middleware());
    const base = await listen(app);
    const r = await get(base, '/');
    assert.match(r.text, /<template shadowrootmode="open"><link rel="stylesheet" href="\/c\/bx-badge\.[0-9a-f]+\.css" sty-id="bx-badge">/);
    const sheet = /href="(\/c\/bx-item\.[0-9a-f]+\.css)"/.exec(r.text)[1];
    const css = await get(base, sheet);
    assert.equal(css.status, 200);
    assert.match(css.text, /display:block;border-bottom/);
    assert.ok(r.text.length < (await get(await listen(createApp().app), '/')).text.length * 0.9, 'the sheets are linked, not repeated');
  });

  test('streaming a view without islands is the page in one chunk', async () => {
    const { app } = createApp();
    const base = await listen(app);
    const direct = (await get(base, '/')).text;
    const streamed = (await get(base, '/stream')).text;
    assert.equal(streamed.replace(/\d+/g, '#'), direct.replace(/\d+/g, '#'));
  });

  test('islands need the runtime of Stencil\'s hydrate app, and say so', () => {
    assert.throws(() => stencilEngine({ hydrate: server, islands: true }), /islands/);
  });

  test('a hydrate app of Stencil\'s runtime of the same components keeps rendering on mock-doc', { skip: !existsSync(hydrateApp) && 'bench/dist/hydrate is not built' }, async () => {
    const app = express();
    app.set('views', views);
    const engine = stencilEngine({ hydrate: hydrateApp });
    engines.push(engine);
    app.engine('html', engine);
    app.get('/', (_req, res) => res.render('list.html'));
    const { text } = await get(await listen(app), '/');
    assert.match(text, /<bx-badge[^>]* s-id="/); // Stencil's marks
    assert.doesNotMatch(text, / s-rs/);
  });
});

describe('hydration in Chromium', async () => {
  const { findChromium } = await import('../../ui-kit/ssr/hydrate-browser.mjs');
  const found = await findChromium();
  const chromium = found.path ? (await import('playwright')).chromium : null;
  const skip = !chromium && 'no Chromium (set STENCILRS_CHROMIUM)';

  test('the page hydrates with the stencilrs client: server nodes kept, toggles work, no errors', { skip }, async () => {
    const base = await listen(createApp({ workers: 1 }).app);
    const browser = await chromium.launch({ executablePath: found.path, args: ['--no-sandbox'] });
    try {
      const page = await browser.newPage();
      const errors = [];
      page.on('pageerror', (e) => errors.push(e.message));
      page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
      await page.goto(`${base}/`);
      // Before the client: the server's own nodes, with the toggles as they were rendered.
      await page.evaluate(() => {
        window.before = [...document.querySelectorAll('bx-toggle')].slice(0, 3).map((t) => t.shadowRoot.querySelector('button'));
        window.item = document.querySelectorAll('bx-item')[2];
      });
      assert.equal(await page.evaluate(() => document.querySelectorAll('bx-toggle')[0].shadowRoot.querySelector('button').getAttribute('aria-checked')), 'true');
      assert.equal(await page.evaluate(() => document.querySelectorAll('bx-badge')[3].shadowRoot.querySelector('span').textContent), '4');
      // The client module has run by now (the script is at the end of the body): wait for the first toggle to answer a click.
      await page.waitForFunction(() => window.__interactive !== undefined);
      await page.evaluate(() => document.querySelector('bx-toggle').componentOnReady?.());
      const kept = await page.evaluate(() => [...document.querySelectorAll('bx-toggle')].slice(0, 3).every((t, i) => t.shadowRoot.querySelector('button') === window.before[i]) && document.querySelectorAll('bx-item')[2] === window.item);
      assert.equal(kept, true, 'the nodes the server wrote are the ones the client kept');
      const read = () => page.evaluate(() => [0, 1].map((n) => document.querySelectorAll('bx-toggle')[n].shadowRoot.querySelector('button').getAttribute('aria-checked')));
      assert.deepEqual(await read(), ['true', 'false']);
      await page.locator('bx-toggle').nth(0).click();
      await page.locator('bx-toggle').nth(1).click();
      assert.deepEqual(await read(), ['false', 'true']);
      assert.deepEqual(errors, []);
    } finally {
      await browser.close();
    }
  });
});
