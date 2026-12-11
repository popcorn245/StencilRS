import { Component, Prop, h } from '@stencil/core';
import { Dynamic, Page, notFound } from '@popcorn245/stencilrs/page';
import { PRODUCTS, deliveryDays, stockFor } from './db';

// `load` runs at build time for each path of `prerender`; the shell (everything outside <Dynamic>) is written to disk.
// Only the stock badge depends on the request (a region cookie), so it is the one streamed part.
@Page({ route: '/products/:id', prerender: () => Object.keys(PRODUCTS).map((id) => ({ id })), resumeData: false })
@Component({ tag: 'product-page', encapsulation: { type: 'scoped' }, styles: 'main{font-family:sans-serif;max-width:40rem;margin:auto}main > h1 + stock-badge{margin-left:.5rem}' })
export class ProductPage {
  @Prop() data: any;
  @Prop() params: any;
  static load({ params }: any) {
    return PRODUCTS[params.id] ?? notFound();
  }
  static head({ data }: any) {
    return { title: `${data.name} | Shop`, meta: [{ name: 'description', content: data.blurb }] };
  }
  render() {
    const p = this.data;
    return (
      <main>
        <h1>{p.name}</h1>
        <Dynamic
          load={async (rq: any) => stockFor(p.id, rq.cookies.get('region') ?? 'eu', Number(rq.cookies.get('delay') ?? 20))}
          fallback={<span class="skeleton">Checking stock</span>}
          error={<span class="unknown">Stock unknown</span>}
          timeout={1500}
        >
          {(s: any) => <stock-badge level={s.level} units={s.units} />}
        </Dynamic>
        <p class="price">${p.price}</p>
        <p>{p.blurb}</p>
        <add-to-cart sku={p.id} />
        <ul class="tags">{p.tags.map((t: string) => <li>{t}</li>)}</ul>
        <section class="reviews">
          {p.reviews.map((r: any) => <review-card who={r.who} stars={r.stars} text={r.text} />)}
        </section>
        {/* out of order: the shell and the stock go first, this one is written whenever it is ready, and swapped in */}
        <Dynamic defer load={async (rq: any) => ({ days: await deliveryDays(rq.cookies.get('region') ?? 'eu', Number(rq.cookies.get('eta') ?? 60)) })} fallback={<p class="eta">Estimating delivery</p>}>
          {(d: any) => <p class="eta">Delivery in {d.days} days</p>}
        </Dynamic>
      </main>
    );
  }
}
