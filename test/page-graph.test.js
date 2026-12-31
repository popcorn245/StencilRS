// The page graph (docs/pages.md, "Page graph"): the set logic, what one module says, and what the builds write into routes.json and components.json.
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { build } from 'vite';
import { parseAst } from 'rolldown/parseAst';

import { CONTROLLER_TAGS, analyzeModule, componentGraph, htmlTags, pageRecord, pageRecords } from '../page-graph.js';
import stencilrs from '../vite.js';

const here = dirname(fileURLToPath(import.meta.url));
const facts = (source) => analyzeModule(parseAst(source, { lang: 'tsx' }));
const list = (set) => [...set].sort();

// Inside the package, so that the fixtures' imports of `@popcorn245/stencilrs/...` resolve to it.
const made = [];
const tmp = () => {
  const dir = mkdtempSync(join(here, '.page-graph-'));
  made.push(dir);
  return dir;
};
after(() => made.forEach((d) => rmSync(d, { recursive: true, force: true })));

test('analyzeModule: literal createElement, whenDefined and controllers are created tags; anything computed is not', () => {
  const f = facts(`
    document.createElement('x-a'); doc.createElement(\`x-b\`); customElements.whenDefined("x-c");
    document.createElement(tag); document.createElement('div'); // document.createElement('x-comment')
    const s = "createElement('x-string')";
    popoverController.create({}); toastController.dismiss(); other.create();
  `);
  assert.deepEqual(list(f.created), ['ion-popover', 'x-a', 'x-b', 'x-c']);
  for (const [name, tags] of Object.entries(CONTROLLER_TAGS)) assert.deepEqual(list(facts(`${name}.create()`).created), [...tags].sort());
});

test('analyzeModule: interactive is a reactive decorator or a handler in the markup', () => {
  const cmp = (members, jsx = '<p/>') => facts(`@Component({ tag: 'x-a' }) class A { ${members} render() { return ${jsx}; } }`);
  assert.equal(cmp('@Prop() v;').interactive, false);
  assert.equal(cmp('@Element() el; componentWillLoad() {}').interactive, true);
  for (const d of ['@State() s;', '@Listen("click") c() {}', '@Event() e;', '@Method() async m() {}', '@Watch("v") w() {}']) assert.equal(cmp(d).interactive, true, d);
  assert.equal(cmp('', '<button onClick={() => 1}/>').interactive, true);
  assert.equal(cmp('', '<button {...this.attrs}/>').interactive, true, 'a spread may carry a handler');
  assert.equal(facts('h("button", { onClick: f })').interactive, true);
  assert.equal(facts('_jsx("x-a", { value: 1 })').interactive, false);
});

test('analyzeModule: unconditional is what every path through render writes outside conditions, loops, <Dynamic> and functional components', () => {
  const u = (body) => list(facts(`@Component({ tag: 'x-a' }) class A { render() { ${body} } }`).unconditional);
  assert.deepEqual(u(`return <Host><x-b><x-c/></x-b><><x-d/></>{<x-e/>}{this.v && <x-and/>}{this.v ? <x-then/> : <x-else/>}{[1].map(() => <x-loop/>)}<slot><x-slot/></slot><Dynamic fallback={<x-fb/>}>{() => <x-dyn/>}</Dynamic><Fn><x-fn/></Fn></Host>;`), ['x-b', 'x-c', 'x-d', 'x-e']);
  assert.deepEqual(u(`if (this.v) return <div><x-b/><x-c/></div>; return (<div><x-b/></div>);`), ['x-b'], 'every return');
  assert.deepEqual(u(`if (this.v) { return <x-b/>; }`), [], 'a path without a return');
  assert.deepEqual(u(`return this.v.map(() => <x-b/>);`), []);
});

test('analyzeModule: the route of a @Page is read, under any local name', () => {
  const f = facts(`import { Page as P } from '@popcorn245/stencilrs/page';
    @P({ route: '/docs/*rest' }) @Component({ tag: 'x-docs' }) class D { render() { return <p/>; } }`);
  assert.deepEqual([f.tag, f.route], ['x-docs', '/docs/*rest']);
  assert.equal(facts(`@Page({ route: '/' }) @Component({ tag: 'x-a' }) class A {}`).route, null, 'not our @Page');
});

const MODULES = {
  page: `@Component({ tag: 'x-page' }) class P { render() { return <div><x-list/>{this.v && <x-modal-ish/>}</div>; } }`,
  list: `import './helper'; @Component({ tag: 'x-list' }) class L { render() { return <ul><x-row/></ul>; } }`,
  row: `@Component({ tag: 'x-row' }) class R { render() { return <li/>; } }`,
  modal: `@Component({ tag: 'x-modal-ish' }) class M { @State() s; render() { return <p/>; } }`,
  helper: `export const open = () => alertController.create({});`,
  alert: `@Component({ tag: 'ion-alert' }) class A { render() { return <x-row/>; } }`,
};
const graphOf = () => {
  const files = new Map([['page', 'x-page'], ['list', 'x-list'], ['row', 'x-row'], ['modal', 'x-modal-ish'], ['alert', 'ion-alert']]);
  return componentGraph({ files, factsOf: (id) => facts(MODULES[id]), importsOf: (id) => (id === 'list' ? ['helper'] : []) });
};

test('componentGraph and pageRecord: possible, unconditional, rendered, hidden, created, static, interactive', () => {
  const g = graphOf();
  assert.deepEqual(g.uses['x-page'], ['x-list', 'x-modal-ish', 'x-row']);
  assert.deepEqual(g.unconditional['x-page'], ['x-list', 'x-row']);
  assert.deepEqual(g.created, { 'x-list': ['ion-alert'] });
  assert.deepEqual(pageRecord(g, { tag: 'x-page' }), {
    tag: 'x-page',
    possible: ['x-list', 'x-modal-ish', 'x-page', 'x-row'],
    unconditional: ['x-list', 'x-page', 'x-row'],
    rendered: ['x-list', 'x-page', 'x-row'],
    hidden: ['x-modal-ish'],
    created: ['ion-alert', 'x-row'],
    static: ['x-list', 'x-page', 'x-row'],
    interactive: ['x-modal-ish'],
    noJs: ['x-list', 'x-page'],
  });
  const seen = pageRecord(g, { tag: 'x-page', rendered: ['x-page', 'x-modal-ish', 'not-a-component'] });
  assert.deepEqual([seen.rendered, seen.hidden], [['x-modal-ish', 'x-page'], ['x-list', 'x-row']]);
});

test('pageRecords: a usage file adds routes, and adds to what a @Page route renders', () => {
  const r = pageRecords(graphOf(), { pages: [{ route: '/', tag: 'x-page' }], usage: { '/': ['x-modal-ish'], '/spa': ['x-list'] } });
  assert.deepEqual(r['/'].rendered, ['x-list', 'x-modal-ish', 'x-page', 'x-row']);
  assert.equal(r['/spa'].tag, undefined);
  assert.deepEqual([r['/spa'].possible, r['/spa'].rendered, r['/spa'].hidden], [['x-list', 'x-row'], ['x-list'], ['x-row']]);
});

test('htmlTags: the known elements of a document, comments aside', () => {
  assert.deepEqual(htmlTags('<x-a></x-a><!-- <x-b> --><x-c/><x-unknown></x-unknown>', ['x-a', 'x-b', 'x-c']), ['x-a', 'x-c']);
});

// --- builds ---------------------------------------------------------------------------------------------------------

test('examples/pages: routes.json has each route\'s record, rendered from the shells', async () => {
  const root = tmp();
  for (const f of ['src', 'index.html']) cpSync(join(here, '../examples/pages', f), join(root, f), { recursive: true });
  await build({ root, configFile: false, logLevel: 'silent', plugins: [stencilrs({ runtime: 'stencilrs', lazyHydration: true, lazy: false })], build: { outDir: join(root, 'dist/client') } });
  await build({ root, configFile: false, logLevel: 'silent', plugins: [stencilrs({ runtime: 'stencilrs', stringRenderer: true, pages: true })], build: { ssr: true, outDir: join(root, 'dist/server'), rollupOptions: { input: { 'entry-server': join(root, 'src/entry-server.ts') } } } });
  const { routes } = JSON.parse(readFileSync(join(root, 'dist/pages/routes.json'), 'utf8'));
  const byRoute = Object.fromEntries(routes.map((r) => [r.route, r.graph]));
  assert.deepEqual(byRoute['/products/:id'], {
    tag: 'product-page',
    possible: ['add-to-cart', 'product-page', 'review-card', 'stock-badge'],
    unconditional: ['add-to-cart', 'product-page'],
    rendered: ['add-to-cart', 'product-page', 'review-card'],
    hidden: ['stock-badge'],
    created: [],
    static: ['product-page', 'review-card'],
    interactive: ['add-to-cart', 'stock-badge'],
  });
  assert.deepEqual(byRoute['/'].rendered, ['home-page']);
});

const APP = {
  'index.html': '<!doctype html><html><head></head><body><x-shell></x-shell><script type="module" src="/main.ts"></script></body></html>',
  'main.ts': `import './src/x-shell'; import './src/x-picker'; import './src/x-pop';`,
  'src/x-shell.tsx': `import { Component, h } from '@stencil/core';
@Component({ tag: 'x-shell' }) export class XShell { render() { return <div>hi</div>; } }`,
  'src/x-picker.tsx': `import { Component, h } from '@stencil/core';
@Component({ tag: 'x-picker' }) export class XPicker { open() { document.createElement('x-pop'); } render() { return <button onClick={() => this.open()}>open</button>; } }`,
  'src/x-pop.tsx': `import { Component, h } from '@stencil/core';
@Component({ tag: 'x-pop' }) export class XPop { render() { return <div>pop</div>; } }`,
  'usage.json': '{ "/settings": ["x-picker"] }',
};
const app = async (options, files = APP) => {
  const root = tmp();
  for (const [name, text] of Object.entries(files)) (mkdirSync(dirname(join(root, name)), { recursive: true }), writeFileSync(join(root, name), text));
  const out = await build({ root, configFile: false, logLevel: 'silent', plugins: [stencilrs(options)], build: { write: false, minify: false, rollupOptions: { input: join(root, 'index.html') } } });
  const files_ = [out].flat().flatMap((o) => o.output);
  const manifest = files_.find((o) => o.fileName === 'components.json');
  return { manifest: manifest && JSON.parse(manifest.source), code: files_.filter((o) => o.type === 'chunk').map((o) => o.code).join('\n') };
};

for (const runtime of ['stencil', 'stencilrs']) {
  test(`lazy.usage (${runtime}): components.json has pages (usage file, html entry) and created, and what is created is warmed`, async () => {
    const { manifest, code } = await app({ runtime, lazy: { usage: 'usage.json' } });
    assert.deepEqual(manifest.created, { 'x-picker': ['x-pop'] });
    assert.deepEqual(Object.keys(manifest.pages), ['/index.html', '/settings']);
    assert.deepEqual(manifest.pages['/settings'], { possible: ['x-picker'], unconditional: [], rendered: ['x-picker'], hidden: [], created: ['x-pop'], static: [], interactive: ['x-picker'] });
    assert.deepEqual(manifest.pages['/index.html'].rendered, ['x-shell']);
    assert.match(code, /"w":\s*\{\s*"x-picker":\s*\[\s*"x-pop"\s*\]|w:\s*\{\s*"x-picker":\s*\[\s*"x-pop"/);
  });
}

test('without @Page or lazy.usage, components.json and the entry are as before: no pages, no created, nothing warmed', async () => {
  const { manifest, code } = await app({ lazy: true });
  assert.deepEqual(Object.keys(manifest).filter((k) => k === 'pages' || k === 'created'), []);
  assert.doesNotMatch(code, /"w":/);
});

test('a lazy build with a @Page component: pages in components.json without any option', async () => {
  const files = {
    ...APP,
    'main.ts': `${APP['main.ts']} import './src/x-home';`,
    'src/x-home.tsx': `import { Component, h } from '@stencil/core';
import { Page } from '@popcorn245/stencilrs/page';
@Page({ route: '/' }) @Component({ tag: 'x-home' }) export class XHome { render() { return <main><x-picker/></main>; } }`,
  };
  const { manifest } = await app({ runtime: 'stencilrs', lazy: true }, files);
  assert.deepEqual(manifest.pages['/'].unconditional, ['x-home', 'x-picker']);
  assert.deepEqual(manifest.pages['/'].created, ['x-pop']);
});

test('lazy.usage is checked', async () => {
  assert.throws(() => stencilrs({ lazy: { usage: 3 } }), /lazy\.usage must be/);
  await assert.rejects(app({ lazy: { usage: 'nope.json' } }), /lazy\.usage: cannot read/);
  await assert.rejects(app({ lazy: { usage: { '/': 'x-a' } } }), /must be \{ route/);
});
