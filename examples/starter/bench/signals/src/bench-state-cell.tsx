import { Component, Host, Prop, State } from '@stencil/core';

/** Its number is a @State, set on the instance (registered in window.__inst). Both runtimes. */
@Component({ tag: 'bench-state-cell', encapsulation: { type: 'shadow' } })
export class BenchStateCell {
  @Prop() label = '';
  @State() n = 0;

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
