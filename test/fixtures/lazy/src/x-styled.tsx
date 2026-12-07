import { Component, h, setMode } from '@stencil/core';

// the mode of an element: its `mode` attribute, else the page's (a real app sets it in its entry, before anything loads)
setMode((el: any) => el.getAttribute?.('mode') || document.documentElement.getAttribute('mode') || 'md');

@Component({ tag: 'x-styled', styleUrls: { ios: 'x-styled.ios.css', md: 'x-styled.md.css' }, encapsulation: { type: 'shadow' } })
export class XStyled {
  render() {
    return <p>styled</p>;
  }
}
