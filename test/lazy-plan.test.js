// `lazy: 'auto'` (docs/vite-plugin.md, "Page-aware chunks"): the chunk plan (vite-lazy-plan.js) on its own, and a @Page app built with it: its chunks, what the
// shells preload, and (Chromium, when there is one) that a page defines what it shows from those chunks.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, normalize } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { build } from 'vite';

import { modulepreloadOf } from '../pages-build.js';
import { planChunks, planLines } from '../vite-lazy-plan.js';
import stencilrs from '../vite.js';
import { DEFAULT_GROUP_SIZE, lazyOptions } from '../vite-lazy.js';

const here = dirname(fileURLToPath(import.meta.url));

// --- The plan --------------------------------------------------------------------------------------------------------

const record = (possible, extra = {}) => ({ possible, rendered: [], hidden: possible, created: [], unconditional: [], ...extra });
/** `tags`: tag -> [bytes, ...static imports]; the module of a tag is the tag itself. */
const plan = ({ modules, records, minSize = 0, ...rest }) =>
  planChunks({
    files: new Map(Object.keys(modules).filter((t) => t.startsWith('x-')).map((t) => [t, t])),
    records,
    importsOf: (id) => modules[id].slice(1),
    sizeOf: (id) => modules[id][0],
    minSize,
    ...rest,
  });
const shape = (p) => Object.fromEntries(p.groups.map((g) => [g.name, g.modules]));

const MODULES = { 'x-nav': [10, 'util'], 'x-home': [10], 'x-about': [10], 'x-both': [10], 'x-pop': [10, 'util'], 'x-unused': [100], util: [5] };

test('plan: core is what every page renders, a page its own chunk, a set of pages a shared one, the rest by itself', () => {
  const p = plan({ modules: MODULES, records: { '/': record(['x-nav', 'x-home', 'x-both'], { created: ['x-pop'] }), '/about': record(['x-nav', 'x-about', 'x-both']), '/three': record(['x-nav']) } });
  assert.equal(p.collapse, false);
  assert.deepEqual(shape(p), { core: ['util', 'x-nav'], 'shared-index.about': ['x-both'], 'page-about': ['x-about'], 'page-index': ['x-home'], 'demand-index': ['x-pop'] });
  assert.deepEqual(p.routes, { '/': ['core', 'shared-index.about', 'page-index'], '/about': ['core', 'shared-index.about', 'page-about'], '/three': ['core'] });
  assert.equal(p.groupOf.has('x-unused'), false);
  assert.equal(p.restOf.get('x-unused'), 'x-unused');
  assert.match(planLines(p)[1], /^ {2}core: 1 tag\(s\), .*, 3 page\(s\): x-nav$/);
});

test('plan: with html or a usage entry, what a page can render and does not is hidden, and not preloaded', () => {
  const records = { '/': record(['x-nav', 'x-home'], { rendered: ['x-nav'], hidden: ['x-home'] }), '/about': record(['x-about']) };
  const p = plan({ modules: MODULES, records, seen: new Set(['/']) });
  assert.deepEqual(p.routes['/'], ['page-index']);
  assert.equal(p.groups.find((g) => g.name === 'hidden-index').kind, 'hidden');
  // no page component to hang the idle fetch on
  assert.deepEqual(p.hidden, {});
  records['/'].tag = 'x-nav';
  assert.deepEqual(plan({ modules: MODULES, records, seen: new Set(['/']) }).hidden, { 'x-nav': ['x-home'] });
});

test('plan: a module one page renders and another loads later keeps both apart from the first page\'s own', () => {
  const p = plan({ modules: MODULES, records: { '/': record(['x-home', 'x-both']), '/about': record(['x-about'], { created: ['x-both'] }), '/c': record(['x-unused']) } });
  assert.deepEqual(shape(p)['page-index'], ['x-home']);
  assert.deepEqual(shape(p)['page-index-reused'], ['x-both']);
  // and an `import()`
  const q = plan({ modules: MODULES, records: { '/': record(['x-home', 'x-nav']), '/about': record(['x-about']), '/c': record(['x-unused']) }, dynamicOf: (id) => (id === 'x-about' ? ['util'] : []) });
  assert.deepEqual(shape(q)['page-index-reused'], ['util']);
});

test('plan: small groups join a larger one only when their imports are loaded there too', () => {
  const records = { '/': record(['x-nav', 'x-home']), '/about': record(['x-nav']) , '/c': record(['x-about']) };
  const p = plan({ modules: MODULES, records, minSize: 1000 });
  // util and x-nav (pages / and /about) have nowhere to go; x-home (/) joins them
  assert.deepEqual(shape(p)['shared-index.about'], ['util', 'x-home', 'x-nav']);
  // x-home imports x-about, which /c loads and /about does not: joining the larger group of x-nav would make /about load x-about, so it joins x-about's
  const q = plan({ modules: { ...MODULES, 'x-home': [10, 'x-about'] }, records: { '/': record(['x-nav', 'x-home', 'x-about']), '/about': record(['x-nav']), '/c': record(['x-about']) }, minSize: 16 });
  assert.deepEqual(shape(q)['shared-index.c'], ['x-about', 'x-home']);
});

test('plan: a core of most of the component bytes is one chunk', () => {
  const p = plan({ modules: MODULES, records: { '/': record(['x-unused', 'x-home']) } });
  assert.equal(p.collapse, true);
  assert.equal(p.groups.length, 1);
  assert.equal(p.groups[0].name, 'all');
  assert.ok(p.groups[0].modules.includes('x-unused'));
});

test('lazy: \'auto\' is the plan with grouping, and `lazy: true` is as before', () => {
  assert.equal(lazyOptions('auto').plan, 'auto');
  assert.equal(lazyOptions('auto').group, DEFAULT_GROUP_SIZE);
  assert.equal(lazyOptions({ plan: 'auto', group: false }).group, false);
  assert.equal('plan' in lazyOptions(true), false);
  assert.throws(() => lazyOptions({ plan: 'always' }), /lazy\.plan must be 'auto'/);
  assert.doesNotThrow(() => stencilrs({ runtime: 'stencilrs', lazy: 'auto' }));
});

// --- A @Page app -----------------------------------------------------------------------------------------------------

const made = [];
after(() => made.forEach((d) => rmSync(d, { recursive: true, force: true })));

const component = (tag, render, extra = '') => `import { Component, h } from '@stencil/core';
${extra.startsWith('@Page') ? `import { Page } from '@popcorn245/stencilrs/page';\n` : ''}${extra}
@Component({ tag: '${tag}' }) export class ${tag.replaceAll('-', '_')} { ${render} }`;
// (`componentWillLoad`: interactive, so that these tests are about the chunks; static parts are pages-static.test.js.)
const page = (tag, route, markup) => component(tag, `componentWillLoad() {} render() { return <main>${markup}</main>; }`, `@Page({ route: '${route}' })`);
const APP = {
  'main.ts': ['x-home', 'x-about', 'x-nav', 'x-a', 'x-b', 'x-pop', 'x-big'].map((t) => `import './src/${t}';`).join('\n'),
  'entry-server.ts': `import './src/x-home';\nimport './src/x-about';`,
  'src/x-home.tsx': page('x-home', '/', '<x-nav></x-nav><x-a></x-a>'),
  'src/x-about.tsx': page('x-about', '/about', '<x-nav></x-nav><x-b></x-b>'),
  'src/x-nav.tsx': component('x-nav', `componentWillLoad() {} render() { return <nav>nav</nav>; }`),
  'src/x-a.tsx': component('x-a', `componentDidLoad() { document.createElement('x-pop'); } render() { return <p>a</p>; }`),
  'src/x-b.tsx': component('x-b', `componentWillLoad() {} render() { return <p>b</p>; }`),
  'src/x-pop.tsx': component('x-pop', `componentWillLoad() {} render() { return <p>pop</p>; }`),
  'src/x-big.tsx': component('x-big', `render() { return <p>{'${'big '.repeat(4000)}'}</p>; }`),
};

/** The app's two builds, as a project runs them: the browser's into dist/client, then the server's, whose shells read the client's components.json. */
const app = async (runtime, lazy, files = APP, server = true) => {
  const root = mkdtempSync(join(here, '.lazy-plan-'));
  made.push(root);
  for (const [name, text] of Object.entries(files)) (mkdirSync(dirname(join(root, name)), { recursive: true }), writeFileSync(join(root, name), text));
  const client = join(root, 'dist/client');
  await build({ root, configFile: false, logLevel: 'silent', plugins: [stencilrs({ runtime, lazy })], build: { outDir: client, minify: false, lib: { entry: join(root, 'main.ts'), formats: ['es'], fileName: 'app' } } });
  if (server) await build({ root, configFile: false, logLevel: 'silent', plugins: [stencilrs({ runtime: 'stencilrs', stringRenderer: true, pages: {} })], build: { ssr: true, outDir: join(root, 'dist/server'), rollupOptions: { input: { 'entry-server': join(root, 'entry-server.ts') } } } });
  const manifest = JSON.parse(readFileSync(join(client, 'components.json'), 'utf8'));
  const shell = (route) => {
    const dir = join(root, 'dist/pages');
    const r = JSON.parse(readFileSync(join(dir, 'routes.json'), 'utf8')).routes.find((x) => x.route === route);
    return readFileSync(join(dir, r.key, `${Object.keys(r.shells)[0]}.html`), 'utf8');
  };
  return { client, manifest, shell, entry: readFileSync(join(client, 'app.js'), 'utf8') };
};
const preloads = (html) => [...html.matchAll(/<link rel="modulepreload" crossorigin href="\/([^"]+)">/g)].map((m) => m[1]).sort();

const chromium = (() => {
  const path = [process.env.STENCILRS_CHROMIUM, join(process.env.PLAYWRIGHT_BROWSERS_PATH ?? '/opt/pw-browsers', 'chromium')].find((c) => c && existsSync(c));
  try {
    return path && { path, launch: createRequire(import.meta.url)('playwright').chromium };
  } catch {
    return null;
  }
})();

for (const runtime of ['stencil', 'stencilrs']) {
  test(`${runtime} lazy: 'auto': a chunk per page and one for the core, the shells preload theirs, and the page's tags are defined`, { timeout: 120000 }, async (t) => {
    // @Page needs the stencilrs runtime: the default one gets its pages from `lazy.usage`, and has no shells.
    const paged = runtime === 'stencilrs';
    const plain = (tag, markup) => component(tag, `render() { return <main>${markup}</main>; }`);
    const files = paged ? APP : { ...APP, 'src/x-home.tsx': plain('x-home', '<x-nav></x-nav><x-a></x-a>'), 'src/x-about.tsx': plain('x-about', '<x-nav></x-nav><x-b></x-b>') };
    const usage = { '/': ['x-home', 'x-nav', 'x-a'], '/about': ['x-about', 'x-nav', 'x-b'] };
    const { client, manifest, shell, entry } = await app(runtime, { plan: 'auto', group: false, ...(paged ? {} : { usage }) }, files, paged);
    const file = (tag) => manifest.tags[tag];
    assert.equal(manifest.plan.collapse, false);
    assert.match(file('x-nav'), /^core-/);
    assert.match(file('x-home'), /^page-index-/);
    assert.equal(file('x-a'), file('x-home'));
    assert.match(file('x-about'), /^page-about-/);
    assert.equal(file('x-b'), file('x-about'));
    assert.match(file('x-pop'), /^demand-index-/);
    assert.equal(file('x-big'), 'components/x-big.js');
    assert.match(entry, /"k":\s*\["x-nav"\]|k:\s*\["x-nav"\]/);
    for (const [route, own, other] of [['/', 'x-home', 'x-about'], ['/about', 'x-about', 'x-home']]) {
      const links = paged ? preloads(shell(route)) : [...manifest.plan.routes[route]].sort();
      assert.ok(links.includes(file(own)) && links.includes(file('x-nav')), `${route} preloads ${links}`);
      assert.ok(!links.includes(file(other)) && !links.includes(file('x-pop')) && !links.includes(file('x-big')), `${route} preloads ${links}`);
      for (const l of links) assert.ok(existsSync(join(client, l)), l);
    }
    if (!chromium) return t.diagnostic('no Chromium: the page was not run');
    const browser = await chromium.launch.launch({ executablePath: chromium.path, args: ['--no-sandbox'] });
    try {
      const p = await browser.newPage();
      const errors = [];
      const requested = [];
      p.on('pageerror', (e) => errors.push(e.message));
      await p.route('http://plan.test/**', (route) => {
        const path = new URL(route.request().url()).pathname.slice(1);
        if (!path) return route.fulfill({ contentType: 'text/html', body: '<!doctype html><x-nav></x-nav><x-a></x-a><script type="module" src="/app.js"></script>' });
        requested.push(path);
        const found = normalize(join(client, path));
        return existsSync(found) ? route.fulfill({ contentType: 'text/javascript', body: readFileSync(found) }) : route.fulfill({ status: 404 });
      });
      await p.goto('http://plan.test/');
      await p.waitForFunction(() => ['x-nav', 'x-a', 'x-pop'].every((n) => customElements.get(n)), null, { timeout: 15000 });
      assert.equal(await p.textContent('x-a'), 'a');
      assert.ok(!requested.includes(file('x-about')) && !requested.includes(file('x-big')), requested.join(' '));
      assert.deepEqual(errors, []);
    } finally {
      await browser.close();
    }
  });
}

test('lazy: \'auto\' with most of the library on the page is one chunk and no loader', async () => {
  const files = { ...APP, 'src/x-home.tsx': page('x-home', '/', '<x-big></x-big><x-nav></x-nav>'), 'src/x-about.tsx': page('x-about', '/about', '<x-big></x-big><x-nav></x-nav>') };
  const { manifest, entry, shell } = await app('stencilrs', 'auto', files);
  assert.equal(manifest.plan.collapse, true);
  const all = new Set(Object.values(manifest.tags));
  assert.equal(all.size, 1);
  assert.match(entry, /"x":|x:\s*"all-/);
  assert.ok(preloads(shell('/')).includes([...all][0]));
});

test('without `auto` a lazy build is as before: a module per tag, no plan, the plain loader, no preload in the shells', async () => {
  const { manifest, client, entry, shell } = await app('stencilrs', true);
  assert.equal(manifest.plan, undefined);
  assert.deepEqual(manifest.tags, Object.fromEntries(Object.keys(manifest.tags).map((t) => [t, `components/${t}.js`])));
  assert.equal(readdirSync(client).some((f) => /^(core|page|demand|all)-/.test(f)), false);
  assert.doesNotMatch(entry, /bootAuto|"k":|"h":/);
  assert.deepEqual(preloads(shell('/')), []);
});

test('lazy: \'auto\': a tag a page can render but does not (lazy.usage) is left out of what the page tag loads, and fetched when idle', async () => {
  const files = { ...APP, 'src/x-home.tsx': page('x-home', '/', '<x-nav></x-nav>{false && <x-a></x-a>}') };
  const { entry, manifest } = await app('stencilrs', { plan: 'auto', group: false, usage: { '/': ['x-home'] } }, files);
  assert.match(manifest.tags['x-a'], /^hidden-index-/);
  assert.match(entry, /"h":\s*\{\s*"x-home":\s*\["x-a"\]|h:\s*\{\s*"x-home":\s*\["x-a"\]/);
  assert.match(entry, /"x-home":\s*\["x-nav"\]/);
  assert.ok(!manifest.plan.routes['/'].includes(manifest.tags['x-a']));
});

test('lazy: \'auto\' in a project that chunks the output itself is a plain lazy build', async () => {
  const root = mkdtempSync(join(here, '.lazy-plan-'));
  made.push(root);
  for (const [name, text] of Object.entries(APP)) (mkdirSync(dirname(join(root, name)), { recursive: true }), writeFileSync(join(root, name), text));
  await build({ root, configFile: false, logLevel: 'silent', plugins: [stencilrs({ runtime: 'stencilrs', lazy: 'auto' })], build: { outDir: join(root, 'out'), lib: { entry: join(root, 'main.ts'), formats: ['es'], fileName: 'app' }, rollupOptions: { output: { codeSplitting: { groups: [] } } } } });
  const manifest = JSON.parse(readFileSync(join(root, 'out/components.json'), 'utf8'));
  assert.equal(manifest.plan, undefined);
  assert.equal(manifest.tags['x-a'], 'components/x-a.js');
});

test('modulepreloadOf: nothing without a plan; a route the plan does not know loads what its html names', () => {
  assert.equal(modulepreloadOf({ tags: {} }), null);
  const links = modulepreloadOf({ tags: { 'x-a': 'a.js', 'x-b': 'b.js' }, uses: { 'x-a': ['x-b'] }, imports: { 'a.js': ['c.js'] }, plan: { core: ['core.js'], routes: {} } }, '/base');
  assert.deepEqual(links('/x', '<x-a></x-a>'), ['/base/core.js', '/base/a.js', '/base/c.js', '/base/b.js']);
});
