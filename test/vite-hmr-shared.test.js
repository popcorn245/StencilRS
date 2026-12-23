// An edit of a file that components share reaches the page without a reload: a util, a type (which is in no import of the output), a base class, and
// the component itself, for an instance in the document and one inside another component's shadow root. Chromium against the dev server, both runtimes.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { createServer } from 'vite';

import stencilrs from '../vite.js';
import { chromium, skipReason } from './browser-engine.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const base = join(here, '.hmr-shared-tmp');
mkdirSync(base, { recursive: true });
const tmp = realpathSync(mkdtempSync(join(base, 'p-')));
after(() => rmSync(base, { recursive: true, force: true }));

const leaf = (text, extra = '') => `import { Component, Prop, State, h } from '@stencil/core';
import { label } from './util';
import { Shared } from './base';
import type { Size } from './types';
@Component({ tag: 'hu-leaf', styleUrl: 'leaf.css', encapsulation: { type: 'scoped' } })
export class Leaf extends Shared {
  @Prop() size: Size;
  @State() count = 0;
  ${extra}
  render() {
    return <div><button onClick={() => this.count++}>{this.count}</button><output>${text} {label()} {this.kind()} {typeof this.size}</output><slot></slot></div>;
  }
}
`;
const outer = `import { Component, h } from '@stencil/core';
@Component({ tag: 'hu-outer', encapsulation: { type: 'shadow' } })
export class Outer { render() { return <hu-leaf size="5">slotted</hu-leaf>; } }
`;
const util = (s) => `export const label = () => '${s}';\n`;
const baseClass = (s) => `import { State } from '@stencil/core';\nexport class Shared { @State() on = false; kind() { return '${s}'; } }\n`;
const types = (t) => `export type Size = ${t};\n`;
const css = (n) => `output { color: rgb(${n}, 0, 0); }`;

for (const runtime of ['stencil', 'stencilrs']) {
  test(`edits of shared files reach the page and keep state: ${runtime} runtime`, { skip: skipReason || !chromium ? 'no chromium' : false }, async () => {
    const root = join(tmp, runtime);
    mkdirSync(root);
    const put = (name, text) => writeFileSync(join(root, name), text);
    put('util.ts', util('util0'));
    put('base.ts', baseClass('base0'));
    put('types.ts', types('string'));
    put('leaf.css', css(10));
    put('leaf.tsx', leaf('leaf0'));
    put('outer.tsx', outer);
    // `never`: imports the type and is on no page
    put('never.tsx', `import { Component, Prop, h } from '@stencil/core';\nimport type { Size } from './types';\n@Component({ tag: 'hu-never' })\nexport class Never { @Prop() other: number; f(a: Size) { return a; } render() { return <i></i>; } }\n`);
    put('index.html', `<!doctype html><title>t</title><hu-leaf size="5"></hu-leaf><hu-outer></hu-outer><script type="module">import './leaf.tsx'; import './outer.tsx'; import './never.tsx';</script>`);
    const server = await createServer({ root, experimental: { bundledDev: false }, configFile: false, logLevel: 'silent', plugins: stencilrs({ runtime, deferWatch: false }), server: { port: 0, host: '127.0.0.1' }, appType: 'spa' });
    await server.listen();
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage();
      const errors = [];
      page.on('pageerror', (e) => errors.push(String(e)));
      page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
      let requests = [];
      page.on('request', (r) => requests.push(new URL(r.url()).pathname));
      await page.goto(server.resolvedUrls.local[0]);
      await page.evaluate(() => {
        globalThis.sameDocument = true;
        globalThis.leaves = () => [document.querySelector('hu-leaf'), document.querySelector('hu-outer')?.shadowRoot?.querySelector('hu-leaf')];
        globalThis.outputs = () => globalThis.leaves().map((l) => l?.querySelector('output')?.textContent.replace(/\s+/g, ' '));
      });
      const shows = (text) =>
        page.waitForFunction((t) => globalThis.outputs().every((o) => o === t), text, { timeout: 15000 }).catch(async () => assert.fail(`expected ${JSON.stringify(text)}, the page shows ${JSON.stringify(await page.evaluate(() => globalThis.outputs()))} ${errors.join('\n')}`));
      await shows('leaf0 util0 base0 string');
      await page.evaluate(() => globalThis.leaves().forEach((l) => l.querySelector('button').click()));

      put('leaf.tsx', leaf('leaf1'));
      await shows('leaf1 util0 base0 string');
      put('util.ts', util('util1'));
      await shows('leaf1 util1 base0 string');
      put('base.ts', baseClass('base1'));
      await shows('leaf1 util1 base1 string');
      put('leaf.css', css(200));
      await page.waitForFunction(() => globalThis.leaves().every((l) => getComputedStyle(l.querySelector('output')).color === 'rgb(200, 0, 0)'), null, { timeout: 15000 });
      if (runtime === 'stencil') assert.ok(await page.evaluate(() => [...document.querySelectorAll('style[sty-id="sc-hu-leaf"]')].every((s) => s.textContent.includes('slot-fb'))), "the runtime's own rules for slot fallbacks stay");

      // A type: the component whose prop it is compiles to something else and is sent, the one that only mentions it is not.
      requests = [];
      put('types.ts', types('number'));
      await page.waitForFunction(() => new Promise((r) => setTimeout(r, 50)).then(() => performance.getEntriesByType('resource').some((e) => /leaf\.tsx\?t=/.test(e.name))), null, { timeout: 15000 });
      for (let i = 0; i < 100 && !requests.includes('/leaf.tsx'); i++) await new Promise((r) => setTimeout(r, 50));
      assert.deepEqual(requests.filter((p) => p.endsWith('.tsx')), ['/leaf.tsx']);

      assert.deepEqual(await page.evaluate(() => globalThis.leaves().map((l) => l.querySelector('button').textContent)), ['1', '1'], 'state kept');
      assert.equal(await page.evaluate(() => globalThis.sameDocument), true, 'the page was not reloaded');
      // A new page gets the edited files, not what the dev server compiled before them.
      await page.reload();
      await page.waitForFunction(() => document.querySelector('hu-leaf output')?.textContent.replace(/\s+/g, ' ') === 'leaf1 util1 base1 number', null, { timeout: 15000 });
      assert.deepEqual(errors, []);
    } finally {
      await browser.close();
      await server.close();
    }
  });
}

const styles = { 'one style': `styleUrl: 'm.md.scss'`, 'two modes': `styleUrls: { ios: 'm.ios.scss', md: 'm.md.scss' }` };
for (const [runtime, kind] of ['stencil', 'stencilrs'].flatMap((r) => Object.keys(styles).map((k) => [r, k]))) {
  test(`a partial, a component, then the partial again: each element keeps its mode's style and the page stays: ${kind}, ${runtime} runtime`, { skip: skipReason || !chromium ? 'no chromium' : false }, async () => {
    const root = join(tmp, `${kind.replace(' ', '-')}-${runtime}`);
    mkdirSync(root);
    const put = (name, text) => writeFileSync(join(root, name), text);
    const vars = (n) => `$n: ${n};`;
    put('_vars.scss', vars(10));
    for (const mode of ['ios', 'md']) put(`m.${mode}.scss`, `@use 'vars' as *;\ni { color: rgb($n, ${mode === 'ios' ? 1 : 2}, 0); }`);
    const cmp = (tag, encapsulation, text) => `import { Component, h, setMode } from '@stencil/core';\nsetMode(() => 'md');\n@Component({ tag: '${tag}', ${styles[kind]}, encapsulation: { type: '${encapsulation}' } })\nexport class C { render() { return <div><i>${text}</i></div>; } }\n`;
    put('shadow.tsx', cmp('hv-shadow', 'shadow', 'one'));
    put('scoped.tsx', cmp('hv-scoped', 'scoped', 'one'));
    put('index.html', `<!doctype html><title>t</title><hv-shadow></hv-shadow><hv-scoped></hv-scoped><script type="module">import './shadow.tsx'; import './scoped.tsx';</script>`);
    const server = await createServer({ root, experimental: { bundledDev: false }, configFile: false, logLevel: 'silent', plugins: stencilrs({ runtime, deferWatch: false }), server: { port: 0, host: '127.0.0.1' }, appType: 'spa' });
    await server.listen();
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage();
      const errors = [];
      page.on('pageerror', (e) => errors.push(String(e)));
      page.on('console', (m) => m.type() === 'error' && !/favicon/.test(m.location().url) && errors.push(m.text()));
      const requests = [];
      page.on('request', (r) => requests.push(new URL(r.url()).pathname));
      await page.goto(server.resolvedUrls.local[0]);
      const colors = () => page.evaluate(() => ['hv-shadow', 'hv-scoped'].map((t) => { const h = document.querySelector(t); const i = (h.shadowRoot ?? h).querySelector('i'); return i ? `${i.textContent} ${getComputedStyle(i).color}` : 'none'; }));
      const settles = async (want) => {
        for (const end = Date.now() + 10_000; Date.now() < end && String(await colors()) !== String([want, want]); ) await new Promise((r) => setTimeout(r, 50));
        assert.deepEqual(await colors(), [want, want], errors.join('\n'));
      };
      await settles('one rgb(10, 2, 0)');
      await page.evaluate(() => (globalThis.sameDocument = true));
      requests.length = 0;
      put('_vars.scss', vars(20));
      await settles('one rgb(20, 2, 0)');
      await new Promise((r) => setTimeout(r, 300));
      await settles('one rgb(20, 2, 0)');
      assert.deepEqual(requests.filter((p) => p.endsWith('.tsx')), []);
      put('shadow.tsx', cmp('hv-shadow', 'shadow', 'two'));
      put('scoped.tsx', cmp('hv-scoped', 'scoped', 'two'));
      await settles('two rgb(20, 2, 0)');
      put('_vars.scss', vars(30));
      await settles('two rgb(30, 2, 0)');
      assert.equal(await page.evaluate(() => globalThis.sameDocument), true, 'the page was not reloaded');
      assert.deepEqual(errors, []);
    } finally {
      await browser.close();
      await server.close();
    }
  });
}
