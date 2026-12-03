import { Component, h } from '@stencil/core';
import { Record, lib } from './dec';

@Component({ tag: 'trk-card' })
export class TrkCard {
  @Record() model: unknown;
  render() {
    return <b>{lib.store!.get()}</b>;
  }
}
