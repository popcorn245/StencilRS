import { Component, Prop, h } from '@stencil/core';

@Component({ tag: 'review-card', encapsulation: { type: 'scoped' }, styles: 'article{border-top:1px solid #ddd;padding:.5rem 0}' })
export class ReviewCard {
  @Prop() who: string = '';
  @Prop() stars: number = 0;
  @Prop() text: string = '';
  render() {
    return (
      <article>
        <strong>{this.who}</strong> <span class="stars">{'★'.repeat(this.stars)}</span>
        <p>{this.text}</p>
      </article>
    );
  }
}
