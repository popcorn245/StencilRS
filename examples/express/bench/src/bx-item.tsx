import { Component, h } from '@stencil/core';

/** A list row (Ionic's ion-item): the label in the middle, whatever has `slot="end"` after it. Shadow DOM, two slots. */
@Component({ tag: 'bx-item', encapsulation: { type: 'shadow' }, styles: ':host{display:block;border-bottom:1px solid #ddd}.item{display:flex;align-items:center;gap:8px;padding:8px 16px}' })
export class BxItem {
  render() {
    return (
      <div class="item">
        <slot />
        <slot name="end" />
      </div>
    );
  }
}
