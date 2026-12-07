import { Component, Prop, h } from '@stencil/core';

@Component({ tag: 'x-card', encapsulation: { type: 'shadow' } })
export class XCard {
  @Prop() heading = '';
  render() {
    return (
      <section>
        <h2>{this.heading}</h2>
        <x-badge label="in card"></x-badge>
      </section>
    );
  }
}
