import { Component, Prop, State, h } from '@stencil/core';

@Component({ tag: 'stock-badge', encapsulation: { type: 'scoped' }, styles: '.badge{display:inline-block;padding:.1rem .5rem;border-radius:1rem;background:#dfd}.badge.low{background:#fed}.badge.out{background:#fdd}' })
export class StockBadge {
  @Prop() level: string = 'in-stock';
  @Prop() units: number = 0;
  @State() watching = false;
  render() {
    return (
      <button class={{ badge: true, [this.level]: true }} onClick={() => (this.watching = !this.watching)}>
        {this.level === 'out' ? 'Out of stock' : `${this.units} left`}
        {this.watching ? ' (watching)' : ''}
      </button>
    );
  }
}
