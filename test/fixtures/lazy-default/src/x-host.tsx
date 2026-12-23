import { Component, h } from '@stencil/core';

import { Helped } from './helper';

@Component({ tag: 'x-host', encapsulation: { type: 'shadow' } })
export class XHost {
  render() {
    // A tag no template names: only the virtual DOM knows it, when it creates the element in the shadow root.
    const Dyn = ['x', 'dyn'].join('-') as any;
    return (
      <div>
        <Helped />
        <Dyn></Dyn>
      </div>
    );
  }
}
