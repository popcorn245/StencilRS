// The string renderer's single pass is on by default (runtime-string.js). Its guarantees:
// - the HTML is the general renderer's, byte for byte;
// - a page goes to the single pass only after the general renderer rendered it once and met nothing the single pass does
//   not model, so a component the single pass cannot write never has its `render()` run twice for it;
// - if a later render meets such a thing after all (a value of another type), the general renderer renders the page again
//   and that component is not tried in a single pass again: its `render()` runs twice that once;
// - `singlePass: false` and `STENCILRS_SINGLE_PASS=0` turn it off.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { pathToFileURL } from 'node:url';

import { transpile } from '../index.js';
import { createStringRenderer } from '../runtime-string.js';

const STRING_URL = new URL('../runtime-string.js', import.meta.url).href;

// `ssrRender` is the compiled `static __ssr` of the Vite plugin's string variant: on for spd-leaf, off for the others, whose
// `render()` the single pass calls on an instance.
const FIXTURES = {
  'spd-leaf': [
    true,
    `import { Component, Prop, h } from '@stencil/core';
@Component({ tag: 'spd-leaf', encapsulation: { type: 'scoped' } })
export class SpdLeaf {
  @Prop() label = 'x';
  render() { return <b>{this.label}</b>; }
}`,
  ],
  'spd-count': [
    false,
    `import { Component, Prop, h } from '@stencil/core';
const g: any = globalThis;
@Component({ tag: 'spd-count', encapsulation: { type: 'scoped' } })
export class SpdCount {
  @Prop() label = 'c';
  render() {
    g.__spdCalls.count++;
    return <p>{g.__spdObj ? { toString: () => 'O' } : this.label}</p>;
  }
}`,
  ],
  'spd-parent': [
    false,
    `import { Component, h } from '@stencil/core';
const g: any = globalThis;
@Component({ tag: 'spd-parent', encapsulation: { type: 'scoped' } })
export class SpdParent {
  render() {
    g.__spdCalls.parent++;
    return <div><spd-hooked></spd-hooked></div>;
  }
}`,
  ],
  'spd-hooked': [
    false,
    `import { Component, State, h } from '@stencil/core';
@Component({ tag: 'spd-hooked', encapsulation: { type: 'scoped' } })
export class SpdHooked {
  @State() n = 0;
  componentWillLoad() { this.n = 1; }
  render() { return <i>{this.n}</i>; }
}`,
  ],
};

let dir;
let leafCalls = 0;
before(async () => {
  globalThis.__spdCalls = { count: 0, parent: 0 };
  globalThis.__spdObj = false;
  dir = mkdtempSync(join(tmpdir(), 'rs-spd-'));
  for (const [tag, [ssrRender, src]] of Object.entries(FIXTURES)) {
    const res = transpile(src, { file: `${tag}.tsx`, componentExport: 'stencilrs', jsx: 'classic', ssrRender });
    assert.deepEqual(res.diagnostics, []);
    const file = join(dir, `${tag}.mjs`);
    writeFileSync(file, res.code.replaceAll('"@popcorn245/stencilrs/runtime"', JSON.stringify(STRING_URL)));
    const m = await import(pathToFileURL(file).href);
    if (tag === 'spd-leaf') {
      assert.equal(typeof m.SpdLeaf.__ssr, 'function');
      const orig = m.SpdLeaf.__ssr;
      m.SpdLeaf.__ssr = function (...args) {
        leafCalls++;
        return orig.apply(this, args);
      };
    }
  }
});
after(() => {
  rmSync(dir, { recursive: true, force: true });
  delete globalThis.__spdCalls;
  delete globalThis.__spdObj;
});

const noop = () => Promise.resolve();

test('on by default: the second render of a page is the single pass, and the HTML is the general renderer\'s', async () => {
  const on = await createStringRenderer(noop, { lazyDefine: null });
  const off = await createStringRenderer(noop, { lazyDefine: null, singlePass: false });
  for (const page of ['<spd-leaf label="a"></spd-leaf>', '\n  <spd-leaf label="b"></spd-leaf>\n  <!-- c --> & d\n']) {
    for (const compactIds of [false, 'lists', true]) {
      const expected = await off(page, { compactIds });
      const start = leafCalls;
      assert.equal(await on(page, { compactIds }), expected);
      assert.equal(await on(page, { compactIds }), expected);
      assert.equal(on.sync(page, { compactIds }), expected);
      assert.ok(leafCalls > start, `the single pass wrote ${JSON.stringify(page)}`);
    }
  }
});

test('singlePass: false and STENCILRS_SINGLE_PASS=0 turn it off', async () => {
  const off = await createStringRenderer(noop, { lazyDefine: null, singlePass: false });
  const prev = process.env.STENCILRS_SINGLE_PASS;
  process.env.STENCILRS_SINGLE_PASS = '0';
  let envOff;
  try {
    envOff = await createStringRenderer(noop, { lazyDefine: null });
  } finally {
    if (prev === undefined) delete process.env.STENCILRS_SINGLE_PASS;
    else process.env.STENCILRS_SINGLE_PASS = prev;
  }
  const start = leafCalls;
  for (let i = 0; i < 3; i++) {
    await off('<spd-leaf label="off"></spd-leaf>');
    await envOff('<spd-leaf label="env"></spd-leaf>');
  }
  assert.equal(leafCalls, start);
  // A per-render option still wins (from the page's second render with it on).
  await envOff('<spd-leaf label="env"></spd-leaf>', { singlePass: true });
  await envOff('<spd-leaf label="env"></spd-leaf>', { singlePass: true });
  assert.ok(leafCalls > start);
});

test('a component the single pass cannot write never has render() run twice for it', async () => {
  const on = await createStringRenderer(noop, { lazyDefine: null });
  const off = await createStringRenderer(noop, { lazyDefine: null, singlePass: false });
  const page = '<spd-parent></spd-parent>';
  const expected = await off(page);
  const calls = globalThis.__spdCalls;
  const start = calls.parent;
  for (let i = 0; i < 4; i++) assert.equal(await on(page), expected);
  assert.equal(calls.parent - start, 4, 'one render() per page render');
});

test('a value met only later: the page is rendered again that once, then the component stays with the general renderer', async () => {
  const on = await createStringRenderer(noop, { lazyDefine: null });
  const off = await createStringRenderer(noop, { lazyDefine: null, singlePass: false });
  const page = '<div><spd-count label="z"></spd-count></div>';
  const calls = globalThis.__spdCalls;
  const step = async (n) => {
    const expected = await off(page);
    const start = calls.count;
    assert.equal(await on(page), expected);
    return assert.equal(calls.count - start - 1, n);
  };
  await step(0); // the general renderer's first render of the page
  await step(0); // the single pass, one render()
  globalThis.__spdObj = true;
  try {
    await step(1); // the single pass meets the object, the general renderer renders the page again
    await step(0); // spd-count is not tried again
  } finally {
    globalThis.__spdObj = false;
  }
  await step(0);
});
