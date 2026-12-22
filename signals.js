// `@Signal()` and `@Computed()` for Stencil components, on TC39 Signals
// (https://github.com/tc39/proposal-signals, Stage 1, which this follows) through `signal-polyfill` (shipped with stencilrs).
// Enable it with `stencilrs({ signals: true })` in your Vite config: no separate install.
//
//   import { Signal, Computed } from '@popcorn245/stencilrs/signals';
//
//   @Signal() count = 0;                              // a Signal.State per instance
//   @Computed() get doubled() { return this.count * 2; } // a Signal.Computed per instance
//
// A component with a `@Signal()` field re-renders when any signal its `render()` read changes:
// its own fields, and any other TC39 signal (a store shared across components or frameworks).
// Its `render()` runs inside a `Signal.Computed` that a `Signal.subtle.Watcher` watches while the
// element is connected; a change schedules `forceUpdate` on a microtask, so several writes make
// one render. Writes to a signal nothing rendered from don't re-render.
//
// stencilrs compiles `@Signal() x = v` to `this.x = v` in the constructor plus
// `__rs_decorate([Signal()], Cmp.prototype, "x", void 0)` after the class (`Signal()(Cmp.prototype, "x")`),
// as TypeScript's legacy decorators do. See docs/decorators.md.
import { Build, forceUpdate } from '@stencil/core';
import { Signal as TC39 } from 'signal-polyfill';

export { TC39 as Signals };

/** A TC39 `Signal.State`, from the same polyfill copy the decorators use. */
export const signal = (value, options) => new TC39.State(value, options);
/** A TC39 `Signal.Computed`, from the same polyfill copy the decorators use. */
export const computed = (fn, options) => new TC39.Computed(fn, options);

// The stencilrs runtime binds a signal passed as a part's value (`{count}`) to that part: see
// "Signals bound to parts" in runtime.js. Bindings are grouped per source signal: one Computed
// reads the signal and hands its value to every part bound to it, so a write costs one
// computed run plus one cheap call per part, not a computed per part. What changed is flushed on
// a microtask, so several writes make one DOM update.
//
// Each watched Computed has a watcher of its own: a shared one finds what changed, and what to
// unwatch, by going through everything it watches, so a write cost O(signals on the page) and
// taking a list of them down cost that per row.
/** `watch(c)` calls `run(c)` a microtask after `c` changed (those that changed together in the order they were watched); returns the watcher, for `unwatch`. */
const watching = (run) => {
  let pending = [];
  let seq = 0;
  const flush = () => {
    const ws = pending.sort((a, b) => a.i - b.i);
    pending = [];
    for (const w of ws) {
      if (w.c === null) continue; // unwatched since
      w.watch(); // re-arm the notification
      run(w.c);
    }
  };
  // Called synchronously inside a write; reading or writing signals is not allowed here.
  function notify() {
    if (pending.push(this) === 1) queueMicrotask(flush);
  }
  return (c) => {
    const w = new TC39.subtle.Watcher(notify);
    w.i = seq++;
    w.c = c;
    w.watch(c);
    return w;
  };
};
const unwatch = (w) => {
  w.unwatch(w.c);
  w.c = null;
};
const watchBinding = watching((c) => {
  try {
    c.get();
  } catch (e) {
    console.error(e);
  }
});
/**
 * signal → { fn: the one apply callback (fns null), or fns: Set of them (fn null), w: the watcher
 * of its Computed, v: the value being delivered } (gone when empty). A signal of its own is the
 * common case and gets no Set: it is made when a second part joins, dropped when back to one.
 */
const groups = new Map();
const run = (fn, v) => {
  try {
    fn(v);
  } catch (e) {
    console.error(e);
  }
};
const parts = {
  is: (v) => v instanceof TC39.State || v instanceof TC39.Computed,
  /** Applies the signal's value now and after each change; returns how to stop. */
  watch(signal, apply) {
    // On the server a render happens once: nothing to watch, nothing to leak per request.
    if (globalThis.__RS_SERVER__) {
      apply(signal.get());
      return () => {};
    }
    let g = groups.get(signal);
    if (g) {
      // The group already holds the current value: apply it to the newcomer alone. Only the
      // signal is tracked, never what applying it reads (a child component rendering, say).
      let v, failed;
      try {
        v = signal.get();
      } catch (e) {
        failed = e;
      }
      if (g.fns) g.fns.add(apply);
      else (g.fns = new Set([g.fn, apply])), (g.fn = null);
      if (failed) console.error(failed);
      else TC39.subtle.untrack(() => run(apply, v));
    } else {
      g = { fn: apply, fns: null, w: null, v: undefined };
      const deliver = () => {
        const v = g.v;
        const fns = g.fns;
        if (fns === null) run(g.fn, v);
        else for (const fn of fns) run(fn, v);
      };
      const c = new TC39.Computed(() => {
        g.v = signal.get();
        TC39.subtle.untrack(deliver);
      });
      groups.set(signal, g);
      try {
        c.get();
      } catch (e) {
        console.error(e);
      }
      g.w = watchBinding(c);
    }
    return () => {
      const h = groups.get(signal);
      if (!h) return;
      if (h.fns === null) {
        if (h.fn !== apply) return;
        h.fn = null;
      } else {
        if (!h.fns.delete(apply)) return;
        if (h.fns.size > 1) return;
        if (h.fns.size === 1) {
          [h.fn] = h.fns;
          h.fns = null;
          return;
        }
      }
      groups.delete(signal);
      if (h.w) unwatch(h.w);
    };
  },
};
// Whichever of the two modules loads first, the runtime gets it.
if (globalThis.__RS_BIND__) globalThis.__RS_BIND__(parts);
else globalThis.__RS_SIGNALS__ = parts;

/** Where a component's signal state lives on the instance: a tracker object (see `trackerOf`). */
const TRK = Symbol('stencilrs.signals');
const PATCHED = Symbol.for('stencilrs.signals.patched');
// The stencilrs runtime's elements schedule themselves; Stencil's go through its forceUpdate.
const rerender = (inst) => (inst.__rerender ? inst.__rerender() : inst.__schedule ? inst.__schedule() : forceUpdate(inst));
/** field / getter name → the instance slot holding its Signal.State / Signal.Computed */
const stateKeys = new Map();
const computedKeys = new Map();
const keyOf = (names, name, prefix) => {
  let k = names.get(name);
  if (!k) names.set(name, (k = Symbol(prefix + String(name))));
  return k;
};

/**
 * Per instance: its tick and, once rendered, `render()` inside a Computed, watched while the element
 * is connected: a single microtask re-renders all that a change dirtied (several writes, one render
 * per component).
 */
const trackerOf = (inst) => inst[TRK] || (inst[TRK] = {
  inst,
  // Bumped by a render so props and @State reach `@Computed()` getters and the render Computed.
  tick: new TC39.State(0),
  hasComputed: false,
  rendering: false,
  scheduled: false, // flagged dirty by the watcher, render not yet run
  connected: true,
  watcher: null,
  comp: null,
});

const watchRender = watching((c) => {
  const t = c[TRK];
  // (Rendered meanwhile, by its parent say: nothing is pending.)
  if (t.scheduled || t.rendering || !t.connected || !t.watcher.getPending().length) return;
  t.scheduled = true;
  try {
    rerender(t.inst);
  } catch (e) {
    console.error(e);
  }
});

const renderOf = (t, render) => {
  if (t.comp) return t.comp;
  const c = new TC39.Computed(() => {
    t.tick.get(); // every render pulls a fresh vnode tree, whatever else changed (props, @State)
    return render.call(t.inst);
  });
  c[TRK] = t;
  return (t.comp = c);
};

/**
 * The TC39 `Signal.State` behind a `@Signal()` field (or the `Signal.Computed` behind a
 * `@Computed()` getter) of a component instance or, in a custom-element build, its element.
 */
export const signalOf = (inst, key) => {
  const sk = stateKeys.get(key);
  const ck = computedKeys.get(key);
  const own = (sk && inst[sk]) || (ck && inst[ck]);
  if (own) return own;
  // Touch the accessor once so a field never assigned still has its signal.
  if (key in inst) {
    void inst[key];
    return (sk && inst[sk]) || (ck && inst[ck]) || null;
  }
  return null;
};

/**
 * Opts a component class (its prototype) in to render tracking, for a decorator that doesn't use
 * `@Signal()` or `@Computed()`. Idempotent.
 */
export function track(proto) {
  if (Object.prototype.hasOwnProperty.call(proto, PATCHED)) return;
  proto[PATCHED] = true;
  const render = proto.render;
  if (typeof render === 'function') {
    proto.render = function () {
      // On the server a render happens once: nothing to watch, nothing to leak per request.
      if (!Build.isBrowser) return render.call(this);
      const t = trackerOf(this);
      const comp = renderOf(t, render);
      // A render the watcher asked for already finds the Computed dirty: it reruns without a
      // tick, unless a @Computed getter needs the tick to see props and @State.
      if (!t.scheduled || t.hasComputed) t.tick.set(t.tick.get() + 1);
      t.scheduled = false;
      t.rendering = true;
      try {
        return comp.get();
      } finally {
        t.rendering = false;
        if (!t.watcher && t.connected) t.watcher = watchRender(comp);
      }
    };
  }
  // Own callbacks only: an inherited one is the base class's, which calls the component's.
  const own = (k) => (Object.prototype.hasOwnProperty.call(proto, k) ? proto[k] : undefined);
  const connected = own('connectedCallback');
  proto.connectedCallback = function () {
    const t = this[TRK];
    if (t && !t.connected) {
      t.connected = true;
      if (t.comp && !t.watcher) t.watcher = watchRender(t.comp);
      rerender(this); // something may have changed while it was away
    }
    return connected?.call(this);
  };
  const disconnected = own('disconnectedCallback');
  proto.disconnectedCallback = function () {
    const t = this[TRK];
    if (t) {
      t.connected = false;
      // Unwatched, a shared store no longer holds this element through the signal graph.
      if (t.watcher) {
        unwatch(t.watcher);
        t.watcher = null;
      }
    }
    return disconnected?.call(this);
  };
}

/**
 * A component field backed by a TC39 `Signal.State`. Reading it in `render()` subscribes the
 * component; writing it re-renders. Options are the `Signal.State` options (`equals`).
 */
export function Signal(options) {
  return (proto, key) => {
    track(proto);
    const slot = keyOf(stateKeys, key, 'signal:');
    Object.defineProperty(proto, key, {
      configurable: true,
      enumerable: true,
      get() {
        return (this[slot] || (this[slot] = new TC39.State(undefined, options))).get();
      },
      set(value) {
        const s = this[slot];
        if (s) s.set(value);
        else this[slot] = new TC39.State(value, options);
      },
    });
  };
}

/**
 * A getter cached in a TC39 `Signal.Computed`: recomputed when a signal it read changes, and
 * after each render (a getter reading a `@Prop` or `@State` sees the value the last render saw).
 */
export function Computed(options) {
  return (proto, key, descriptor) => {
    const get = descriptor?.get;
    if (typeof get !== 'function') throw new Error(`@Computed() goes on a getter; "${String(key)}" is not one.`);
    track(proto);
    const slot = keyOf(computedKeys, key, 'computed:');
    return {
      ...descriptor,
      get() {
        let c = this[slot];
        if (!c) {
          const t = trackerOf(this);
          t.hasComputed = true; // renders bump the tick for this instance from now on
          const tick = t.tick;
          // A getter may read @Prop/@State, which are not signals: recompute after each render too.
          this[slot] = c = new TC39.Computed(() => (tick.get(), get.call(this)), options);
        }
        return c.get();
      },
    };
  };
}
