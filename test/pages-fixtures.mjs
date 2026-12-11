// Components for the @Page tests (test/pages-*.test.js): compiled with the transform for the string renderer (or the DOM runtime) into a temp dir.
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { transpile } from '../index.js';

export const RUNTIME_URL = pathToFileURL(new URL('../runtime.js', import.meta.url).pathname).href;
export const STRING_URL = pathToFileURL(new URL('../runtime-string.js', import.meta.url).pathname).href;
export const PAGE_URL = pathToFileURL(new URL('../page.js', import.meta.url).pathname).href;

export const SOURCES = {
  'stock-badge': `import { Component, Prop, State, h } from '@stencil/core';
@Component({ tag: 'stock-badge', encapsulation: { type: 'scoped' }, styles: '.b{color:green}' })
export class StockBadge {
  @Prop() level = '';
  @State() n = 0;
  render() { return <button class="b" onClick={() => this.n++}>{this.level}:{this.n}</button>; }
}`,
  'plain-note': `import { Component, Prop, h } from '@stencil/core';
@Component({ tag: 'plain-note', encapsulation: { type: 'shadow' } })
export class PlainNote { @Prop() text = ''; render() { return <p>{this.text}</p>; } }`,
  'cart-count': `import { Component, Prop, State, h } from '@stencil/core';
@Component({ tag: 'cart-count', encapsulation: { type: 'scoped' } })
export class CartCount {
  @Prop() count = 0;
  @State() open = false;
  render() { return <a href="/cart" onClick={() => (this.open = !this.open)}>{this.count}{this.open ? ' (open)' : ''}</a>; }
}`,
};

/** The product page: static data, a stock badge and a cart link as holes, a list in the body of one, and a fallback. */
export const PRODUCT_PAGE = `import { Component, Prop, h } from '@stencil/core';
import { Page, Dynamic } from '@popcorn245/stencilrs/page';
@Page({ route: '/products/:id' })
@Component({ tag: 'product-page', encapsulation: { type: 'shadow' } })
export class ProductPage {
  @Prop() data: any;
  @Prop() params: any;
  render() {
    const p = this.data.product;
    return (
      <main>
        <h1>{p.name}</h1>
        <plain-note text={p.blurb} />
        <Dynamic load={(rq: any) => ({ level: rq.level ?? 'low', eta: 3 })} fallback={<span class="skeleton">Checking stock</span>}>
          {(s: any) => <stock-badge level={s.level} />}
        </Dynamic>
        <ul>{p.tags.map((t: string) => <li>{t}</li>)}</ul>
        <Dynamic load={(rq: any) => ({ count: rq.count ?? 0, items: [1, 2] })}>
          {(c: any) => <p class="cart">{c.items.map((i: number) => <i>{i}</i>)}<cart-count count={c.count} /><cart-count count={c.count + 1} /></p>}
        </Dynamic>
        <footer>{p.name} footer</footer>
      </main>
    );
  }
}`;

/** Compiles the sources into a temp dir for `runtimeUrl`; returns `{ dir, urls, load }`. */
export function writeBundle(runtimeUrl, extra = {}, { pages = {} } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'rs-pages-'));
  mkdirSync(dir, { recursive: true });
  const urls = [];
  for (const [tag, src] of Object.entries({ ...SOURCES, ...extra })) {
    const { code, diagnostics } = transpile(src, { file: `${tag}.tsx`, componentExport: 'stencilrs' });
    const errors = diagnostics.filter((d) => d.level === 'error');
    if (errors.length) throw new Error(`${tag}: ${errors.map((d) => d.message).join('\n')}`);
    const file = join(dir, `${tag}.mjs`);
    writeFileSync(file, code.replaceAll('"@popcorn245/stencilrs/runtime"', JSON.stringify(runtimeUrl)).replaceAll('"@popcorn245/stencilrs/page"', JSON.stringify(PAGE_URL)));
    urls.push(pathToFileURL(file).href);
  }
  void pages;
  return { dir, urls, load: () => Promise.all(urls.map((u) => import(u))) };
}
