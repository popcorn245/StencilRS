// Static parts of a @Page (docs/pages.md, "Static parts"; issue #409): what counts as interactive, what a route leaves to the server's markup (`noJs`), the
// marks taken out of its static elements, the `client` override, and (Chromium, when there is one) a page whose static parts ask for no module while its
// interactive parts work, including a static component that an interactive one renders again on the client.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, normalize } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { parseAst } from 'rolldown/parseAst';
import { build } from 'vite';

import { analyzeModule, componentGraph, pageRecord } from '../page-graph.js';
import { stripStatic } from '../static-marks.js';
import stencilrs from '../vite.js';

const here = dirname(fileURLToPath(import.meta.url));
const made = [];
after(() => made.forEach((d) => rmSync(d, { recursive: true, force: true })));

const facts = (source) => analyzeModule(parseAst(source, { lang: 'tsx' }));
const cmp = (members, jsx = '<p/>', head = '') => facts(`${head} @Component({ tag: 'x-a' }) class A { ${members} render() { return ${jsx}; } }`);

test('classification: only props, statics and plain markup make a component static', () => {
  for (const [members, jsx, head] of [
    ['@Prop() v;', '<p class={{ a: this.v }} style={{ color: "red" }}>{this.v}</p>'],
    ['static load() { return window.x; }', '<ul>{this.v.map((x) => <li>{x}</li>)}</ul>'],
    ['format() { return 1; }', '<p>{this.format()}</p>'],
    ['', '<p/>', `import { Component, h, Host } from '@stencil/core';`],
  ]) {
    assert.equal(cmp(members, jsx, head).interactive, false, `${members} ${jsx}`);
  }
  for (const [members, jsx, head] of [
    ['@State() s;'],
    ['@Element() el;'],
    ['@AttachInternals() i;'],
    ['@Signal() s;'],
    ['componentWillLoad() {}'],
    ['componentDidLoad() {}'],
    ['connectedCallback() {}'],
    ['disconnectedCallback() {}'],
    ['constructor() {}'],
    ['', '<p ref={(el) => el}/>'],
    ['', '<Host onClick={this.go}/>'],
    ['', '<Host {...this.attrs}/>'],
    ['', '<x-b format={(v) => v}/>'],
    ['go() {}', '<x-b go={this.go}/>'],
    ['', '<p>{window.innerWidth}</p>'],
    ['go() { this.x.addEventListener("click", f); }'],
    ['', '<p/>', `import { state } from './signals';`],
    ['', '<p/>', `import { Component, h, getMode } from '@stencil/core';`],
  ]) {
    assert.equal(cmp(members ?? '', jsx, head).interactive, true, `${members} ${jsx ?? ''} ${head ?? ''}`);
  }
  assert.equal(facts(`@Component({ tag: 'x-a' }) class A extends Base { render() { return <p/>; } }`).interactive, true);
});

test('classification: the loader and body of a <Dynamic> are the server\'s', () => {
  const f = facts(`import { Dynamic, Page } from '@popcorn245/stencilrs/page';
    @Page({ route: '/' }) @Component({ tag: 'x-a' }) class A { render() { return <main><Dynamic load={async (rq) => rq.url} error={() => <p/>}>{(v) => <x-b v={v}/>}</Dynamic></main>; } }`);
  assert.equal(f.interactive, false);
  assert.ok(f.tags.has('x-b'));
});

const MODULES = {
  page: `@Component({ tag: 'x-page' }) class P { render() { return <main><x-card/><x-list/></main>; } }`,
  card: `@Component({ tag: 'x-card' }) class C { render() { return <p/>; } }`,
  list: `@Component({ tag: 'x-list' }) class L { @State() n; render() { return <ul><x-row/></ul>; } }`,
  row: `@Component({ tag: 'x-row' }) class R { render() { return <li/>; } }`,
  watcher: `@Component({ tag: 'x-watcher' }) class W { componentDidLoad() { this.el.closest('x-section'); } render() { return <p/>; } }`,
  section: `@Component({ tag: 'x-section' }) class S { render() { return <x-watcher/>; } }`,
};
const graph = () => {
  const files = new Map(Object.keys(MODULES).map((id) => [id, `x-${id}`]));
  return componentGraph({ files, factsOf: (id) => facts(MODULES[id]), importsOf: () => [] });
};

test('noJs: what nothing interactive on the page renders or queries; `client` overrides it', () => {
  const g = graph();
  const noJs = (options) => pageRecord(g, { tag: 'x-page', ...options }).noJs;
  // x-row is static itself, but x-list renders it again when it updates
  assert.deepEqual(noJs(), ['x-card', 'x-page']);
  assert.deepEqual(noJs({ rendered: ['x-page', 'x-section'] }), ['x-card', 'x-page'], 'x-watcher asks for x-section by name');
  assert.deepEqual(noJs({ client: { 'x-card': 'idle' } }), ['x-page']);
  assert.deepEqual(noJs({ client: { 'x-row': 'static', 'x-page': 'load' } }), ['x-row'], 'a hydrated x-page renders x-card again');
  assert.equal(pageRecord(g, { rendered: ['x-card'] }).noJs, undefined, 'not a @Page route');
});

test('@Page client must be literals', () => {
  const f = (client) => facts(`import { Page } from '@popcorn245/stencilrs/page'; @Page({ route: '/', client: ${client} }) @Component({ tag: 'x-a' }) class A {}`);
  assert.deepEqual(f(`{ 'x-b': 'visible' }`).client, { 'x-b': 'visible' });
  for (const bad of [`{ 'x-b': 'soon' }`, 'other', `{ ...other }`]) assert.match(f(bad).clientError, /@Page client must be/, bad);
});

test('stripStatic: a static element loses its own marks, and keeps the ones of an interactive component in and around it', () => {
  const pieces = [
    '<x-list s-rs><x-card class="a" r:n="3" s-static><p r:n="1,x.2" r:e="click"><!--^t1-->a<!--^2--><!--^t2.4-->b</p><!--^x.5-->',
    { hole: 0 },
    '<b r:n="2.6" r:e="2:click">c</b><x-row s-rs><i r:n="1"><!--^t2--></i></x-row><!--^0@x--></x-card><!--^t4--></x-list>',
  ];
  stripStatic(pieces);
  assert.deepEqual(pieces, [
    '<x-list s-rs><x-card class="a" r:n="3" s-static><p>a<!--^t2.4-->b</p>',
    { hole: 0 },
    '<b r:n="2.6" r:e="2:click">c</b><x-row s-rs><i r:n="1"><!--^t2--></i></x-row></x-card><!--^t4--></x-list>',
  ]);
});

const chromium = (() => {
  const path = [process.env.STENCILRS_CHROMIUM, join(process.env.PLAYWRIGHT_BROWSERS_PATH ?? '/opt/pw-browsers', 'chromium')].find((c) => c && existsSync(c));
  try {
    return path && { path, launch: createRequire(import.meta.url)('playwright').chromium };
  } catch {
    return null;
  }
})();

const component = (tag, members, head = '') => `import { Component, Prop, State, h } from '@stencil/core';
${head.startsWith('@Page') ? `import { Page } from '@popcorn245/stencilrs/page';\n` : ''}${head}
@Component({ tag: '${tag}' }) export class ${tag.replaceAll('-', '_')} { ${members} }`;
const TAGS = ['x-home', 'x-card', 'x-list', 'x-row', 'x-idle', 'x-seen'];
const APP = {
  'main.ts': TAGS.map((t) => `import './src/${t}';`).join('\n'),
  'entry-server.ts': TAGS.map((t) => `import './src/${t}';`).join('\n'),
  'src/x-home.tsx': component(
    'x-home',
    `render() { return <main><x-card title="static card"></x-card><x-list></x-list><x-idle></x-idle><div style={{ height: '3000px' }}></div><x-seen></x-seen></main>; }`,
    `@Page({ route: '/', client: { 'x-idle': 'idle', 'x-seen': 'visible' } })`,
  ),
  'src/x-card.tsx': component('x-card', `@Prop() title: string; render() { return <article><h2>{this.title}</h2></article>; }`),
  'src/x-list.tsx': component('x-list', `@State() n = 1; render() { return <div><button onClick={() => this.n++}>add</button>{Array.from({ length: this.n }, (_, i) => <x-row key={i} n={i}></x-row>)}</div>; }`),
  'src/x-row.tsx': component('x-row', `@Prop() n: number; render() { return <p>row {this.n}</p>; }`),
  'src/x-idle.tsx': component('x-idle', `@State() on = false; render() { return <button onClick={() => (this.on = !this.on)}>{this.on ? 'on' : 'idle'}</button>; }`),
  'src/x-seen.tsx': component('x-seen', `@State() on = false; render() { return <button onClick={() => (this.on = !this.on)}>{this.on ? 'on' : 'seen'}</button>; }`),
};

const app = async (lazy) => {
  const root = mkdtempSync(join(here, '.pages-static-'));
  made.push(root);
  for (const [name, text] of Object.entries(APP)) (mkdirSync(dirname(join(root, name)), { recursive: true }), writeFileSync(join(root, name), text));
  const client = join(root, 'dist/client');
  await build({ root, configFile: false, logLevel: 'silent', plugins: [stencilrs({ runtime: 'stencilrs', lazy })], build: { outDir: client, lib: { entry: join(root, 'main.ts'), formats: ['es'], fileName: 'app' } } });
  await build({ root, configFile: false, logLevel: 'silent', plugins: [stencilrs({ runtime: 'stencilrs', stringRenderer: true, pages: {} })], build: { ssr: true, outDir: join(root, 'dist/server'), rollupOptions: { input: { 'entry-server': join(root, 'entry-server.ts') } } } });
  const dir = join(root, 'dist/pages');
  const [route] = JSON.parse(readFileSync(join(dir, 'routes.json'), 'utf8')).routes;
  return { client, route, manifest: JSON.parse(readFileSync(join(client, 'components.json'), 'utf8')), html: readFileSync(join(dir, route.key, `${Object.keys(route.shells)[0]}.html`), 'utf8') };
};

test("lazy: 'auto': static parts ship no JavaScript, the interactive ones work, and what they render again is loaded", { timeout: 120000 }, async (t) => {
  const { client, manifest, route, html } = await app('auto');
  assert.deepEqual(route.graph.noJs, ['x-card', 'x-home']);
  assert.match(html, /<x-home[^>]* s-static>/);
  assert.match(html, /<x-card[^>]* s-static><article><h2>static card<\/h2><\/article><\/x-card>/);
  assert.match(html, /<x-row[^>]* s-rs/, 'rendered by x-list: hydrated');
  assert.match(html, /<x-idle[^>]* s-load="idle"/);
  assert.match(html, /<x-seen[^>]* s-load="visible"/);
  const file = (tag) => manifest.tags[tag];
  for (const tag of ['x-card', 'x-home']) {
    assert.ok(!html.includes(file(tag)), `${tag} is preloaded`);
    for (const other of ['x-list', 'x-row', 'x-idle', 'x-seen']) assert.notEqual(file(tag), file(other));
  }
  assert.ok(!html.includes(file('x-idle')) && !html.includes(file('x-seen')), 'what is taken over later is not preloaded');
  if (!chromium) return t.diagnostic('no Chromium: the page was not run');
  const browser = await chromium.launch.launch({ executablePath: chromium.path, args: ['--no-sandbox'] });
  try {
    const p = await browser.newPage();
    const errors = [];
    const requested = [];
    p.on('pageerror', (e) => errors.push(e.message));
    p.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
    await p.route('http://static.test/**', (r) => {
      const path = new URL(r.request().url()).pathname.slice(1);
      if (!path) return r.fulfill({ contentType: 'text/html', body: html.replace('</body>', '<script type="module" src="/app.js"></script></body>') });
      requested.push(path);
      const found = normalize(join(client, path));
      return existsSync(found) ? r.fulfill({ contentType: 'text/javascript', body: readFileSync(found) }) : r.fulfill({ status: 404 });
    });
    await p.goto('http://static.test/');
    await p.waitForFunction(() => ['x-list', 'x-row', 'x-idle'].every((n) => customElements.get(n) || document.querySelector(n)));
    await p.click('x-list button');
    await p.waitForFunction(() => document.querySelectorAll('x-row p').length === 2 && document.querySelectorAll('x-row')[1].textContent === 'row 1');
    assert.equal(await p.locator('x-row p').count(), 2, 'the server row is not rendered twice');
    await p.click('x-idle button');
    await p.waitForFunction(() => document.querySelector('x-idle button').textContent === 'on');
    await p.waitForLoadState('networkidle');
    assert.ok(!requested.includes(file('x-seen')), `not in view yet: ${requested}`);
    await p.locator('x-seen').scrollIntoViewIfNeeded();
    await p.waitForFunction(() => performance.getEntriesByType('resource').length > 0);
    await p.click('x-seen button');
    await p.waitForFunction(() => document.querySelector('x-seen button').textContent === 'on');
    assert.ok(requested.includes(file('x-seen')));
    for (const tag of ['x-card', 'x-home']) assert.ok(!requested.includes(file(tag)), `${tag}: ${requested}`);
    assert.equal(await p.locator('x-card h2').count(), 1);
    // Asked for anyway (app code), a static element stays as the server wrote it, and is ready.

    await p.evaluate(() => customElements.whenDefined('x-card').then(() => document.querySelector('x-card').componentOnReady()));
    assert.ok(requested.includes(file('x-card')));
    assert.equal(await p.locator('x-card h2').count(), 1);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});

test('without `auto` nothing is static: the shells are marked as before', async () => {
  const { route, html } = await app(true);
  assert.equal(route.graph.noJs, undefined);
  assert.doesNotMatch(html, /s-static|s-load/);
  assert.match(html, /<x-card[^>]* s-rs/);
});
