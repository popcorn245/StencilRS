import { Component, Event, EventEmitter, h } from '@stencil/core';

// Emits as it connects, as `ion-title` does for the `ion-toolbar` around it. Its name sorts before its parent's.
@Component({ tag: 'x-aemit', encapsulation: { type: 'shadow' } })
export class XAemit {
  @Event() hello!: EventEmitter<void>;
  connectedCallback() {
    this.hello.emit();
  }
  render() {
    return <p>emit</p>;
  }
}
