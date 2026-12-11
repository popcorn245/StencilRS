// Runtime hot paths tuned for Ionic's interactions (issue #267) keep their behaviour: class maps (one name, several names, tabs and
// newlines), one adopted sheet per component and mode, and properties set before the upgrade.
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

const CLS = `import { Component, Prop, State, Method, h } from '@stencil/core';
@Component({ tag: 'cls-el', encapsulation: { type: 'shadow' }, styles: ':host { display: block } .a { color: red }' })
export class ClsEl {
  @Prop() word = 'one';
  @Prop({ mutable: true }) on = false;
  @State() n = 0;
  @Method() async bump() { this.n++; }
  render() {
    return h('div', { class: { solo: true, 'two names': this.on, 'tab\\tsep': this.on, 'new\\nline': this.n > 0, off: !this.on, [this.word]: true, '': true } },
      h('span', { class: this.on ? 'x  y' : 'z' }), <i class={{ 'm n': this.on, k: true }}></i>);
  }
}`;
const SC = `import { Component, State, Method, h } from '@stencil/core';
@Component({ tag: 'sc2-el', encapsulation: { type: 'scoped' }, styles: ':host { display: block }' })
export class Sc2El {
  @State() n = 0;
  @Method() async bump() { this.n++; }
  render() { return h('p', { class: { n: this.n > 0 } }, 'v' + this.n); }
}`;

const skip = { skip: !chromium && (skipReason || 'Chromium only') };

test('client: class maps, shared adopted sheet, properties set before the upgrade', skip, async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    const files = { '/runtime.js': readFileSync(new URL('../runtime.js', import.meta.url), 'utf8'), '/runtime-hydrate.js': readFileSync(new URL('../runtime-hydrate.js', import.meta.url), 'utf8'), '/cls.js': compile(CLS, 'cls-el.tsx'), '/sc.js': compile(SC, 'sc2-el.tsx') };
    await page.route('http://rs.test/**', (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/') return route.fulfill({ contentType: 'text/html', body: '<!doctype html><body><cls-el id="a"></cls-el><cls-el id="b"></cls-el><sc2-el id="s"></sc2-el></body>' });
      return route.fulfill({ contentType: 'text/javascript', body: files[path] ?? '' });
    });
    await page.goto('http://rs.test/');
    // set before the tags are defined: these own properties must still reach the component
    await page.evaluate(() => { document.getElementById('a').word = 'early'; document.getElementById('b').on = true; });
    await page.evaluate(async () => { await import('/cls.js'); await import('/sc.js'); });
    const r = await page.evaluate(async () => {
      const a = document.getElementById('a'), b = document.getElementById('b'), s = document.getElementById('s');
      await Promise.all([a, b, s].map((e) => e.componentOnReady()));
      const cls = (el) => [...el.shadowRoot.querySelector('div').classList].sort();
      const out = { aFirst: cls(a), bFirst: cls(b), bSpan: b.shadowRoot.querySelector('span').className, bI: b.shadowRoot.querySelector('i').className, aSpan: a.shadowRoot.querySelector('span').className };
      await a.bump();
      a.on = true;
      await new Promise((r) => setTimeout(r, 20));
      out.aAfter = cls(a);
      a.on = false;
      await new Promise((r) => setTimeout(r, 20));
      out.aBack = cls(a);
      out.sheets = [a, b].map((e) => e.shadowRoot.adoptedStyleSheets.length);
      out.sameSheet = a.shadowRoot.adoptedStyleSheets[0] === b.shadowRoot.adoptedStyleSheets[0];
      out.sheetRules = a.shadowRoot.adoptedStyleSheets[0].cssRules.length;
      await s.bump();
      await s.bump();
      await new Promise((r) => setTimeout(r, 20));
      const p = s.querySelector('p');
      out.p = [p.textContent, [...p.classList].sort()];
      return out;
    });
    assert.deepEqual(errors, []);
    assert.deepEqual(r.aFirst, ['early', 'off', 'solo']);
    assert.deepEqual(r.bFirst, ['names', 'one', 'sep', 'solo', 'tab', 'two']);
    assert.equal(r.aSpan, 'z');
    assert.equal(r.bSpan, 'x y');
    assert.deepEqual(r.bI.split(' ').sort(), ['k', 'm', 'n']);
    assert.deepEqual(r.aAfter, ['early', 'line', 'names', 'new', 'sep', 'solo', 'tab', 'two']);
    assert.deepEqual(r.aBack, ['early', 'line', 'new', 'off', 'solo']);
    assert.deepEqual(r.sheets, [1, 1]);
    assert.equal(r.sameSheet, true);
    assert.equal(r.sheetRules, 2);
    assert.equal(r.p[0], 'v2');
    assert.ok(r.p[1].includes('n'), r.p[1].join(' '));
  } finally {
    await browser.close();
  }
});
