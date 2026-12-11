import { Component, h } from '@stencil/core';

/** A list (Ionic's ion-list). Shadow DOM, one slot. */
@Component({ tag: 'bx-list', encapsulation: { type: 'shadow' }, styles: ':host{display:block;background:#fff}' })
export class BxList {
  render() {
    return <slot />;
  }
}
