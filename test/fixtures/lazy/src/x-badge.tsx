import { Component, Prop, h } from '@stencil/core';

@Component({ tag: 'x-badge', encapsulation: { type: 'shadow' } })
export class XBadge {
  @Prop() label = '';
  render() {
    return <span class="badge">{this.label}</span>;
  }
}
