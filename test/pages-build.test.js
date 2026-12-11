// Phase 2 of @Page (docs/design-page.md): the build-time prerender: shells, the route table, the files, determinism, errors.
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';

import { prerenderPages, staticHtml } from '../pages-build.js';
import { paramsHash } from '../pages-shared.js';
import { PAGE_SOURCES, STRING_URL, writeBundle, writeEntry } from './pages-fixtures.mjs';

const TEMPLATE = '<!doctype html><html lang="en"><head><meta charset="utf-8"><link rel="stylesheet" href="/assets/app.css"><script type="module" src="/assets/app.js"></script><!--rs-head--></head><body><div id="app"><!--rs-page--></div></body></html>';

const build = async (sources = PAGE_SOURCES, extra = {}) => {
  const bundle = writeBundle(STRING_URL, sources);
  const out = mkdtempSync(join(tmpdir(), 'rs-pages-out-'));
  const result = await prerenderPages({ entry: writeEntry(bundle), out, template: TEMPLATE, hydrateChunk: '/assets/hydrate-x.js', ...extra });
  return { out, result, routes: JSON.parse(readFileSync(join(out, 'routes.json'), 'utf8')) };
};
const shellOf = (out, key, params) => JSON.parse(readFileSync(join(out, key, `${paramsHash(params)}.json`), 'utf8'));

test('prerenderPages: a shell per enumerated params set, a file for a page with no hole, nothing for a page waiting for its first request', async () => {
  const { out, result, routes } = await build();
  assert.equal(result.routes, 3);
  assert.equal(result.shells, 3, '/products/1, /products/2 and /');
  const byRoute = Object.fromEntries(routes.routes.map((r) => [r.route, r]));
  assert.deepEqual(Object.values(byRoute['/products/:id'].shells).map((s) => s.path).sort(), ['/products/1', '/products/2']);
  assert.deepEqual(Object.keys(byRoute['/docs/*rest'].shells), [], 'fallback: blocking, no prerender(): built on the first request');
  assert.equal(byRoute['/docs/*rest'].fallback, 'blocking');
  assert.equal(byRoute['/'].key, 'index');
  assert.ok(existsSync(join(out, 'products/_', `${paramsHash({ id: '1' })}.json`)));
  assert.ok(existsSync(join(out, 'index', `${paramsHash({})}.html`)));
});

test('a shell: the document around the page, the head from static head(), early hints, holes with idBase and fallback, bare ids', async () => {
  const { out } = await build();
  const s = shellOf(out, 'products/_', { id: '1' });
  assert.equal(s.v, 1);
  assert.match(s.pre, /^<!doctype html><html lang="en"><head><meta charset="utf-8">/);
  assert.match(s.pre, /<title>Widget - Shop<\/title><meta name="description" content="A &lt;b&gt;fine&lt;\/b&gt; widget"><link rel="canonical" href="https:\/\/shop.example\/products\/1">/);
  assert.match(s.pre, /<link rel="modulepreload" href="\/assets\/hydrate-x.js">/, 'the hydration chunk');
  assert.match(s.pre, /<div id="app">$/);
  assert.match(s.segments[0], /^<product-page class="hydrated" s-rs><template shadowrootmode="open">/);
  assert.equal(s.post, '</div></body></html>');
  assert.deepEqual(s.links, ['</assets/app.css>; rel=preload; as=style', '</assets/hydrate-x.js>; rel=modulepreload', '</assets/app.js>; rel=modulepreload']);
  assert.equal(s.segments.length, 3);
  assert.deepEqual(s.order, [0, 1]);
  assert.equal(s.holes.length, 2);
  assert.equal(s.hosts, 2);
  assert.equal(s.holes[0].idBase, 3 + 0, 'N + 1, then a stride per hole');
  assert.equal(s.holes[1].idBase, 3 + 1000);
  assert.match(s.holes[0].fallback.html, /^<span class="skeleton">Checking stock<\/span>$/);
  assert.equal(s.holes[1].fallback, null);
  assert.equal(s.holes[0].defer, false);
  assert.ok(Array.isArray(s.state) && s.state.length === 3, 'positional state of the shell only');
  assert.deepEqual(s.props.params, { id: '1' });
  assert.equal(s.props.data.product.name, 'Widget');
});

test('a page with no hole is one segment; its .html is the whole page with the state script; .br and .gz decompress to it', async () => {
  const { out } = await build();
  const s = shellOf(out, 'index', {});
  assert.equal(s.segments.length, 1);
  assert.equal(s.holes.length, 0);
  const file = join(out, 'index', `${paramsHash({})}.html`);
  const html = readFileSync(file, 'utf8');
  assert.equal(html, staticHtml(s));
  assert.match(html, /<script type="rs\/state" e="" ld="wake" lt="home-page,plain-note">\[0,0,0\]<\/script>|<script type="rs\/state"[^>]*>\[/);
  assert.match(html, /<\/home-page><script type="rs\/state"/);
  assert.equal(brotliDecompressSync(readFileSync(file + '.br')).toString(), html);
  assert.equal(gunzipSync(readFileSync(file + '.gz')).toString(), html);
});

test('the .html of a page with holes has the fallbacks between the comments, and no element around them', async () => {
  const { out } = await build();
  const html = readFileSync(join(out, 'products/_', `${paramsHash({ id: '2' })}.html`), 'utf8');
  assert.match(html, /<!--rs-h0--><span class="skeleton">Checking stock<\/span><!--\/rs-h0-->/);
  assert.match(html, /<!--rs-h1--><!--\/rs-h1-->/);
  assert.ok(!/<rs-/.test(html));
  assert.match(html, /Gadget &amp; Co/);
});

test('notFound() from load skips the path; a load that throws fails the build naming the route and params, or is skipped with onError: skip', async () => {
  const sources = { ...PAGE_SOURCES, 'product-page': PAGE_SOURCES['product-page'].replace("prerender: () => [{ id: '1' }, { id: '2' }]", "prerender: () => [{ id: '1' }, { id: '9' }, { id: '2' }]") };
  const { routes } = await build(sources);
  assert.equal(Object.keys(routes.routes.find((r) => r.route === '/products/:id').shells).length, 2, 'id 9 does not exist');
  const boom = { ...PAGE_SOURCES, 'product-page': PAGE_SOURCES['product-page'].replace('static async load({ params }: any) {', "static async load({ params }: any) { if (params.id === '2') throw new Error('db is down');") };
  await assert.rejects(build(boom), /\/products\/:id \{"id":"2"\}: db is down/);
  const warnings = [];
  const { routes: r2 } = await build(boom, { onError: 'skip', warn: (m) => warnings.push(m) });
  assert.equal(Object.keys(r2.routes.find((r) => r.route === '/products/:id').shells).length, 1);
  assert.ok(warnings.some((w) => /skipped: db is down/.test(w)));
});

test('RS_PAGE_NONDETERMINISTIC: two renders that differ warn, and are an error with strict', async () => {
  const flaky = { ...PAGE_SOURCES, 'home-page': PAGE_SOURCES['home-page'].replace('<h1>Home</h1>', '<h1>Home {Math.random()}</h1>') };
  const warnings = [];
  await build(flaky, { warn: (m) => warnings.push(m) });
  assert.ok(warnings.some((w) => w.startsWith('RS_PAGE_NONDETERMINISTIC')), warnings.join('\n'));
  await assert.rejects(build(flaky, { strict: true }), /RS_PAGE_NONDETERMINISTIC/);
});

test('resumeData: false keeps data out of the page host\'s state', async () => {
  const lean = { ...PAGE_SOURCES, 'product-page': PAGE_SOURCES['product-page'].replace("route: '/products/:id',", "route: '/products/:id', resumeData: false,") };
  const { out } = await build(lean);
  const s = shellOf(out, 'products/_', { id: '1' });
  assert.equal(s.state[1], 0);
  assert.equal(readdirSync(join(out, 'products/_')).length, 2 * 4, 'json, html, br, gz for each of two');
});

test('a page route needs its params enumerated or fallback: blocking: a warning says so otherwise', async () => {
  const warnings = [];
  const noprerender = { ...PAGE_SOURCES, 'product-page': PAGE_SOURCES['product-page'].replace("prerender: () => [{ id: '1' }, { id: '2' }]", '') };
  await build(noprerender, { warn: (m) => warnings.push(m) });
  assert.ok(warnings.some((w) => /no prerender\(\) and fallback is '404'/.test(w)), warnings.join('\n'));
});

// Last: the page it defines stays registered in this process (the runtime keeps its components by tag).
test('the styles of components a hole names go in the head of a light-DOM page (no <style> among the page\'s elements), and stay with the part in a shadow page', async () => {
  const scoped = { ...PAGE_SOURCES, 'product-page': PAGE_SOURCES['product-page'].replace("encapsulation: { type: 'shadow' }", "encapsulation: { type: 'scoped' }") };
  const a = await build(scoped);
  const s = shellOf(a.out, 'products/_', { id: '1' });
  assert.match(s.pre, /<style sty-id="stock-badge">/, 'hoisted into the head');
  assert.ok(s.styleIds.includes('stock-badge'));
  assert.doesNotMatch(s.segments.join(''), /<style/);
  const b = await build();
  assert.doesNotMatch(shellOf(b.out, 'products/_', { id: '1' }).pre, /sty-id="stock-badge"/, 'a shadow root is out of the head\'s reach');
});

test('two pages on one route is an error', async () => {
  const dup = { ...PAGE_SOURCES, 'home-two': PAGE_SOURCES['home-page'].replaceAll('home-page', 'home-two').replace('HomePage', 'HomeTwo') };
  await assert.rejects(build(dup), /the route \/ is on <home-page> and on <home-two>|the route \/ is on <home-two> and on <home-page>/);
});
