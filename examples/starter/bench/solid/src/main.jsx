import { render } from 'solid-js/web';
import { createEffect, createSignal, For } from 'solid-js';

const A = ['pretty', 'large', 'big', 'small', 'tall', 'short', 'long', 'handsome', 'plain', 'quaint'];
const C = ['red', 'yellow', 'blue', 'green', 'pink', 'brown', 'purple', 'white', 'black', 'orange'];
const N = ['table', 'chair', 'house', 'bbq', 'desk', 'car', 'pony', 'cookie', 'sandwich', 'burger'];
let nextId = 1;
let seed = 1;
const rand = (n) => (seed = (seed * 16807) % 2147483647) % n;
const build = (count) => Array.from({ length: count }, () => ({ id: nextId++, label: `${A[rand(10)]} ${C[rand(10)]} ${N[rand(10)]}` }));

// The same table as ../src/bench-table.tsx. Rows are immutable objects, as there: `update` replaces a row object, which
// Solid's <For> treats as a new row (the idiomatic Solid table would put the label in a signal; this keeps the data the same).
const [rows, setRows] = createSignal([]);
const [selected, setSelected] = createSignal(-1);
const Table = () => (
  <table class="table">
    <tbody>
      <For each={rows()}>
        {(row) => (
          <tr class={row.id === selected() ? 'danger' : ''}>
            <td class="col-md-1">{row.id}</td>
            <td class="col-md-4"><a onClick={() => setSelected(row.id)}>{row.label}</a></td>
            <td class="col-md-1"><a onClick={() => setRows(rows().filter((r) => r.id !== row.id))}><span class="remove" aria-hidden="true">x</span></a></td>
            <td class="col-md-6"></td>
          </tr>
        )}
      </For>
    </tbody>
  </table>
);

const ready = function () { return Promise.resolve(this); };
customElements.define('bench-table', class extends HTMLElement {
  connectedCallback() { render(Table, this.attachShadow({ mode: 'open' })); }
  componentOnReady = ready;
});

// The same cell as ../src/bench-cell.tsx: two props, the host's class follows `value`.
customElements.define('bench-cell', class extends HTMLElement {
  #value = createSignal(0);
  #label = createSignal('');
  get value() { return this.#value[0](); }
  set value(v) { this.#value[1](v); }
  get label() { return this.#label[0](); }
  set label(v) { this.#label[1](v); }
  componentOnReady = ready;
  connectedCallback() {
    if (this.shadowRoot) return;
    const root = this.attachShadow({ mode: 'open' });
    render(() => {
      createEffect(() => this.classList.toggle('odd', this.value % 2 === 1));
      return [<span class="label">{this.label}</span>, <b>{this.value}</b>];
    }, root);
  }
});

window.bench = {
  run: (n) => setRows(build(n)),
  add: (n) => setRows(rows().concat(build(n))),
  update: () => setRows(rows().map((r, i) => (i % 10 === 0 ? { ...r, label: r.label + ' !!!' } : r))),
  select: (i) => setSelected(rows()[i].id),
  swap: () => {
    const r = rows();
    if (r.length > 998) {
      const s = r.slice();
      const t = s[1];
      s[1] = s[998];
      s[998] = t;
      setRows(s);
    }
  },
  remove: (i) => setRows(rows().filter((_, j) => j !== i)),
  clear: () => setRows([]),
};
