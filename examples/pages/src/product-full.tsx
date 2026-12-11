import { Component, Prop, h } from '@stencil/core';
import { PRODUCTS } from './db';

// The same page without @Page: everything rendered per request, in one string (the baseline of bench/bench.mjs).
// The product is looked up here (a server render has the data module); the stock arrives as attributes, awaited before the render.
@Component({ tag: 'product-full', encapsulation: { type: 'scoped' } })
export class ProductFull {
  @Prop() pid: string = '1';
  @Prop() level: string = 'in-stock';
  @Prop() units: number = 0;
  @Prop() days: number = 2;
  render() {
    const p = PRODUCTS[this.pid];
    return (
      <main>
        <h1>{p.name}</h1>
        <stock-badge level={this.level} units={this.units} />
        <p class="price">${p.price}</p>
        <p>{p.blurb}</p>
        <add-to-cart sku={p.id} />
        <ul class="tags">{p.tags.map((t: string) => <li>{t}</li>)}</ul>
        <section class="reviews">
          {p.reviews.map((r: any) => <review-card who={r.who} stars={r.stars} text={r.text} />)}
        </section>
        <p class="eta">Delivery in {this.days} days</p>
      </main>
    );
  }
}
