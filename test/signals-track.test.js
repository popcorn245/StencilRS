// `track(proto)`: a third-party field decorator opts a component in to render tracking, so a signal read in
// render() re-renders it, with no `@Signal()` or `@Computed()` member. Run on the stencilrs runtime in happy-dom.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';

import { Window } from 'happy-dom';
import { build } from 'vite';

import { transpile } from '../index.js';
import stencilrs from '../vite.js';

const here = (f) => pathToFileURL(join(import.meta.dirname, '..', f)).href;
const polyfill = pathToFileURL(createRequire(import.meta.url).resolve('signal-polyfill')).href;

// The browser globals the runtime needs, for this process.
const window = new Window({ url: 'http://rs.test/' });
for (const key of ['window', 'document', 'customElements', 'HTMLElement', 'Node', 'Element', 'Event', 'CustomEvent', 'EventTarget', 'requestAnimationFrame', 'MutationObserver', 'DocumentFragment', 'ShadowRoot', 'CSSStyleSheet']) {
  Object.defineProperty(globalThis, key, { value: key === 'window' ? window : window[key], configurable: true, writable: true });
}
if (!globalThis.requestAnimationFrame) globalThis.requestAnimationFrame = (cb) => setTimeout(cb, 0);

const dir = mkdtempSync(join(tmpdir(), 'rs-track-'));
// signals.js on the stencilrs runtime: its `@stencil/core` is runtime.js.
const signalsFile = join(dir, 'signals.mjs');
writeFileSync(signalsFile, readFileSync(new URL('../signals.js', import.meta.url), 'utf8').replace("'@stencil/core'", JSON.stringify(here('runtime.js'))).replace("'signal-polyfill'", JSON.stringify(polyfill)));

// The third-party side: a decorator that gets `track` from its caller, as `@Record(Model)` is given it.
const DEC = `export const lib = {};
export const Record = (l) => (proto, key) => {
  l.track(proto);
  Object.defineProperty(proto, key, { configurable: true, get() { return 'record'; } });
};`;
const SRC = `import { Component, h } from '@stencil/core';
import { Record, lib } from './dec.mjs';
@Component({ tag: 'trk-card' })
export class TrkCard {
  @Record(lib) model;
  render() { return <b>{lib.store.get()}</b>; }
}`;

const compile = () => {
  const { code, diagnostics } = transpile(SRC, { file: 'trk.tsx', componentExport: 'stencilrs' });
  assert.deepEqual(diagnostics.filter((d) => d.level === 'error'), []);
  writeFileSync(join(dir, 'dec.mjs'), DEC);
  const file = join(dir, 'trk.mjs');
  writeFileSync(file, code.replaceAll('"@popcorn245/stencilrs/runtime"', JSON.stringify(here('runtime.js'))));
  return file;
};

const tick = () => new Promise((r) => setTimeout(r, 30));

test('track(proto) from a field decorator re-renders when a signal read in render() changes (stencilrs runtime)', async () => {
  const signals = await import(pathToFileURL(signalsFile).href);
  const file = compile();
  // the page hands the library its tools before the component module runs its decorators
  const { lib } = await import(pathToFileURL(join(dir, 'dec.mjs')).href);
  lib.track = signals.track;
  lib.store = signals.signal('a');
  await import(pathToFileURL(file).href);
  const el = document.createElement('trk-card');
  document.body.append(el);
  await tick();
  assert.equal(el.shadowRoot?.textContent ?? el.textContent, 'a');
  lib.store.set('b');
  await tick();
  assert.equal(el.shadowRoot?.textContent ?? el.textContent, 'b');
});

test('track(proto) is idempotent', async () => {
  const { track } = await import(pathToFileURL(signalsFile).href);
  const proto = { render() {} };
  track(proto);
  const patched = proto.render;
  track(proto);
  assert.equal(proto.render, patched);
});

test('one shared watcher: instances update together, one is paused on disconnect, writes batch', async () => {
  const signals = await import(pathToFileURL(signalsFile).href);
  const store = signals.signal('a');
  const other = signals.signal(0);
  let renders = 0;
  class Cmp extends window.HTMLElement {
    constructor() {
      super();
      this.attachShadow?.({ mode: 'open' });
    }
    __schedule() {
      if (this.__q) return;
      this.__q = true;
      queueMicrotask(() => {
        this.__q = false;
        this.__render();
      });
    }
    __render() {
      renders++;
      this.textContent = this.render();
    }
    render() {
      return store.get() + this.extra;
    }
    connectedCallback() {
      this.__render();
    }
    get extra() {
      return this.n;
    }
  }
  signals.track(Cmp.prototype);
  customElements.define('shared-w-cmp', Cmp);
  const mk = (n) => {
    const el = document.createElement('shared-w-cmp');
    el.n = n;
    document.body.append(el);
    return el;
  };
  const [x, y, z] = [mk(1), mk(2), mk(3)];
  assert.deepEqual([x, y, z].map((e) => e.textContent), ['a1', 'a2', 'a3']);
  y.remove(); // disconnect: paused
  const before = renders;
  store.set('b');
  store.set('c'); // two writes, one render each
  await tick();
  assert.deepEqual([x.textContent, y.textContent, z.textContent], ['c1', 'a2', 'c3']);
  assert.equal(renders - before, 2);
  other.set(1); // never read by render()
  await tick();
  assert.equal(renders - before, 2);
  document.body.append(y); // reconnect: catches up
  await tick();
  assert.equal(y.textContent, 'c2');
  store.set('d');
  await tick();
  assert.deepEqual([x, y, z].map((e) => e.textContent), ['d1', 'd2', 'd3']);
});

let chromium;
try {
  ({ chromium } = createRequire(import.meta.url)('playwright'));
} catch {
  // no browser here
}

// Both runtimes, in Chromium: a production Vite build of the same component and decorator.
for (const runtime of ['stencil', 'stencilrs']) {
  test(`track(proto) from a field decorator re-renders in a browser build (${runtime} runtime)`, { skip: !chromium && 'playwright not installed', timeout: 120000 }, async () => {
    const fixture = join(import.meta.dirname, 'fixtures/signals-track');
    const result = await build({
      root: fixture,
      configFile: false,
      logLevel: 'silent',
      plugins: [stencilrs({ runtime, signals: true })],
      build: { write: false, minify: false, lib: { entry: join(fixture, 'main.ts'), formats: ['es'], fileName: 'out' } },
    });
    const files = new Map([result].flat().flatMap((r) => r.output).filter((o) => o.type === 'chunk').map((o) => [`/${o.fileName}`, o.code]));
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage();
      const errors = [];
      page.on('pageerror', (e) => errors.push(e.message));
      await page.route('http://trk.test/**', (route) => {
        const path = new URL(route.request().url()).pathname;
        if (path === '/') return route.fulfill({ contentType: 'text/html', body: '<!doctype html><body><trk-card></trk-card><script type="module" src="/out.js"></script>' });
        return files.has(path) ? route.fulfill({ contentType: 'text/javascript', body: files.get(path) }) : route.fulfill({ status: 404, body: '' });
      });
      await page.goto('http://trk.test/');
      const text = () => page.evaluate(() => {
        const el = document.querySelector('trk-card');
        return (el.shadowRoot ?? el).textContent;
      });
      await page.waitForFunction(() => document.querySelector('trk-card')?.textContent === 'a' || document.querySelector('trk-card')?.shadowRoot?.textContent === 'a');
      assert.equal(await text(), 'a');
      await page.evaluate(() => window.store.set('b'));
      await page.waitForFunction(() => (document.querySelector('trk-card').shadowRoot ?? document.querySelector('trk-card')).textContent === 'b', null, { timeout: 5000 });
      assert.equal(await text(), 'b');
      assert.deepEqual(errors, []);
    } finally {
      await browser.close();
    }
  });
}
