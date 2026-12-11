import { Component, h } from '@stencil/core';

/** A text label (Ionic's ion-label). Shadow DOM, one slot. */
@Component({ tag: 'bx-label', encapsulation: { type: 'shadow' }, styles: ':host{display:block;flex:1;font:16px sans-serif}' })
export class BxLabel {
  render() {
    return <slot />;
  }
}
