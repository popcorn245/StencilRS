// `pages.prefetch` (docs/pages.md, "Prefetch"): what a shell that links to other @Page routes fetches once it has loaded.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { prerenderPages } from '../pages-build.js';
import { paramsHash } from '../pages-shared.js';
import { createPages, requestContext } from '../pages.js';
import { documents, hrefs, run } from './pages-prefetch-run.mjs';
import { STRING_URL, writeBundle, writeEntry } from './pages-fixtures.mjs';

const page = (tag, route, render, members = '') => `import { Component, h } from '@stencil/core';
import { Page, Dynamic } from '@popcorn245/stencilrs/page';
@Page({ route: '${route}'${tag === 'pf-item' ? ", prerender: () => [{ id: '1' }]" : ''} })
@Component({ tag: '${tag}' })
export class ${tag.replaceAll('-', '_')} { ${members} render() { return ${render}; } }`;

const LINKS = ['/', '/plain', '/plain', '/guarded', '/head', '/live', '/items/1', '/items/2', '/nowhere', 'https://example.com/plain', '//example.com/plain', '/plain#x'];
const SOURCES = {
  'pf-home': page('pf-home', '/', `<nav>${LINKS.map((h) => `<a href="${h}">x</a>`).join('')}</nav>`),
  'pf-plain': page('pf-plain', '/plain', `<nav><a href="/">home</a><a href="/items/2">2</a><a href="/items/1">1</a></nav>`),
  'pf-guarded': page('pf-guarded', '/guarded', `<p>g</p>`, 'static guard() {}'),
  'pf-head': page('pf-head', '/head', `<p>h</p>`, 'static dynamicHead() { return {}; }'),
  'pf-live': page('pf-live', '/live', `<main><Dynamic load={() => 1}>{() => <b>1</b>}</Dynamic><a href="/plain">p</a></main>`),
  'pf-item': page('pf-item', '/items/:id', `<p>item</p>`),
  'pf-many': page('pf-many', '/many', `<nav>${[1, 2, 3, 4, 5, 6, 7].map((i) => `<ion-router-link href="/n${i}">x</ion-router-link>`).join('')}</nav>`),
  ...Object.fromEntries([1, 2, 3, 4, 5, 6, 7].map((i) => [`pf-n${i}`, page(`pf-n${i}`, `/n${i}`, `<p>${i}</p>`)])),
};

// Every route preloads the shared module and one of its own.
const preload = (route) => ['/assets/core.js', `/assets/page${route.replace(/[^a-z0-9]+/g, '-')}.js`];
const bundle = writeBundle(STRING_URL, SOURCES);
const entry = writeEntry(bundle);
const build = async (prefetch) => {
  const out = mkdtempSync(join(tmpdir(), 'rs-prefetch-'));
  await prerenderPages({ entry, out, preload, prefetch, compress: false });
  const file = (key, ext, params = {}) => readFileSync(join(out, key, `${paramsHash(params)}.${ext}`), 'utf8');
  return { out, file };
};

const chunk = (...names) => names.map((n) => `/assets/page-${n}.js`);

test('pages.prefetch off: no script, nothing in the shell', async () => {
  const off = await build(false);
  for (const ext of ['html', 'json']) assert.ok(!/prefetch|speculationrules/.test(off.file('index', ext)));
  const unset = await build(undefined);
  assert.equal(unset.file('index', 'json'), off.file('index', 'json'));
});

test("'chunks': link prefetch of the linked routes' modules, not this page's own, and no documents", async () => {
  const { file } = await build('chunks');
  const added = run(file('index', 'html'));
  assert.ok(added.every((e) => e.tag === 'link' && e.rel === 'prefetch' && e.crossOrigin === ''));
  assert.deepEqual(hrefs(added), chunk('plain', 'guarded', 'head', 'live', 'items-id'), 'the script of each linked route once; core.js is this page\'s');
  assert.ok(!file('index', 'html').includes('speculationrules'));
});

test('true: speculation rules too, without the routes that are per request, unprerendered paths and other origins', async () => {
  const { file } = await build(true);
  const added = run(file('index', 'html'));
  assert.deepEqual(documents(added), ['/plain', '/items/1']);
  assert.deepEqual(hrefs(added), chunk('plain', 'guarded', 'head', 'live', 'items-id'), 'their modules are static: fetched for those too');
});

test('a path that was not prerendered has its modules fetched, not its document', async () => {
  const added = run((await build(true)).file('plain', 'html'));
  assert.deepEqual(documents(added), ['/', '/items/1'], 'not /items/2');
});

test('at most 5 linked pages of a page are prefetched, the first in document order', async () => {
  const { file } = await build(true);
  const added = run(file('many', 'html'));
  assert.deepEqual(documents(added), ['/n1', '/n2', '/n3', '/n4', '/n5']);
  assert.deepEqual(hrefs(added), chunk('n1', 'n2', 'n3', 'n4', 'n5'));
});

test('nothing with Save-Data or on 2g', async () => {
  const html = (await build(true)).file('index', 'html');
  for (const connection of [{ saveData: true }, { effectiveType: '2g' }, { effectiveType: 'slow-2g' }]) assert.deepEqual(run(html, connection), [], JSON.stringify(connection));
  assert.ok(run(html, { saveData: false, effectiveType: '3g' }).length);
});

test('createPages with a nonce: the script has it, and gives it to the speculation rules; holes and no holes', async () => {
  const { out } = await build(true);
  const pages = await createPages({ dir: out, nonce: () => 'abc123' });
  for (const path of ['/', '/live']) {
    const r = await pages.stream(requestContext({ url: new URL(`http://x${path}`) }));
    let html = '';
    for await (const c of r.body) html += c;
    assert.match(html, /<script nonce="abc123">\(n=>addEventListener\('load'/);
    assert.equal(html.match(/addEventListener\('load'/g).length, 1);
    const rules = run(html, undefined, 'abc123').find((e) => e.tag === 'script');
    assert.equal(rules.nonce, 'abc123');
  }
});
