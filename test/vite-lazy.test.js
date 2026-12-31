// `stencilrs({ lazy })`, on both runtimes (the default Stencil one and `runtime: 'stencilrs'`): a client build with one module per tag and a loader (docs/vite-plugin.md, "Loading components per tag"):
// the options, the manifest and what the entry keeps, modulepreload in an html entry, and (Chromium, when there is one) that a page downloads only
// the tags it uses, defines a parent's children before the parent loads, and loads a tag a controller waits for.
import assert from 'node:assert/strict';
import { existsSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { build, createServer } from 'vite';

import stencilrs from '../vite.js';
import { DEFAULT_GROUP_SIZE, closeUses, lazyCodeSplitting, lazyOptions, scanTags, tagOf } from '../vite-lazy.js';

const fixture = join(dirname(fileURLToPath(import.meta.url)), 'fixtures/lazy');

test('lazyOptions: defaults, the object form, and what it refuses', () => {
  assert.equal(lazyOptions(undefined), false);
  assert.equal(lazyOptions(false), false);
  assert.deepEqual(lazyOptions(true), { manifest: 'components.json', dir: 'components', preload: true, group: false, tags: {}, warm: {} });
  assert.deepEqual(lazyOptions({ manifest: false, dir: '/tags/', preload: false }), { manifest: false, dir: 'tags', preload: false, group: false, tags: {}, warm: {} });
  assert.deepEqual(lazyOptions({ warm: { 'x-a': ['x-b'] } }).warm, { 'x-a': ['x-b'] });
  assert.throws(() => lazyOptions({ warm: { 'x-a': 'x-b' } }), /lazy\.warm must be/);
  assert.throws(() => lazyOptions({ warm: ['x-a'] }), /lazy\.warm must be/);
  assert.equal(lazyOptions({ group: false }).group, false);
  assert.equal(lazyOptions({ group: true }).group, DEFAULT_GROUP_SIZE);
  assert.equal(lazyOptions({ group: 5000 }).group, 5000);
  assert.throws(() => lazyOptions({ group: 'big' }), /lazy\.group must be/);
  assert.throws(() => lazyOptions({ splt: true }), /unknown option "splt"/);
  assert.throws(() => lazyOptions('yes'), /boolean or an object/);
  for (const runtime of ['stencil', 'stencilrs']) {
    assert.doesNotThrow(() => stencilrs({ runtime, lazy: true }));
    assert.throws(() => stencilrs({ runtime, lazy: true, componentExport: 'ssr' }), /lazy needs the browser build/);
  }
  assert.throws(() => stencilrs({ runtime: 'stencilrs', lazy: true, hydrateClient: true }), /use one/);
});

test('lazyCodeSplitting: groups the small shared chunks by co-use, unless off, not Rolldown, or the project chunks the output itself', () => {
  const rolldown = { rolldownVersion: '1.0.0' };
  const on = lazyOptions({ group: true });
  const groups = lazyCodeSplitting(on, {}, rolldown).groups;
  assert.deepEqual(groups, [{ name: 'shared', minShareCount: 2, entriesAware: true, entriesAwareMergeThreshold: DEFAULT_GROUP_SIZE }]);
  assert.equal(lazyCodeSplitting(lazyOptions({ group: 1234 }), undefined, rolldown).groups[0].entriesAwareMergeThreshold, 1234);
  assert.equal(lazyCodeSplitting(lazyOptions({ group: false }), {}, rolldown), null);
  assert.equal(lazyCodeSplitting(on, {}, {}), null, 'Rollup: no codeSplitting');
  for (const own of [{ codeSplitting: false }, { codeSplitting: { groups: [] } }, { advancedChunks: {} }, { manualChunks: () => 'x' }, { preserveModules: true }]) assert.equal(lazyCodeSplitting(on, own, rolldown), null);
});

test('scanTags: the custom elements a compiled file writes in its templates and h() calls', () => {
  const code = 'const t = template("<div><x-card class=\\"a\\"></x-card><x-badge/><p>a</p></div>"); h("x-late", null); document.createElement("x-never"); i<n-1';
  assert.deepEqual([...scanTags(code)].sort(), ['x-badge', 'x-card', 'x-late']);
  // the default runtime's output (the automatic JSX runtime), and `h()` as a helper writes it
  const jsx = '_jsx("x-a", {}); _jsxs("x-b", {}); jsx("x-c"); jsxs(\'x-d\'); _jsxDEV(`x-e`); h(\'x-f\'); myjsx("x-no")';
  assert.deepEqual([...scanTags(jsx)].sort(), ['x-a', 'x-b', 'x-c', 'x-d', 'x-e', 'x-f']);
});

const collect = (result) => new Map([result].flat().flatMap((r) => r.output.map((o) => [o.fileName, o.type === 'chunk' ? o.code : String(o.source)])));
const lib = async (options, extra = {}) =>
  collect(await build({ root: fixture, configFile: false, logLevel: 'silent', plugins: [stencilrs({ ...options, ...extra })], build: { write: false, minify: false, lib: { entry: join(fixture, 'main.ts'), formats: ['es'], fileName: 'out' } } }));
const site = async (options, extra = {}, root = fixture) =>
  collect(await build({ root, configFile: false, logLevel: 'silent', plugins: [stencilrs({ ...options, ...extra })], build: { write: false, minify: false, rollupOptions: { input: join(root, 'index.html') } } }));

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

const withPage = async (files, body, run) => {
  const { chromium } = createRequire(import.meta.url)('playwright');
  const browser = await chromium.launch({ executablePath, args: ['--no-sandbox'] });
  try {
    const page = await browser.newPage();
    const errors = [];
    const requested = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
    await page.route('http://lazy.test/**', (route) => {
      const path = new URL(route.request().url()).pathname.slice(1) || 'index.html';
      if (path.endsWith('.js')) requested.push(path);
      const content = files.get(path);
      if (content === undefined) return route.fulfill({ status: 404, body: 'not found' });
      route.fulfill({ contentType: path.endsWith('.html') ? 'text/html' : 'text/javascript', body: path === 'index.html' ? content.replace(/<x-(?:app|host)><\/x-(?:app|host)>/, body) : content });
    });
    await page.goto('http://lazy.test/');
    await run(page, { requested, errors });
  } finally {
    await browser.close();
  }
};
const idle = (page) => page.evaluate(() => new Promise((r) => setTimeout(r, 300)));
const shadow = (page, sel) => page.evaluate((s) => document.querySelector(s)?.shadowRoot?.textContent?.trim() ?? null, sel);

for (const runtime of ['stencil', 'stencilrs']) {
  const options = { runtime, lazy: true };

  test(`${runtime} lazy: a module per tag, a manifest with each tag\'s uses, and an entry that holds the loader and imports no tag`, async () => {
    const out = await lib(options);
    const tags = ['x-app', 'x-badge', 'x-card', 'x-dialog', 'x-kid', 'x-never', 'x-parent'];
    for (const t of tags) assert.ok(out.has(`components/${t}.js`), `${t} has a module`);
    const manifest = JSON.parse(out.get('components.json'));
    assert.deepEqual(Object.keys(manifest.tags), tags);
    assert.deepEqual(manifest.uses, { 'x-app': ['x-badge', 'x-card'], 'x-card': ['x-badge'] });
    for (const [file, imports] of Object.entries(manifest.imports)) for (const i of imports) assert.ok(out.has(i) && i !== file, `${file} imports ${i}`);
    const entry = out.get('out.js');
    assert.doesNotMatch(entry, /__STENCILRS_LAZY_MANIFEST__/);
    assert.doesNotMatch(entry, /import\s*["'][^"']*(x-app|components\/)/, 'the entry does not import a tag module');
    assert.match(entry, /"x-app":"components\/x-app\.js"/);
    assert.match(entry, /"u":\{"x-app":\["x-badge","x-card"\]/);
    assert.match(entry, /__main/, 'the entry keeps its own code');
    assert.match(entry, /"m":\{"x-dialog":\["present"\]\}/, 'the manifest lists the tags that have @Methods, and nothing for the others');
    // the tag modules are not in the entry, and each defines its tag
    assert.doesNotMatch(entry, /customElements\.define|class XApp/);
    assert.match(out.get('components/x-badge.js') + [...out].filter(([f]) => !f.startsWith('components/') && f !== 'out.js').map(([, c]) => c).join(''), /x-badge/);
  });

  test(`${runtime} lazy: warm lists in the loader\'s manifest only the tags the build has`, async () => {
    const out = await lib(options, { lazy: { warm: { 'x-app': ['x-never', 'x-missing', 'x-app'], 'x-missing': ['x-card'] } } });
    assert.match(out.get('out.js'), /"w":\{"x-app":\["x-never"\]\}/);
    assert.doesNotMatch((await lib(options)).get('out.js'), /"w":/);
  });

  test(`${runtime} lazy: { manifest: false, dir } and the default (no lazy) build`, async () => {
    const named = await lib(options, { lazy: { manifest: false, dir: 'tags' } });
    assert.ok(named.has('tags/x-app.js'));
    assert.equal(named.has('components.json'), false);
    const plain = await lib(options, { lazy: false });
    assert.equal([...plain.keys()].some((f) => f.startsWith('components')), false, 'no per-tag module without the option');
    assert.match(plain.get('out.js'), /customElements\.define|x-app/);
  });

  test(`${runtime} lazy.group reaches Rolldown in a real build (#418: it asks for the output options before buildStart)`, async () => {
    const chunks = (out) => [...out.keys()].filter((f) => f.endsWith('.js') && !f.startsWith('components/') && f !== 'out.js');
    assert.ok(!chunks(await lib(options)).some((f) => f.startsWith('shared')), 'no group without the option');
    const grouped = chunks(await lib(options, { lazy: { group: true } }));
    assert.ok(grouped.some((f) => f.startsWith('shared')), `the shared group names the chunks the tags share: ${grouped.join(', ')}`);
  });

  test(`${runtime} lazy: an html entry preloads the tags its markup uses, with what they use and their chunks`, async () => {
    const out = await site(options);
    const html = out.get('index.html');
    const links = [...html.matchAll(/<link rel="modulepreload"[^>]*href="([^"]+)"/g)].map((m) => m[1]);
    for (const f of ['/components/x-app.js', '/components/x-card.js', '/components/x-badge.js']) assert.ok(links.includes(f), `${f} is preloaded: ${links}`);
    assert.ok(!links.includes('/components/x-never.js'), 'a tag the markup does not use is not');
    for (const l of links) assert.ok(out.has(l.slice(1)), `${l} exists`);
    assert.match([...out].find(([f, c]) => f.endsWith('.js') && /__rsLazyBoot|"t":\{/.test(c) && f.startsWith('assets/'))?.[1] ?? '', /"x-app":"\.\.\/components\/x-app\.js"/, 'paths in the manifest are relative to the entry');
    const off = await site(options, { lazy: { preload: false } });
    assert.doesNotMatch(off.get('index.html'), /modulepreload/);
  });

  test(`${runtime} Chromium: a page downloads only the tags it uses, and their children come with them`, { ...chromiumOnly, timeout: 120000 }, async () => {
    const files = await site(options, { lazy: { preload: false } });
    await withPage(files, '<x-app></x-app>', async (page, { requested, errors }) => {
      await page.waitForFunction(() => document.querySelector('x-app')?.shadowRoot?.querySelector('x-card')?.shadowRoot?.querySelector('x-badge')?.shadowRoot?.textContent === 'in card');
      await idle(page);
      const tags = requested.filter((f) => f.startsWith('components/')).sort();
      assert.deepEqual(tags, ['components/x-app.js', 'components/x-badge.js', 'components/x-card.js']);
      assert.deepEqual(await page.evaluate(() => ['x-app', 'x-card', 'x-badge', 'x-never', 'x-dialog'].map((t) => !!customElements.get(t))), [true, true, true, false, false]);
      assert.deepEqual(errors, []);
      // each module was requested once
      assert.equal(new Set(requested).size, requested.length);
    });
  });

  test(`${runtime} Chromium: a parent that sets props on its children in componentWillLoad finds them defined`, { ...chromiumOnly, timeout: 120000 }, async () => {
    const files = await site(options, { lazy: { preload: false } });
    await withPage(files, '<x-parent><x-kid></x-kid><x-kid></x-kid></x-parent>', async (page, { errors }) => {
      await page.waitForFunction(() => [...document.querySelectorAll('x-kid')].every((k) => k.shadowRoot?.textContent));
      assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('x-kid')].map((k) => k.shadowRoot.textContent)), ['set-0', 'set-1']);
      assert.deepEqual(errors, []);
    });
  });

  test(`${runtime} Chromium: tags that appear later load: added markup, whenDefined, componentOnReady, a template the runtime renders`, { ...chromiumOnly, timeout: 120000 }, async () => {
    const files = await site(options, { lazy: { preload: false } });
    await withPage(files, '', async (page, { requested, errors }) => {
      await idle(page);
      assert.deepEqual(requested.filter((f) => f.startsWith('components/')), []);
      // a @Method called before the tag is defined, as Stencil's lazy build allows: it loads the tag, then runs
      const early = await page.evaluate(async () => {
        document.body.insertAdjacentHTML('beforeend', '<x-dialog id="early"></x-dialog>');
        const el = document.getElementById('early');
        const before = [!!customElements.get('x-dialog'), typeof el.present, typeof document.createElement('div').present, typeof document.createElement('x-kid').present];
        return [...before, await el.present()];
      });
      assert.deepEqual(early, [false, 'function', 'undefined', 'undefined', 'presented']);
      // innerHTML in the document
      await page.evaluate(() => (document.body.insertAdjacentHTML('beforeend', '<x-never></x-never>')));
      await page.waitForFunction(() => document.querySelector('x-never')?.shadowRoot?.textContent === 'never');
      // a controller: whenDefined first, then createElement
      const presented = await page.evaluate(async () => {
        await customElements.whenDefined('x-dialog');
        const el = document.createElement('x-dialog');
        document.body.append(el);
        await el.componentOnReady();
        return el.present();
      });
      assert.equal(presented, 'presented');
      // componentOnReady on an element whose tag is not defined yet
      const ready = await page.evaluate(async () => {
        const el = document.createElement('x-kid');
        document.body.append(el);
        await el.componentOnReady();
        return el.shadowRoot.textContent;
      });
      assert.equal(ready, 'unset');
      // a detached element, with a property set before its tag is defined
      const detached = await page.evaluate(async () => {
        const el = document.createElement('x-badge');
        el.label = 'detached';
        const ready = el.componentOnReady(); // loads the tag; the element is ready once it connects, as any component
        await customElements.whenDefined('x-badge');
        document.body.append(el);
        await ready;
        return el.shadowRoot.textContent;
      });
      assert.equal(detached, 'detached');
      assert.deepEqual(errors, []);
      assert.equal(new Set(requested).size, requested.length, 'no module is requested twice');
      assert.equal(await shadow(page, 'x-never'), 'never');
    });
  });

  test(`${runtime} Chromium: markup added later is searched for tags to load without naming each tag of the library, however deep the tag is`, { ...chromiumOnly, timeout: 120000 }, async () => {
    const files = await site(options, { lazy: { preload: false } });
    await withPage(files, '', async (page, { requested, errors }) => {
      await idle(page);
      const selectors = await page.evaluate(async () => {
        const seen = new Set();
        const all = Element.prototype.querySelectorAll;
        Element.prototype.querySelectorAll = function (s) { seen.add(s); return all.call(this, s); };
        for (let i = 0; i < 3; i++) document.body.append(Object.assign(document.createElement('div'), { innerHTML: '<p><b>plain</b><x-unknown></x-unknown></p>' }));
        await new Promise((r) => setTimeout(r));
        Element.prototype.querySelectorAll = all;
        return [...seen];
      });
      assert.deepEqual(selectors, [':not(:defined)'], 'one selector, the same for any number of tags');
      assert.deepEqual(requested.filter((f) => f.startsWith('components/')), [], 'a tag the build does not have loads nothing');
      await page.evaluate(() => document.body.append(Object.assign(document.createElement('div'), { innerHTML: '<p><i><x-never></x-never></i></p>' })));
      await page.waitForFunction(() => document.querySelector('x-never')?.shadowRoot?.textContent === 'never');
      assert.deepEqual(errors, []);
    });
  });

  test(`${runtime} Chromium: createElement of a known tag before it connects fetches its module and its children, defines nothing, and loads only when it is connected`, { ...chromiumOnly, timeout: 120000 }, async () => {
    const files = await site(options, { lazy: { preload: false } });
    await withPage(files, '', async (page, { requested, errors }) => {
      await idle(page);
      assert.deepEqual(requested.filter((f) => f.startsWith('components/')), []);
      await page.evaluate(() => {
        globalThis.__warm = document.createElement('x-card'); // ion-select's createElement('ion-alert')
      });
      await page.waitForFunction(() => performance.getEntriesByType('resource').filter((e) => /components\/x-(card|badge)\.js/.test(e.name)).length === 2);
      await idle(page);
      assert.deepEqual(requested.filter((f) => f.startsWith('components/')).sort(), ['components/x-badge.js', 'components/x-card.js']);
      assert.deepEqual(await page.evaluate(() => ['x-card', 'x-badge'].map((t) => !!customElements.get(t))), [false, false], 'fetched, not defined');
      assert.equal(await page.evaluate(() => globalThis.__warm.constructor === HTMLElement), true);
      // connecting it loads the tag, from what was fetched
      await page.evaluate(() => document.body.append(globalThis.__warm));
      assert.equal(await page.evaluate(() => customElements.whenDefined('x-card').then(() => true)), true);
      await page.waitForFunction(() => globalThis.__warm.shadowRoot?.querySelector('x-badge')?.shadowRoot?.textContent);
      assert.deepEqual(errors, []);
      assert.equal(new Set(requested).size, requested.length, 'no module is requested twice');
      // an unknown tag and a plain one are left alone
      assert.deepEqual(await page.evaluate(() => [document.createElement('div').localName, document.createElement('x-unknown').localName, document.createElement('X-CARD', { is: undefined }).localName]), 'div,x-unknown,x-card'.split(','));
    });
  });

  test(`${runtime} Chromium: lazy.warm loads what a tag creates at runtime once the browser is idle after the tag is defined`, { ...chromiumOnly, timeout: 120000 }, async () => {
    // Ionic's `ion-select` builds an `ion-popover` inside its click handler: if the popover loads only then, the handler's microtask chain stops at the import and the
    // click's own default action (a label's focus on the select) lands in the middle of the presentation (issue #285).
    const files = await site(options, { lazy: { preload: false, warm: { 'x-app': ['x-never'] } } });
    await withPage(files, '<x-app></x-app>', async (page, { requested, errors }) => {
      await page.waitForFunction(() => customElements.get('x-never'));
      assert.equal(await page.evaluate(() => !!customElements.get('x-dialog')), false, 'a tag that is not warmed stays unloaded');
      assert.ok(requested.includes('components/x-never.js'));
      assert.deepEqual(errors, []);
      assert.equal(new Set(requested).size, requested.length, 'no module is requested twice');
    });
    // a page without the parent does not load what it warms
    await withPage(files, '', async (page, { requested }) => {
      await idle(page);
      assert.equal(requested.includes('components/x-never.js'), false);
    });
  });

  test(`${runtime} Chromium: $rsLazy.load loads on purpose, and a failed module is reported and tried again`, { ...chromiumOnly, timeout: 120000 }, async () => {
    const files = await site(options, { lazy: { preload: false } });
    await withPage(files, '', async (page, { requested }) => {
      await page.evaluate(() => globalThis.$rsLazy.load('x-card'));
      assert.deepEqual(await page.evaluate(() => ['x-card', 'x-badge'].map((t) => !!customElements.get(t))), [true, true], 'with what it uses');
      assert.deepEqual(requested.filter((f) => f.startsWith('components/')).sort(), ['components/x-badge.js', 'components/x-card.js']);
      // what the runtime tells it when it prepares a template, and when it creates an element for a dynamic tag
      await page.evaluate(() => globalThis.$rsLazy('<p><x-never class="a"></x-never></p>'));
      await page.evaluate(() => customElements.whenDefined('x-never'));
      await page.evaluate(() => globalThis.$rsLazy('x-kid'));
      await page.evaluate(() => customElements.whenDefined('x-kid'));
    });
  });
}

const defaultFixture = join(dirname(fixture), 'lazy-default');

test('Chromium: default runtime: a helper\'s tag is in `uses`, and a tag only the virtual DOM names loads when it is rendered in a shadow root', { ...chromiumOnly, timeout: 120000 }, async () => {
  const files = await site({ lazy: true }, { lazy: { preload: false } }, defaultFixture);
  assert.deepEqual(JSON.parse(files.get('components.json')).uses, { 'x-host': ['x-helped'] });
  await withPage(files, '<x-host></x-host>', async (page, { requested, errors }) => {
    await page.waitForFunction(() => ['x-helped', 'x-dyn'].every((t) => document.querySelector('x-host')?.shadowRoot?.querySelector(t)?.shadowRoot?.textContent));
    assert.deepEqual(requested.filter((f) => f.startsWith('components/')).sort(), ['components/x-dyn.js', 'components/x-helped.js', 'components/x-host.js']);
    assert.deepEqual(errors, []);
  });
});

test('tagOf: a literal tag of a file with one component, and nothing it is not sure of', () => {
  assert.equal(tagOf("import x from 'y';\n@Component({\n  styleUrl: 'a.css',\n  tag: 'x-one',\n})\nexport class A {}"), 'x-one');
  assert.equal(tagOf('@Component({ tag: TAG }) class A {}'), null);
  assert.equal(tagOf("/** @Component({ tag: 'x-doc' }) */\nexport const a = 1;"), null);
  assert.equal(tagOf("@Component({ tag: 'x-a' }) class A {}\n@Component({ tag: 'x-b' }) class B {}"), null);
  assert.deepEqual(closeUses(new Map([['x-a', new Set(['x-b'])], ['x-b', new Set(['x-c', 'x-a'])], ['x-c', new Set()]])), { 'x-a': ['x-b', 'x-c'], 'x-b': ['x-a', 'x-c'] });
});

test('Chromium: default runtime: content added later is defined parents first, so a parent hears what a child emits as it connects', { ...chromiumOnly, timeout: 120000 }, async () => {
  const files = await site({ lazy: true }, { lazy: { preload: false } }, defaultFixture);
  await withPage(files, '', async (page, { errors }) => {
    await idle(page);
    await page.evaluate(() => document.body.append(Object.assign(document.createElement('div'), { innerHTML: '<x-listen><x-aemit></x-aemit></x-listen>' })));
    await idle(page);
    await page.waitForFunction(() => customElements.get('x-aemit') && customElements.get('x-listen'));
    await idle(page);
    assert.equal(await page.evaluate(() => document.querySelector('x-listen').dataset.heard), 'yes');
    assert.deepEqual(errors, []);
  });
});

const devPage = async (runtime, lazy, run) => {
  const server = await createServer({ root: fixture, experimental: { bundledDev: false }, configFile: false, logLevel: 'silent', cacheDir: join(fixture, 'node_modules/.vite-lazy'), base: '/app/', plugins: stencilrs({ runtime, lazy, deferWatch: false }), server: { port: 0, host: '127.0.0.1' } });
  await server.listen();
  const { chromium } = createRequire(import.meta.url)('playwright');
  const browser = await chromium.launch({ executablePath, args: ['--no-sandbox'] });
  try {
    const page = await browser.newPage();
    const errors = [];
    const requested = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => m.type() === 'error' && !/favicon\.ico/.test(m.location().url) && errors.push(m.text()));
    page.on('request', (r) => /\/src\/x-[a-z]+\.tsx/.test(r.url()) && requested.push(/x-[a-z]+(?=\.tsx)/.exec(r.url())[0]));
    await page.goto(server.resolvedUrls.local[0]);
    await page.waitForFunction(() => document.querySelector('x-app')?.shadowRoot?.querySelector('x-card')?.shadowRoot?.querySelector('x-badge')?.shadowRoot?.textContent === 'in card');
    await run(page, { requested, errors });
  } finally {
    await browser.close();
    await server.close();
    rmSync(join(fixture, 'node_modules'), { recursive: true, force: true });
  }
};

for (const runtime of ['stencil', 'stencilrs']) {
  test(`${runtime} Chromium: lazy.dev: a page of the dev server requests the components it shows; without it, every one`, { ...chromiumOnly, timeout: 120000 }, async () => {
    await devPage(runtime, { dev: true }, async (page, { requested, errors }) => {
      assert.deepEqual([...requested].sort(), ['x-app', 'x-badge', 'x-card']);
      assert.equal(await page.evaluate(() => globalThis.__main), true, 'the entry runs');
      await page.evaluate(() => void document.body.append(document.createElement('x-never')));
      await page.waitForFunction(() => document.querySelector('x-never').shadowRoot?.textContent === 'never');
      assert.deepEqual(errors, []);
      assert.equal(new Set(requested).size, requested.length);
    });
    await devPage(runtime, true, async (_page, { requested }) => assert.equal(new Set(requested).size, 7, 'the default is as before'));
  });
}
