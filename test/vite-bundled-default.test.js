// Bundled dev by default under Vite 8 (vite-bundled-dev.js, docs/vite-plugin.md "Bundled dev mode"): when the plugin turns
// `experimental.bundledDev` on, and which html pages become its inputs.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { createServer, resolveConfig } from 'vite';

import stencilrs from '../vite.js';
import { chromium, skipReason } from './browser-engine.mjs';

const base = join(dirname(fileURLToPath(import.meta.url)), '.bundled-default-tmp');
mkdirSync(base, { recursive: true });
const tmp = realpathSync(mkdtempSync(join(base, 'p-')));
after(() => rmSync(base, { recursive: true, force: true }));
const skip = skipReason || !chromium ? 'no chromium' : false;

let n = 0;
const project = (files) => {
  const root = join(tmp, `p${n++}`);
  mkdirSync(root);
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
  }
  return root;
};

const script = (src) => `<!doctype html><title>t</title><script type="module" src="${src}"></script>`;
const PAGES = {
  'index.html': script('./main.js'),
  'main.js': '',
  'docs/other.html': script('/main.js'),
};

/** The resolved config of `vite` (or `vite build`) in `root`, as outside Vitest. */
const resolved = async (root, inline = {}, { command = 'serve', options, preview = false } = {}) => {
  const logs = [];
  const logger = { info: (m) => logs.push(m), warn: (m) => logs.push(m), warnOnce() {}, error() {}, clearScreen() {}, hasErrorLogged: () => false, hasWarned: false };
  const config = await resolveConfig({ root, configFile: false, customLogger: logger, plugins: stencilrs(options), ...inline }, command, 'development', 'development', preview);
  return { config, logs, bundled: !!config.experimental.bundledDev, input: config.build.rolldownOptions.input };
};

test('serve on Vite 8 is bundled by default, with every html page an input', async () => {
  const root = project({
    ...PAGES,
    'node_modules/x/page.html': '',
    'public/static.html': '',
    'dist/index.html': '',
    'www/index.html': '',
    '.cache/a.html': '',
    'out/a.html': '',
    'nested/package.json': '{}',
    'nested/index.html': '',
  });
  const { bundled, input } = await resolved(root, { build: { outDir: 'out' } });
  assert.ok(bundled);
  assert.deepEqual(input, { 'docs/other': join(root, 'docs/other.html').replaceAll('\\', '/'), index: join(root, 'index.html').replaceAll('\\', '/') });
});

test('experimental.bundledDev: false opts out, true is left as the user has it', async () => {
  const root = project(PAGES);
  const off = await resolved(root, { experimental: { bundledDev: false } });
  assert.equal(off.bundled, false);
  assert.equal(off.input, undefined);
  const on = await resolved(root, { experimental: { bundledDev: true } });
  assert.equal(on.input, undefined);
  // Another plugin's `config` counts as the user's.
  const plugin = { name: 'other', config: () => ({ experimental: { bundledDev: false } }) };
  assert.equal((await resolved(root, { plugins: [stencilrs(), plugin] })).bundled, false);
});

test("the user's html inputs are kept; an input that is a script leaves the dev server unbundled", async () => {
  const root = project(PAGES);
  for (const key of ['rollupOptions', 'rolldownOptions']) {
    const { bundled, input } = await resolved(root, { build: { [key]: { input: { one: 'index.html' } } } });
    assert.ok(bundled);
    assert.deepEqual(input, { one: 'index.html' });
  }
  const backend = await resolved(root, { build: { rollupOptions: { input: 'main.js' } } });
  assert.equal(backend.bundled, false);
  assert.match(backend.logs.join('\n'), /dev server not bundled \(build input/);
});

test('build, preview, Vitest, spec pages, ssr, a server of its own and lazy.dev are not touched', async () => {
  const root = project(PAGES);
  const off = async (inline, how) => {
    const { bundled, input } = await resolved(root, inline, how);
    assert.equal(bundled, false, JSON.stringify([inline, how]));
    assert.equal(input, undefined);
  };
  await off({}, { command: 'build' });
  await off({}, { preview: true });
  await off({}, { options: { componentExport: 'ssr' } });
  await off({}, { options: { mode: 'spec-page' } });
  await off({}, { options: { lazy: { dev: true } } });
  await off({ server: { middlewareMode: true } });
  await off({ appType: 'custom' });
  process.env.VITEST = 'true';
  try {
    await off({});
  } finally {
    delete process.env.VITEST;
  }
});

test('Vite 7 is unchanged', async () => {
  const root = project(PAGES);
  const hook = stencilrs().find((p) => p.name === 'stencilrs:bundled-dev-default').config.handler;
  const env = { command: 'serve', mode: 'development' };
  assert.equal(await hook.call({ meta: { viteVersion: '7.3.0' } }, { root }, env), null);
  assert.equal(await hook.call({ meta: {} }, { root }, env), null);
  assert.equal((await hook.call({ meta: { viteVersion: '8.0.0' } }, { root }, env)).experimental.bundledDev, true);
});

test('a page that cannot be bundled is left out; index.html, or no page at all, keeps the dev server unbundled', async () => {
  const bad = script('/build/app.esm.js');
  const some = await resolved(project({
    ...PAGES,
    'src/index.html': bad,
    'inline.html': '<script type="module">import "./nope.js"</script>',
    'ok.html': '<!-- <script type="module" src="./gone.js"></script> --><script type="module">import "./main"; import "pkg"</script><script src="/classic.js"></script><script type="module" src="https://example.com/a.js"></script>',
  }));
  assert.deepEqual(Object.keys(some.input), ['docs/other', 'index', 'ok']);
  assert.match(some.logs.join('\n'), /inline\.html, src\/index\.html left out/);
  for (const files of [{ 'index.html': bad, 'other.html': '' }, { 'main.js': '' }]) {
    const none = await resolved(project(files));
    assert.equal(none.bundled, false);
    assert.match(none.logs.join('\n'), /dev server not bundled/);
  }
  const many = await resolved(project(Object.fromEntries(Array.from({ length: 51 }, (_, i) => [`t/${i}.html`, '']))));
  assert.equal(many.bundled, false);
});

test('with no config, a second page is served with its scripts', { skip }, async () => {
  const cmp = `import { Component, h } from '@stencil/core';\n@Component({ tag: 'hb-default' })\nexport class C { render() { return <b>one</b>; } }\n`;
  const root = project({ 'cmp.tsx': cmp, 'index.html': script('./cmp.tsx'), 'pages/two.html': `${script('../cmp.tsx')}<hb-default></hb-default>` });
  const server = await createServer({ root, configFile: false, logLevel: 'silent', plugins: stencilrs(), server: { port: 0, host: '127.0.0.1' } });
  const browser = await chromium.launch();
  try {
    await server.listen();
    assert.ok(server.environments.client.bundledDev);
    const page = await browser.newPage();
    await page.goto(`${server.resolvedUrls.local[0]}pages/two.html`);
    await page.waitForFunction(() => document.querySelector('hb-default')?.textContent === 'one', null, { timeout: 20_000 });
  } finally {
    await browser.close();
    await server.close();
  }
});
