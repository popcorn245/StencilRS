import { Component, Prop, h } from '@stencil/core';

/** An on/off switch (Ionic's ion-toggle). Shadow DOM; the click handler is what a resumed page wakes it for. */
@Component({ tag: 'bx-toggle', encapsulation: { type: 'shadow' }, styles: ':host{display:inline-block}button{width:44px;height:24px;border-radius:12px;border:0;background:#ccc}button[aria-checked=true]{background:#3880ff}' })
export class BxToggle {
  @Prop({ mutable: true }) checked = false;
  render() {
    return <button role="switch" aria-checked={this.checked ? 'true' : 'false'} onClick={() => (this.checked = !this.checked)}></button>;
  }
}
