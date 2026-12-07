import { Component, h } from '@stencil/core';

@Component({ tag: 'x-never', encapsulation: { type: 'shadow' } })
export class XNever {
  render() {
    return <p>never</p>;
  }
}
