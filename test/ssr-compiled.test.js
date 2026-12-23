// Compiled full-tree `static __ssr` functions (`ssrRender: true`) in `runtime-string.js` (`singlePass: true`):
// verifies byte-for-byte parity against the general string renderer across leaf components, styled scoped
// components, dynamic aria/data attributes, static child custom elements, `.map()` and `Array.from` lists,
// all `compactIds` modes, `resumable`, `nonce`, `lazyDefine`, nullish/escaped/non-plain values, and bail-outs.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';

import { transpile } from '../index.js';
import { createStringRenderer } from '../runtime-string.js';

const STRING_URL = new URL('../runtime-string.js', import.meta.url).href;

const FIXTURES = {
  'sc-card': `import { Component, Prop, State, h } from '@stencil/core';
@Component({ tag: 'sc-card', encapsulation: { type: 'scoped' } })
export class ScCard {
  @Prop() name = '';
  @Prop() price = 0;
  @State() likes = 0;
  render() {
    const formatted = typeof this.price === 'number' && Number.isFinite(this.price) ? this.price.toFixed(2) : String(this.price);
    return (
      <div class="card">
        <h3>{this.name}</h3>
        <p class="price">\${formatted}</p>
        <button class="like" onClick={() => this.likes++}>♥ {this.likes}</button>
      </div>
    );
  }
}`,
  'sc-nullable': `import { Component, Prop, h } from '@stencil/core';
@Component({ tag: 'sc-nullable', encapsulation: { type: 'none' } })
export class ScNullable {
  @Prop() a: any = null;
  @Prop() b: any = undefined;
  @Prop() c: any = false;
  @Prop() d: any = '';
  render() {
    return <p>{this.a}|{this.b}|{this.c}|{this.d}</p>;
  }
}`,
  'sc-scroll': `import { Component, Prop, h } from '@stencil/core';
@Component({ tag: 'sc-scroll', encapsulation: { type: 'scoped' } })
export class ScScroll {
  @Prop() label = 'top';
  render() {
    return <div onScroll={() => {}} onClick={() => {}}>{this.label}</div>;
  }
}`,
  'sc-badge': `import { Component, Prop, h } from '@stencil/core';
@Component({ tag: 'sc-badge', encapsulation: { type: 'scoped' }, styles: 'span{color:#fff}' })
export class ScBadge {
  @Prop() count = 0;
  render() {
    return <span>{this.count}</span>;
  }
}`,
  'sc-toggle': `import { Component, Prop, h } from '@stencil/core';
@Component({ tag: 'sc-toggle', encapsulation: { type: 'scoped' }, styles: 'button{border:0}' })
export class ScToggle {
  @Prop({ mutable: true }) checked = false;
  @Prop() tag: any = null;
  render() {
    return <button role="switch" aria-checked={this.checked ? 'true' : 'false'} data-tag={this.tag} onClick={() => (this.checked = !this.checked)}></button>;
  }
}`,
  'sc-item': `import { Component, Prop, h } from '@stencil/core';
@Component({ tag: 'sc-item', encapsulation: { type: 'scoped' }, styles: '.item{display:flex}' })
export class ScItem {
  @Prop() label = '';
  @Prop() count = 0;
  @Prop() checked = false;
  render() {
    return (
      <div class="item">
        <span class="label">{this.label}</span>
        <sc-badge count={this.count}></sc-badge>
        <sc-toggle checked={this.checked}></sc-toggle>
      </div>
    );
  }
}`,
  'sc-list': `import { Component, Prop, h } from '@stencil/core';
@Component({ tag: 'sc-list', encapsulation: { type: 'scoped' }, styles: '.list{background:#fff}' })
export class ScList {
  @Prop() rows = 5;
  render() {
    return (
      <div class="list">
        {Array.from({ length: this.rows }, (_, i) => (
          <sc-item key={i} label={\`Item \${i + 1}\`} count={i + 1} checked={i % 3 === 0}></sc-item>
        ))}
      </div>
    );
  }
}`,
  'sc-app': `import { Component, Prop, State, h } from '@stencil/core';
const DATA = [
  { id: 1, name: 'Alpha & <Beta> "1"', price: 10.5 },
  { id: 2, name: 'Gamma', price: 0 },
  { id: 3, name: 'Delta </script>\\\\n', price: 99.95 },
  { id: 4, name: '', price: 42 },
];
@Component({ tag: 'sc-app', encapsulation: { type: 'scoped' } })
export class ScApp {
  @Prop() limit = 4;
  @State() count = 0;
  render() {
    const items = DATA.slice(0, this.limit);
    return (
      <main>
        <header>
          <h1>Shop</h1>
          <button id="count" onClick={() => this.count++}>Clicked {this.count}</button>
        </header>
        <section>
          {items.map((i) => <sc-card key={i.id} name={i.name} price={i.price} />)}
        </section>
      </main>
    );
  }
}`,
  'sc-noprops-child': `import { Component, h } from '@stencil/core';
@Component({ tag: 'sc-noprops-child', encapsulation: { type: 'none' } })
export class ScNoPropsChild {
  render() { return <i>ok</i>; }
}`,
  'sc-noprops-list': `import { Component, Prop, h } from '@stencil/core';
@Component({ tag: 'sc-noprops-list', encapsulation: { type: 'none' } })
export class ScNoPropsList {
  @Prop() n = 3;
  render() {
    return <div>{Array.from({ length: this.n }, (_, i) => <sc-noprops-child key={i} />)}</div>;
  }
}`,
  'sc-bail-obj': `import { Component, Prop, h } from '@stencil/core';
@Component({ tag: 'sc-bail-obj', encapsulation: { type: 'scoped' } })
export class ScBailObj {
  @Prop() mode = 'plain';
  render() {
    const v: any = this.mode === 'plain' ? 'hello' : this.mode === 'nan' ? NaN : this.mode === 'nullish' ? null : ['a', 'b'];
    return <div>{v}</div>;
  }
}`,
  'sc-bail-child': `import { Component, Prop, h } from '@stencil/core';
@Component({ tag: 'sc-bail-child', encapsulation: { type: 'scoped' } })
export class ScBailChild {
  @Prop() kind = 'ok';
  render() {
    const items = this.kind === 'ok'
      ? [{ id: 1, name: 'A', price: 1 }, { id: 2, name: 'B', price: 2 }]
      : this.kind === 'nan'
        ? [{ id: 1, name: 'A', price: NaN }, { id: 2, name: 'B', price: 2 }]
        : [{ id: 1, name: 'A', price: { x: 1 } as any }, { id: 2, name: 'B', price: 2 }];
    return <section>{items.map((i) => <sc-card key={i.id} name={i.name} price={i.price} />)}</section>;
  }
}`,
  'sc-extra-attr-child': `import { Component, h } from '@stencil/core';
@Component({ tag: 'sc-extra-attr-child', encapsulation: { type: 'scoped' } })
export class ScExtraAttrChild {
  render() {
    return <div><sc-card name="hi" data-extra="1" /></div>;
  }
}`,
};

function compileFixtureBundle(ssrRender) {
  const dir = mkdtempSync(join(tmpdir(), `rs-ssr-compiled-${ssrRender ? 'on' : 'off'}-`));
  const urls = [];
  const codes = {};
  for (const [tag, src] of Object.entries(FIXTURES)) {
    const res = transpile(src, { file: `${tag}.tsx`, componentExport: 'stencilrs', jsx: 'classic', ssrRender });
    assert.deepEqual(res.diagnostics, [], `${tag}: unexpected diagnostics`);
    const code = res.code.replaceAll('"@popcorn245/stencilrs/runtime"', JSON.stringify(STRING_URL));
    codes[tag] = code;
    const file = join(dir, `${tag}.mjs`);
    writeFileSync(file, code);
    urls.push(pathToFileURL(file).href);
  }
  return { dir, urls, codes, load: async () => { const mods = []; for (const u of urls) mods.push(await import(u)); return mods; } };
}

test('ssrRender option defaults to false and emits static __ssr when true', () => {
  const off = transpile(FIXTURES['sc-card'], { file: 'sc-card.tsx', componentExport: 'stencilrs', jsx: 'classic' });
  assert.ok(!off.code.includes('static __ssr'), 'default ssrRender must be false');

  const onCard = transpile(FIXTURES['sc-card'], { file: 'sc-card.tsx', componentExport: 'stencilrs', jsx: 'classic', ssrRender: true });
  assert.ok(onCard.code.includes('static __ssr'), 'LoadCard-like leaf should emit static __ssr');

  const onApp = transpile(FIXTURES['sc-app'], { file: 'sc-app.tsx', componentExport: 'stencilrs', jsx: 'classic', ssrRender: true });
  assert.ok(onApp.code.includes('static __ssr'), 'LoadApp-like .map parent should emit static __ssr');

  const onList = transpile(FIXTURES['sc-list'], { file: 'sc-list.tsx', componentExport: 'stencilrs', jsx: 'classic', ssrRender: true });
  assert.ok(onList.code.includes('static __ssr'), 'Array.from parent should emit static __ssr');

  const onToggle = transpile(FIXTURES['sc-toggle'], { file: 'sc-toggle.tsx', componentExport: 'stencilrs', jsx: 'classic', ssrRender: true });
  assert.ok(onToggle.code.includes('static __ssr'), 'aria/data attr leaf should emit static __ssr');

  // Verify zero new ESM imports from runtime module.
  assert.ok(!onApp.code.includes('ssrEsc') && !onCard.code.includes('ssrEsc'), 'no extra ESM runtime imports');
});

test('compiled __ssr produces 100% byte-identical HTML across all modes, options, and edge cases', async () => {
  const bundle = compileFixtureBundle(true);
  try {
    const mods = await bundle.load();
    // Wrap ScApp.__ssr and ScCard.__ssr with call counters to prove compiled path actually runs.
    let appCalls = 0;
    let cardCalls = 0;
    let listCalls = 0;
    let itemCalls = 0;
    for (const m of mods) {
      if (m.ScApp?.__ssr) {
        const orig = m.ScApp.__ssr;
        m.ScApp.__ssr = function (...args) { appCalls++; return orig.apply(this, args); };
      }
      if (m.ScCard?.__ssr) {
        const orig = m.ScCard.__ssr;
        m.ScCard.__ssr = function (...args) { cardCalls++; return orig.apply(this, args); };
      }
      if (m.ScList?.__ssr) {
        const orig = m.ScList.__ssr;
        m.ScList.__ssr = function (...args) { listCalls++; return orig.apply(this, args); };
      }
      if (m.ScItem?.__ssr) {
        const orig = m.ScItem.__ssr;
        m.ScItem.__ssr = function (...args) { itemCalls++; return orig.apply(this, args); };
      }
    }

    const pages = [
      '<sc-card name="Hello & <world>" price="12.34"></sc-card>',
      '<sc-card name="Zero" price="0" class="extra" id="c1"></sc-card>',
      '<sc-card></sc-card>',
      '<sc-nullable></sc-nullable>',
      '<sc-nullable a="x" d="y"></sc-nullable>',
      '<sc-scroll label="down"></sc-scroll>',
      '<sc-badge count="7"></sc-badge>',
      '<sc-toggle checked></sc-toggle>',
      '<sc-toggle tag="a&quot;b"></sc-toggle>',
      '<sc-item label="Row 1" count="3" checked></sc-item>',
      '<sc-list rows="0"></sc-list>',
      '<sc-list rows="1"></sc-list>',
      '<sc-list rows="6"></sc-list>',
      '<sc-app limit="0"></sc-app>',
      '<sc-app limit="1"></sc-app>',
      '<sc-app limit="2"></sc-app>',
      '<sc-app limit="4"></sc-app>',
      '<sc-noprops-list n="0"></sc-noprops-list>',
      '<sc-noprops-list n="1"></sc-noprops-list>',
      '<sc-noprops-list n="4"></sc-noprops-list>',
      '<sc-bail-obj mode="plain"></sc-bail-obj>',
      '<sc-bail-obj mode="nullish"></sc-bail-obj>',
      '<sc-bail-obj mode="nan"></sc-bail-obj>',
      '<sc-bail-obj mode="array"></sc-bail-obj>',
      '<sc-bail-child kind="ok"></sc-bail-child>',
      '<sc-bail-child kind="nan"></sc-bail-child>',
      '<sc-bail-child kind="obj"></sc-bail-child>',
      '<sc-extra-attr-child></sc-extra-attr-child>',
      '<div><sc-card name="A" price="1"></sc-card><sc-app limit="2"></sc-app></div>',
    ];

    const modes = [false, 'lists', 'ids', true, 'auto'];
    for (const lazyDefine of [null, 'wake', 'idle']) {
      const refRender = await createStringRenderer(() => Promise.resolve(), { lazyDefine, singlePass: false });
      const fastRender = await createStringRenderer(() => Promise.resolve(), { lazyDefine, singlePass: true });

      for (const html of pages) {
        for (const compactIds of modes) {
          for (const resumable of [true, false]) {
            for (const nonce of [undefined, 'n1']) {
              const opts = { compactIds, resumable, nonce };
              const expected = await refRender(html, opts);
              const actual = await fastRender(html, opts);
              assert.equal(actual, expected, `async diff for ${html} with ${JSON.stringify({ lazyDefine, ...opts })}`);
              const expectedSync = refRender.sync(html, opts);
              const actualSync = fastRender.sync(html, opts);
              assert.equal(actualSync, expectedSync, `sync diff for ${html} with ${JSON.stringify({ lazyDefine, ...opts })}`);
            }
          }
        }
      }
    }

    assert.ok(appCalls > 0, 'ScApp.__ssr must have executed');
    assert.ok(cardCalls > 0, 'ScCard.__ssr must have executed');
    assert.ok(listCalls > 0, 'ScList.__ssr must have executed');
    assert.ok(itemCalls > 0, 'ScItem.__ssr must have executed');
  } finally {
    rmSync(bundle.dir, { recursive: true, force: true });
  }
});

test('DOM-global traps stay isolated and restore globalThis even when foreign DOM globals exist', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rs-ssr-dom-'));
  try {
    const src = `import { Component, h } from '@stencil/core';
@Component({ tag: 'sc-dom-read', encapsulation: { type: 'scoped' } })
export class ScDomRead {
  render() { return <div>{(globalThis as any).document?.title ?? 'none'}</div>; }
}`;
    const res = transpile(src, { file: 'sc-dom-read.tsx', componentExport: 'stencilrs', jsx: 'classic', ssrRender: true });
    assert.deepEqual(res.diagnostics, []);
    const file = join(dir, 'sc-dom-read.mjs');
    writeFileSync(file, res.code.replaceAll('"@popcorn245/stencilrs/runtime"', JSON.stringify(STRING_URL)));
    const render = await createStringRenderer(() => import(pathToFileURL(file).href), { singlePass: true, lazyDefine: null });

    const proto = Object.getPrototypeOf(globalThis);
    // Case 1: globalThis.document defined WITHOUT globalThis.window (must not trigger TRAPS.window or corrupt proto).
    globalThis.document = { host: true, title: 'doc-only' };
    try {
      await assert.rejects(render('<sc-dom-read></sc-dom-read>'), { name: 'Fallback' });
      assert.deepEqual(globalThis.document, { host: true, title: 'doc-only' });
      assert.equal('window' in globalThis, false);
      assert.equal(Object.getPrototypeOf(globalThis), proto);
      const out = await render('<sc-card name="A" price="1"></sc-card>');
      assert.match(out, /sc-card/);
      assert.deepEqual(globalThis.document, { host: true, title: 'doc-only' });
      assert.equal('window' in globalThis, false);
      assert.equal(Object.getPrototypeOf(globalThis), proto);
    } finally {
      delete globalThis.document;
    }

    // Case 2: host mutates an existing own DOM global descriptor between renders (disarm must restore the updated descriptor).
    globalThis.document = { host: true, title: 'x' };
    globalThis.window = { host: true };
    globalThis.HTMLElement = { v: 1 };
    try {
      const out1 = await render('<sc-card name="A" price="1"></sc-card>');
      assert.match(out1, /sc-card/);
      assert.deepEqual(globalThis.HTMLElement, { v: 1 });
      globalThis.HTMLElement = { v: 2 };
      const out2 = await render('<sc-card name="B" price="2"></sc-card>');
      assert.match(out2, /sc-card/);
      assert.deepEqual(globalThis.HTMLElement, { v: 2 });
      assert.deepEqual(globalThis.document, { host: true, title: 'x' });
      assert.deepEqual(globalThis.window, { host: true });
      assert.equal(Object.getPrototypeOf(globalThis), proto);
    } finally {
      delete globalThis.document;
      delete globalThis.window;
      delete globalThis.HTMLElement;
    }

    // Case 3: concurrent Promise.all([render, render]) stay isolated.
    const [r1, r2] = await Promise.all([
      render('<sc-card name="First" price="1"></sc-card>'),
      render('<sc-card name="Second" price="2"></sc-card>'),
    ]);
    assert.match(r1, /First/);
    assert.match(r2, /Second/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a compiled tree that can reach no global renders without installing the DOM-global traps', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rs-ssr-sealed-'));
  try {
    // One component per module, as the compiler requires.
    const component = (tag, cls, body, before = '') => {
      const res = transpile(`import { Component, Prop, h } from '@stencil/core';\n${before}\n@Component({ tag: '${tag}' })\nexport class ${cls} { ${body} }`, { file: `${tag}.tsx`, componentExport: 'stencilrs', jsx: 'classic', ssrRender: true });
      assert.deepEqual(res.diagnostics, []);
      const file = join(dir, `${tag}.mjs`);
      writeFileSync(file, res.code.replaceAll('"@popcorn245/stencilrs/runtime"', JSON.stringify(STRING_URL)));
      return { url: pathToFileURL(file).href, sealed: res.code.includes('static __ssrSealed =') };
    };
    const built = [
      component('sl-item', 'SlItem', "@Prop() label = ''; render() { return <li onClick={() => this.label}>{String(this.label)}</li>; }"),
      component('sl-list', 'SlList', '@Prop() rows = 2; render() { return <ul>{Array.from({ length: this.rows }, (_, i) => <sl-item label={`row ${i}`}></sl-item>)}</ul>; }'),
      component('sl-open', 'SlOpen', 'render() { return <div>{title()}</div>; }', "const title = () => 'none';"),
      component('sl-wrap', 'SlWrap', 'render() { return <section><sl-open></sl-open></section>; }'),
    ];
    assert.deepEqual(built.map((b) => b.sealed), [true, true, false, true]);
    const load = () => Promise.all(built.map((b) => import(b.url)));
    const render = await createStringRenderer(load, { singlePass: true, lazyDefine: null });
    const general = await createStringRenderer(load, { singlePass: false, lazyDefine: null });
    // The first render of a page is the general renderer's; the later ones take the single pass.
    const swaps = async (html) => {
      const want = await general(html);
      await render(html);
      const real = Reflect.setPrototypeOf;
      let n = 0;
      Reflect.setPrototypeOf = (o, p) => {
        if (o === globalThis) n++;
        return real(o, p);
      };
      try {
        assert.equal(await render(html), want);
      } finally {
        Reflect.setPrototypeOf = real;
      }
      return n;
    };
    assert.equal(await swaps('<sl-list rows="3"></sl-list>'), 0);
    assert.equal(await swaps('<sl-open></sl-open>'), 2);
    assert.equal(await swaps('<sl-wrap></sl-wrap>'), 2, 'a child that is not sealed');
    assert.equal(await swaps('<sl-list></sl-list><sl-open></sl-open>'), 2, 'one root that is not sealed');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
