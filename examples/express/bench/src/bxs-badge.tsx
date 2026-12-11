import { Component, Prop, h } from '@stencil/core';

/** The scoped (light DOM) variant of bx-badge. */
@Component({ tag: 'bxs-badge', encapsulation: { type: 'scoped' }, styles: 'span{border-radius:8px;padding:2px 6px;background:#3880ff;color:#fff;font:12px/1 sans-serif}' })
export class BxsBadge {
  @Prop() count = 0;
  render() {
    return <span>{this.count}</span>;
  }
}
