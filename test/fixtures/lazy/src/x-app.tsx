import { Component, h } from '@stencil/core';

@Component({ tag: 'x-app', encapsulation: { type: 'shadow' } })
export class XApp {
  render() {
    return (
      <div>
        <x-card heading="Card"></x-card>
        <x-badge label="app"></x-badge>
      </div>
    );
  }
}
