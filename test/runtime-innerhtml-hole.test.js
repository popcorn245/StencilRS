// An element with both `innerHTML` and a child expression (`<b innerHTML={html}>{html ? null : text}</b>`): setting `innerHTML` takes the
// hole out of the element before the child is set, on the stencilrs runtime. The component must still render, and the markup must stay.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { transpile } from '../index.js';
import { chromium, skipReason } from './browser-engine.mjs';

const SRC = `import { Component, Prop, h } from '@stencil/core';
@Component({ tag: 'ih-demo' })
export class IhDemo {
  @Prop() rows = [{ id: 'a', html: '<i>me</i>' }, { id: 'b', text: 'B' }];
  render() {
    return <div>{this.rows.map((r) => <p key={r.id}><b innerHTML={r.html}>{r.html ? null : r.text}</b></p>)}</div>;
  }
}`;

test('client: innerHTML beside an empty child expression renders, and re-renders', { skip: !chromium && (skipReason || 'Chromium only') }, async () => {
  const { code } = transpile(SRC, { file: 'ih-demo.tsx', componentExport: 'stencilrs' });
  const files = { '/runtime.js': readFileSync(new URL('../runtime.js', import.meta.url), 'utf8'), '/runtime-hydrate.js': readFileSync(new URL('../runtime-hydrate.js', import.meta.url), 'utf8'), '/ih-demo.js': code.replaceAll('"@popcorn245/stencilrs/runtime"', '"/runtime.js"') };
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
    await page.route('http://rs.test/**', (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/') return route.fulfill({ contentType: 'text/html', body: '<!doctype html><link rel="icon" href="data:,"><ih-demo></ih-demo>' });
      return route.fulfill({ contentType: 'text/javascript', body: files[path] ?? '' });
    });
    await page.goto('http://rs.test/');
    await page.evaluate(() => import('/ih-demo.js'));
    const shown = () => page.evaluate(async () => {
      await document.querySelector('ih-demo').componentOnReady();
      await new Promise((r) => setTimeout(r, 20));
      return [...document.querySelectorAll('ih-demo b')].map((b) => b.innerHTML.replace(/<!--.*?-->/g, ''));
    });
    assert.deepEqual(await shown(), ['<i>me</i>', 'B']);
    await page.evaluate(() => (document.querySelector('ih-demo').rows = [{ id: 'a', html: '<i>you</i>' }, { id: 'b', text: 'C' }]));
    assert.deepEqual(await shown(), ['<i>you</i>', 'C']);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});
