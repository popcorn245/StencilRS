// `lazy` left undefined (docs/vite-plugin.md, "The default"): `'auto'` for a browser app build with page information, else off.
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { build, createLogger, createServer } from 'vite';

import stencilrs from '../vite.js';

const here = dirname(fileURLToPath(import.meta.url));
const made = [];
after(() => made.forEach((d) => rmSync(d, { recursive: true, force: true })));

/** A copy of fixtures/lazy (an html entry, side-effect imports of seven components), with `files` written over it. */
const app = (files = {}) => {
  const root = mkdtempSync(join(here, '.lazy-default-'));
  made.push(root);
  cpSync(join(here, 'fixtures/lazy'), root, { recursive: true });
  for (const [name, content] of Object.entries(files)) writeFileSync(join(root, name), content);
  return root;
};

const NOTE = /page-aware build \(lazy: 'auto'/;
const run = async (root, { options = {}, config = {}, level = 'info' } = {}) => {
  const lines = [];
  const logger = createLogger(level, { allowClearScreen: false });
  logger.info = (m) => level === 'info' && lines.push(m);
  const { build: buildOptions = {}, ...rest } = config;
  const result = await build({ root, configFile: false, customLogger: logger, plugins: [stencilrs(options)], ...rest, build: { write: false, minify: false, ...buildOptions } });
  const files = new Map([result].flat().flatMap((r) => r.output.map((o) => [o.fileName, o.type === 'chunk' ? o.code : String(o.source)])));
  return { files, notes: lines.filter((l) => NOTE.test(l)), lazy: files.has('components.json') };
};

const isOff = async (root, settings) => {
  const r = await run(root, settings);
  assert.equal(r.lazy, false);
  assert.equal(r.notes.length, 0);
  assert.ok(![...r.files.keys()].some((f) => f.startsWith('components/')), [...r.files.keys()].join(' '));
};

test('on: an html entry whose markup uses a component; one info line says how to opt out', async () => {
  for (const runtime of ['stencil', 'stencilrs']) {
    const r = await run(app(), { options: { runtime } });
    assert.equal(r.lazy, true);
    assert.equal(r.notes.length, 1);
    assert.match(r.notes[0], /lazy: false/);
    const manifest = JSON.parse(r.files.get('components.json'));
    assert.ok(manifest.plan && manifest.pages['/index.html'], 'planned from the html entry');
    assert.match(r.files.get('index.html'), /modulepreload/);
  }
});

test('on: an inline module script, and logLevel silences the line', async () => {
  const root = app({ 'index.html': '<x-app></x-app><script type="module">import "./main.ts";</script>' });
  const r = await run(root, { level: 'warn' });
  assert.equal(r.lazy, true);
  assert.equal(r.notes.length, 0);
});

test('on: @Page components, with a script entry and no html', async () => {
  const root = app({
    'main.ts': "import './src/x-page.tsx';\n",
    'src/x-page.tsx': "import { Component, h } from '@stencil/core';\nimport { Page } from '@popcorn245/stencilrs/page';\n\n@Page({ route: '/' })\n@Component({ tag: 'x-page' })\nexport class XPage {\n  render() {\n    return <p>page</p>;\n  }\n}\n",
  });
  const r = await run(root, { options: { runtime: 'stencilrs' }, config: { build: { rollupOptions: { input: join(root, 'main.ts') } } } });
  assert.equal(r.lazy, true);
});

test('off: lazy: false', async () => {
  await isOff(app(), { options: { lazy: false } });
});

test('off: no page information (markup with no component tag, or components the entry takes bindings from); explicit lazy stays on', async () => {
  const bare = app({ 'index.html': '<div id="app"></div><script type="module" src="./main.ts"></script>' });
  await isOff(bare);
  const barrel = app({ 'main.ts': "export { XApp } from './src/x-app.tsx';\n" });
  await isOff(barrel);
  for (const lazy of [true, 'auto']) assert.equal((await run(bare, { options: { lazy } })).lazy, true);
});

test('off: a library build, byte for byte the output of lazy: false', async () => {
  const root = app();
  const lib = { build: { lib: { entry: join(root, 'main.ts'), formats: ['es'], fileName: 'out' } } };
  for (const runtime of ['stencil', 'stencilrs']) {
    const unset = await run(root, { options: { runtime }, config: lib });
    const off = await run(root, { options: { runtime, lazy: false }, config: lib });
    assert.equal(unset.notes.length, 0);
    assert.deepEqual([...unset.files], [...off.files]);
  }
});

test('off: a server build, componentExport: ssr, hydrateClient (no error) and a development build', async () => {
  const root = app();
  await isOff(root, { config: { build: { ssr: join(root, 'main.ts') } } });
  await isOff(root, { options: { componentExport: 'ssr' } });
  const hydrate = await run(root, { options: { hydrateClient: { manifest: false } } });
  assert.equal(hydrate.notes.length, 0);
  assert.ok(![...hydrate.files.values()].some((c) => c.includes('__rsLazyBoot')));
  await isOff(root, { options: { dev: true } });
});

test('off: output the project chunks itself, or a format with no chunk per tag', async () => {
  const root = app();
  for (const output of [{ codeSplitting: true }, { manualChunks: () => undefined }, { advancedChunks: { groups: [] } }, { preserveModules: true }, { inlineDynamicImports: true }]) {
    for (const key of ['rollupOptions', 'rolldownOptions']) await isOff(root, { config: { build: { [key]: { output } } } });
  }
  const { appBuild } = await import('../vite-lazy-default.js');
  assert.equal(appBuild({ command: 'build', build: { rollupOptions: { output: [{ format: 'es' }, { format: 'iife' }] } } }), false);
});

test('off: spec-page, the dev server, and a bundler that is not Rolldown', async () => {
  const root = app();
  const decide = async (options, command, meta) => {
    const plugin = stencilrs(options).find((p) => p.name === 'stencilrs:lazy');
    if (!plugin) return false;
    const lines = [];
    await plugin.configResolved.call({ meta }, { command, root, build: {}, logger: { info: (m) => lines.push(m) }, createResolver: () => async () => undefined });
    return lines.length > 0;
  };
  assert.equal(await decide({ mode: 'spec-page' }, 'build', { rolldownVersion: '1' }), false);
  assert.equal(await decide({}, 'serve', { rolldownVersion: '1' }), false);
  assert.equal(await decide({}, 'build', {}), false);
  const server = await createServer({ root, configFile: false, logLevel: 'silent', plugins: [stencilrs()], server: { middlewareMode: true, ws: false }, experimental: { bundledDev: false } });
  try {
    const { code } = await server.transformRequest('/main.ts');
    assert.match(code, /x-never\.tsx/);
    assert.doesNotMatch(code, /__rsLazy|addLazy/);
  } finally {
    await server.close();
  }
});

const executablePath = [process.env.STENCILRS_CHROMIUM, join(process.env.PLAYWRIGHT_BROWSERS_PATH ?? '/opt/pw-browsers', 'chromium')].find((p) => p && existsSync(p));
let playwright = null;
try {
  playwright = createRequire(import.meta.url)('playwright');
} catch {}

test('Chromium: an html entry with two module scripts, collapsed to one chunk: every component is defined, no error', { skip: !(executablePath && playwright) && 'no Chromium', timeout: 120000 }, async () => {
  const root = app({
    'index.html': '<x-app></x-app><x-card></x-card><x-badge></x-badge><x-parent></x-parent><x-kid></x-kid><x-dialog></x-dialog><x-never></x-never><script type="module" src="./main.ts"></script><script type="module" src="./other.ts"></script>',
    'other.ts': '(window as any).__other = true;\n',
  });
  const { files } = await run(root);
  assert.equal(JSON.parse(files.get('components.json')).plan.collapse, true);
  const browser = await playwright.chromium.launch({ executablePath, args: ['--no-sandbox'] });
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route('http://lazy.test/**', (route) => {
      const path = new URL(route.request().url()).pathname.slice(1) || 'index.html';
      if (!files.has(path)) return route.fulfill({ status: 404, body: '' });
      route.fulfill({ contentType: path.endsWith('.html') ? 'text/html' : 'text/javascript', body: files.get(path) });
    });
    await page.goto('http://lazy.test/');
    await page.waitForFunction(() => ['x-app', 'x-card', 'x-never'].every((t) => customElements.get(t)) && window.__other && window.__main, null, { timeout: 30000 });
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});

test('off, with a warning: an app that calls setTagTransformer keeps the single bundle', async () => {
  const root = app({ 'main.ts': `${readFileSync(join(here, 'fixtures/lazy/main.ts'), 'utf8')}\nimport { setTagTransformer } from '@stencil/core';\nsetTagTransformer((t: string) => t);\n` });
  const warnings = [];
  const logger = createLogger('info', { allowClearScreen: false });
  logger.warn = (m) => warnings.push(m);
  const result = await build({ root, configFile: false, customLogger: logger, plugins: [stencilrs()], build: { write: false, minify: false } });
  const names = [result].flat().flatMap((r) => r.output.map((o) => o.fileName));
  assert.ok(!names.includes('components.json'), names.join(' '));
  assert.ok(warnings.some((w) => /setTagTransformer/.test(w) && /lazy: false/.test(w)), warnings.join('\n'));
});

test("lazyPatchError: null when this project's Stencil takes the patches, the patch's message when it does not", async () => {
  const { lazyPatchError } = await import('../vite-lazy-default.js');
  assert.equal(lazyPatchError(here), null);
  const root = mkdtempSync(join(here, '.lazy-default-'));
  made.push(root);
  const real = dirname(createRequire(join(here, 'x.js')).resolve('@stencil/core/package.json'));
  const fake = join(root, 'node_modules/@stencil/core');
  cpSync(join(real, 'package.json'), join(fake, 'package.json'));
  cpSync(join(real, 'dist/runtime/client/runtime.js'), join(fake, 'dist/runtime/client/runtime.js'));
  writeFileSync(join(root, 'package.json'), '{}');
  const runtime = join(fake, 'dist/runtime/client/runtime.js');
  writeFileSync(runtime, readFileSync(runtime, 'utf8').replace('const H = win.HTMLElement || class {};', 'const H = win.HTMLElement ?? class {};'));
  assert.match(lazyPatchError(root) ?? '', /stencilrs client patch/);
});
