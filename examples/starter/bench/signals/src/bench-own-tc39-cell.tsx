import { Component, Host, Prop } from '@stencil/core';
import { signal } from '@popcorn245/stencilrs/signals';

/** Its own TC39 signal, passed to the template (registered in window.__inst). stencilrs only. */
@Component({ tag: 'bench-own-tc39-cell', encapsulation: { type: 'shadow' } })
export class BenchOwnTc39Cell {
  @Prop() label = '';
  n = signal(0);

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
