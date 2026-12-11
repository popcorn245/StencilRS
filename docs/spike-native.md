# Spike: StencilRS components as native views

**Status:** experimental spike, in `native/`, outside the npm package and CI. Nothing here ships.

**Question:** can the components you write for StencilRS today render as real Android views,
with a Rust core doing styles and layout, without changing their source? And is it faster than the
same components in a WebView?

## What it is

```
 component.tsx ──stencilrs transform (fine.rs, unchanged)──▶ template + parts JS
                                                              │
  ┌──────────────── device ───────────────────────────────────▼────────────┐
  │ QuickJS (rquickjs)  runs the component with js/runtime-native.js       │
  │      │ __native.instantiate / insert / setAttr / setText …             │
  │      ▼                                                                 │
  │ Rust core  engine.rs: node tree, CSS subset (css.rs), Taffy layout     │
  │      │ commit(): batch of mount ops (ops.rs, ~binary)                  │
  │      ▼                                                                 │
  │ Kotlin   NativeRenderer: FrameBox / TextView / ScrollView, by frame    │
  └────────────────────────────────────────────────────────────────────────┘
```

- **The compiler is unchanged.** `fine.rs` already emits a static template (HTML) and the list of
  its dynamic parts. The native runtime parses each template once in Rust (`html.rs`) and clones
  it per use, exactly as `runtime.js` clones a `<template>`. The plan called for a new op-list
  encoding; parsing the existing HTML once turned out to cost nothing worth saving, so the web
  and native builds compile identically.
- **`js/runtime-native.js`** (~400 lines) is the native counterpart of `runtime.js`: `Base`,
  `define`, holes, keyed lists with LIS moves, events, `@Event`, refs, child components,
  functional components, the load lifecycle.
- **The Rust core** keeps the tree, matches the component's scoped CSS, runs Taffy, and on each
  commit writes only what changed: create, attach, detach, frame, paint, text, listen, destroy.
  Every native view is placed at an absolute frame Taffy computed; Android measures nothing.
- **Text** is the one thing Rust can't size: Taffy calls back into Kotlin (`TextMeasurer`,
  `StaticLayout`) for each text run, cached by content and font.

### HTML and CSS it supports

| | Supported | Not yet |
|---|---|---|
| Elements | Any tag. `img` → ImageView (not loaded yet), `input`/`textarea` → EditText, `overflow: scroll` → ScrollView, everything else → a view group. Adjacent text children are one text view. | Inline formatting (a `<b>` inside a sentence lays out as a block), `<svg>`, `<slot>` |
| Selectors | tag, `*`, `.class`, `#id`, `[attr]`, `[attr=v]`, `:host`, descendant, child | `:hover` and other pseudo-classes, `+`, `~`, `::before`, `:host(...)` (dropped with a warning) |
| Layout | `display` flex / grid / block / none, the flex properties, `gap`, sizes, min/max, padding, margin, `position`, insets, `aspect-ratio`, `box-sizing`, `grid-template-*` (px, fr, `repeat`) | Floats, `@media` (dropped) |
| Paint | `background(-color)`, `color`, `border` (all sides), `border-radius`, `opacity`, `font-size`, `font-weight`, `line-height`, `text-align` | Per-side borders, shadows, transforms, transitions, gradients |
| Values | px, %, em, rem, colors (hex, rgb(a), a few names), `var()` with fallback and inheritance | calc(), vw/vh |
| Components | `@Prop`, `@State`, `@Watch`, `@Event`, `render`, `componentWillLoad` (sync or async), `componentDidLoad`, `componentDidRender`, child components, keyed lists | `<Host>` attributes, slots, spreads, `@Listen`, `@Method` waiting, `setTimeout` (no timers in the host yet) |

## Results

### Headless (Linux container, no device)

The full pipeline without the platform views: QuickJS, the runtime, the engine and Taffy, with
approximate text measurement. Intel Xeon 2.1 GHz, 4 cores, release build, medians of 10.
`cargo run --release --example bench` in `native/`.

| Operation (row-list, 1,000 rows) | JS (QuickJS) | Commit | of which layout | Ops |
|---|---:|---:|---:|---:|
| Start QuickJS and load both modules | 1.4 ms | | | |
| Mount and create 1,000 rows | 24.8 ms | 11.4 ms | 7.4 ms | 417 KB, 5,015 views |
| Select a row | 5.4 ms | 0.1 ms | (none) | 1 repaint |
| Swap rows | 9.3 ms | 5.3 ms | 4.6 ms | 2 frames |
| Update every 10th row | 4.3 ms | 5.1 ms | 4.3 ms | 100 texts |
| Remove every 10th row | 12.6 ms | 4.7 ms | 4.1 ms | 500 destroys |
| Replace 1,000 rows | 36.0 ms | 13.2 ms | 8.4 ms | |
| Append 1,000 rows | 39.5 ms | 23.2 ms | 17.0 ms | |

For scale, the same components on the same machine in headless Chromium (V8, stencilrs runtime,
time to the next frame, so including the browser's style, layout and paint): select 6.2 ms, swap
5.0 ms, update every 10th 5.3 ms, remove every 10th 7.6 ms, replace 40.5 ms, append 44.5 ms.

What the headless numbers say:

- **The Rust side is cheap where it should be.** A repaint costs 0.1 ms; an update creates nothing
  and sends only what changed (a swap is two frame ops). Layout of 1,000 rows is 4 to 8 ms in
  Taffy, the largest Rust cost; a recycled list (only the rows on screen) would remove most of it.
- **QuickJS is the slowest part, and on this desktop the browser wins most updates.** QuickJS is
  an interpreter: the keyed diff of 1,000 rows costs 4 to 12 ms. Chromium's whole frame for a
  swap (V8's JIT plus style, layout and paint) is 5.0 ms; QuickJS plus the commit is 14.6 ms.
  Select and update are even. Two rewrites in the runtime's hot path (no array destructuring, a
  same-keys fast path) already halved the JS time. Hermes (bytecode, used by React Native) or moving JS off the UI thread, as Lynx does,
  are the next steps.
- **On a phone, the WebView's costs the container can't show** are the ones native removes:
  the WebView's start-up, its separate renderer process and its memory, and scrolling and
  gestures that are the platform's own. That is what the device run measures.

### Android device

_Pending: built and run on Popcorn-Tower. `node native/scripts/bench-android.mjs` prints the table
(cold start to first frame, component drawn, memory, the six list operations to the next frame,
and scroll jank from `dumpsys gfxinfo`) for both activities._

## Run it

```sh
cd native
cargo test                                   # the engine, CSS, templates, and the two demos end to end
cargo run --release --example bench          # the headless table above
cargo run --example preview -- row-list out.html   # what the native views would show, as HTML boxes

# Android (Rust with the Android targets, cargo-ndk, Android SDK + NDK, JDK 17, Node):
node scripts/build-android.mjs               # components, web bundle, libstencilrs_native.so, APK
node scripts/bench-android.mjs --runs 5      # on the device adb sees
```

The app has two launchable screens with the same components: `NativeActivity` (this spike) and
`WebActivity` (a WebView serving the stencilrs build of the same sources over a local https
origin, as Capacitor does).

## What's next if it continues

1. Hermes or a JS thread off the UI thread, since QuickJS dominates update cost.
2. A recycled list primitive, so layout and views scale with the screen, not the data.
3. iOS: the same ops onto UIKit (`UIView` frames map one to one).
4. Inline text (spans inside a paragraph as one attributed string), images, inputs, gestures.
5. `<Host>`, slots and `@Listen`, then the subset of Ionic that fits.
