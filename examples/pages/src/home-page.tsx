import { Component, Prop, h } from '@stencil/core';
import { Page } from '@popcorn245/stencilrs/page';
import { PRODUCTS } from './db';

// No <Dynamic>: a page of static data is a file, served with ETag and precompressed copies.
@Page({ route: '/', resumeData: false })
@Component({ tag: 'home-page', encapsulation: { type: 'scoped' } })
export class HomePage {
  @Prop() data: any;
  static load() {
    return Object.values(PRODUCTS).map((p) => ({ id: p.id, name: p.name }));
  }
  render() {
    return (
      <main>
        <h1>Shop</h1>
        <ul>{this.data.map((p: any) => <li><a href={`/products/${p.id}`}>{p.name}</a></li>)}</ul>
      </main>
    );
  }
}
