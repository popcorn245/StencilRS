import { Component, Prop, h } from '@stencil/core';

/** The scoped (light DOM) variant of bx-item: a row with its label, a badge and a toggle. */
@Component({ tag: 'bxs-item', encapsulation: { type: 'scoped' }, styles: '.item{display:flex;align-items:center;gap:8px;padding:8px 16px;border-bottom:1px solid #ddd}.label{flex:1;font:16px sans-serif}' })
export class BxsItem {
  @Prop() label = '';
  @Prop() count = 0;
  @Prop() checked = false;
  render() {
    return (
      <div class="item">
        <span class="label">{this.label}</span>
        <bxs-badge count={this.count}></bxs-badge>
        <bxs-toggle checked={this.checked}></bxs-toggle>
      </div>
    );
  }
}
