// Host attributes and children on the stencilrs runtime, as Stencil's own does them (found by Ionic's parity check):
// a template sets a custom element's members as properties (also `type`, also before its tag is defined, also on a
// template clone that isn't upgraded), the string "false" is a true boolean, a component without a <slot> leaves its
// children visible, a scoped host has both `-h` and `-s`, and a parent loads after the children it was given.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { transpile } from '../index.js';
import { chromium, skipReason } from './browser-engine.mjs';
import { settle } from './settle.mjs';

const compile = (src, file) => {
  const { code, diagnostics } = transpile(src, { file, componentExport: 'stencilrs' });
  const errors = diagnostics.filter((d) => d.level === 'error');
  if (errors.length) throw new Error(errors.map((d) => d.message).join('\n'));
  return code.replaceAll('"@popcorn245/stencilrs/runtime"', '"/runtime.js"');
};

// `host-el` is defined before `kid-el`, so its first render makes kid-el while its tag is unknown.
const HOST = `import { Component, Prop, h } from '@stencil/core';
@Component({ tag: 'host-el', encapsulation: { type: 'shadow' } })
export class HostEl { render() { return <div><kid-el type="x" name="y" on="false" aria-label="l"></kid-el></div>; } }`;
const KID = `import { Component, Prop, Host, h } from '@stencil/core';
@Component({ tag: 'kid-el', encapsulation: { type: 'shadow' } })
export class KidEl {
  @Prop() type?: string;
  @Prop() name?: string;
  @Prop({ reflect: true }) mode?: string;
  @Prop() on = true;
  render() { return <Host class={{ off: !this.on }}><slot /></Host>; }
}`;
const BARE = `import { Component, Host, h } from '@stencil/core';
@Component({ tag: 'bare-el' })
export class BareEl { render() { return <Host role="list"></Host>; } }`;
const SCOPED = `import { Component, Host, h } from '@stencil/core';
@Component({ tag: 'sc-el', encapsulation: { type: 'scoped' } })
export class ScEl { render() { return <Host><slot /></Host>; } }`;
const BAR = `import { Component, Event, EventEmitter, h } from '@stencil/core';
@Component({ tag: 'bar-el', encapsulation: { type: 'shadow' } })
export class BarEl {
  @Event() barLoaded!: EventEmitter<void>;
  componentDidLoad() { this.barLoaded.emit(); }
  render() { return <slot />; }
}`;
const ITEM = `import { Component, Listen, State, Host, h } from '@stencil/core';
@Component({ tag: 'item-el', encapsulation: { type: 'shadow' } })
export class ItemEl {
  @State() got = false;
  @Listen('barLoaded', { target: 'window' }) onBar() { this.got = true; }
  render() { return <Host class={{ got: this.got }}></Host>; }
}`;

const skip = { skip: !chromium && (skipReason || 'Chromium only') };

test('client: members are properties, "false" is true, slotless children stay, scoped host classes, parent loads after light children', skip, async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    const files = {
      '/runtime.js': readFileSync(new URL('../runtime.js', import.meta.url), 'utf8'), '/runtime-hydrate.js': readFileSync(new URL('../runtime-hydrate.js', import.meta.url), 'utf8'),
    };
    const mods = [HOST, BARE, SCOPED, BAR, KID, ITEM].map((s, i) => compile(s, ['host-el', 'bare-el', 'sc-el', 'bar-el', 'kid-el', 'item-el'][i] + '.tsx'));
    // Definition order: host-el, bare-el, sc-el, bar-el, then kid-el, item-el.
    mods.forEach((c, i) => (files[`/m${i}.js`] = c));
    files['/a.js'] = mods.map((_, i) => `import './m${i}.js';`).join('');
    await page.route('http://rs.test/**', (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/') {
        return route.fulfill({
          contentType: 'text/html',
          body: `<!doctype html><body><host-el></host-el><bare-el>text<i id="i">i</i></bare-el><sc-el id="sc"><b>b</b></sc-el><bar-el><item-el></item-el></bar-el></body>`,
        });
      }
      return route.fulfill({ contentType: 'text/javascript', body: files[path] ?? '' });
    });
    await page.goto('http://rs.test/');
    await page.evaluate(() => import('/a.js'));
    await settle(page);
    const r = await page.evaluate(async () => {
      await Promise.all([...document.querySelectorAll('host-el,bare-el,bar-el,item-el')].map((e) => e.componentOnReady()));
      const kid = document.querySelector('host-el').shadowRoot.querySelector('kid-el');
      const bare = document.querySelector('bare-el');
      return {
        kidAttrs: kid.getAttributeNames().sort(),
        kidProps: [kid.type, kid.name, kid.on],
        kidOff: kid.classList.contains('off'),
        bareHidden: [...bare.children].some((c) => c.hidden),
        bareText: bare.textContent,
        scClass: document.getElementById('sc').className,
        got: document.querySelector('item-el').classList.contains('got'),
      };
    });
    assert.deepEqual(errors, []);
    // type/name are members of kid-el, set as properties; `mode` reflects (not written by the template); aria-* stays an attribute
    assert.deepEqual(r.kidAttrs, ['aria-label', 'class']);
    assert.deepEqual(r.kidProps, ['x', 'y', true]);
    assert.equal(r.kidOff, false);
    assert.equal(r.bareHidden, false);
    assert.match(r.bareText, /text/);
    assert.match(r.scClass, /sc-sc-el-h/);
    assert.match(r.scClass, /sc-sc-el-s/);
    assert.equal(r.got, true);
  } finally {
    await browser.close();
  }
});
