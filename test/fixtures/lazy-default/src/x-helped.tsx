import { Component, h } from '@stencil/core';

@Component({ tag: 'x-helped', encapsulation: { type: 'shadow' } })
export class XHelped {
  render() {
    return <p>helped</p>;
  }
}
