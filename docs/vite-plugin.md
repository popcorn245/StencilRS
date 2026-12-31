# The Vite plugin and @stencil/unplugin

`stencilrs()` (`vite.js`) used to return two plugins: its own, and `@stencil/unplugin`'s
`stencilVite()` for everything stencilrs did not do. Importing `@stencil/unplugin` imports
`@stencil/core/compiler`, which loads TypeScript: about 700 ms before the first file is compiled.
Now it returns one plugin, and `@stencil/unplugin` is imported (`vite-fallback.js`) only when
something needs it. `examples/ui-kit/check-no-typescript.mjs` (run by `scripts/ci.sh`) fails if a
cold `vite build` of the ui-kit loads `typescript`, `@stencil/core`'s compiler or `@stencil/unplugin`.

## What @stencil/unplugin 5.0.0-beta.25 does under Vite, and where it is now

| Hook / feature | In unplugin | Now |
|---|---|---|
| `transform`: components | `transpileSync`, HMR snippet, base-class discovery | stencilrs (`vite.js`) |
| `transform`: build flags | `foldBuildFlags` on every `.ts`/`.tsx` of a production build (not `ssr`) | stencilrs' Rust `foldBuildFlags`: decorated files as before, other files in `vite.js` |
| `transform`: component stylesheets | none (see `resolveId` / `load`) | n/a |
| `transform`: decorated file stencilrs can't compile, or a decorated base class / mixin without `@Component` | `transpileSync` | **fallback**: loads `@stencil/unplugin` and hands the file over unchanged |
| `resolveId`, `?tag=` stylesheets | `\0stencil-css:` ids | stencilrs (`vite-css.js`) |
| `resolveId`, `\0stencil-base:` | base classes found while compiling | stencilrs' own `\0stencilrs-base:` modules; unplugin's, for a file it compiled itself |
| `resolveId`, spec-page | bare `@stencil/core` becomes `@stencil/core/testing` | `vite.js` |
| `resolveId`, `@stencil/unplugin/docs` | the docs virtual module | stencilrs (`vite-project.js`, `vite-docs.js`) |
| `load`, stylesheets | Sass/Less, PostCSS, lightningcss, `scopeCss` | stencilrs (`vite-css.js`); unplugin if a package can't be resolved from here |
| `load`, `\0stencil-base:` | the compiled base class | stencilrs; unplugin for its own |
| `config` | alias for the virtual global stylesheets (`stencil-hydrate`, `stencil-component-globals`, `stencil-css-components`) | the alias, in `vite-fallback.js` (a path; nothing is generated) |
| `generateBundle` | with `dts`, emits `components.d.ts` (vite-types.js) into the output directory. The component files are analysed in one parallel batch, and a watch rebuild analyses only the ones whose source, imports or base classes changed (`verbose: true` prints the count) | stencilrs |
| `buildStart` | loads `stencil.config.*` (`signalBacking`, `compat`, `hydratedFlag`); with `docs` / `types`, scans the project; writes the virtual global stylesheets, if a stylesheet imports one; `components.d.ts` with `types` | stencilrs for the project scan and `components.d.ts` (it reads `srcDir` and `signalBacking` from `stencil.config.*` with jiti); unplugin, loaded when a stylesheet imports a virtual global stylesheet (a text scan, as unplugin does) |
| `configResolved` | `isDev`, whether to fold flags, the root | both |
| `configureServer` | watches added / deleted files for docs, virtual stylesheets, `types` | stencilrs for docs and `types`; unplugin for the virtual stylesheets, when loaded |
| `handleHotUpdate` | `stencil:hmr` for a changed component; its stylesheets; virtual stylesheets; docs; `types` | stencilrs for its components, base classes, types and stylesheets ("Hot reload" below), docs (`stencil:docs-update`) and `types`; then unplugin's, when loaded |
| `transform` (rebuilds) | a watch rebuild runs `transform` for every module again; a component's result is kept by module id and reused while its exact source and every file the compile read (imports followed by `resolveImports`, tsconfigs, reported by `transpile` as `deps`; the files of its base classes) are unchanged, also with `runtime: 'stencilrs'`. `verbose: true` prints how many were compiled and reused | n/a |
| `watchChange` | nothing under Vite | n/a |
| `optimizeDeps`, `define`, `ssr`, core / runtime aliases, app-data | not set by unplugin | n/a (the app-data module is the runtime's) |
| `transformInclude` (`include` / `exclude`) | a file filter | stencilrs (`createFileFilter`, `@rollup/pluginutils`' semantics) |

When unplugin loads late (the first fallback in the middle of a build), the hooks that already ran
(`config`, `configResolved`, `configureServer`, `buildStart`) are replayed on it first, and its
`transform` skips every file stencilrs compiled.

## A DOM-free server renderer (`stringRenderer`)

`stencilrs({ runtime: 'stencilrs', stringRenderer: true })` (default `false`; it throws without `runtime: 'stencilrs'`):
a `vite build --ssr` also writes the variant of the server bundle for the string renderer to `<outDir>/string/` (a
nested build of the same entries, importing `@popcorn245/stencilrs/runtime/string`). Use it with
`createRenderer(entry, { renderer: 'string' })` from `@popcorn245/stencilrs/runtime/server`, which falls back to happy-dom
page by page (`docs/runtime.md`), or with `stencilEngine({ hydrate: '<outDir>/entry-server.js' })` from `@popcorn245/stencilrs/express`, which detects the string
variant (`docs/runtime.md`, "Express"). The default output is unchanged.

## Prerendered pages (`pages`)

`stencilrs({ runtime: 'stencilrs', stringRenderer: true, pages: true })` (default `false`): after the SSR build and its string variant, every `@Page` component is rendered into shells under
`dist/pages`, and `vite dev` serves the same pages (built on request). `pages` is `true` or `{ template, out, onError, strict, hydrateChunk, holeStride, concurrency, compress, entry, lazyDefine, prefetch }`;
it throws without `runtime: 'stencilrs'` (`RS_PAGE_RUNTIME`) or `stringRenderer`, and refuses an unknown key. In a browser build the plugin removes the server-only parts of a page (`load`, `head`, `guard`, the loaders
and bodies of `<Dynamic>`). See [pages.md](pages.md).

`pages: { prefetch: true }` (or `'chunks'`, default off) makes a prerendered page fetch the `@Page` routes it links to after it has loaded: their JavaScript modules, and with `true`
their documents too. It makes the next navigation faster on a slow network at the cost of bytes the visitor may never use (about 127 KB of idle download on the Ionic example), so turn it
on for an app whose visitors usually move on to a linked page. See [Prefetch](pages.md#prefetch).

## A client that hydrates server-rendered html (`hydrateClient`)

`renderToString` / `hydrateDocument` of the hydrate app (`buildHydrate`, `@popcorn245/stencilrs/ssr`) write html the browser can show before any
script runs: `s-id` / `c-id` markers on the elements, `<!--r.N-->` and `<!--o.N-->` comments, `s-sn` on slotted nodes, `sty-id` styles. The client
runtime adopts those nodes instead of rendering again only when it was built with `BUILD.hydrateClientSide`. `stencil build` turns that on when the
project has a hydrate (`ssr`) output target; a Vite build leaves the runtime's default (on), or decides it that way with `buildFlags: { hydrateClientSide: 'auto' }`
(folded builds, see the fold section below). A client-only library can turn it off with `buildFlags: { hydrateClientSide: false }`, which is what the Ionic harness's `vite.config.ts` does for its single module.

```ts
stencilrs({ hydrateClient: true });
stencilrs({ hydrateClient: { split: true, manifest: 'components.json', dir: 'components', tags: {}, collections: ['ionicons'], islands: true } });
```

`hydrateClient` is for pages rendered by Stencil's hydrate app. The stencilrs runtime's own renderer (`createRenderer`) defaults to `lazyDefine: 'wake'` and resumes through `runtime.js`, not through this option (docs/runtime.md, "Lazy define").

| Option | Default | Meaning |
|---|---|---|
| `hydrateClient` | `false` | `false`: nothing changes (the default output is byte for byte what it was; `test/vite-hydrate-client.test.js` compares it, and the Ionic build was compared before and after, `diff -r` on the whole output folder). `true`, or an object: sets `BUILD.hydrateClientSide = true` in every component module (it wins over `buildFlags`), and emits per-component modules and a manifest in a production build |
| `split` | `true` | every component file is also an entry of its own, `<dir>/<tag>.js`, which defines the tag when it is evaluated. The shared code (runtime, helpers) becomes chunks the modules import. `false`: the flag only, one bundle |
| `manifest` | `'components.json'` | the asset that lists the modules: `{ version: 1, tags: { "ion-button": "components/ion-button.js" }, imports: { "components/ion-button.js": ["runtime-AbC123.js", ...] } }`. `imports` is the static closure of chunks of this build (for `modulepreload`), paths relative to the output directory. `false`: none |
| `dir` | `'components'` | the folder of the modules, under the output directory |
| `group` | `false` | group the small chunks that tags share (Rolldown, Vite 8): a size in bytes of source under which a chunk is merged into its closest neighbour (`true` is 16000); `false`: the chunks as split (fewest bytes). Not applied when the project sets `output.codeSplitting`, `advancedChunks`, `manualChunks` or `preserveModules` itself |
| `tags` | `{}` | `{ tag: file }`: a custom element the project does not compile, whose module (a file that defines it) is emitted and listed like a component |
| `islands` | `false` | also emits the islands client (`islands-client.js`, `@popcorn245/stencilrs/islands`, about 1.5 KB gzipped) as `islands.js`: it reads the page's `<script type="application/json" id="stencil-islands">` (`stencilEngine`'s `islands.client`) and loads and hydrates the islands by their `client` directive, from this build's modules and manifest ([docs/islands.md](https://github.com/popcorn245/StencilRS/blob/next/docs/islands.md#client-directives-islandsclient)) |
| `collections` | `[]` | packages built by `stencil build` whose components are compiled by stencilrs as the project's own (the same `readCollections` as `buildHydrate`'s `collections`), emitted and listed like the others. Needed for `ionicons`: its `ion-icon` ships compiled with a runtime of its own (`ionicons/components/index.js`, hydration compiled out), so server-rendered icons would be rendered again |

`split` and the manifest apply to `vite build` only, not to the dev server or `mode: 'spec-page'`, and only to a component stencilrs compiled
itself (a file left to Stencil's compiler through `@stencil/unplugin` stays in the entry's bundle and is not listed). Your own entry, if you have one,
still imports every component; a loader that wants only some tags does not load it. Anything that has to run before the first tag is defined (Ionic's
global script) is an entry of your own (`lib.entry: { ionic, init }`), loaded first.

### Loading the modules

A component module defines its tag when it is evaluated, and the browser upgrades the elements already in the page at that moment. A parent that
sets props on children in `componentWillLoad` (`ion-tabs` sets `active` on its `ion-tab`s) then runs on a child that is not defined yet; the value is
an own property of the element that the child's constructor (`this.active = false`) overwrites when it is upgraded. Stencil's lazy loader never meets this because it registers all its tags in one
go. So a loader should import the modules first, with `customElements.define` held back, and define every tag in one synchronous pass
(`examples/ionic/spike/islands/hydrating-client.mjs` has the 10 lines; `test/vite-hydrate-client.test.js` has them too). With Ionic's page of kitchen-sink,
loading the same modules in parallel without this left the first `ion-tab` hidden and its button unselected, the only difference to Stencil's own client.

The islands client does exactly this per activation (the shell and the `load` islands in one pass at boot, later one island at a time), and gates `connectedCallback` per instance so a tag used by a
static and a hydrated island behaves per host. `components.json`'s `imports` is what the engine turns into `modulepreload` links for the modules loaded at boot.

### What was checked

Ionic (`examples/ionic`): `IONIC_HYDRATE_CLIENT=1 vite build` writes `init.js` (the global script), `components/*.js` (96 tags, `ion-icon` from the ionicons collection)
and `components.json`; `npm run build:hydrate` renders `list-50` and `kitchen-sink` (DSD); `node spike/islands/hydrating-client.mjs <page> dsd` loads the page in Chromium with only
the modules the page uses and reports adoption (every server node still connected), clicks (`ion-toggle`, `ion-checkbox`, `ion-button`), console errors, and whether the DOM after hydration equals
the one Stencil's own client (`stencil build --dev` with an `ssr` target, the spike's) produces. Known and not ours: @stencil/core 5.0.0-beta.25's client
runtime throws `Cannot read properties of undefined (reading 'length')` (and once `'nodeType'`) in `patch` while hydrating childless elements, on Stencil's own client too; hydration continues.

## Loading components per tag (`lazy`)

A library, or an app with no page information, ships one bundle that defines every component ([the default](#the-default) for an app with pages is page-aware chunks). With `lazy` a production build writes one module per tag and a loader of about
1 KB gzipped, and a page downloads, parses and defines only the tags it uses. It works with the default runtime (Stencil's `@stencil/core`) and with
`runtime: 'stencilrs'`. Measured on Ionic (95 tags; `examples/ionic`): on the stencilrs runtime (`npm run build:stencilrs-rt-lazy`) see "Measured" in
[runtime.md](https://github.com/popcorn245/StencilRS/blob/main/docs/runtime.md); on the default runtime (`npm run build:stencilrs-lazy`) a page with one tag
downloads 28.6 KB gzip of JS, not 228.8 KB (34 tags: 135.9 KB).

```ts
stencilrs({ lazy: true }); // the default runtime
stencilrs({ runtime: 'stencilrs', lazy: true });
stencilrs({ runtime: 'stencilrs', lazy: { manifest: 'components.json', dir: 'components', preload: true, group: 16000, tags: { 'ion-icon': './src/ion-icon.ts' }, warm: { 'ion-select': ['ion-popover'] } } });
```

It is its own option, not `hydrateClient.split`: that one emits the same per-tag modules for pages a Stencil hydrate app rendered, and leaves loading them to
you (`islands-client.js`, or your own script). `lazy` also loads them (`lazy` with `componentExport: 'ssr'` or with `hydrateClient` is an error).
`vite build --ssr` is unchanged (every component is imported, as before), and so is the dev server without `dev: true`.

### The default

With `lazy` left unset, a production browser build of an **app with pages** is built as `lazy: { plan: 'auto', usage: true }` ([Page-aware chunks](#page-aware-chunks-lazy-auto)), and
logs one line saying so. `lazy: false` opts out: one bundle, as before.

```ts
stencilrs({ lazy: false });
```

An app has pages when the entry's imports reach a `@Page` component, or when the markup of an html input writes the tag of a component they reach. The component has to get a
module of its own: one that a module which is not a component imports a binding from, or re-exports (`export { XApp } from './x-app'`), stays in that module and does not count.

The default stays off:

- in a library build (`build.lib`), whose output is byte for byte what it was;
- with `componentExport: 'ssr'`, `vite build --ssr`, a server environment, or `hydrateClient`;
- in the dev server, Vitest, `mode: 'spec-page'` and `dev: true`;
- under Rollup (no Rolldown), with your own `output.codeSplitting`, `advancedChunks`, `manualChunks`, `preserveModules` or `inlineDynamicImports`, or an output format other than ES modules;
- with no page information: an app whose markup is only `<div id="app">` and whose scripts create the elements. `lazy: true` or `'auto'` still turns it on there.
- with a warning, when the app's code calls `setTagTransformer`, or (default runtime) when this project's `@stencil/core` does not take the loader's two runtime patches (a Stencil release changed those lines). A build that did not ask for `lazy` never fails because of it; an explicit `lazy: 'auto'` still fails, naming the patch. `lazy: false` silences the warning.

What changes for an app it turns on for:

- A component's module loads when its tag is needed. A property **read** before that is `undefined`, as in Stencil's lazy build (a property **set** is kept, and a `@Method` call waits for the load and runs): wait with `customElements.whenDefined(tag)`
  or `el.componentOnReady()` ([above](#loading-components-per-tag-lazy), "Properties before the tag loads").
- `setTagTransformer` is not supported: the loader knows the tags as written. A call the build can see in the app's modules keeps the single bundle (above); one it cannot see (in a package, or a computed import) is not detected.
- The output has a module per tag or per page's chunk, `components.json` (with `pages` and `created`), and `modulepreload` links in the html. A server or script that
  serves or precaches a fixed list of files has to include them.
- An event handler that creates a component on first use meets an `await` for its module; see "Warm tags" above (`lazy.warm`).
- A `@Page` route ships no JavaScript for its static parts ([pages.md](pages.md#static-parts)).

**On the default runtime.** Each tag's module is the component's usual compiled code, which calls Stencil's `defineCustomElement` when it is evaluated; the runtime,
Ionic-style global scripts and `setMode` / `setAssetPath` calls are shared with the entry. Lazy builds (and `lazy.dev`) patch two lines of Stencil's
`dist/runtime/client/runtime.js` (`client-patches.js`; a build fails, naming the patch, if a Stencil release changes them): the virtual DOM tells the loader each
custom element it creates, so a tag no template names still loads in a shadow root; and a property set on an element before its upgrade is kept, which Stencil's
standalone components otherwise overwrite with the field's default. And after the first wave, a wave defines a tag before the tags nested in it, not in the manifest's order:
content added to a running page then upgrades parents first, as in a single bundle, and a parent hears what a child emits as it connects (`ion-title`'s `ionStyle`, which `ion-toolbar` listens for). Two limits: a tag transformer (`setTagTransformer`) is not supported, since the loader knows the
tags as written; and a component file left to Stencil's compiler (`fallback`) is not split, it loads with the module that imports it.

| Option | Default | Meaning |
|---|---|---|
| `dir` | `'components'` | the folder of the per-tag modules (`<dir>/<tag>.js`, each defines its tag when it is evaluated); shared code becomes chunks |
| `manifest` | `'components.json'` | the manifest as an asset, for tooling: `hydrateClient`'s (`tags`, `imports`) plus `uses`. `false`: none (the loader has its own copy, below) |
| `preload` | `true` | the loader and an html entry preload the shared chunks of the tags they load; `false`: no `modulepreload` links |
| `group` | `false` | group the small chunks that tags share (Rolldown, Vite 8): a size in bytes of source under which a chunk is merged into its closest neighbour (`true` is 16000); `false`: the chunks as split (fewest bytes). Not applied when the project sets `output.codeSplitting`, `advancedChunks`, `manualChunks` or `preserveModules` itself |
| `tags` | `{}` | `{ tag: file }`: a custom element the project does not compile (`ion-icon`, which `ionicons` ships compiled), whose module is emitted and listed. The file has to define the tag when it is evaluated |
| `warm` | `{}` | `{ tag: [tags] }`: the tags a tag creates at runtime, which no template writes (an overlay a controller builds in a click handler). They load, with their `uses`, when the browser is idle after the tag is defined. See "Warm tags" below |
| `usage` | | `true`, a JSON file or `{ route: [tags] }`: writes the page graph (`pages`, `created`) into `components.json` for an app without `@Page`, and warms the `created` tags ([pages.md](pages.md#page-graph)) |
| `dev` | `false` | load per tag in the dev server too (not under [bundled dev](#bundled-dev-mode-experimentalbundleddev), where it is ignored). A page then requests the components it shows, not all of the project's: on a generated project of 1,600 components with 60 on the page, the first load made 204 requests, not 4,810 (1.5 s, not 11 s), and a reload took 0.22 s, not 3.1 s. The tags are read from the source of the files the entry imports (`tag: 'x-foo'`, a literal; any other file is imported as written). Hot reload works as without it; a tag is in the page once something shows it, as in the build |

What the build does:

- **Entries.** A side-effect import of a component file (`import './button.tsx'`) in a module that is not a component no longer loads it: the import is dropped, the
  component stays a module of its own. An import that takes a binding from a component file keeps the component statically in that module.
  Each entry (a `build.input` / `lib.entry` module, or the script an html entry loads) gets `boot(manifest)` at the end of its code, after its own imports, so a
  global init module that is imported first (Ionic's `setMode`) has run before the first tag loads. Include the entry as `ionic.js` and nothing else changes for the page.
- **One wave per tag set.** The compiler knows which tags a file's templates write (`<ion-icon` in a template, `h("ion-x")`; also in functional components
  and helpers a component imports), so the manifest lists for each tag the tags it uses, transitively (`uses`). When a tag is wanted, its `uses` are loaded with it,
  all requested at once (no waterfall down the tree), with `modulepreload` links for their shared chunks.
- **A batch of defines.** The modules of a wave are imported with `customElements.define` held back, and every tag is defined in one synchronous pass once no
  import is in flight, in the manifest's order (the tags sorted: the order a single bundle defines them in). A parent that sets props on children in `componentWillLoad`
  (`ion-tabs` on `ion-tab`) finds them defined (`islands-client.js` does the same). A tag is requested once, and defined once.
- **Where a tag is noticed.** In the document at boot (the entry runs when the page has been parsed); in a node added later (one `MutationObserver` on the
  document; what is added is searched with `:not(:defined)`, so its cost does not grow with the number of tags in the build); in a template or a tag the runtime renders (`runtime.js` calls `$rsLazy` once per template, with its html, and when it creates an element for a dynamic tag), which
  covers shadow roots without observing them (on the default runtime the virtual DOM calls it for each custom element it creates); in `customElements.whenDefined(tag)` (Ionic's overlay controllers wait for it before `document.createElement('ion-alert')`, so
  `alertController.create()` loads the alert); and in `el.componentOnReady()` on an element whose tag is not defined yet (the loader answers it, then asks the element).
  `customElements.whenDefined` and `componentOnReady` mean what they did: they resolve when the tag is defined and the element is ready.
- **An html entry.** `index.html` gets `<link rel="modulepreload">` for the tags its markup uses, with their `uses` and shared chunks, so a page's first tags start
  downloading with the html (`base` is respected).
- **Fewer requests.** The code that several tags share (the runtime's helpers, the theme, `overlays`, ...) would be one chunk per set of tags that import it. With
  Rolldown, `lazy.group` has the plugin set `output.codeSplitting` to one `entriesAware` group (`minShareCount: 2`): modules stay split by the tags that use them, and a
  set smaller than the threshold is merged into its closest neighbour. On Ionic's 34-tag page that is 46 requests, not 62, for 10 KB gzip more than the unmerged chunks (1.7 KB more on a one-tag page). Off by default, since bytes cost more than requests over HTTP/2; turn it on (`group: true`) for a page of many tags. A higher threshold saves a few more requests and costs bytes: set `group` to tune it, or `codeSplitting` yourself.
- **The loader** is `lazy-client.js`: `globalThis.$rsLazy.load('ion-button', ...)` loads tags on purpose and resolves when they are defined; `$rsLazy.requested` is
  the set asked for. A module that fails to load is logged (`console.error`) and tried again when the tag is next seen.

**Warm tags (`warm`).** A single bundle has every tag defined before the first click, so an event handler that builds a component runs to its first real `await` in one task, microtasks
included. With a lazy build the first `await` on a tag that is not defined yet is a module import: the handler stops there, and whatever the browser does after the click's listeners
returns happens before the rest of the handler. `ion-select` shows it: a click on its label makes the browser focus the select (a label's activation behaviour) right after the click
listeners; in a single bundle the popover is already presented by then and Ionic's focus trap moves focus to the checked radio, in a lazy build the focus lands before the popover exists, the trap
has nothing to act on, and the checked item keeps the `ion-focused` class its `setFocus` added (a focus background after a mouse click; issue #285). Stencil's own lazy loader has the same
order of events (its implementation chunks load on first use too), so this is Ionic's race, not an ordering of the loader. `warm` closes it for the tags you list: after `ion-select` is defined, the
loader loads `ion-popover` and `ion-select-popover` (and what they use) in an idle callback, so a click that comes after finds them defined. A click before the idle callback, or on a tag that
is not warmed, behaves as without the option.

**Properties before the tag loads.** Until a tag's module has loaded, its elements are plain `HTMLElement`s: reading `toggle.checked` or `select.value`
in the page's first script gives `undefined` for a property the page has not set (a single bundle defines every tag first and gives the default). Stencil's own lazy
build gives `undefined` too: it registers a proxy for every tag up front, but the defaults live in the component's class, which has not loaded (checked on 4.45 and 5.0).
Wait first: `await customElements.whenDefined('ion-toggle')` (which also loads the tag) or `await el.componentOnReady()`.
A property *set* before the upgrade is kept and applied, as in a single bundle. A `@Method` called before the upgrade (`modal.present()`) loads the tag, then runs,
and its promise resolves with the method's result, as with Stencil's proxy: the manifest lists each tag's methods (`m`), and the loader puts them on `HTMLElement.prototype`
as getters that answer only for an element of that tag whose tag is not defined yet (a name `HTMLElement` already has, such as `focus`, is left alone). A method of a component
compiled by Stencil's compiler (the fallback) or of a module given in `lazy.tags` is not listed.

What it does not do: a tag that no template, markup or `whenDefined` mentions is not loaded (`document.createElement('x-foo')` that is never connected, or an
`innerHTML` inside a shadow root that no template writes: load it with `$rsLazy.load`). `document.createElement('ion-alert')` before it is connected (`ion-select`
does it to warm the tag) is a hint: the loader adds `modulepreload` links for the tag's module, its `uses` and their chunks, and defines nothing; the tag loads when
an element connects, when something waits on `whenDefined` or when `componentOnReady` is called, as before. A source map of an entry does not know the loader's lines.

### Page-aware chunks (`lazy: 'auto'`)

`lazy: 'auto'` (or `lazy: { plan: 'auto', ... }`) plans the chunks from the [page graph](https://github.com/popcorn245/StencilRS/blob/main/docs/pages.md#page-graph): the `@Page` components, and/or `lazy.usage`
and the html entries. The default for an app with pages ([above](#the-default)). The html entries are read when there is a `@Page` component or `lazy.usage` (`true` is enough, and is
what the default sets); with no page known it is `lazy: { group: true }`. Rolldown (Vite 8) only, and not with your own `output.codeSplitting` / `manualChunks`.

| chunk | what is in it | loaded |
|---|---|---|
| `core` | what every page renders (80% of them, rounded up) | at boot, in one wave; preloaded by every shell and html entry |
| `page-<route>`, `shared-<routes>` | what one page, or one set of pages, renders beyond the core | when its tags appear; preloaded by those pages' shells |
| `hidden-<routes>` | what pages can render but did not (known only from `lazy.usage`) | fetched when idle (`@Page` routes), defined when a tag appears |
| `demand-<routes>` | what pages only create (`document.createElement`, Ionic controllers) | once the creator is defined and the browser idle |
| `visible-<routes>` | `@Page({ client: { tag: 'visible' } })` | when an element of the tag scrolls into view |
| `static-<routes>` | static parts of `@Page` routes ([pages.md](https://github.com/popcorn245/StencilRS/blob/main/docs/pages.md#static-parts)) | not loaded, unless the page turns out to have an element the server did not render |
| `-reused` | what one page renders and another needs later (an overlay built from form controls) | preloaded by the first, fetched later by the second |
| `all` | everything, when the core is over 60% of the components' bytes | one chunk and no loader, as a single bundle |

A page renders, at build time: with html to read (`lazy.usage`, an html entry) what that lists; for a `@Page` route without, everything its templates can reach.
Groups under `lazy.group` bytes of source (16000; `false`: none) join a larger one every one of their pages loads. A tag no page mentions keeps its own module.
`components.json` gets `plan: { collapse, core, routes, groups }` (file names relative to the output directory); the prerender of an SSR build reads it from
`<outDir>/../client/components.json` (or next to `pages.template`) and writes the `modulepreload` links into each shell, so build the browser first.
`verbose` prints the plan, a line per group. The dev server (`lazy.dev`) does not plan.

## Which parts of the stencilrs runtime ship (`runtimeFeatures`)

With `runtime: 'stencilrs'`, a production browser build keeps only the optional parts of `runtime.js` the build's components use: light DOM
(slots, scoped CSS), `h()` vnodes and spreads, signal bindings, and hydration with resuming (kept unless you say the app is client-only). A shadow-DOM
client-only app is 4.5 KB gzip, 7.0 KB with hydration, 9.0 KB whole. Details, the detection rules, sizes and the tests: [runtime.md](https://github.com/popcorn245/StencilRS/blob/main/docs/runtime.md#smaller-builds-runtimefeatures).

```ts
stencilrs({ runtime: 'stencilrs' });                                    // 'auto' (the default): keeps hydration and resuming
stencilrs({ runtime: 'stencilrs', runtimeFeatures: 'client' });         // an app no server renders: auto without hydration and resuming
stencilrs({ runtime: 'stencilrs', runtimeFeatures: false });            // the whole runtime ('all' is the same)
stencilrs({ runtime: 'stencilrs', runtimeFeatures: { vnode: false } }); // by hand: named parts off, the others on
```

| Value | Meaning |
|---|---|
| unset, `'auto'` | the parts the modules of this build use, from what the plugin compiled (component metadata, compiled code) and, for modules it does not compile, their imports of the runtime, conservatively. `server` and `hot` are always off. `hydrate` and `resume` stay on (a client build cannot tell that a server rendered its page). A feature that turns out to be needed after the runtime was built fails the build |
| `'client'` | `'auto'` with `hydrate` and `resume` off, for an app no server renders (with `hydrateClient` it is an error) |
| `false`, `'all'` | the whole runtime |
| `{ server, hydrate, resume, light, signals, vnode, hot }` | each `false` drops that part; one left out stays on. `light: false` with a component that is not shadow DOM is a build error; `hydrate: false` with `hydrateClient` too |

Production builds of `runtime: 'stencilrs'` only (not the dev server, Vitest, SSR builds, `mode: 'spec-page'`). A `'client'` build that meets a page rendered by `runtime-server.js` logs once in the console that it has no hydration. The default is one constant,
`DEFAULT_RUNTIME_FEATURES` in `runtime-features.js`.

## Loading hydration on demand (`lazyHydration`)

`lazyHydration: true` (default `false`; `runtime: 'stencilrs'`, production browser builds) makes hydration and resuming a chunk of their own that only a page with
server-rendered hosts loads (an `s-rs` element or the `rs/state` script). A client-only page is 22 % smaller (reference app: 8.8 to 6.8 KB gzip); a server-rendered one
downloads about 1.8 KB more in total (a second request, the hooks left in the runtime, Vite's preload helper), and its tags are defined once the chunk has loaded. Off, the build is as it was
without the option. The build writes `stencilrs-hydrate.json` (`{ "file": ... }`) for the server's `hydrateChunk` preload, and `components.json` of a `hydrateClient` build lists it as `hydrate`.
It does nothing with `runtimeFeatures: 'client'` or `hydrate: false`, and not in the dev server, Vitest or SSR builds. Trade-offs, preloading and tests: [runtime.md](https://github.com/popcorn245/StencilRS/blob/main/docs/runtime.md#hydration-chunk-lazyhydration-opt-in).

```ts
stencilrs({ runtime: 'stencilrs', lazyHydration: true });
```

## Smaller production bundles (`foldRuntimeFlags`)

Stencil's client runtime reads about 80 `BUILD` feature flags in some 330 places (`if (BUILD.slotRelocation) ...`). `stencil build` computes the flags
from the project's components and bundles with them as constants, so a feature no component uses is not in the output. A Vite build used to leave them
all on and let each component module set the few it needs at run time (`BUILD.x = ...`), which no bundler can fold.

`foldRuntimeFlags` does what `stencil build` does: at `buildStart` of a production client build it reads the project's components (stencilrs'
`componentMetadata: 'compilerstatic'`, the metadata `docs` and `types` already use), computes the flags with Stencil's own rules (`getBuildFeatures`,
the standalone-output and `updateBuildConditionals` rules), serves them as constants from `@stencil/core/app-data` and in the runtime's own reads, and
the bundler drops the dead branches. A component module no longer writes to `BUILD`. **It is on by default** (`FOLD_RUNTIME_FLAGS_DEFAULT` in
`vite-fold.js`), for production builds of the default runtime (`runtime: 'stencil'`); not the dev server, Vitest, `componentExport: 'ssr'`, `mode:
'spec-page'`, a Vite `build.ssr` bundle, or a build whose `@stencil/core` is external (the consumer's runtime then needs the components' own writes).

```ts
stencilrs();                                      // on
stencilrs({ foldRuntimeFlags: false });           // off: the previous output, byte for byte
stencilrs({ foldRuntimeFlags: { dirs: ['src', 'packages/ui/src'] } }); // folders (relative to the Vite root) to scan; default ['src']
```

What is scanned: every source file under `dirs`, and every local module they, the Vite entries and `index.html` import, whether by a relative path or
through what the bundler resolves (an alias, a workspace package linked into `node_modules`), and the `hydrateClient.collections` sources. The result
is cached per file by `<mtime>:<size>` stamps (the stamps of the modules a component imports too), so a rebuild reads again only what changed. The
files stencilrs does not port yet (`stencilrs:` diagnostics other than a member's `complexType`, several components in one file) are read by Stencil's
compiler (`transpileSync`, loaded only then); a `<slot>` or `<svg>` in a local module a component imports counts for it, as Stencil's single-file
metadata cannot see it.

A flag is **never dropped on a guess**. When the component set is uncertain, every flag stays on, exactly as with `foldRuntimeFlags: false`, and the
build prints one warning naming the files:

* a file that neither stencilrs nor Stencil's compiler can read (its features are unknown);
* a package of prebuilt Stencil components that shares this runtime (its modules import `@stencil/core`: `@ionic/core/components`, a collection
  built by `stencil build`). A package that bundles a runtime of its own (`ionicons`' `ion-icon`) is not one;
* at the end of the build, a module that uses the runtime and was never scanned (reached by `import.meta.glob`, say): the output is made already, so
  this one only warns, naming it. Add its folder to `dirs`.

Flags you pass win: `buildFlags` (`{ hydrateClientSide: false }`, `{ slotRelocation: true }`; what follows from a flag follows from your value, so
`slotRelocation: true` brings the light-DOM patches) and `hydrateClient` (`hydrateClientSide` on) apply on top of the computed ones. `signals: true`, or
any scanned file importing `@stencil/core/signals`, turns `vdomSignals` on.

`buildFlags: { hydrateClientSide: 'auto' }` (opt-in; the default stays on, because a client built apart from its server shows none of the signs below) makes a folded build decide it: **on** when the project shows it server-renders (the `hydrateClient` option; a `stencil.config` output
target of type `dist-hydrate-script` or `ssr`; a scanned source importing `@popcorn245/stencilrs/ssr` or `/express`), **off** otherwise, as `stencil build`
does. It is the biggest single flag (the starter's production bundle is 2.7 KB gzip smaller with it off). `true` / `false` set it outright. When 'auto' turned it off, the bundle carries a one-line check (about 190 B gzip): if the page has `[s-id]` or `[sty-id]` markers, it
`console.error`s once, naming `hydrateClient: true` / `buildFlags: { hydrateClientSide: true }`. An explicit `buildFlags` value carries no check. Unfolded
builds and the dev server keep it on.

`vite build --watch` rescans on every rebuild (the cache makes that ~10 ms of file stamps for Ionic's 95 components, and what the bundler resolved for an alias or a workspace package is remembered until a file appears in or disappears from the scanned folders; a rebuild after one edit is 6% slower than unfolded) and watches every scanned file, so adding a `<slot>` or a
`formAssociated` component changes the flags of the next bundle (a new file that nothing imports yet does not start a rebuild; the one that imports it does). The config flags `stencil.config` can change (`compat.lightDomPatches`, `taskQueue`,
`invisiblePrehydration`, `hydratedFlag`) are the defaults; `buildFlags` overrides any of them. `verbose: true` prints the component count, the scan
time and how many flags are on.

Measured (Vite 8.4.0, minified, gzip level 9, `@stencil/core` 5.0.0-beta.25; `spike/build-flags/sz.mjs`, details in [the spike](https://github.com/popcorn245/StencilRS/blob/main/docs/spike-build-flags.md)):

| Build | unfolded | folded (default) | folded and `hydrateClientSide: false` |
|---|---:|---:|---:|
| starter (11 components, signals) | 29.87 KB | 16.44 KB (-45 %) | 14.00 KB (-53 %) |
| starter, `signals: false` (the signal components still import it) | 27.68 KB | 14.24 KB (-49 %) | 11.82 KB (-57 %) |
| ui-kit library, 136 components | 678.2 KB | 666.0 KB (-1.8 %) | 663.3 KB (-2.2 %) |
| Ionic core, 95 components, one module | 256.1 KB | 240.5 KB (-6.1 %) | the same (its config already sets it) |
| Ionic `app-tabs`, 34 components | 123.7 KB | 108.6 KB (-12.2 %) | the same |
| Ionic `app-tabs`, runtime chunk | 28.1 KB | 13.2 KB (-53 %) | the same |

The saving is the runtime, 13 to 18 KB gzip whatever the app: most of a small app, a few percent of a big one. The scan does not compile a second time: it
shares each component's compile with `transform` (one `transpile` per file, with `componentMetadata: 'result'`, which returns the compiler metadata beside the
unchanged code), runs beside Vite's own work and is awaited only by the runtime. Cold `vite build`, fresh processes interleaved, median of 15: starter 300 to
306 ms (+2%), ui-kit (136 components) 645 to 679 ms (+5%), Ionic's core (95 components) 817 to 980 ms (+20%, measured on a loaded box; on a quiet one, 15 interleaved pairs, +25 ms or +2% after the scan asked the bundler
about aliases all at once and stopped compiling the compiler's metadata literal as code, from +90 ms; docs/bench-2026-11-27.md section 6). A warm rescan (watch mode) is about 10 ms.

`test/vite-fold.test.js` (the flag computation, the scan and its cache, the fallbacks and the warnings, features that must survive, opt-out, watch),
`npm --prefix examples/starter run check:fold` (the starter's production build, folded and not, in Chromium: the DOM after the same clicks, input,
events and form submit is the same) and `npm --prefix examples/ui-kit run check:fold-flags` (the 56 component-derived flags of the ui-kit's 136
components against the ones `stencil build` writes into `collection-manifest.json`) guard it.

## Sharing `Intl` formatters (`intlCache`)

Building an `Intl.DateTimeFormat` (or any `Intl` formatter) looks up locale data and generates patterns; formatting with an existing one is cheap. Code that builds one per use
(Ionic's `ion-datetime` does, once per calendar cell) spends most of its time there. With `intlCache` (default `true`) the plugin rewrites, in the project's own modules (not `node_modules`),
`new Intl.X(locales, options)` for `DateTimeFormat`, `NumberFormat`, `Collator`, `PluralRules`, `RelativeTimeFormat`, `ListFormat`, `DisplayNames` and `Segmenter` into a call to a small shared
module (`intl-cache.js`, also exported as `@popcorn245/stencilrs/intl`) that returns one formatter per constructor, locales and options.

```js
stencilrs({ intlCache: false }); // off: every `new Intl.X(...)` builds a new formatter, as written
```

It runs after Vite's TypeScript transform, so plain `.ts` helper modules are covered. What it leaves alone: modules that declare or import a binding named `Intl`, calls without `new`,
spread arguments, more than two arguments, `Intl` reached any other way (`globalThis.Intl.X`, `Intl['X']`), and `mode: 'spec-page'` (Vitest) builds.

A formatter is shared only when the key is exact: `locales` is `undefined`, a string or an array of strings, and `options` is `undefined` or a plain object whose own values are all strings,
numbers (finite), booleans or `undefined`. Getters, nested objects, `Date` or `Temporal` values and `Intl.Locale` objects build a fresh formatter as before. Each constructor keeps at most 256
formatters (least recently used goes first), and a call that throws caches nothing.

What can be observed: two calls with equal arguments return the same object (`a === b`), and a formatter built without a `timeZone` keeps the time zone that was current when it was first built.
Code that mutates a formatter or compares identities would see that; turn the option off for it.

## Hot reload

What an edit does to an open page, for both runtimes (`hmr-client.js`, `runtime-hot.js`). The page is not reloaded and live elements keep their state.

| Edited | Sent |
|---|---|
| a component | the component's module (Vite's own update; `stencil:hmr` is still sent for listeners of unplugin's event) |
| a module components import | every component that imports it, directly or not |
| a base class or mixin | the base class and every component that inherits from it, compiled again: the members they inherit are in their metadata |
| a type a prop or event is declared with (`import type`) | the components that compile to something else with it, usually none |
| a stylesheet, or a Sass partial | the new CSS of each stylesheet it is in (`stencil:hmr-style`), swapped in place: no module is requested |

When an edit reaches more than 24 components or stylesheets, the ones the open pages show are updated first (`hmr-live.js`, `vite-hot.js`) and the rest after them. Stylesheets the
dev server compiled are written to the cache once it has been idle for 2 s, not only when the process exits (Ctrl-C is a signal, with no `exit` event), and Sass is loaded after the first
page load, before the first edit needs it.

A class field's initial value and a constructor are those of the first class for elements that exist and for new ones, until the next page load: a custom element cannot be defined twice.

## Bundled dev mode (`experimental.bundledDev`)

Vite 8 can serve the dev server from a Rolldown bundle instead of one request per module. It is experimental in Vite. The plugin **turns it on by
default** for `vite` (serve), with both runtimes. Opt out with:

```ts
export default defineConfig({
  plugins: [stencilrs()],
  experimental: { bundledDev: false },
});
```

**Pages.** Under bundled dev a page is served with its scripts only if it is a build input. With no `build.rollupOptions.input` (or
`rolldownOptions.input`), the plugin adds every `*.html` under the root, keyed by its path without `.html`. It does not look into `node_modules`,
dot folders, the out dir, the public dir, `www`, `dist`, `loader`, `hydrate`, `coverage`, `test-results`, `playwright-report`, or a folder with its own
`package.json`. With inputs of your own, they are used as they are: list every page you open in dev.

A page with a module script that is not a file (Stencil's `src/index.html` asking for `/build/app.esm.js`, an alias in `src`) would stop the whole
bundle, so it is left out, with a warning, and its scripts do not load.

**The default is not applied** (and the dev server is as before) when:

- Vite is older than 8, or `experimental.bundledDev` is set (by you or another plugin).
- Vitest, `vite preview`, spec-page mode, `componentExport: 'ssr'`, `build.ssr`.
- Another server renders the pages: `server.middlewareMode` (SSR servers, Storybook) or `appType: 'custom'`.
- A build input is not an html page (backend integration).
- `lazy.dev` is set.
- There is no html page, `index.html` is one that cannot be bundled, or there are more than 50 pages (or 3000 folders). One line in the log says why.

`experimental: { bundledDev: true }` turns it on in any of these cases where Vite can.

With the default (2026-12, `examples/ionic`, a page with 7 tags added as `index.html`, no config change): first load 0.28 to 0.36 s and 7 or 8 requests, against 1.5 to 1.8 s and about 380 with `bundledDev: false` (three runs each, a 4-core machine under load).

Measured on Ionic (`examples/ionic`: a page with 6 tags whose entry imports all 94 components; a shared 4-core machine under load, three runs each):

| | Unbundled | Bundled dev |
|---|---|---|
| First load, warm Sass cache | 1.7 to 2.0 s, 378 requests | 0.70 to 0.81 s, 7 or 8 requests |
| Reload | 0.57 to 0.76 s | 0.32 to 0.45 s |

Hot updates keep state as they do without it:

- A component edit, or an edit of a util, base class or type file it reads, updates the component on the page. `stencil:hmr` is sent.
- A stylesheet or partial edit sends `stencil:hmr-style` and swaps the style in place. The component module does not run again.
- `docs`, `types` and `typecheck` follow edits of files in the bundle.
- The Sass disk cache is used as without it.
- `pages`: the dev server serves `pages.template` as the bundle has it, so it must be a build input (index.html is one by default); otherwise a warning
  says so and its scripts do not load. The root is watched, for the modules only the server renders.

What is different, or does not work:

- `lazy.dev` is ignored (when `bundledDev: true` is yours), with a warning: its loader imports source URLs, which the server does not serve. The bundle has every component the entry imports.
- `components.d.ts` and the docs do not see a new file until something imports it, or a deleted file that nothing imported.
- The first load compiles every component and stylesheet of the bundle, not only the ones on the page, so with an empty cache a large project waits longer for it.
- Stylesheets that many components share are not compiled in on-screen-first order ("Hot reload").
- `deferWatch` does nothing: Vite does not crawl the root here.
- Not tested: files compiled by Stencil's own compiler through `@stencil/unplugin`, and the virtual global stylesheets.

## Folders the dev server does not watch (`watchIgnore`)

Vite's file watcher (chokidar) opens one `fs.watch` per file under the project root, about 0.9 ms
each on Windows, on the main thread, while the first requests wait. A Stencil project that has been
built keeps thousands of files next to its source: the build output and caches. In `serve`, the
plugin adds `server.watch.ignored` for these folders directly under the Vite root (the folder and
everything in it):

| Folder | What writes it |
|---|---|
| `.stencil/` | Stencil's build cache |
| `www/` | the `www` output (`stencil build`, `--serve`) |
| `dist/` | the `dist` output: lazy bundles, `collection/`, `types/` |
| `loader/` | the `dist` output's `loader` |
| `hydrate/` | the `dist-hydrate-script` output |

Source lives in `src/`, so none of these hold any. Nothing is excluded from being served: a file in
these folders is still served on request, it just does not trigger HMR or a reload when it changes.
Vite concatenates the list with your own `server.watch.ignored` (a string, a function or an array)
and its own defaults (`.git`, `node_modules`, `test-results`); `server.watch: null` is respected.

```ts
stencilrs({ watchIgnore: false }); // watch everything, as before
stencilrs({ watchIgnore: ['www', 'dist', 'components'] }); // replace the list (folders under the root)
```

## First crawl after the page (`deferWatch`)

The watcher's first crawl of the project root (one `readdir` and `stat` per entry: 811 on the Ionic
example) runs on Node's main thread while the first request is being served. In `serve`, the
plugin hides the root's files from that crawl and adds the root again once the page has loaded:
200 ms after the last in-flight request finished, or 5 s after the server starts if no request
comes (middleware mode, a page nobody opened). On the Ionic example (Vite 8.4.0) the first module
arrives about 130 ms earlier. The config file's dependencies, the `.env` files and `publicDir`
are watched from the start, and `server.watch: null` is left alone.

A file saved before the root is added back is not reported until its next save: the late crawl
does not emit events for files that already exist. That window is the first page load.

```ts
stencilrs({ deferWatch: false }); // watch the whole root from the start, as before
stencilrs({ deferWatch: { idle: 500, cap: 10_000 } }); // the two times, in ms
```

## Component tests (Vitest)

**What a spec file costs is its worker, not the compiler.** With Vitest's default (`isolate: true`) every file starts a worker, loads
jsdom and evaluates the components again; compiling them is about 2% of a run. Measured on the ui-kit (107 files, 874 tests, 137
components, 4 cores, jsdom; same results in every row):

| | Full run | Watch: one-line edit to one component |
|---|---:|---:|
| every file isolated, a setup file that imports every component | 56.5 s | 66 s (all 107 files) |
| isolated, each spec importing the components it uses | 31 s | |
| shared workers, each spec importing the components it uses | 9.9 s | 0.9 s (the 1 file that uses it) |

Both changes are in the project's own config ([vitest.config.ts](../examples/ui-kit/vitest.config.ts)); the plugin does not set them:

- **Share the worker where a spec allows it**: `isolate: false` for the files that leave modules and globals alone, and a second Vitest
  project for those that call `vi.mock`, `vi.doMock` or `vi.stubGlobal`, which would leak into the next file. Run with
  `--sequence.shuffle.files` a few times to find a spec that depends on its neighbours.
- **Import what a spec uses, not the library** (a barrel, or `import.meta.glob` in a setup file). Every spec then depends on every
  component, so any edit runs them all. [used-components.ts](../examples/ui-kit/harness/used-components.ts) adds a component's children by the tags it mentions.

**The module cache.** Vitest 5 keeps compiled modules on disk between runs (`node_modules/.vitest-cache`). The plugin adds to its key
what a module's source does not show: the package, the plugin's options, and, for a component, the types it reads from other files.
A component with a base class, the base class and a stylesheet that loads partials are compiled in every run (0.1 s for all of the ui-kit).

## Component CSS options (`css`)

`stencilrs({ css: { targets, minify, sass, cache } })`:

| Option | Default | Meaning |
|---|---|---|
| `targets` | Stencil's `autoprefixCss` targets (`last 2 Chrome versions`, ..., `iOS >= 16`, `> 0.5%`, `not dead`), resolved with `browserslist` when it is installed | the browsers lightningcss prefixes and lowers for: a browserslist query (string or array), lightningcss' targets object, or `false` for none |
| `minify` | `'whitespace'` in a build, `false` in dev | `true` is lightningcss' own minify (shortens values: `bold` to `700`, `none` to `0 0`, `translate3d(x, 0, 0)` to `translate(x)`); `'whitespace'` keeps the values and drops the whitespace, as `stencil build` ships them |
| `sass` | `{}` | options for Sass' `compileString` / `compileStringAsync` (`silenceDeprecations`, `loadPaths`, `quietDeps`, `logger`, ...); `url` and `syntax` are the plugin's. With `sass-embedded`, `functions` and `importers` may be async |
| `cache` | `true` | a stylesheet's output is reused while it and every file Sass loaded for it (`loadedUrls`) have the same content hash, so `vite build --watch` recompiles only what an edit touched (Ionic: 3.0 s to 0.4 s per rebuild). `true` also keeps the finished output of every stylesheet (Sass/Less, Lightning CSS, `scopeCss`) in `node_modules/.cache/stencilrs/css`, and the Sass step in `.../sass`. Keys are the sheet's text, tag, encapsulation, mode, dev/build, `targets`/`minify`, and the version (from `package.json`) of Sass, Less, Lightning CSS, browserslist and caniuse-lite, with file paths relative to the Vite root, so a CI cache restored to another checkout path still hits. Entries are checked against their dependencies' content hashes on every read (a file's hash is remembered by mtime and size, and looked at once per build). A build in which every stylesheet hits imports neither `sass-embedded` nor `lightningcss` (the Sass preload at build start / dev start is skipped when the cache holds entries; a miss imports at that point). Not cached: a `transform` function, PostCSS (its config is code), unknown package versions; `'memory'` skips the disk; `false` turns it off. Sass options with `functions`, `importers` or `logger` bypass the cache. A new file that would shadow an already-resolved import is not noticed until the stylesheet itself changes |

The defaults give the CSS `stencil build` writes with `autoprefixCss: true` (the Ionic check compares 94 to 95 of
96 stylesheets as identical text). @stencil/unplugin runs lightningcss with no targets and `minify: true`;
`css: { targets: false, minify: true }` reproduces that byte for byte (the ui-kit's `compare:css` does).
### One mode's stylesheets (`styleModes`)

A component with `styleUrls: { ios, md }` imports both modes' CSS, and the runtime picks `style[mode]` at first render. A page that
only ever renders one mode (Ionic: `md` on Android and desktop) can drop the other at build time:

```ts
stencilrs({ styleModes: ['md'] }); // ios stylesheets become empty modules: never read, compiled or shipped
```

Opt-in; the default (unset) ships every mode, unchanged. Only stylesheets declared per mode are affected (a plain `styleUrl` has no
mode). An element that asks for a dropped mode (`<ion-button mode="ios">`) renders unstyled for that mode, and the dev server logs a
console warning naming the component and the kept modes. This is the build-time ("phase one") design; loading the other mode on demand is not implemented.

### Sass: `sass-embedded` (optional, installed by the project)

When `sass-embedded` resolves from the project, component Sass is compiled with it: one compiler process, with up to
`os.availableParallelism()` stylesheets in flight at once, so Rolldown's concurrent `load` calls overlap (Ionic's 154
stylesheets, truly cold build: 4.25 s to 2.4 s in the 4-core container, output byte-identical). Without it the plugin uses
`sass`, synchronously and one at a time, as before; a project with neither compiles no Sass here. If `sass-embedded` is
installed but does not load (no binary for the platform), `sass` is used. The cache key uses Sass' version, not the package, so
switching between the two keeps the cache.

The compiler process is stopped when a build ends (`closeBundle`) and when the dev server closes; `vite build --watch` keeps it
for the next rebuilds and stops it with the watcher.

The plugin never calls Vite's `preprocessCSS`, so Vite's Sass worker pool is not started by component styles.

### Keeping the cache in CI

A CI job starts without `node_modules/.cache/stencilrs`, so every build compiles every stylesheet. On the Ionic example
(`examples/ionic`, 95 components, `sass-embedded`) a cold `vite build` took 1.29 s, about 0.67 s of it Sass, and 0.63 s with the
cache kept (4-core container, 2026-12-23). With GitHub Actions:

```yaml
- uses: actions/checkout@v4
- uses: actions/setup-node@v4
  with:
    node-version: 22
- run: npm ci # deletes node_modules, the cache with it: restore after this step
- id: sass
  run: echo "version=$(node -p "require('./node_modules/sass/package.json').version")" >> "$GITHUB_OUTPUT" # or sass-embedded
- uses: actions/cache@v4
  with:
    path: |
      node_modules/.cache/stencilrs/css
      node_modules/.cache/stencilrs/sass
      node_modules/.cache/stencilrs/targets
    key: stencilrs-${{ runner.os }}-sass${{ steps.sass.outputs.version }}-${{ hashFiles('package-lock.json') }}-${{ hashFiles('src/**/*.scss', 'src/**/*.css') }}
    restore-keys: |
      stencilrs-${{ runner.os }}-sass${{ steps.sass.outputs.version }}-${{ hashFiles('package-lock.json') }}-
      stencilrs-${{ runner.os }}-sass${{ steps.sass.outputs.version }}-
- run: npm run build
```

`actions/cache` saves only when `key` itself missed, so the key ends with a hash of the stylesheets and `restore-keys` starts from
the newest earlier cache. A restored entry that no longer matches is compiled again, not used. The cache folder is under the
nearest `node_modules` at or above the working directory (in a monorepo, check which one that is).

| Folder | What is in it | Share across machines and checkout paths? |
|---|---|---|
| `css/`, `sass/` | compiled CSS, keyed by the content, options and package versions above; file names relative to the Vite root | yes |
| `targets/` | the resolved `browserslist` query, keyed by the query and the browser data's versions | yes |
| `stamps/` | each dependency's `mtime` and size with its content hash, so an unchanged file is not read again | leave it out: a fresh checkout has new mtimes, so it saves nothing, and tools that set every mtime to a fixed time can make it trust a changed file of the same size |
| `typecheck/` | `tsc` / `tsgo` `.tsbuildinfo` (`typecheck` option) | add it if you use `typecheck`; its file name is a hash that includes the project's absolute path, so it is reused only at the same path |

Two limits. A new file that would shadow an import is not noticed until the stylesheet that imports it changes (see `cache`
above). And the keys name stencilrs by its `package.json` version: if you run it from a git checkout or a local build, where the
native module can change under the same version, do not carry the cache from one build of it to the next. What is in the cache
is emitted as your CSS, so restore only caches your own jobs wrote.

## `docs`, `types`, `include`, `exclude`

All four are done by stencilrs, from the metadata it computes (the `COMPILER_META` of `componentMetadata: 'compilerstatic'`, and
`analyze` for the class's JSDoc), without TypeScript, Stencil's compiler or `@stencil/unplugin`:

| Option | What stencilrs does |
|---|---|
| `signals` (default false) | `stencilrs({ signals: true })` enables TC39 signals ([signals.md](https://github.com/popcorn245/StencilRS/blob/main/docs/signals.md)): `@popcorn245/stencilrs/signals` and its `signal-polyfill` (shipped with stencilrs, or the project's own copy) are bundled once, and `signals.js` is imported by every component module so template signal binding works. Off, importing `/signals` fails the build |
| `include` / `exclude` | the file filter of `transformInclude` (`vite-project.js`): a file that does not pass is not compiled, and not scanned for docs or types. Defaults as unplugin's: `[/\.tsx?$/]`, `['node_modules/**']`. On their own (no `docs`, no `types`) they compile nothing up front |
| `docs` | `import cem from '@stencil/unplugin/docs'` is the Custom Elements Manifest of the project's components, from ports of Stencil's `cmpMetaToDocsComponent` and `generateManifest`, with the style docs (`@prop --x`, documented custom properties in `:host`, `@property`) of each stylesheet (Sass and Less compiled when installed, postcss for the auto-detection). A Sass stylesheet is compiled once for the docs and the component, with the options and the cache of `css`; the scan compiles the project's components in one parallel batch. It is rebuilt when a component or stylesheet changes in the dev server (`stencil:docs-update`) |
| `types` | `<srcDir>/components.d.ts`, from a port of Stencil's `generateComponentTypesFile`, written at `buildStart` when its content changed and kept up to date in the dev server. `srcDir` and `signalBacking` come from `stencil.config.*` (loaded with jiti, as unplugin does) or `stencilConfig` |

In the dev server the scan of the project runs after the first page has loaded (or 5 s after the start), beside its requests, unless `deferWatch` is `false`: `components.d.ts` is written then, and an import of the docs
module waits for it. A hot update never waits for docs or types, and `components.d.ts` is generated again only by an edit that changes a component's interface.

Output is byte for byte what a `stencil build` writes (`docs-json`'s per component data and `components.d.ts`) for every component
stencilrs compiles, with two exceptions that are @stencil/unplugin's own: its single-file `transpileSync` can't follow an import, where stencilrs
does (`resolveImports`, on by default; `resolveImports: false` is unplugin's single-file reading); and unplugin adds the `@default` and `@readonly`
tags to a prop only after its docs are made, where `stencil build` has them in the docs. stencilrs follows `stencil build`.

A file stencilrs does not port yet (it reports a `stencilrs:` diagnostic) takes its metadata from Stencil's compiler, for that file only:
TypeScript loads when the first such file is scanned, and the metadata is what unplugin's single-file reading gives. A project with CSS-only
components (`@component` in a stylesheet), a `stencil.config` that can't be loaded (no jiti), or stylesheets with custom properties and no
postcss, is left to `@stencil/unplugin`, loaded at `buildStart`.

## Loading it on purpose

`@stencil/unplugin` loads at `buildStart` when a stylesheet imports a virtual global stylesheet, or when the project has something
`docs` / `types` can't do (above). A decorated base class or mixin without `@Component`
loads it too, because stencilrs leaves those to Stencil's compiler when they are not reached as
an ancestor of a component (they are then compiled by stencilrs, as a `\0stencilrs-base:` module).
