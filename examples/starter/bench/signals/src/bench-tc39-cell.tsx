import { Component, Host, Prop } from '@stencil/core';
import { signal } from '@popcorn245/stencilrs/signals';

const tick = signal(0);
(window as any).benchTc39 = tick;

/** A TC39 signal passed to the template ({tick}): a change renders no component. stencilrs only. */
@Component({ tag: 'bench-tc39-cell', encapsulation: { type: 'shadow' } })
export class BenchTc39Cell {
  @Prop() label = '';

  render() {
    return (
      <Host>
        <span class="label">{this.label}</span>
        <b>{tick}</b>
      </Host>
    );
  }
}
