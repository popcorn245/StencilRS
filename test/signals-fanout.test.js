// Stencil signals bound to parts share one subscription per source signal (runtime.js, `join`). Each part still
// pauses when its component disconnects, follows again on reconnect, ends when it is given a non-signal
// value, and leaves no subscriber behind once removed. Run on the stencilrs runtime in happy-dom.
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';

import { Window } from 'happy-dom';

import { transpile } from '../index.js';

const window = new Window({ url: 'http://rs.test/' });
for (const key of ['window', 'document', 'customElements', 'HTMLElement', 'Node', 'Element', 'Event', 'CustomEvent', 'EventTarget', 'requestAnimationFrame', 'MutationObserver', 'DocumentFragment', 'ShadowRoot', 'CSSStyleSheet']) {
  Object.defineProperty(globalThis, key, { value: key === 'window' ? window : window[key], configurable: true, writable: true });
}
if (!globalThis.requestAnimationFrame) globalThis.requestAnimationFrame = (cb) => setTimeout(cb, 0);

/** The shape Stencil's signals have (`peek`, `subscribe`), counting its subscribers like Preact's target list. */
const fake = (value) => {
  const subs = new Set();
  return {
    peek: () => value,
    subscribe(fn) {
      subs.add(fn);
      fn(value);
      return () => subs.delete(fn);
    },
    set(v) {
      value = v;
      for (const fn of [...subs]) fn(v);
    },
    subs,
  };
};

const dir = mkdtempSync(join(tmpdir(), 'rs-fanout-'));
const SRC = `import { Component, h, Prop } from '@stencil/core';
import { sig } from './sig.mjs';
@Component({ tag: 'fan-cell' })
export class FanCell {
  @Prop() mode = true;
  render() { return <div><b>{sig.s}</b><i class={sig.s}>{this.mode ? sig.s : 'plain'}</i></div>; }
}`;
writeFileSync(join(dir, 'sig.mjs'), 'export const sig = {};');
const { code, diagnostics } = transpile(SRC, { file: 'fan.tsx', componentExport: 'stencilrs' });
assert.deepEqual(diagnostics.filter((d) => d.level === 'error'), []);
const file = join(dir, 'fan.mjs');
writeFileSync(file, code.replaceAll('"@popcorn245/stencilrs/runtime"', JSON.stringify(pathToFileURL(join(import.meta.dirname, '..', 'runtime.js')).href)));
const { sig } = await import(pathToFileURL(join(dir, 'sig.mjs')).href);
await import(pathToFileURL(file).href);

const tick = () => new Promise((r) => setTimeout(r, 30));
const texts = (el) => (el.shadowRoot ?? el).querySelector('b').textContent + '|' + (el.shadowRoot ?? el).querySelector('i').textContent;
const mount = async (n) => {
  const els = [];
  for (let i = 0; i < n; i++) {
    const el = document.createElement('fan-cell');
    document.body.append(el);
    els.push(el);
  }
  await tick();
  return els;
};

test('many parts on one signal share one subscription, which follows each write in every part', async () => {
  sig.s = fake('a');
  const els = await mount(5);
  // three parts on the signal per cell, 15 in all, one subscriber
  assert.equal(sig.s.subs.size, 1);
  assert.deepEqual(els.map(texts), Array(5).fill('a|a'));
  sig.s.set('b');
  assert.deepEqual(els.map(texts), Array(5).fill('b|b'), 'applied synchronously, no wait');
  els.forEach((e) => e.remove());
  await tick();
  assert.equal(sig.s.subs.size, 0, 'no subscriber left after removal');
});

test('a disconnected component pauses its parts only, and resumes with the current value', async () => {
  sig.s = fake('a');
  const [x, y] = await mount(2);
  x.remove();
  assert.equal(sig.s.subs.size, 1, 'y still follows');
  sig.s.set('b');
  assert.equal(texts(y), 'b|b');
  assert.equal(texts(x), 'a|a', 'paused: not written');
  document.body.append(x);
  assert.equal(texts(x), 'b|b', 'resumed with the current value');
  sig.s.set('c');
  assert.deepEqual([x, y].map(texts), ['c|c', 'c|c']);
  y.remove();
  assert.equal(sig.s.subs.size, 1);
  x.remove();
  assert.equal(sig.s.subs.size, 0, 'the last part leaving ends the subscription');
  document.body.append(y);
  assert.equal(sig.s.subs.size, 1, 'and a part joining again subscribes anew');
  assert.equal(texts(y), 'c|c');
  y.remove();
  assert.equal(sig.s.subs.size, 0);
});

test('a part given a non-signal value unbinds, while the others on that signal keep following', async () => {
  sig.s = fake('a');
  const [x, y] = await mount(2);
  x.mode = false;
  await tick();
  assert.equal(texts(x), 'a|plain');
  sig.s.set('b');
  assert.equal(texts(x), 'b|plain', 'its other parts still follow');
  assert.equal(texts(y), 'b|b');
  x.mode = true;
  await tick();
  assert.equal(texts(x), 'b|b', 'rebinds with the current value');
  x.mode = false;
  y.mode = false;
  await tick();
  sig.s.set('c');
  assert.equal(texts(x), 'c|plain');
  x.remove();
  y.remove();
  assert.equal(sig.s.subs.size, 0);
});

test('a write that ends bindings while it is being applied skips none of the others', async () => {
  sig.s = fake('a');
  const els = await mount(4);
  // the first cell is removed (its parts unbind) from inside a write's own fan-out
  const orig = els[0].querySelector('b').firstChild;
  let proto = orig;
  while (!Object.getOwnPropertyDescriptor(proto, 'data')) proto = Object.getPrototypeOf(proto);
  const data = Object.getOwnPropertyDescriptor(proto, 'data');
  Object.defineProperty(orig, 'data', { configurable: true, get: () => data.get.call(orig), set: (v) => { data.set.call(orig, v); els[0].remove(); } });
  sig.s.set('b');
  assert.deepEqual(els.slice(1).map(texts), Array(3).fill('b|b'));
  sig.s.set('c');
  assert.deepEqual(els.slice(1).map(texts), Array(3).fill('c|c'));
  els.forEach((e) => e.remove());
  assert.equal(sig.s.subs.size, 0);
});
