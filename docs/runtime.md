# The stencilrs runtime (experimental spike)

`stencilrs({ runtime: 'stencilrs' })` compiles the same component source for a small runtime of
its own (`runtime.js`: 4.5 KB gzip for a small client-only app in a production build, 9.0 KB with every optional part, see
[Smaller builds](#smaller-builds-runtimefeatures)) instead of Stencil's. Stencil's runtime stays the default,
and nothing changes for projects that don't set the option.

## How it differs

Stencil's runtime re-runs `render()`, builds a virtual DOM tree and diffs it against the last one.
Here the compiler (`crates/stencilrs_transform/src/fine.rs`) turns each JSX tree into:

- **a static template**, hoisted to the module and parsed once by the browser, then cloned
  (`document.importNode`) for each use;
- **a list of its dynamic parts**: child holes, attributes or properties, events, `class`,
  `style`, `ref`, spreads.

`render()` still runs on every change, so lifecycle and semantics stay Stencil's. It returns only
the values of the parts. An update compares each value with the last one and touches only what
changed, the way Lit does. Lists are matched by `key` (or by position), and moves use a longest
increasing subsequence, so a swap moves two rows.

```js
// <p title={this.label}>{this.label}!</p>
const __rs_tmpl0 = __rs_template("<p rs><!--rs-->!</p>", [[0, 1, "title"], [1, 0]], false, null);
render() { return __rs_t(__rs_tmpl0, [this.label, this.label]); }
```

## Load order

A component's first load follows Stencil's schedule, not the connect:

- `connectedCallback` runs when the element first connects (the shadow root already exists, as in
  Stencil, so it can listen on it). `componentWillLoad`, the first `render()`, `componentDidRender`
  and `componentDidLoad` do not run inside it: they start on a microtask. Every tag the page
  defines in the same task is therefore defined, and its `@Method`s exist, when any of them loads
  (`ion-radio-group` calls `setButtonTabindex` on its `ion-radio`s, `ion-menu` calls `isVisible` on
  `ion-split-pane`).
- A component inside another that has not rendered yet (the nearest component up the light or shadow
  tree, Stencil's `s-rc`) waits for that render before it starts, so the parent's `componentWillLoad`
  and render come first and the child's refs and the parent's children exist when it loads.
- A component's `componentDidLoad` (and `componentOnReady()`) waits for the components that were
  waiting on it (`s-p`): a parent finishes after its children. Components that connect after the
  parent has rendered are not waited for.
- An event a component emits from its first `connectedCallback` is dispatched when it loads (before `componentWillLoad`), not
  on the spot: stock Stencil on the lazy loader connects the instance once every host of the wave exists, so an ancestor
  defined later (`ion-toolbar` after `ion-title`) has its listeners by then. `emit()` still returns the event; it has not
  been dispatched yet when called there.
- Slot relocation (light DOM) leaves a child that is already where its slot is (only the render's own markers between)
  where it is, as Stencil does: it is not disconnected and connected again by the parent's first render. The check stops at the first
  other element, so many children alternating between two slots cost one look each.
- Updates are unchanged: a state or prop change renders on a microtask.
- The server renderer (`__RS_SERVER__`) still loads synchronously, and a resumable component that waits
  for an event loads when woken (see Resuming).
- A light-DOM component (no shadow root) whose first render has no `<slot>` leaves its children as
  they were; slot relocation only applies to components that render a slot. (A slot that first
  appears in a later render does not receive the children.)
- Per-tag loading (`lazy`, docs/vite-plugin.md): the first load of a tag whose module was fetched later still follows the rules above; the loader defines the tags
  of one wave in a single pass, so the tags of a template (and of the document) are defined together. The runtime calls `globalThis.$rsLazy?.(html)` when it prepares a
  template and `$rsLazy(tag)` when it creates an element for a dynamic tag, so a loader can fetch a tag it has not seen; without a loader it is one property read.

## Covered

`@Prop` (attribute parsing, `reflect`, `mutable`), `@State`, `@Event`, `@Element`, `@Method`,
`@Watch`, `@Listen`, `@AttachInternals` (form-associated), `@PropSerialize`, `@AttrDeserialize`,
inheritance and `Mixin()`, `<Host>`, the load, render and update lifecycle, `componentOnReady`,
`forceUpdate`, shadow or light DOM, adopted stylesheets, SVG, and `@Signal()` fields
(`docs/signals.md`). Also: scoped CSS (`sc-<tag>` classes, styles injected per root node), slots
outside shadow DOM (relocation, nested and late slotting, unslotted children kept hidden in the
host as Stencil does), functional components and dynamic tags, `h()` called directly,
child-before-parent load order, `Env`, `setMode`/`getMode`, asset paths, and HMR. Hot reload is its own module (`runtime-hot.js`), which the Vite plugin imports
in dev only, so none of it ships. A signal passed to a template as it is (`{count}`) is bound to
that part and updates it without a render (`docs/signals.md`). `@stencil/store` works too: `getRenderingRef()` returns the
component that is rendering, and the plugin keeps the store out of Vite's pre-bundle so its
`@stencil/core` import resolves to this runtime.

**Check:** the ui-kit's 874 specs pass on this runtime (`COMPILER=runtime npx vitest run` in
`examples/ui-kit`, 107 files), and the starter's 27 browser tests pass unchanged on both
runtimes (`npx vitest run --config vitest.rs.config.ts`). Ionic's 95 components build and render like the default runtime: see
[Ionic: before and after](#ionic-before-and-after).

**Boolean attributes:** `"false"` is true. `<ion-toggle checked="false">` is checked, as in Stencil 5 (`parsePropertyValue`
maps any string but a missing attribute to `true` for a boolean member); Stencil 4 read the string `"false"` as `false`. Leave the
attribute out, or set the property (`checked={false}`), for false.

## Updates cost what changed

Counted by `test/runtime-update-scale.test.js` and `test/signals-watch-scale.test.js`, so they stay that way:

- A light-DOM (or scoped) host that re-renders does not go through its slotted children, however many it holds.
- A list a light-DOM host relocates (`<my-box>{items.map(...)}</my-box>`) holds one node per item when the item is text or a template with
  one root, as a list anywhere else does. Reversing, trimming or clearing it is linear (it was quadratic: 16,000 rows, 3.2 s → 0.06 s to reverse).
- A slotted child taken out with `el.remove()`, or moved to another host, stays where it was put, and its old host lets it go.
- `@Listen` on `window`, `document` and `body` is off while the component is disconnected, as in Stencil: a page that mounts and removes
  components does not collect listeners, or the elements behind them.
- A write to a TC39 signal, or the end of a binding, costs the parts it reaches, not every signal on the page.

## Not yet

- Stencil's lazy loader (per-tag loading is the plugin's `lazy` option instead: [vite-plugin.md](./vite-plugin.md#loading-components-per-tag-lazy))
- on the host of a non-shadow component, `innerHTML`, `textContent` and `replaceChildren` are not
  routed to slots (`appendChild`, `insertBefore`, `append`, `prepend`, `removeChild` are)

## Smaller builds (`runtimeFeatures`)

`runtime.js` is one module, and its optional parts are behind switches (`F_SERVER`, `F_HYDRATE`, `F_RESUME`, `F_LIGHT`, `F_SIGNALS`,
`F_VNODE`, `F_HOT`). In a production browser build the Vite plugin turns each on or off, the bundler folds the checks, and what no
component can reach is not shipped. A one-component app is **7.0 KB gzip** with the default (`'auto'`, which keeps hydration and resuming) and **4.5 KB** with `'client'` (an app no server renders), instead of 9.0 KB (9,034 B, 6,996 B and 4,609 B). The dev server and Vitest always run the whole
runtime.

```ts
stencilrs({ runtime: 'stencilrs' });                                   // 'auto' (the default): hydration and resuming stay
stencilrs({ runtime: 'stencilrs', runtimeFeatures: 'client' });        // auto for an app no server renders: no hydration, no resuming
stencilrs({ runtime: 'stencilrs', runtimeFeatures: false });           // the whole runtime ('all' is the same)
stencilrs({ runtime: 'stencilrs', runtimeFeatures: { vnode: false } }); // the parts you name are off, the rest are on
```

| Feature | What it is | `'auto'` turns it on when | Bytes (gzip) |
|---|---|---|---:|
| `light` | components without shadow DOM: slot relocation, scoped and global styles, the `sc-` class | any component of the build has `encapsulation` `none` or `scoped` (metadata the compiler returns for it; Stencil's default is none), or a template has a `<slot>` part outside shadow DOM | 878 |
| `vnode` | `h()` vnodes in node parts, `{...props}` spreads | the compiled code calls `h()`, uses a functional component or dynamic tag, or a template has a spread part | 362 |
| `signals` | binding a signal passed to a template | a module imports `@stencil/core/signals` or `@popcorn245/stencilrs/signals`, or the plugin's `signals` option is on | 377 |
| `hydrate` | hydration in place (claim scanning, `r:n` marks, mismatch fallback); a chunk of its own with `lazyHydration` (see [Hydration chunk](#hydration-chunk-lazyhydration-opt-in)) | always, unless `'client'` or `hydrate: false` (a client build cannot tell that a server rendered its page) | 1,582 |
| `resume` | the state script, event delegation, waking components, early-event replay (needs `hydrate`), in the same place as `hydrate` | as `hydrate` | 910 |
| `server` | the `SERVER` branches of `runtime-server.js` | never: a browser build does not render | 303 |
| `hot` | hot-reload hooks | never: dev server only | 97 |

(Bytes: the saving of turning that one off in the reference app below.)

**Where the answer comes from.** Not from a scan of the sources. The plugin hands every module it transforms to a `FeatureScan`: a compiled
component with its metadata (`encapsulation`) and the code the compiler emitted (an `h` the user imported for JSX and never called is gone from
it), a base class, JSX compiled outside a component, and every other module that imports the runtime. The runtime module itself is transformed
last: when it is first asked for, the plugin loads the build's entries and what they import (`this.load`, so each module is transformed once,
as it would be anyway), reads the scan, and writes the constants into the runtime before the bundler tree-shakes it (a `renderChunk`
substitution cannot do this: the classes would already be kept). Components of a package the build compiles (`hydrateClient.collections`) are
in the scan like the project's own.

A wrong `false` renders a page broken, a wrong `true` costs bytes, so what the plugin cannot read counts as using the feature: a module that
imports `Base`, `define` or `Mixin` from the runtime (a hand-written component, a library compiled by stencilrs elsewhere) turns on `light`
and `vnode`; one that imports `h`, `Fragment` or `FunctionalComponent` turns on `vnode`; any signals import turns on `signals`. A module that
only reads `Build` or `getAssetPath` asks for nothing. If, after the runtime was built, a module turns up that needs a feature `'auto'` left out (a
plugin emitted a chunk the entries do not reach), the build fails naming the feature and the file, and says what to set. It never builds a broken page.

**Hydration stays on under `'auto'`.** Nothing in a client build says whether a server rendered its html, and a build without hydration
renders such a page again next to the server's nodes, so `'auto'` keeps `hydrate` and `resume`, as a chunk that only a server-rendered page loads (below). An app no server renders opts out with
`runtimeFeatures: 'client'` (auto without those two; `{ hydrate: false, resume: false }` is the same by hand, and `'client'` with
`hydrateClient` is a build error). If a `'client'` build does meet a server-rendered host (`s-rs`), the runtime logs once,
`server-rendered page, build without hydration (runtimeFeatures)`. `test/runtime-features-hydrate.test.js` runs the default build in Chromium
against server html (hydrating in place and resuming, shadow components and a scoped one, with and without resuming) and
`examples/starter/bench/load/check.mjs` does it for the 500-card page: the same nodes survive, a click wakes one component.

**`light: false` with a component that is not shadow DOM is a build error** (`runtimeFeatures.light is false, but src/x.tsx has <x-card> (none)`),
not a page without its slots and styles. Under `'auto'` the case cannot happen. Other parts turned off by hand are the user's word: `vnode:
false` with a spread throws at run time (`spread is not in this build`).

**Changing the default.** `DEFAULT_RUNTIME_FEATURES` in `runtime-features.js` is what `runtimeFeatures` is when not set: `'auto'`, or `'all'`
for the whole runtime as before.

### Hydration chunk (`lazyHydration`, opt-in)

Hydration and resuming (`runtime-hydrate.js`: the mark scanner, adopting server nodes, the state script, event delegation and waking, lazy define,
the mismatch fallback) are about 3.3 KB of the default runtime, and a client-only page never uses them. With the Vite plugin's `lazyHydration: true`
(`runtime: 'stencilrs'`, production browser build) they are a chunk of their own, loaded with a dynamic `import()` only when the page has
server-rendered hosts when its first tag is defined: an element with `s-rs`, or the `rs/state` script. A page without them (a client-only app) never
requests the chunk. **Off by default**: without the option the output is what it was before the option existed (the code is part of the runtime, the tags are
defined at once, there is no extra file and no Vite preload helper).

```ts
stencilrs({ runtime: 'stencilrs', lazyHydration: true });
```

It is chosen when the bundle is built (the plugin sets a constant of `runtime.js`, as `runtimeFeatures` does), not on the page: the default build has no
code for it. It does nothing in the dev server, Vitest, SSR builds and `runtime: 'stencil'`, which load the runtime as it is, and nothing when `hydrate` is
off (`'client'`, `hydrate: false`): there is no chunk to split off. `runtime.js` keeps the small hooks the render paths need (`claim` checks the host's adopt map,
the node parts check `defer`); everything else is behind `H`, the chunk's exports.

**When it pays.** It moves bytes from the runtime a client-only page loads to a chunk only server-rendered pages load (reference app, gzip):

| | default | `lazyHydration: true` |
|---|---:|---:|
| client-only page | 8,786 | 6,823 (-22 %) |
| server-rendered page (runtime + chunk, in parallel) | 8,786 | 10,574 (+1.8 KB) |

The server-rendered page pays for a second request and compression stream, the hooks left in the runtime, and Vite's preload helper (about 0.75 KB gzip,
which any bundle with a dynamic `import()` has: an app that already lazy-loads something pays nothing more). So turn it on for an app whose pages are mostly
client-rendered (an SPA with a few server-rendered entry pages, a widget library, islands that load late), and leave it off when every page is server-rendered.

With it on, on a server-rendered page the runtime does not register a tag (`customElements.define`) until the chunk is here: the chunk decides which tags
lazy define holds back, and a host must not upgrade, and so render, before hydration can adopt the server's nodes in it. The server's markup
stays on screen meanwhile (declarative shadow DOM), and events are caught by the page's inline catcher and replayed, as before the runtime has
arrived. A host the server rendered that connects while the chunk is still missing (its tag was defined before the page was seen as
server-rendered, say a document still streaming in) waits for it too. Nothing renders twice and no state is lost; the order of everything
else is unchanged.

Whether a page is server-rendered is looked up once (when the first tag is defined after the document is parsed), not once per tag.

**Timing differences (only with `lazyHydration`).** On a server-rendered page, after a module that defines components has run, `customElements.get(tag)` is `undefined`
and the server's elements are not upgraded until the chunk has loaded and run (a few milliseconds with the preload below, one extra round trip without it).
Code that needs a component right after `import()` waits with `customElements.whenDefined(tag)` (or `componentOnReady()` once the
element exists). The `componentOnReady()` and `@Method` forwarders of a held-back tag (lazy define) are likewise installed when the chunk has run. A
page without server-rendered hosts is unchanged. If the chunk fails to load the console shows `stencilrs: hydration chunk` and the server's
markup stays as it is, not interactive (it is not rendered again beside the server's nodes).

**Preloading it.** Without help the browser finds the chunk only once `runtime.js` runs. Servers that render with this runtime tell it earlier:
`createRenderer` and `createStringRenderer` take `hydrateChunk` (a URL; per render too) and start a fragment that has components with
`<link rel="modulepreload" href="...">`, so the chunk is fetched in parallel with the runtime. The URL is in what the build writes:

```ts
import { createRenderer, hydrateChunkHref } from '@popcorn245/stencilrs/runtime/server';
// vite build (runtime: 'stencilrs', lazyHydration: true) writes <outDir>/stencilrs-hydrate.json: { "file": "assets/runtime-hydrate-<hash>.js" }
const hydrateChunk = hydrateChunkHref('dist/stencilrs-hydrate.json', '/');   // '/assets/runtime-hydrate-<hash>.js'
const render = await createRenderer('./dist-server/entry.js', { hydrateChunk });
```

A `hydrateClient` build also lists it in `components.json` (`hydrate`), and the islands boot (`islands.client`, `<link rel="modulepreload">` and early hints)
preloads it with the modules it loads at once. A build without the chunk (the default, `'client'`, `hydrate: false`) writes none of this, and `hydrateChunkHref` gives `null`.

`build.target` needs dynamic `import()` (every target Vite supports). `test/runtime-features-hydrate.test.js` checks that the default build has no chunk, that with the
option a client-only page does not request it, that a server-rendered page with `hydrateChunk` has it fetched before the runtime is let go, and that
one without it still hydrates.

### What each part costs (the reference app)

One component (a counter with a prop, a state, a click handler, shadow DOM with a four-rule style, a keyed list of 10), Vite 8.4.0, default
minifier, `target: es2022`; `examples/starter/bench/size` (`node run.mjs`, `features.mjs`, `smoke.mjs`; each built app loaded in Chromium).

| Build | Raw | Gzip | Brotli |
|---|---:|---:|---:|
| `runtimeFeatures: false` (the whole runtime) | 24,867 | 9,034 | 8,191 |
| `'client'` (auto for an app no server renders; shadow DOM only here) | 11,424 | 4,609 | 4,152 |
| `'client'`, plus light DOM | 14,550 | 5,506 | 5,006 |
| `'client'`, plus signals | 12,313 | 4,972 | 4,488 |
| default, hydration kept, resuming off by hand | 15,927 | 6,079 | 5,471 |
| **default (`'auto'`)**: shadow DOM, hydration and resuming | 18,429 | 6,996 | 6,312 |
| default + light + signals + vnode | 23,958 | 8,632 | 7,812 |

Re-measured on `next` at #326 (same app, same harness settings; the table above is the spike's): whole runtime 11,701 B gzip, `'client'` 5,668 B, default 8,926 B;
after the runtime stopped shipping the scoped-style template rewriting (`rescope`, light DOM only) in builds without `light` and dropped constructor fields nothing reads: whole 11,693, `'client'` 5,350 B (brotli 4,845), default 8,622 B (brotli 7,825).
The runtime grew since the spike (style modes, scope classes, `compactIds`, lazy define, signal fan-out), so the default is not yet under Solid's 5.0 KB (issue #326).
With hydration and resuming in a chunk of their own (above): default, client-only page **6,757 B gzip** (brotli 6,127; about 0.75 KB of it Vite's preload helper),
a server-rendered page loads **3,790 B** (brotli 3,438) more in parallel, 10,547 B in all (the hooks left in the main chunk, the helper and the second gzip stream cost 1.9 KB over one file);
`'client'` is unchanged (5,344 B, brotli 4,843); `runtimeFeatures: false` is 9,865 B + 3,898 B.
The same app in other frameworks (gzip): Solid 5.0 KB, Preact 6.6 KB, Lit 7.0 KB, Svelte 13.0 KB, Qwik 24.2 KB (client-rendered), Stencil's runtime 25.6 KB.
The 500-card load page (`bench/load`, default `'auto'`, hydrating and resuming) is 8.5 KB of JS gzip, 9.6 KB whole.
What stays in the 4.5 KB is the part every component needs (template parser, instances, lists, `class`/`style`/attribute/event/ref parts,
reflection, `@Watch`/`@Listen`, `componentOnReady`, `define`); each of those is 50 to 120 B, and gating them was judged not worth the ways to break an
app. How the numbers were found, and the other frameworks' build setups: [spike-runtime-size.md](spike-runtime-size.md).

## Server rendering and hydration

```js
import { createRenderer } from '@popcorn245/stencilrs/runtime/server';
const render = await createRenderer(() => import('./dist-server/components.js'));
const html = await render('<my-card heading="Hi"><b slot="title">T</b></my-card>');
```

The server runs the same runtime in a [happy-dom](https://github.com/capricorn86/happy-dom)
window (an optional peer dependency). Shadow roots are written as declarative shadow DOM with
their styles inlined; scoped styles are written as `<style sty-id>` tags. Each host gets
`s-rs="<id>"`.

**Hydration keeps the server's nodes.** Every node a render needs later (an instance's top-level
nodes, the nodes its parts bind to, the text and markers of holes and list entries) is claimed in
creation order with a number per host. The server writes the numbers out: `r:n="<n>"` on
elements, and a `<!--^3-->` comment for a marker, or before a text node (`<!--^t7-->`). A bare
number belongs to the component the node is written in (its element or shadow root); a claim of
another component carries its id (`r:n="1.5"`, a parent's node slotted into a child). A child that
a light-DOM host moved into one of its slots also carries `r:l="<host>"`, and a host holding such
children carries `r:s`. A component's client scan only enters other server-rendered components that hold slotted
content (`r:s`, or a shadow host's children), and there reads only marks with its id. A component the server didn't
render is scanned like any element.

On the client, a host with `s-rs` renders once with a map of those numbers. Instead of cloning a
template it looks up the nodes the server made, binds its parts to them (event listeners,
properties), and corrects any text or attribute that differs. No node is created, moved or
removed. This works for shadow and scoped components, a component rendering into another one's
slots, and keyed lists. Nothing walks the DOM in template order, so a host relocating another
one's children doesn't matter.

If the client's first render doesn't match (a number is missing, or the node has another tag),
the host falls back: it empties what it rendered, keeps its slotted children, and renders from
scratch. In dev (the hot module loaded) it also logs a warning naming the component.

The default `runtimeFeatures` keeps this; `'client'` drops it (see [Smaller builds](#smaller-builds-runtimefeatures)).

With `runtime: 'stencilrs'`, Vite SSR builds (`transformOptions.ssr`) also compile for this
runtime. One renderer renders one page at a time. The marks cost bytes: roughly 8 per dynamic
node.

**Check:** `test/runtime-ssr.test.js` renders in happy-dom and hydrates in Chromium. It checks
that every server node is the same object afterwards (shadow, scoped, nested slots, keyed lists),
that the page is interactive, and that a tampered page falls back and still works.

### A faster server renderer: `renderer: 'string'`

```js
// vite.config.ts: stencilrs({ runtime: 'stencilrs', stringRenderer: true }), then `vite build --ssr`
const render = await createRenderer('./dist-server/entry-server.js', { renderer: 'string', onFallback: (why) => console.warn(why) });
```

The happy-dom renderer is the default and stays so. With `renderer: 'string'`, a page is first rendered by
`runtime-string.js`, which has no DOM: it reuses the compiled templates and writes the same string. On the 500-card
page (`examples/starter/bench/load`, 177,447 characters) it takes about 3 to 5 ms against 90 to 130 ms
(`node spike/bench-render.mjs 40`, interleaved, warm; the output is byte-identical, `node spike/compare-html.mjs`).

**Output.** Whenever the string path renders a page, the string is byte-for-byte what the happy-dom renderer writes
(`test/runtime-string.test.js` renders about 85 pages of `test/string-fixtures.mjs` both ways), and Chromium hydrates
it like the DOM renderer's (same nodes kept, clicks work, resumable or not).

**Fallback.** A page the string renderer cannot reproduce exactly is rendered by happy-dom instead, per page, and
`onFallback(reason, html)` is called, `render.fallbacks` counts them and `render.lastFallback` says why. The page
falls back when it uses:

- slot relocation beyond the usual case: a light-DOM (scoped or `'none'`) component renders on the string path when it
  has one default `<slot />` (no fallback content) right in its render, and the light children it is given are text or
  plain elements (`<x-btn>Save</x-btn>`). Named or several slots, a conditional slot, a slot at the top of the template,
  light children that are components, comments, parts or have a `slot` attribute, and light children of a component
  that renders no slot for them, fall back;
- an async or promise-returning lifecycle hook, signals, an `h()` vnode that is not a plain element (an event handler,
  a ref, an object or DOM-property prop, a custom element, void, `<table>`, `<foreignObject>` or html tag in svg, or a
  template as a child; a static tag with plain attributes and text or vnode children is supported), a `<table>` in a
  template that the parser would restructure (a row outside a `<tbody>`/`<thead>`/`<tfoot>`, text or another element in a
  table or row, a part in a row that yields text; a table already in the parser's shape renders),
  `<select>` or `<textarea>` in a template (the HTML parser restructures them), or markup the parser would change (a `<div>` in a
  `<p>`, an unknown entity or a semicolon-less one the string renderer cannot prove (`&copy 2020`, `&amp chips`, `&#38` and a bare `&b=2` are fine; `&foo`, `&page=2`, `&ampx` fall back), a style value the DOM rewrites: a value that is
  exactly `var(--name)` (and a one-token custom property) is written as is, but `var()` with a fallback, inside a longer
  value, `!important`, or next to another declaration of its shorthand family still falls back);
- state changed after the first render (in `componentDidLoad`, a timer, a continuation), a timer or microtask started
  in a render, `writeTask`/`readTask`;
- any hook or render that touches a DOM global (`document`, `window`, `typeof window`, `HTMLElement`...), a ref
  element's members, or an event with listeners other than the emitter's own. One thing of the host element is
  answered: a shadow component's light children, read with `this.el.querySelector` / `querySelectorAll` / `children`
  / `hasAttribute` / `getAttribute` (the "show a wrapper only if a named slot is filled" pattern). The selectors are
  `simpleSelectors`' (a tag, `[attr]`, `[attr="v"]`, `:not([attr])`, comma lists) plus `.class` and `#id`; the result
  may be tested, counted, and asked `hasAttribute` / `getAttribute` / `tagName` / `querySelector` / `children`. It falls
  back for any other selector, any other member of a result, light children that have parts, svg or a component, a
  light-DOM component, the host's `class`, and a query made before the host's light children are known.

Refs and spreads on elements, svg templates, lists, `<Host>`, reflected props and light components without children
are supported.

**Isolation.** The string path has no DOM globals, and while it renders every DOM global throws (that is how a hook
touching `document` is detected and the page falls back). The fallback renders in an isolated happy-dom window whose
globals exist only while it renders and are removed after, so `typeof document` is `'undefined'` in your hooks,
before, during a string render and after. The two renderers never run at the same time; renders are queued.

**Differences to know.** A page that falls back runs its hooks twice (once on the string path, which discarded its
result). A module-level counter used for ids sees both runs. A non-stencilrs custom element is a plain element for
the string renderer.

**Setup.** `stringRenderer: true` (needs `runtime: 'stencilrs'`, `docs/vite-plugin.md`) makes `vite build --ssr`
also write `<outDir>/string/<entry>.js`, the same bundle importing `@popcorn245/stencilrs/runtime/string`. Pass
`createRenderer` the entry's path or URL (the string variant is found next to it), or a `load({ renderer })`
function that imports the one asked for. Without the option, `renderer: 'string'` throws a message naming it.

### Express: `stencilEngine` on the string renderer

`stencilEngine` (`@popcorn245/stencilrs/express`, [docs](https://popcorn245.github.io/StencilRS/guide/ssr#express)) renders views with Stencil's hydrate app on mock-doc
by default. For an app built with this runtime it renders with the string renderer instead, with the same happy-dom fallback per page as above:

```js
// vite.config.ts: stencilrs({ runtime: 'stencilrs', stringRenderer: true }); then `vite build --ssr` writes dist/server/entry-server.js and dist/server/string/entry-server.js
app.engine('html', stencilEngine({ hydrate: './dist/server/entry-server.js', workers: 'auto', renderCache: true }));
```

**Which runtime.** `runtime: 'auto' | 'stencil' | 'stencilrs'` (default `'auto'`), named as the Vite plugin's. `'auto'` looks at `hydrate`: a path or URL with a
`string/<entry>` build next to it, which is what `stringRenderer: true` writes and nothing else does, is the stencilrs runtime's; anything else (a hydrate app of
Stencil's `ssr` target or `buildHydrate`, a module object, a promise) is Stencil's and renders as before, Ionic included. `runtime: 'stencilrs'` states it (a missing
string variant is then an error naming `stringRenderer: true`; the entry must be a path or URL), `runtime: 'stencil'` states the other.

**What it does.** The string renderer renders a page's body markup, so a view that is a document (a doctype or `<html>`) is cut at its `<body>`: the head and what
follows the body go through as written, the body is rendered with bare ids (`compactIds: true`, as `'auto'` picks for a whole document), and the `<style sty-id>`
blocks of scoped components and the hydration chunk's `<link rel="modulepreload">` that the render starts with are put at the end of the `<head>`. A fragment view is
rendered as it is (`compactIds: 'lists'`, its styles in front). The view's own `<script>` elements (the client bundle's `<script type="module">`, inline data) are set
aside while the page renders and put back as they were, because a script in the markup would make the page fall back. Everything else of the engine works as it does for
Stencil's runtime, on the string renderer's output: the inner engine and `locals`, `workers` (each thread loads the string bundle once), `renderCache`, `warmup`,
`shadowStyleLinks` (each shadow root's `<style sty-id>` becomes the shared sheet, with `guard`, the `Link` header and `earlyHints`), `engine.stream`/`streamView` (a view
without islands is one chunk) and `engine.renderFragment`.

**Options.** The render options of the engine (`renderOptions`, and the `stencil` local of one `res.render`) are this runtime's: `resumable`, `lazyDefine`,
`compactIds`, `hydrateChunk`, `nonce`, and `fullDocument` (inferred from the view). Stencil's (`serializeShadowRoot`, `prettyHtml`, `buildId`, ...) are ignored:
encapsulation is each component's own. A page that falls back to happy-dom (which has to be installed) puts a `warn` diagnostic naming the reason through `onDiagnostic`,
once per reason.

**Not available.** `islands` (a TypeError at `stencilEngine(...)`): islands render the shell and each island as fragments with their own hydration id ranges
(`idBase`), and this runtime numbers hosts per render, one state script for the page, so pieces rendered apart cannot be put together yet. `idBase` is an error.
`serializeShadowRoot: 'scoped'` does not turn shadow components into scoped ones; give the component the encapsulation you want.

**Speed.** `examples/express/bench/` (`node bench.mjs`) renders the same components both ways through the engine: a list of 50 items with a label, a badge and a toggle
each (nested shadow components with slots), and the same list as scoped components. See the table in the pull request that added it, and rerun it on your machine.

### Resuming: components that wait for an event

By default (`createRenderer(load, { resumable: true })`) the page also carries each component's
state, in one `<script type="rs/state" e="click">`: per component id, the members that differ
from a fresh instance; `e` lists the events the page delegates. Each element with a handler
carries `r:e="click"` (bare when the handler is the nearest server-rendered component's, `r:e="1:click"`
otherwise). So a handler on a node slotted into another component, rendered by the server or only by
the client (an element library's, say), wakes the component that wrote it. A component whose state can't go through JSON, or that listens to a DOM event the
document doesn't delegate, carries `s-rh`: it hydrates on load.

On the client, a component that can wait doesn't render on load, and its element stays as the
server wrote it. The state script is parsed the first time anything needs it. A component takes
its state then, whether or not it waits (a parent that waits won't pass it its props). It hydrates
in place when something needs it:

- an event that reaches one of its handlers (one capture listener per delegated event type on the
  document wakes the component before the event gets to the element)
- the primary-button `pointerdown` before a click, on the path to a `click` handler (see
  [Lazy define](#lazy-define-lazydefine-wake-the-default-deviates-from-the-web-platform))
- a change to a property or state
- `forceUpdate`, or `componentOnReady()`
- an event a child emits to one of its handlers

A component waits only if nothing in it has to run on load. That means no `componentWillLoad`,
`componentDidLoad` or `connectedCallback`, no window or document listeners, no signals, and no
`s-rh`. Anything else hydrates on load as before.

**Interactive before the runtime arrives.** After the state, the server writes a 300-byte inline
script that catches the page's delegated events from the moment the HTML is parsed, and fires
`rsinit`. When the runtime loads it stops the catcher; once the components are defined, each
caught event wakes the components on its path and their handlers run along it, innermost first
(`stopPropagation` is honoured). A handler then sees `currentTarget` as null, and the event's
default action has already happened, as with Qwik's loader.

**Lists that wait inside a woken component.** A list whose render ran nothing that the client
needs (no events, refs or slots of its component, no props that aren't plain values, and every
component in it has its own state) gets `~<last claim>:<node count>` on its first node's mark
(`<!--^t6~2005:1500-->`). When its component wakes, the scan steps over those nodes without
reading them, and the render keeps the list's value instead of adopting it. While each render
gives an equal value (same templates, keys and values), the list stays as the server left it. The
first different value adopts the server's nodes in place, then updates them as usual.

This is Qwik's resumability, adapted: Qwik also skips running components on load and wakes code on
events. Unlike Qwik, the component's code is already loaded (9.5 KB gzip for the whole runtime, less when `runtimeFeatures` leaves parts out),
so waking it costs a render, not a network round trip.

### CSP: a `nonce` for the bootstrap script

```js
render(html, { nonce: res.locals.cspNonce }); // createRenderer / createStringRenderer, per render
app.use(engine.nonce((req, res) => res.locals.cspNonce)); // Express engine: a string or (req, res) => string, as streamView's `nonce`
```

A resumable page ends with the event-queue `<script>`. Under `script-src 'nonce-...'` it needs the page's nonce, which the `nonce` render
option adds (`<script nonce="...">`). It takes base64 or base64url characters only; anything else is a `TypeError`. It is per render because a
nonce must be fresh per response. The `<script type="rs/state">` data block carries none: a non-JavaScript block is never executed, so CSP does not
apply to it. Without a nonce the output is byte-identical to before. `engine.nonce(...)` is middleware that sets `res.locals.stencil.nonce`
(the same as `res.render(view, { stencil: { nonce } })`); a nonce per request is part of the render options, so it misses `renderCache`.

### Single-pass rendering: `singlePass` (on by default)

```js
const render = await createRenderer(load, { renderer: 'string', singlePass: false }); // off; or per render: render(html, { singlePass: false }), or STENCILRS_SINGLE_PASS=0
```

The string renderer writes a page in one pass over its component tree when it can. The string variant of an SSR build (`stringRenderer: true`) gives each eligible
component a compiled `static __ssr`: a function that writes the component's HTML and state from its props, with no instance, no template values and no `JSON.stringify`.
Eligible is a light or scoped component with no lifecycle hook, constructor, `@Listen`, `@Watch`, `@Event`, reflected prop or base class, literal member defaults, and a
`render()` that is variable declarations and one returned JSX tree of plain elements, text, static child components and `.map()` / `Array.from({ length })` lists of them.
Other light and scoped components with no lifecycle hook, `@Listen`, reflected prop, style modes or async `render()` go through the single pass's own instance path.

A compiled function that names nothing outside itself but plain built-ins (`Math`, `String`, `Intl`, ...), in a component whose children are all the same, is
marked `__ssrSealed`: a single pass over such a tree installs none of the DOM-global traps, which cost little on Node but several microseconds a render on Bun.
A module constant, an imported helper or a global in `render()` keeps the traps.

Which pages it takes:

- The first render of a page (by its markup) is the general renderer's. The single pass takes the page from the second render on, and only if that first render met
  nothing it does not model: a shadow component, a hook, an `h()` vnode, `<Host>`, a value that is not a string, number, boolean or template, and so on. A page it does not
  take costs nothing more than before, and no `render()` runs twice for it.
- If a later render meets such a thing after all (a value of another type than in the first render), the general renderer renders that page again from the start, so a
  `render()` with side effects (a module-level counter) runs twice that once. The component where it happened is not tried in a single pass again, and a page that keeps
  falling back (more than one render in nine) stops being tried.
- The output is the general renderer's, byte for byte, in every mode (`spike/compare/check-identical.mjs`).

The 500-card page (`spike/compare/bench-ab.mjs`, 4 shared vCPUs, median / p25 ms): `singlePass` on 0.57 / 0.48, off 1.63 / 1.25, `solid-js` `renderToString` 0.70 / 0.56.
The Express bench's scoped page (`list-50-scoped`): 0.10 ms on, 0.58 ms off. Its shadow page (`list-50`) is the general renderer's either way.
`stringRenderer: { ssrRender: false }` (or `STENCILRS_SSR_RENDER=0`) builds the variant without the compiled functions.

### Smaller resumable HTML: `compactIds` (`'auto'` by default)

```js
const render = await createRenderer(load, { compactIds: 'lists' }); // or per render: render(html, { compactIds: true })
```

Most of a resumable page's gzipped weight is marks and state, not content. `compactIds` has these values:

- `'auto'` (the default): the renderer decides per render. It writes `true` when the markup it was given is a complete document (it opens with
  a doctype or `<html>` and ends with `</html>`: the whole page, in one call), and `'lists'` for anything else (a fragment, an island, a body part
  that goes into a shell). The renderer cannot see how its output is sent, so a document that is streamed out of order or stitched after the
  render needs `compactIds: 'lists'`. The string renderer does not take a document: the hybrid one renders it with happy-dom, as it always did.
- `'lists'`: a regular list (two or more entries, each one element of the same host, claim numbers in step) keeps only
  its first entry's marks; the list mark carries the count (`~2005:502*500`) and the client writes the rest back before it reads
  them. Any other list keeps every mark.
- `false`: every mark, as before lists became the default.
- `'ids'`: `s-rs` is written bare and the state script becomes an array; the client numbers hosts in document order.
- `true`: both `'ids'` and `'lists'`.

The 500-card benchmark page (gzip / brotli): `false` 15,944 / 6,834 B; `'lists'` 10,072 / 4,636 B (-37%);
`'ids'` 12,976 / 6,046 B; `true` 6,907 / 3,582 B (-57%). The bench page is a fragment, so `'auto'` gives it the `'lists'` figure; the same page
rendered as a document gives the `true` one. Client load and first click unchanged in Chromium; the client runtime
carries about 200 B gzip for lists. The string renderer takes about 3 to 6% longer with lists (the numbering pass blanks the left-out marks).

Limits: ids rely on document order. A host whose kind of id is not its page's (a bare page that gets a fragment rendered with `'lists'`
stitched in, or the reverse) takes no state from the page: it hydrates over its markup and renders again if that does not match, instead of
reading another host's state. Two resumable renders in one page still share one state script (the first), so stitching them is not supported
in either mode. Lists do not rely on ids, but a third party that reorders a list's entries before the runtime reads
them is not detected. Stencil's hydrate app (`stencilEngine`, islands, streaming) has no `compactIds`. Details:
[spike-html-weight.md](spike-html-weight.md).

### Lazy define: `lazyDefine: 'wake'` (the default, deviates from the web platform)

On a resumed page, most of the load-time JavaScript is the browser upgrading every server-rendered card when
`customElements.define` runs (500 cards: define plus constructors plus `connectedCallback`, about two thirds of the load
script). `createRenderer(load)` (both renderers) does this by default: it writes `ld="wake"` and `lt="tag1,tag2"` on the state script. `lt` lists the tags with no instance that must
hydrate on load. The client does not call `customElements.define` for those tags; it defines a tag the first time
something needs it:

1. an event whose path contains an instance of the tag (including events replayed from before the runtime loaded, and
   events a child emits);
2. a template or node part the runtime renders that contains the tag;
3. a call of `componentOnReady()`, `forceUpdate(el)` or one of the component's public methods on an instance;
4. an element of the tag that app code connects to the document (`createElement`, `innerHTML`, `importNode`, a framework).

A click has a press before it, so a `pointerdown` of the primary pointer's primary button (a left click, a tap, a pen) wakes what
the click would wake, both the tags held back and the waiting components. The press is not replayed, and the click that follows only
runs the handler. This moves the wake into the time between press and release, and does not remove it. A press that never becomes a
click (a drag, a touch scroll that starts on a component, a long press) wakes the components all the same, which is the accepted cost.
A click from the keyboard has no press and wakes as it arrives.

Defining upgrades every instance of the tag at once, so the cost moves to that moment. Measured on the 500-card load
page (median of 15 loads, desktop / mobile profile = 4x CPU, 150 ms RTT; `docs/spike-lazy-define.md`): main-thread JS
during load 5 to 2 ms / 23 to 11 ms (Qwik 2 / 9), interactive time unchanged, first click to DOM about +4 ms desktop and
+8 ms mobile (about 55 ms against Qwik's 83 ms), next clicks unchanged. With `lazyDefine: null` the output is byte-identical to
what renderers wrote before `'wake'` became the default.

**Opting out.** `createRenderer(load, { lazyDefine: null })` for every render, or `render(html, { lazyDefine: null })` for one
(`false` is the same as `null`; a per-render value wins over the renderer's). Opt out when a page cannot live with the list below,
for example one that waits on `customElements.whenDefined(tag)` for a tag nothing touches, or a `:not(:defined)` rule. Only
resumable renders are affected: `resumable: false` writes no state script, so there is nothing to hold back and no `ld` / `lt`.
It is a `createRenderer` / `createStringRenderer` option only: Stencil's hydrate app (`runtime: 'stencil'`, `stencilEngine`,
islands and streaming, which render through it) does not read it.

**Recommended mode: `'wake'`.** `'idle'` (define one held-back tag per background task when the browser is idle) still works but
does not remove work, it moves it: the load figure does not change (25 to 25 ms mobile), only the first click gets cheaper. It is
not worth the deviations below on its own, so `'wake'` is the mode to use. Turn both off in development (`lazyDefine: null`) (hot reload expects
the tag to be registered when the module runs).

What differs from the platform while a tag is held back (everything the page can observe):

- `customElements.get(tag)` is `undefined`, `customElements.whenDefined(tag)` stays pending, and `:defined` does not match its
  instances. A rule such as `:not(:defined) { visibility: hidden }` would keep the cards hidden: the server warns once per
  process when a `<style>` of a resumable page (component styles included) uses `:defined`; the message names `lazyDefine: null` as the way out. Stylesheets loaded with `<link>` are
  not checked. Pages without such a rule are unaffected.
- Methods before the first wake: `componentOnReady` and the component's `@Method`s (named by the compiler; for a hand-written
  component without that list, every own method that is not a lifecycle hook, listener, watcher or starts with `_`) are installed on
  `HTMLElement.prototype` as accessors that return a forwarding function for a held-back tag and `undefined` for every other
  element. Calling one defines the tag, upgrades the element and calls the real method, so `await el.componentOnReady()` and
  `await el.bump(1)` work as on a defined element and resolve after the upgrade. The accessors are removed when the tag is
  defined. Side effects: `'bump' in anyHtmlElement` is true while the tag is held back, and assigning `el.bump = x` on another
  element creates an own property as usual. `forceUpdate(el)` defines the tag itself.
- Client-created instances: one `MutationObserver` on the document (childList, subtree) runs while any tag is held back and
  defines the tag of an element that gets connected, then disconnects when nothing is held back. What the page adds is searched
  with one `:not(:defined)` selector, so its cost does not grow with the number of tags held back. It is cheaper and less
  intrusive than patching `document.createElement`/`importNode`/`innerHTML`, which would not cover the parser, a framework's
  templates or `cloneNode`. The element is upgraded in the microtask after it is connected, not synchronously: code that
  creates and appends an element and then reads a getter in the same task sees a plain element (methods still work, see above;
  properties set before the upgrade are kept). An element that is only created and never connected, or created inside another
  shadow root by code outside the runtime, is not watched. The observer starts at `DOMContentLoaded` so the parser's own
  instances are not mistaken for new ones.
- Property sets on an unupgraded element become an own property that the constructor captures on upgrade; getters of computed
  properties are `undefined` before. Attribute changes made before the upgrade are replayed by the upgrade.
- A user capture listener on `document` registered before the runtime's runs before the upgrade and sees the card without its
  methods.
- `whenDefined` in app code or a third-party loader hangs until a wake, so do not wait for a tag that nothing touches.

It is the default because the cost is the list above and the load saving is large; `lazyDefine: null` restores the platform
behaviour. The `wake` tests (`:defined` and pending `whenDefined`, the `componentOnReady`/`@Method` shim before a wake, `forceUpdate`, the
`MutationObserver` for instances app code creates, replayed pre-runtime events) and the `idle` test pass in Chromium, Firefox and WebKit ([CI run](https://github.com/popcorn245/StencilRS/actions/runs/47453201014),
`PW_BROWSER=firefox|webkit node --test test/runtime-ssr.test.js`). Timings are the same in all three (median of 5 in CI, import to the replayed click applied: default 16 to 26 ms, `wake` 16 to 27 ms).

## Page-load benchmark against Qwik

`examples/starter/bench/load`: a page of 500 product cards, each with a like button, and a header
counter. It is the same page in stencilrs (server-rendered, resumable) and in Qwik 1.20.4
(`bench/qwik/load`, `renderToString`, resumed). Every load uses a fresh browser context with no
cache, and the server gzips. Two profiles: desktop (no throttling) and mobile (4x CPU slowdown,
150 ms RTT, 1.6 Mbps down, as Lighthouse's mobile). Median of 15 loads.

| | stencilrs desktop | Qwik desktop | stencilrs mobile | Qwik mobile |
|---|---:|---:|---:|---:|
| HTML (KB gzip) | 15.9 | 20.6 | 15.9 | 20.6 |
| JS during load (KB gzip) | 8.9 | 22.9 | 8.9 | 22.9 |
| First contentful paint (ms) | 60 | 52 | 284 | 300 |
| Interactive (ms) | 20 | 45 | 339 | 374 |
| Main-thread JS during load (ms) | 5 | 2 | 20 | 11 |
| Total blocking time (ms) | 0 | 0 | 0 | 0 |
| First click on a card → DOM (ms) | 7.6 | 15.7 | 38.0 | 77.4 |
| Next click, another card (ms) | 1.2 | 13.1 | 6.1 | 31.4 |
| Click on the header counter (ms) | 1.4 | 14.1 | 15.8 | 25.0 |

Interactive is when each page's inline loader catches events (`rsinit`, Qwik's `qinit`).

Where the gains came from, mobile, in order:

| Step | What changed | Result |
|---|---|---|
| Resuming | components wait instead of hydrating on load | main-thread JS 188 → 28 ms, blocking 183 → 0 ms |
| Lists that wait | the counter's render keeps the 500-card list as the server left it | counter click 44.7 → 7.5 ms |
| Marks relative to their component | `r:n="1"` instead of `r:n="2.1"` | HTML 28.8 → 15.9 KB gzip |
| Inline catcher with replay | interactive once the HTML is parsed | interactive 410 → 339 ms |
| State parsed on demand, `s-rh`, `e` | nothing parsed or reflected per component on load | main-thread JS 28 → 20 ms |

Qwik still runs less script during load (11 ms against 20 ms on mobile). Most of the rest is the
browser upgrading the 500 card elements, which every custom element pays once its tag is defined.

Run it:

```sh
cd examples/starter
npx vite build --config bench/load/vite.config.ts && npx vite build --ssr --config bench/load/vite.config.ts
node bench/load/render.mjs
(cd bench/qwik/load && npx vite build && npx vite build --ssr src/entry.ssr.tsx && node render.mjs)
node bench/load/run.mjs 15
```

## Benchmark

`examples/starter/bench`: a js-framework-benchmark style table and 1,000 small components. The
same source is built for Stencil's runtime and for this one. The same components are also written
for [Solid](https://www.solidjs.com) 1.9.9 (`bench/solid`) and [Qwik](https://qwik.dev) 1.20.4,
client-rendered (`bench/qwik`). Table rows have click handlers on every framework, as in
js-framework-benchmark: the label selects the row and the remove icon removes it.

Measured 2026-12-31 on `next` after 4b5b864 (Stencil 5.0.0-rc.27), headless Chromium (Linux, cloud
container, 4 shared cores), in milliseconds: the median of 6 runs of `run.mjs 15`, each itself a
median.

- **work** is `componentWillRender` → `componentDidRender`: render plus DOM commit, like for like.
- **total** is from the call to the commit. It also includes the time Stencil's runtime waits for
  its next animation frame before writing; this runtime writes on a microtask. Solid writes the DOM
  synchronously, so its total is the call itself. Qwik has no hook to time a render by, so its total
  runs to the last DOM mutation of the change (a `MutationObserver`).

| Case | Stencil work | stencilrs work | Stencil total | stencilrs total | Solid total | Qwik total |
|---|---:|---:|---:|---:|---:|---:|
| create 1,000 rows | 14.8 | 4.7 | 29.2 | 5.0 | 4.2 | 13.2 |
| replace 1,000 rows | 23.2 | 7.7 | 31.3 | 8.0 | 7.6 | 17.0 |
| update every 10th row | 6.1 | 0.5 | 11.1 | 0.7 | 1.8 | 7.7 |
| select a row | 5.8 | 0.3 | 11.3 | 0.4 | 0.5 | 7.6 |
| swap two rows | 6.0 | 0.4 | 13.2 | 0.5 | 0.4 | 7.9 |
| remove a row | 6.0 | 0.4 | 10.2 | 0.5 | 0.3 | 7.4 |
| create 10,000 rows | 167.1 | 40.1 | 170.5 | 42.8 | 34.1 | 157.1 |
| append 1,000 to 1,000 rows | 18.7 | 4.4 | 23.4 | 4.7 | 3.8 | 18.2 |
| clear 1,000 rows | 5.1 | 3.4 | 9.7 | 3.5 | 4.3 | 6.5 |
| 1,000 components: create | | | 15.2 | 6.7 | 6.4 | 12.6 |
| 1,000 components: change a prop on each | | | 17.2 | 13.8 | 14.0 | 17.7 |

With a listener on each label and remove icon, this runtime is behind Solid on creating rows (1,000,
10,000 and appending), taking about 20 to 25% longer: it adds a listener to every element, where Solid and Qwik
delegate to one listener. Replace, swap and remove are also slightly behind.

Bundle JS:

| Runtime | Raw | Gzip |
|---|---:|---:|
| Stencil | 40.9 KB | 15.5 KB |
| stencilrs, as benchmarked | 27.8 KB | 11.3 KB |
| stencilrs (hydration in place, resuming and signal bindings included; `runtimeFeatures: false`) | 40.2 KB | 15.5 KB |
| stencilrs, `runtimeFeatures: 'client'` (the reference app, shadow DOM only; not re-measured with the rows above) | 11.2 KB | 4.5 KB |
| Solid | 13.9 KB | 5.6 KB |
| Qwik | 57.4 KB | 25.0 KB |

Stencil's figure is its standalone runtime as the Vite plugin builds it, with the `BUILD` flags
computed from the bench's components. Qwik's figure counts every chunk, though Qwik loads them
lazily.

Qwik's main strength, resuming server HTML, is measured in the page-load benchmark above.

Run it:

```sh
cd examples/starter
npx vite build --config bench/vite.stencil.config.ts
npx vite build --config bench/vite.stencilrs.config.ts
(cd bench/solid && npm install --legacy-peer-deps && npx vite build)   # optional; skipped if dist-solid is missing
(cd bench/qwik && npm install && npx vite build)   # optional; skipped if dist-qwik is missing
node bench/run.mjs 15
```

## Ionic: before and after

Ionic (`examples/ionic`, 95 components, Stencil 5) is the test bed for large libraries. Three builds of the same source: Stencil's runtime
through this plugin (`build:stencilrs`, the default), this runtime (`build:stencilrs-rt`), and this runtime with per-tag loading (`build:stencilrs-rt-lazy`).

**Before** (2026-12-07, first attempt): the build failed on `textarea.tsx` (expressions inside `<textarea>`); without it, the first parity run
had 64 of 192 tag/mode pages over 1% pixel diff, 110 structural differences and 19 new console errors, and `ion-toggle` was invisible. Missing were
style modes (ios/md), scoped mode classes, Stencil's load order (methods callable before the upgrade, children waiting for parents), slotless
light-DOM components keeping their children, host attribute parsing, and events emitted before a listener existed.

**After** (issues #249–#287): every component builds and renders like the default runtime.

| Check | Before | After |
|---|---|---|
| Build | fails (`textarea`) | 95 components |
| `check:rt-parity`, 96 tags x 2 modes | 64 over 1% pixels, 110 DOM diffs, 19 new errors | 0, 0, 0 (single bundle and `lazy`) |
| `npm run screens`, 5 app screens x 57 steps x 2 modes | n/a | identical to the default runtime, but for one known difference (below) |
| Ionic interactions (`bench-interactions.mjs`) | n/a | at parity or faster ([table](#ionic-interactions-on-this-runtime-issue-267)) |

Page load, gzip KB of JS and CSS / ms until the page is ready, Chromium at 4x CPU:

| Page | Default runtime | This runtime | This runtime + `lazy` |
|---|---:|---:|---:|
| 1 tag | 228.1 / 222 | 228.8 / 214 | 24.0 / 172 |
| 10 tags | 228.1 / 350 | 228.8 / 292 | 67.8 / 303 |
| 34 tags | 228.1 / 466 | 228.8 / 431 | 127.9 / 434 |

The runtime alone is about as large (Ionic's own code dominates) and boots 4-17% faster; `lazy` is what cuts the bytes, by 44-89%.

The screens (`examples/ionic/screens/`: tabs with nav, sign-in form, settings with selects / datetime / range, overlays, a feed with search,
sliding items, reorder, refresher and infinite scroll) found three bugs the tag gallery could not: nodes rendered by helpers in other modules
missed the scope class (#284), an `ion-select` popover kept a focus ring after a mouse click in the lazy build (#285, Ionic's race, closed by
`lazy.warm`), and properties read before a lazy tag loads are `undefined` (documented in vite-plugin.md). The one difference left is a bug of
the default runtime build, not this one: in ios its `ion-toolbar` misses `toolbar-searchbar` (the searchbar's first event is lost); this runtime and
stock Ionic set it.

## Ionic interactions on this runtime (issue #267)

`examples/ionic/bench-interactions.mjs` loads the Ionic build (`dist-stencilrs`, Stencil's default runtime, and `dist-stencilrs-rt`, this runtime) in Chromium at 4x CPU
(CDP `Emulation.setCPUThrottlingRate`) and drives real mouse and keyboard events through CDP: toggle one `ion-toggle` in a 200-row `ion-list`, type in an `ion-searchbar` that filters
200 rows (by `hidden`, and by re-rendering the children), open and close `ion-modal` / `ion-popover` / `ion-alert`, switch `ion-segment` and `ion-tabs`, append 50 `ion-item`s (twice: cold,
then warm), `ion-datetime` next month, `ion-accordion` expand. Each run is a fresh page per (scenario, build), builds interleaved, median of 9. Per step: `paint` (event to the frame after
its handlers), PerformanceEventTiming (`durationThreshold` 16, so quieter events read 0), `script` (CDP `ScriptDuration`), style+layout, long tasks. `--profile <scenario> [--trace]`
writes a CPU profile (top self time; `--trace` adds the renderer's main-thread time by trace event); `--extra name=dir` serves another build, which is how the runs below compare this
change with the one before it. Raw numbers: `interactions-2026-12-07.json`. All numbers are 4x-throttled milliseconds, a quiet machine (load under 1; an earlier run at load 27 moved
single medians by 50% and is not used).

| Step | default runtime paint / script | this runtime before paint / script | after paint / script |
|---|---:|---:|---:|
| toggle in 200 rows | 159 / 8 | 156 / 10 | 152 / 9 |
| searchbar type, hide rows | 20 / 7 | 18 / 6 | 16 / 7 |
| searchbar type, re-render rows | 203 / 112 | 159 / 111 | 150 / 102 |
| modal open / close | 12 / 6, 5 / 1 | 9 / 5, 14 / 1 | 9 / 4, 9 / 1 |
| popover open / close | 8 / 4, 9 / 1 | 8 / 4, 10 / 1 | 14 / 4, 12 / 1 |
| alert open / close | 6 / 4, 7 / 1 | 15 / 3, 9 / 1 | 11 / 4, 6 / 1 |
| segment switch | 18 / 12 | 12 / 9 | 13 / 8 |
| tabs switch | 20 / 8 | 20 / 7 | 21 / 7 |
| append 50 items (cold) | 113 / 64 | 102 / 68 | 97 / 66 |
| append 50 items (warm) | 98 / 46 | 88 / 56 | 85 / 56 |
| datetime next month | 17 / 106 | 15 / 108 | 11 / 97 |
| accordion expand | 18 / 14 | 18 / 11 | 19 / 10 |

What it says:

- **This runtime is at parity with Stencil's default on Ionic interactions** (equal or faster on paint in nearly every row; about 10 ms more script on append, warm). Single paint readings under 16 ms sit
  below the frame and event-timing resolution, so differences there are noise.
- **The slow rows are not the runtime's.** Toggling in 200 rows costs ~150 ms to the next paint with 8 ms of script, on both runtimes: with 20 rows it is ~25 ms, and the
  trace puts 347 of 472 ms of the main thread in `Layerize` (compositor layer building for the 200 shadow-DOM rows). Datetime next-month is ~100 ms of Ionic's own render code
  (`Intl.DateTimeFormat` built per cell in `getDateTimeFormat`, ~70 ms), the runtime part is ~11 ms. Both are the same on either runtime and belong to Ionic's components and CSS. The Vite plugin's
  [`intlCache`](vite-plugin.md#sharing-intl-formatters-intlcache) takes most of that Intl cost away (numbers below).
- Where the runtime does matter, creation (append 50, re-render 200 rows), a profile of 400 appended items shows no single hot spot: runtime functions are each under 5% of script; the
  rest is DOM creation, Ionic's `componentWillLoad` / `render` and event dispatch.

Changes (all behaviour-preserving, `test/runtime-hot-paths.test.js` covers the observable ones; Ionic's parity check output is identical before and after):

- `Base` constructor: the scan for properties set before the upgrade (`hasOwnProperty` for every member name, ~20 on `ion-item`) runs only when the element has any own property, which a fresh `createElement` never does.
- `classSet`: a class name without whitespace (every key of a class map, most strings) is added without the regex split.
- A vnode element's scope class is checked once per element instead of `classList.contains` on every render.
- Shadow components adopt one shared `[sheet]` array per component and mode instead of allocating one per instance.

Together they take about 5 to 10% off the script of creation-heavy steps (append, re-render) at 4x; nothing else moved beyond noise.

`ion-datetime` built a new `Intl.DateTimeFormat` for every calendar cell (a profile of next-month put 138 ms self time in `getDateTimeFormat` and 74 ms in `getDayAriaLabel`, both inside the constructor).
`intlCache` (on by default) rewrites `new Intl.X(locales, options)` in the project's modules to a memoising helper, so a formatter is built once per distinct locale and options. Median of 15 runs
(`node bench-interactions.mjs --runs 15 --only datetime,datetime-mount --builds before,stencilrs-rt`), 4x CPU, load about 1, ms; `datetime-mount` inserts an `<ion-datetime presentation="date" value="2026-12-07">`
and measures to the first frame with its calendar days:

| Step | | paint | eventTiming | script | task | style + layout | long tasks (n / ms) |
|---|---|---:|---:|---:|---:|---:|---:|
| datetime mount | before | 563.8 | 528.0 | 443.7 | 601.1 | 67.2 | 1 / 493.0 |
| | after | 358.1 | 336.0 | 272.8 | 384.5 | 55.7 | 1 / 310.0 |
| datetime next month | before | 17.3 | 24.0 | 147.4 | 263.3 | 15.3 | 1 / 151.0 |
| | after | 14.6 | 24.0 | 35.9 | 148.3 | 15.1 | 0 / 0 |

Script time falls by 76% on next-month and 39% on mount (the first render still builds each distinct formatter once). Ionic's parity check output is identical before and after.
