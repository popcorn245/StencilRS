# Spike: a cheaper component constructor (defaults as data)

Question (from `docs/spike-lazy-define.md`, "Option b"): the constructor of a compiled component runs one setter call per
class-field default (each through `parseProp`) plus a `Map` per element. Emit the defaults as data and share them, and the
define-and-upgrade cost of a page drops by an estimated 2-4 ms on a mobile-throttled page.

**Verdict: drop.** The measured ceiling is about 0.8 ms (4x CPU) per 500 upgraded elements, about 16% of the define call and
roughly 3% of the page's 23-25 ms main-thread JS, for a compiler change, a new `meta` field and about 90 B gzip of runtime. That is
below the noise of the page-level benchmarks in `spike-lazy-define.md` (their min-max ranges are 2-18 ms). It is not worth shipping,
not even opt-in. The prototype is kept in the tree only so the numbers can be reproduced.

The prototype runtime, bench scripts and tests below were not merged (verdict drop); they are kept out of the tree, and the
file paths named here refer to that unmerged prototype.

## What was prototyped

Runtime (`runtime.js`, `runtime-string.js`); the compiler was not changed (see below).

- `define(Cstr, meta)` accepts `meta.d`, `{ member: default }` with values already of the member's type. The client runtime puts them in
  a `Map` on the class prototype (`proto.__v`), a subclass's starting from its parent's. `Base.prototype.__v` is a shared empty Map.
- `Base`'s constructor no longer creates a `Map`: `__v` is inherited from the prototype, and the first write copies it (`own(el)`, flag
  `OWN_V`) in the setter (both before and after the first connect) and in `loadState`. Reads (`get`, `reflectAll`, the server's
  `stateEntry`) are untouched.
- `runtime-string.js`: `Base` starts `__v` from `meta.dm`, the same merged defaults.
- A component compiled today (no `meta.d`) still works unchanged: its constructor assignments go through the setters, which copy the
  (empty) shared Map on the first write, so it is a `new Map()` a little later.

What the compiler would have to do (not done): for an `@Prop`/`@State` field whose initializer is a literal that `parseProp` would leave
unchanged (string on a string, number on a number, boolean on a boolean, `null`, an `@State` literal), drop it from `field_assignments`
(`crates/stencilrs_transform/src/codegen.rs`, near line 540) and add it to `meta.d`. Everything else (computed values, references to
`this` or to other fields, decorated fields, non-literal types) must stay a constructor assignment. That is the part with the risk
(below), and it is why it was not built before the numbers justified it.

## Method

`examples/starter/bench/load/spike-ctor.mjs [cpuRate] [pairs]`: one Chromium page (system Chrome, no throttling, or CDP
`Emulation.setCPUThrottlingRate` 4), three variants interleaved per pair (base, rt, data), a fresh class and tag per rep, same
`Card` (three members: a string, a number, a state) in each:

- `base`: the runtime before (`/tmp/rt-base.js`, a copy of `origin/next`'s `runtime.js`), defaults as constructor assignments (what the
  compiler emits today).
- `rt`: the new runtime, same compiled output (isolates the runtime change from the compiler change).
- `data`: the new runtime, defaults as `meta.d`, no assignments (hand-emulated compiler output).

Scenarios: `upgrade` is `customElements.define` over 500 server-rendered waiting instances (the lazy-define micro-benchmark);
`attrs` the same with three attributes on each element, so `attributeChangedCallback` writes every member; `create` is 2000 x
`document.createElement`. `performance.now()` here has a 0.1 ms resolution. Shared 4-vCPU box with another agent running (load average
about 2), so the ratio column is the median of the per-pair ratios, not the ratio of the medians.

## Numbers

Median [min-max] ms, and ratio to `base`.

4x CPU, 40 pairs:

| Scenario | base | rt (runtime only) | data (`meta.d`) |
|---|---:|---:|---:|
| upgrade, 500 el | 4.90 [3.10-15.40] | 4.80 [2.80-12.00] x1.00 | **4.10 [0.90-7.90] x0.77** |
| attrs, 500 el | 6.50 [1.30-13.70] | 6.70 [4.10-21.10] x1.04 | 6.40 [4.80-24.20] x1.04 |
| create, 2000 el | 9.40 [6.60-49.40] | 9.90 [7.30-46.10] x1.07 | **7.60 [5.50-19.10] x0.84** |

Desktop, 25 pairs: upgrade 1.10 / 1.20 / 0.90 ms (data x0.89), attrs 1.50 / 1.50 / 1.40 (x0.93), create 2.20 / 2.20 / 1.70 (x0.83).
An earlier 4x run (25 pairs) gave upgrade x0.84, attrs x0.94, create x0.77: the direction is stable, the size is not.

Reading: the data defaults save about 0.8 ms (4x) per 500 elements that are only upgraded and never written to (waiting components on
a resumed page) and about 1.8 ms per 2000 constructed elements. An element that gets its props from attributes or a parent pays for the
Map copy on the first write and the win is gone (x1.04, noise). The runtime change alone (`rt`) does not help and costs 0-7% on
`create`. The estimate in `spike-lazy-define.md` (2.9 ms of 7.9 ms) overstated it: the constructor's three setter calls are cheap once
the JIT has warmed up on them; what remains is the Map.

Not measured at page level (the 500-card page needs the Qwik/starter builds); at 0.8 ms of 23-25 ms main-thread JS it would not be
visible against that benchmark's own noise.

## Size

Runtime, minified with terser (2 passes, module), `applyRuntimeFeatures`, gzip level 9:

| Features | before | after | delta |
|---|---:|---:|---:|
| all | 10,075 | 10,163 | +88 B |
| 'auto'-like (no server/hot/signals) | 9,307 | 9,397 | +90 B |
| 'client' (shadow-only, no hydrate/resume) | 5,789 | 5,882 | +93 B |

These are not the Vite plugin's numbers (rolldown's minifier folds more; `spike-runtime-size.md` has 6,996 B for 'auto'), only a
before/after with one tool. Plus the compiler would emit `d: {...}` in every component's meta (roughly what the removed assignments
took, so about neutral).

## Behaviour and tests

`examples/starter/bench/load/spike-ctor-check.mjs` runs the same components through the old runtime with constructor assignments and
the new runtime with `meta.d` in Chromium and compares the observations: defaults visible, no watcher fired for a default, a write on one
instance not visible on another (the shared Map is never written), `parseProp` on later writes, attribute to prop, prop to attribute
(`reflect`), a subclass starting from its parent's defaults and overriding one, props set before the upgrade, attributes present at the
upgrade, the rendered HTML. Result: identical. `test/runtime-defaults-data.test.js` (2 tests) covers `runtime-string.js`'s `Base`.
`node --test "test/**/*.test.js"`: 381 pass, 0 fail (379 before, +2 new). Rust untouched, `cargo test` not run.

## Risks not ruled out (if it were ever built)

- The compiler rule "literal that `parseProp` leaves unchanged" has to be exact: a `number` prop defaulting to `'5'`, an `any` prop,
  `@Prop() x: boolean = undefined`, `Boolean` coercions, `@Prop({ mutable })`. Wrong, and a default differs silently.
- Field order: a later field's initializer that reads an earlier one, and user constructors that read a member before `super`'s
  fields run, now see the data default earlier than they would an assignment (always the same value, but a difference in when).
- A parent class that is not `define`d (abstract base with `@Prop`s, mixins, `inherit.rs` cases) would not contribute its `d`; only
  chains where every class goes through `define` were tested, with a hand-built chain.
- The shared Map is safe only if every write goes through `own()`; any future `this.__v.set` outside the setter and `loadState` would
  write to every instance of the class. Hot reload (`runtime-hot.js` `swap`) assigns the new `meta` onto the old class but not its
  prototype's `__v`: edits to a default would not apply until a full reload (not tested).
- Stencil's own runtime (`@stencil/core`) was not touched: it stores defaults differently and the question is moot there.
