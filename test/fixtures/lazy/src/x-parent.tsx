import { Component, Element, h } from '@stencil/core';

// Sets a prop on its children in componentWillLoad, as ion-tabs does on ion-tab: they have to be defined by then.
@Component({ tag: 'x-parent', encapsulation: { type: 'shadow' } })
export class XParent {
  @Element() el!: HTMLElement;
  componentWillLoad() {
    this.el.querySelectorAll('x-kid').forEach((kid: any, i) => (kid.value = `set-${i}`));
  }
  render() {
    return <slot></slot>;
  }
}
