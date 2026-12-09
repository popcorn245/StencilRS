import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createShadowStyleStore, externalizeShadowStyles } from '../ssr-shadow-styles.js';

const page = (n) =>
  `<!doctype html><html><head><style sty-id="sc-x">.a{b:c}</style></head><body>` +
  Array.from({ length: n }, (_, i) => `<my-item><template shadowrootmode="open"><style sty-id="sc-my-item">:host{color:red}</style><slot></slot></template>${i}</my-item>`).join('') +
  `<my-other><template shadowrootmode="open" shadowrootdelegatesfocus><style sty-id="sc-my-other">p{margin:0}</style><style sty-id="sc-extra">q{}</style><p></p></template></my-other></body></html>`;

test('shadow root styles become links, head styles stay', () => {
  const store = createShadowStyleStore({ base: '/c/' });
  const { html, files } = externalizeShadowStyles(page(3), store);
  assert.equal(files.length, 3);
  assert.equal((html.match(/<style /g) ?? []).length, 1); // the head's scoped style only
  assert.match(html, /<head><style sty-id="sc-x">\.a\{b:c\}<\/style><\/head>/);
  assert.equal((html.match(/<link rel="stylesheet" href="\/c\/sc-my-item\.[0-9a-f]+\.css" sty-id="sc-my-item">/g) ?? []).length, 3);
  assert.match(html, /<template shadowrootmode="open" shadowrootdelegatesfocus><link[^>]*sc-my-other[^>]*><link[^>]*sc-extra[^>]*><p>/);
  const file = files.find((f) => f.startsWith('sc-my-item'));
  assert.equal(store.get(file), ':host{color:red}');
});

test('the name changes with the content, and is stable for the same content', () => {
  const store = createShadowStyleStore();
  assert.equal(store.add('a', 'x{}'), store.add('a', 'x{}'));
  assert.notEqual(store.add('a', 'x{}'), store.add('a', 'y{}'));
});

test('preload adds one tag per sheet to the head', () => {
  const store = createShadowStyleStore();
  const { html } = externalizeShadowStyles(page(5), store, { preload: true });
  assert.equal((html.match(/<link rel="preload" as="style"/g) ?? []).length, 3);
  assert.ok(html.indexOf('rel="preload"') < html.indexOf('</head>'));
});

test('middleware serves a sheet immutable and 404s an unknown one', () => {
  const store = createShadowStyleStore();
  const { files } = externalizeShadowStyles(page(1), store);
  const run = (url) => {
    const out = {};
    store.middleware()({ url }, { writeHead: (status, h) => ((out.status = status), (out.headers = h), { end: (b) => (out.body = b) }) }, () => (out.next = true));
    return out;
  };
  const hit = run(`/${files[0]}`);
  assert.equal(hit.status, 200);
  assert.match(hit.headers['cache-control'], /immutable/);
  assert.equal(run('/nope.css').next, true);
});

test('a page without shadow roots is returned as it was', () => {
  const store = createShadowStyleStore();
  const html = '<html><head><style sty-id="a">x{}</style></head><body></body></html>';
  assert.equal(externalizeShadowStyles(html, store).html, html);
});

test('minUses keeps one-off sheets inline and links the repeated ones', () => {
  const store = createShadowStyleStore();
  const { html, files } = externalizeShadowStyles(page(3), store, { minUses: 2 });
  assert.equal(files.length, 1); // sc-my-item (3 roots); sc-my-other and sc-extra start one root each
  assert.match(html, /<template shadowrootmode="open" shadowrootdelegatesfocus><style sty-id="sc-my-other">p\{margin:0\}<\/style><style sty-id="sc-extra">q\{\}<\/style><p>/);
  assert.equal((html.match(/<link rel="stylesheet"/g) ?? []).length, 3);
});

test('base must be a path prefix', () => {
  assert.throws(() => createShadowStyleStore({ base: 'c/' }), TypeError);
});

// The engine option, on a real hydrate app (the islands fixture).
test('stencilEngine({ shadowStyleLinks }): shadow root styles become links, sheets are served, default output is unchanged', async () => {
  const { mkdtempSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { stencilEngine } = await import('../express.js');
  const { buildFixture } = await import('./fixtures/islands/setup.mjs');
  const { ISLAND_A } = await import('./fixtures/islands/build.mjs');
  const built = await buildFixture();
  const view = join(mkdtempSync(join(tmpdir(), 'shadow-links-')), 'page.html');
  writeFileSync(view, `<!doctype html><html><head><title>t</title></head><body>${ISLAND_A}</body></html>`);
  const render = (engine) => new Promise((resolve, reject) => engine(view, {}, (err, html) => (err ? reject(err) : resolve(html))));
  const plain = stencilEngine({ hydrate: built.hydrate, shadowStyleLinks: false });
  const linked = stencilEngine({ hydrate: built.hydrate, shadowStyleLinks: { minUses: 1, preload: true } });
  try {
    const before = await render(plain);
    const after = await render(linked);
    assert.equal(plain.shadowStyles, null);
    const inShadow = (html) => [...html.matchAll(/<template shadowrootmode="open"[^>]*><style sty-id="[^"]+">/g)];
    assert.ok(inShadow(before).length > 0, 'the fixture has a shadow component with CSS');
    assert.equal(inShadow(after).length, 0);
    assert.match(after, /<template shadowrootmode="open"[^>]*><link rel="stylesheet" href="\/c\/[^"]+\.css" sty-id="/);
    assert.match(after, /<link rel="preload" as="style" href="\/c\//);
    assert.ok(linked.shadowStyles.sheets.size > 0);
  } finally {
    await Promise.all([plain.close(), linked.close()]);
  }
});

// ---------------------------------------------------------------------------------------------------------------------
// The pass itself.

// The regex implementation of the prototype, kept here as the reference the scanner must equal.
const reference = (html, store, { minUses = 1 } = {}) => {
  const ROOT = /(<template shadowrootmode="[a-z]+"[^>]*>)((?:<style sty-id="[^"]+">[^]*?<\/style>)+)/g;
  const STYLE = /<style sty-id="([^"]+)">([^]*?)<\/style>/g;
  const counts = new Map();
  for (const [, , styles] of html.matchAll(ROOT)) for (const [, id, css] of styles.matchAll(STYLE)) counts.set(id + css, (counts.get(id + css) ?? 0) + 1);
  return html.replace(ROOT, (_, open, styles) => {
    let links = '';
    for (const [whole, id, css] of styles.matchAll(STYLE)) {
      if (counts.get(id + css) < minUses) links += whole;
      else links += `<link rel="stylesheet" href="${store.base}${store.add(id, css)}" sty-id="${id}">`;
    }
    return open + links;
  });
};

test('the scanner writes what the prototype\'s regex wrote', () => {
  const pages = [page(0), page(1), page(7), '<template shadowrootmode="open"><style sty-id="a">x{}</style><style sty-id="a">y{}</style><style sty-id="a">x{}</style></template>', '<template shadowrootmode="closed"><style sty-id="b">x{}</style>', 'plain <b>text</b>'];
  for (const html of pages) {
    for (const minUses of [1, 2, 3, 8]) {
      const a = createShadowStyleStore();
      const b = createShadowStyleStore();
      assert.equal(externalizeShadowStyles(html, a, { minUses }).html, reference(html, b, { minUses }), `minUses ${minUses}: ${html.slice(0, 60)}`);
    }
  }
});

test('styles that are not the plain `<style sty-id="x">` the serializer writes are left alone', () => {
  const store = createShadowStyleStore();
  const odd = '<template shadowrootmode="open"><style sty-id="a" media="print">x{}</style><p></p></template><template shadowrootmode="open"><style sty-id="">y{}</style><template shadowrootmode="open"><style sty-id="z">unclosed';
  assert.equal(externalizeShadowStyles(odd, store).html, odd);
  assert.equal(store.sheets.size, 0);
});

test('`sheets` carries the css of the files, and `seen` counts the uses across the pieces of a page', () => {
  const store = createShadowStyleStore();
  const one = '<my-item><template shadowrootmode="open"><style sty-id="sc-my-item">:host{color:red}</style></template></my-item>';
  const seen = new Map();
  const pieces = [1, 2, 3, 4].map((k) => externalizeShadowStyles(one, store, { minUses: 3, seen }));
  assert.deepEqual(pieces.map((p) => p.files.length), [0, 0, 1, 1], 'inline until the third use, linked after');
  assert.match(pieces[0].html, /<style sty-id="sc-my-item">/);
  assert.match(pieces[3].html, /<link rel="stylesheet" href="\/c\/sc-my-item\.[0-9a-f]+\.css" sty-id="sc-my-item">/);
  assert.deepEqual(pieces[2].sheets, [{ id: 'sc-my-item', css: ':host{color:red}', file: pieces[2].files[0] }]);
  assert.equal(store.sheets.size, 1, 'a sheet that stayed inline is not stored');
});

test('SHADOW_STYLE_DEFAULTS is what `shadowStyleLinks: true` means', async () => {
  const { SHADOW_STYLE_DEFAULTS } = await import('../ssr-shadow-styles.js');
  assert.deepEqual(SHADOW_STYLE_DEFAULTS, { base: '/c/', max: 5000, minUses: 3 });
});

// ---------------------------------------------------------------------------------------------------------------------
// Store lifetime.

test('a sheet in use outlives the ones that are not: the store drops the least recently used', () => {
  const store = createShadowStyleStore({ max: 3 });
  const a = store.add('a', 'a{}');
  store.add('b', 'b{}');
  store.add('c', 'c{}');
  store.add('a', 'a{}'); // rendered again: a is the most recent
  store.add('d', 'd{}'); // evicts b, not a
  assert.equal(store.get(a), 'a{}');
  assert.equal(store.sheets.size, 3);
  assert.equal(store.get(`b.${store.add('b', 'b{}').split('.')[1]}.css`), 'b{}', 'an evicted sheet is back once the page that uses it renders again');
  assert.equal(store.stats().evictions, 2);
  assert.throws(() => createShadowStyleStore({ max: 0 }), TypeError);
});

test('with `dir`, a sheet outlives eviction and a restart, and nothing outside the directory is read', async () => {
  const { mkdtempSync, readdirSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = mkdtempSync(join(tmpdir(), 'shadow-sheets-'));
  const first = createShadowStyleStore({ max: 1, dir });
  const a = first.add('a', 'a{}');
  first.add('b', 'b{}');
  assert.equal(first.sheets.has(a), false, 'evicted from memory');
  assert.equal(first.get(a), 'a{}', 'served from the directory');
  assert.equal(first.stats().restored, 1);
  assert.equal(readdirSync(dir).filter((f) => f.endsWith('.css')).length, 2);
  const second = createShadowStyleStore({ dir }); // a restart, or another instance on the same volume
  assert.equal(second.get(a), 'a{}');
  for (const name of ['../x.css', '..%2Fx.css', 'a', 'a.css/../..secret.css', '']) {
    const out = {};
    second.middleware()({ url: `/${name}` }, { writeHead: (status) => ((out.status = status), { end: () => {} }) }, () => (out.next = true));
    assert.equal(out.next, true, name);
  }
});

// ---------------------------------------------------------------------------------------------------------------------
// The engine, on an echo app: the page it is given is the page Stencil "rendered", so the paths can be told apart by their output.

const { mkdtempSync: mk, writeFileSync: write } = await import('node:fs');
const { tmpdir: tmp } = await import('node:os');
const { join: joinPath } = await import('node:path');
const { stencilEngine: engineOf } = await import('../express.js');

const work = mk(joinPath(tmp(), 'shadow-links-engine-'));
const echo = joinPath(work, 'echo.mjs');
write(echo, `export const renderToString = async (html) => ({ html, styles: [], components: [], hydratedCount: 0, diagnostics: [] });\n`);
const item = (n, tag = 'my-item', css = ':host{color:red}') => `<${tag}><template shadowrootmode="open"><style sty-id="sc-${tag}">${css}</style><slot></slot></template>${n}</${tag}>`;
const doc = (body) => `<!doctype html><html><head><title>t</title></head><body>${body}</body></html>`;
let viewNo = 0;
const view = (html) => {
  const file = joinPath(work, `v${viewNo++}.html`);
  write(file, html);
  return file;
};
const engines = [];
const make = (options) => (engines.push(engineOf({ hydrate: echo, ...options })), engines.at(-1));
const renderView = (engine, file, locals = {}) => new Promise((ok, no) => engine(file, locals, (e, h) => (e ? no(e) : ok(h))));
const links = (html) => (html.match(/<link rel="stylesheet"/g) ?? []).length;
const styles = (html) => (html.match(/<style sty-id/g) ?? []).length;
const manyItems = (n) => Array.from({ length: n }, (_, i) => item(i)).join('') + item('x', 'my-once', 'p{}');
import { after } from 'node:test';
after(() => Promise.all(engines.map((e) => e.close())));

test('option off: the page is the render, byte for byte, and there is no store', async () => {
  const html = doc(manyItems(5));
  const off = make({ shadowStyleLinks: false });
  assert.equal(await renderView(off, view(html)), html);
  assert.equal(off.shadowStyles, null);
});

test('`shadowStyleLinks: true` means minUses 3: a sheet used by fewer roots stays inline', async () => {
  const engine = make({ shadowStyleLinks: true });
  const out = await renderView(engine, view(doc(manyItems(2))));
  assert.equal(links(out), 0);
  const out3 = await renderView(engine, view(doc(manyItems(3))));
  assert.equal(links(out3), 3, 'my-item (3 uses)');
  assert.equal(styles(out3), 1, 'my-once stays inline');
  assert.equal(engine.shadowStyles.sheets.size, 1);
  assert.equal(engine.shadowStyles.base, '/c/');
  // an object without `minUses` has the same default; `minUses: 1` links everything
  assert.equal(links(await renderView(make({ shadowStyleLinks: { base: '/s/' } }), view(doc(manyItems(2))))), 0);
  assert.equal(links(await renderView(make({ shadowStyleLinks: { minUses: 1 } }), view(doc(manyItems(2))))), 3);
});

test('options are checked', () => {
  for (const bad of [{ minUses: 0 }, { minUses: 1.5 }, { preload: 'nope' }, { colour: 1 }, { store: {} }, 'yes', { store: createShadowStyleStore(), max: 5 }]) {
    assert.throws(() => engineOf({ hydrate: echo, shadowStyleLinks: bad }), TypeError, JSON.stringify(bad));
  }
  const store = createShadowStyleStore({ base: '/k/' });
  const engine = make({ shadowStyleLinks: { store } });
  assert.equal(engine.shadowStyles, store, 'an app-owned store is used as it is');
});

test('scoped pages are left as they are', async () => {
  const html = doc(manyItems(4));
  const engine = make({ shadowStyleLinks: { minUses: 1 }, renderOptions: { serializeShadowRoot: 'scoped' } });
  assert.equal(await renderView(engine, view(html)), html);
});

test('render cache: a hit costs no new pass, serves the same bytes, and puts back a sheet the store has lost', async () => {
  const engine = make({ shadowStyleLinks: { minUses: 1, max: 1 }, renderCache: true });
  const file = view(doc(manyItems(3)));
  const first = await renderView(engine, file);
  assert.equal(links(first), 4);
  assert.equal(engine.shadowStyles.sheets.size, 1, 'max 1: one of the two sheets was evicted while the page was written');
  const second = await renderView(engine, file);
  assert.equal(second, first);
  assert.deepEqual(engine.renderCache.stats().hits, 1);
  // every sheet the cached page links is served after its hits (max 1 holds only the last one used; with room for both, both)
  const roomy = make({ shadowStyleLinks: { minUses: 1 }, renderCache: true });
  const page1 = await renderView(roomy, file);
  roomy.shadowStyles.sheets.clear(); // what an eviction (or a restart) does
  assert.equal(await renderView(roomy, file), page1);
  const names = [...page1.matchAll(/href="\/c\/([^"]+)"/g)].map((m) => m[1]);
  assert.ok(names.length > 0 && names.every((n) => roomy.shadowStyles.get(n) !== undefined), 'the hit re-added them');
});

test('`stencilCache: false` and the cache both end in a linked page', async () => {
  const engine = make({ shadowStyleLinks: { minUses: 1 }, renderCache: true });
  const file = view(doc(manyItems(3)));
  const a = await renderView(engine, file, { stencilCache: false });
  assert.equal(links(a), 4);
  assert.equal(engine.renderCache.stats().bypassed, 1);
});

const FAKE_ISLANDS = (n) => doc(`<h1>x</h1><stencil-island name="a">${Array.from({ length: n }, (_, i) => item(i)).join('')}</stencil-island><stencil-island name="b">${item('b')}${item('once', 'my-once', 'p{}')}</stencil-island>`);

test('islands: the assembled page is rewritten as a whole, so uses are counted across the islands', async () => {
  const engine = make({ islands: true, shadowStyleLinks: true });
  const html = await renderView(engine, view(FAKE_ISLANDS(2)));
  assert.equal(links(html), 3, 'my-item: 2 in island a and 1 in island b make 3');
  assert.equal(styles(html), 1, 'my-once is inline');
  const fresh = make({ islands: true, shadowStyleLinks: true });
  assert.equal(links(await renderView(fresh, view(FAKE_ISLANDS(1)))), 0, 'two uses: inline');
  assert.equal(links(await renderView(make({ islands: true, shadowStyleLinks: false }), view(FAKE_ISLANDS(2)))), 0, 'option off');
});

test('streaming: each chunk is rewritten, with the uses counted over the chunks so far', async () => {
  const engine = make({ islands: true, shadowStyleLinks: { minUses: 2 } });
  const chunks = [];
  for await (const c of engine.stream(view(FAKE_ISLANDS(2)), {}, { mode: 'in-order' })) chunks.push(c);
  const all = chunks.join('');
  assert.equal(all.match(/<template shadowrootmode/g).length, 4);
  assert.equal(links(all) + styles(all), 4, 'every root has its sheet, as a link or inline');
  assert.ok(links(all) >= 2 && styles(all) >= 1, 'the first my-item (and my-once) stay inline; later my-items link');
  // a view without islands is one chunk, rewritten as a page
  const [one, ...rest] = await (async () => { const c = []; for await (const x of engine.stream(view(doc(manyItems(3))))) c.push(x); return c; })();
  assert.equal(rest.length, 0);
  assert.equal(links(one), 3);
});

test('streaming, out of order: the islands arrive in a hidden container and keep their links', async () => {
  const engine = make({ islands: true, shadowStyleLinks: { minUses: 1 } });
  const chunks = [];
  for await (const c of engine.stream(view(FAKE_ISLANDS(2)), {}, { mode: 'out-of-order' })) chunks.push(c);
  const all = chunks.join('');
  assert.equal(styles(all), 0);
  assert.equal(links(all), 4);
  assert.match(all, /<div hidden id="s-isl-c-0"><my-item [^>]*><template shadowrootmode="open"><link rel="stylesheet"/);
});

test('preload: tags in the head, a Link header through the middleware, or both; none by default', async () => {
  const file = view(doc(manyItems(3)));
  const none = await renderView(make({ shadowStyleLinks: { minUses: 1 } }), file);
  assert.doesNotMatch(none, /rel="preload"/);
  const tags = await renderView(make({ shadowStyleLinks: { minUses: 1, preload: true } }), file);
  assert.equal((tags.match(/<link rel="preload" as="style"/g) ?? []).length, 2);

  const run = async (preload) => {
    const engine = make({ shadowStyleLinks: { minUses: 1, preload } });
    const res = { locals: {}, headers: {}, sent: undefined, getHeader(k) { return this.headers[k]; }, setHeader(k, v) { this.headers[k] = v; }, send(body) { this.sent = body; } };
    let nexted = false;
    engine.shadowStyleHeaders()({}, res, () => (nexted = true));
    assert.ok(nexted);
    const html = await renderView(engine, file, { _locals: res.locals }); // what Express passes: `res.locals` as `_locals`
    res.send(html);
    return { html, link: res.headers.Link, store: engine.shadowStyles };
  };
  const header = await run('header');
  assert.doesNotMatch(header.html, /rel="preload"/, 'header only: the head is untouched');
  const names = [...header.html.matchAll(/href="(\/c\/[^"]+)"/g)].map((m) => m[1]);
  assert.equal(header.link, [...new Set(names)].map((n) => `<${n}>; rel=preload; as=style`).join(', '));
  const both = await run('both');
  assert.match(both.html, /rel="preload"/);
  assert.match(both.link, /rel=preload; as=style/);
  assert.equal((await run(false)).link, undefined);
});

test('guard: a hidden-until-styled style before each link, and the sheet starts with the undo; sheets with @import are left unguarded', () => {
  const store = createShadowStyleStore();
  const one = (id, css) => `<my-item><template shadowrootmode="open"><style sty-id="${id}">${css}</style><slot></slot></template></my-item>`;
  const { html, sheets } = externalizeShadowStyles(one('a', ':host{color:red}') + one('b', '@import url(x.css);p{}'), store, { guard: true });
  assert.match(html, /<template shadowrootmode="open"><style sty-id="a">:host\{visibility:hidden\}<\/style><link rel="stylesheet" href="\/c\/a\.[0-9a-f]+\.css" sty-id="a"><slot>/);
  assert.match(html, /<template shadowrootmode="open"><link rel="stylesheet" href="\/c\/b\.[0-9a-f]+\.css" sty-id="b"><slot>/);
  assert.equal(store.get(sheets[0].file), ':host{visibility:inherit}:host{color:red}');
  assert.equal(sheets[0].css, store.get(sheets[0].file));
  assert.equal(store.get(sheets[1].file), '@import url(x.css);p{}');
  const plain = externalizeShadowStyles(one('a', ':host{color:red}'), createShadowStyleStore());
  assert.doesNotMatch(plain.html, /visibility/, 'off by default');
});
