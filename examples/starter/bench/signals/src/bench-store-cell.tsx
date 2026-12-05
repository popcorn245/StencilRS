import { Component, Host, Prop } from '@stencil/core';
import { createStore } from '@stencil/store';

const store = createStore({ n: 0 });
(window as any).benchStore = store.state;

/** Reads a shared @stencil/store value in render(): a change re-renders every cell. Both runtimes. */
@Component({ tag: 'bench-store-cell', encapsulation: { type: 'shadow' } })
export class BenchStoreCell {
  @Prop() label = '';

  render() {
    return (
      <Host>
        <span class="label">{this.label}</span>
        <b>{store.state.n}</b>
      </Host>
    );
  }
}
