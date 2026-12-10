import { Component, Host, Prop } from '@stencil/core';
import { Signal, signal } from '@popcorn245/stencilrs/signals';

const shared = signal(0);
(window as any).benchTracked = shared;

/** render() reads a shared TC39 signal (.get()) and is tracked via @Signal: a change re-renders every cell. stencilrs only. */
@Component({ tag: 'bench-tracked-cell', encapsulation: { type: 'shadow' } })
export class BenchTrackedCell {
  @Prop() label = '';
  @Signal() own = 0;

  render() {
    return (
      <Host>
        <span class="label">{this.label}</span>
        <b>{shared.get() + this.own}</b>
      </Host>
    );
  }
}
