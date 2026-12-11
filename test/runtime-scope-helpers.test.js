// A scoped component's scope class goes on every element its render creates, including those of helper functions and functional
// components defined in other modules (Stencil stamps `$scopeId$` at patch time). Server (string runtime) and client (DOM runtime).
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { test } from 'node:test';

import { transpile } from '../index.js';
import { createRenderer } from '../runtime-server.js';
import { chromium, skipReason } from './browser-engine.mjs';

const RUNTIME = pathToFileURL(new URL('../runtime.js', import.meta.url).pathname).href;
const SOURCES = {
  'helpers': `import { h } from '@stencil/core';
export const label = (text) => <span class="misc-lbl">{text}</span>;
export const dyn = (span) => { const Tag = span ? 'em' : 'div'; return <Tag class="dyn">z</Tag>; };
export const Boundary = (props, children) => <div class="boundary" tabindex="-1">{children}</div>;`,
  'sc-host': `import { Component, h } from '@stencil/core';
import { label, dyn, Boundary } from './helpers.mjs';
@Component({ tag: 'sc-host', styles: '.own{color:red}', encapsulation: { type: 'scoped' } })
export class ScHost {
  render() { return <p class="own">{label('x')}{dyn(true)}<Boundary><i>y</i></Boundary></p>; }
}`,
  // The same helpers inside a shadow component and an unscoped one: no scope class.
  'sh-host': `import { Component, h } from '@stencil/core';
import { label, dyn, Boundary } from './helpers.mjs';
@Component({ tag: 'sh-host', styles: '.own{color:red}', encapsulation: { type: 'shadow' } })
export class ShHost {
  render() { return <p class="own">{label('x')}{dyn(true)}<Boundary><i>y</i></Boundary></p>; }
}`,
};

const compile = (runtime) =>
  Object.fromEntries(
    Object.entries(SOURCES).map(([name, src]) => {
      const { code, diagnostics } = transpile(src, { file: `${name}.tsx`, componentExport: 'stencilrs' });
      const errors = diagnostics.filter((d) => d.level === 'error');
      if (errors.length) throw new Error(errors.map((d) => d.message).join('\n'));
      return [name, code.replaceAll('"@popcorn245/stencilrs/runtime"', JSON.stringify(runtime))];
    }),
  );

const dir = mkdtempSync(join(tmpdir(), 'rs-scope-'));
const files = [];
for (const [name, code] of Object.entries(compile(RUNTIME))) {
  writeFileSync(join(dir, `${name}.mjs`), code);
  if (name !== 'helpers') files.push(pathToFileURL(join(dir, `${name}.mjs`)).href);
}
const render = await createRenderer(() => Promise.all(files.map((f) => import(f))));

const classes = (html, sel) => new RegExp(`<${sel}[^>]*class="([^"]*)"`).exec(html)?.[1].split(' ');

test('server: elements from another module take the host scope', async () => {
  const html = await render('<sc-host></sc-host>', { lazyDefine: null, resumable: false });
  for (const sel of ['p', 'span', 'div', 'i', 'em']) {
    const c = classes(html, sel);
    assert.ok(c?.includes('sc-sc-host'), `${sel}: ${c} in ${html}`);
  }
  assert.deepEqual(classes(html, 'span').filter((k) => !k.startsWith('sc-')), ["misc-lbl"]);
});

test('server: a shadow component gets no scope class on helper elements', async () => {
  const html = await render('<sh-host></sh-host>', { lazyDefine: null, resumable: false });
  assert.doesNotMatch(html, /sc-sh-host/, html);
});

test('client: elements from another module take the host scope', { skip: !chromium && (skipReason || 'Chromium only') }, async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    const client = compile('/runtime.js');
    await page.route('http://rs.test/**', async (route) => {
      const name = new URL(route.request().url()).pathname.slice(1).replace(/\.m?js$/, '');
      if (name === 'runtime' || name === 'runtime-hydrate') return route.fulfill({ contentType: 'text/javascript', body: (await import('node:fs')).readFileSync(new URL(`../${name}.js`, import.meta.url), 'utf8') });
      if (name === '') return route.fulfill({ contentType: 'text/html', body: '<sc-host></sc-host><sh-host></sh-host><script type="module" src="/sc-host.mjs"></script><script type="module" src="/sh-host.mjs"></script>' });
      route.fulfill({ contentType: 'text/javascript', body: client[name] });
    });
    await page.goto('http://rs.test/');
    await page.waitForSelector('sc-host span');
    const got = await page.evaluate(() => {
      const el = document.querySelector('sc-host');
      return ['p', 'span', 'div', 'i', 'em'].map((s) => el.querySelector(s).className);
    });
    for (const c of got) assert.match(c, /\bsc-sc-host\b/, got.join('|'));
    assert.equal(got[1], 'misc-lbl sc-sc-host');
    assert.match(got[4], /\bdyn\b/);
    const sh = await page.evaluate(() => document.querySelector('sh-host').shadowRoot.innerHTML);
    assert.doesNotMatch(sh, /\bsc-/, sh);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});
