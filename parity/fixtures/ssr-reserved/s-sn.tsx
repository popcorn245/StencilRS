import { Component, Prop, h } from '@stencil/core';

@Component({ tag: 'reserved-sn' })
export class ReservedSn {
  @Prop() sSn?: string;
  render() {
    return <div>{this.sSn}</div>;
  }
}
