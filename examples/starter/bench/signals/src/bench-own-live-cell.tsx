import { Component, Host, Prop } from '@stencil/core';
import { signal } from '@stencil/core/signals';

/** Its own Stencil signal, passed to the template (registered in window.__inst). Both runtimes. */
@Component({ tag: 'bench-own-live-cell', encapsulation: { type: 'shadow' } })
export class BenchOwnLiveCell {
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
