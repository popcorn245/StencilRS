// `shadowStyleLinks` in the browser PW_BROWSER names (Chromium by default): a page whose shadow roots link their styles is styled by
// them, hydrates exactly like the page with inline styles (every server node adopted, the click works, no errors), and `sty-id` stays on the link.
// CI runs it in Firefox and WebKit too (the `browsers` job).
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';

import { browserType, skipReason } from './browser-engine.mjs';
import { stencilEngine } from '../express.js';
import { ISLAND_A, ISLAND_B, SHELL } from './fixtures/islands/build.mjs';
import { buildFixture } from './fixtures/islands/setup.mjs';

const skip = skipReason;

const built = await buildFixture({ client: true });
const clientJs = readFileSync(`${built.client}/components.js`, 'utf8');
const options = { renderOptions: { buildId: 'b' } };
const plain = stencilEngine({ hydrate: built.hydrate, ...options });
const linked = stencilEngine({ hydrate: built.hydrate, shadowStyleLinks: { minUses: 1 }, ...options });
const guarded = stencilEngine({ hydrate: built.hydrate, shadowStyleLinks: { minUses: 1, guard: true }, ...options });
const byDefault = stencilEngine({ hydrate: built.hydrate, ...options }); // no `shadowStyleLinks`: the default, once its sheets are mounted
const islands = stencilEngine({ hydrate: built.hydrate, islands: true, shadowStyleLinks: { minUses: 1 }, renderCache: true, ...options });
after(() => Promise.all([plain.close(), linked.close(), guarded.close(), byDefault.close(), islands.close()]));

const dir = mkdtempSync(join(tmpdir(), 'shadow-links-hydrate-'));
const write = (name, html) => {
  const file = join(dir, name);
  writeFileSync(file, html);
  return file;
};
const page = (body) => `<!doctype html><html><head><meta charset="utf-8"><title>links</title></head><body>${body}</body></html>`;
const render = (engine, file) => new Promise((ok, no) => engine(file, {}, (e, h) => (e ? no(e) : ok(h))));

function mark(doc) {
  const nodes = [];
  const visit = (root) => {
    for (const el of root.querySelectorAll('*')) {
      if (['script', 'style', 'link'].includes(el.localName)) continue;
      nodes.push(el);
      if (el.shadowRoot) visit(el.shadowRoot);
    }
  };
  visit(doc.body);
  doc.defaultView.__server = nodes;
  return nodes.length;
}
function report(doc) {
  const sig = (node) => {
    if (node.nodeType === 3) return node.nodeValue.trim() ? JSON.stringify(node.nodeValue.trim()) : '';
    if (node.nodeType !== 1 || ['style', 'script', 'link'].includes(node.localName)) return '';
    const attrs = [...node.attributes].filter((a) => !['s-id', 'c-id', 'data-island', 'data-client'].includes(a.name)).map((a) => `${a.name}=${a.value.split(/\s+/).sort().join('.')}`).sort().join(' ');
    return `<${node.localName} ${attrs}${node.shadowRoot ? ' #shadow' : ''}>${[...(node.shadowRoot?.childNodes ?? []), ...node.childNodes].map(sig).join('')}</>`;
  };
  const roots = [...doc.querySelectorAll('isl-counter')].map((c) => c.shadowRoot);
  const server = doc.defaultView.__server;
  return {
    sig: sig(doc.body),
    lost: server.filter((n) => !n.isConnected).length,
    notHydrated: [...doc.querySelectorAll('isl-counter, isl-tag')].filter((h) => !h.classList.contains('hydrated')).length,
    leftover: doc.querySelectorAll('[s-id],[c-id]').length,
    links: roots.map((r) => [...r.querySelectorAll('link[rel=stylesheet][sty-id]')].map((l) => l.getAttribute('sty-id')).join()),
    guards: roots.map((r) => [...r.querySelectorAll('style[sty-id]')].filter((e) => e.textContent.includes('visibility:hidden')).length),
    visibility: roots.map((r) => getComputedStyle(r.querySelector('.box')).visibility),
    borders: roots.map((r) => getComputedStyle(r.querySelector('.box')).borderTopWidth),
  };
}
async function click(doc) {
  const texts = () => [...doc.querySelectorAll('isl-counter')].map((c) => c.shadowRoot.querySelector('button').textContent.trim());
  const before = texts();
  for (const c of doc.querySelectorAll('isl-counter')) c.shadowRoot.querySelector('button').click();
  // wait for the re-render rather than a fixed delay (WebKit on CI can take longer than 100 ms); give up after 5 s
  for (let t = 0; t < 5000 && texts().some((v, i) => v === before[i]); t += 25) await new Promise((r) => setTimeout(r, 25));
  return texts();
}

const visit = async (browser, html, store, { sheetStatus = 200 } = {}) => {
  const ctx = await browser.newContext();
  const tab = await ctx.newPage();
  const errors = [];
  const sheets = [];
  tab.on('pageerror', (e) => errors.push(e.message));
  await tab.route('http://isl.test/**', (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/') return route.fulfill({ contentType: 'text/html', body: html });
    if (path === '/components.js') return route.fulfill({ contentType: 'text/javascript', body: clientJs });
    const css = store?.get(path.replace(store.base, ''));
    if (css !== undefined) {
      sheets.push(path);
      if (sheetStatus !== 200) return route.fulfill({ status: sheetStatus, body: '' });
      return route.fulfill({ contentType: 'text/css', body: css });
    }
    return route.fulfill({ status: 404, body: '' });
  });
  await tab.goto('http://isl.test/');
  const marked = await tab.evaluate(`(${mark})(document)`);
  const styled = await tab.evaluate(`(${report})(document)`); // before the client runs: what the server's links give
  await tab.addScriptTag({ type: 'module', content: "import '/components.js';" });
  await tab.waitForFunction(() => [...document.querySelectorAll('isl-counter')].every((c) => c.shadowRoot?.querySelector('button')), null, { timeout: 30_000 });
  // the server's buttons exist before hydration: wait until every host has hydrated (its listeners are attached) before clicking;
  // a timeout here falls through so the notHydrated assertion reports it
  await tab.waitForFunction(() => [...document.querySelectorAll('isl-counter, isl-tag')].every((h) => h.classList.contains('hydrated')), null, { timeout: 30_000 }).catch(() => {});
  await tab.waitForTimeout(300);
  const state = await tab.evaluate(`(${report})(document)`);
  const clicked = await tab.evaluate(`(${click})(document)`);
  await ctx.close();
  return { marked, styled, state, clicked, errors, sheets: [...new Set(sheets)] };
};

test('linked shadow styles style the page, and it hydrates like the inline one', { skip }, async () => {
  const file = write('plain.html', page(SHELL(ISLAND_A, ISLAND_B)));
  const [inline, withLinks] = [await render(plain, file), await render(linked, file)];
  assert.match(inline, /<style sty-id="sc-isl-counter/);
  assert.doesNotMatch(withLinks, /<template shadowrootmode="open"[^>]*><style/);
  assert.match(withLinks, /<link rel="stylesheet" href="\/c\/sc-isl-counter\.[0-9a-f]+\.css" sty-id="sc-isl-counter/);

  const browser = await browserType.launch();
  try {
    const a = await visit(browser, inline, null);
    const b = await visit(browser, withLinks, linked.shadowStyles);
    for (const r of [a, b]) {
      assert.deepEqual(r.errors, []);
      assert.equal(r.state.lost, 0, 'every server node was adopted, none re-rendered');
      assert.equal(r.state.notHydrated, 0);
      assert.equal(r.state.leftover, 0);
      assert.deepEqual(r.clicked, ['A: 2', 'B: 6']);
    }
    assert.equal(b.state.sig, a.state.sig, 'the hydrated DOM is the same');
    assert.equal(b.marked, a.marked);
    assert.equal(b.styled.links.length, 2);
    assert.ok(b.styled.links.every((l) => l.startsWith('sc-isl-counter')), `sty-id stays on the link: ${b.styled.links}`);
    assert.deepEqual(b.styled.borders, ['1px', '1px'], 'the linked sheet styles the shadow roots before any script ran');
    assert.equal(b.sheets.length, 1, 'one request for the two roots');
  } finally {
    await browser.close();
  }
});

test('guard: the root is hidden until its sheet applies, and nothing stays hidden after hydration', { skip }, async () => {
  const file = write('guard.html', page(SHELL(ISLAND_A, ISLAND_B)));
  const [inline, html] = [await render(plain, file), await render(guarded, file)];
  assert.match(html, /<template shadowrootmode="open"[^>]*><style sty-id="sc-isl-counter">:host\{visibility:hidden\}<\/style><link rel="stylesheet" href="\/c\/sc-isl-counter\.[0-9a-f]+\.css" sty-id="sc-isl-counter">/);
  assert.match(guarded.shadowStyles.get(html.match(/href="\/c\/([^"]+)"/)[1]), /^:host\{visibility:inherit\}/);
  const browser = await browserType.launch();
  try {
    const a = await visit(browser, inline, null);
    const b = await visit(browser, html, guarded.shadowStyles);
    assert.deepEqual(b.errors, []);
    assert.deepEqual(b.styled.visibility, ['visible', 'visible'], 'the sheet undid the guard before any script ran');
    assert.deepEqual(b.styled.borders, ['1px', '1px']);
    assert.equal(b.state.lost, 0);
    assert.equal(b.state.notHydrated, 0);
    assert.deepEqual(b.clicked, ['A: 2', 'B: 6']);
    assert.equal(b.state.sig, a.state.sig, 'the hydrated DOM is the same as the inline page');
    assert.deepEqual(b.state.guards, [0, 0], 'the client removed the guard with its own sheet');
    assert.deepEqual(b.state.visibility, ['visible', 'visible']);
    // the sheet never arrives: the client adopts its own and drops the guard, so hydration still shows the page
    const c = await visit(browser, html, guarded.shadowStyles, { sheetStatus: 404 });
    assert.deepEqual(c.state.visibility, ['visible', 'visible'], 'hydration shows the page even if the sheet failed');
    assert.deepEqual(c.state.guards, [0, 0]);
    assert.deepEqual(c.state.borders, ['1px', '1px']);
  } finally {
    await browser.close();
  }
});

test('an islands view with the render cache: the page of a cache hit hydrates the same', { skip }, async () => {
  const file = write('islands.html', page(SHELL(`<stencil-island name="a" client="visible">${ISLAND_A}</stencil-island>`, `<stencil-island name="b">${ISLAND_B}</stencil-island>`)));
  const first = await render(islands, file);
  islands.shadowStyles.sheets.clear(); // the store lost its sheets: a hit must not leave the page without them
  const again = await render(islands, file);
  assert.equal(again, first);
  const browser = await browserType.launch();
  try {
    const r = await visit(browser, again, islands.shadowStyles);
    assert.deepEqual(r.errors, []);
    assert.equal(r.state.lost, 0);
    assert.equal(r.state.notHydrated, 0);
    assert.deepEqual(r.clicked, ['A: 2', 'B: 6']);
    assert.deepEqual(r.styled.borders, ['1px', '1px']);
  } finally {
    await browser.close();
  }
});

test('a streamed islands page (in order and out of order) links its sheets and hydrates the same', { skip }, async () => {
  const file = write('stream.html', page(SHELL(`<stencil-island name="a" client="visible">${ISLAND_A}</stencil-island>`, `<stencil-island name="b">${ISLAND_B}</stencil-island>`)));
  const browser = await browserType.launch();
  try {
    for (const mode of ['in-order', 'out-of-order']) {
      let html = '';
      for await (const chunk of islands.stream(file, { stencilCache: false }, { mode })) html += chunk;
      assert.doesNotMatch(html, /<template shadowrootmode="open"[^>]*><style/, mode);
      assert.match(html, /<link rel="stylesheet" href="\/c\/sc-isl-counter/, mode);
      const r = await visit(browser, html, islands.shadowStyles);
      assert.deepEqual(r.errors, [], mode);
      assert.equal(r.state.lost, 0, mode);
      assert.equal(r.state.notHydrated, 0, mode);
      assert.deepEqual(r.clicked, ['A: 2', 'B: 6'], mode);
      assert.deepEqual(r.state.borders, ['1px', '1px'], mode);
    }
  } finally {
    await browser.close();
  }
});

test('default (no option, sheets mounted): shared guarded sheets load and hydration matches the inline page', { skip }, async () => {
  byDefault.shadowStyles.middleware(); // the app's `app.use(base, middleware())`
  const file = write('default.html', page(SHELL(ISLAND_A, ISLAND_B) + ISLAND_B));
  const [inline, html] = [await render(plain, file), await render(byDefault, file)];
  assert.match(html, /<template shadowrootmode="open"[^>]*><style sty-id="sc-isl-counter">:host\{visibility:hidden\}<\/style><link rel="stylesheet" href="\/c\/sc-isl-counter\.[0-9a-f]+\.css" sty-id="sc-isl-counter">/, 'three isl-counter roots: linked and guarded');
  const browser = await browserType.launch();
  try {
    const a = await visit(browser, inline, null);
    const b = await visit(browser, html, byDefault.shadowStyles);
    assert.deepEqual(b.errors, []);
    assert.equal(b.state.lost, 0);
    assert.equal(b.state.notHydrated, 0);
    assert.equal(b.state.sig, a.state.sig);
    assert.ok(b.state.visibility.every((v) => v === 'visible'));
  } finally {
    await browser.close();
  }
});
