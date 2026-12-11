// stencilEngine on an app built with the stencilrs runtime (express-string.js, docs/runtime.md "Express"): the engine renders through the
// string renderer (runtime-string.js, happy-dom for a page it cannot do) instead of Stencil's hydrate app. Detection, documents and
// fragments, the inner engine and the `stencil` local, workers, renderCache, shadowStyleLinks, early hints, streaming, the errors of what
// is not available, and a Chromium check that the page the engine sends hydrates and works.
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { stencilEngine } from '../express.js';
import { assemble, hasStringVariant, splitDocument } from '../express-string.js';
import { RUNTIME_URL, STRING_URL, sources, writeBundle } from './string-fixtures.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));

// An SSR build as `vite build --ssr` with `stringRenderer: true` lays it out: <dir>/entry-server.mjs (happy-dom bundle) and <dir>/string/entry-server.mjs.
const writeApp = () => {
  const dir = mkdtempSync(join(tmpdir(), 'express-string-'));
  mkdirSync(join(dir, 'string'));
  const dom = writeBundle(RUNTIME_URL);
  const str = writeBundle(STRING_URL);
  writeFileSync(join(dir, 'entry-server.mjs'), dom.urls.map((u) => `import ${JSON.stringify(u)};\n`).join(''));
  writeFileSync(join(dir, 'string/entry-server.mjs'), str.urls.map((u) => `import ${JSON.stringify(u)};\n`).join(''));
  return join(dir, 'entry-server.mjs');
};
const app = writeApp();
const work = mkdtempSync(join(tmpdir(), 'express-string-views-'));
const view = (name, html) => {
  const file = join(work, name);
  writeFileSync(file, html);
  return file;
};
const doc = (body, head = '<title>t</title>') => `<!doctype html>\n<html lang="en">\n<head><meta charset="utf-8">${head}</head>\n<body class="b">\n${body}\n</body>\n</html>\n`;

const engines = [];
after(() => Promise.all(engines.map((e) => e.close())));
const make = (config = {}) => (engines.push(stencilEngine({ hydrate: app, ...config })), engines.at(-1));
const run = (engine, file, locals = {}) => new Promise((ok) => engine(file, locals, (err, html) => ok({ err, html })));
const ok = async (engine, file, locals) => {
  const { err, html } = await run(engine, file, locals);
  assert.equal(err, null, err?.stack);
  return html;
};
const norm = (h) => h.replace(/\d+/g, '#');

const BADGE = '<ssr-badge count="3"></ssr-badge>'; // shadow DOM, with a style
const CLICK = '<x-click></x-click>'; // scoped, with a click handler
const ATTRS = '<x-attrs></x-attrs>'; // scoped, with a style

test('detection: a path with a string variant next to it is the stencilrs runtime; a hydrate app of Stencil\'s runtime is not', async () => {
  assert.equal(hasStringVariant(pathToFileURL(app).href), true);
  assert.equal(hasStringVariant(pathToFileURL(join(work, 'nothing.mjs')).href), false);
  assert.equal(hasStringVariant('not a url'), false);
  const html = await ok(make(), view('a.html', doc(BADGE)));
  assert.match(html, /<ssr-badge[^>]* s-rs/); // the stencilrs runtime's marks, not Stencil's s-id
  assert.doesNotMatch(html, / s-id=/);
  // A hydrate app of Stencil's runtime (here a fake one, with no `string/` next to it) keeps its own path.
  const fake = join(mkdtempSync(join(tmpdir(), 'express-string-fake-')), 'hydrate.mjs');
  writeFileSync(fake, 'export const renderToString = async (html) => ({ html: `[stencil]${html}`, diagnostics: [] });');
  assert.equal(await ok(make({ hydrate: fake }), view('b.html', '<p>x</p>')), '[stencil]<p>x</p>');
  assert.equal(await ok(make({ hydrate: fake, workers: 1 }), view('b.html', '<p>x</p>')), '[stencil]<p>x</p>');
  // A module object (`await import(...)`) is Stencil's too, whatever is next to it.
  assert.equal(await ok(make({ hydrate: await import(pathToFileURL(fake).href) }), view('b.html', '<p>x</p>')), '[stencil]<p>x</p>');
});

test('`runtime` is explicit when asked, and what is not available is a clear error', async () => {
  const fake = join(mkdtempSync(join(tmpdir(), 'express-string-fake-')), 'hydrate.mjs');
  writeFileSync(fake, 'export const renderToString = async (html) => ({ html: `[stencil]${html}`, diagnostics: [] });');
  // 'stencil' wins over the string variant that is there.
  assert.equal(await ok(make({ runtime: 'stencil', hydrate: fake }), view('b.html', '<p>x</p>')), '[stencil]<p>x</p>');
  assert.throws(() => make({ runtime: 'react' }), /runtime/);
  // 'stencilrs' without a string variant: the build option is named.
  const e = make({ runtime: 'stencilrs', hydrate: fake });
  assert.match((await run(e, view('b.html', '<p>x</p>'))).err.message, /stringRenderer: true/);
  // Without a path there is no string variant to look for.
  assert.match((await run(make({ runtime: 'stencilrs', hydrate: { renderToString: async () => ({ html: '' }) } }), view('b.html', '<p>x</p>'))).err.message, /path or URL/);
  // Islands number their fragments' hydration ids with `idBase`, which this runtime does not have.
  assert.throws(() => make({ islands: true }), /islands/);
  assert.doesNotThrow(() => make({ islands: false }));
  const { renderFragment } = make();
  await assert.rejects(renderFragment(BADGE, { idBase: 1000 }), /idBase/);
  assert.match((await renderFragment(BADGE)).html, /s-rs/);
});

test('a document view: doctype, head and body stay as written, the render goes where the body is, scripts and styles in the head', async () => {
  const e = make();
  const html = await ok(e, view('doc.html', doc(`${BADGE}\n${CLICK}${ATTRS}`)));
  assert.match(html, /^<!doctype html>\n<html lang="en">\n<head><meta charset="utf-8"><title>t<\/title>/);
  // The scoped component's stylesheet is in the head (the browser reads it before the body), not repeated in the body.
  const head = html.slice(0, html.indexOf('</head>'));
  assert.match(head, /<style sty-id="x-attrs">/);
  assert.doesNotMatch(html.slice(html.indexOf('</head>')), /<style sty-id="x-attrs">/);
  assert.match(html, /<body class="b">\n<ssr-badge[^>]* s-rs><template shadowrootmode="open"><style sty-id="ssr-badge">/);
  // The state and the event catcher are the last of the body.
  assert.match(html, /<script type="rs\/state"[^>]*>\[0,[\s\S]*<\/script><\/body>\n<\/html>\n$/);
  // A whole document is one render in document order: bare ids (`s-rs` without a number, the state an array).
  assert.doesNotMatch(html, / s-rs="/);
  // A fragment is not: its ids are numbered ('lists'), and nothing is moved.
  const frag = await ok(e, view('frag.html', `${ATTRS}${BADGE}`));
  assert.match(frag, /^<style sty-id="x-attrs">/);
  assert.match(frag, / s-rs="1"/);
  assert.match(frag, /<script type="rs\/state"[^>]*>\{/);
  // `fullDocument` overrides what the markup says: as a fragment its `<html>` and `<head>` are not kept.
  assert.doesNotMatch(await ok(e, view('doc2.html', doc(BADGE)), { stencil: { fullDocument: false } }), /<html|<head/);
});

test('splitDocument and assemble: the body is found by its tag, without one after the head or `<html>`, and the leading blocks go to the head', () => {
  const d = (s) => splitDocument(s);
  assert.deepEqual(d('<!doctype html><html><head></head><body class="a>b">x</body></html>'), { before: '<!doctype html><html><head></head><body class="a>b">', body: 'x', after: '</body></html>' });
  assert.deepEqual(d('<html><head></head><p>x</p></html>'), { before: '<html><head></head>', body: '<p>x</p>', after: '</html>' });
  assert.deepEqual(d('<html><p>x</p></html>'), { before: '<html>', body: '<p>x</p>', after: '</html>' });
  assert.deepEqual(d('<!doctype html><p>x</p>'), { before: '', body: '<!doctype html><p>x</p>', after: '' });
  const parts = { before: '<html><head><title>t</title></head><body>', after: '</body></html>' };
  const lead = '<link rel="modulepreload" href="/h.js"><style sty-id="a">.a{}</style><style sty-id="b">.b{}</style>';
  assert.equal(assemble(parts, `${lead}<p>x</p>`), `<html><head><title>t</title>${lead}</head><body><p>x</p></body></html>`);
  assert.equal(assemble(parts, '<p>x</p>'), '<html><head><title>t</title></head><body><p>x</p></body></html>');
  // No head to put them in: they stay where the render wrote them.
  assert.equal(assemble({ before: '<html><body>', after: '</body></html>' }, `${lead}<p>x</p>`), `<html><body>${lead}<p>x</p></body></html>`);
});

test('hydrateChunk (the modulepreload of the hydration chunk) lands in the head', async () => {
  const html = await ok(make({ renderOptions: { hydrateChunk: '/assets/h.js' } }), view('chunk.html', doc(ATTRS)));
  const head = html.slice(0, html.indexOf('</head>'));
  assert.match(head, /<link rel="modulepreload" href="\/assets\/h\.js"><style sty-id="x-attrs">/);
});

test('the inner engine fills the locals in first; the `stencil` local sets the render options of one render', async () => {
  const inner = (path, locals, cb) => cb(null, readFileSync(path, 'utf8').replace('{{count}}', String(locals.count)));
  const e = make({ engine: inner });
  const file = view('inner.html', doc('<ssr-badge count="{{count}}"></ssr-badge>'));
  assert.match(await ok(e, file, { count: 42 }), /<ssr-badge[^>]*><template shadowrootmode="open"><style sty-id="ssr-badge">[^]*>42</);
  assert.match(await ok(e, file, { count: 7 }), />7</);
  // resumable: false writes no state; a nonce goes on the event catcher.
  assert.doesNotMatch(await ok(e, file, { count: 1, stencil: { resumable: false } }), /rs\/state/);
  assert.match(await ok(make(), view('nonce.html', doc(CLICK)), { stencil: { nonce: 'abc123' } }), /<script nonce="abc123">\(d=>/);
  // A bad nonce fails the render, as for Stencil's runtime.
  assert.match((await run(make(), view('nonce.html', doc(CLICK)), { stencil: { nonce: 'a"b' } })).err.message, /nonce/);
  // Stencil's own options are not this runtime's: ignored.
  assert.equal(await ok(make(), view('s.html', doc(BADGE)), { stencil: { serializeShadowRoot: 'scoped', prettyHtml: true, buildId: 'x' } }), await ok(make(), view('s.html', doc(BADGE))));
});

test('a page the string renderer cannot do is rendered by happy-dom, with a diagnostic naming why (once)', async () => {
  const seen = [];
  const e = make({ hydrate: writeApp(), onDiagnostic: (d) => seen.push(d.messageText) }); // its own copy of the components, as in the worker test below
  const file = view('async.html', doc('<x-async></x-async>'));
  for (let i = 0; i < 3; i++) assert.match(await ok(e, file), /<x-async[^>]*><p[^>]*>async<\/p>/);
  assert.equal(seen.length, 1);
  assert.match(seen[0], /fell back to happy-dom/);
  // The next page that does not need it is the string renderer's again.
  assert.match(await ok(e, view('click.html', doc(CLICK))), /<x-click/);
  assert.equal(seen.length, 1);
});

test('a view with CRLF line endings renders on the string path (no fallback) and keeps its CRs', async () => {
  const seen = [];
  const e = make({ onDiagnostic: (d) => seen.push(d.messageText) });
  const file = view('crlf.html', doc(`<div>\n  ${BADGE}\n</div>`).replace(/\n/g, '\r\n'));
  const html = await ok(e, file);
  assert.match(html, /<div>\r\n  <ssr-badge/);
  assert.match(html, /<\/ssr-badge>\r\n<\/div>\r\n/);
  assert.deepEqual(seen.filter((m) => /fell back/.test(m)), []);
});

test('workers render the same bytes as in-process, fallback included, and concurrent renders all succeed', async () => {
  const seen = [];
  const local = make({ hydrate: writeApp() }); // its own copy of the components: a bundle's components are defined in the window of the first happy-dom renderer that loads it
  const pooled = make({ workers: 2, warmup: [doc(`${BADGE}${CLICK}`)], onDiagnostic: (d) => seen.push(d.messageText) });
  await pooled.ready;
  for (const body of [BADGE, CLICK, `${BADGE}${CLICK}${BADGE}`, '<x-async></x-async>', '<p>no components</p>']) {
    const file = view('w.html', doc(body));
    assert.equal(norm(await ok(pooled, file)), norm(await ok(local, file)), body);
  }
  const rs = await Promise.all(Array.from({ length: 12 }, (_, i) => ok(pooled, view(`c${i}.html`, doc(`<ssr-badge count="${i}"></ssr-badge>`)))));
  rs.forEach((h, i) => assert.match(h, new RegExp(`>${i}<`)));
  assert.equal(seen.filter((m) => /happy-dom/.test(m)).length, 1);
  // The app must be a path with workers; a missing string variant fails `ready`, not the process.
  const broken = make({ runtime: 'stencilrs', hydrate: join(work, 'nowhere.mjs'), workers: 1 });
  await assert.rejects(broken.ready);
});

test('renderCache: an identical render is a hit, byte for byte, in-process and on workers', async () => {
  for (const workers of [0, 2]) {
    const e = make({ renderCache: true, workers });
    const file = view('cache.html', doc(`${BADGE}${CLICK}`));
    const a = await ok(e, file);
    const b = await ok(e, file);
    assert.equal(b, a);
    assert.deepEqual([e.renderCache.stats().hits, e.renderCache.stats().misses], [1, 1], `workers ${workers}`);
    await ok(e, file, { stencilCache: false });
    assert.equal(e.renderCache.stats().hits, 1);
    await ok(e, view('cache2.html', doc(BADGE)));
    assert.equal(e.renderCache.stats().misses, 2);
  }
});

test('shadowStyleLinks: the shadow roots\' styles become shared sheets, once the sheets are mounted', async () => {
  // By default the sheets link once they are mounted (a sheet that starts fewer than 3 roots stays inline), and until then pages stay inline, with one diagnostic.
  const seen = [];
  const byDefault = make({ onDiagnostic: (d) => seen.push(d.messageText) });
  const three = view('links3.html', doc(BADGE.repeat(3)));
  assert.match(await ok(byDefault, three), /<template shadowrootmode="open"><style sty-id="ssr-badge">/);
  assert.equal(seen.length, 1);
  byDefault.shadowStyles.middleware();
  assert.match(await ok(byDefault, three), /<template shadowrootmode="open"><style sty-id="ssr-badge">:host\{visibility:hidden\}<\/style><link rel="stylesheet" href="\/c\/ssr-badge\./);
  const e = make({ shadowStyleLinks: { minUses: 1 } });
  const file = view('links.html', doc(`${BADGE}${BADGE}`));
  const sheets = e.shadowStyles.middleware();
  assert.equal(typeof sheets, 'function');
  const linked = await ok(e, file);
  assert.match(linked, /<template shadowrootmode="open"><link rel="stylesheet" href="\/c\/ssr-badge\.[0-9a-f]+\.css" sty-id="ssr-badge">/);
  assert.doesNotMatch(linked, /<style sty-id="ssr-badge">/);
  // the scoped component's `<style sty-id>` in the head is not a shadow root's: it stays
  assert.match(await ok(e, view('links2.html', doc(`${BADGE}${ATTRS}`))), /<head>[^]*<style sty-id="x-attrs">/);
  // with workers and the cache too
  const both = make({ shadowStyleLinks: { minUses: 1 }, workers: 1, renderCache: true });
  both.shadowStyles.middleware();
  const a = await ok(both, file);
  assert.match(a, /<link rel="stylesheet"/);
  assert.equal(await ok(both, file), a);
});

// An Express-shaped response over a real socket: `res.render(view)` calls the engine with `res.locals` as `_locals`, then `res.send`.
const serve = async (engine, file, { middleware = [] } = {}) => {
  const server = http.createServer((req, res) => {
    res.locals = {};
    res.render = (name, cb) => engine(name, { _locals: res.locals }, (err, html) => (err ? ((res.statusCode = 500), res.end(String(err))) : res.send(html)));
    res.send = (body) => (res.setHeader('content-type', 'text/html'), res.end(body));
    let i = 0;
    const next = () => (i < middleware.length ? middleware[i++](req, res, next) : res.render(file));
    next();
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { port: server.address().port, close: () => new Promise((r) => (server.closeAllConnections(), server.close(r))) };
};
const get = (port) =>
  new Promise((resolve, reject) => {
    const hints = [];
    const req = http.get({ port, host: '127.0.0.1', agent: false }, (res) => {
      let body = '';
      res.on('data', (c) => (body += c));
      res.on('end', () => resolve({ hints, status: res.statusCode, body, headers: res.headers }));
    });
    req.on('information', (info) => hints.push(info.headers.link));
    req.on('error', reject);
  });

test('early hints and the Link header: the second request of a view is preceded by the sheets of the first', async () => {
  const e = make({ shadowStyleLinks: { minUses: 1, preload: 'header' }, earlyHints: true });
  e.shadowStyles.middleware();
  const s = await serve(e, view('hints.html', doc(`${BADGE}${BADGE}`)), { middleware: [e.earlyHints(), e.shadowStyleHeaders()] });
  try {
    const first = await get(s.port);
    assert.equal(first.hints.length, 0);
    assert.match(first.headers.link, /^<\/c\/ssr-badge\.[0-9a-f]+\.css>; rel=preload; as=style$/);
    const second = await get(s.port);
    assert.equal(second.hints.length, 1);
    assert.match(second.hints[0], /<\/c\/ssr-badge\.[0-9a-f]+\.css>; rel=preload; as=style/);
    assert.equal(second.status, 200);
    assert.match(second.body, /<link rel="stylesheet"/);
  } finally {
    await s.close();
  }
});

test('streaming: engine.stream of a view without islands is the page as one chunk', async () => {
  const e = make();
  const file = view('stream.html', doc(BADGE));
  const chunks = [];
  for await (const c of e.stream(file, {})) chunks.push(c);
  assert.equal(chunks.length, 1);
  assert.equal(norm(chunks[0]), norm(await ok(e, file)));
});

// Chromium: the page the engine sends hydrates in place and works.
let chromium;
try {
  ({ chromium } = createRequire(import.meta.url)('playwright'));
} catch {
  // no browser here
}
test('client: the page the engine sends is adopted by the stencilrs client (nodes kept), resumes, and a click works', { skip: !chromium && 'playwright not installed' }, async () => {
  for (const workers of [0, 1]) {
    const html = await ok(make({ workers, lazyDefine: 'wake' }), view('browser.html', doc(`${BADGE}${CLICK}`, '<title>t</title>')));
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage();
      const errors = [];
      page.on('pageerror', (e) => errors.push(e.message));
      const files = { '/runtime.js': readFileSync(join(root, 'runtime.js'), 'utf8'), '/runtime-hydrate.js': readFileSync(join(root, 'runtime-hydrate.js'), 'utf8') };
      for (const [tag, code] of Object.entries(sources())) files[`/${tag}.js`] = code.replaceAll('"@popcorn245/stencilrs/runtime"', '"/runtime.js"');
      await page.route('http://rs.test/**', (route) => {
        const path = new URL(route.request().url()).pathname;
        if (path === '/') return route.fulfill({ contentType: 'text/html', body: html });
        return route.fulfill({ contentType: 'text/javascript', body: files[path] ?? '' });
      });
      await page.goto('http://rs.test/');
      // With no script yet: the server's shadow root and text are there.
      assert.equal(await page.evaluate(() => document.querySelector('ssr-badge').shadowRoot.querySelector('.n')?.textContent), '3');
      await page.evaluate(() => {
        window.before = [document.querySelector('x-click .c'), document.querySelector('x-click button'), document.querySelector('x-click .n'), document.querySelector('ssr-badge').shadowRoot.querySelector('.n')];
      });
      await page.evaluate(() => Promise.all([import('/x-click.js'), import('/ssr-badge.js')]));
      await page.evaluate(() => document.querySelector('x-click').componentOnReady?.());
      const kept = await page.evaluate(() => [document.querySelector('x-click .c'), document.querySelector('x-click button'), document.querySelector('x-click .n'), document.querySelector('ssr-badge').shadowRoot.querySelector('.n')].map((n, i) => n === window.before[i]));
      assert.deepEqual(kept, [true, true, true, true], `workers ${workers}`);
      await page.click('x-click button');
      await page.click('x-click button');
      await page.evaluate(() => new Promise((r) => setTimeout(r, 20)));
      assert.equal(await page.evaluate(() => document.querySelector('x-click .n').textContent), '2', `workers ${workers}`);
      assert.deepEqual(errors, []);
    } finally {
      await browser.close();
    }
  }
});
