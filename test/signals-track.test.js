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

import { transpile } from '../index.js';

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
