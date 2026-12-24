// Server hints from the page graph (docs/pages.md, "Server hints"): what the build writes in routes.json, 103 Early Hints and `Link`, and the module preloads of holes.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { modulepreloadOf, prerenderPages } from '../pages-build.js';
import { linksOf } from '../pages-shared.js';
import { createPages } from '../pages.js';
import { PAGE_SOURCES, STRING_URL, writeBundle, writeEntry } from './pages-fixtures.mjs';

const TEMPLATE = '<!doctype html><html><head><link rel="stylesheet" crossorigin href="/assets/app.css"><script type="module" crossorigin src="/assets/app.js"></script><!--rs-head--></head><body><!--rs-page--></body></html>';

// The client's components.json of a `lazy: 'auto'` build: core, the product page's chunk, and chunks only the holes need.
const MANIFEST = {
  tags: { 'product-page': 'product.js', 'plain-note': 'core.js', 'stock-badge': 'stock.js', 'cart-count': 'cart.js' },
  imports: { 'product.js': [], 'core.js': [], 'stock.js': ['shared.js'], 'cart.js': ['shared.js'], 'shared.js': [] },
  plan: { collapse: false, core: ['core.js'], routes: { '/products/:id': ['core.js', 'product.js'], '/docs/*rest': ['core.js', 'docs.js'] } },
};

const bundle = writeBundle(STRING_URL, PAGE_SOURCES);
const out = mkdtempSync(join(tmpdir(), 'rs-pages-hints-'));
await prerenderPages({ entry: writeEntry(bundle), out, template: TEMPLATE, preload: modulepreloadOf(MANIFEST) });
const table = JSON.parse(readFileSync(join(out, 'routes.json'), 'utf8'));
const route = (r) => table.routes.find((x) => x.route === r);

const ROUTE_LINKS = [
  '</assets/app.css>; rel=preload; as=style; crossorigin',
  '</core.js>; rel=modulepreload',
  '</product.js>; rel=modulepreload',
  '</assets/app.js>; rel=modulepreload',
];

const pages = await createPages({ dir: out });
const listen = (handler) =>
  new Promise((ok) => {
    const server = http.createServer(handler);
    server.listen(0, '127.0.0.1', () => ok({ port: server.address().port, close: () => server.close() }));
  });
const get = (port, path) =>
  new Promise((ok, fail) => {
    const hints = [];
    const req = http.request({ port, host: '127.0.0.1', path }, (res) => {
      let text = '';
      res.on('data', (c) => (text += c));
      res.on('end', () => ok({ status: res.statusCode, headers: res.headers, hints, text }));
    });
    req.on('information', (i) => hints.push(i));
    req.on('error', fail);
    req.end();
  });
const nodeHost = (p) => listen((req, res) => p.handle(req, res));
const expressHost = (p) =>
  listen((req, res) => {
    res.locals = {};
    p.middleware()(req, res, () => ((res.statusCode = 404), res.end('next')));
  });

test("routes.json records each route's links: stylesheets, the client plan's chunks, the entry", () => {
  assert.deepEqual(route('/products/:id').links, ROUTE_LINKS);
  // no shell on disk: the template and the plan
  assert.deepEqual(route('/docs/*rest').links, ['</assets/app.css>; rel=preload; as=style; crossorigin', '</core.js>; rel=modulepreload', '</docs.js>; rel=modulepreload', '</assets/app.js>; rel=modulepreload']);
});

for (const [name, host] of [['Node http', nodeHost], ['Express middleware', expressHost]]) {
  test(`${name}: 103 Early Hints, then the same links on the response`, async () => {
    const s = await host(pages);
    const r = await get(s.port, '/products/1');
    s.close();
    assert.equal(r.hints.length, 1);
    assert.equal(r.hints[0].statusCode, 103);
    assert.equal(r.hints[0].headers.link, ROUTE_LINKS.join(', '));
    assert.equal(r.headers.link, ROUTE_LINKS.join(', '));
  });
}

test('fetch: the Link header', async () => {
  const r = await pages.fetch(new Request('http://localhost/products/1'));
  assert.equal(r.headers.get('link'), ROUTE_LINKS.join(', '));
  await r.text();
});

test('earlyHints: false sends no 103 and keeps the Link header', async () => {
  const s = await nodeHost(await createPages({ dir: out, earlyHints: false }));
  const r = await get(s.port, '/products/1');
  s.close();
  assert.equal(r.hints.length, 0);
  assert.equal(r.headers.link, ROUTE_LINKS.join(', '));
});

test('a path that is not a page, or has no shell, goes on untouched: no 103, no Link', async () => {
  const s = await expressHost(pages);
  for (const path of ['/about', '/products/99']) {
    const r = await get(s.port, path);
    assert.deepEqual([r.status, r.text, r.hints.length, r.headers.link], [404, 'next', 0, undefined], path);
  }
  s.close();
});

test('a shell built on a request preloads what routes.json lists for its route', async () => {
  const r = await pages.fetch(new Request('http://localhost/docs/a'));
  assert.match(await r.text(), /<link rel="modulepreload" crossorigin href="\/docs\.js">/);
});

test("a hole's part carries the preloads the shell lacks, each once, and leaves no element", async () => {
  const s = await nodeHost(pages);
  const { text } = await get(s.port, '/products/1');
  s.close();
  const scripts = [...text.matchAll(/<script>for\(const h of (\[[^\]]*\])\)\{[^<]*<\/script>(?=<!--rs-h(\d)-->)/g)];
  assert.deepEqual(scripts.map((m) => [m[2], JSON.parse(m[1])]), [
    ['0', ['/stock.js', '/shared.js']],
    ['1', ['/cart.js']],
  ]);
  assert.match(scripts[0][0], /document\.currentScript\?\.remove\(\)/);
  assert.ok(!text.slice(0, text.indexOf('</head>')).includes('/stock.js'));
});

test("linksOf: a stylesheet's CORS mode, conditional styles and comments left out, a header-safe URL", () => {
  assert.deepEqual(
    linksOf('<link rel="stylesheet" href="/a.css?x=1&amp;y=é b"><link rel="stylesheet" media="print" href="/p.css"><!-- <link rel="stylesheet" href="/no.css"> --><noscript><link rel="stylesheet" href="/no2.css"></noscript><link rel=stylesheet crossorigin="use-credentials" href=/c.css>'),
    ['</a.css?x=1&y=%C3%A9%20b>; rel=preload; as=style', '</c.css>; rel=preload; as=style; crossorigin=use-credentials'],
  );
});
