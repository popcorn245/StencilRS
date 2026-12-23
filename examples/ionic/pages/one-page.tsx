import { Component, h } from '@stencil/core';
import { Page } from '@popcorn245/stencilrs/page';

// The smallest page: one Ionic tag.
@Page({ route: '/one', resumeData: false })
@Component({ tag: 'one-page', encapsulation: { type: 'scoped' } })
export class OnePage {
  render() {
    return (
      <main>
        <ion-button>One button</ion-button>
      </main>
    );
  }
}
