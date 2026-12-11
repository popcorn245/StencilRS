// The DOM-free string renderer (runtime-string.js): every fixture page of test/string-fixtures.mjs is rendered by the
// string renderer and by the happy-dom renderer (in a child process), and is byte-identical or falls back for the
// reason the fixture names. Then the hybrid `createRenderer(load, { renderer: 'string' })`: fallback, isolation of the
// DOM globals, concurrency, the Vite plugin option, and a Chromium check that the string output hydrates and resumes.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { createRenderer } from '../runtime-server.js';
import { createStringRenderer } from '../runtime-string.js';
import stencilrs from '../vite.js';
import { PAGES, RUNTIME_URL, STRING_URL, sources, writeBundle } from './string-fixtures.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const domBundle = writeBundle(RUNTIME_URL);
const strBundle = writeBundle(STRING_URL);
const oracle = JSON.parse(execFileSync(process.execPath, ['test/string-oracle.mjs', JSON.stringify(domBundle.urls)], { cwd: root, maxBuffer: 1 << 28 }));
const strRender = await createStringRenderer(strBundle.load, { lazyDefine: null }); // the eager path; the default has its own test below

test('string renderer: every fixture page is byte-identical to happy-dom, or falls back for its reason', async () => {
  let identical = 0;
  let fell = 0;
  for (const [i, [name, html, opts, reason]] of PAGES.entries()) {
    let out;
    try {
      out = await strRender(html, opts);
    } catch (e) {
      assert.equal(e.name, 'Fallback', `${name}: ${e.stack}`);
      assert.ok(reason, `${name}: unexpected fallback: ${e.message}`);
      assert.ok(e.message.includes(reason), `${name}: fell back for "${e.message}", wanted "${reason}"`);
      fell++;
      continue;
    }
    assert.ok(!reason, `${name}: rendered, but should fall back (${reason})`);
    assert.equal(out, oracle[i], name);
    identical++;
  }
  assert.ok(identical > 40 && fell > 25, `${identical} identical, ${fell} fell back`);
});

test('string renderer: hydrateChunk starts a page that has components with the modulepreload of the hydration chunk (per renderer, per render), and nothing else changes', async () => {
  const [, html] = PAGES.find(([, h]) => h.includes('<'));
  const plain = await strRender(html);
  assert.match(plain, /s-rs/, 'sanity: the page has hosts');
  const link = '<link rel="modulepreload" href="/assets/runtime-hydrate-x.js">';
  assert.equal(await strRender(html, { hydrateChunk: '/assets/runtime-hydrate-x.js' }), link + plain);
  assert.equal(strRender.sync(html, { hydrateChunk: '/assets/runtime-hydrate-x.js' }), link + plain);
  const bound = await createStringRenderer(strBundle.load, { lazyDefine: null, hydrateChunk: '/assets/runtime-hydrate-x.js' });
  assert.equal(await bound(html), link + plain);
  assert.equal(await bound(html, { hydrateChunk: null }), plain, 'off per render');
  assert.equal(await strRender('<p>no components</p>', { hydrateChunk: '/h.js' }), await strRender('<p>no components</p>'), 'nothing to hydrate: no link');
  assert.match(await strRender(html, { hydrateChunk: '/a"b<c.js' }), /^<link rel="modulepreload" href="\/a&quot;b&lt;c\.js">/);
});

test('string renderer: a page renders the same after a fallback', async () => {
  const html = '<x-attrs></x-attrs><x-lightplain n="2"></x-lightplain>';
  const a = await strRender(html);
  await assert.rejects(strRender('<x-async></x-async>'), { name: 'Fallback' });
  await assert.rejects(strRender('<x-dom></x-dom>'), { name: 'Fallback' });
  assert.equal(await strRender(html), a);
});

const hybrid = (opts = {}) => createRenderer(({ renderer }) => (renderer === 'string' ? strBundle : domBundle).load(), { renderer: 'string', lazyDefine: null, ...opts });

test('hybrid: a page that falls back is rendered by happy-dom, and reported', async () => {
  const seen = [];
  const render = await hybrid({ onFallback: (reason) => seen.push(reason) });
  const html = await render('<x-async></x-async>');
  assert.match(html, /<p[^>]*>async<\/p>/);
  assert.equal(render.fallbacks, 1);
  assert.match(render.lastFallback, /async/);
  assert.equal(seen.length, 1);
  await render('<x-text></x-text>');
  assert.equal(render.fallbacks, 1);
});

test('hybrid: every fixture page gives the happy-dom output, or the page a fallback rendered', async () => {
  const render = await hybrid();
  let compared = 0;
  for (const [i, [name, html, opts, reason]] of PAGES.entries()) {
    const before = render.fallbacks ?? 0;
    const out = await render(html, opts);
    if (reason) {
      assert.equal(render.fallbacks, before + 1, `${name}: should fall back`);
      assert.ok(out.length > 0, name);
      continue;
    }
    assert.equal(render.fallbacks ?? 0, before, `${name}: should not fall back`);
    // Pages whose components count in a module-level global differ with the history of renders: skip those.
    if ((await strRender(html, opts)) !== out) continue;
    assert.equal(out, oracle[i], name);
    compared++;
  }
  assert.ok(compared > 30, `${compared} compared`);
});

test('hybrid: window and document never exist on globalThis outside a happy-dom render, and none leak into the string path', async () => {
  const names = ['window', 'document', 'HTMLElement', 'customElements', 'Node'];
  const present = () => names.filter((n) => n in globalThis);
  assert.deepEqual(present(), []);
  const render = await hybrid();
  assert.deepEqual(present(), []);
  const out = await render('<x-dom></x-dom>'); // touches `document` in a hook: the string path must notice, not succeed
  assert.match(out, /x-dom/);
  assert.equal(render.fallbacks, 1);
  assert.deepEqual(present(), []);
  await render('<x-text></x-text>');
  assert.deepEqual(present(), []);
});

test('string renderer: the DOM-global traps leave globalThis as it was, however a render ends, and also trap a global the host has', async () => {
  const proto = Object.getPrototypeOf(globalThis);
  const own = () => Object.getOwnPropertyNames(globalThis).length;
  const nav = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const before = own();
  await strRender('<x-text></x-text>');
  await assert.rejects(strRender('<x-dom></x-dom>'), { name: 'Fallback' });
  await assert.rejects(strRender('<x-typeof></x-typeof>'), { name: 'Fallback' });
  assert.equal(Object.getPrototypeOf(globalThis), proto);
  assert.equal(own(), before);
  assert.deepEqual(Object.getOwnPropertyDescriptor(globalThis, 'navigator'), nav);
  assert.equal(typeof document, 'undefined');
  // A DOM the host has defined (another renderer's, here a stub) is shadowed by the traps for the render and put back.
  globalThis.document = { host: true };
  globalThis.window = { host: true };
  try {
    await assert.rejects(strRender('<x-typeof></x-typeof>'), { name: 'Fallback' });
    assert.deepEqual(globalThis.document, { host: true });
    assert.deepEqual(globalThis.window, { host: true });
    assert.equal(Object.getPrototypeOf(globalThis), proto);
    await strRender('<x-text></x-text>');
    assert.deepEqual(globalThis.document, { host: true });
  } finally {
    delete globalThis.document;
    delete globalThis.window;
  }
  assert.equal(own(), before);
});

test('hybrid: renders interleaved with a slow load and fallbacks do not mix', async () => {
  let release;
  const gate = new Promise((r) => (release = r));
  let loads = 0;
  const render = await createRenderer(
    async ({ renderer }) => {
      if (renderer === 'dom' && ++loads === 1) await gate; // the isolated DOM renderer's first load is slow
      return (renderer === 'string' ? strBundle : domBundle).load();
    },
    { renderer: 'string', lazyDefine: null },
  );
  const pages = ['<x-async></x-async>', '<x-text></x-text>', '<x-timer></x-timer>', '<x-attrs></x-attrs>', '<x-async></x-async>'];
  const sequential = [];
  const seqRender = await hybrid();
  for (const p of pages) sequential.push(await seqRender(p));
  const running = pages.map((p) => render(p));
  setTimeout(release, 30);
  assert.deepEqual(await Promise.all(running), sequential);
  assert.deepEqual(['window', 'document'].filter((n) => n in globalThis), []);
});

test('hybrid: load can be the URL of the SSR build entry, with the string variant next to it', async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'rs-entry-')));
  mkdirSync(join(dir, 'string'));
  writeFileSync(join(dir, 'entry-server.js'), `export const which = 'dom';\nawait import(${JSON.stringify(domBundle.urls[0])});\n`);
  writeFileSync(join(dir, 'string', 'entry-server.js'), `export const which = 'string';\n`);
  const render = await createRenderer(join(dir, 'entry-server.js'), { renderer: 'dom' });
  assert.equal(typeof render, 'function');
  // the string variant is missing its runtime import: a clear error names the option
  await assert.rejects(createRenderer(join(dir, 'missing.js'), { renderer: 'string' }), (e) => e.code === 'ERR_MODULE_NOT_FOUND' && /stringRenderer: true/.test(e.message));
});

test('vite: stringRenderer needs runtime: stencilrs', () => {
  assert.throws(() => stencilrs({ stringRenderer: true }), /stringRenderer needs runtime: 'stencilrs'/);
  assert.doesNotThrow(() => stencilrs({ runtime: 'stencilrs', stringRenderer: true }));
});

test('vite: an SSR build with stringRenderer also writes string/, importing the DOM-free runtime', async () => {
  const { build } = await import('vite');
  // inside the package, so that '@popcorn245/stencilrs/runtime' resolves (by its own name)
  const dir = realpathSync(mkdtempSync(join(root, '.tmp-string-build-')));
  mkdirSync(join(dir, 'src'));
  writeFileSync(join(dir, 'src', 'a-b.tsx'), `import { Component, h } from '@stencil/core';\n@Component({ tag: 'a-b', encapsulation: { type: 'scoped' } })\nexport class AB { render() { return <p>hi</p>; } }\n`);
  writeFileSync(join(dir, 'entry-server.ts'), `import './src/a-b';\n`);
  try {
    const outDir = join(dir, 'dist');
    await build({ root: dir, configFile: false, logLevel: 'silent', plugins: stencilrs({ runtime: 'stencilrs', stringRenderer: true }), build: { ssr: 'entry-server.ts', outDir, emptyOutDir: true } });
    const files = readdirSync(join(outDir, 'string'));
    assert.ok(files.includes('entry-server.js'), files.join());
    const code = readFileSync(join(outDir, 'string', 'entry-server.js'), 'utf8');
    assert.match(code, /@popcorn245\/stencilrs\/runtime\/string/);
    assert.doesNotMatch(readFileSync(join(outDir, 'entry-server.js'), 'utf8'), /runtime\/string/);
    // Only the string variant gets the compiled render functions (ssr.rs): the happy-dom bundle and the client's own `render()` are the same as ever.
    assert.match(code, /__ssr\(\)/);
    assert.doesNotMatch(readFileSync(join(outDir, 'entry-server.js'), 'utf8'), /__ssr|ssrEnd/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// Chromium: the string output hydrates in place, and resumes.
let chromium;
try {
  ({ chromium } = createRequire(import.meta.url)('playwright'));
} catch {
  // no browser here
}
const chromiumOnly = { skip: !chromium && 'playwright not installed' };

test('string renderer: compactIds is byte-identical to happy-dom, and only changes the ids and the state', async () => {
  let n = 0;
  for (const [i, [name, html, opts, reason]] of PAGES.entries()) {
    if (reason) continue;
    const o = { ...opts, compactIds: true };
    let out = await strRender(html, o);
    // A few fixtures read a counter that runs on across renders: those compare with the digits blanked.
    const want = oracle[PAGES.length + i];
    if (out !== want) assert.equal(out.replace(/\d+/g, '#'), want.replace(/\d+/g, '#'), name);
    const ids = await strRender(html, { ...opts, compactIds: 'ids' });
    const wantIds = oracle[2 * PAGES.length + i];
    if (ids !== wantIds) assert.equal(ids.replace(/\d+/g, '#'), wantIds.replace(/\d+/g, '#'), `${name} (ids)`);
    // `false` is every mark (the format before lists became the default); `'lists'` is the default, spelled out.
    const plain = await strRender(html, { ...opts, compactIds: false });
    const wantPlain = oracle[3 * PAGES.length + i];
    if (plain !== wantPlain) assert.equal(plain.replace(/\d+/g, '#'), wantPlain.replace(/\d+/g, '#'), `${name} (false)`);
    const lists = await strRender(html, { ...opts, compactIds: 'lists' });
    const wantLists = oracle[4 * PAGES.length + i];
    if (lists !== wantLists) assert.equal(lists.replace(/\d+/g, '#'), wantLists.replace(/\d+/g, '#'), `${name} (lists)`);
    out = ids;
    const norm = (h) => h.replace(/ s-rs(="\d+")?/g, ' s-rs').replace(/<script type="rs\/state"([^>]*)>.*?<\/script>/, '<script type="rs/state"$1></script>');
    if (norm(out) !== norm(plain)) assert.equal(norm(out).replace(/\d+/g, '#'), norm(plain).replace(/\d+/g, '#'), name);
    if (/ s-rs/.test(out)) assert.doesNotMatch(out, / s-rs="/, name);
    n++;
  }
  assert.ok(n > 10, `only ${n} pages rendered`);
});

test("compactIds 'auto' (the default): a fragment is 'lists'; a complete document is bare ids through the hybrid renderer (happy-dom renders it; runtime-ssr.test.js covers that renderer alone)", async () => {
  const doc = (body) => `<!doctype html><html><head></head><body>${body}</body></html>`;
  const norm = (h) => h.replace(/\d+/g, '#');
  const seen = [];
  // Its own copy of the happy-dom bundle: a bundle's components are defined in the window of the first renderer that loads it.
  const fresh = writeBundle(RUNTIME_URL);
  const hy = await createRenderer(({ renderer }) => (renderer === 'string' ? strBundle : fresh).load(), { renderer: 'string', lazyDefine: null, onFallback: (reason) => seen.push(reason) });
  let n = 0;
  for (const [i, [, html, opts, reason]] of PAGES.entries()) {
    if (reason || opts?.resumable === false) continue;
    // A fragment: the same as 'lists' (and as the explicit 'auto'), in the string renderer and through the hybrid one.
    const lists = await strRender(html, { ...opts, compactIds: 'lists' });
    assert.equal(norm(await strRender(html, opts)), norm(lists));
    assert.equal(norm(await strRender(html, { ...opts, compactIds: 'auto' })), norm(lists));
    assert.equal(norm(strRender.sync(html, opts)), norm(lists));
    assert.equal(norm(await hy(html, opts)), norm(lists));
    // A complete document: the same as `true` for the markup inside it (the string renderer hands a document to happy-dom).
    const bare = oracle[PAGES.length + i]; // happy-dom with compactIds: true
    await assert.rejects(strRender(doc(html), opts), { name: 'Fallback' });
    assert.equal(norm(await hy(doc(html), opts)), norm(bare), html.slice(0, 80) + JSON.stringify(opts));
    // Explicit values win over the document.
    assert.equal(norm(await hy(doc(html), { ...opts, compactIds: 'lists' })), norm(lists));
    assert.equal(norm(await hy(doc(html), { ...opts, compactIds: false })), norm(await strRender(html, { ...opts, compactIds: false })));
    assert.equal(norm(await hy(doc(html), { ...opts, compactIds: 'auto' })), norm(bare));
    n++;
    if (n === 12) break;
  }
  assert.equal(n, 12);
  assert.equal(seen.length, 4 * n, 'each document fell back to happy-dom');
  // A renderer-wide setting is the default for a render; the string renderer with 'lists' or false keeps it for any markup.
  const sLists = await createStringRenderer(strBundle.load, { lazyDefine: null, compactIds: 'lists' });
  assert.equal(await sLists('<x-click></x-click>'), await strRender('<x-click></x-click>', { compactIds: 'lists' }));
  assert.equal(await sLists('<x-click></x-click>', { compactIds: true }), await strRender('<x-click></x-click>', { compactIds: true }));
  // A document is bare ids with its state as an array; its fragment is not.
  const page = '<x-click></x-click><x-click></x-click>';
  assert.match(await hy(doc(page)), /<x-click[^>]* s-rs[ >]/);
  assert.match(await hy(doc(page)), /<script type="rs\/state"[^>]*>\[0,/);
  assert.match(await hy(page), /<x-click[^>]* s-rs="1"/);
  assert.match(await hy(page), /<script type="rs\/state"[^>]*>\{/);
});

test('string renderer: lazyDefine writes ld/lt (byte-identical to happy-dom: see the fixture pages), null leaves the eager output alone, and warns once about :defined', async () => {
  const page = '<style>x-click:not(:defined){visibility:hidden}</style><x-click></x-click>';
  const plain = await strRender(page);
  assert.doesNotMatch(plain, / ld=/);
  for (const mode of ['wake', 'idle']) {
    const out = await strRender(page, { lazyDefine: mode });
    assert.match(out, new RegExp(`<script type="rs/state" e="click" ld="${mode}" lt="x-click">`));
    assert.equal(out.replace(` ld="${mode}" lt="x-click"`, ''), plain);
  }
  const warnings = [];
  const orig = console.warn;
  console.warn = (m) => warnings.push(m);
  const key = Symbol.for('stencilrs.lazyDefine.definedWarned');
  try {
    delete globalThis[key];
    await strRender(page);
    await strRender(page, { lazyDefine: false });
    await strRender(page, { resumable: false, lazyDefine: 'wake' }); // nothing is held back: no warning
    await strRender('<x-click></x-click>', { lazyDefine: 'wake' });
    assert.equal(warnings.length, 0);
    await strRender(page, { lazyDefine: 'wake' });
    strRender.sync(page, { lazyDefine: 'wake' });
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /lazyDefine: null/);
  } finally {
    console.warn = orig;
    delete globalThis[key];
  }
});

test('client: the string output hydrates keeping every server node, resumes, and clicks work', chromiumOnly, async () => {
  for (const resumable of [false, true]) {
    const html = await strRender('<x-click></x-click>', { resumable });
    const browser = await chromium.launch();
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    const files = { '/runtime.js': readFileSync(join(root, 'runtime.js'), 'utf8'), '/runtime-hydrate.js': readFileSync(join(root, 'runtime-hydrate.js'), 'utf8') };
    for (const [tag, code] of Object.entries(sources())) files[`/${tag}.js`] = code.replaceAll('"@popcorn245/stencilrs/runtime"', '"/runtime.js"');
    await page.route('http://rs.test/**', (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/') return route.fulfill({ contentType: 'text/html', body: `<!doctype html><html><body>${html}</body></html>` });
      return route.fulfill({ contentType: 'text/javascript', body: files[path] ?? '' });
    });
    await page.goto('http://rs.test/');
    await page.evaluate(() => {
      window.before = [document.querySelector('x-click .c'), document.querySelector('x-click button'), document.querySelector('x-click .n')];
    });
    await page.evaluate(() => import('/x-click.js'));
    await page.evaluate(() => document.querySelector('x-click').componentOnReady?.());
    const kept = await page.evaluate(() => [document.querySelector('x-click .c'), document.querySelector('x-click button'), document.querySelector('x-click .n')].map((n, i) => n === window.before[i]));
    assert.deepEqual(kept, [true, true, true], `resumable ${resumable}`);
    await page.click('x-click button');
    await page.click('x-click button');
    await page.evaluate(() => new Promise((r) => setTimeout(r, 20)));
    assert.equal(await page.evaluate(() => document.querySelector('x-click .n').textContent), '2', `resumable ${resumable}`);
    assert.deepEqual(errors, []);
    await browser.close();
  }
});

test('client: the string output of scoped components with slotted children hydrates keeping every server node, and clicks work', chromiumOnly, async () => {
  for (const resumable of [false, true]) {
    const html = await strRender('<x-btn>Save</x-btn><x-btnstate>a<b>b</b></x-btnstate>', { resumable });
    assert.match(html, /<!--\^t@1-->Save/);
    const browser = await chromium.launch();
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => ['error', 'warning'].includes(m.type()) && errors.push(m.text()));
    const files = { '/runtime.js': readFileSync(join(root, 'runtime.js'), 'utf8'), '/runtime-hydrate.js': readFileSync(join(root, 'runtime-hydrate.js'), 'utf8') };
    for (const [tag, code] of Object.entries(sources())) files[`/${tag}.js`] = code.replaceAll('"@popcorn245/stencilrs/runtime"', '"/runtime.js"');
    await page.route('http://rs.test/**', (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/') return route.fulfill({ contentType: 'text/html', body: `<!doctype html><html><body>${html}</body></html>` });
      return route.fulfill({ contentType: 'text/javascript', body: files[path] ?? '' });
    });
    await page.goto('http://rs.test/');
    const mine = () => [document.querySelector('x-btn button'), [...document.querySelector('x-btn button').childNodes].find((n) => n.nodeType === 3), document.querySelector('x-btnstate button'), document.querySelector('x-btnstate b'), document.querySelector('x-btnstate span')];
    await page.evaluate((f) => { window.before = new Function(`return (${f})()`)(); }, mine.toString());
    await page.evaluate(() => Promise.all([import('/x-btn.js'), import('/x-btnstate.js')]));
    await page.evaluate(() => Promise.all([...document.querySelectorAll('x-btn, x-btnstate')].map((e) => e.componentOnReady?.())));
    const kept = await page.evaluate((f) => new Function(`return (${f})()`)().map((n, i) => n === window.before[i]), mine.toString());
    assert.deepEqual(kept, [true, true, true, true, true], `resumable ${resumable}`);
    assert.equal(await page.evaluate(() => document.querySelector('x-btn').textContent), 'Save');
    await page.click('x-btnstate button');
    await page.evaluate(() => new Promise((r) => setTimeout(r, 20)));
    assert.equal(await page.evaluate(() => document.querySelector('x-btnstate span').textContent), '2', `resumable ${resumable}`);
    assert.equal(await page.evaluate(() => document.querySelector('x-btnstate button').textContent), '2ab', `resumable ${resumable}`);
    assert.deepEqual(errors, []);
    await browser.close();
  }
});

test("lazyDefine is 'wake' by default (string renderer, hybrid, happy-dom); null and false opt out, per renderer and per render", async () => {
  const page = '<x-click></x-click>';
  const wake = /<script type="rs\/state" e="click" ld="wake" lt="x-click">/;
  const [byDefault, off, offFalse] = await Promise.all([createStringRenderer(strBundle.load), createStringRenderer(strBundle.load, { lazyDefine: null }), createStringRenderer(strBundle.load, { lazyDefine: false })]);
  assert.match(await byDefault(page), wake);
  assert.match(byDefault.sync(page), wake);
  for (const r of [off, offFalse]) assert.doesNotMatch(await r(page), / ld=/);
  assert.doesNotMatch(await byDefault(page, { lazyDefine: null }), / ld=/);
  assert.doesNotMatch(await byDefault(page, { lazyDefine: false }), / ld=/);
  assert.doesNotMatch(byDefault.sync(page, { lazyDefine: null }), / ld=/);
  assert.match(await off(page, { lazyDefine: 'wake' }), wake);
  assert.match(await off(page, { lazyDefine: undefined }) + 'x', /^(?![^]* ld=)/);
  assert.doesNotMatch(await byDefault(page, { resumable: false }), / ld=/);
  await assert.rejects(byDefault(page, { lazyDefine: 'later' }), TypeError);
  // The hybrid renderer, for a page the string renderer takes and one it hands to happy-dom.
  const hy = await createRenderer(({ renderer }) => (renderer === 'string' ? strBundle : domBundle).load(), { renderer: 'string' });
  assert.match(await hy(page), wake);
  assert.match(await hy('<x-async></x-async>'), / ld="wake"/);
  assert.equal(hy.fallbacks, 1);
  assert.doesNotMatch(await hy('<x-async></x-async>', { lazyDefine: null }), / ld=/);
  assert.doesNotMatch(await hy(page, { lazyDefine: false }), / ld=/);
  const hyOff = await createRenderer(({ renderer }) => (renderer === 'string' ? strBundle : domBundle).load(), { renderer: 'string', lazyDefine: false });
  assert.doesNotMatch(await hyOff('<x-async></x-async>'), / ld=/);
  assert.doesNotMatch(await hyOff(page), / ld=/);
});

test('nonce: the bootstrap script carries it, the rs/state data block does not, a bad one throws, and no nonce is byte-identical', async () => {
  const page = '<x-click></x-click>';
  const plain = await strRender(page);
  assert.match(plain, /<script>\(d=>/);
  const out = await strRender(page, { nonce: 'abc123+/_=-' });
  assert.match(out, /<script nonce="abc123\+\/_=-">\(d=>/);
  assert.match(out, /<script type="rs\/state" e="click">/);
  assert.equal(out.replace(' nonce="abc123+/_=-"', ''), plain);
  assert.equal(strRender.sync(page, { nonce: 'n1' }).replace(' nonce="n1"', ''), plain);
  for (const nonce of [undefined, null, '']) assert.equal(await strRender(page, { nonce }), plain);
  assert.doesNotMatch(await strRender(page, { resumable: false, nonce: 'n1' }), /nonce/);
  for (const bad of ['a"b', 'a b', '<x>', 42, {}]) {
    await assert.rejects(() => strRender(page, { nonce: bad }), { name: 'TypeError', message: /nonce/ });
    assert.throws(() => strRender.sync(page, { nonce: bad }), TypeError);
  }
  // The hybrid (string first) and the happy-dom renderer write the same.
  const viaHybrid = await hybrid();
  assert.equal(await viaHybrid(page, { nonce: 'n1' }), strRender.sync(page, { nonce: 'n1' }));
  const fb = '<x-click></x-click><x-async></x-async>'; // falls back to happy-dom
  await assert.rejects(() => viaHybrid(fb, { nonce: 'a"b' }), TypeError);
});

test('nonce: the Express engine middleware sets stencil.nonce from a string or (req, res)', async () => {
  const { stencilEngine } = await import('../express.js');
  const engine = stencilEngine({ hydrate: { renderToString: async () => ({ html: '' }) } });
  const run = (mw, req = {}, res = { locals: {} }) => new Promise((ok) => mw(req, res, (e) => ok({ e, res })));
  assert.equal((await run(engine.nonce('abc'))).res.locals.stencil.nonce, 'abc');
  const r = await run(engine.nonce((q, s) => q.n + s.locals.k), { n: 'x' }, { locals: { k: 'y', stencil: { fullDocument: true } } });
  assert.deepEqual(r.res.locals.stencil, { fullDocument: true, nonce: 'xy' });
  assert.ok((await run(engine.nonce('a"b'))).e instanceof TypeError);
  await engine.close();
});

test('client: under a strict CSP (script-src nonce) the resumable bootstrap runs only with its nonce', chromiumOnly, async () => {
  const browser = await chromium.launch();
  try {
    for (const [nonce, runs] of [['Zm9vYmFy', true], [undefined, false]]) {
      const html = await strRender('<x-click></x-click>', { nonce });
      const page = await browser.newPage();
      const violations = [];
      page.on('console', (m) => /Content Security Policy/.test(m.text()) && violations.push(m.text()));
      await page.route('http://rs.test/**', (route) =>
        route.fulfill({ contentType: 'text/html', headers: { 'content-security-policy': "script-src 'nonce-Zm9vYmFy'" }, body: `<!doctype html><html><body>${html}</body></html>` }),
      );
      await page.goto('http://rs.test/');
      assert.equal(await page.evaluate(() => typeof document.__rsq?.off), runs ? 'function' : 'undefined', `nonce ${nonce}`);
      assert.equal(violations.length > 0, !runs, `nonce ${nonce}: ${violations}`);
      await page.close();
    }
  } finally {
    await browser.close();
  }
});
