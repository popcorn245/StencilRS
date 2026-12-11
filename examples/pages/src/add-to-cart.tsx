import { Component, Prop, State, h } from '@stencil/core';

@Component({ tag: 'add-to-cart', encapsulation: { type: 'scoped' } })
export class AddToCart {
  @Prop() sku: string = '';
  @State() count = 0;
  render() {
    return <button class="add" onClick={() => this.count++}>Add to cart{this.count ? ` (${this.count})` : ''}</button>;
  }
}
