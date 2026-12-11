// Stencil's load order on the stencilrs runtime (docs/runtime.md, "Load order"): a first load runs on a microtask after
// the connect, not inside it, so tags defined later in the same task exist and have their methods; a component inside
// another waits for that one's render, and the one above finishes after it; the shadow root exists in connectedCallback;
// a component with no <slot> leaves its children alone. Chromium.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';

import { transpile } from '../index.js';
import { chromium, skipReason } from './browser-engine.mjs';

const RUNTIME = pathToFileURL(new URL('../runtime.js', import.meta.url).pathname).href;
const decl = (names, body) => `import { Component, ${names}, h } from '@stencil/core';\n${body}`;
const SRC = {
  // lo-group is defined before lo-item (as Ionic's radio-group is before radio): its componentWillLoad calls an @Method on its children.
  'lo-group': decl('Element', `@Component({ tag: 'lo-group', encapsulation: { type: 'shadow' } })
export class LoGroup {
  @Element() el!: HTMLElement;
  componentWillLoad() {
    const items = Array.from(this.el.querySelectorAll('lo-item')) as any[];
    window.__log.push('group.will:' + items.length);
    for (const i of items) i.setTab(0);
  }
  render() { window.__log.push('group.render'); return <slot></slot>; }
  componentDidLoad() { window.__log.push('group.did'); }
}`),
  'lo-shadow': decl('Element', `@Component({ tag: 'lo-shadow', encapsulation: { type: 'shadow' } })
export class LoShadow {
  @Element() el!: HTMLElement;
  connectedCallback() { window.__log.push('shadow.connected:' + (this.el.shadowRoot ? 'root' : 'none')); this.el.shadowRoot!.addEventListener('x', () => {}); }
  render() { return <b ref={(e) => (window.__ref = e)}>s</b>; }
}`),
  'lo-list': decl('Element', `@Component({ tag: 'lo-list' })
export class LoList {
  render() { return <div class="inner">r</div>; }
}`),
  'lo-count': decl('Prop', `@Component({ tag: 'lo-count' })
export class LoCount {
  @Prop() n = 0;
  render() { window.__log.push('count.render:' + this.n); return <i>{this.n}</i>; }
}`),
  'lo-item': decl('Element, Method', `@Component({ tag: 'lo-item', encapsulation: { type: 'shadow' } })
export class LoItem {
  @Element() el!: HTMLElement;
  @Method() async setTab(n: number) { window.__log.push('item.setTab:' + n); }
  componentWillLoad() { window.__log.push('item.will'); }
  render() { window.__log.push('item.render'); return <slot></slot>; }
  componentDidLoad() { window.__log.push('item.did'); }
}`),
};
const compile = (src, file) => {
  const { code, diagnostics } = transpile(src, { file, componentExport: 'stencilrs' });
  const errors = diagnostics.filter((d) => d.level === 'error');
  if (errors.length) throw new Error(errors.map((d) => d.message).join('\n'));
  return code.replaceAll('"@popcorn245/stencilrs/runtime"', '"/runtime.js"');
};
const skip = { skip: !chromium && (skipReason || 'Chromium only') };

async function open(body) {
  const browser = await chromium.launch();
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const files = {
    '/runtime.js': readFileSync(new URL('../runtime.js', import.meta.url), 'utf8'), '/runtime-hydrate.js': readFileSync(new URL('../runtime-hydrate.js', import.meta.url), 'utf8'),
    // Everything is defined in one task, lo-group first and lo-item last.
    '/all.js': Object.keys(SRC).map((t) => `import './${t}.js';`).join(''),
    ...Object.fromEntries(Object.entries(SRC).map(([t, src]) => [`/${t}.js`, compile(src, `${t}.tsx`)])),
  };
  await page.route('http://rs.test/**', (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/') return route.fulfill({ contentType: 'text/html', body: `<!doctype html><html><head></head><body>${body}</body></html>` });
    return route.fulfill({ contentType: 'text/javascript', body: files[path] ?? '' });
  });
  await page.goto('http://rs.test/');
  await page.evaluate(() => (window.__log = []));
  return { browser, page, errors };
}

test('a method on a child whose tag is defined later in the same task exists when componentWillLoad runs; the parent finishes after the child', skip, async () => {
  const { browser, page, errors } = await open('<lo-group><lo-item>a</lo-item><lo-item>b</lo-item></lo-group>');
  try {
    const log = await page.evaluate(async () => {
      await import('/all.js');
      await document.querySelector('lo-group').componentOnReady();
      return window.__log;
    });
    assert.deepEqual(errors, []);
    assert.equal(log[0], 'group.will:2');
    // Stencil: the group renders before its children load; each child loads (will, render, did) and the group's did comes last.
    assert.ok(log.indexOf('group.render') < log.indexOf('item.will'));
    assert.equal(log.at(-1), 'group.did');
    assert.equal(log.filter((l) => l === 'item.did').length, 2);
    assert.equal(log.filter((l) => l === 'item.setTab:0').length, 2);
  } finally {
    await browser.close();
  }
});

test('the first load is not inside the connect, and a child waits for the render of the component around it', skip, async () => {
  const { browser, page, errors } = await open('');
  try {
    const r = await page.evaluate(async () => {
      await import('/all.js');
      const g = document.createElement('lo-group');
      g.innerHTML = '<lo-item>a</lo-item>';
      document.body.append(g);
      const sync = [...window.__log];
      await g.componentOnReady();
      return { sync, log: window.__log, hydrated: g.classList.contains('hydrated') };
    });
    assert.deepEqual(r.sync, []);
    assert.deepEqual(r.log.slice(0, 3), ['group.will:1', 'item.setTab:0', 'group.render']);
    assert.ok(r.hydrated);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});

test('the shadow root exists in connectedCallback, and a ref is set once the component has rendered', skip, async () => {
  const { browser, page, errors } = await open('<lo-shadow></lo-shadow>');
  try {
    const r = await page.evaluate(async () => {
      await import('/all.js');
      await document.querySelector('lo-shadow').componentOnReady();
      return { log: window.__log, ref: window.__ref?.localName };
    });
    assert.deepEqual(r.log, ['shadow.connected:root']);
    assert.equal(r.ref, 'b');
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});

test('a component without a <slot> leaves its children as they were (shown, text kept, later ones too)', skip, async () => {
  const { browser, page, errors } = await open('<lo-list>text<span id="a">a</span> more</lo-list>');
  try {
    const r = await page.evaluate(async () => {
      await import('/all.js');
      const el = document.querySelector('lo-list');
      await el.componentOnReady();
      const later = document.createElement('span');
      later.id = 'b';
      el.append(later);
      return { text: el.textContent, hidden: [...el.querySelectorAll('span')].map((s) => s.hidden), order: [...el.childNodes].map((n) => n.nodeName) };
    });
    assert.ok(/text.*a.*more/s.test(r.text.replace(/\s/g, '')) && r.text.includes('r'));
    assert.deepEqual(r.hidden, [false, false]);
    assert.deepEqual(r.order.slice(0, 3), ['#text', 'SPAN', '#text']);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});

test('updates still render on a microtask, not a later task', skip, async () => {
  const { browser, page, errors } = await open('<lo-count></lo-count>');
  try {
    const r = await page.evaluate(async () => {
      await import('/all.js');
      const el = document.querySelector('lo-count');
      await el.componentOnReady();
      el.n = 5;
      await Promise.resolve();
      return el.querySelector('i').textContent;
    });
    assert.equal(r, '5');
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});
