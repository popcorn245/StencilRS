import { Component, Prop, h } from '@stencil/core';

@Component({ tag: 'x-kid', encapsulation: { type: 'shadow' } })
export class XKid {
  @Prop() value = 'unset';
  render() {
    return <b>{this.value}</b>;
  }
}
