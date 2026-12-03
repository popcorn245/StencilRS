import { Component, h } from '@stencil/core';

/** `<label for>` and `aria-labelledby` pointing at the host reach the inner input. */
@Component({
  tag: 'reference-target',
  encapsulation: { type: 'shadow', delegatesFocus: true, referenceTarget: ' inner ' },
})
export class ReferenceTarget {
  render() {
    return <input id="inner" />;
  }
}
