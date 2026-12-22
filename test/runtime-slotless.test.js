// A light-DOM component whose render has no <slot> leaves its children alone (Stencil's
// hasSlotRelocation); one with a <slot> still relocates them. Client, server and hydration.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';

import { transpile } from '../index.js';
import { createRenderer } from '../runtime-server.js';
import { chromium, skipReason } from './browser-engine.mjs';
import { compiledSources, compileFixtures } from './runtime-ssr-fixture.mjs';

const renderDefault = await createRenderer(compileFixtures());
const render = (html, options) => renderDefault(html, { lazyDefine: null, resumable: false, ...options });
const strip = (html) => html.replace(/<!--\^[^>]*-->/g, '').replace(/ r:[nesl](="[^"]*")?/g, '');
const KIDS = 'Hello <b>bold</b> <i slot="x">it</i>';

const compiled = compiledSources('/runtime.js');
test('compiler: the no-slot flag (8) in the define meta reflects the class JSX', () => {
  const flags = (tag) => Number(compiled[tag].match(/__rs_define\(\w+, \{[^}]*?\bflags: (\d+)/)?.[1] ?? 0);
  assert.equal(flags('ssr-plain') & 8, 8);
  assert.equal(flags('ssr-bare') & 8, 8);
  assert.equal(flags('ssr-card') & 8, 0);
  assert.doesNotMatch(compiled['ssr-card'], /__slot/);
});

test('server: a slotless light component keeps its text and element children visible', async () => {
  for (const tag of ['ssr-plain', 'ssr-bare']) {
    const html = strip(await render(`<${tag}>${KIDS}</${tag}>`));
    assert.doesNotMatch(html, /hidden/, html);
    assert.match(html, /Hello <b>bold<\/b> <i slot="x">it<\/i>/, html);
    assert.match(html, /<p[^>]*class="lead[^"]*">L<\/p>/, html);
  }
});

test('server: a component with a slot still relocates', async () => {
  const html = strip(await render('<ssr-card heading="Hi"><b slot="title">T</b>body</ssr-card>'));
  assert.match(html, /<header[^>]*><b slot="title">T<\/b><\/header>/);
  assert.match(html, /<main[^>]*>body<\/main>/);
});

const chromiumOnly = { skip: !chromium && (skipReason || 'Chromium only') };

async function open(html, fn) {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    const files = { '/runtime.js': readFileSync(new URL('../runtime.js', import.meta.url), 'utf8'), '/runtime-hydrate.js': readFileSync(new URL('../runtime-hydrate.js', import.meta.url), 'utf8') };
    for (const tag in compiled) files[`/${tag}.js`] = compiled[tag];
    await page.route('http://rs.test/**', (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/') return route.fulfill({ contentType: 'text/html', body: `<!doctype html><html><head></head><body>${html}</body></html>` });
      return route.fulfill({ contentType: 'text/javascript', body: files[path] ?? '' });
    });
    await page.goto('http://rs.test/');
    await fn(page);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
}
const defineAll = (page) => page.evaluate(() => Promise.all(['ssr-badge', 'ssr-card', 'ssr-plain', 'ssr-bare'].map((t) => import(`/${t}.js`))));

test('client: slotless children (text and elements) stay, render follows them', chromiumOnly, async () => {
  await open('', async (page) => {
    await defineAll(page);
    for (const tag of ['ssr-plain', 'ssr-bare']) {
      const r = await page.evaluate(async ([tag, kids]) => {
        const el = document.createElement(tag);
        el.innerHTML = kids;
        document.body.append(el);
        await el.componentOnReady();
        const b = el.querySelector('b');
        el.append(document.createTextNode(' more'));
        el.appendChild(Object.assign(document.createElement('u'), { textContent: 'late' }));
        await new Promise((r) => setTimeout(r, 10));
        return { text: el.textContent, hidden: [...el.querySelectorAll('[hidden]')].length, sameB: el.querySelector('b') === b, first: el.firstChild.data, p: el.querySelector('p.lead')?.textContent };
      }, [tag, KIDS]);
      assert.equal(r.hidden, 0, tag);
      assert.equal(r.sameB, true);
      assert.equal(r.first, 'Hello ');
      assert.equal(r.p, 'L');
      assert.match(r.text, /^Hello bold itL more/, r.text);
      assert.match(r.text, /late$/);
    }
  });
});

test('client: a slotted component still relocates', chromiumOnly, async () => {
  await open('', async (page) => {
    await defineAll(page);
    const r = await page.evaluate(async () => {
      const card = document.createElement('ssr-card');
      card.innerHTML = '<b slot="title">T</b>body';
      document.body.append(card);
      await card.componentOnReady();
      return { title: card.querySelector('header').textContent, main: card.querySelector('main').textContent };
    });
    assert.deepEqual(r, { title: 'T', main: 'body' });
  });
});

test('client: hydrating a slotless server render keeps every node', chromiumOnly, async () => {
  const html = await render(`<ssr-plain>${KIDS}</ssr-plain><ssr-bare>${KIDS}</ssr-bare>`);
  await open(html, async (page) => {
    await page.evaluate(() => (window.before = [...document.querySelectorAll('b, i, p')]));
    await defineAll(page);
    await page.evaluate(() => Promise.all([...document.querySelectorAll('ssr-plain, ssr-bare')].map((e) => e.componentOnReady())));
    const r = await page.evaluate(() => ({
      kept: [...document.querySelectorAll('b, i, p')].map((n, i) => n === window.before[i]),
      hidden: document.querySelectorAll('[hidden]').length,
      text: [...document.querySelectorAll('ssr-plain, ssr-bare')].map((e) => e.textContent),
      marks: document.querySelectorAll('[r\\:n],[r\\:l],[r\\:h],[s-rs]').length,
    }));
    assert.ok(r.kept.length === 6 && r.kept.every(Boolean), `kept ${r.kept}`);
    assert.equal(r.hidden, 0);
    assert.deepEqual(r.text, ['Hello bold itL', 'Hello bold itL']);
    assert.equal(r.marks, 0);
  });
});

test('a slotless component that extends a base class of its own registers, and leaves its children alone', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rs-slotless-'));
  const runtime = JSON.stringify(new URL('../runtime.js', import.meta.url).href);
  const write = (name, source, options) => {
    const { code } = transpile(source, { file: join(dir, `${name}.tsx`), componentExport: 'stencilrs', resolveImports: true, ...options });
    writeFileSync(join(dir, `${name}.mjs`), code.replaceAll('"@popcorn245/stencilrs/runtime"', runtime).replaceAll("'./slotless-base'", '"./slotless-base.mjs"').replaceAll('"./slotless-base"', '"./slotless-base.mjs"'));
  };
  const base = `import { Prop } from '@stencil/core';\nexport class SlotlessBase { @Prop() greeting = 'hey'; }\n`;
  try {
    writeFileSync(join(dir, 'slotless-base.ts'), base);
    write('slotless-base', base, { transformAsBaseClass: true });
    write('slotless-child', `import { Component, h } from '@stencil/core';\nimport { SlotlessBase } from './slotless-base';\n@Component({ tag: 'slotless-child' })\nexport class SlotlessChild extends SlotlessBase { render() { return <p>{this.greeting}</p>; } }\n`);
    const renderChild = await createRenderer(() => import(pathToFileURL(join(dir, 'slotless-child.mjs')).href));
    const html = strip(await renderChild('<slotless-child><b>kid</b></slotless-child>', { lazyDefine: null, resumable: false }));
    assert.match(html, /<p[^>]*>hey<\/p>/);
    assert.match(html, /<b>kid<\/b>/);
    assert.doesNotMatch(html, /hidden/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
