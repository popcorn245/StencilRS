import { Component, Element, Listen, h } from '@stencil/core';

@Component({ tag: 'x-listen', encapsulation: { type: 'shadow' } })
export class XListen {
  @Element() el!: HTMLElement;
  @Listen('hello')
  onHello() {
    this.el.dataset.heard = 'yes';
  }
  render() {
    return <slot></slot>;
  }
}
