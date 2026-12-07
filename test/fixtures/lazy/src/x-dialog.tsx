import { Component, Method, h } from '@stencil/core';

// Not written in any template: a controller creates it, after `customElements.whenDefined`, as Ionic's overlays do.
@Component({ tag: 'x-dialog', encapsulation: { type: 'shadow' } })
export class XDialog {
  @Method() async present() {
    return 'presented';
  }
  render() {
    return <p>dialog</p>;
  }
}
