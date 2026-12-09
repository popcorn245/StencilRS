// A signal bound to one part (the common case: every component has its own) takes a lighter path than one shown
// by many parts (runtime.js `join`, signals.js `parts.watch`): one part is held directly, and a second part makes
// the group that fans out, which goes back to one part when the others leave. Whichever it is, a write reaches
// every part, nothing is left subscribed once the parts are gone, and a part given another value stops following.
// Run on the stencilrs runtime in happy-dom, for Stencil's signals (a fake with `peek`/`subscribe`) and TC39's.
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

const window = new Window({ url: 'http://rs.test/' });
for (const key of ['window', 'document', 'customElements', 'HTMLElement', 'Node', 'Element', 'Event', 'CustomEvent', 'EventTarget', 'requestAnimationFrame', 'MutationObserver', 'DocumentFragment', 'ShadowRoot', 'CSSStyleSheet']) {
  Object.defineProperty(globalThis, key, { value: key === 'window' ? window : window[key], configurable: true, writable: true });
}
if (!globalThis.requestAnimationFrame) globalThis.requestAnimationFrame = (cb) => setTimeout(cb, 0);

/** Stencil's signal shape, counting its subscribers like Preact's target list. */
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

const dir = mkdtempSync(join(tmpdir(), 'rs-parts-'));
const signalsFile = join(dir, 'signals.mjs');
writeFileSync(signalsFile, readFileSync(new URL('../signals.js', import.meta.url), 'utf8').replace("'@stencil/core'", JSON.stringify(here('runtime.js'))).replace("'signal-polyfill'", JSON.stringify(polyfill)));
writeFileSync(join(dir, 'sig.mjs'), 'export const sig = {};');
const SRC = (tag, key) => `import { Component, h, Prop } from '@stencil/core';
import { sig } from './sig.mjs';
@Component({ tag: '${tag}' })
export class C${tag.replace(/-/g, '')} {
  @Prop() mode = true;
  render() { return <b>{this.mode ? sig.${key} : 'plain'}</b>; }
}`;
for (const [tag, key] of [['solo-stencil', 's'], ['solo-tc39', 't']]) {
  const { code, diagnostics } = transpile(SRC(tag, key), { file: `${tag}.tsx`, componentExport: 'stencilrs' });
  assert.deepEqual(diagnostics.filter((d) => d.level === 'error'), []);
  const file = join(dir, `${tag}.mjs`);
  writeFileSync(file, code.replaceAll('"@popcorn245/stencilrs/runtime"', JSON.stringify(here('runtime.js'))));
}
const { sig } = await import(pathToFileURL(join(dir, 'sig.mjs')).href);
const signals = await import(pathToFileURL(signalsFile).href);
await import(pathToFileURL(join(dir, 'solo-stencil.mjs')).href);
await import(pathToFileURL(join(dir, 'solo-tc39.mjs')).href);

const tick = () => new Promise((r) => setTimeout(r, 30));
const text = (el) => (el.shadowRoot ?? el).querySelector('b').textContent;
const mount = async (tag, n) => {
  const els = [];
  for (let i = 0; i < n; i++) {
    const el = document.createElement(tag);
    document.body.append(el);
    els.push(el);
  }
  await tick();
  return els;
};

test('Stencil signal: one part, then promoted by a second, then back to one, then none', async () => {
  sig.s = fake('a');
  const [x] = await mount('solo-stencil', 1);
  assert.equal(sig.s.subs.size, 1);
  sig.s.set('b');
  assert.equal(text(x), 'b', 'one part follows');
  const [y, z] = await mount('solo-stencil', 2);
  assert.equal(sig.s.subs.size, 1, 'still one subscription for three parts');
  assert.deepEqual([x, y, z].map(text), ['b', 'b', 'b']);
  sig.s.set('c');
  assert.deepEqual([x, y, z].map(text), ['c', 'c', 'c']);
  x.remove();
  y.remove();
  sig.s.set('d');
  assert.deepEqual([text(z), text(x), text(y)], ['d', 'c', 'c'], 'one part left follows, removed ones are paused');
  z.remove();
  assert.equal(sig.s.subs.size, 0, 'nothing left subscribed');
  document.body.append(z);
  assert.equal(text(z), 'd');
  sig.s.set('e');
  assert.equal(text(z), 'e', 'and again one part, in a new group');
  const [w] = await mount('solo-stencil', 1);
  y.remove(); // not connected: no effect
  sig.s.set('f');
  assert.deepEqual([z, w].map(text), ['f', 'f']);
  z.remove();
  w.remove();
  assert.equal(sig.s.subs.size, 0);
});

test('Stencil signal: a single part unbinds when given another value, and rebinds', async () => {
  sig.s = fake('a');
  const [x] = await mount('solo-stencil', 1);
  x.mode = false;
  await tick();
  assert.equal(text(x), 'plain');
  assert.equal(sig.s.subs.size, 0, 'unbound: no subscriber');
  sig.s.set('b');
  assert.equal(text(x), 'plain');
  x.mode = true;
  await tick();
  assert.equal(text(x), 'b');
  assert.equal(sig.s.subs.size, 1);
  const [y] = await mount('solo-stencil', 1);
  x.mode = false;
  await tick();
  sig.s.set('c');
  assert.deepEqual([text(x), text(y)], ['plain', 'c'], 'the part left on the signal is the one that follows');
  y.mode = false;
  await tick();
  assert.equal(sig.s.subs.size, 0);
  x.remove();
  y.remove();
});

test('Stencil signal: a part removed from inside its own write, with one or two on the signal', async () => {
  for (const n of [1, 2]) {
    sig.s = fake('a');
    const els = await mount('solo-stencil', n);
    const node = (els[0].shadowRoot ?? els[0]).querySelector('b').firstChild;
    let proto = node;
    while (!Object.getOwnPropertyDescriptor(proto, 'data')) proto = Object.getPrototypeOf(proto);
    const data = Object.getOwnPropertyDescriptor(proto, 'data');
    Object.defineProperty(node, 'data', { configurable: true, get: () => data.get.call(node), set: (v) => { data.set.call(node, v); els[0].remove(); } });
    sig.s.set('b');
    assert.equal(sig.s.subs.size, n === 1 ? 0 : 1);
    if (n === 2) {
      assert.equal(text(els[1]), 'b');
      sig.s.set('c');
      assert.equal(text(els[1]), 'c', 'the survivor is one part again and still follows');
      els[1].remove();
    }
    assert.equal(sig.s.subs.size, 0);
  }
});

const sinks = (s) => signals.Signals.subtle.introspectSinks(s).length;

test('TC39 signal: one part, then promoted by a second, then back to one, then none', async () => {
  sig.t = signals.signal('a');
  const [x] = await mount('solo-tc39', 1);
  assert.equal(text(x), 'a');
  assert.equal(sinks(sig.t), 1);
  sig.t.set('b');
  assert.equal(text(x), 'a', 'applied on a microtask');
  await tick();
  assert.equal(text(x), 'b');
  const [y, z] = await mount('solo-tc39', 2);
  assert.deepEqual([x, y, z].map(text), ['b', 'b', 'b']);
  assert.equal(sinks(sig.t), 1, 'one computed for three parts');
  sig.t.set('c');
  sig.t.set('d');
  await tick();
  assert.deepEqual([x, y, z].map(text), ['d', 'd', 'd']);
  x.remove();
  y.remove();
  sig.t.set('e');
  await tick();
  assert.deepEqual([text(z), text(x), text(y)], ['e', 'd', 'd']);
  assert.equal(sinks(sig.t), 1);
  z.remove();
  assert.equal(sinks(sig.t), 0, 'nothing left watching');
  sig.t.set('f');
  await tick();
  document.body.append(z);
  assert.equal(text(z), 'f');
  sig.t.set('g');
  await tick();
  assert.equal(text(z), 'g', 'a new group follows');
  z.remove();
  assert.equal(sinks(sig.t), 0);
});

test('TC39 signal: a single part unbinds when given another value, and rebinds', async () => {
  sig.t = signals.signal('a');
  const [x] = await mount('solo-tc39', 1);
  x.mode = false;
  await tick();
  assert.equal(text(x), 'plain');
  assert.equal(sinks(sig.t), 0, 'unbound');
  sig.t.set('b');
  await tick();
  assert.equal(text(x), 'plain');
  x.mode = true;
  await tick();
  assert.equal(text(x), 'b');
  const [y] = await mount('solo-tc39', 1);
  x.mode = false;
  await tick();
  sig.t.set('c');
  await tick();
  assert.deepEqual([text(x), text(y)], ['plain', 'c']);
  y.mode = false;
  await tick();
  assert.equal(sinks(sig.t), 0);
  x.remove();
  y.remove();
});

test('TC39 signal: a part removed while the group delivers, and an error in one part, leave the others following', async () => {
  sig.t = signals.signal('a');
  const els = await mount('solo-tc39', 3);
  const orig = (els[0].shadowRoot ?? els[0]).querySelector('b').firstChild;
  let proto = orig;
  while (!Object.getOwnPropertyDescriptor(proto, 'data')) proto = Object.getPrototypeOf(proto);
  const data = Object.getOwnPropertyDescriptor(proto, 'data');
  const errors = [];
  const log = console.error;
  console.error = (e) => errors.push(e);
  try {
    Object.defineProperty(orig, 'data', { configurable: true, get: () => data.get.call(orig), set: () => { throw new Error('boom'); } });
    sig.t.set('b');
    await tick();
  } finally {
    console.error = log;
  }
  assert.equal(errors.length, 1, 'logged once, for that part');
  assert.deepEqual(els.slice(1).map(text), ['b', 'b']);
  els[0].remove();
  els[1].remove();
  sig.t.set('c');
  await tick();
  assert.equal(text(els[2]), 'c', 'one part left follows');
  els[2].remove();
  assert.equal(sinks(sig.t), 0);
});
