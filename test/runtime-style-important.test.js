// `style={{ color: 'red !important' }}` on the stencilrs runtime (Stencil rc.20+, stenciljs/core#7091): the flag is
// stripped and the value set with priority 'important', so it wins over an `!important` stylesheet rule.
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';

import { transpile } from '../index.js';
import { chromium, skipReason } from './browser-engine.mjs';

const SRC = `import { Component, Prop, h } from '@stencil/core';
@Component({ tag: 'st-imp', encapsulation: { type: 'none' } })
export class StImp {
  @Prop() s: any = {};
  render() { return <div class="t" style={this.s}>x</div>; }
}`;
const { code, diagnostics } = transpile(SRC, { file: 'st-imp.tsx', componentExport: 'stencilrs' });
assert.deepEqual(diagnostics.filter((d) => d.level === 'error'), []);

test('style objects: !important is applied with priority, toggles back, and is removed with the key', { skip: !chromium && (skipReason || 'Chromium only') }, async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    const files = { '/runtime.js': readFileSync(new URL('../runtime.js', import.meta.url), 'utf8'), '/runtime-hydrate.js': readFileSync(new URL('../runtime-hydrate.js', import.meta.url), 'utf8'), '/c.js': code.replaceAll('"@popcorn245/stencilrs/runtime"', '"/runtime.js"') };
    await page.route('http://rs.test/**', (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/') return route.fulfill({ contentType: 'text/html', body: '<!doctype html><style>.t{color:blue!important;float:right!important;-webkit-transform:none!important;padding-left:1px!important}</style><st-imp></st-imp>' });
      return route.fulfill({ contentType: 'text/javascript', body: files[path] ?? '' });
    });
    await page.goto('http://rs.test/');
    await page.evaluate(() => import('/c.js'));
    await page.evaluate(() => document.querySelector('st-imp').componentOnReady());
    const set = async (s) => {
      await page.evaluate((s) => (document.querySelector('st-imp').s = s), s);
      await page.evaluate(() => new Promise((r) => setTimeout(r, 30)));
      return page.evaluate(() => {
        const t = document.querySelector('.t'), cs = getComputedStyle(t);
        return { color: cs.color, float: cs.float, inline: t.getAttribute('style') || '', prio: t.style.getPropertyPriority('color'), cssFloat: t.style.getPropertyPriority('float'), wk: t.style.getPropertyPriority('transform'), pl: t.style.getPropertyPriority('padding-left') };
      });
    };
    // important: beats the stylesheet's !important rule
    let r = await set({ color: 'red !important', cssFloat: 'left  ! important', webkitTransform: 'scale(2) !IMPORTANT', paddingLeft: '5px !important', '--x': '1px !important', 'margin-top': '3px !important' });
    assert.equal(r.color, 'rgb(255, 0, 0)');
    assert.equal(r.float, 'left');
    assert.deepEqual([r.prio, r.cssFloat, r.wk, r.pl], ['important', 'important', 'important', 'important']);
    assert.match(r.inline, /transform: scale\(2\) !important/);
    assert.match(r.inline, /--x: 1px !important/);
    assert.match(r.inline, /margin-top: 3px !important/);
    // an unchanged value is not touched; a new one without the flag resets the priority (the rule wins again)
    r = await set({ color: 'green', cssFloat: 'left  ! important', webkitTransform: 'scale(2) !IMPORTANT', paddingLeft: '5px !important' });
    assert.equal(r.prio, '');
    assert.equal(r.color, 'rgb(0, 0, 255)');
    assert.equal(r.cssFloat, 'important');
    // back to important, then the keys are removed: no declaration is left
    r = await set({ color: 'red !important' });
    assert.equal(r.color, 'rgb(255, 0, 0)');
    assert.doesNotMatch(r.inline, /float|transform|padding|margin|--x/);
    r = await set({});
    assert.equal(r.inline, '');
    assert.equal(r.color, 'rgb(0, 0, 255)');
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});
