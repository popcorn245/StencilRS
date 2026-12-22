// What a live page does over and over must cost what changed, not what is there: light-DOM hosts with many slotted children (their own
// re-render, lists in them, children moved or taken out natively), page-level listeners over mount/unmount cycles. The tests count work, and a
// random walk checks that lists of every kind of item, slotted or not, show what a fresh render of the same items shows.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { transpile } from '../index.js';
import { chromium, skipReason } from './browser-engine.mjs';

const SOURCES = {
  'us-box': `import { Component, Host, State, Method, h } from '@stencil/core';
@Component({ tag: 'us-box' })
export class UsBox {
  @State() n = 0;
  @State() off = false;
  @Method() async bump() { this.n++; }
  @Method() async toggle() { this.off = !this.off; }
  render() { return <Host><b>{this.n}</b>{this.off ? null : <div class="body"><slot /></div>}<slot name="end" /></Host>; }
}`,
  'us-fwd': `import { Component, h } from '@stencil/core';
@Component({ tag: 'us-fwd', encapsulation: { type: 'scoped' } })
export class UsFwd { render() { return <section><us-box><slot /></us-box></section>; } }`,
  'us-list': `import { Component, Prop, State, Method, Fragment, h } from '@stencil/core';
@Component({ tag: 'us-list', encapsulation: { type: 'shadow' } })
export class UsList {
  @Prop() wrap = '';
  @State() items: any[] = [];
  @Method() async put(items: any[]) { this.items = items; }
  one([k, kind, v]: any) {
    switch (kind) {
      case 'row': return <p key={k}>{v}</p>;
      case 'alt': return <i key={k} class={v}>{v}</i>;
      case 'two': return <Fragment><u>{v}</u><s>{v}</s></Fragment>;
      case 'text': return v;
      case 'h': return h('q', { key: k }, v);
      case 'hh': return h('q', { key: k }, v, h('em', null, v), 'z');
      case 'arr': return [v, <p>{v}</p>];
      case 'none': return null;
      case 'end': return <a key={k} slot="end">{v}</a>;
    }
  }
  render() {
    const list = this.items.map((i) => this.one(i));
    return this.wrap === 'box' ? <us-box>{list}</us-box> : this.wrap === 'fwd' ? <us-fwd>{list}</us-fwd> : <div>{list}</div>;
  }
}`,
  'us-cond': `import { Component, Host, State, Method, h } from '@stencil/core';
@Component({ tag: 'us-cond' })
export class UsCond {
  @State() n = 0;
  @State() off = false;
  @Method() async bump() { this.n++; }
  @Method() async toggle() { this.off = !this.off; }
  render() { return <Host><i>{this.n}</i>{this.off ? null : <us-box><slot /></us-box>}</Host>; }
}`,
  'us-mix': `import { Component, Host, h } from '@stencil/core';
@Component({ tag: 'us-mix' })
export class UsMix { render() { return <Host><slot name="a" /><hr /><slot /></Host>; } }`,
  'us-win': `import { Component, Listen, h } from '@stencil/core';
@Component({ tag: 'us-win', encapsulation: { type: 'shadow' } })
export class UsWin {
  n = 0;
  @Listen('us-ping', { target: 'window' }) onPing() { this.n++; (window as any).pings = ((window as any).pings || 0) + 1; }
  @Listen('us-doc', { target: 'document' }) onDoc() { this.n += 100; }
  @Listen('us-own') onOwn() { this.n += 10000; }
  @Listen('us-kid', { target: 'body' }) onKid() { this.n += 1000000; }
  render() { return <i>w</i>; }
}`,
};
const compiled = Object.fromEntries(
  Object.entries(SOURCES).map(([tag, src]) => {
    const { code, diagnostics } = transpile(src, { file: `${tag}.tsx`, componentExport: 'stencilrs' });
    const errors = diagnostics.filter((d) => d.level === 'error');
    if (errors.length) throw new Error(errors.map((d) => d.message).join('\n'));
    return [`/${tag}.js`, code.replaceAll('"@popcorn245/stencilrs/runtime"', '"/runtime.js"')];
  }),
);
const chromiumOnly = { skip: !chromium && (skipReason || 'Chromium only') };
const runtimeFile = process.env.RS_RUNTIME || new URL('../runtime.js', import.meta.url);

async function open(fn) {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => m.type() === 'error' && !m.text().includes('404') && errors.push(m.text()));
    const files = { '/runtime.js': readFileSync(runtimeFile, 'utf8'), '/runtime-hydrate.js': readFileSync(new URL('../runtime-hydrate.js', import.meta.url), 'utf8'), ...compiled };
    await page.route('http://rs.test/**', (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/') return route.fulfill({ contentType: 'text/html', body: '<!doctype html><html><body><main></main></body></html>' });
      return route.fulfill({ contentType: 'text/javascript', body: files[path] ?? '' });
    });
    await page.goto('http://rs.test/');
    await page.evaluate(async (tags) => {
      for (const t of tags) await import(`/${t}.js`);
      window.tick = () => new Promise((r) => setTimeout(r, 0));
      window.mount = async (tag, props = {}) => {
        const el = Object.assign(document.createElement(tag), props);
        document.querySelector('main').append(el);
        await el.componentOnReady();
        await tick();
        return el;
      };
      window.fill = (box, n) => Array.from({ length: n }, (_, i) => box.appendChild(Object.assign(document.createElement('p'), { textContent: i })));
      window.texts = (box) => [...box.querySelectorAll('.body > p')].map((p) => p.textContent);
    }, Object.keys(SOURCES));
    await fn(page);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
}

test('a random walk over lists shows what a fresh render shows, slotted or not', chromiumOnly, async () => {
  await open(async (page) => {
    const bad = await page.evaluate(async () => {
      let seed = 11;
      const rnd = (n) => (seed = (seed * 16807) % 2147483647) % n;
      // Elements and the text around them, without the empty text nodes and comments; scope classes and state aside.
      const show = (n) => [...n.childNodes].map((c) => (c.nodeType === 3 ? c.data : c.nodeType === 1 ? `<${c.localName}${c.hidden ? ' hidden' : ''}>${show(c)}</>` : '')).join('');
      const kinds = ['row', 'row', 'row', 'alt', 'two', 'text', 'text', 'h', 'hh', 'arr', 'none'];
      const bad = [];
      for (const wrap of ['', 'box', 'fwd']) {
        for (const pool of [['row'], ['text'], ['h'], kinds, ['end', 'row', 'text', 'none']]) {
          let items = [];
          const live = await mount('us-list', { wrap });
          for (let step = 0; step < 40; step++) {
            const mk = (k) => [k, pool[rnd(pool.length)], `v${rnd(90)}`];
            const free = Array.from({ length: 14 }, (_, k) => k).filter((k) => !items.some((i) => i[0] === k));
            switch (rnd(7)) {
              case 0: items = []; break;
              case 1: items = [...items].reverse(); break;
              case 2: items = [...items].sort(() => rnd(3) - 1); break;
              case 3: items = items.filter(() => rnd(2)); break;
              case 4: items = items.map((i) => (rnd(3) ? i : mk(i[0]))); break;
              case 5: items = [...free.slice(0, 1 + rnd(5)).map(mk), ...items]; break;
              default: items = [...items, ...free.slice(0, 1 + rnd(7)).map(mk)];
            }
            await live.put(items);
            await tick();
            const fresh = await mount('us-list', { wrap });
            await fresh.put(items);
            await tick();
            // (The order inside a named slot follows arrival, not the list: only what is there counts.)
            const parts = (el) => { const all = show(el.shadowRoot); return wrap ? all.replace(/<a>[^<]*<\/>/g, '') + (all.match(/<a>[^<]*/g) || []).sort() : all; };
            const want = parts(fresh), got = parts(live);
            fresh.remove();
            if (want !== got) {
              bad.push({ wrap, pool: pool.length, step, want, got });
              break;
            }
          }
          live.remove();
        }
      }
      return bad;
    });
    assert.deepEqual(bad, []);
  });
});

test('a slotted list of single elements or text holds one node per item', chromiumOnly, async () => {
  await open(async (page) => {
    const r = await page.evaluate(async () => {
      const out = {};
      for (const kind of ['row', 'text']) {
        const el = await mount('us-list', { wrap: 'box' });
        await tick();
        const body = el.shadowRoot.querySelector('.body');
        const before = body.childNodes.length;
        await el.put(Array.from({ length: 200 }, (_, i) => [i, kind, `v${i}`]));
        await tick();
        out[kind] = body.childNodes.length - before;
      }
      return out;
    });
    assert.deepEqual(r, { row: 200, text: 200 });
  });
});

test('a light-DOM host re-rendering does not go through its slotted children', chromiumOnly, async () => {
  await open(async (page) => {
    const r = await page.evaluate(async () => {
      const out = [];
      for (const n of [10, 1000]) {
        const box = await mount('us-box');
        fill(box, n);
        let calls = 0;
        const { contains } = Node.prototype;
        Node.prototype.contains = function (x) { calls++; return contains.call(this, x); };
        await box.bump();
        await tick();
        Node.prototype.contains = contains;
        out.push([calls, box.querySelector('b').textContent, texts(box).length]);
      }
      return out;
    });
    assert.deepEqual(r[0].slice(1), ['1', 10]);
    assert.deepEqual(r[1].slice(1), ['1', 1000]);
    assert.equal(r[1][0], r[0][0], 'the same work whatever the number of children');
    assert.ok(r[0][0] <= 4, `${r[0][0]} contains()`);
  });
});

test('children for two slots, one after the other, are placed without rescanning the rest', chromiumOnly, async () => {
  await open(async (page) => {
    const r = await page.evaluate(async () => {
      const n = 400;
      const box = document.createElement('us-mix');
      for (let i = 0; i < n; i++) box.append(Object.assign(document.createElement('p'), { textContent: i, slot: i % 2 ? 'a' : '' }));
      let steps = 0;
      const d = Object.getOwnPropertyDescriptor(Node.prototype, 'nextSibling');
      Object.defineProperty(Node.prototype, 'nextSibling', { ...d, get() { steps++; return d.get.call(this); } });
      document.querySelector('main').append(box);
      await box.componentOnReady();
      Object.defineProperty(Node.prototype, 'nextSibling', d);
      const kids = [...box.children].map((c) => c.textContent || '|');
      return { steps, ok: kids.join() === [...Array(n).keys()].filter((i) => i % 2).concat('|', [...Array(n).keys()].filter((i) => i % 2 === 0)).join() };
    });
    assert.equal(r.ok, true);
    assert.ok(r.steps < 8 * 400, `${r.steps} siblings visited for 400 children`);
  });
});

test('slotted children still follow their slot out and back in', chromiumOnly, async () => {
  await open(async (page) => {
    const r = await page.evaluate(async () => {
      const box = await mount('us-box');
      fill(box, 4);
      await box.toggle();
      await tick();
      const hidden = [...box.children].filter((c) => c.localName === 'p').map((c) => c.hidden);
      await box.bump(); // a render while the slot is out
      await tick();
      await box.toggle();
      await tick();
      return { hidden, back: texts(box).sort(), shown: [...box.querySelectorAll('p')].every((p) => !p.hidden) };
    });
    assert.deepEqual(r, { hidden: [true, true, true, true], back: ['0', '1', '2', '3'], shown: true });
  });
});

test('children forwarded to an inner host come back to the outer one, hidden, when the inner goes', chromiumOnly, async () => {
  await open(async (page) => {
    const r = await page.evaluate(async () => {
      const el = document.createElement('us-cond');
      el.innerHTML = '<p>1</p><p>2</p>';
      document.querySelector('main').append(el);
      await el.componentOnReady();
      await tick();
      const at = () => [...el.querySelectorAll('p')].map((p) => `${p.parentNode.localName}${p.hidden ? ' hidden' : ''}`);
      const out = [at()];
      await el.bump();
      await tick();
      for (let i = 0; i < 2; i++) {
        await el.toggle();
        await tick();
        out.push(at());
      }
      return out;
    });
    assert.deepEqual(r, [['div', 'div'], ['us-cond hidden', 'us-cond hidden'], ['div', 'div']]);
  });
});

test('a child taken out natively stays out, and the host lets it go', chromiumOnly, async () => {
  await open(async (page) => {
    const r = await page.evaluate(async () => {
      const box = await mount('us-box');
      const [a, b] = fill(box, 2);
      a.remove();
      await box.bump();
      await tick();
      const after = { back: a.isConnected, hidden: a.hidden, texts: texts(box) };
      let max = 0;
      for (let i = 0; i < 500; i++) {
        fill(box, 1)[0].remove();
        max = Math.max(max, box.__slotted.size);
      }
      return { ...after, kept: b.isConnected, max };
    });
    assert.deepEqual({ ...r, max: 0 }, { back: false, hidden: false, texts: ['1'], kept: true, max: 0 });
    assert.ok(r.max < 60, `the host held ${r.max} children, all but one of them gone`);
  });
});

test('a child moved to another light-DOM host stays there when the first renders', chromiumOnly, async () => {
  await open(async (page) => {
    const r = await page.evaluate(async () => {
      const one = await mount('us-box'), two = await mount('us-box');
      const [p] = fill(one, 2);
      two.appendChild(p);
      await one.bump();
      await tick();
      const bumped = [texts(one), texts(two), p.hidden];
      await one.toggle();
      await tick();
      await one.toggle();
      await tick();
      return { bumped, toggled: [texts(one), texts(two)] };
    });
    assert.deepEqual(r, { bumped: [['1'], ['0'], false], toggled: [['1'], ['0']] });
  });
});

test('listeners on window, document and body are off while the component is disconnected', chromiumOnly, async () => {
  await open(async (page) => {
    const r = await page.evaluate(async () => {
      const ping = () => { window.pings = 0; dispatchEvent(new Event('us-ping')); return window.pings; };
      for (let i = 0; i < 50; i++) (await mount('us-win')).remove();
      const leaked = ping();
      const el = await mount('us-win');
      const on = ping();
      const all = () => { el.n = 0; dispatchEvent(new Event('us-ping')); document.dispatchEvent(new Event('us-doc')); document.body.dispatchEvent(new Event('us-kid')); el.dispatchEvent(new Event('us-own')); return el.n; };
      const connected = all();
      el.remove();
      const gone = all();
      document.querySelector('main').append(el);
      return { leaked, on, connected, gone, back: all() };
    });
    // Its own events (10000) reach it connected or not; the page's only while it is connected, once each.
    assert.deepEqual(r, { leaked: 0, on: 1, connected: 1010101, gone: 10000, back: 1010101 });
  });
});
