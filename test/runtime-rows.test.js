// Lists of single-root templates (rows) hold no boundary nodes of their own, and a hole that is its element's only child is cloned as a
// text node (runtime.js `RowPart`, `prepare`). Both change form when a value of another kind arrives: a row whose item becomes another
// template, a fragment, text or nothing; a text hole that gets a template, nothing, and text again. The DOM must be what it would be
// otherwise, in order, through keyed moves, removals, clears and appends.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { transpile } from '../index.js';
import { chromium, skipReason } from './browser-engine.mjs';

const compile = (src, file) => {
  const { code, diagnostics } = transpile(src, { file, componentExport: 'stencilrs' });
  const errors = diagnostics.filter((d) => d.level === 'error');
  if (errors.length) throw new Error(errors.map((d) => d.message).join('\n'));
  return code.replaceAll('"@popcorn245/stencilrs/runtime"', '"/runtime.js"');
};

const SRC = `import { Component, State, Method, h } from '@stencil/core';
type Item = { id: number; kind: string; text: string };
@Component({ tag: 'rows-el', encapsulation: { type: 'shadow' } })
export class RowsEl {
  @State() items: Item[] = [];
  @State() v: any = 'a';
  @Method() async set(items: Item[]) { this.items = items; }
  @Method() async hole(kind: string) {
    this.v = kind === 'tmpl' ? <span class="t">tmpl</span> : kind === 'none' ? null : kind === 'num' ? 5 : kind === 'list' ? [<i>1</i>, <i>2</i>] : kind;
  }
  render() {
    return (
      <div>
        <p>{this.v}</p>
        <ul>
          {this.items.map((it) =>
            it.kind === 'row' ? <li key={it.id} class="r">{it.text}</li>
            : it.kind === 'alt' ? <li key={it.id} class="alt"><b>{it.text}</b></li>
            : it.kind === 'two' ? <><li class="two">{it.text}</li><li class="two">{it.text}</li></>
            : it.kind === 'text' ? it.text
            : null,
          )}
        </ul>
      </div>
    );
  }
}`;

const skip = { skip: !chromium && (skipReason || 'Chromium only') };

test('rows and text holes change form and keep the DOM in order', skip, async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    const files = { '/runtime.js': readFileSync(new URL('../runtime.js', import.meta.url), 'utf8'), '/runtime-hydrate.js': readFileSync(new URL('../runtime-hydrate.js', import.meta.url), 'utf8'), '/rows.js': compile(SRC, 'rows-el.tsx') };
    await page.route('http://rs.test/**', (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/') return route.fulfill({ contentType: 'text/html', body: '<!doctype html><body><rows-el></rows-el></body>' });
      return route.fulfill({ contentType: 'text/javascript', body: files[path] ?? '' });
    });
    await page.goto('http://rs.test/');
    const r = await page.evaluate(async () => {
      await import('/rows.js');
      const el = document.querySelector('rows-el');
      await el.componentOnReady();
      const tick = () => new Promise((res) => setTimeout(res, 0));
      const root = el.shadowRoot;
      // What is shown: element children as tag.class:text, and text nodes with content as "text"; empty text nodes and comments are boundaries.
      const shown = (n) => [...n.childNodes].filter((c) => c.nodeType === 1 || (c.nodeType === 3 && c.data !== '')).map((c) => (c.nodeType === 3 ? c.data : `${c.localName}${c.className ? '.' + c.className : ''}:${c.textContent}`)).join(' | ');
      const out = [];
      const step = async (items) => {
        await el.set(items.map(([id, kind, text]) => ({ id, kind, text })));
        await tick();
        out.push(shown(root.querySelector('ul')));
      };
      await step([[1, 'row', 'a'], [2, 'row', 'b'], [3, 'row', 'c'], [4, 'row', 'd']]);
      await step([[1, 'row', 'a'], [3, 'row', 'c'], [2, 'row', 'b'], [4, 'row', 'd']]); // move
      await step([[1, 'row', 'a'], [3, 'alt', 'C'], [2, 'row', 'b'], [4, 'row', 'd']]); // another template, same key
      await step([[1, 'row', 'a'], [3, 'two', 'x'], [2, 'text', 'T'], [4, 'none', '']]); // fragment, text, nothing
      await step([[4, 'row', 'd'], [3, 'row', 'c'], [2, 'row', 'b'], [1, 'row', 'a']]); // back to rows, reversed
      await step([[4, 'row', 'd'], [1, 'row', 'a']]); // removals
      await step([[4, 'row', 'd'], [1, 'row', 'a'], [5, 'row', 'e'], [6, 'two', 'f']]); // append
      await step([[6, 'two', 'f'], [1, 'row', 'a'], [5, 'row', 'e'], [4, 'row', 'd']]); // swap the ends (a fragment and a row)
      await step([[6, 'two', 'f'], [5, 'row', 'e'], [1, 'row', 'A'], [4, 'row', 'd']]); // swap neighbours, one changed
      await step([[8, 'row', 'h'], [9, 'two', 'i'], [10, 'row', 'j']]); // every entry replaced
      await step([]); // clear
      await step([[7, 'row', 'g']]);
      const holes = [];
      for (const kind of ['b', 'num', 'tmpl', 'none', 'list', 'c', 'none', 'd']) {
        await el.hole(kind);
        await tick();
        holes.push(shown(root.querySelector('p')));
      }
      return { out, holes, first: shown(root.querySelector('p')) };
    });
    assert.deepEqual(errors, []);
    assert.deepEqual(r.out, [
      'li.r:a | li.r:b | li.r:c | li.r:d',
      'li.r:a | li.r:c | li.r:b | li.r:d',
      'li.r:a | li.alt:C | li.r:b | li.r:d',
      'li.r:a | li.two:x | li.two:x | T',
      'li.r:d | li.r:c | li.r:b | li.r:a',
      'li.r:d | li.r:a',
      'li.r:d | li.r:a | li.r:e | li.two:f | li.two:f',
      'li.two:f | li.two:f | li.r:a | li.r:e | li.r:d',
      'li.two:f | li.two:f | li.r:e | li.r:A | li.r:d',
      'li.r:h | li.two:i | li.two:i | li.r:j',
      '',
      'li.r:g',
    ]);
    assert.deepEqual(r.holes, ['b', '5', 'span.t:tmpl', '', 'i:1 | i:2', 'c', '', 'd']);
  } finally {
    await browser.close();
  }
});

test('a hole that ends up empty beside innerHTML, and a class whose base has a `__slot` getter', skip, async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => m.type() === 'error' && !m.text().includes('404') && errors.push(m.text()));
    const files = {
      '/runtime.js': readFileSync(new URL('../runtime.js', import.meta.url), 'utf8'),
      '/runtime-hydrate.js': readFileSync(new URL('../runtime-hydrate.js', import.meta.url), 'utf8'),
      '/inner.js': compile(`import { Component, State, Method, h } from '@stencil/core';
@Component({ tag: 'inner-el', encapsulation: { type: 'shadow' } })
export class InnerEl {
  @State() html = '<b>1</b>';
  @Method() async put(v: string) { this.html = v; }
  render() { return <div><span innerHTML={this.html}>{undefined}</span><i>after</i></div>; }
}`, 'inner-el.tsx'),
      // What the compiler writes for a base class (or mixin) and a component without a slot (`flags` 8).
      '/based.js': `import { Base, define, t, template } from '/runtime.js';
const T = template('<p>ok</p>');
class Slotty extends Base { static get __slot() { return true; } }
define(class extends Slotty { render() { return t(T, []); } }, { tag: 'based-el', flags: 8 });`,
    };
    await page.route('http://rs.test/**', (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/') return route.fulfill({ contentType: 'text/html', body: '<!doctype html><body><inner-el></inner-el><based-el></based-el></body>' });
      return route.fulfill({ contentType: 'text/javascript', body: files[path] ?? '' });
    });
    await page.goto('http://rs.test/');
    const r = await page.evaluate(async () => {
      await import('/inner.js');
      await import('/based.js');
      const [a, b] = [document.querySelector('inner-el'), document.querySelector('based-el')];
      await Promise.all([a.componentOnReady(), b.componentOnReady()]);
      const first = a.shadowRoot.textContent;
      await a.put('<b>2</b>');
      await new Promise((res) => setTimeout(res, 0));
      return [first, a.shadowRoot.textContent, b.textContent];
    });
    assert.deepEqual(errors, []);
    assert.deepEqual(r, ['1after', '2after', 'ok']);
  } finally {
    await browser.close();
  }
});
