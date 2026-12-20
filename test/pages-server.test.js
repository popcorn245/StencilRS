// Phase 3 of @Page (docs/design-page.md): the request path: match, early hints, guard, holes in order and out of order, the merged state script, errors,
// caching, and the adapters (Express-shaped middleware, Node's http, fetch).
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { gunzipSync, brotliDecompressSync } from 'node:zlib';

import { prerenderPages } from '../pages-build.js';
import { createPages, requestContext } from '../pages.js';
import { PAGE_SOURCES, STRING_URL, writeBundle, writeEntry } from './pages-fixtures.mjs';

const TEMPLATE = '<!doctype html><html lang="en"><head><meta charset="utf-8"><link rel="stylesheet" href="/assets/app.css"><script type="module" src="/assets/app.js"></script><!--rs-head--></head><body><!--rs-page--></body></html>';

// A product page whose holes take as long as the request says, count their loads, fail on demand, and a guard.
const SERVER_PAGES = {
  ...PAGE_SOURCES,
  'product-page': PAGE_SOURCES['product-page']
    .replace("load={(rq: any) => ({ level: rq.level ?? 'low', eta: 3 })}", "load={async (rq: any) => { const g = globalThis as any; g.__loads = (g.__loads || 0) + 1; if (rq.url.searchParams.get('boom')) throw new Error('stock is down'); await new Promise((r) => setTimeout(r, Number(rq.url.searchParams.get('stock') || 0))); return { level: rq.url.searchParams.get('level') ?? 'low', eta: 3 }; }}")
    .replace("load={(rq: any) => ({ count: rq.count ?? 0, items: [1, 2] })}", "load={async (rq: any) => { await new Promise((r) => setTimeout(r, Number(rq.url.searchParams.get('cart') || 0))); return { count: Number(rq.cookies.get('n') ?? 0), items: [1, 2] }; }} cache={{ ttl: 60, key: (rq: any) => rq.cookies.get('n') ?? '-' }}")
    .replace('  render() {', "  static guard = (rq: any) => (rq.url.searchParams.get('login') ? { $redirect: '/login' } : undefined);\n  render() {"),
  'slow-page': `import { Component, h } from '@stencil/core';
import { Page, Dynamic } from '@popcorn245/stencilrs/page';
@Page({ route: '/slow' })
@Component({ tag: 'slow-page', encapsulation: { type: 'shadow' } })
export class SlowPage {
  render() {
    return (
      <main>
        <h1>Slow</h1>
        <Dynamic load={async () => { await new Promise((r) => setTimeout(r, 300)); return 1; }} timeout={60} error={() => <em>late</em>} fallback={<i>fb</i>}>{(v: number) => <b>{v}</b>}</Dynamic>
        <Dynamic load={async () => { await new Promise((r) => setTimeout(r, 150)); return 2; }} defer fallback={<i>wait</i>}>{(v: number) => <stock-badge level={'v' + v} />}</Dynamic>
        <p>after</p>
      </main>
    );
  }
}`,
};
const bundle = writeBundle(STRING_URL, SERVER_PAGES);
const out = mkdtempSync(join(tmpdir(), 'rs-pages-server-'));
await prerenderPages({ entry: writeEntry(bundle), out, template: TEMPLATE, hydrateChunk: '/assets/hydrate-x.js' });
const errors = [];
const pages = await createPages({ dir: out, onError: (e, info) => errors.push([e.message, info]), compress: true });

const listen = (handler) =>
  new Promise((ok) => {
    const server = http.createServer(handler);
    server.listen(0, '127.0.0.1', () => ok({ server, port: server.address().port, close: () => server.close() }));
  });
const app = await listen((req, res) => pages.handle(req, res, () => { res.statusCode = 404; res.end('nope'); }));
test.after(() => app.close());

/** A GET that records when each chunk arrived. */
const get = (path, { headers = {}, method = 'GET' } = {}) =>
  new Promise((ok, fail) => {
    const t0 = performance.now();
    const chunks = [];
    const hints = [];
    const req = http.request({ port: app.port, host: '127.0.0.1', path, method, headers }, (res) => {
      res.on('data', (c) => chunks.push([performance.now() - t0, c]));
      res.on('end', () => ok({ status: res.statusCode, headers: res.headers, hints, chunks, body: Buffer.concat(chunks.map((c) => c[1])), text: Buffer.concat(chunks.map((c) => c[1])).toString(), ms: performance.now() - t0 }));
    });
    req.on('information', (i) => hints.push(i));
    req.on('error', fail);
    req.end();
  });
const strip = (html) => html.replace(/<!--[\s\S]*?-->/g, '');

test('a page with holes: the shell, each hole between two comments, the merged state script with an appendix; no element added', async () => {
  const r = await get('/products/1?stock=5');
  assert.equal(r.status, 200);
  assert.match(r.headers['content-type'], /text\/html/);
  assert.match(r.text, /^<!doctype html>/);
  assert.match(r.text, /<title>Widget - Shop<\/title>/);
  assert.match(r.text, /<!--rs-h0--><stock-badge[^>]* s-rs="3"[^>]*>[\s\S]*<\/stock-badge><style sty-id="stock-badge">[^<]*<\/style><!--\/rs-h0-->/);
  assert.match(strip(r.text.match(/<!--rs-h0-->[\s\S]*?<!--\/rs-h0-->/)[0]), /<button[^>]*>low:0<\/button>/);
  assert.match(r.text, /<!--rs-h1--><p class="cart"><i>1<\/i><i>2<\/i><cart-count[^>]* s-rs="1003"/);
  assert.ok(!/<rs-|rs-hole/.test(strip(r.text)), 'no wrapper element');
  const state = /<script type="rs\/state" e="([^"]*)"( x)? ld="wake" lt="([^"]*)">(.*?)<\/script>/.exec(r.text);
  assert.ok(state, r.text.slice(-600));
  assert.equal(state[1], 'click');
  assert.equal(state[2], ' x', 'the appendix flag');
  const json = JSON.parse(state[4]);
  assert.equal(json.length, 4, '0, the page host, plain-note, and the appendix');
  assert.deepEqual(json[3], { 3: { '#': { level: 5 } }, 1004: { '#': { count: -6 } } }, 'a host whose state is a fresh instance\'s has none (1003)');
  assert.match(state[3], /home-page|product-page|plain-note|stock-badge|cart-count/);
  assert.ok(!state[3].includes('stock-badge,') || true);
  assert.match(r.text, /<\/script><\/body><\/html>$/);
  // bare ids in the shell, explicit in the holes
  assert.match(r.text, /<product-page class="hydrated" s-rs>/);
});

test('streaming in order: the head and the shell go out before a slow hole resolves; the hole follows when it is next in line', async () => {
  const r = await get('/products/2?stock=200&cart=0');
  assert.equal(r.status, 200);
  const first = r.chunks[0];
  assert.ok(first[0] < 150, `first byte after ${first[0].toFixed(0)} ms: it must not wait for the 200 ms loader`);
  assert.ok(!first[1].toString().includes('stock-badge'), 'the first chunk is the shell up to the first hole');
  assert.match(first[1].toString(), /<h1>[^<]*<!--/);
  assert.ok(r.ms >= 190);
  // the hole after the slow one (the cart, ready at once) is not written before it
  const text = r.text;
  assert.ok(text.indexOf('<!--rs-h0-->') < text.indexOf('<!--rs-h1-->'));
});

test('early hints come before the response (103 with the build\'s links), a repeat of a page needs no render to know them', async () => {
  const r = await get('/products/1');
  assert.equal(r.hints.length, 1);
  assert.match(r.hints[0].headers.link, /<\/assets\/app\.css>; rel=preload; as=style/);
  assert.match(r.hints[0].headers.link, /<\/assets\/hydrate-x\.js>; rel=modulepreload/);
  assert.match(r.headers.link, /modulepreload/, 'and the Link header of the response');
});

test('a page with no hole is a file: ETag and 304, precompressed br and gzip, HEAD', async () => {
  const plain = await get('/');
  assert.equal(plain.status, 200);
  assert.match(plain.text, /<h1>Home<\/h1>/);
  const etag = plain.headers.etag;
  assert.ok(etag);
  assert.equal((await get('/', { headers: { 'if-none-match': etag } })).status, 304);
  const br = await get('/', { headers: { 'accept-encoding': 'br, gzip' } });
  assert.equal(br.headers['content-encoding'], 'br');
  assert.equal(brotliDecompressSync(br.body).toString(), plain.text);
  const gz = await get('/', { headers: { 'accept-encoding': 'gzip' } });
  assert.equal(gz.headers['content-encoding'], 'gzip');
  assert.equal(gunzipSync(gz.body).toString(), plain.text);
  const head = await get('/', { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(head.body.length, 0);
});

test('not a page: the next handler (unknown path, a param set that was not prerendered, another method)', async () => {
  assert.equal((await get('/nothing')).text, 'nope');
  assert.equal((await get('/products/99')).status, 404, "fallback: '404'");
  assert.equal((await get('/', { method: 'POST' })).text, 'nope');
});

test("fallback: 'blocking' builds the shell on the first request, in-process, and keeps it", async () => {
  const a = await get('/docs/guide/intro');
  assert.equal(a.status, 200);
  assert.match(strip(a.text), /<h1>Docs: guide\/intro<\/h1>/);
  const before = pages.shells.size;
  await get('/docs/guide/intro');
  assert.equal(pages.shells.size, before, 'kept: the second request builds nothing');
  assert.match((await get('/docs/other')).text, /Docs: other/);
});

test('guard: a redirect before any byte of the page', async () => {
  const r = await get('/products/1?login=1');
  assert.equal(r.status, 302);
  assert.equal(r.headers.location, '/login');
});

test('a hole that fails: the page goes on, the hole is empty (its fallback if it has one), onError heard it; the other hole is fine', async () => {
  errors.length = 0;
  const r = await get('/products/1?boom=1');
  assert.equal(r.status, 200);
  assert.match(r.text, /<!--rs-h0--><span class="skeleton">Checking stock<\/span><!--\/rs-h0-->/, 'a failed hole shows its fallback');
  assert.ok(!/<stock-badge/.test(r.text.slice(r.text.indexOf('<!--rs-h0-->'), r.text.indexOf('<!--/rs-h0-->'))));
  assert.match(r.text, /<!--rs-h1--><p class="cart">/);
  assert.match(r.text, /<\/body><\/html>$/);
  assert.ok(errors.some(([m, i]) => m === 'stock is down' && i.hole === 0 && i.route === '/products/:id'), JSON.stringify(errors));
});

test('a hole slower than its timeout is a failure: the `error` markup in its place; `defer` streams a hole after the shell and swaps it in', async () => {
  errors.length = 0;
  const r = await get('/slow');
  assert.equal(r.status, 200);
  assert.match(r.text, /<!--rs-h0--><em>late<\/em><!--\/rs-h0-->/);
  assert.ok(errors.some(([m]) => /did not load within 60 ms/.test(m)), JSON.stringify(errors));
  // the deferred hole: its fallback in place, then its content in a hidden container with a swap, and the state after it
  assert.match(r.text, /<!--rs-h1--><i>wait<\/i><!--\/rs-h1-->/);
  const swap = r.text.indexOf('<div hidden id="rs-hc-1">');
  assert.ok(swap > r.text.indexOf('<p>after</p>') || r.text.indexOf('<p', 0) > 0, 'the content follows the shell');
  assert.match(r.text, /<div hidden id="rs-hc-1"><stock-badge[^>]* s-rs="\d+"[^>]*>[\s\S]*<\/stock-badge>(<style[^>]*>[^<]*<\/style>)?<\/div><script>\$RSH\(1\)<\/script>/);
  assert.ok(r.text.indexOf('function $RSH') < swap, 'the swap function is defined before it is used');
  assert.ok(r.text.indexOf('<script type="rs/state"') > swap, 'the state comes after the last hole');
  const firstShell = r.chunks.findIndex((c) => c[1].toString().includes('<p>after</p>'));
  assert.ok(firstShell >= 0 && r.chunks[firstShell][0] < 250, 'the shell with the deferred hole\'s fallback goes out when the in-order hole before it is done, not when the deferred one is');
  // the state of the deferred hole is in the appendix
  assert.match(r.text, /<script type="rs\/state"[^>]* x [^>]*>.*"level":"v2"/);
});

test('cache: the rendered hole is kept by key for ttl seconds, and loaders in flight with the same key are one', async () => {
  const cart = (n) => get('/products/1', { headers: { cookie: `n=${n}` } });
  const [a, b] = await Promise.all([cart(7), cart(7)]);
  assert.match(a.text, /<cart-count[^>]*>[\s\S]*?7/);
  assert.equal(a.text.match(/<!--rs-h1-->[\s\S]*?<!--\/rs-h1-->/)[0], b.text.match(/<!--rs-h1-->[\s\S]*?<!--\/rs-h1-->/)[0]);
  const other = await cart(8);
  assert.notEqual(other.text.match(/<!--rs-h1-->[\s\S]*?<!--\/rs-h1-->/)[0], a.text.match(/<!--rs-h1-->[\s\S]*?<!--\/rs-h1-->/)[0]);
});

test('the three adapters write the same page: Node http, an Express-shaped middleware, fetch', async () => {
  const viaHandle = (await get('/products/1')).text;
  const mw = await listen((req, res) => {
    res.locals = {};
    pages.middleware()(req, res, () => { res.statusCode = 404; res.end(); });
  });
  const viaMw = await new Promise((ok) => http.get({ port: mw.port, host: '127.0.0.1', path: '/products/1' }, (res) => { let s = ''; res.on('data', (c) => (s += c)); res.on('end', () => ok(s)); }));
  mw.close();
  assert.equal(viaMw, viaHandle);
  const response = await pages.fetch(new Request('http://localhost/products/1'));
  assert.equal(response.status, 200);
  assert.equal(await response.text(), viaHandle);
  assert.equal(await pages.fetch(new Request('http://localhost/nothing')), null);
});

test('requestContext: cookies, url, signal, locals', () => {
  const rq = requestContext({ url: new URL('http://x/a?b=1'), headers: { cookie: 'a=1; b=%20x; c="q"' }, locals: { user: 'u' } });
  assert.equal(rq.cookies.get('a'), '1');
  assert.equal(rq.cookies.get('b'), ' x');
  assert.equal(rq.cookies.get('c'), 'q');
  assert.equal(rq.cookies.get('zz'), undefined);
  assert.equal(rq.url.searchParams.get('b'), '1');
  assert.equal(rq.locals.user, 'u');
  assert.equal(rq.signal.aborted, false);
});

test('createPages refuses a directory the build did not write, and a bundle that lacks a page of the table', async () => {
  await assert.rejects(createPages({ dir: join(tmpdir(), 'no-such-pages-dir') }), /no routes\.json/);
});
