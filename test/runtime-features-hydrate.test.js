// A build with `runtimeFeatures` gated (the default, 'auto') hydrates server html in Chromium, and resumes it, as the whole runtime does:
// the page is rendered by runtime-server.js (happy-dom, this process), the client is a production Vite build of the same components.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';

import { build } from 'vite';

import { transpile } from '../index.js';
import { createRenderer, hydrateChunkHref } from '../runtime-server.js';
import stencilrs from '../vite.js';

const fixture = join(import.meta.dirname, 'fixtures/runtime-features');
const RUNTIME = pathToFileURL(join(import.meta.dirname, '../runtime.js')).href;

// The server side: the fixture components compiled for the runtime in this process.
const dir = mkdtempSync(join(tmpdir(), 'rs-features-ssr-'));
const modules = ['rf-counter', 'rf-panel', 'rf-light'].map((tag) => {
  const file = join(dir, `${tag}.mjs`);
  const { code, diagnostics } = transpile(readFileSync(join(fixture, `src/${tag}.tsx`), 'utf8'), { file: `${tag}.tsx`, componentExport: 'stencilrs' });
  assert.deepEqual(diagnostics.filter((d) => d.level === 'error'), []);
  writeFileSync(file, code.replaceAll('"@popcorn245/stencilrs/runtime"', JSON.stringify(RUNTIME)));
  return pathToFileURL(file).href;
});
// `lazyDefine: null`: these tests wait for the tags to be defined on load, the eager path (the default 'wake' holds them back until an event).
const render = await createRenderer(() => Promise.all(modules.map((m) => import(m))), { lazyDefine: null });

let chromium;
try {
  ({ chromium } = createRequire(import.meta.url)('playwright'));
} catch {
  // no browser here
}
const chromiumOnly = { skip: !chromium && 'playwright not installed', timeout: 120000 };

/** The chunks of the builds `client` made, by file name (`runtime-hydrate-<hash>.js`): served next to `/out.js`. */
const chunks = new Map();

/** The client: the fixture's components in a production browser build (default runtimeFeatures), as `/out.js` (`all`: the code of every chunk, to look into). */
const client = async (entry, options = {}, { minify = true, all = false } = {}) => {
  const result = await build({
    root: fixture,
    configFile: false,
    logLevel: 'silent',
    plugins: [stencilrs({ runtime: 'stencilrs', ...options })],
    build: { write: false, minify, lib: { entry: join(fixture, entry), formats: ['es'], fileName: 'out' } },
  });
  const files = [result].flat().flatMap((r) => r.output);
  const out = files.filter((o) => o.type === 'chunk');
  for (const o of out) if (!o.isEntry) chunks.set(o.fileName, o.code);
  client.manifest = files.find((o) => o.fileName === 'stencilrs-hydrate.json')?.source;
  return all ? out.map((o) => o.code).join('\n') : out.find((o) => o.isEntry).code;
};

const SHADOW_PAGE = '<rf-panel><b slot="title">T</b>body text</rf-panel><rf-counter label="solo"></rf-counter>';
const LIGHT_PAGE = '<rf-light><i>inside</i> and text</rf-light>';

/** Loads `html` with the client bundle in Chromium and returns what the page looks like before the script, after it, and after two clicks. */
const visit = async (html, js, { clicks = 'rf-counter' } = {}) => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    const errors = [];
    // What the page asked for, and whether the client script had been let go by then.
    const requests = [];
    let freed = false;
    page.on('request', (r) => requests.push({ path: new URL(r.url()).pathname, afterRelease: freed }));
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => ['error', 'warning'].includes(m.type()) && errors.push(m.text()));
    await page.route('http://rf.test/**', (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/') return route.fulfill({ contentType: 'text/html', body: `<!doctype html><html><head></head><body>${html}<script type="module" src="/out.js"></script></body></html>` });
      if (path === '/out.js') return route.fulfill({ contentType: 'text/javascript', body: js });
      return chunks.has(path.slice(1)) ? route.fulfill({ contentType: 'text/javascript', body: chunks.get(path.slice(1)) }) : route.fulfill({ status: 404, body: '' });
    });
    // The server's nodes (not its <style> tags: a shadow root's give way to an adopted sheet), before the client script runs: the page waits for the module's load by holding `/out.js` back.
    let release;
    const held = new Promise((r) => (release = r));
    await page.route('http://rf.test/out.js', async (route) => {
      await held;
      return route.fulfill({ contentType: 'text/javascript', body: js });
    });
    await page.goto('http://rf.test/', { waitUntil: 'commit' });
    await page.waitForSelector(clicks, { state: 'attached' });
    const walk = `(() => { const out = []; const visit = (root) => { for (const el of root.querySelectorAll('*')) { if (el.localName !== 'style') out.push(el); if (el.shadowRoot) visit(el.shadowRoot); } }; visit(document.body); return out; })()`;
    const before = await page.evaluate(`(window.__server = ${walk}).length`);
    freed = true;
    release();
    await page.waitForFunction(() => customElements.get('rf-counter') || customElements.get('rf-light'));
    await page.evaluate(() => new Promise((r) => setTimeout(r, 50)));
    const state = await page.evaluate(`({
      kept: window.__server.filter((n) => n.isConnected).length,
      now: ${walk}.length,
      waiting: [...document.querySelectorAll('rf-panel, rf-counter, rf-light')].map((e) => e.localName + ':' + (e.__lazy ? 'waiting' : 'awake')),
      marks: document.querySelectorAll('[r\\\\:n],[r\\\\:l],[r\\\\:e]').length,
    })`);
    return { page, browser, before, state, errors, requests };
  } catch (e) {
    await browser.close();
    throw e;
  }
};

const withPage = async (html, js, fn, options) => {
  const v = await visit(html, js, options);
  try {
    return await fn(v);
  } finally {
    await v.browser.close();
  }
};

/** What `rf-counter solo` shows. */
const solo = (page) => page.evaluate(() => {
  const c = document.querySelector('body > rf-counter');
  return { text: c.shadowRoot.querySelector('button').textContent.trim(), on: [...c.shadowRoot.querySelectorAll('li')].map((li) => li.className) };
});

test('default build (auto), resumable html: waits, then wakes on a click, keeping the server\'s nodes', chromiumOnly, async () => {
  const js = await client('shadow.ts');
  const readable = await client('shadow.ts', {}, { minify: false, all: true });
  assert.ok(readable.includes('function hydrateEl') && readable.includes('function resumeEl') && !readable.includes('SlotPart ='), 'sanity: hydration and resuming are in this build, the light-DOM half is not');
  const html = await render(SHADOW_PAGE);
  assert.match(html, /<script type="rs\/state"/);
  await withPage(html, js, async ({ page, state, before, errors }) => {
    assert.equal(state.waiting.length, 2); // the panel and the solo counter; the panel's own counter is in its shadow root
    // Everything waits: nothing hydrated on load, and every server node is still there.
    assert.equal(state.waiting.filter((w) => w.endsWith(':waiting')).length, state.waiting.length);
    assert.equal(state.kept, before);
    assert.equal((await solo(page)).text, 'solo: 0');
    const button = await page.evaluateHandle(() => document.querySelector('body > rf-counter').shadowRoot.querySelector('button'));
    await page.click('body > rf-counter button');
    await page.click('body > rf-counter button');
    await page.evaluate(() => new Promise((r) => setTimeout(r, 30)));
    assert.deepEqual(await solo(page), { text: 'solo: 2', on: ['', '', 'on'] });
    assert.equal(await page.evaluate((b) => document.querySelector('body > rf-counter').shadowRoot.querySelector('button') === b, button), true, 'the server\'s button, not a new one');
    // The panel and its inner counter are untouched: still waiting.
    assert.deepEqual(await page.evaluate(() => [document.querySelector('rf-panel').__lazy, document.querySelector('rf-panel').shadowRoot.querySelector('rf-counter').__lazy].map(Boolean)), [true, true]);
    assert.deepEqual(errors, []);
  });
});

test('default build (auto), non-resumable html: every component hydrates on load, in place', chromiumOnly, async () => {
  const js = await client('shadow.ts');
  const html = await render(SHADOW_PAGE, { resumable: false });
  assert.doesNotMatch(html, /rs\/state/);
  await withPage(html, js, async ({ page, state, before, errors }) => {
    assert.equal(state.waiting.every((w) => w.endsWith(':awake')), true, state.waiting.join());
    assert.equal(state.kept, before, 'every server node survived');
    assert.equal(state.marks, 0, 'the claim marks are gone');
    await page.click('body > rf-counter button');
    await page.evaluate(() => new Promise((r) => setTimeout(r, 30)));
    assert.deepEqual(await solo(page), { text: 'solo: 1', on: ['', 'on', ''] });
    // a slotted node of the panel is the server's
    assert.equal(await page.evaluate(() => document.querySelector('rf-panel b').isConnected && window.__server.includes(document.querySelector('rf-panel b'))), true);
    assert.deepEqual(errors, []);
  });
});

test('build with resume: false, non-resumable html', chromiumOnly, async () => {
  const features = { server: false, hot: false, light: false, signals: false, vnode: false, resume: false };
  const js = await client('shadow.ts', { runtimeFeatures: features });
  const readable = await client('shadow.ts', { runtimeFeatures: features }, { minify: false, all: true });
  assert.ok(!readable.includes('resumeEl') && readable.includes('function hydrateEl'));
  await withPage(await render(SHADOW_PAGE, { resumable: false }), js, async ({ page, state, before, errors }) => {
    assert.equal(state.kept, before);
    await page.click('body > rf-counter button');
    await page.evaluate(() => new Promise((r) => setTimeout(r, 30)));
    assert.deepEqual(await solo(page), { text: 'solo: 1', on: ['', 'on', ''] });
    assert.deepEqual(errors, []);
  });
});

test('a light-DOM component on the gated build: the plugin turns light on, and the slotted nodes stay the server\'s', chromiumOnly, async () => {
  const js = await client('all.ts');
  assert.ok((await client('all.ts', {}, { minify: false, all: true })).includes('SlotPart ='), 'auto found the scoped component');
  for (const resumable of [false, true]) {
    await withPage(await render(LIGHT_PAGE, { resumable }), js, async ({ page, state, before, errors }) => {
      assert.equal(state.kept, before, `resumable: ${resumable}`);
      if (resumable) await page.evaluate(() => document.querySelector('rf-light').componentOnReady());
      assert.equal(await page.evaluate(() => document.querySelector('rf-light').textContent), 'inside and text');
      assert.equal(await page.evaluate(() => document.querySelector('rf-light i').isConnected && window.__server.includes(document.querySelector('rf-light i'))), true);
      assert.deepEqual(errors, []);
    }, { clicks: 'rf-light' });
  }
});

test('gated and whole-runtime builds hydrate the same page to the same result', chromiumOnly, async () => {
  const gated = await client('shadow.ts');
  const whole = await client('shadow.ts', { runtimeFeatures: false });
  assert.ok((await client('shadow.ts', { runtimeFeatures: false }, { all: true })).length > (await client('shadow.ts', {}, { all: true })).length);
  const html = await render(SHADOW_PAGE, { resumable: false });
  const results = [];
  for (const js of [gated, whole]) {
    await withPage(html, js, async ({ page, state, before }) => {
      await page.click('body > rf-counter button');
      await page.click('body > rf-counter button');
      await page.evaluate(() => new Promise((r) => setTimeout(r, 30)));
      results.push({ kept: state.kept === before, marks: state.marks, shown: await solo(page), html: await page.evaluate(() => document.body.innerHTML.replace(/<script[^]*$/, '')) });
    });
  }
  assert.deepEqual(results[0], results[1]);
  assert.equal(results[0].kept, true);
});

test('a build without hydration on a server-rendered page says so (never a silent second render)', chromiumOnly, async () => {
  const js = await client('shadow.ts', { runtimeFeatures: 'client' });
  assert.ok(!(await client('shadow.ts', { runtimeFeatures: 'client' }, { minify: false, all: true })).includes('function hydrateEl'));
  await withPage(await render(SHADOW_PAGE, { resumable: false }), js, async ({ errors }) => {
    assert.equal(errors.filter((e) => /server-rendered page, build without hydration/.test(e)).length, 1, 'once for the page, not once per component');
  });
});

const HYDRATE_CHUNK = /^\/runtime-hydrate-.*\.js$/;

const LAZY = { lazyHydration: true };

test('a library build (build.lib) has no hydration chunk by default: one script, the tags defined at once, hydration in place', chromiumOnly, async () => {
  const js = await client('shadow.ts');
  assert.equal(client.manifest, undefined, 'no stencilrs-hydrate.json');
  assert.deepEqual([...chunks.keys()].filter((k) => HYDRATE_CHUNK.test(`/${k}`)), [], 'no chunk of its own');
  assert.equal(js.includes('stencilrs: hydration chunk'), false, 'the code that loads one is not in the build');
  assert.equal((await render(SHADOW_PAGE, { hydrateChunk: '/runtime-hydrate-x.js' })).includes('modulepreload'), true, 'the renderer writes the link it is told to (the app decides)');
  await withPage(await render(SHADOW_PAGE), js, async ({ page, requests, state, before, errors }) => {
    assert.deepEqual(requests.filter((r) => HYDRATE_CHUNK.test(r.path)), []);
    assert.equal(state.kept, before, 'hydrated over the server\'s nodes');
    assert.equal(await page.evaluate(() => !!customElements.get('rf-counter')), true);
    await page.click('body > rf-counter button');
    await page.evaluate(() => new Promise((r) => setTimeout(r, 30)));
    assert.equal((await solo(page)).text, 'solo: 1');
    assert.deepEqual(errors, []);
  });
});

test('lazyHydration: a client-only page (no server-rendered host) never fetches the hydration chunk', chromiumOnly, async () => {
  const js = await client('shadow.ts', LAZY);
  assert.ok([...chunks.keys()].some((k) => HYDRATE_CHUNK.test(`/${k}`)), 'sanity: this build has the chunk');
  await withPage('<rf-counter label="solo"></rf-counter>', js, async ({ page, requests, errors }) => {
    // The component rendered on the client, and nothing asked for the chunk.
    assert.equal(await page.evaluate(() => document.querySelector('rf-counter').shadowRoot.querySelector('button').textContent.trim()), 'solo: 0');
    await page.click('body > rf-counter button');
    await page.evaluate(() => new Promise((r) => setTimeout(r, 30)));
    assert.equal((await solo(page)).text, 'solo: 1');
    assert.deepEqual(requests.filter((r) => HYDRATE_CHUNK.test(r.path)), []);
    assert.deepEqual(errors, []);
  });
});

test('lazyHydration: a client-only page is searched for server-rendered hosts once, not once per tag; one added later still hydrates', chromiumOnly, async () => {
  const js = await client('all.ts', LAZY);
  const spy = 'window.__looked = 0; { const own = Document.prototype.querySelector; Document.prototype.querySelector = function (s) { if (s.includes("[s-rs]")) window.__looked++; return own.call(this, s); }; }\n';
  await withPage('<rf-counter label="solo"></rf-counter>', spy + js, async ({ page, requests, errors }) => {
    assert.equal(await page.evaluate(() => window.__looked), 1);
    assert.deepEqual(requests.filter((r) => HYDRATE_CHUNK.test(r.path)), []);
    const html = (await render('<rf-counter label="late"></rf-counter>')).replace(/<script[\s\S]*$/, '');
    await page.evaluate((h) => { const d = document.createElement('div'); d.id = 'late'; d.setHTMLUnsafe(h); window.__btn = d.querySelector('rf-counter').shadowRoot.querySelector('button'); document.body.append(d); }, html);
    await page.waitForFunction(() => document.querySelector('#late rf-counter').__f & 64);
    assert.equal(requests.filter((r) => HYDRATE_CHUNK.test(r.path)).length, 1);
    await page.click('#late button');
    await page.evaluate(() => new Promise((r) => setTimeout(r, 30)));
    assert.equal(await page.evaluate(() => window.__btn.isConnected && window.__btn.textContent.trim()), 'late: 1');
    assert.deepEqual(errors, []);
  });
});

test('lazyHydration: a server-rendered page preloads the hydration chunk with the runtime (modulepreload), and hydrates when it is there', chromiumOnly, async () => {
  const js = await client('shadow.ts', LAZY);
  const file = JSON.parse(client.manifest).file;
  assert.match(`/${file}`, HYDRATE_CHUNK);
  assert.equal(hydrateChunkHref(JSON.parse(client.manifest)), `/${file}`);
  assert.equal(hydrateChunkHref({ hydrate: file }, '/static'), `/static/${file}`);
  const html = await render(SHADOW_PAGE, { hydrateChunk: `/${file}` });
  assert.match(html, new RegExp(`^<link rel="modulepreload" href="/${file.replace('.', '\\.')}">`));
  assert.equal((await render('<p>no hosts</p>', { hydrateChunk: `/${file}` })).includes('modulepreload'), false, 'a fragment with nothing to hydrate does not preload');
  assert.equal((await render(SHADOW_PAGE)).includes('modulepreload'), false, 'no hydrateChunk, no link');
  await withPage(html, js, async ({ page, requests, state, before, errors }) => {
    const asked = requests.filter((r) => HYDRATE_CHUNK.test(r.path));
    assert.equal(asked.length, 1, 'fetched once');
    assert.equal(asked[0].afterRelease, false, 'in parallel with the runtime: asked for before the client script was let go');
    assert.equal(state.kept, before, 'hydrated over the server\'s nodes');
    assert.equal((await solo(page)).text, 'solo: 0');
    await page.click('body > rf-counter button');
    await page.evaluate(() => new Promise((r) => setTimeout(r, 30)));
    assert.equal((await solo(page)).text, 'solo: 1');
    assert.deepEqual(errors, []);
  });
});

test('lazyHydration: a server-rendered page without the preload still hydrates (the chunk is fetched when the runtime finds the hosts)', chromiumOnly, async () => {
  const js = await client('shadow.ts', LAZY);
  await withPage(await render(SHADOW_PAGE), js, async ({ requests, state, before, errors }) => {
    const asked = requests.filter((r) => HYDRATE_CHUNK.test(r.path));
    assert.equal(asked.length, 1);
    assert.equal(asked[0].afterRelease, true);
    assert.equal(state.kept, before);
    assert.deepEqual(errors, []);
  });
});

/** An app build (not `build.lib`, which keeps hydration inline), with the entry as `/out.js` and the other chunks next to it. */
const app = async (options = {}) => {
  const result = await build({
    root: fixture,
    configFile: false,
    logLevel: 'silent',
    plugins: [stencilrs({ runtime: 'stencilrs', ...options })],
    build: { write: false, rolldownOptions: { input: join(fixture, 'shadow.ts'), output: { entryFileNames: 'out.js', chunkFileNames: '[name]-[hash].js' } } },
  });
  const out = [result].flat().flatMap((r) => r.output).filter((o) => o.type === 'chunk');
  for (const o of out) if (!o.isEntry) chunks.set(o.fileName, o.code);
  return { js: out.find((o) => o.fileName === 'out.js').code, split: out.some((o) => HYDRATE_CHUNK.test(`/${o.fileName}`)) };
};

test("an app build splits hydration off by default under 'auto', and not when the build says a server renders it", async () => {
  assert.equal((await app()).split, true);
  assert.equal((await app({ lazyHydration: false })).split, false);
  assert.equal((await app({ hydrateClient: { split: false, manifest: false } })).split, false, 'hydrateClient: no second request');
  assert.equal((await app({ stringRenderer: true })).split, false, 'stringRenderer: no second request');
  assert.equal((await app({ runtimeFeatures: 'all' })).split, false);
  assert.equal((await app({ runtimeFeatures: false })).split, false);
});

test('default app build: a resumable server page fetches the hydration chunk, keeps the server nodes and wakes on a click', chromiumOnly, async () => {
  const { js } = await app();
  await withPage(await render(SHADOW_PAGE), js, async ({ page, requests, state, before, errors }) => {
    assert.equal(requests.filter((r) => HYDRATE_CHUNK.test(r.path)).length, 1);
    assert.equal(state.kept, before);
    await page.click('body > rf-counter button');
    await page.waitForFunction(() => document.querySelector('body > rf-counter').shadowRoot.querySelector('button').textContent.trim() === 'solo: 1');
    assert.deepEqual(errors, []);
  });
});
