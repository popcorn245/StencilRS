import { Component, Prop, h } from '@stencil/core';

/** A count in a pill (Ionic's ion-badge). Shadow DOM. */
@Component({ tag: 'bx-badge', encapsulation: { type: 'shadow' }, styles: ':host{display:inline-block}span{border-radius:8px;padding:2px 6px;background:#3880ff;color:#fff;font:12px/1 sans-serif}' })
export class BxBadge {
  @Prop() count = 0;
  render() {
    return <span>{this.count}</span>;
  }
}
