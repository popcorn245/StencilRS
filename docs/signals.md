# `@Signal()`: TC39 Signals in components

This is stencilrs's supported signals path. The API follows the
[TC39 Signals proposal](https://github.com/tc39/proposal-signals), which is at Stage 1, so it is not
a standard yet. It uses [`signal-polyfill`](https://www.npmjs.com/package/signal-polyfill), the
proposal authors' reference polyfill, which ships with stencilrs. If the proposal changes, stencilrs
follows it.

Stencil 5 has its own signals too (`@stencil/core/signals`, Preact-based). They also bind in
templates on the stencilrs runtime, so both work. Use these for TC39 interop, microtask batching
(10 writes make one DOM update) and `render()` tracking of shared stores, which Stencil's runtime
does not do.

## Setup

Turn it on in the Vite plugin. There is nothing to install:

```ts
export default defineConfig({ plugins: [stencilrs({ signals: true })] });
```

With `signals: true` the plugin bundles the polyfill (the project's own copy if it has one, else the one
shipped with stencilrs) and loads `signals.js` once in the app, so signals passed to a template are bound
without importing it anywhere. Without it, importing `@popcorn245/stencilrs/signals` fails the build with
"signals are off: set `signals: true` in stencilrs() in your Vite config".

```tsx
import { Component, Prop } from '@stencil/core';
import { Computed, Signal, signal } from '@popcorn245/stencilrs/signals';

export const total = signal(0); // a plain TC39 Signal.State, shareable with anything

@Component({ tag: 'my-counter', encapsulation: { type: 'shadow' } })
export class MyCounter {
  @Prop() step = 1;
  @Signal() count = 0;                                   // Signal.State per instance
  @Computed() get doubled() { return this.count * 2; }   // Signal.Computed per instance

  render() {
    return <button onClick={() => { this.count += this.step; total.set(total.get() + 1); }}>
      {this.count} / {this.doubled} / {total.get()}
    </button>;
  }
}
```

## What it does

| Piece | Behaviour |
|---|---|
| `@Signal(options?)` | The field reads and writes a `Signal.State` (`options` are its `equals`). |
| `@Computed(options?)` | The getter is cached in a `Signal.Computed`. It recomputes when a signal it read changes, and after each render, so a getter that reads a `@Prop` or `@State` stays current. |
| Rendering | `render()` runs inside a `Signal.Computed`, watched by a `Signal.subtle.Watcher` of its own while the element is connected (a shared one would go through every signal on the page for each write and removal). Writing any signal that render read (its own fields, or a shared store) schedules `forceUpdate` on a microtask, so several writes make one render. `@Prop`/`@State` re-render as before. |
| `signalOf(el, 'count')` | The `Signal.State` (or `Signal.Computed`) behind a field. Other frameworks can read and write it directly. |
| `signal()`, `computed()`, `Signals` | Factories and the `Signal` namespace from the same polyfill copy. Use these so stores and components share one signal graph. |
| Disconnect | The watcher stops watching, so a long-lived store doesn't keep a removed element alive. On reconnect it watches again and re-renders once. |
| SSR | `render()` runs plainly on the server (`Build.isBrowser` is false), with no watcher. A store defined at module level is shared across requests, so keep per-request data out of it. |

## Which one to use: `@Prop`, `@State`, `@Signal()` or a signal in the template

| Use | When | What a change costs |
|---|---|---|
| `@Prop` | The value comes from outside: an attribute, a parent, a framework binding. It's part of the element's public API (typed, documented, reflectable, `@Watch`able). | The component re-renders. |
| `@State` | Private state that only this component changes and only its own `render()` shows. | The component re-renders. |
| `@Signal()` field | Private state you also want to read outside `render()` and keep exact: it can feed `@Computed()` getters, be read with `signalOf()` by other code or frameworks, and re-render only when `render()` actually read it. | The component re-renders, plus signal bookkeeping (about 0.7 µs per component). |
| A signal in the template (`{count}`) | A value many components show, or one that changes often (a ticker, a live count, a selection). | No component renders. Only the text or attribute that shows it changes. |

Rules of thumb:

- Start with `@Prop` for inputs and `@State` for private state. They are the cheapest way to re-render one component, and other Stencil code understands them.
- Use `@Signal()` when a value needs `@Computed()` caching or must be shared by reference. It costs a little more than `@State` per render, still less than `@State` on Stencil's runtime.
- Put a signal straight in the template when the same value shows in many places or changes many times a second. It skips `render()` altogether.
- Several writes to TC39 signals in a row make one update. Stencil's signals update on every write unless you wrap the writes in `batch()`.

Measured with `examples/starter/bench/signals/members.mjs` (1,000 cells each showing its own number,
median of 21, Chromium, 4 vCPU cloud container). `work` is the time spent applying the change.
`shown` (in brackets) is the time from the write until the page shows it. Stencil's runtime waits
for the next animation frame before it renders, which is most of its `shown` time.

| 1,000 cells, ms: work (shown) | Stencil's runtime | stencilrs |
|---|---:|---:|
| One cell changes, any kind | 0.1 (about 9.5 for `@Prop`/`@State`, 0.1 for a signal) | 0.1 to 0.2 (0.1 to 0.2) |
| Every cell changes: `@Prop` | 4.2 (18.6) | 2.8 (2.8) |
| Every cell changes: `@State` | 5.2 (20.5) | 2.5 (2.4) |
| Every cell changes: `@Signal()` field | n/a | 3.2 (3.1) |
| Every cell changes: its own Stencil signal in the template | 1.0 (1.0) | 1.0 (1.0) |
| Every cell changes: its own TC39 signal in the template | n/a | 1.4 (1.4) |

When one signal is shown by all 1,000 cells, see the numbers in the next section: ten writes in a
row cost 0.4 ms with a TC39 signal and 2.7 ms with Stencil's.

## A signal passed to the template

On the stencilrs runtime (`runtime: 'stencilrs'`), a signal written into JSX as it is follows
that spot. `{count}` instead of `{count.get()}`:

```tsx
import { signal, computed } from '@popcorn245/stencilrs/signals';

export const count = signal(0);
const tone = computed(() => (count.get() % 2 ? 'odd' : 'even'));

// in a component's render():
<button class={tone} onClick={() => count.set(count.get() + 1)}>{count}</button>
```

The text node and the `class` are set when the signal changes. `render()` does not run, so
`componentWillRender`/`componentDidRender` don't fire for it. The component needs no `@Signal()`
field for this: it reads nothing in `render()`.

| | Behaviour |
|---|---|
| Where | A child (`{count}`) and any attribute, property, `class` or `style` value, in a component's JSX and in the templates of functional components and helpers. Not in the props of `h()` called directly. |
| Which signals | TC39 signals from this module, and Stencil 5's own (`@stencil/core/signals`): anything with `peek()` and `subscribe()`. |
| Batching | TC39 signals apply on a microtask, so several writes make one DOM update. Stencil's apply at once, or at the end of their `batch()`. |
| Lifetime | A binding ends when the part gets another value or its nodes are removed. It pauses while the component is disconnected, and catches up on reconnect. |
| SSR | The server writes the current value and watches nothing. On the client the component hydrates on load (`s-rh`), keeping the server's nodes, so the binding exists from the start. |
| Stencil's runtime | Stencil 5 binds its own signals in JSX the same way (`vdomSignals`), so `{count}` with `@stencil/core/signals` is the same source on both runtimes. A TC39 signal in JSX is not bound there. |

Numbers (`examples/starter/bench/signals`, 1,000 shadow components, median of 21, ms from the
write until every cell shows it, warm; Stencil 5.0.0-rc.19):

| | Stencil's runtime, Stencil signal | stencilrs, Stencil signal | stencilrs, TC39 signal |
|---|---:|---:|---:|
| 1 write | 0.31 | 0.28 | 0.34 |
| 10 writes in a row | 2.7 | 2.7 | 0.4 |
| First change on a fresh page | 1.1 | 0.6 | 0.9 |
| Create 1,000 bound cells | 18.6 | 11.6 | 11.2 |
| A store read in `render()`, each renders | 14.2 (`@stencil/store`) | 1.5 (`@stencil/store`) | 3.3 (tracked `render()`) |

One write is the cost of writing 1,000 text nodes on any runtime. TC39 signals batch on a microtask,
so ten writes cost what one does. Stencil's runtime (rc.19) keeps a subscriber for every removed
cell, so its writes slow as a page adds and removes components (`bench/signals/leak-probe.mjs`:
4.7 ms after 12 refills of 1,000 cells, against 0.4 ms on stencilrs). The binding code adds about
0.4 KB gzip to the runtime.

## How it compiles

`@Signal()` is an ordinary decorator that is not Stencil's own, so it is lowered like any other
(see [decorators.md](decorators.md) for the rules and the order): `@Signal() count = 0` becomes
`this["count"] = 0` in the constructor (whatever `useDefineForClassFields` says, because a class
field would shadow the accessor) and `__rs_decorate([Signal()], Cmp.prototype, "count", void 0)`
after the class, which is what TypeScript's legacy decorators emit. `@Computed()` goes through the
same path as a getter decorator. Nothing about the import path is special. Components with no
decorator of their own compile exactly as before (parity is unchanged).

## Limits

- Only a component with a `@Signal()` or `@Computed()` member has its `render()` tracked. A component with neither that reads a store (`total.get()`) in `render()` does not re-render when the store changes. Pass the signal itself (`{total}`, above), give the component a decorated member, or call `track(proto)` from a decorator of your own (it is idempotent, so a library decorator can call it without importing anything else from here).
- Don't write a signal inside `render()`. The polyfill (0.2.3) allows it, but the write happens inside the tracked render, so it is a render loop waiting to happen. Stencil warns about the same thing for `@State`.
- A `@Signal()` field is not a Stencil member: it has no attribute, no `@Watch`, no `componentShouldUpdate` entry, and it isn't in `components.d.ts`.
- A `@Signal()` write that `render()` never read does not re-render. That's finer-grained than `@State`, and it's intended.
- `@Computed()` read outside a render can be stale with respect to a `@Prop` changed since the last render.
- One polyfill copy per page is needed. The Vite plugin resolves this module's `@stencil/core` from the project root, and `signal-polyfill` from the project if it has a copy, else the shipped one, to keep that true for linked installs.
