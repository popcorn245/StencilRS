// Phase 1 of @Page (docs/design-page.md): what the compiler reads and writes (the Rust tests in crates/stencilrs_transform/tests/page.rs cover
// its rules; these go through the native binding, and run what it wrote).
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { transpile } from '../index.js';
import { createStringRenderer } from '../runtime-string.js';
import { PRODUCT_PAGE, STRING_URL, writeBundle } from './pages-fixtures.mjs';

const compile = (src, options = {}) => transpile(src, { file: 'product.tsx', componentExport: 'stencilrs', ...options });

test('transpile returns the page: route, params, options, static members and holes', () => {
  const r = compile(PRODUCT_PAGE);
  assert.deepEqual(r.diagnostics, []);
  assert.equal(r.pages.length, 1);
  assert.deepEqual(r.pages[0], {
    className: 'ProductPage',
    tagName: 'product-page',
    route: '/products/:id',
    params: [{ name: 'id', optional: false, catchAll: false }],
    prerender: false,
    fallback: '404',
    streaming: 'in-order',
    resumeData: true,
    hasLoad: false,
    hasHead: false,
    hasGuard: false,
    hasDynamicHead: false,
    holes: [
      { defer: false, fallback: true, error: false, cache: false },
      { defer: false, fallback: false, error: false, cache: false },
    ],
  });
  assert.ok(!('pages' in compile('import { Component, h } from "@stencil/core"; @Component({ tag: "x-y" }) export class XY { render() { return <p/>; } }')), 'a module without a page has no `pages`');
});

test('the server output keeps __page; the browser output (pageServer: false) has no loader, no body, no options', () => {
  const server = compile(PRODUCT_PAGE);
  assert.match(server.code, /ProductPage\.__page = \{\s*route: ["']\/products\/:id["']\s*\}/);
  assert.match(server.code, /rq\.level \?\? ["']low["']/);
  const browser = compile(PRODUCT_PAGE, { pageServer: false });
  assert.deepEqual(browser.diagnostics, []);
  assert.ok(!browser.code.includes('__page') && !browser.code.includes('low') && !browser.code.includes('skeleton') && !browser.code.includes('cart-count'), browser.code);
  assert.ok(browser.code.length < server.code.length);
});

test('a compiled page runs: the class carries __page, and holes come out of render()', async () => {
  const bundle = writeBundle(STRING_URL, { 'product-page': PRODUCT_PAGE });
  const [mods] = await Promise.all([bundle.load()]);
  const cls = mods.find((m) => m.ProductPage).ProductPage;
  assert.deepEqual(cls.__page, { route: '/products/:id' });
  const render = await createStringRenderer(bundle.load, { lazyDefine: null });
  const holes = render.holes('product-page', { data: { product: { name: 'W', blurb: '', tags: [] } }, params: {} });
  assert.equal(holes.length, 2);
});

test('diagnostics come through the binding with their codes, and a build that uses Stencil\'s runtime refuses @Page', () => {
  const bad = compile(PRODUCT_PAGE.replace("'/products/:id'", "'products'"));
  assert.ok(bad.diagnostics.some((d) => d.level === 'error' && d.message.startsWith('RS_PAGE_ROUTE')), JSON.stringify(bad.diagnostics));
  const stencil = transpile(PRODUCT_PAGE, { file: 'product.tsx', componentExport: 'customelement' });
  assert.ok(stencil.diagnostics.some((d) => d.message.startsWith('RS_PAGE_RUNTIME')), JSON.stringify(stencil.diagnostics));
});

test('the pages option of the Vite plugin: stencilrs runtime and the string renderer are required, unknown keys are refused', async () => {
  const { default: stencilrs } = await import('../vite.js');
  assert.throws(() => stencilrs({ pages: true }), /RS_PAGE_RUNTIME/);
  assert.throws(() => stencilrs({ runtime: 'stencilrs', pages: true }), /stringRenderer: true/);
  assert.throws(() => stencilrs({ runtime: 'stencilrs', stringRenderer: true, pages: { tmplate: 'x' } }), /unknown option "tmplate"/);
  assert.doesNotThrow(() => stencilrs({ runtime: 'stencilrs', stringRenderer: true, pages: true }));
  assert.doesNotThrow(() => stencilrs({ runtime: 'stencilrs', stringRenderer: true, pages: { entry: '/src/e.ts', template: 'index.html' } }));
});
