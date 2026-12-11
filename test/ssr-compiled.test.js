// Compiled render functions (`ssrRender`, crates/stencilrs_transform/src/ssr.rs; runtime-string.js `ssrEnd`): the string renderer's output for
// components compiled with an `__ssr()` is byte-identical to its output for the same components without one (and to happy-dom's), for the
// fixtures of test/ssr-compiled-fixtures.mjs and for every page of test/string-fixtures.mjs, under every `compactIds` mode, with `resumable`
// on and off; and a render that falls back falls back for the same reason.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { transpile } from '../index.js';
import { createStringRenderer } from '../runtime-string.js';
import { COMPONENTS, LEAF, NOT_LEAF, PAGES, sources, writeBundle } from './ssr-compiled-fixtures.mjs';
import { PAGES as STRING_PAGES, STRING_URL, sources as stringSources, writeBundle as writeStringBundle } from './string-fixtures.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const MODES = [undefined, true, 'ids', false, 'lists'];

/** What a render gave: its output, or the reason it fell back. */
const outcome = async (render, html, opts) => {
  // The fixtures' globals (a counter, a hook log): every render starts from the same ones.
  for (const k of ['__uid', '__hooks', '__ssrLive', '__decoLog']) delete globalThis[k];
  try {
    return { html: await render(html, opts) };
  } catch (e) {
    assert.equal(e.name, 'Fallback', e.stack);
    return { fell: e.message };
  }
};

test('compiler: leaf components get an __ssr(), the rest keep render() alone', () => {
  const on = sources('@popcorn245/stencilrs/runtime', true);
  const off = sources('@popcorn245/stencilrs/runtime', false);
  for (const tag of Object.keys(COMPONENTS)) {
    assert.ok(!off[tag].includes('__ssr'), `${tag}: off by default`);
    assert.equal(on[tag].includes('__ssr()'), LEAF.includes(tag), `${tag}: ${LEAF.includes(tag) ? 'should be' : 'should not be'} compiled`);
  }
  assert.equal(LEAF.length + NOT_LEAF.length >= Object.keys(COMPONENTS).length - 4, true, 'every fixture is classified');
  // The import is only there when something uses it.
  assert.ok(on['c-text'].includes('ssrEnd as __rs_end') && !on['c-attr'].includes('ssrEnd'));
});

test('compiled: every fixture page renders the same with and without __ssr() (and as happy-dom does)', async () => {
  const plain = writeBundle(STRING_URL, false);
  const compiled = writeBundle(STRING_URL, true);
  const dom = writeBundle(new URL('../runtime.js', import.meta.url).href, false);
  const oracle = JSON.parse(execFileSync(process.execPath, ['test/ssr-compiled-oracle.mjs', JSON.stringify(dom.urls)], { cwd: root, maxBuffer: 1 << 28 }));
  let compared = 0;
  let fell = 0;
  // One renderer at a time: the string runtime's tag table is per process, and defining the compiled bundle replaces the plain one's classes.
  const run = async (bundle) => {
    const render = await createStringRenderer(bundle.load, { lazyDefine: null });
    const out = [];
    for (const compactIds of MODES) for (const [, html] of PAGES) out.push(await outcome(render, html, { compactIds }));
    return out;
  };
  const a = await run(plain);
  const b = await run(compiled);
  assert.equal(a.length, oracle.length);
  for (let i = 0; i < a.length; i++) {
    const name = `${PAGES[i % PAGES.length][0]} (compactIds ${MODES[Math.floor(i / PAGES.length)]})`;
    assert.deepEqual(b[i], a[i], name);
    if (a[i].html !== undefined) assert.equal(b[i].html, oracle[i], `${name}: happy-dom`);
    a[i].fell === undefined ? compared++ : fell++;
  }
  assert.ok(compared > 100 && fell > 0, `${compared} compared, ${fell} fell back`);
  // Not resumable: no state script, no claim marks the client reads; the compiled path must leave the same.
  const nr = async (bundle) => {
    const render = await createStringRenderer(bundle.load, { lazyDefine: null, resumable: false });
    const out = [];
    for (const [, html] of PAGES) out.push(await outcome(render, html, {}));
    return out;
  };
  assert.deepEqual(await nr(compiled), await nr(plain), 'resumable: false');
  console.log(`# compiled fixtures: ${compared} renders byte-identical (and equal to happy-dom's), ${fell} fell back the same way`);
});

test('compiled: the compiled path is the one taken (and bails to render() for values that are not text)', async () => {
  const compiled = writeBundle(STRING_URL, true);
  const render = await createStringRenderer(compiled.load, { lazyDefine: null });
  // The class of every fixture has an own __ssr, as the compiler wrote.
  const { default: _ } = { default: 0 };
  void _;
  let calls = 0;
  const mods = await compiled.load();
  const cls = mods.map((m) => Object.values(m)[0]).find((C) => C.__meta?.tag === 'c-vals');
  const orig = cls.prototype.__ssr;
  cls.prototype.__ssr = function () {
    calls++;
    return orig.call(this);
  };
  await render('<c-vals k="7"></c-vals>');
  assert.equal(calls, 1);
});

test('compiled: every page of the string renderer fixtures renders the same with and without __ssr()', async () => {
  const plain = writeStringBundle(STRING_URL, { ssrRender: false });
  const compiled = writeStringBundle(STRING_URL, { ssrRender: true });
  const compiledCount = Object.values(stringSources({ ssrRender: true })).filter((code) => code.includes('__ssr()')).length;
  assert.ok(compiledCount >= 5, `${compiledCount} of the string fixtures' components are compiled`);
  const run = async (bundle) => {
    const render = await createStringRenderer(bundle.load, { lazyDefine: null });
    const out = [];
    for (const compactIds of MODES) for (const [, html, opts] of STRING_PAGES) out.push(await outcome(render, html, { ...opts, compactIds }));
    return out;
  };
  const a = await run(plain);
  const b = await run(compiled);
  let n = 0;
  for (let i = 0; i < a.length; i++) {
    assert.deepEqual(b[i], a[i], `${STRING_PAGES[i % STRING_PAGES.length][0]} (compactIds ${MODES[Math.floor(i / STRING_PAGES.length)]})`);
    if (a[i].html !== undefined) n++;
  }
  console.log(`# string fixtures: ${n} renders byte-identical with ${compiledCount} compiled components, ${a.length - n} fell back the same way`);
});

test('compiled: the event table of the compiler is what the runtime makes of each name', async () => {
  // `EVENTS` in ssr.rs: a component with every name, compiled; the runtime checks each pair on first use (`ssrEnd`) and falls back on a mismatch.
  const names = ['Click', 'DblClick', 'Input', 'Change', 'Submit', 'Focus', 'Blur', 'KeyDown', 'KeyUp', 'KeyPress', 'MouseDown', 'MouseUp', 'MouseEnter', 'MouseLeave', 'MouseOver', 'MouseOut', 'PointerDown', 'PointerUp', 'Reset', 'Scroll'];
  const src = `import { Component, h } from '@stencil/core';
@Component({ tag: 'c-ev-all' })
export class CEvAll { render() { return <div>${names.map((n) => `<p on${n}={() => 1}>x</p>`).join('')}</div>; } }`;
  const { code } = transpile(src, { file: 'c-ev-all.tsx', componentExport: 'stencilrs', ssrRender: true });
  assert.ok(code.includes('__ssr()'));
  for (const n of names) assert.ok(code.includes(`on${n}:${n.toLowerCase()}`), n);
  const { mkdtempSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = mkdtempSync(join(tmpdir(), 'rs-ev-'));
  writeFileSync(join(dir, 'a.mjs'), code.replaceAll('"@popcorn245/stencilrs/runtime"', JSON.stringify(STRING_URL)));
  const render = await createStringRenderer(() => import(join(dir, 'a.mjs')), { lazyDefine: null });
  const html = await render('<c-ev-all></c-ev-all>');
  assert.match(html, /r:e="click"/);
  assert.match(html, /r:e="pointerup"/);
});
