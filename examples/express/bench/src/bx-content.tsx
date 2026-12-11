import { Component, h } from '@stencil/core';

/** The scrolling area of a page (Ionic's ion-content). Shadow DOM, one slot. */
@Component({ tag: 'bx-content', encapsulation: { type: 'shadow' }, styles: ':host{display:block;overflow:auto;height:100%}main{padding:0}' })
export class BxContent {
  render() {
    return (
      <main>
        <slot />
      </main>
    );
  }
}
