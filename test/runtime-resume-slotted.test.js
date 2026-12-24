// A handler on a node slotted into another component wakes the component that wrote it (#415): the page's button inside
// a light-DOM or shadow component, whether the server rendered that component too or only the client knows it.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';

import { transpile } from '../index.js';
import { createRenderer } from '../runtime-server.js';
import { createStringRenderer } from '../runtime-string.js';
import { chromium, skipReason } from './browser-engine.mjs';

// `w-*` wrappers are rendered by the server too; `c-*` are the same components, loaded by the client alone.
const wrappers = (p) => ({
  [`${p}-light`]: `import { Component, h } from '@stencil/core';
@Component({ tag: '${p}-light', encapsulation: { type: 'scoped' } })
export class Light { render() { return <div class="box"><slot /></div>; } }`,
  [`${p}-shadow`]: `import { Component, h } from '@stencil/core';
@Component({ tag: '${p}-shadow', encapsulation: { type: 'shadow' } })
export class Shadow { render() { return <div><slot /></div>; } }`,
});
// `label` comes back from the state script on waking.
const owner = (p) => `import { Component, Prop, State, h } from '@stencil/core';
@Component({ tag: '${p}-page', encapsulation: { type: 'scoped' } })
export class Page {
  @Prop() label = '';
  @State() light = 0;
  @State() shadow = 0;
  render() {
    return <div>
      <${p}-light><button id="light" onClick={() => this.light++}>{this.light}</button><b>{this.label}</b></${p}-light>
      <${p}-shadow><p><button id="shadow" onClick={() => this.shadow++}>{this.shadow}</button></p></${p}-shadow>
    </div>;
  }
}`;
const SOURCES = { ...wrappers('w'), 'w-page': owner('w'), ...wrappers('c'), 'c-page': owner('c') };

function bundle(runtime) {
  const dir = mkdtempSync(join(tmpdir(), 'rs-slotted-'));
  const sources = {};
  for (const [tag, src] of Object.entries(SOURCES)) {
    const { code, diagnostics } = transpile(src, { file: `${tag}.tsx`, componentExport: 'stencilrs' });
    assert.deepEqual(diagnostics.filter((d) => d.level === 'error'), []);
    sources[tag] = code;
    writeFileSync(join(dir, `${tag}.mjs`), code.replaceAll('"@popcorn245/stencilrs/runtime"', JSON.stringify(runtime)));
  }
  const load = (tags) => () => Promise.all(tags.map((tag) => import(pathToFileURL(join(dir, `${tag}.mjs`)).href)));
  return { sources, load };
}

const dom = bundle(new URL('../runtime.js', import.meta.url).href);
const str = bundle(new URL('../runtime-string.js', import.meta.url).href);
const read = (file) => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');

async function clickOnce(html, p) {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
    const files = { '/runtime.js': read('runtime.js'), '/runtime-hydrate.js': read('runtime-hydrate.js') };
    for (const tag in dom.sources) files[`/${tag}.js`] = dom.sources[tag].replaceAll('"@popcorn245/stencilrs/runtime"', '"/runtime.js"');
    await page.route('http://rs.test/**', (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/') return route.fulfill({ contentType: 'text/html', body: `<!doctype html><html><head></head><body>${html}</body></html>` });
      return route.fulfill({ contentType: 'text/javascript', body: files[path] ?? '' });
    });
    await page.goto('http://rs.test/');
    // The wrappers first, so the ones only the client knows have rendered when the click comes.
    await page.evaluate(async (p) => {
      window.buttons = [...document.querySelectorAll('button')];
      for (const name of ['light', 'shadow', 'page']) await import(`/${p}-${name}.js`);
    }, p);
    for (const id of ['light', 'shadow']) await page.click(`#${id}`);
    await page.evaluate(() => new Promise((r) => setTimeout(r, 20)));
    return {
      texts: await page.evaluate(() => window.buttons.map((b) => b.textContent)),
      // Hydrated in place: the server's buttons are still the ones on the page.
      kept: await page.evaluate(() => [...document.querySelectorAll('button')].map((b, i) => b === window.buttons[i])),
      label: await page.evaluate(() => document.querySelector('b').textContent),
      errors,
    };
  } finally {
    await browser.close();
  }
}

const expected = { texts: ['1', '1'], kept: [true, true], label: 'Quarterly report', errors: [] };
for (const renderer of ['dom', 'string']) {
  for (const [name, p, tags] of [
    // The string renderer writes such a slot only for a shadow component (a light one with these children makes it fall back).
    ['that the server rendered too', 'w', renderer === 'dom' ? ['w-page', 'w-light', 'w-shadow'] : ['w-page', 'w-shadow']],
    ['that only the client knows', 'c', ['c-page']],
  ]) {
    test(`resuming (${renderer} renderer): a handler slotted into a component ${name} wakes its writer on the first click`, { skip: skipReason }, async () => {
      const render = renderer === 'dom' ? await createRenderer(dom.load(tags)) : await createStringRenderer(str.load(tags));
      const html = await render(`<${p}-page label="Quarterly report"></${p}-page>`, { lazyDefine: null });
      for (const wrapper of ['light', 'shadow']) assert.equal(new RegExp(`<${p}-${wrapper}[^>]* s-rs`).test(html), tags.includes(`${p}-${wrapper}`), html);
      assert.deepEqual(await clickOnce(html, p), expected);
    });
  }
}
