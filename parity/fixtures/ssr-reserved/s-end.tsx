import { Component, Prop, h } from '@stencil/core';

@Component({ tag: 'reserved-end' })
export class ReservedEnd {
  @Prop() sEnd?: boolean;
  render() {
    return <div>{String(this.sEnd)}</div>;
  }
}
