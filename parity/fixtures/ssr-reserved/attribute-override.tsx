import { Component, Prop, h } from '@stencil/core';

// An explicit attribute that does not collide, and a collision spelled with `attribute`.
@Component({ tag: 'reserved-override' })
export class ReservedOverride {
  @Prop({ attribute: 'start-id' }) sId?: string;
  @Prop({ attribute: 's-mode' }) variant?: string;
  @Prop() cId?: string;
  @Prop() sMode?: string;
  render() {
    return <div>{this.sId}{this.variant}{this.cId}{this.sMode}</div>;
  }
}
