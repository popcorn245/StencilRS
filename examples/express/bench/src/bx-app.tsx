import { Component, h } from '@stencil/core';

/** The app shell (Ionic's ion-app). Shadow DOM, one slot. */
@Component({ tag: 'bx-app', encapsulation: { type: 'shadow' }, styles: ':host{display:block;height:100vh}' })
export class BxApp {
  render() {
    return <slot />;
  }
}
