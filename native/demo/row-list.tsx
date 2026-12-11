import { Component, State, h } from '@stencil/core';

const ADJ = ['pretty', 'large', 'big', 'small', 'tall', 'short', 'long', 'handsome', 'plain', 'quaint', 'clean', 'elegant'];
const NOUN = ['table', 'chair', 'house', 'bbq', 'desk', 'car', 'pony', 'cookie', 'sandwich', 'burger', 'pizza', 'mouse'];
let nextId = 1;
const rows = (n: number) => Array.from({ length: n }, (_, i) => ({ id: nextId++, label: `${ADJ[i % ADJ.length]} ${NOUN[(i * 7) % NOUN.length]}` }));

/** The keyed-list benchmark: 1,000 rows, select, swap, remove, append. */
@Component({
  tag: 'row-list',
  styles: `
    :host { display: flex; flex-direction: column; flex: 1; background-color: #f4f5f8; }
    .app { display: flex; flex-direction: column; flex: 1; min-height: 0; }
    .bar { display: flex; flex-direction: row; flex-wrap: wrap; gap: 8px; padding: 12px; background-color: #ffffff; }
    .bar button { padding: 10px 14px; background-color: #3880ff; color: #ffffff; border-radius: 6px; font-size: 14px; }
    .list { flex: 1; overflow: scroll; }
    .row { display: flex; flex-direction: row; padding: 12px 16px; gap: 12px; background-color: #ffffff; border-bottom: 1px solid #e0e0e0; }
    .row.selected { background-color: #dbe7ff; }
    .id { width: 48px; color: #888888; font-size: 14px; }
    .label { flex: 1; font-size: 16px; }
  `,
})
export class RowList {
  @State() rows = rows(1000);
  @State() selected = 0;

  swap() {
    if (this.rows.length < 999) return;
    const r = this.rows.slice();
    const a = r[1];
    r[1] = r[998];
    r[998] = a;
    this.rows = r;
  }
  append() {
    this.rows = this.rows.concat(rows(1000));
  }
  removeTenth() {
    this.rows = this.rows.filter((_, i) => i % 10 !== 0);
  }
  updateTenth() {
    this.rows = this.rows.map((r, i) => (i % 10 === 0 ? { ...r, label: r.label + ' !!!' } : r));
  }
  replace() {
    this.rows = rows(1000);
  }

  render() {
    return (
      <div class="app">
        <div class="bar">
          <button onClick={() => this.replace()}>Create 1,000</button>
          <button onClick={() => this.append()}>Append 1,000</button>
          <button onClick={() => this.updateTenth()}>Update every 10th</button>
          <button onClick={() => this.swap()}>Swap rows</button>
          <button onClick={() => this.removeTenth()}>Remove every 10th</button>
        </div>
        <div class="list">
          {this.rows.map((r) => (
            <div key={r.id} class={r.id === this.selected ? 'row selected' : 'row'} onClick={() => (this.selected = r.id)}>
              <span class="id">{r.id}</span>
              <span class="label">{r.label}</span>
            </div>
          ))}
        </div>
      </div>
    );
  }
}
