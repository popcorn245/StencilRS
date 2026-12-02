import { Component, h } from '@stencil/core';

@Component({
  tag: 'diag-reference-target-empty',
  encapsulation: { type: 'shadow', referenceTarget: '  ' },
})
export class DiagReferenceTargetEmpty {
  render() {
    return <input id="inner" />;
  }
}
