// `stencilrs({ hydrateClient })`: the browser build that adopts the server's html (docs/vite-plugin.md), its flags with the option
// on and off, the per-component modules and manifest, and (Chromium, when there is one) that a page rendered by `buildHydrate` is
// hydrated in place by those modules.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { build } from 'vite';

import { buildHydrate } from '../ssr.js';
import stencilrs, { hydrateClientOptions, runtimeFlags } from '../vite.js';

const fixture = join(dirname(fileURLToPath(import.meta.url)), 'fixtures/hydrate-client');

test('runtimeFlags: the option off leaves exactly what buildFlags and dev ask for', () => {
  assert.deepEqual(runtimeFlags({}), {});
  assert.deepEqual(runtimeFlags({ buildFlags: { hydrateClientSide: false } }), { hydrateClientSide: false });
  assert.deepEqual(runtimeFlags({ signals: true, buildFlags: { a: true }, dev: true }), { vdomSignals: true, a: true, hotModuleReplacement: true, isDev: true });
});

test('runtimeFlags: hydrateClient turns the runtime\'s client hydration on, over buildFlags', () => {
  assert.deepEqual(runtimeFlags({ hydrateClient: true }), { hydrateClientSide: true });
  assert.deepEqual(runtimeFlags({ hydrateClient: true, buildFlags: { hydrateClientSide: false, slotRelocation: false } }), { hydrateClientSide: true, slotRelocation: false });
});

test('hydrateClientOptions: defaults, the object form, and what it refuses', () => {
  assert.equal(hydrateClientOptions(undefined), false);
  assert.equal(hydrateClientOptions(false), false);
  assert.deepEqual(hydrateClientOptions(true), { split: true, manifest: 'components.json', dir: 'components', tags: {}, collections: [], islands: false });
  assert.deepEqual(hydrateClientOptions({ split: false, manifest: false, dir: '/c/' }), { split: false, manifest: false, dir: 'c', tags: {}, collections: [], islands: false });
  assert.throws(() => hydrateClientOptions({ splt: true }), /unknown option "splt"/);
  assert.throws(() => hydrateClientOptions('yes'), /boolean or an object/);
  assert.throws(() => stencilrs({ hydrateClient: true, componentExport: 'ssr' }), /cannot be combined with componentExport: 'ssr'/);
});

// The tests that read the `BUILD.x = ...` lines the components write run with `foldRuntimeFlags: false`; the Chromium tests that adopt server nodes
// run with the default (folded flags).
const bundle = async (options, { entry = 'all.ts' } = {}) => {
  const result = await build({
    root: fixture,
    configFile: false,
    logLevel: 'silent',
    plugins: [stencilrs(options)],
    build: { write: false, minify: false, lib: { entry: join(fixture, entry), formats: ['es'], fileName: 'out' } },
  });
  return new Map([result].flat().flatMap((r) => r.output.map((o) => [o.fileName, o.type === 'chunk' ? o.code : String(o.source)])));
};

test('default build: one bundle, byte for byte the same with and without the option spelled out', async () => {
  const plain = await bundle({});
  const off = await bundle({ hydrateClient: false });
  assert.equal([...plain.keys()].some((f) => f.startsWith('components')), false, 'no per-component module without the option');
  assert.deepEqual([...off], [...plain]);
  assert.doesNotMatch(plain.get('out.js'), /BUILD\.hydrateClientSide\s*=/);
});

test('buildFlags: { hydrateClientSide: false } (the default build\'s way off) is unchanged by this feature', async () => {
  const code = (await bundle({ buildFlags: { hydrateClientSide: false }, foldRuntimeFlags: false })).get('out.js');
  assert.match(code, /BUILD\.hydrateClientSide = false;/);
});

test('hydrateClient: the flag, a module per component, and the manifest', async () => {
  const out = await bundle({ hydrateClient: true, foldRuntimeFlags: false });
  assert.ok(out.has('components/x-counter.js') && out.has('components/x-note.js'));
  assert.match(out.get('components/x-counter.js'), /BUILD\.hydrateClientSide = true;/);
  assert.match(out.get('components/x-counter.js'), /defineCustomElement\(XCounter, \[/);
  const manifest = JSON.parse(out.get('components.json'));
  assert.equal(manifest.version, 1);
  assert.deepEqual(manifest.tags, { 'x-counter': 'components/x-counter.js', 'x-note': 'components/x-note.js' });
  // The chunks a module needs are chunks of this build: nothing external, nothing the module itself is.
  for (const [file, imports] of Object.entries(manifest.imports)) for (const i of imports) assert.ok(out.has(i) && i !== file, `${file} imports ${i}`);
  // the user's own entry still exists and imports the components
  assert.match(out.get('out.js'), /components\/x-counter\.js/);
});

test('runtime: stencilrs: the hydration chunk is opt-in (lazyHydration); its file is written for the server (stencilrs-hydrate.json)', async () => {
  const none = await bundle({ runtime: 'stencilrs', hydrateClient: true, foldRuntimeFlags: false });
  assert.equal(none.has('stencilrs-hydrate.json'), false, 'off by default');
  assert.equal([...none.keys()].some((f) => f.includes('runtime-hydrate')), false);
  const out = await bundle({ runtime: 'stencilrs', lazyHydration: true, hydrateClient: true, foldRuntimeFlags: false });
  const { file } = JSON.parse(out.get('stencilrs-hydrate.json'));
  assert.match(file, /^runtime-hydrate-.*\.js$/);
  assert.ok(out.has(file), 'a chunk of this build');
  const client = await bundle({ runtime: 'stencilrs', lazyHydration: true, runtimeFeatures: 'client' });
  assert.equal(client.has('stencilrs-hydrate.json'), false);
  assert.equal([...client.keys()].some((f) => f.includes('runtime-hydrate')), false);
  assert.equal((await bundle({ lazyHydration: true, hydrateClient: true, foldRuntimeFlags: false })).has('stencilrs-hydrate.json'), false, "Stencil's own runtime has none");
});

test('hydrateClient: { split: false } is the flag alone, { manifest: false } and { dir } name the output', async () => {
  const flagOnly = await bundle({ hydrateClient: { split: false }, foldRuntimeFlags: false });
  assert.equal([...flagOnly.keys()].some((f) => f.startsWith('components')), false);
  assert.match(flagOnly.get('out.js'), /BUILD\.hydrateClientSide = true;/);
  const named = await bundle({ hydrateClient: { manifest: false, dir: 'tags' }, foldRuntimeFlags: false });
  assert.ok(named.has('tags/x-counter.js'));
  assert.equal(named.has('components.json'), false);
});

// --- Chromium -------------------------------------------------------------------------------------------------------

const chromiumPath = () => {
  const candidates = [process.env.STENCILRS_CHROMIUM, join(process.env.PLAYWRIGHT_BROWSERS_PATH ?? '/opt/pw-browsers', 'chromium')];
  try {
    candidates.push(createRequire(import.meta.url)('playwright').chromium.executablePath());
  } catch {
    return null;
  }
  return candidates.find((c) => c && existsSync(c)) ?? null;
};
const executablePath = chromiumPath();
const chromiumOnly = { skip: !executablePath && 'no Chromium (playwright or its browser is not installed)' };

const PAGE = `<x-counter id="c" data-server="1"><span id="slotted" data-server="1">slotted</span></x-counter>`;

/** The hydrate app of the fixture, and what it renders the page to. */
const renderPage = async () => {
  const { code } = await buildHydrate({ root: fixture, srcDir: 'src', namespace: 'fixture', logLevel: 'silent' });
  // buildHydrate's code is an ES module (docs: `<outDir>/index.js`), so it is loaded as one, not required.
  const dir = await mkdtemp(join(process.env.TMPDIR ?? '/tmp', 'hydrate-client-'));
  const file = join(dir, 'index.mjs');
  await writeFile(file, code);
  const app = await import(pathToFileURL(file).href);
  const result = await app.renderToString(`<!doctype html><html><head></head><body>${PAGE}</body></html>`, { fullDocument: true, serializeShadowRoot: 'declarative-shadow-dom', prettyHtml: false, buildId: 'fixture' });
  return result.html;
};

/** Loads the manifest's modules the way a client loader has to: every module first, `customElements.define` held back, then all defined at once. */
const BOOT = `
const manifest = await (await fetch('/components.json')).json();
const held = [];
const define = customElements.define;
customElements.define = (...args) => void held.push(args);
await Promise.all(Object.values(manifest.tags).map((f) => import('/' + f)));
customElements.define = define;
for (const args of held) customElements.get(args[0]) || define.apply(customElements, args);
window.__booted = true;
`;

const hydrateIn = async (html, files) => {
  const { chromium } = createRequire(import.meta.url)('playwright');
  const browser = await chromium.launch({ executablePath, args: ['--no-sandbox'] });
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
    await page.route('http://fixture.test/**', (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/') return route.fulfill({ contentType: 'text/html', body: html });
      const body = files.get(path.slice(1));
      return body === undefined ? route.fulfill({ status: 404, body: '' }) : route.fulfill({ contentType: path.endsWith('.json') ? 'application/json' : 'text/javascript', body });
    });
    await page.goto('http://fixture.test/');
    // The server's nodes (shadow roots included), before any script runs.
    const marked = await page.evaluate(() => {
      const nodes = [];
      const visit = (root) => {
        for (const el of root.querySelectorAll('*')) {
          nodes.push(el);
          if (el.shadowRoot) visit(el.shadowRoot);
        }
      };
      visit(document.body);
      window.__server = nodes;
      return nodes.length;
    });
    const before = await page.evaluate(() => document.querySelector('x-counter').shadowRoot?.querySelector('button')?.textContent);
    await page.addScriptTag({ type: 'module', content: BOOT });
    await page.waitForFunction(() => window.__booted);
    await page.waitForFunction(() => document.querySelector('x-counter')?.classList.contains('hydrated') && document.querySelector('x-counter').shadowRoot.querySelector('x-note')?.classList.contains('hydrated'), null, { timeout: 10000 });
    await page.waitForTimeout(200);
    const adopted = await page.evaluate(() => window.__server.filter((n) => n.isConnected).length);
    // Without hydration the client renders next to the server's tree, in the same declarative shadow root: the client's button is the last one.
    const renders = await page.evaluate(() => document.querySelector('x-counter').shadowRoot.querySelectorAll('.counter').length);
    const button = page.locator('x-counter button').last();
    // One render per click: the runtime batches updates, and a second click inside the first one's (upstream-throwing, see below) render is lost.
    for (const n of [1, 2]) {
      await button.click();
      await page.waitForFunction((n) => document.querySelector('x-counter').shadowRoot.querySelector('.counter:last-child button').textContent.trim() === `count: ${n}`, n, { timeout: 10000 });
    }
    const after = await page.evaluate(() => [...document.querySelector('x-counter').shadowRoot.querySelectorAll('button')].at(-1).textContent.trim());
    const slotted = await page.evaluate(() => document.querySelector('#slotted').dataset.server);
    return { marked, adopted, renders, before: before?.trim(), after, slotted, errors };
  } finally {
    await browser.close();
  }
};

// @stencil/core 5.0.0-beta.25's client runtime throws "Cannot read properties of undefined (reading 'length')" in `patch` when a hydrated
// component re-renders over childless elements (`oldChildren !== null` is true for the undefined `$children$` of a vnode rebuilt from server html);
// the render that threw leaves its vnode without `$elm$`, so a later render can also fail with "reading 'nodeType'". Stencil's own lazy build does
// the same on its own server render (examples/ui-kit/ssr/smoke.mjs). The DOM is still updated; anything else is a failure.
const UPSTREAM = /reading '(length|nodeType)'/;

test('Chromium: the hydrating client adopts the hydrate app\'s nodes and the components work', { ...chromiumOnly, timeout: 120000 }, async () => {
  const html = await renderPage();
  assert.match(html, /<x-counter[^>]*s-id="/, 'the server rendered with hydration ids');
  const files = await bundle({ hydrateClient: true });
  const r = await hydrateIn(html, files);
  assert.equal(r.before, 'count: 0', 'the server rendered the button');
  assert.equal(r.adopted, r.marked, `every server node survived (${r.adopted} of ${r.marked})`);
  assert.equal(r.renders, 1, 'one tree in the shadow root: the server\'s, adopted');
  assert.equal(r.after, 'count: 2', 'two clicks, two renders');
  assert.equal(r.slotted, '1', 'the slotted light-DOM node is the server\'s');
  assert.deepEqual(r.errors.filter((e) => !UPSTREAM.test(e)), []);
});

test('Chromium: without hydrateClient the same modules render again next to the server nodes (the flag is what adopts them)', { ...chromiumOnly, timeout: 120000 }, async () => {
  const html = await renderPage();
  // `split` still on, the flag off: what the default Ionic config does (`buildFlags: { hydrateClientSide: false }`).
  const files = await bundle({ hydrateClient: true, buildFlags: {}, foldRuntimeFlags: false });
  const flagOff = new Map([...files].map(([f, c]) => [f, typeof c === 'string' ? c.replaceAll('BUILD.hydrateClientSide = true;', 'BUILD.hydrateClientSide = false;') : c]));
  const r = await hydrateIn(html, flagOff);
  assert.equal(r.renders, 2, 'with hydration compiled out the client renders a second tree beside the server\'s declarative shadow root');
  assert.equal(r.after, 'count: 2', 'it still works, it just rendered again');
});

// --- s-end (stenciljs/core#7097, @stencil/core 5.0.0-rc.21) ----------------------------------------------------------
// The client runtime of `hydrateClient` is Stencil's own, so the parse gate is Stencil's too (stencilrs' resumable runtime has no gate: it
// takes its state from `s-rs` and a state script, not from end markers). A streamed host is held until its `<!--e.N-->` end comment is
// parsed, or the document has loaded; client code that knows the host is complete can set `s-end` instead, and hydration removes it.

/** Streams `head` (the page up to a host that is still open), holds the response open for `holdMs`, then ends it with `tail`. */
const streamIn = async ({ head, tail, files, holdMs }) => {
  const http = await import('node:http');
  const server = http.createServer((req, res) => {
    const path = new URL(req.url, 'http://x').pathname;
    if (path !== '/') {
      const body = files.get(path.slice(1));
      res.writeHead(body === undefined ? 404 : 200, { 'content-type': path.endsWith('.json') ? 'application/json' : 'text/javascript' });
      return res.end(body ?? '');
    }
    res.writeHead(200, { 'content-type': 'text/html' });
    res.write(head);
    setTimeout(() => res.end(tail), holdMs);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { chromium } = createRequire(import.meta.url)('playwright');
  const browser = await chromium.launch({ executablePath, args: ['--no-sandbox'] });
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    // Each module is loaded, then every tag defined at once (BOOT's order), as soon as the document has the first chunk.
    await page.goto(`http://127.0.0.1:${server.address().port}/`, { waitUntil: 'commit' });
    await page.waitForFunction(() => document.querySelector('x-counter'));
    await page.addScriptTag({ type: 'module', content: BOOT });
    await page.waitForFunction(() => window.__booted);
    // The response is still open: the document is loading.
    const state = await page.evaluate(() => document.readyState);
    // The server's html already says `class="hydrated"`: the client has hydrated a host once it has taken off the host's `s-id`.
    const hydratedWhileLoading = await page
      .waitForFunction(() => !document.querySelector('x-counter').hasAttribute('s-id'), null, { timeout: 2000 })
      .then(() => true, () => false);
    const whileLoading = await page.evaluate(() => ({ readyState: document.readyState, sEnd: document.querySelector('x-counter').hasAttribute('s-end'), hydrated: document.querySelector('x-counter').classList.contains('hydrated') }));
    return { state, hydratedWhileLoading, whileLoading, errors, page, browser, server };
  } catch (e) {
    await browser.close();
    server.close();
    throw e;
  }
};

test('Chromium: a host with s-end and no end comment hydrates before DOMContentLoaded, and hydration removes s-end', { ...chromiumOnly, timeout: 120000 }, async () => {
  const html = await renderPage();
  const files = await bundle({ hydrateClient: true });
  const open = html.indexOf('</x-counter>');
  assert.ok(open > 0 && /<!--e\.\d+-->/.test(html), 'the server wrote an end comment');
  const id = /<x-counter[^>]*\bs-id="(\d+)"/.exec(html)[1];
  const withoutEnd = html.replace(`<!--e.${id}-->`, '');
  assert.ok(!withoutEnd.includes(`<!--e.${id}-->`));
  const cut = withoutEnd.indexOf('</x-counter>');
  const run = async (head) => {
    const r = await streamIn({ head: head.slice(0, cut), tail: withoutEnd.slice(cut), files, holdMs: 4000 });
    const done = await r.page.evaluate(() => new Promise((res) => (document.readyState === 'loading' ? document.addEventListener('DOMContentLoaded', () => res(true)) : res(true))));
    const final = await r.page.evaluate(() => ({ hydrated: !document.querySelector('x-counter').hasAttribute('s-id'), sEnd: document.querySelector('x-counter').hasAttribute('s-end') }));
    await r.browser.close();
    r.server.close();
    return { ...r, done, final };
  };
  // Without s-end the gate holds the host while the document loads: it cannot know the parser is done with it.
  const held = await run(withoutEnd);
  assert.equal(held.state, 'loading');
  assert.equal(held.hydratedWhileLoading, false, 'no end comment and no s-end: held until the document has loaded');
  assert.equal(held.final.hydrated, true, 'released once the document has loaded');
  // With s-end on the host (client code, or a wrapper that lost the end comment) it hydrates while the response is still streaming.
  const marked = withoutEnd.replace(/<x-counter(?=[\s>])/, '<x-counter s-end=""');
  const markedCut = marked.indexOf('</x-counter>');
  const r = await streamIn({ head: marked.slice(0, markedCut), tail: marked.slice(markedCut), files, holdMs: 4000 });
  try {
    assert.equal(r.state, 'loading', 'the document is still loading');
    assert.equal(r.hydratedWhileLoading, true, 'hydrated before DOMContentLoaded');
    assert.equal(r.whileLoading.readyState, 'loading');
    assert.equal(r.whileLoading.sEnd, false, 'hydration removed s-end');
    assert.deepEqual(r.errors.filter((e) => !UPSTREAM.test(e)), []);
  } finally {
    await r.browser.close();
    r.server.close();
  }
});
