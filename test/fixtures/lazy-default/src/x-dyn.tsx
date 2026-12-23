import { Component, h } from '@stencil/core';

@Component({ tag: 'x-dyn', encapsulation: { type: 'shadow' } })
export class XDyn {
  render() {
    return <p>dyn</p>;
  }
}
