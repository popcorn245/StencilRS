import { Component, Prop, h } from '@stencil/core';

@Component({ tag: 'reserved-id' })
export class ReservedId {
  @Prop() sId?: string;
  render() {
    return <div>{this.sId}</div>;
  }
}
