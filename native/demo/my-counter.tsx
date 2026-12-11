import { Component, Prop, State, h } from '@stencil/core';

@Component({
  tag: 'my-counter',
  styles: `
    :host { display: flex; flex-direction: column; padding: 24px; gap: 12px; }
    .count { font-size: 48px; color: #222; }
    button { padding: 12px 20px; background-color: #3880ff; color: #fff; border-radius: 8px; }
  `,
})
export class MyCounter {
  @Prop() step = 1;
  @State() count = 0;
  render() {
    return (
      <div class="box">
        <span class="count">{this.count}</span>
        <button onClick={() => (this.count += this.step)}>Add {this.step}</button>
      </div>
    );
  }
}
