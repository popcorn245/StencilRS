import { Component, Prop, h } from '@stencil/core';

/** The scoped (light DOM) variant of bx-list: `rows` rows of bxs-item, each with a label, a badge and a toggle (every third one checked). */
@Component({ tag: 'bxs-list', encapsulation: { type: 'scoped' }, styles: '.list{background:#fff}' })
export class BxsList {
  @Prop() rows = 50;
  render() {
    return (
      <div class="list">
        {Array.from({ length: this.rows }, (_, i) => (
          <bxs-item key={i} label={`Item ${i + 1}`} count={i + 1} checked={i % 3 === 0}></bxs-item>
        ))}
      </div>
    );
  }
}
