// Phase 0 of @Page (docs/design-page.md): the string renderer's `render.page`, `render.holes` and `render.part`, and the lean id scheme.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createStringRenderer } from '../runtime-string.js';
import { PRODUCT_PAGE, STRING_URL, writeBundle } from './pages-fixtures.mjs';

const DATA = { product: { name: 'Widget', blurb: 'A <b>fine</b> widget', tags: ['a', 'b', 'c'] } };
const props = { data: DATA, params: { id: '7' } };

const bundle = writeBundle(STRING_URL, { 'product-page': PRODUCT_PAGE });
const render = await createStringRenderer(bundle.load, { lazyDefine: null });

/** What a hole's body renders, as a request would: the loader's value through the body. */
const bodyOf = (holes, k, value) => holes[k].c[0](value);

test('render.page: the shell has bare ids and a positional state, and nothing of the holes', async () => {
  const shell = await render.page('product-page', props);
  assert.equal(shell.order.length, 2);
  assert.equal(shell.segments.length, 3);
  const html = shell.segments.join('');
  assert.match(html, /^<product-page class="hydrated" s-rs>/, 'bare s-rs on the page host');
  assert.ok(!html.includes('stock-badge') && !html.includes('cart-count'), 'no hole content in the shell');
  assert.ok(!/rs-h/.test(html), 'the delimiters are written by the server that fills the holes');
  assert.ok(Array.isArray(shell.state), 'positional');
  assert.equal(shell.hosts, 2, 'the page host and plain-note');
  assert.deepEqual(shell.state[1], { data: DATA, params: { id: '7' } });
  assert.equal(shell.state.length, 3);
  assert.match(html, /<plain-note[^>]* s-rs>/, 'bare, document order');
  assert.equal(shell.holes.length, 2);
  assert.equal(typeof shell.holes[0].p.load, 'function');
});

test('render.holes: the same holes, in the same order, without rendering; closures see render()\'s locals', async () => {
  const shell = await render.page('product-page', props);
  const holes = render.holes('product-page', props);
  assert.equal(holes.length, shell.holes.length);
  assert.deepEqual(holes.map((h) => Object.keys(h.p)), shell.holes.map((h) => Object.keys(h.p)));
  assert.deepEqual(holes[0].p.load({ level: 'high' }), { level: 'high', eta: 3 });
  assert.equal(typeof holes[0].c[0], 'function');
});

test('render.part: no element around it, no claim of its own, explicit ids from idBase, state by those ids', () => {
  const holes = render.holes('product-page', props);
  const a = render.part(bodyOf(holes, 0, { level: 'low' }), { idBase: 41 });
  assert.match(a.html, /^<stock-badge class="sc-stock-badge-h hydrated" s-rs="41"><button class="b sc-stock-badge" r:n="1,2" r:e="click">/, a.html);
  assert.ok(!a.html.includes('s-rs>') && !a.html.includes('<rs-'), 'no bare id, no wrapper');
  // The level goes by reference to the text the badge shows (`<!--^t5-->low`, state-refs.js).
  assert.deepEqual(a.state, { 41: { '#': { level: 5 } } });
  assert.deepEqual(a.types, ['click']);
  assert.equal(a.hosts, 1);
  assert.match(a.styles, /<style sty-id="stock-badge">/);

  const b = render.part(bodyOf(holes, 1, { count: 5, items: [1, 2] }), { idBase: 1041 });
  assert.match(b.html, /^<p class="cart"><i>1<\/i><i>2<\/i><cart-count[^>]* s-rs="1041"[^>]*>.*<cart-count[^>]* s-rs="1042"/s);
  assert.ok(!b.html.includes('r:n="') || !/<(p|i) [^>]*r:n/.test(b.html), 'the elements of the body carry no marks');
  assert.deepEqual(Object.keys(b.state), ['1041', '1042']);
  assert.deepEqual(b.state[1042], { '#': { count: -6 } });
  assert.equal(b.hosts, 2);
});

test('render.part: the same bytes for the same value (fixed ids make a hole cacheable), and parts are independent of each other', () => {
  const holes = render.holes('product-page', props);
  const one = render.part(bodyOf(holes, 0, { level: 'low' }), { idBase: 41 }).html;
  render.part(bodyOf(holes, 1, { count: 1, items: [] }), { idBase: 1041 });
  assert.equal(render.part(bodyOf(holes, 0, { level: 'low' }), { idBase: 41 }).html, one);
  assert.notEqual(render.part(bodyOf(holes, 0, { level: 'low' }), { idBase: 99 }).html, one);
  assert.throws(() => render.part('x', {}), /idBase/);
});

test('render.part: text, a list and null (no component around them: nothing is claimed)', () => {
  assert.equal(render.part('a <b> & c', { idBase: 1 }).html, 'a &lt;b&gt; &amp; c');
  assert.equal(render.part(null, { idBase: 1 }).html, '');
  assert.equal(render.part(['x', 'y'], { idBase: 1 }).html, 'xy');
});

// shell + holes put together, against the same page written out in one piece: the same content (marks and ids are the numbering of one scheme or the other).
const strip = (html) =>
  html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/ r:[nel]="[^"]*"/g, '')
    .replace(/ s-rs(="\d+")?/g, '')
    .replace(/<style sty-id[^>]*>[\s\S]*?<\/style>/g, '')
    .replace(/<script[\s\S]*?<\/script>/g, '');
test('shell + holes is the page rendered in one piece, as far as its content goes', async () => {
  const INLINE = PRODUCT_PAGE.replace(/<Dynamic load=\{\(rq: any\) => \(\{ level[\s\S]*?<\/Dynamic>/, '<stock-badge level="low" />').replace(/<Dynamic load=\{\(rq: any\) => \(\{ count[\s\S]*?<\/Dynamic>/, '<p class="cart"><i>1</i><i>2</i><cart-count count={0} /><cart-count count={1} /></p>').replace("@Page({ route: '/products/:id' })", '').replace('tag: \'product-page\'', "tag: 'product-inline'").replace('class ProductPage', 'class ProductInline');
  const b2 = writeBundle(STRING_URL, { 'product-inline': INLINE });
  const r2 = await createStringRenderer(b2.load, { lazyDefine: null });
  const whole = await r2.page('product-inline', props);
  const shell = await render.page('product-page', props);
  const holes = shell.holes;
  const v0 = render.part(bodyOf(holes, 0, { level: 'low' }), { idBase: 41 }).html;
  const v1 = render.part(bodyOf(holes, 1, { count: 0, items: [1, 2] }), { idBase: 1041 }).html;
  const parts = [v0, v1];
  let page = shell.segments[0];
  shell.order.forEach((k, i) => (page += parts[k] + shell.segments[i + 1]));
  const inline = whole.segments.join('');
  assert.equal(strip(page).replace(/product-(page|inline)/g, 'p'), strip(inline).replace(/product-(page|inline)/g, 'p'));
  assert.ok(strip(page).includes('<stock-badge'), strip(page));
});

test('<Dynamic> in a list, in an event handler of its body, or outside the page component is an error that says so', async () => {
  const bad = writeBundle(STRING_URL, {
    'bad-list': `import { Component, h } from '@stencil/core';
import { Dynamic } from ${JSON.stringify((await import('./pages-fixtures.mjs')).PAGE_URL)};
@Component({ tag: 'bad-list' }) export class BadList { render() { return <ul>{[1, 2].map(() => <li><Dynamic load={() => 1}>{() => <b>x</b>}</Dynamic></li>)}</ul>; } }`,
    'bad-event': `import { Component, h } from '@stencil/core';
import { Dynamic } from ${JSON.stringify((await import('./pages-fixtures.mjs')).PAGE_URL)};
@Component({ tag: 'bad-event' }) export class BadEvent { render() { return <div><Dynamic load={() => 1}>{() => <button onClick={() => {}}>x</button>}</Dynamic></div>; } }`,
    'bad-inner': `import { Component, h } from '@stencil/core';
import { Dynamic } from ${JSON.stringify((await import('./pages-fixtures.mjs')).PAGE_URL)};
@Component({ tag: 'bad-inner' }) export class BadInner { render() { return <div><Dynamic load={() => 1}>{() => <b>x</b>}</Dynamic></div>; } }`,
    'bad-outer': `import { Component, h } from '@stencil/core';
@Component({ tag: 'bad-outer' }) export class BadOuter { render() { return <bad-inner />; } }`,
  });
  const r = await createStringRenderer(bad.load, { lazyDefine: null });
  await assert.rejects(r.page('bad-list', {}), /cannot be inside a list/);
  const holes = r.holes('bad-event', {});
  assert.throws(() => r.part(holes[0].c[0](1), { idBase: 1 }), /event handler in a <Dynamic> body/);
  await assert.rejects(r.page('bad-outer', {}), /only allowed in the render\(\) of the @Page component/);
});
