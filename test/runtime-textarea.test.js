// `<textarea>{value}</textarea>` (and `<title>`, `<style>`) on the stencilrs runtime: compiled to a text part of the
// element itself (no comment marker fits in a raw-text/RCDATA element), on the client, in server markup and on hydration.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';

import { transpile } from '../index.js';
import { createRenderer } from '../runtime-server.js';
import { chromium, skipReason } from './browser-engine.mjs';
import { settle } from './settle.mjs';

const RUNTIME = pathToFileURL(new URL('../runtime.js', import.meta.url).pathname).href;
const SRC = `import { Component, Prop, State, h } from '@stencil/core';
@Component({ tag: 'ta-demo', encapsulation: { type: 'scoped' } })
export class TaDemo {
  @Prop({ mutable: true }) value = 'a <b> & "c"';
  @State() n = 0;
  render() {
    return <div>
      <textarea class="t" onInput={(e) => (this.value = e.target.value)}>{this.value}</textarea>
      <textarea class="m">x {this.value} y</textarea>
      <textarea class="e">{null}</textarea>
      <title>{this.value}</title>
      <button onClick={() => this.n++}>{this.n}</button>
    </div>;
  }
}`;
const compile = (src, runtime = RUNTIME) => {
  const { code, diagnostics } = transpile(src, { file: 'ta-demo.tsx', componentExport: 'stencilrs' });
  const errors = diagnostics.filter((d) => d.level === 'error');
  if (errors.length) throw new Error(errors.map((d) => d.message).join('\n'));
  return code.replaceAll('"@popcorn245/stencilrs/runtime"', JSON.stringify(runtime));
};

test('compiler: an expression in <textarea>/<title>/<style> is a text part of the element; <script> stays an error', () => {
  const code = compile(SRC);
  assert.match(code, /<textarea class=\\"t\\" rs><\/textarea>/);
  assert.match(code, /\[0, 8\]/);
  assert.doesNotMatch(code, /<textarea[^>]*><!--rs-->/);
  assert.match(compile(SRC.replace('<title>{this.value}</title>', '<style>{this.value}</style>')), /<style rs><\/style>/);
  assert.throws(() => compile(SRC.replace('<title>{this.value}</title>', '<script>{this.value}</script>')), /expressions inside <script>/);
  assert.throws(() => compile(SRC.replace('<title>{this.value}</title>', '<textarea><b /></textarea>')), /can only hold text and expressions/);
});

const dir = mkdtempSync(join(tmpdir(), 'rs-ta-'));
const file = join(dir, 'ta-demo.mjs');
writeFileSync(file, compile(SRC));
const render = await createRenderer(() => import(pathToFileURL(file).href));
const strip = (h) => h.replace(/<!--\^[^>]*-->/g, '').replace(/ r:[nes](="[^"]*")?/g, '');

test('server: the text is escaped inside the textarea, with no marker comment in it', async () => {
  const html = await render('<ta-demo></ta-demo>', { lazyDefine: null, resumable: false });
  assert.match(html, /<textarea class="t" r:n="\d+" r:e="input">a &lt;b&gt; &amp; "c"<\/textarea>/);
  assert.match(html, /<textarea class="m" r:n="\d+">x a &lt;b&gt; &amp; "c" y<\/textarea>/);
  assert.match(html, /<textarea class="e" r:n="\d+"><\/textarea>/);
  assert.doesNotMatch(html, /<textarea[^>]*>[^<]*<!--/);
  // A leading newline is kept (the parser drops the first one).
  const nl = await render('<ta-demo value="\nhi"></ta-demo>', { lazyDefine: null, resumable: false });
  assert.match(nl, /<textarea class="t"[^>]*>\n\nhi<\/textarea>/);
});

const skip = { skip: !chromium && (skipReason || 'Chromium only') };

async function open(body, { mode }) {
  const browser = await chromium.launch();
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const files = { '/runtime.js': readFileSync(new URL('../runtime.js', import.meta.url), 'utf8'), '/runtime-hydrate.js': readFileSync(new URL('../runtime-hydrate.js', import.meta.url), 'utf8'), '/ta-demo.js': compile(SRC, '/runtime.js') };
  await page.route('http://rs.test/**', (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/') return route.fulfill({ contentType: 'text/html', body: `<!doctype html><html><head></head><body>${body}</body></html>` });
    return route.fulfill({ contentType: 'text/javascript', body: files[path] ?? '' });
  });
  await page.goto('http://rs.test/');
  if (mode === 'hydrate') await page.evaluate(() => { window.before = [...document.querySelectorAll('textarea')]; });
  await page.evaluate(() => import('/ta-demo.js'));
  await settle(page);
  await page.evaluate(() => document.querySelector('ta-demo').componentOnReady());
  return { browser, page, errors };
}

const state = (page) =>
  page.evaluate(() => {
    const [t, m, e] = document.querySelectorAll('textarea');
    return {
      n: document.querySelectorAll('textarea').length,
      t: [t.value, t.defaultValue, t.childNodes.length],
      m: [m.value, m.childNodes.length],
      e: [e.value, e.childNodes.length],
      title: document.querySelector('ta-demo title').textContent,
    };
  });

test('client: shows the text; a re-render after typing changes defaultValue, not what is shown', skip, async () => {
  const { browser, page, errors } = await open('<ta-demo></ta-demo>', { mode: 'client' });
  try {
    assert.deepEqual(await state(page), { n: 3, t: ['a <b> & "c"', 'a <b> & "c"', 1], m: ['x a <b> & "c" y', 1], e: ['', 0], title: 'a <b> & "c"' });
    // The user types: `value` follows through onInput, the same text is rendered back.
    await page.fill('textarea.t', 'typed');
    await page.evaluate(() => new Promise((r) => setTimeout(r, 20)));
    assert.deepEqual((await state(page)).t, ['typed', 'typed', 1]);
    // Now the prop changes from outside while the textarea is dirty: the text node (defaultValue) follows, the dirty value stays.
    await page.evaluate(() => (document.querySelector('ta-demo').value = 'later'));
    await page.evaluate(() => new Promise((r) => setTimeout(r, 20)));
    const s = await state(page);
    assert.deepEqual(s.t, ['typed', 'later', 1]); // as Stencil: the text node (defaultValue) follows, the dirty value stays
    assert.equal(s.m[0], 'x later y');
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});

test('client: a dirty textarea keeps what the user typed when the rendered text changes (Stencil semantics)', skip, async () => {
  const src = SRC.replace(' onInput={(e) => (this.value = e.target.value)}', '');
  const code = compile(src, '/runtime.js');
  const browser = await chromium.launch();
  const page = await browser.newPage();
  await page.route('http://rs.test/**', (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/') return route.fulfill({ contentType: 'text/html', body: '<!doctype html><ta-demo></ta-demo>' });
    return route.fulfill({ contentType: 'text/javascript', body: path === '/runtime.js' ? readFileSync(new URL('../runtime.js', import.meta.url), 'utf8') : code });
  });
  await page.goto('http://rs.test/');
  await page.evaluate(() => import('/ta-demo.js'));
  await settle(page);
  await page.evaluate(() => document.querySelector('ta-demo').componentOnReady());
  const q = (v) => page.evaluate((x) => {
    const el = document.querySelector('ta-demo');
    if (x !== undefined) el.value = x;
    return el.componentOnReady().then(() => new Promise((r) => setTimeout(r, 20))).then(() => {
      const t = document.querySelector('textarea.t');
      return [t.value, t.defaultValue, t.childNodes.length];
    });
  }, v);
  assert.deepEqual(await q('one'), ['one', 'one', 1]); // not dirty: shows the new text
  await page.fill('textarea.t', 'typed');
  assert.deepEqual(await q('two'), ['typed', 'two', 1]); // dirty: the user's text stays
  await browser.close();
});

test('hydrate: the server textarea is kept, its text adopted once, and typing then re-rendering works', skip, async () => {
  const html = await render('<ta-demo></ta-demo>', { lazyDefine: null, resumable: false });
  const { browser, page, errors } = await open(html, { mode: 'hydrate' });
  try {
    const kept = await page.evaluate(() => [...document.querySelectorAll('textarea')].every((t, i) => t === window.before[i]));
    assert.ok(kept);
    assert.deepEqual(await state(page), { n: 3, t: ['a <b> & "c"', 'a <b> & "c"', 1], m: ['x a <b> & "c" y', 1], e: ['', 0], title: 'a <b> & "c"' });
    assert.equal(await page.evaluate(() => document.querySelectorAll('[r\\:n],[r\\:e]').length), 0);
    await page.fill('textarea.t', 'typed');
    await page.click('button');
    await page.evaluate(() => new Promise((r) => setTimeout(r, 20)));
    assert.deepEqual((await state(page)).t, ['typed', 'typed', 1]);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});
