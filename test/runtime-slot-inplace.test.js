// Slot relocation outside shadow DOM leaves a slotted child that is already in place alone (Stencil's
// relocateSlotContent), so it is not disconnected and connected again by the parent's first render; and
// an event a child emits from its first connectedCallback reaches a listener that an ancestor defined
// later in the same wave adds (stock Stencil on the lazy loader: the instance connects after every host
// of the wave exists). SlotPart.slotted stays bounded under churn.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { transpile } from '../index.js';
import { chromium, skipReason } from './browser-engine.mjs';

const SOURCES = {
  // Light DOM, relocates; the slot sits right under the host (ion-header, ion-footer).
  'sp-wrap': `import { Component, Host, h } from '@stencil/core';
@Component({ tag: 'sp-wrap' })
export class SpWrap { render() { return <Host><slot /></Host>; } }`,
  // Light DOM, scoped, the slot sits inside a wrapper element: children have to move.
  'sp-box': `import { Component, h } from '@stencil/core';
@Component({ tag: 'sp-box', styles: 'div{color:red}', encapsulation: { type: 'scoped' } })
export class SpBox { render() { return <div><slot /></div>; } }`,
  // Two slots right under the host: children for one and the other can alternate.
  'sp-two': `import { Component, Host, h } from '@stencil/core';
@Component({ tag: 'sp-two' })
export class SpTwo { render() { return <Host><slot name="a" /><slot /></Host>; } }`,
  // Counts its connects and disconnects and emits from connectedCallback (ion-title).
  'sp-kid': `import { Component, Event, h } from '@stencil/core';
@Component({ tag: 'sp-kid', encapsulation: { type: 'shadow' } })
export class SpKid {
  @Event() kidStyle;
  connectedCallback() {
    (window.log ||= []).push('connect');
    this.kidStyle.emit({ 'kid-default': true });
  }
  disconnectedCallback() { (window.log ||= []).push('disconnect'); }
  render() { return <slot />; }
}`,
  // Listens for the child's event, defined after it (ion-toolbar).
  'sp-bar': `import { Component, Listen, State, h, Host } from '@stencil/core';
@Component({ tag: 'sp-bar', encapsulation: { type: 'shadow' } })
export class SpBar {
  @State() kid = false;
  @Listen('kidStyle')
  onKid(ev) { ev.stopPropagation(); this.kid = true; }
  render() { return <Host class={{ 'bar-kid': this.kid }}><slot /></Host>; }
}`,
};
const tags = Object.keys(SOURCES);
const compiled = Object.fromEntries(
  Object.entries(SOURCES).map(([tag, src]) => {
    const { code, diagnostics } = transpile(src, { file: `${tag}.tsx`, componentExport: 'stencilrs' });
    const errors = diagnostics.filter((d) => d.level === 'error');
    if (errors.length) throw new Error(errors.map((d) => d.message).join('\n'));
    return [tag, code.replaceAll('"@popcorn245/stencilrs/runtime"', '"/runtime.js"')];
  }),
);
// One module graph: the tags are defined in one task, in this order (kid before bar).
compiled['wave'] = tags.map((t) => `import './${t}.js';`).join('\n');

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
const ready = (page) => page.evaluate(() => Promise.all([...document.querySelectorAll(':not(:defined)')].length ? [] : []).then(() => new Promise((r) => setTimeout(r, 50))));

test('a slotted child already in place is not reconnected by its parent first render', chromiumOnly, async () => {
  await open('<sp-wrap><sp-kid id="k">x</sp-kid></sp-wrap>', async (page) => {
    await page.evaluate(() => import('/wave.js'));
    await ready(page);
    const r = await page.evaluate(() => ({ log: window.log, inWrap: document.getElementById('k').parentNode.localName }));
    assert.deepEqual(r.log, ['connect']);
    assert.equal(r.inWrap, 'sp-wrap');
  });
});

test('a child that has to move is still relocated into the slot', chromiumOnly, async () => {
  await open('<sp-box><b id="b">x</b></sp-box>', async (page) => {
    await page.evaluate(() => import('/wave.js'));
    await ready(page);
    assert.equal(await page.evaluate(() => document.getElementById('b').parentNode.localName), 'div');
  });
});

test('an event from the first connectedCallback reaches a listener defined later in the wave', chromiumOnly, async () => {
  await open('<sp-bar id="bar"><sp-kid>t</sp-kid></sp-bar>', async (page) => {
    await page.evaluate(() => import('/wave.js'));
    await ready(page);
    assert.equal(await page.evaluate(() => document.getElementById('bar').classList.contains('bar-kid')), true);
  });
});

test('SlotPart.slotted is pruned when children are removed (churn stays bounded)', chromiumOnly, async () => {
  await open('<sp-box id="box"></sp-box>', async (page) => {
    await page.evaluate(() => import('/wave.js'));
    await ready(page);
    const r = await page.evaluate(() => {
      const box = document.getElementById('box');
      const sp = box.__slotParts.get('');
      let max = 0;
      for (let i = 0; i < 500; i++) {
        const n = document.createElement('i');
        box.appendChild(n);
        n.remove(); // native: the host is not told
        max = Math.max(max, sp.slotted.length);
      }
      let max2 = 0;
      for (let i = 0; i < 500; i++) {
        const n = document.createElement('i');
        box.appendChild(n);
        box.removeChild(n);
        max2 = Math.max(max2, sp.slotted.length);
      }
      const keep = document.createElement('u');
      box.appendChild(keep);
      return { max, max2, len: sp.slotted.length, text: box.querySelector('div').children.length };
    });
    assert.ok(r.max <= 33, `slotted grew to ${r.max}`);
    assert.ok(r.max2 <= r.max, 'removeChild keeps it as small');
    assert.ok(r.len <= 17, `${r.len}`);
    assert.equal(r.text, 1);
  });
});

test('children of two slots that alternate are placed in order, without walking past the ones in between', chromiumOnly, async () => {
  await open('', async (page) => {
    await page.evaluate(() => import('/wave.js'));
    const mount = (n) => page.evaluate(async (n) => {
      const el = document.createElement('sp-two');
      for (let i = 0; i < n; i++) el.append(Object.assign(document.createElement('i'), { id: `i${i}`, slot: i % 2 ? 'a' : '' }));
      const d = Object.getOwnPropertyDescriptor(Node.prototype, 'nextSibling');
      let steps = 0;
      Object.defineProperty(Node.prototype, 'nextSibling', { ...d, get() { steps++; return d.get.call(this); } });
      document.body.append(el);
      await new Promise((r) => setTimeout(r));
      Object.defineProperty(Node.prototype, 'nextSibling', d);
      return { steps, order: [...el.children].map((c) => c.id) };
    }, n);
    const { steps, order } = await mount(400);
    const ids = Array.from({ length: 400 }, (_, i) => `i${i}`);
    assert.deepEqual(order, [...ids.filter((_, i) => i % 2), ...ids.filter((_, i) => i % 2 === 0)]);
    assert.ok(steps < 400 * 5, `${steps} nextSibling reads for 400 children`);
  });
});
