# stencilrs

[![CI](https://github.com/popcorn245/StencilRS/actions/workflows/ci.yml/badge.svg)](https://github.com/popcorn245/StencilRS/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/@popcorn245/stencilrs)](https://www.npmjs.com/package/@popcorn245/stencilrs)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

**[Stencil v5](https://github.com/stenciljs/core/tree/v5) components, compiled by Rust.**

stencilrs replaces the slow part of the Stencil compiler: the TypeScript transform layer that turns
a component file (`@Component`, `@Prop`, `@State`, JSX…) into a working custom element. It is a
Rust port on [oxc](https://oxc.rs), runs as a Vite 8 plugin, and produces **the same output as
Stencil v5**: about **20× faster per file** and **6.3× faster** for a production Vite build. From a
fresh process, with module load counted, a build is about **3.2× faster** and the dev server answers
its first request about **2.2× sooner** than Stencil v5's. On Ionic's 94 components a build is **17×** faster cold and **27×**
warm, and the dev server is ready **23×** sooner (Stencil 5.0.0-rc.21, measured on popcorn-ai under WSL2 on 2026-12-10,
[details](https://popcorn245.github.io/StencilRS/benchmarks.html#cold-start-a-fresh-process); the earlier Windows reference run is in
[docs/bench-tower-2026-12-09/](docs/bench-tower-2026-12-09/), where Windows file and process costs narrow every ratio).

You write components exactly as you would for Stencil v5. stencilrs compiles them, and Stencil's
own runtime (`@stencil/core`) runs them in the browser.

[![Ionic Framework's core built three ways: cold build, dev server start and per-file transform, stencilrs against Stencil 5 and Stencil 4](site/public/img/chart-ionic-headline.png)](https://popcorn245.github.io/StencilRS/benchmarks.html)

Ionic's core, built three ways (lower is better; bars are medians of 10 runs, whiskers min to max; measured on popcorn-ai,
NVIDIA RTX Spark N1X, 20 cores, Ubuntu under WSL2). Every measure, the watch rebuild included (stencilrs 2× faster than Stencil 5 since
[#85](https://github.com/popcorn245/StencilRS/issues/85)), is a chart on the
[Benchmarks page](https://popcorn245.github.io/StencilRS/benchmarks.html), drawn from the data files.

**Docs and live components:** [popcorn245.github.io/StencilRS](https://popcorn245.github.io/StencilRS/)

## Install

```sh
npm install --save-dev @popcorn245/stencilrs vite@8 \
  @stencil/core@5.0.0-rc.21 @stencil/unplugin@5.0.0-rc.21
```

Node 22 or newer, or Bun 1.5 or newer ([numbers](docs/bench-bun-2026-12-19.md)). Prebuilt binaries ship for Linux x64/arm64 (glibc 2.17+, and musl, so Alpine
works), macOS x64/arm64 and Windows x64/arm64; no Rust toolchain needed. On any other platform the
loader fails with an error naming it; you can [build from source](#develop). Install with optional
dependencies on (no `--omit=optional`), since npm delivers the binary as one.

## Use it with Vite

```ts
// vite.config.ts
import stencilrs from '@popcorn245/stencilrs/vite';
import { defineConfig } from 'vite';

export default defineConfig({ plugins: [stencilrs()] });
```

```json
// tsconfig.json (the parts that matter)
{
  "compilerOptions": {
    "experimentalDecorators": true,
    "jsx": "react-jsx",
    "jsxImportSource": "@stencil/core"
  }
}
```

Import a component module anywhere and its custom element is registered:

```ts
import './components/my-counter/my-counter';
```

The plugin compiles component files, their stylesheets and the build flags with stencilrs, and
loads neither `@stencil/unplugin` nor Stencil's compiler (TypeScript, ~700 ms) unless it has to. A
file that uses something stencilrs hasn't ported yet falls back to Stencil's own compiler, loaded
at that point, so a project never breaks for want of a feature
([what is where](docs/vite-plugin.md)). The `docs`, `types`, `include` and `exclude` options are
done the same way: `import cem from '@stencil/unplugin/docs'` and `components.d.ts` come from
stencilrs' own metadata, and only a file with a type it hasn't ported yet takes its metadata
from Stencil's compiler.

### A smaller runtime (`runtime: 'stencilrs'`)

`stencilrs({ runtime: 'stencilrs' })` builds for stencilrs' own runtime instead of Stencil's, and its production
build ships only the parts your components use (`runtimeFeatures`, `'auto'` by default, which keeps hydration): a one-component
shadow-DOM app is 7.0 KB gzip, 4.5 KB with `runtimeFeatures: 'client'` (no server renders it), 9.0 KB with every optional part (`false`). Options, rules and sizes: [docs/runtime.md](docs/runtime.md#smaller-builds-runtimefeatures)
and [docs/vite-plugin.md](docs/vite-plugin.md#which-parts-of-the-stencilrs-runtime-ship-runtimefeatures).

### A faster server renderer

`stencilrs({ runtime: 'stencilrs', stringRenderer: true })` makes `vite build --ssr` also write a server bundle for a
DOM-free renderer; `createRenderer(entry, { renderer: 'string' })` (`@popcorn245/stencilrs/runtime/server`) then renders
a 500-card page in about 3 to 5 ms instead of 90 to 130, byte-identical, and renders any page it cannot reproduce with
happy-dom ([docs/runtime.md](docs/runtime.md)). Off by default.

`createRenderer` (both renderers) holds back `customElements.define` for resumed tags whose
instances all wait: mobile load JS on the 500-card page goes from 23 to 11 ms, and the first click costs 8 ms more. This is `lazyDefine: 'wake'`, the
default; it deviates from the web platform (`:defined`, `whenDefined`, methods before the first wake): the list is in
[docs/runtime.md](docs/runtime.md#lazy-define-lazydefine-wake-the-default-deviates-from-the-web-platform). Opt out with
`createRenderer(entry, { lazyDefine: null })`, or per render.

### Type declarations for a library

`stencilrs({ dts: true })` writes `components.d.ts` beside the build output, as `stencil build`'s
`types` output does: an `HTML<Name>Element` interface per component with its props and methods,
the tag in `HTMLElementTagNameMap`, typed custom events, and JSX `IntrinsicElements` (with the
`attr:` / `prop:` forms). Every name comes from the tag, as Stencil's does (`ion-accordion` is
`HTMLIonAccordionElement`, `Components.IonAccordion`, `LocalJSX.IonAccordion`), whatever the class
is called. It is off by default. `dts: { fileName: 'types/components.d.ts' }` picks the path inside the output directory.
`generateTypes([{ file, source }], { outFile })` does the same without Vite.

A library is published as `dist/`, so the declarations must not point at the sources. The types a
component uses are written into `components.d.ts`: those it declares in its own file (exported or
not) and those it imports from another module of the library by a relative path (`./types`), with
what they themselves name, once even when several components use the same declaration (two
different ones with the same name become `Detail` and `Detail1`). Types from packages stay imports.
A type that cannot be written in (a class, a name the module only re-exports, `keyof typeof SOME_CONST`,
which needs a value) is imported from where it came from, relative to the `.d.ts`: ship declarations at
that path too, or call `generateTypes` with `outFile` next to the sources. A type that cannot be
resolved at all becomes `any`, with a build warning. An object literal type may have method signatures
(`{ check(items: unknown[]): unknown }`); they are members, not types to import. Differences from
`stencil build`'s file that remain: a prop whose type the source never writes
(`@Prop() mode = getIonMode(this)`) and a `@Method` without a return annotation are `any` /
`Promise<any>` (there is no checker to infer them), and import aliases for same-named types from
different files may be numbered differently.

The default output suits a Stencil app that consumes its own components: it imports
`HTMLStencilElement` and `JSXBase` from `@stencil/core/runtime` and augments `@stencil/core`'s
`JSX`. For a library used by apps that are not Stencil apps (plain TypeScript, React, Vue), where
`@stencil/core` is not installed, write standalone declarations:

```ts
stencilrs({ dts: { standalone: true } }); // generateTypes(modules, { outFile, standalone: true })
```

Elements then extend `HTMLElement` directly (with the typed `addEventListener` overloads), there is
no `declare module "@stencil/core"`, and `LocalJSX` is exported (also as `JSX`) for the consumer to
merge into its own framework's JSX, for example `declare module 'react' { namespace JSX { interface IntrinsicElements extends LocalJSX.IntrinsicElements {} } }`.

### Type-check the build

stencilrs transpiles and never type-checks; `stencil build` does. `stencilrs({ typecheck: true })` runs
the checker for you, off by default (nothing changes without it):

```ts
stencilrs({ typecheck: true });
stencilrs({ typecheck: { tsconfig: 'tsconfig.app.json', bin: 'tsc' } });
```

- It runs `tsgo` (`@typescript/native-preview`, about 5x faster than `tsc`) when that package resolves from
  the project root, else `tsc` from `typescript`, else the build stops with a message that says what to
  install. `bin: 'tsgo' | 'tsc' | 'tsrs' | 'tsc-rs'` forces one; the two Rust checkers (below) are used only when named. `tsconfig` (default `tsconfig.json`, relative to the root)
  picks the config. It runs `--noEmit --skipLibCheck` (what `stencil build` forces), in a child process
  started without a shell.
- `tsc` and `tsgo` keep their state in `node_modules/.cache/stencilrs/typecheck` (`--incremental`), so a restart or an edit
  rechecks what changed and what depends on it. The ui-kit (137 components), an edit to one component: `tsc` 6.9 s to 2.2 s, `tsgo` 2.5 s to
  0.75 s. An edit to a file whose types `components.d.ts` imports is a full check the first time.
- The four checkers, on Ionic core (362 files, `--noEmit --skipLibCheck`, median of 7 interleaved runs on a shared
  4-core container; see [the spike](docs/spike-rust-typecheckers.md)):

  | `bin` | Package | Implements | Ionic median |
  |---|---|---|---:|
  | `tsc` | `typescript` | TypeScript 6.0.3 (what Stencil v5 pins) | 5.9 s |
  | `tsgo` | `@typescript/native-preview` | TypeScript 7.0 dev | 1.4 s |
  | `tsc-rs` | `tsc-rs` ([pingdotgg/ts-rust](https://github.com/pingdotgg/ts-rust)) | TypeScript 7.1 beta | 0.39 s |
  | `tsrs` | `tsrs` ([oxc-project/tsrs](https://github.com/oxc-project/tsrs)) | TypeScript 7.1 beta | 0.26 s |

  `tsrs` and `tsc-rs` implement TypeScript 7.1, not 6.0, so a project on TypeScript 6 can see new errors
  (Ionic reports one: its own `CloseWatcher` type conflicts with the 7.1 `lib.dom.d.ts`; official
  `typescript@7.1.0-beta` reports it too). Both are pre-1.0 releases. Otherwise their diagnostics matched
  `tsc` on Ionic and ui-kit, including injected TS2322, TS6133 and TS2339. They are opt-in for that reason.
- `vite build`: the checker starts at `buildStart`, so it overlaps the build, and is awaited before the
  bundle is written. A type error fails the build with the checker's diagnostics and writes no output.
- `vite` (dev) and `vite build --watch`: it runs once at start and again after a change to a
  TypeScript or JSON file (debounced, and a run still going is killed). The result goes to Vite's logger;
  a response is never held back for it, and a failed check does not stop the server.
- With `dts` on and a written build, the check starts after the output files, `components.d.ts`
  included, are written, so it sees the fresh declarations when your tsconfig includes them (this gives
  up the overlap with the write step; type errors then leave the output on disk). Without `dts`, keep a
  checked-in `src/components.d.ts` as Stencil projects do.

### Caches in CI

Compiled stylesheets are kept in `node_modules/.cache/stencilrs`, which a fresh CI job does not have. Keeping it between runs
halves a cold Ionic build (1.29 s to 0.63 s); [docs/vite-plugin.md](docs/vite-plugin.md#keeping-the-cache-in-ci) has a GitHub
Actions example and what is safe to share.

### Smaller production bundles

`stencil build` bundles Stencil's runtime with the feature flags (`BUILD.slotRelocation`, `BUILD.hostListener`, ...) computed from your components,
so a feature none of them uses is not shipped. The Vite plugin does the same by default for production builds of the default runtime
(`foldRuntimeFlags`): it reads the project's components at `buildStart` (in parallel, cached per file, rescanned in `--watch`) and the runtime
loses the features no component needs, 13 to 18 KB gzip on any app (the starter 29.9 to 16.4 KB, Ionic's tab pages 123.7 to 108.6 KB).

```ts
stencilrs({ foldRuntimeFlags: false });                  // off: the same output as before
stencilrs({ foldRuntimeFlags: { dirs: ['src', 'ui/src'] } }); // folders to scan (default 'src'); what the bundle imports is followed too
stencilrs({ buildFlags: { hydrateClientSide: false } });  // a client that does not hydrate server html: another 2.5 KB
```

When it cannot be sure which components a bundle has (a file nothing can read, a package of prebuilt components that shares the runtime) every flag
stays on and one warning names the files. [Details, numbers and the checks](docs/vite-plugin.md#smaller-production-bundles-foldruntimeflags).

For a ready project (dev server, component generator, tests in happy-dom and headless Chrome, app
and library builds) copy [`examples/starter`](examples/starter/README.md).

## Status

| Check | Result |
|---|---|
| Same output as Stencil v5's per-file compiler, 222 fixtures, in each of five outputs | **222/222**: metadata, diagnostics and code |
| Same scoped CSS as Stencil v5's `scopeCss`: its spec, every stylesheet here, 5,000 generated | **5,386/5,386**, byte for byte |
| Same metadata as a full `stencil build`, 136-component library | **136/136** |
| That library's spec suite (874 tests) | **874/874** with either compiler |
| Per-file compile, 228 files, source maps on ([chart](site/public/img/chart-uikit-transpile.png)) | **52 ms** vs 1.06 s (20×) |
| Production `vite build` of the library ([chart](site/public/img/chart-uikit-vite-build.png)) | **0.21 s** vs 1.31 s (6.3×) |

The two timing rows are the 2026-12-10 run against Stencil 5.0.0-rc.21 on popcorn-ai WSL2 (`docs/bench-popcorn-ai-wsl-2026-12-10/rc21/`).

Supported: every Stencil decorator (`@Component`, `@Prop`, `@State`, `@Event`, `@Method`,
`@Watch`, `@Element`, `@Listen`, `@AttachInternals`, `@PropSerialize`, `@AttrDeserialize`),
JSX, `styleUrl(s)` (per-mode ones too) and inline `styles` (scoped ones scoped at compile time, as Stencil does), component `globalStyle` and `globalStyleUrl`, shadow and scoped encapsulation, inheritance and mixins,
form-associated components, constants as decorator arguments and computed member names
(`@Watch(KEYS.open)`, enums, `resolveVar()`, `@Prop() [NAME]`), and source maps back to the
original TypeScript.

Not yet (these fall back to Stencil, or are tracked as issues):

- the Vite plugin's `docs` and `types` for a project with CSS-only components (`@component` in a
  stylesheet), or a `stencil.config` that can't be loaded: those go through `@stencil/unplugin`
- in the lazy (`loader-bundle`), `ssr` and spec-page outputs, decorated base classes
  and mixins with a computed `@Prop`/`@State` name or a `@Watch` options argument
- `complexType` for types that need the checker: `keyof` of anything but an object literal, a
  `const` object or an alias of those, `typeof` in an annotation, mapped and conditional types,
  intersections with a `null`, `any`, literal or `{}` member (the checker collapses those; an
  intersection with a union of objects is distributed), return types inferred from the body other
  than a promise of a boolean, a primitive `this.field`, `Promise.resolve(x)`,
  `new Promise<T>()`, `x as T` and the awaited results of annotated methods of the class
  (quirk 18), inferred object types, types from packages or
  tsconfig `paths`. Object, interface, branded-primitive and `Record<never,
  never>` intersections, `Intl.*Options` lib types, generic methods, `keyof typeof const` and
  generic aliases and interfaces with defaults work, as do the element types Stencil generates
  (`HTMLIonTabElement`, when a component of the project has the tag). `analyze(..., { complexTypes: true })` reports each
  as an error starting with `stencilrs:` ([#8](https://github.com/popcorn245/StencilRS/issues/8))

### Why did this file go to Stencil? Unions whose order depends on the whole program

Without the `stableTypeOrdering` option, TypeScript orders the members of some unions (a method
parameter or return type such as `MouseEvent | TouchEvent | PointerEvent`) by which member the checker
met first across the whole program. stencilrs never prints a union in an order Stencil would not print
for the same tsconfig, so it does not guess here: the file is left to Stencil's compiler, on purpose, and
the diagnostic says so (``stencilrs: the type of method `present` (a union whose order depends on the whole
program) is left to Stencil's compiler. Add "stableTypeOrdering": true to the tsconfig to compile it with
stencilrs.``). The fix is one line in `tsconfig.json`:

```json
{ "compilerOptions": { "stableTypeOrdering": true } }
```

With it (a TypeScript 6 option, and the only order TypeScript 7 has) the order is a function of the
types, stencilrs reproduces it, and nothing falls back for this reason. The option changes some type
strings (Ionic: 3 of 862 documented members, popover `present` and route `beforeEnter` and
`beforeLeave`), so it is your choice to make; stencilrs follows it. The Vite plugin
prints one line, once per plugin instance, through Vite's logger at info level when files go to Stencil
for this reason (`[stencilrs] 3 files have a union TypeScript orders by which member it met first; ...`).
Details: `docs/quirks.md`, quirk 18.

## How it works

Stencil v5 already bundles with Rolldown and handles CSS with Lightning CSS. What remained slow is
its TypeScript-compiler-API transform layer (about 13.7k lines). stencilrs ports that layer to Rust
and exposes it to Node through napi-rs; everything else, including the browser runtime, is
Stencil's own.

| Layer | Stencil v5 | stencilrs |
|---|---|---|
| Decorator, JSX and component transforms | TypeScript `CustomTransformers` | Rust on oxc |
| Bundling | Rolldown | Rolldown (unchanged) |
| CSS | Lightning CSS | Lightning CSS (unchanged) |
| Browser runtime | `@stencil/core` | `@stencil/core` (unchanged) |

Parity is held by golden output: [`parity/`](parity/README.md) compiles a corpus with real
Stencil v5 and compares stencilrs against it on every change. Where Stencil has a quirk,
stencilrs copies it on purpose ([`docs/quirks.md`](docs/quirks.md)). Design notes:
[`docs/transformers.md`](docs/transformers.md), [`docs/pipeline.md`](docs/pipeline.md).

## Server-side rendering

stencilrs builds the hydrate app too: `buildHydrate` from `@popcorn245/stencilrs/ssr` turns your components into the module that
`renderToString` runs from, with a single-pass serializer and guarded runtime patches (both on by default, each can be turned
off). Its output is byte-identical to Stencil 5's `ssr` output target. On Ionic 9.0.12 (`list-50`, declarative shadow DOM), on
popcorn-ai under WSL2 (NVIDIA RTX Spark N1X, 20 cores, Node 26; Stencil 5.0.0-rc.21; 2026-12-10; medians of 200 renders; Express at 8 connections):

| | Ionic published (Stencil 4) | Stencil 5 | stencilrs |
|---|---|---|---|
| ms per render | 251 | 18.0 | **16.5** |
| Express req/s | 3.8 | 51.6 | **55.0** |
| Express req/s, 8 workers | 23.2 | 252.0 | **277.8** |
| Express req/s, 8 workers + `shadowStyleLinks` (1,015 KB to 111 KB a page) | 23.4 | 276.2 | **280.6** |

The workers and `shadowStyleLinks` rows are what moves throughput; the renderer is Stencil's runtime in both columns, so
stencilrs's lead there is small (1.02× to 1.10×).

Most of the gap to Ionic's published hydrate app is Stencil 5 itself; stencilrs's part is the Stencil 5 column against its own.
Guide: [Server-side rendering](https://popcorn245.github.io/StencilRS/guide/ssr.html); all pages, cold start and memory on the
[benchmarks page](https://popcorn245.github.io/StencilRS/benchmarks.html#server-side-rendering-ionic).

## Server-render in Express

`@popcorn245/stencilrs/express` is an Express view engine that renders Stencil components on the
server. It wraps an engine you already use: EJS, Handlebars, Pug and the rest fill in the locals
as they always did, then the hydrate app's `renderToString` renders the components in the HTML
that comes out. There is no template syntax of its own, and Express is not a dependency of this
package. It reads like Stencil's server-rendering examples:

```js
import express from 'express';
import ejs from 'ejs';
import { stencilEngine } from '@popcorn245/stencilrs/express';
import * as hydrate from './dist/hydrate/index.js';

const app = express();
app.engine('ejs', stencilEngine({ hydrate, engine: ejs.renderFile, renderOptions: { serializeShadowRoot: 'declarative-shadow-dom' } }));
app.engine('html', stencilEngine({ hydrate })); // no inner engine: the file is the HTML
app.set('view engine', 'ejs');
app.get('/', (req, res) => res.render('home', { user }));
```

- `hydrate`: any hydrate app, one built by stencilrs (`componentExport: 'ssr'`) or by Stencil's own
  `ssr` output target; a module, or a path to one (loaded on the first render).
- `engine`: any `(path, locals, callback)` function (`ejs.renderFile`; wrap `pug.renderFile` or
  Handlebars to that shape). Omitted, the view file is read as HTML.
- `renderOptions`: `renderToString` options for every render. One view overrides them with the
  reserved `stencil` local: `res.render('home', { user, stencil: { serializeShadowRoot: 'scoped' } })`.
- `view cache`: when Express's setting is on (it is in production), plain HTML views are read once,
  and the flag reaches the inner engine as `cache`.
- Diagnostics: an error-level diagnostic is passed to Express as the error (`next(err)`); warnings
  go to `onDiagnostic` (default `console.warn`), once per unique message.
- `workers: n` (or `'auto'`, available parallelism minus one): render on a pool of `worker_threads`
  instead of the request thread, since `renderToString` is CPU-bound and one process renders on one
  core. Each worker loads the hydrate app once, so `hydrate` must be a path or URL (a module object
  cannot cross threads). The inner engine still runs on the main thread; only the HTML and options
  go in and `{ html, diagnostics }` comes out (about 1 ms of structured clone for a 1 MB page).
  `maxQueue` (default 100) bounds the renders waiting for a worker, `renderTimeout` (default 30 s)
  bounds one render; a crashed or timed-out worker is replaced and fails only its own render.
  `engine.ready` resolves when the workers have loaded, `engine.close()` stops them. Without
  `workers` nothing changes: renders run in-process.
- `renderCache` (opt-in; `true` or `{ max, maxBytes, ttl }`): keep rendered pages and answer a repeat request without rendering.
  The key is a SHA-256 of the final HTML (after the inner engine) plus the merged render options (the engine's, the `stencil`
  local's), so any change to the template output or an option is a different page; a hit returns identical bytes and, with
  `workers`, costs no worker round-trip (the lookup is in the main thread). Bounded LRU: `max` entries (500) and `maxBytes` of
  pages (64 MiB; a DSD page is about 1 MB), `ttl` ms (0: no expiry). A render that throws or carries an `error` diagnostic is
  never stored, and concurrent identical misses share one render. **Only turn it on for pages that are a pure function of the
  HTML and options**: anything read at render time (the clock, a random id, per-request state inside a component) would be
  frozen into the cached page, and a per-user page inlined by the inner engine is a different key per user (it only fills the
  cache). Opt one render out with the `stencilCache: false` local. `engine.renderCache.stats()` and `.clear()` are there to
  watch and flush it. Outside Express: `createRenderCache(renderToString, opts)` from `@popcorn245/stencilrs/ssr`.
- `shadowStyleLinks` (**on by default** as `{ minUses: 3, guard: true }` once `engine.shadowStyles.middleware()` is mounted; until then pages stay inline; `false` turns it off; `true` or `{ minUses, base, max, dir, store, preload }`): in declarative-shadow-DOM pages each shadow root repeats its
  component's whole `<style>` (Ionic's list-50: 151 roots, 4 distinct sheets, 91% of its 1 MB page). With this option each root links a shared,
  content-hashed file instead (`<link rel=stylesheet href=/c/x.<hash>.css sty-id=x>`; `sty-id` stays, so hydration is unchanged): list-50 goes from
  1,014 KB to 110 KB (20.5 to 8.5 KB gzip) and the warm transfer from 20.6 to 7.9 KB, for about 0.1 ms of server time. Mount the sheets with
  `app.use(engine.shadowStyles.base, engine.shadowStyles.middleware())`. `true` means `minUses: 3` without `guard` (a sheet that starts fewer than 3 roots of the page stays inline),
  so use it for lists and tables of one component repeated, and keep the threshold (or leave it off) for pages of many one-off components on slow networks.
  It works through `renderCache`, islands and `engine.stream`. `style-src` must allow the sheets' origin; it is verified in Chromium only (Firefox and WebKit may
  paint a component before its sheet arrives); and **a sheet must stay servable as long as any cached copy of a page links it** (`dir` keeps them across
  evictions and restarts). Details, numbers and the store-lifetime rule: [docs/shadow-style-links.md](docs/shadow-style-links.md).
- `compileCache` (default `true`): Node's on-disk compile cache (`module.enableCompileCache()`, Node 22.1+), switched on
  before the hydrate app loads, in this process and in each worker. The app is megabytes of JavaScript: on a warm cache
  its load went from about 30 ms to 13 ms in our container. `false` opts out, a string picks the cache directory, and
  Node's `NODE_DISABLE_COMPILE_CACHE` is honoured. It is process-wide (it also caches every module loaded after it), is a
  no-op on a Node without the API, and needs `hydrate` as a path (a module you imported yourself is already compiled).
  The first run writes the cache, so it pays off from the second start of a process (a restart, a new worker, a deploy
  that keeps the directory).
- `warmup`: render at startup, so the first request is not JIT-cold: a list of view paths (rendered through the inner
  engine with no locals) and HTML strings (starting with `<`), or `{ views: [...], times: 3 }` to run the list several
  times. It runs in-process and on every worker, with the engine's `renderOptions`, and `engine.ready` resolves after it
  (a failed warm-up rejects `ready`; the engine still renders). Warm with pages shaped like your real traffic: the JIT
  warms per code path, and the first list-50 render only reached its warm cost after warming with a list page, a few
  times. A cold first render of a small page fell from 55 ms to 10 ms in our container. There is no "every component"
  mode (`true` is a TypeError): bare tags are not what a page looks like, and a component that fails without props
  could take the server down at boot. Await `engine.ready` before `listen()`.
- A view that starts with a doctype or `<html>` is rendered as a document. Anything else is a
  fragment (`fullDocument: false`): its components render, but there is no `<head>`, so no styles.

[`examples/express`](examples/express) is a working app on the ui-kit's hydrate app, with tests
(EJS and plain HTML views, cache on and off, the override, the error path, warm-up and compile cache, hydration in Chromium).

## Islands

`stencilEngine({ islands: {} })` lets a view mark parts of itself `<stencil-island name="feed" client="visible" cache>...</stencil-island>`. The
engine renders the shell and each island separately, in parallel on the worker pool, and `streamView(engine, 'home', locals, { mode: 'out-of-order' })`
sends them as they finish, so a slow island no longer delays the page. An island can be cached (`cache="60"`), and `islands.client` writes a small boot
(`@popcorn245/stencilrs/islands`) that hydrates each island when its `client` directive says (`load`, `idle`, `visible`) or never (`static`, `none`),
from a `stencilrs({ hydrateClient: { islands: true } })` build. On Ionic's pages the first byte comes 73-94% sooner when streamed, and a page with two of four islands left `static`
runs about 38% less script. Declarative shadow DOM and scoped mode. Guide: [Islands and directives](https://popcorn245.github.io/StencilRS/guide/islands.html),
reference: [docs/islands.md](docs/islands.md), example: [`examples/islands`](examples/islands).

## JavaScript API

```js
import { analyze, transpile } from '@popcorn245/stencilrs';

analyze(source, 'my-cmp.tsx');                // { components, diagnostics }
transpile(source, { file: 'my-cmp.tsx' });    // { code, map, components, diagnostics }
```

The full reference is in the [docs](https://popcorn245.github.io/StencilRS/).

## Develop

Needs Rust (stable) and Node 22.

```sh
git clone https://github.com/popcorn245/StencilRS.git && cd StencilRS
npm install
npm run build:native   # builds stencilrs.<platform>.node, which index.js prefers over the prebuilt one
npm test               # cargo test, then node --test
npm run parity         # compare against Stencil v5's golden output (npm --prefix parity ci first)
bash scripts/ci.sh     # everything CI runs: compiler, parity, both example projects, Storybook
```

[CONTRIBUTING.md](CONTRIBUTING.md) covers how changes are checked and what a good pull request
looks like.

## Release

Releases are automatic. Pull requests are squash-merged and their titles are
[conventional commits](https://www.conventionalcommits.org) (checked on every PR): on each merge to
`main`, [semantic-release](https://semantic-release.gitbook.io) reads the commits since the last tag
and picks the version (`fix:` patch, `feat:` minor, `BREAKING CHANGE:` major; `docs:`, `chore:`
and the like release nothing). [`release.yml`](.github/workflows/release.yml) then builds every
platform, installs each from its packed tarball on its own OS, publishes the
`@popcorn245/stencilrs-<platform>` packages (seven) and `@popcorn245/stencilrs` with provenance, and
writes the tag and the GitHub Release. It needs the `NPM_TOKEN` secret.

## License

[MIT](LICENSE). Code ported from Stencil keeps Stencil's MIT notice; see
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
