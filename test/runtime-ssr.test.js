// Server rendering and hydration for the stencilrs runtime: render in happy-dom (this process),
// then load the markup in Chromium with the same components and check that the client takes over.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { createRenderer } from '../runtime-server.js';
import { compiledSources, compileFixtures } from './runtime-ssr-fixture.mjs';

// `lazyDefine: null`: most of these tests are about the eager path; the default ('wake') has its own tests below.
const renderDefault = await createRenderer(compileFixtures());
const render = (html, options) => renderDefault(html, { lazyDefine: null, ...options });
const PAGE = '<ssr-card heading="Hi"><b slot="title">T</b>body <i>text</i></ssr-card>';

const strip = (html) => html.replace(/<!--\^[^>]*-->/g, '').replace(/ r:[nes](="[^"]*")?/g, '').replace(/<script type="rs\/state">.*<\/script>$/, '');

test('server: declarative shadow DOM, inlined styles, slots filled', async () => {
  const html = strip(await render(PAGE));
  assert.match(html, /^<style sty-id="ssr-card">\.card\{border:1px solid\}<\/style>/);
  assert.match(html, /<ssr-card heading="Hi" class="sc-ssr-card-h hydrated" s-rs="1">/);
  assert.match(html, /<header class="sc-ssr-card sc-ssr-card-s"><b slot="title" r:l="1">T<\/b><\/header>/);
  assert.match(html, /<main class="sc-ssr-card sc-ssr-card-s">body <i r:l="1">text<\/i><\/main>/);
  assert.match(html, /<ssr-badge class="sc-ssr-card hydrated" s-rs="2"><template shadowrootmode="open"><style sty-id="ssr-badge">:host\{color:red\}<\/style><span class="n">0<\/span><\/template><\/ssr-badge>/);
});

test('server: every node a render claimed is numbered for hydration', async () => {
  const html = await render(PAGE);
  assert.match(html, /<span class="n" r:n="1"><!--\^t3-->0<!--\^2--><\/span>/);
  assert.match(html, /<main class="sc-ssr-card sc-ssr-card-s"><!--\^t@1-->body <i r:l="1">text<\/i><!--\^6--><\/main>/);
  assert.match(html, /<button class="sc-ssr-card" r:n="5" r:e="click">\+<\/button>/);
});

test('server: renders are independent', async () => {
  await render(PAGE);
  const html = strip(await render('<ssr-badge count="3"></ssr-badge>', { resumable: false }));
  assert.equal(html, '<ssr-badge count="3" class="hydrated" s-rs="1"><template shadowrootmode="open"><style sty-id="ssr-badge">:host{color:red}</style><span class="n">3</span></template></ssr-badge>');
});

// PW_BROWSER picks the engine of the `lazy define` tests below; the others stay Chromium-only (skipped under another engine).
import { browserType, chromium, engine, skipReason } from './browser-engine.mjs';

async function hydrateInChromium(html) {
  const browser = await chromium.launch();
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const files = { '/runtime.js': readFileSync(new URL('../runtime.js', import.meta.url), 'utf8'), '/runtime-hydrate.js': readFileSync(new URL('../runtime-hydrate.js', import.meta.url), 'utf8') };
  const sources = compiledSources('/runtime.js');
  for (const tag in sources) files[`/${tag}.js`] = sources[tag];
  await page.route('http://rs.test/**', (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/') return route.fulfill({ contentType: 'text/html', body: `<!doctype html><html><head></head><body>${html}</body></html>` });
    return route.fulfill({ contentType: 'text/javascript', body: files[path] ?? '' });
  });
  await page.goto('http://rs.test/');
  // The server's nodes, before any script runs.
  await page.evaluate(() => {
    const card = document.querySelector('ssr-card');
    const badge = card.querySelector('ssr-badge');
    window.before = [card.querySelector('.card'), card.querySelector('button'), card.querySelector('b'), card.querySelector('i'), badge, badge.shadowRoot.querySelector('.n')];
  });
  await page.evaluate(() => Promise.all(['/ssr-badge.js', '/ssr-card.js', '/ssr-list.js'].map((f) => import(f))));
  await page.evaluate(() => document.querySelector('ssr-card').componentOnReady());
  const state = await page.evaluate(() => {
    const card = document.querySelector('ssr-card');
    const badge = card.querySelector('ssr-badge');
    const after = [card.querySelector('.card'), card.querySelector('button'), card.querySelector('b'), card.querySelector('i'), badge, badge.shadowRoot.querySelector('.n')];
    return {
      kept: after.map((n, i) => n === window.before[i]),
      cards: card.querySelectorAll('.card').length,
      title: card.querySelector('header').textContent,
      main: card.querySelector('main').textContent,
      marks: document.querySelectorAll('[s-rs],[r\\:l],[r\\:n],[r\\:e],[r\\:s]').length + badge.shadowRoot.querySelectorAll('[r\\:n]').length,
      styles: document.querySelectorAll('style[sty-id="ssr-card"]').length + badge.shadowRoot.querySelectorAll('style').length,
      count: badge.shadowRoot.querySelector('.n').textContent,
    };
  });
  await page.click('ssr-card button');
  await page.click('ssr-card button');
  await page.evaluate(() => new Promise((r) => setTimeout(r, 10)));
  state.afterClicks = await page.evaluate(() => document.querySelector('ssr-badge').shadowRoot.querySelector('.n').textContent);
  state.errors = errors;
  await browser.close();
  return state;
}

const chromiumOnly = { skip: !chromium && (skipReason || `Chromium only (PW_BROWSER=${engine})`) };
const anyEngine = { skip: skipReason };

test('client: hydrates in place, keeping every server node, and takes over', chromiumOnly, async () => {
  const state = await hydrateInChromium(await render(PAGE, { resumable: false }));
  assert.deepEqual(state, {
    kept: [true, true, true, true, true, true],
    cards: 1,
    title: 'T',
    main: 'body text',
    marks: 0,
    styles: 1, // the shadow root's server <style> gave way to an adopted sheet
    count: '0',
    afterClicks: '2',
    errors: [],
  });
});

test('client: a mismatch falls back to rendering again, and still takes over', chromiumOnly, async () => {
  // Drop one claimed number: the card can't find its button and renders from scratch.
  const html = (await render(PAGE, { resumable: false })).replace(/<button([^>]*) r:n="5"/, '<button$1');
  const state = await hydrateInChromium(html);
  assert.deepEqual(state.kept, [false, false, true, true, false, false]); // only the slotted children survive
  assert.equal(state.cards, 1);
  assert.equal(state.title, 'T');
  assert.equal(state.main, 'body text');
  assert.equal(state.afterClicks, '2');
  assert.deepEqual(state.errors, []);
});

test('client: a component rendering into another one\'s slots hydrates in place, lists included', chromiumOnly, async () => {
  const html = await render('<ssr-list items="a,b,c"></ssr-list>', { resumable: false });
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    const files = { '/runtime.js': readFileSync(new URL('../runtime.js', import.meta.url), 'utf8'), '/runtime-hydrate.js': readFileSync(new URL('../runtime-hydrate.js', import.meta.url), 'utf8') };
    const sources = compiledSources('/runtime.js');
    for (const tag in sources) files[`/${tag}.js`] = sources[tag];
    await page.route('http://rs.test/**', (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/') return route.fulfill({ contentType: 'text/html', body: `<!doctype html><html><head></head><body>${html}</body></html>` });
      return route.fulfill({ contentType: 'text/javascript', body: files[path] ?? '' });
    });
    await page.goto('http://rs.test/');
    await page.evaluate(() => (window.before = [...document.querySelectorAll('li, span[slot], ssr-card, .card')]));
    // Children before parents, the order a page that loads its modules separately can see.
    await page.evaluate(() => Promise.all(['/ssr-badge.js', '/ssr-card.js', '/ssr-list.js'].map((f) => import(f))));
    await page.evaluate(() => document.querySelector('ssr-list').componentOnReady());
    const kept = await page.evaluate(() => [...document.querySelectorAll('li, span[slot], ssr-card, .card')].map((n, i) => n === window.before[i]));
    assert.ok(kept.length === 6 && kept.every(Boolean), `kept ${kept}`);
    assert.equal(await page.evaluate(() => document.querySelector('header').textContent), '3 items');
    await page.evaluate(() => (document.querySelector('ssr-list').items = 'c,a'));
    await page.evaluate(() => new Promise((r) => setTimeout(r, 10)));
    const after = await page.evaluate(() => ({
      lis: [...document.querySelectorAll('main li')].map((li) => li.textContent),
      sameA: document.querySelectorAll('li')[1] === window.before[3], // "a" moved, not re-created
      title: document.querySelector('header').textContent,
      cards: document.querySelectorAll('.card').length,
    }));
    assert.deepEqual(after, { lis: ['c', 'a'], sameA: true, title: '2 items', cards: 1 });
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});

test('server: resumable pages carry each component\'s state and events', async () => {
  const html = await render(PAGE);
  const [, events, json] = html.match(/<script type="rs\/state" e="([^"]*)">(.*?)<\/script>/);
  assert.match(html, /<script>\(d=>\{.*"click".*rsinit.*<\/script>$/);
  // Only what differs from a fresh instance; the events the page must delegate, once.
  assert.deepEqual(JSON.parse(json), { 1: { heading: 'Hi' } });
  assert.equal(events, 'click');
  assert.doesNotMatch(html, / s-rh/);
});

test('client: resuming hydrates nothing on load, then only what an event reaches', chromiumOnly, async () => {
  const html = await render('<ssr-list items="a,b,c"></ssr-list><ssr-card heading="Other"></ssr-card>');
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    const files = { '/runtime.js': readFileSync(new URL('../runtime.js', import.meta.url), 'utf8'), '/runtime-hydrate.js': readFileSync(new URL('../runtime-hydrate.js', import.meta.url), 'utf8') };
    const sources = compiledSources('/runtime.js');
    for (const tag in sources) files[`/${tag}.js`] = sources[tag];
    await page.route('http://rs.test/**', (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/') return route.fulfill({ contentType: 'text/html', body: `<!doctype html><html><head></head><body>${html}</body></html>` });
      return route.fulfill({ contentType: 'text/javascript', body: files[path] ?? '' });
    });
    await page.goto('http://rs.test/');
    await page.evaluate(() => (window.before = [...document.querySelectorAll('li')]));
    await page.evaluate(() => Promise.all(['/ssr-badge.js', '/ssr-card.js', '/ssr-list.js'].map((f) => import(f))));
    const waiting = () => page.evaluate(() => [...document.querySelectorAll('ssr-list, ssr-card, ssr-badge')].map((e) => `${e.localName}:${e.__lazy ? 'waiting' : 'awake'}`));
    assert.deepEqual(await waiting(), ['ssr-list:waiting', 'ssr-card:waiting', 'ssr-badge:waiting', 'ssr-card:waiting', 'ssr-badge:waiting']);
    // State came from the page: no render needed to read it.
    assert.equal(await page.evaluate(() => document.querySelectorAll('ssr-card')[1].heading), 'Other');
    // A click in the second card wakes that card (and nothing else) before its handler runs.
    await page.click('ssr-card:nth-of-type(2) button, body > ssr-card button');
    await page.evaluate(() => new Promise((r) => setTimeout(r, 10)));
    assert.deepEqual(await waiting(), ['ssr-list:waiting', 'ssr-card:waiting', 'ssr-badge:waiting', 'ssr-card:awake', 'ssr-badge:awake']);
    assert.equal(await page.evaluate(() => document.querySelectorAll('ssr-badge')[1].shadowRoot.querySelector('.n').textContent), '1');
    // A property change wakes a component too; the nodes are still the server's.
    await page.evaluate(() => (document.querySelector('ssr-list').items = 'c,a'));
    await page.evaluate(() => new Promise((r) => setTimeout(r, 10)));
    assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('ssr-list li')].map((li) => li.textContent)), ['c', 'a']);
    assert.equal(await page.evaluate(() => document.querySelectorAll('ssr-list li')[1] === window.before[0]), true);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});

test('server: compactIds writes s-rs bare and the state as an array by document order, and nothing else changes', async () => {
  const page = '<ssr-list items="a,b,c"></ssr-list><ssr-card heading="Other"></ssr-card>';
  const plain = await render(page, { compactIds: false });
  const compact = await render(page, { compactIds: true });
  assert.match(compact, /<script type="rs\/state" e="click">\[0,.*\{.*\}/);
  assert.doesNotMatch(compact, / s-rs="/);
  const norm = (h) => h.replace(/ s-rs(="\d+")?/g, ' s-rs').replace(/<script type="rs\/state".*?<\/script>/, '');
  assert.equal(norm(compact), norm(plain));
  const ids = [...plain.matchAll(/ s-rs="(\d+)"/g)].map((m) => +m[1]);
  assert.deepEqual(ids, ids.map((_, i) => i + 1), 'ids are the hosts in document order');
  const state = (h) => JSON.parse(h.match(/<script type="rs\/state"[^>]*>(.*?)<\/script>/)[1]);
  const obj = state(plain);
  assert.deepEqual(state(compact), Array.from({ length: ids.length + 1 }, (_, i) => obj[i] || 0));
});

const docOf = (body) => `<!doctype html><html><head></head><body>${body}</body></html>`;
const stateOf = (h) => JSON.parse(h.match(/<script type="rs\/state"[^>]*>(.*?)<\/script>/)[1]);

test("server: compactIds 'auto' (the default) writes bare ids for a complete document and 'lists' for anything else", async () => {
  const body = '<ssr-list items="a,b,c"></ssr-list><ssr-card heading="Other"></ssr-card>';
  const doc = docOf(body);
  // No option: auto. A fragment keeps 'lists' (ids written out, the state an object); a complete document gets bare ids.
  assert.equal(await render(body), await render(body, { compactIds: 'lists' }));
  assert.equal(await render(body, { compactIds: 'auto' }), await render(body, { compactIds: 'lists' }));
  assert.equal(await render(doc), await render(doc, { compactIds: true }));
  assert.doesNotMatch(await render(body), / s-rs(?!=")/);
  assert.match(await render(doc), / s-rs[ >]/);
  assert.ok(Array.isArray(stateOf(await render(doc))));
  assert.ok(!Array.isArray(stateOf(await render(body))));
  // The same page, written as the fragment and as the document: only the ids and the state differ.
  const norm = (h) => h.replace(/ s-rs(="\d+")?/g, ' s-rs').replace(/<script type="rs\/state".*?<\/script>/, '');
  assert.notEqual(await render(doc), await render(body));
  assert.match(norm(await render(doc)), /<ssr-list/);
  // Not a complete document: a body part, a document cut off, a fragment that merely mentions a doctype.
  for (const part of ['<!doctype html><html><head></head><body>' + body, '<html><body>' + body, body + '</html>', `<div><!doctype html></div>${body}`]) {
    assert.equal(await render(part), await render(part, { compactIds: 'lists' }), part.slice(0, 40));
  }
  // A document with a BOM, a leading comment, a bare <html> tag and an upper-case doctype is still a document.
  for (const full of [`﻿<!-- c -->\n${doc}\n`, `<html><head></head><body>${body}</body></html>`, `<!DOCTYPE HTML><HTML><BODY>${body}</BODY></HTML>`]) {
    assert.equal(await render(full), await render(full, { compactIds: true }), full.slice(0, 40));
  }
  // Explicit values keep their meaning for a document, too.
  for (const cid of [false, 'lists', 'ids', true]) {
    const out = await render(doc, { compactIds: cid });
    assert.equal(/ s-rs[ >]/.test(out), cid === 'ids' || cid === true, String(cid));
  }
  assert.ok(!Array.isArray(stateOf(await render(doc, { compactIds: false }))));
  // Without resuming there are no ids to leave out.
  assert.equal(await render(doc, { resumable: false }), await render(doc, { resumable: false, compactIds: true }));
});

test("client: a bare page that gets a fragment of 'lists' stitched in (or the reverse) resumes its own hosts and gives the fragment's none of their state", chromiumOnly, async () => {
  const whole = await render(docOf('<ssr-card heading="Alpha"></ssr-card>')); // auto: bare ids, state by position
  const piece = await render('<ssr-card heading="Beta"></ssr-card>'); // auto: 'lists' (ids written out, state an object)
  assert.ok(Array.isArray(stateOf(whole)) && !Array.isArray(stateOf(piece)));
  const markup = (h) => h.replace(/<script[\s\S]*$/, '').replace(/^<style[\s\S]*?<\/style>/, '');
  const browser = await chromium.launch();
  try {
    for (const [name, page1, other, heading1, heading2] of [['bare page, listed fragment', whole, piece, 'Alpha', 'Beta'], ['listed page, bare fragment', piece, whole, 'Beta', 'Alpha']]) {
      const { page, errors, define } = await servePage(browser, page1);
      // The second part arrives (stitched) before the components load.
      await page.evaluate((h) => document.body.insertAdjacentHTML('beforeend', h), markup(other));
      await define();
      const headings = await page.evaluate(() => [...document.querySelectorAll('ssr-card')].map((c) => c.heading));
      assert.deepEqual(headings, [heading1, heading2], name);
      assert.deepEqual(errors, [], name);
      await page.close();
    }
  } finally {
    await browser.close();
  }
});

test('client: a compactIds page resumes like a default one (ids by document order, shadow hosts included)', chromiumOnly, async () => {
  const html = await render('<ssr-list items="a,b,c"></ssr-list><ssr-card heading="Other"></ssr-card>', { compactIds: true });
  const browser = await chromium.launch();
  try {
    const { page, errors, define } = await servePage(browser, html);
    await page.evaluate(() => (window.before = [...document.querySelectorAll('li')]));
    await define();
    const waiting = () => page.evaluate(() => [...document.querySelectorAll('ssr-list, ssr-card, ssr-badge')].map((e) => `${e.localName}:${e.__lazy ? 'waiting' : 'awake'}`));
    assert.deepEqual(await waiting(), ['ssr-list:waiting', 'ssr-card:waiting', 'ssr-badge:waiting', 'ssr-card:waiting', 'ssr-badge:waiting']);
    assert.equal(await page.evaluate(() => document.querySelectorAll('ssr-card')[1].heading), 'Other');
    await page.click('body > ssr-card button');
    await page.evaluate(() => new Promise((r) => setTimeout(r, 10)));
    assert.deepEqual(await waiting(), ['ssr-list:waiting', 'ssr-card:waiting', 'ssr-badge:waiting', 'ssr-card:awake', 'ssr-badge:awake']);
    assert.equal(await page.evaluate(() => document.querySelectorAll('ssr-badge')[1].shadowRoot.querySelector('.n').textContent), '1');
    await page.evaluate(() => (document.querySelector('ssr-list').items = 'c,a'));
    await page.evaluate(() => new Promise((r) => setTimeout(r, 10)));
    assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('ssr-list li')].map((li) => li.textContent)), ['c', 'a']);
    assert.equal(await page.evaluate(() => document.querySelectorAll('ssr-list li')[1] === window.before[0]), true);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});

/** Serves `html` and the compiled fixtures to a fresh Chromium page; the components load on `define()`. */
async function servePage(browser, html) {
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const files = { '/runtime.js': readFileSync(new URL('../runtime.js', import.meta.url), 'utf8'), '/runtime-hydrate.js': readFileSync(new URL('../runtime-hydrate.js', import.meta.url), 'utf8') };
  files['/runtime-hot.js'] = readFileSync(new URL('../runtime-hot.js', import.meta.url), 'utf8');
  files['/hmr-live.js'] = readFileSync(new URL('../hmr-live.js', import.meta.url), 'utf8');
  const sources = compiledSources('/runtime.js');
  for (const tag in sources) files[`/${tag}.js`] = sources[tag];
  await page.route('http://rs.test/**', (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/') return route.fulfill({ contentType: 'text/html', body: `<!doctype html><html><head></head><body>${html}</body></html>` });
    return route.fulfill({ contentType: 'text/javascript', body: files[path] ?? '' });
  });
  await page.goto('http://rs.test/');
  const define = () => page.evaluate(() => Promise.all(['/ssr-badge.js', '/ssr-card.js', '/ssr-list.js', '/ssr-shop.js', '/ssr-live.js', '/ssr-deco.js', '/ssr-gauge.js', '/ssr-regular.js', '/ssr-mixed.js', '/ssr-nest.js'].map((f) => import(f))));
  const tick = () => page.evaluate(() => new Promise((r) => setTimeout(r, 20)));
  return { page, errors, define, tick };
}

test('server: a list with nothing to run on the client says how far it reaches', async () => {
  const html = await render('<ssr-shop></ssr-shop>');
  // Its first node's mark carries the list's last claim and how many nodes it spans.
  assert.match(html, /<ul><!--\^t\d+~\d+:\d+(\*\d+)?-->/);
  // Every mark, with `compactIds: false`.
  assert.match(await render('<ssr-shop></ssr-shop>', { compactIds: false }), /<ul><!--\^t\d+~\d+:\d+-->/);
  // Not when resuming is off: every component hydrates, so the list must too.
  assert.doesNotMatch(await render('<ssr-shop></ssr-shop>', { resumable: false }), /~\d+:\d+/);
});

test('client: a woken component keeps a server list as it is until the list changes', chromiumOnly, async () => {
  const browser = await chromium.launch();
  try {
    const { page, errors, define, tick } = await servePage(browser, await render('<ssr-shop></ssr-shop>'));
    await page.evaluate(() => (window.before = [...document.querySelectorAll('ssr-shop li')]));
    await define();
    await page.click('ssr-shop button');
    await tick();
    assert.equal(await page.textContent('ssr-shop button'), '1');
    // The list wasn't touched: it is regular, so only its first item carries the server's marks (the others are derived when the list changes).
    assert.equal(await page.evaluate(() => document.querySelectorAll('ssr-shop li[r\\:n]').length), 1);
    // Now it changes: the server's items are adopted in place, then moved.
    await page.evaluate(() => (document.querySelector('ssr-shop').items = 'ccc,a,bb,dddd'));
    await tick();
    const after = await page.evaluate(() => {
      const lis = [...document.querySelectorAll('ssr-shop li')];
      return {
        text: lis.map((li) => li.textContent),
        kept: [lis[0] === window.before[2], lis[1] === window.before[0], lis[2] === window.before[1]],
        marks: document.querySelectorAll('ssr-shop [r\\:n]').length,
        badges: lis.map((li) => li.querySelector('ssr-badge').count),
      };
    });
    assert.deepEqual(after, { text: ['ccc', 'a', 'bb', 'dddd'], kept: [true, true, true], marks: 0, badges: [3, 1, 2, 4] });
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});

test('client: events from before the runtime arrived are replayed once it has', chromiumOnly, async () => {
  const browser = await chromium.launch();
  try {
    let fired = false;
    const html = await render('<ssr-shop></ssr-shop>');
    const { page, errors, define, tick } = await servePage(browser, html);
    fired = await page.evaluate(() => !!document.__rsq);
    assert.equal(fired, true);
    await page.click('ssr-shop button');
    await page.click('ssr-shop button');
    assert.equal(await page.textContent('ssr-shop button'), '0');
    await define();
    await tick();
    assert.equal(await page.textContent('ssr-shop button'), '2');
    // And from then on, events go straight to the component.
    await page.click('ssr-shop button');
    await tick();
    assert.equal(await page.textContent('ssr-shop button'), '3');
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});

test('client: lazy define (wake) keeps waiting tags undefined until an event, a render or a replay needs them', anyEngine, async () => {
  const browser = await browserType.launch();
  try {
    const { page, errors, define, tick } = await servePage(browser, await render('<ssr-shop></ssr-shop>', { lazyDefine: 'wake' }));
    // An event from before the runtime: caught by the inline catcher, replayed once the tag is defined.
    await page.click('ssr-shop button');
    await define();
    await tick();
    const defined = () => page.evaluate(() => ({ shop: !!customElements.get('ssr-shop'), badge: !!customElements.get('ssr-badge'), css: document.querySelectorAll(':defined:not(li):not(ul):not(div):not(button)').length }));
    assert.equal(await page.textContent('ssr-shop button'), '1'); // replayed: the tag was defined to wake it
    assert.deepEqual((await defined()).badge, false); // the badges wait inside the kept list
    // Held back: a property set before the tag is defined survives the upgrade, and wakes it.
    const pending = await page.evaluate(() => {
      const badges = document.querySelectorAll('ssr-badge');
      badges[1].count = 42;
      return { ownProp: Object.prototype.hasOwnProperty.call(badges[1], 'count'), defined: !!customElements.get('ssr-badge'), matches: badges[0].matches(':defined') };
    });
    assert.deepEqual(pending, { ownProp: true, defined: false, matches: false });
    // Pending whenDefined resolves on wake: a click on a badge's host is not a handler event, so a render does it.
    await page.evaluate(() => { window.whenBadge = customElements.whenDefined('ssr-badge').then(() => (window.badgeDefined = true)); });
    await page.evaluate(() => (document.querySelector('ssr-shop').items = 'ccc,a,bb,dddd'));
    await tick();
    assert.equal((await defined()).badge, true); // the list changed: its templates carry the tag
    assert.equal(await page.evaluate(() => window.badgeDefined), true);
    assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('ssr-shop li')].map((li) => li.textContent + li.querySelector('ssr-badge').count)), ['ccc3', 'a1', 'bb2', 'dddd4']);
    await page.click('ssr-shop button');
    await tick();
    assert.equal(await page.textContent('ssr-shop button'), '2');
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});

test("server: lazyDefine is 'wake' by default; null and false opt out (renderer and render); resumable: false writes no ld", async () => {
  const wake = /<script type="rs\/state" e="click" ld="wake" lt="[^"]*ssr-shop[^"]*">/;
  const html = await renderDefault('<ssr-shop></ssr-shop>');
  assert.match(html, wake);
  assert.equal(html.replace(/ ld="wake" lt="[^"]*"/, ''), await render('<ssr-shop></ssr-shop>'), 'only the ld/lt attributes differ from the eager page');
  assert.doesNotMatch(await renderDefault('<ssr-shop></ssr-shop>', { lazyDefine: null }), / ld=/);
  assert.doesNotMatch(await renderDefault('<ssr-shop></ssr-shop>', { lazyDefine: false }), / ld=/);
  assert.match(await render('<ssr-shop></ssr-shop>', { lazyDefine: 'wake' }), wake);
  assert.doesNotMatch(await renderDefault('<ssr-shop></ssr-shop>', { resumable: false }), /rs\/state| ld=/);
  await assert.rejects(renderDefault('<ssr-shop></ssr-shop>', { lazyDefine: 'soon' }), TypeError);
});

test('client: a page rendered with the default options resumes, stays undefined, and replays a click', anyEngine, async () => {
  const browser = await browserType.launch();
  try {
    const html = await renderDefault('<ssr-shop></ssr-shop>');
    assert.match(html, / ld="wake" lt="/);
    const { page, errors, define, tick } = await servePage(browser, html);
    await page.click('ssr-shop button'); // before the runtime: caught by the inline catcher
    await define();
    await tick();
    assert.equal(await page.textContent('ssr-shop button'), '1', 'the click was replayed');
    assert.equal(await page.evaluate(() => !!customElements.get('ssr-badge')), false, 'the badges are still held back');
    await page.click('ssr-shop button');
    await tick();
    assert.equal(await page.textContent('ssr-shop button'), '2');
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});

test('client: lazy define (idle) defines the held-back tags when the browser is idle', anyEngine, async () => {
  const browser = await browserType.launch();
  try {
    const { page, errors, define } = await servePage(browser, await render('<ssr-shop></ssr-shop>', { lazyDefine: 'idle' }));
    await define();
    await page.waitForFunction(() => customElements.get('ssr-shop') && customElements.get('ssr-badge'));
    await page.click('ssr-shop button');
    await page.waitForFunction(() => document.querySelector('ssr-shop button').textContent === '1');
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});

test('client: lazy define (wake): componentOnReady, forceUpdate and @Methods on a held-back element define the tag and forward', anyEngine, async () => {
  const browser = await browserType.launch();
  try {
    const { page, errors, define } = await servePage(browser, await render('<ssr-gauge></ssr-gauge><ssr-gauge></ssr-gauge><div id="plain"></div>', { lazyDefine: 'wake' }));
    await define();
    const state = () => page.evaluate(() => ({ defined: !!customElements.get('ssr-gauge'), shim: Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'bump') !== undefined }));
    assert.deepEqual(await state(), { defined: false, shim: true });
    // The shim exists only for the held-back tag: other elements see what they saw before.
    assert.deepEqual(await page.evaluate(() => [typeof document.querySelector('#plain').bump, typeof document.querySelector('ssr-gauge').bump, document.querySelector('#plain').componentOnReady]), ['undefined', 'function', undefined]);
    assert.equal(await page.evaluate(() => { const d = document.querySelector('#plain'); d.bump = 5; return d.bump; }), 5); // assignment is an own property, as on any element
    // A public method: defines the tag, upgrades, forwards and returns the method's result.
    assert.equal(await page.evaluate(() => document.querySelectorAll('ssr-gauge')[1].bump(3)), 3);
    assert.deepEqual(await state(), { defined: true, shim: false });
    assert.equal(await page.evaluate(() => document.querySelectorAll('ssr-gauge')[1].textContent), '3');
    assert.equal(await page.evaluate(() => document.querySelectorAll('ssr-gauge')[0].textContent), '0');
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
  const b2 = await browserType.launch();
  try {
    // componentOnReady resolves after the upgrade, with the element.
    const { page, errors, define } = await servePage(b2, await render('<ssr-gauge></ssr-gauge>', { lazyDefine: 'wake' }));
    await define();
    assert.equal(await page.evaluate(async () => { const el = document.querySelector('ssr-gauge'); const r = await el.componentOnReady(); return r === el && !!customElements.get('ssr-gauge'); }), true);
    assert.deepEqual(errors, []);
    // forceUpdate of a held-back element defines the tag.
    const p2 = await servePage(b2, await render('<ssr-gauge></ssr-gauge>', { lazyDefine: 'wake' }));
    await p2.define();
    assert.equal(await p2.page.evaluate(async () => { const { forceUpdate } = await import('/runtime.js'); forceUpdate(document.querySelector('ssr-gauge')); return !!customElements.get('ssr-gauge'); }), true);
    assert.deepEqual(p2.errors, []);
  } finally {
    await b2.close();
  }
});

test('client: lazy define (wake): an instance created by app code is upgraded, and the observer goes away when nothing is held back', anyEngine, async () => {
  const browser = await browserType.launch();
  try {
    const { page, errors, define, tick } = await servePage(browser, await render('<ssr-gauge></ssr-gauge>', { lazyDefine: 'wake' }));
    await page.evaluate(() => {
      window.mo = 0;
      const Orig = MutationObserver;
      window.MutationObserver = class extends Orig { constructor(cb) { super(cb); window.mo++; window.last = this; const d = this.disconnect; this.disconnect = () => { window.mo--; return d.call(this); }; } };
    });
    await define();
    assert.equal(await page.evaluate(() => window.mo), 1);
    // innerHTML, createElement + append, importNode: none goes through the runtime's templates.
    await page.evaluate(() => {
      const el = document.createElement('ssr-gauge');
      el.id = 'made';
      document.body.append(el);
    });
    await tick();
    assert.deepEqual(await page.evaluate(() => ({ defined: !!customElements.get('ssr-gauge'), up: document.querySelector('#made').matches(':defined'), mo: window.mo })), { defined: true, up: true, mo: 0 });
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
  const b2 = await browserType.launch();
  try {
    // A subtree inserted as HTML, with the tag deep inside; and an element the page moves is not a reason to wait.
    const { page, errors, define, tick } = await servePage(b2, await render('<ssr-gauge></ssr-gauge>', { lazyDefine: 'wake' }));
    await define();
    // What the page adds is searched with one selector, whatever number of tags is held back.
    const selectors = await page.evaluate(async () => {
      const seen = new Set();
      for (const m of ['querySelector', 'querySelectorAll']) {
        const own = Element.prototype[m];
        Element.prototype[m] = function (s) { seen.add(s); return own.call(this, s); };
      }
      for (let i = 0; i < 3; i++) document.body.append(Object.assign(document.createElement('div'), { innerHTML: '<p><b>plain</b></p>' }));
      await new Promise((r) => setTimeout(r));
      return [...seen];
    });
    assert.deepEqual(selectors, [':not(:defined)']);
    assert.equal(await page.evaluate(() => !!customElements.get('ssr-gauge')), false);
    await page.evaluate(() => { const d = document.createElement('div'); d.innerHTML = '<p><ssr-gauge id="deep"></ssr-gauge></p>'; document.body.append(d); });
    await tick();
    assert.equal(await page.evaluate(() => document.querySelector('#deep').matches(':defined') && !!document.querySelector('#deep button')), true);
    assert.deepEqual(errors, []);
  } finally {
    await b2.close();
  }
});

test('client: lazy define (wake): a primary press wakes what its click would, the click only runs the handler', chromiumOnly, async () => {
  const browser = await chromium.launch();
  try {
    const { page, errors, define, tick } = await servePage(browser, await render('<ssr-gauge></ssr-gauge>'.repeat(3), { lazyDefine: 'wake' }));
    await define();
    const cdp = await page.context().newCDPSession(page);
    const documentListeners = async () => {
      const { result } = await cdp.send('Runtime.evaluate', { expression: 'document' });
      const { listeners } = await cdp.send('DOMDebugger.getEventListeners', { objectId: result.objectId });
      return listeners.map((l) => l.type).filter((t) => t === 'click' || t === 'pointerdown').sort();
    };
    const state = () => page.evaluate(() => ({ defined: !!customElements.get('ssr-gauge'), gauges: [...document.querySelectorAll('ssr-gauge')].map((e) => `${e.__lazy === false ? 'awake' : 'waiting'}:${e.textContent}`) }));
    const button = (i) => page.locator('ssr-gauge button').nth(i);
    assert.deepEqual(await documentListeners(), ['click', 'pointerdown']);
    // Not a primary press: nothing wakes.
    await button(0).click({ button: 'right' });
    await button(0).click({ button: 'middle' });
    await button(0).dispatchEvent('pointerdown', { button: 0, isPrimary: false, bubbles: true, composed: true });
    assert.deepEqual(await state(), { defined: false, gauges: ['waiting:0', 'waiting:0', 'waiting:0'] });
    // A window capture listener runs before the document's: what it sees of the click was done by the press.
    await page.evaluate(() => {
      window.seen = [];
      for (const type of ['pointerdown', 'click']) addEventListener(type, (e) => { const g = e.target.closest?.('ssr-gauge'); if (g) window.seen.push(`${type}:${g.__lazy === false}`); }, true);
    });
    await button(0).click({ delay: 50 });
    await tick();
    assert.deepEqual(await page.evaluate(() => window.seen), ['pointerdown:false', 'click:true']);
    assert.deepEqual(await state(), { defined: true, gauges: ['awake:1', 'waiting:0', 'waiting:0'] });
    // A press that ends elsewhere is no click: the component has woken, its handler has not run.
    await button(1).hover();
    await page.mouse.down();
    await page.mouse.move(0, 500);
    await page.mouse.up();
    await tick();
    assert.deepEqual(await state(), { defined: true, gauges: ['awake:1', 'awake:0', 'waiting:0'] });
    assert.deepEqual(await documentListeners(), ['click', 'pointerdown'], 'one still waits');
    // The keyboard clicks without a press: the click wakes, as before.
    await button(2).focus();
    await page.keyboard.press('Enter');
    await tick();
    assert.deepEqual(await state(), { defined: true, gauges: ['awake:1', 'awake:0', 'awake:1'] });
    assert.deepEqual(await documentListeners(), [], 'nothing waits');
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
  const b2 = await chromium.launch();
  try {
    // A touch: the pointerdown of a tap.
    const context = await b2.newContext({ hasTouch: true });
    const { page, errors, define, tick } = await servePage(context, await render('<ssr-gauge></ssr-gauge>', { lazyDefine: 'wake' }));
    await define();
    await page.evaluate(() => addEventListener('click', () => (window.awake = !!customElements.get('ssr-gauge')), true));
    await page.tap('ssr-gauge button');
    await tick();
    assert.equal(await page.evaluate(() => window.awake), true);
    assert.equal(await page.textContent('ssr-gauge button'), '1');
    assert.deepEqual(errors, []);
  } finally {
    await b2.close();
  }
});

test('client: lazy define (wake): the server instances present at load are not new elements', anyEngine, async () => {
  const browser = await browserType.launch();
  try {
    const { page, errors, define, tick } = await servePage(browser, await render('<ssr-gauge></ssr-gauge>', { lazyDefine: 'wake' }));
    await define();
    await tick();
    assert.equal(await page.evaluate(() => !!customElements.get('ssr-gauge')), false);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});

test('server: lazyDefine warns once when a <style> in the page uses :defined (both renderers)', async () => {
  const warnings = [];
  const orig = console.warn;
  console.warn = (m) => warnings.push(m);
  const key = Symbol.for('stencilrs.lazyDefine.definedWarned');
  try {
    delete globalThis[key];
    const page = '<style>ssr-card:not(:defined){visibility:hidden}</style><ssr-badge></ssr-badge>';
    await render(page, { lazyDefine: null });
    await render('<ssr-badge></ssr-badge>', { lazyDefine: 'wake' });
    assert.equal(warnings.length, 0); // no option, or no :defined
    await render(page, { lazyDefine: 'wake' });
    await render(page, { lazyDefine: 'wake' });
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /lazyDefine .*:defined/);
  } finally {
    console.warn = orig;
    delete globalThis[key];
  }
});

test('client: lazy define leaves a tag with an instance that must hydrate on load alone', anyEngine, async () => {
  const browser = await browserType.launch();
  try {
    // ssr-live binds a signal: it can't wait, so its tag is defined at once.
    const { page, errors, define } = await servePage(browser, await render('<ssr-live></ssr-live>', { lazyDefine: 'wake' }));
    await define();
    assert.equal(await page.evaluate(() => !!customElements.get('ssr-live')), true);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});

test('dev: the hot module warns about a mismatch and swaps a redefined component in place', chromiumOnly, async () => {
  const browser = await chromium.launch();
  try {
    const html = (await render(PAGE, { resumable: false })).replace(/<button([^>]*) r:n="5"/, '<button$1');
    const { page, errors, define, tick } = await servePage(browser, html);
    const warnings = [];
    page.on('console', (m) => m.type() === 'warning' && warnings.push(m.text()));
    await page.evaluate(() => import('/runtime-hot.js'));
    await define();
    await page.evaluate(() => document.querySelector('ssr-card').componentOnReady());
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /<ssr-card> rendered differently on the client than on the server/);
    // The same tag defined again: the live badge takes the new class's render.
    await page.evaluate(async () => {
      const { Base, define, template, t } = await import('/runtime.js');
      const tmpl = template('<em><!--rs--></em>', [[0, 0]], false, null);
      class Badge2 extends Base {
        render() {
          return t(tmpl, [`new ${this.count}`]);
        }
      }
      define(Badge2, { tag: 'ssr-badge', scoped: false, shadow: true, members: { count: [129, 'count'] } });
    });
    await page.click('ssr-card button');
    await tick();
    assert.equal(await page.evaluate(() => document.querySelector('ssr-badge').shadowRoot.querySelector('em').textContent), 'new 1');
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});

test('a signal passed to the template follows it: server value, then bound on load without a render', chromiumOnly, async () => {
  const html = await render('<ssr-live></ssr-live>');
  // Bound parts must be bound on load, so the component doesn't wait (`s-rh`); nothing watches on the server.
  assert.match(html, /<ssr-live class="[^"]*" s-rs="1" s-rh><p class="on" r:n="[\d,]+"><!--\^t\d+-->on<!--\^\d+--><\/p>/);
  assert.equal(globalThis.__ssrLive.watchers, 0);
  const browser = await chromium.launch();
  try {
    const { page, errors, define, tick } = await servePage(browser, html);
    await page.evaluate(() => (window.before = document.querySelector('ssr-live p')));
    await define();
    await tick();
    const state = () =>
      page.evaluate(() => {
        const p = document.querySelector('ssr-live p');
        return { text: p.textContent, cls: p.className, same: p === window.before, watchers: globalThis.__ssrLive.watchers };
      });
    // One subscription for the signal, however many parts show it (the text and the class).
    assert.deepEqual(await state(), { text: 'on', cls: 'on', same: true, watchers: 1 });
    await page.evaluate(() => (globalThis.__ssrLive.value = 'off'));
    assert.deepEqual(await state(), { text: 'off', cls: 'off', same: true, watchers: 1 });
    // Removed from the page, it lets go of the signal.
    await page.evaluate(() => document.querySelector('ssr-live').remove());
    assert.equal((await page.evaluate(() => globalThis.__ssrLive.watchers)), 0);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});

test('server: a third-party field, method and accessor decorator run on the server', async () => {
  globalThis.__decoLog.length = 0;
  const html = strip(await render('<ssr-deco></ssr-deco>', { resumable: false }));
  assert.match(html, /<p[^>]*>init\|HI INIT!\|4<\/p>/);
  // the initializers went through the decorator's setter, before connectedCallback
  assert.deepEqual(globalThis.__decoLog.slice(0, 3), ['set label=init', 'set n=2', 'connected']);
});

test('client: a server-rendered element upgrades with its decorated accessors in place', chromiumOnly, async () => {
  const browser = await chromium.launch();
  try {
    const { page, errors, define, tick } = await servePage(browser, await render('<ssr-deco></ssr-deco>', { resumable: false }));
    // not upgraded yet: no accessor, no own property
    assert.equal(await page.evaluate(() => document.querySelector('ssr-deco').label), undefined);
    await define();
    await tick();
    assert.deepEqual(
      await page.evaluate(() => {
        const el = document.querySelector('ssr-deco');
        const d = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'label');
        return {
          own: Object.hasOwn(el, 'label') || Object.hasOwn(el, 'n'),
          accessor: typeof d.get === 'function' && typeof d.set === 'function',
          label: el.label,
          hello: el.hello(),
          twin: el.twin,
          text: el.textContent,
          log: globalThis.__decoLog,
        };
      }),
      {
        own: false,
        accessor: true,
        label: 'init',
        hello: 'HI INIT!',
        twin: 4,
        text: 'init|HI INIT!|4',
        // the initializers reached the setter in the constructor, before connectedCallback
        log: ['set label=init', 'set n=2', 'connected'],
      },
    );
    // writing through the accessor is the decorator's, the component renders what it reads
    await page.evaluate(() => (document.querySelector('ssr-deco').n = 5));
    assert.equal(await page.evaluate(() => document.querySelector('ssr-deco').twin), 10);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});

// ---------------------------------------------------------------------------------------------
// compactIds: true also leaves out the marks of a regular list's entries after the first.

const LISTS = /~\d+:\d+\*(\d+)/g;
const lensOf = (html) => [...html.matchAll(LISTS)].map((m) => +m[1]);
const bare = (html) => html.replace(/<script type="rs\/state".*$/s, '');

test('server: a regular list (every entry one element, claims in arithmetic) writes the marks of its first entry only', async () => {
  const html = await render('<ssr-regular items="a,bb,ccc,dddd"></ssr-regular>', { compactIds: true });
  assert.deepEqual(lensOf(html), [4]);
  // Entry 0 has its start, its claims and its marker; entries 1.. are the bare elements.
  assert.match(html, /<ul><!--\^t6~21:6\*4--><ssr-badge class="hydrated" r:n="20,21" s-rs>.*?<\/ssr-badge><!--\^7--><ssr-badge class="hydrated" s-rs>/);
  assert.equal((bare(html).match(/<ssr-badge [^>]*r:n=/g) || []).length, 1);
  // The same list with only the ids compact keeps every mark, and is longer.
  const ids = await render('<ssr-regular items="a,bb,ccc,dddd"></ssr-regular>', { compactIds: 'ids' });
  assert.deepEqual(lensOf(ids), []);
  assert.equal((bare(ids).match(/<ssr-badge [^>]*r:n=/g) || []).length, 4);
  assert.ok(html.length < ids.length - 60);
  // Without resuming nothing is skipped, so nothing is left out either.
  assert.deepEqual(lensOf(await render('<ssr-regular></ssr-regular>', { compactIds: true, resumable: false })), []);
});

test('server: lists that are not regular, empty or one entry long keep every mark', async () => {
  // Entries of two shapes (a different number of claims each).
  const mixed = await render('<ssr-mixed></ssr-mixed>', { compactIds: true });
  assert.deepEqual(lensOf(mixed), []);
  assert.equal(mixed, (await render('<ssr-mixed></ssr-mixed>', { compactIds: 'ids' })));
  // Empty and one entry.
  const few = await render('<ssr-regular items=""></ssr-regular><ssr-regular items="x"></ssr-regular>', { compactIds: true });
  assert.deepEqual(lensOf(few), []);
  assert.match(few, /<ul><!--\^4--><\/ul>/);
  // Lists in a list: the outer one is regular when its entries are the same size, the inner ones too; with entries of other
  // sizes the outer keeps its marks and the inner ones are still regular.
  assert.deepEqual(lensOf(await render('<ssr-nest></ssr-nest>', { compactIds: true })), [3, 2, 2, 2]);
  assert.deepEqual(lensOf(await render('<ssr-nest rows="ab,c,def"></ssr-nest>', { compactIds: true })), [2, 3]);
});

/** Loads `html`, defines the components, and returns the page and what a test needs to look at it. */
async function resumed(browser, html) {
  const { page, errors, define, tick } = await servePage(browser, html);
  await define();
  await tick();
  return { page, errors, tick };
}
const items = (page, sel) => page.evaluate((q) => [...document.querySelectorAll(q)].map((e) => e.localName + ':' + (e.shadowRoot ? e.shadowRoot.textContent : e.textContent)), sel);

test('client: a regular list is the same page with and without its marks, until it changes and after (add, remove, move)', chromiumOnly, async () => {
  const browser = await chromium.launch();
  try {
    const page = '<ssr-regular items="a,bb,ccc,dddd"></ssr-regular><ssr-regular items=""></ssr-regular>';
    const small = await render(page, { compactIds: true });
    const full = await render(page, { compactIds: 'ids' });
    assert.deepEqual(lensOf(small), [4]);
    const steps = ['dddd,a', 'a,bb,ccc,dddd,eeeee,ffffff', 'ccc', '', 'x,yy,zzz,wwww,v', 'a,bb,ccc,dddd'];
    const run = async (html) => {
      const { page: p, errors, tick } = await servePage(browser, html);
      await p.evaluate(() => (window.before = [...document.querySelectorAll('ssr-badge')]));
      await p.evaluate(() => Promise.all(['/ssr-badge.js', '/ssr-regular.js'].map((f) => import(f))));
      await tick();
      const log = [];
      // Nobody woke: every host waits, the cards' badges included, and the server's nodes are still there.
      log.push(await p.evaluate(() => [...document.querySelectorAll('ssr-regular, ssr-badge')].map((e) => !!e.__lazy)));
      await p.click('ssr-regular button');
      await tick();
      log.push(await p.evaluate(() => [...document.querySelectorAll('ssr-regular, ssr-badge')].map((e) => !!e.__lazy)));
      for (const step of steps) {
        await p.evaluate((v) => (document.querySelector('ssr-regular').items = v), step);
        await tick();
        log.push(await p.evaluate(() => ({
          badges: [...document.querySelectorAll('ssr-regular:first-of-type ssr-badge')].map((b) => b.shadowRoot.querySelector('.n').textContent),
          kept: [...document.querySelectorAll('ssr-regular:first-of-type ssr-badge')].map((b) => window.before.indexOf(b)),
          marks: document.querySelectorAll('ssr-regular ul [r\\:n]').length,
          comments: (document.querySelector('ssr-regular ul').innerHTML.match(/<!--/g) || []).length,
          html: document.querySelector('ssr-regular').innerHTML.replace(/ s-rs/g, ''),
        })));
      }
      await p.evaluate(() => document.querySelectorAll('ssr-regular')[1].items = 'p,qq,rrr');
      await tick();
      log.push(await p.evaluate(() => [...document.querySelectorAll('ssr-regular')[1].querySelectorAll('ssr-badge')].map((b) => b.shadowRoot.querySelector('.n').textContent)));
      assert.deepEqual(errors, []);
      return log;
    };
    const a = await run(small);
    const b = await run(full);
    assert.deepEqual(a, b);
    // Only the first host woke on the click; its entries kept their nodes through the moves.
    assert.deepEqual(a[0], [true, true, true, true, true, true]);
    assert.deepEqual(a[1], [false, true, true, true, true, true]);
    assert.deepEqual(a[2].badges, ['4', '1']);
    assert.deepEqual(a[2].kept, [3, 0]);
    assert.equal(a[2].marks, 0);
    assert.deepEqual(a[3].kept.slice(0, 4), [0, -1, -1, 3]); // `bb` and `ccc` went in step 1
    assert.equal(a[3].badges.length, 6);
    assert.deepEqual(a[5].badges, []);
    assert.deepEqual(a.at(-1), ['1', '2', '3']);
  } finally {
    await browser.close();
  }
});

test('client: lists in a list, and a list of entries of two shapes, resume like the full marks', chromiumOnly, async () => {
  const browser = await chromium.launch();
  try {
    for (const [tag, page, mutate] of [
      ['ssr-nest', '<ssr-nest></ssr-nest>', ['ab,cd,ef', 'ef,ab', 'ab,cd,ef,gh', 'x,yy']],
      ['ssr-nest', '<ssr-nest rows="ab,c,def"></ssr-nest>', ['def,c,ab', 'ab']],
      ['ssr-mixed', '<ssr-mixed></ssr-mixed>', ['dddd,a', 'a,bb,ccc,dddd,eeeee']],
    ]) {
      const prop = tag === 'ssr-nest' ? 'rows' : 'items';
      const out = [];
      for (const compact of [true, 'ids']) {
        const { page: p, errors, tick } = await servePage(browser, await render(page, { compactIds: compact }));
        await p.evaluate(() => Promise.all(['/ssr-badge.js', '/ssr-nest.js', '/ssr-mixed.js'].map((f) => import(f))));
        await tick();
        const log = [];
        for (const v of mutate) {
          await p.evaluate(([t, k, val]) => (document.querySelector(t)[k] = val), [tag, prop, v]);
          await tick();
          log.push(await p.evaluate(() => document.querySelector('ssr-nest, ssr-mixed').innerHTML.replace(/ s-rs/g, '').replace(/<!--\^[^>]*-->/g, '').replace(/ r:n="[^"]*"(="")?/g, '').replace(/(<ssr-badge class="hydrated")=""/g, '$1')));
        }
        assert.deepEqual(errors, []);
        out.push(log);
      }
      assert.deepEqual(out[0], out[1], `${tag} ${page}`);
    }
  } finally {
    await browser.close();
  }
});

test('client: entries added after the list was resumed keep every server node, as do entries removed from its middle', chromiumOnly, async () => {
  const browser = await chromium.launch();
  try {
    const page = '<ssr-regular items="a,bb,ccc,dddd,eeeee"></ssr-regular>';
    const seen = [];
    for (const compact of [true, 'ids']) {
      const { page: p, errors, tick } = await servePage(browser, await render(page, { compactIds: compact }));
      await p.evaluate(() => (window.before = [...document.querySelectorAll('ssr-badge')]));
      await p.evaluate(() => Promise.all(['/ssr-badge.js', '/ssr-regular.js'].map((f) => import(f))));
      await tick();
      const kept = () => p.evaluate(() => [...document.querySelectorAll('ssr-badge')].map((b) => window.before.indexOf(b) + ':' + b.shadowRoot.querySelector('.n').textContent));
      const log = [];
      await p.evaluate(() => (document.querySelector('ssr-regular').items = 'a,bb,ccc,dddd,eeeee,ffffff,ggggggg'));
      await tick();
      log.push(await kept());
      await p.evaluate(() => (document.querySelector('ssr-regular').items = 'a,ccc,eeeee,ggggggg'));
      await tick();
      log.push(await kept());
      assert.deepEqual(errors, []);
      seen.push(log);
    }
    assert.deepEqual(seen[0], seen[1]);
    assert.deepEqual(seen[0][0], ['0:1', '1:2', '2:3', '3:4', '4:5', '-1:6', '-1:7']);
    assert.deepEqual(seen[0][1], ['0:1', '2:3', '4:5', '-1:7']);
  } finally {
    await browser.close();
  }
});

test('client: a 300-entry regular list reversed after resume keeps all its server nodes', chromiumOnly, async () => {
  const browser = await chromium.launch();
  try {
    const names = Array.from({ length: 300 }, (_, i) => 'n' + i.toString(36).padStart(3, '0'));
    const html = await render(`<ssr-regular items="${names.join(',')}"></ssr-regular>`, { compactIds: true });
    assert.deepEqual(lensOf(html), [300]);
    const { page, errors, tick } = await servePage(browser, html);
    await page.evaluate(() => (window.before = [...document.querySelectorAll('ssr-badge')]));
    await page.evaluate(() => Promise.all(['/ssr-badge.js', '/ssr-regular.js'].map((f) => import(f))));
    await tick();
    await page.evaluate((v) => (document.querySelector('ssr-regular').items = v), names.slice().reverse().join(','));
    await tick();
    const kept = await page.evaluate(() => [...document.querySelectorAll('ssr-badge')].map((b) => window.before.indexOf(b)));
    assert.deepEqual(kept, Array.from({ length: 300 }, (_, i) => 299 - i));
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});
