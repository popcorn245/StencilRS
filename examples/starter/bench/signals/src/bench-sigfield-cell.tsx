import { Component, Host, Prop } from '@stencil/core';
import { Signal } from '@popcorn245/stencilrs/signals';

/** Its number is a @Signal() field, set on the instance (registered in window.__inst). stencilrs only. */
@Component({ tag: 'bench-sigfield-cell', encapsulation: { type: 'shadow' } })
export class BenchSigfieldCell {
  @Prop() label = '';
  @Signal() n = 0;

  componentWillLoad() {
    ((window as any).__inst ||= []).push(this);
  }

  render() {
    return (
      <Host>
        <span class="label">{this.label}</span>
        <b>{this.n}</b>
      </Host>
    );
  }
}
