import { Component, Prop, h } from '@stencil/core';

/** The scoped (light DOM) variant of bx-toggle. */
@Component({ tag: 'bxs-toggle', encapsulation: { type: 'scoped' }, styles: 'button{width:44px;height:24px;border-radius:12px;border:0;background:#ccc}button[aria-checked=true]{background:#3880ff}' })
export class BxsToggle {
  @Prop({ mutable: true }) checked = false;
  render() {
    return <button role="switch" aria-checked={this.checked ? 'true' : 'false'} onClick={() => (this.checked = !this.checked)}></button>;
  }
}
