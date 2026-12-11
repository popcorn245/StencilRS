# Design: `@Page`, build-time prerender with per-request dynamic parts (#340)

Status: implemented (#340); the user documentation is [pages.md](pages.md), this is the design record and where the implementation differs it says so in section 0. See "Decisions" below; where a later section differs from it, the decisions win. Part of the "own SSR path" quest. Builds on #339 (the Express engine renders
`runtime: 'stencilrs'` apps through the string renderer), which this document assumes has landed.

## 0. Decisions (owner, on the first draft)

1. **No wrapper element for a dynamic part.** The first draft lifted a hole into a synthetic `<rs-hole-*>` component with a `display: contents` host. That adds an element to the
   DOM and can break child and sibling selectors (`main > h1 + stock-badge`, `:first-child`, `:empty`). A hole is now delimited by **comments**, `<!--rs-h0-->` before and `<!--/rs-h0-->` after
   its content, and its body is rendered with **no host at all** (a tagless part: no `s-rs`, no claim marks of its own; only the components inside it are hosts). The client leaves
   the nodes between the comments alone (section 3.4, section 7).
2. **A page with holes keeps full `compactIds`.** The first draft fell back to `compactIds: 'lists'` for the whole page (+45 % gzip on the dense benchmark page). The shell keeps bare
   `s-rs` and the positional state array (`true`); each hole renders with an `idBase` and writes explicit ids for its hosts; the state script carries the holes' entries in an
   **appendix** (last array element, flagged `x`), and the client reads both (section 7).
3. Accepted defaults: the `<Dynamic>` JSX boundary; `in-order` streaming by default, `out-of-order` per hole with `defer`; stencilrs runtime only (`runtime: 'stencil'` with `@Page` is a build error).

One more change from the first draft, found while implementing it: **a hole is not lifted out of `render()`**. Lifting `load` and the body to module level cannot keep a local such as
`const p = this.data.product` that `render()` computes first (the sample in 3.1 does exactly that). Instead the server runs the page's own `render()` once per shell on an instance
with the shell's `data` and `params` (no HTML is produced, no hooks run; it costs the call of `render()`), and takes the `<Dynamic>` closures from the result. The closures are therefore exactly
what the author wrote. The table is cached per shell (an LRU). `this` inside a hole is the page instance; it can read `data` and `params`, which is all that exists.


## 1. Goals and non-goals

**Goal.** A page declares a route, loads its data, and marks the few parts that depend on the request. Everything else is
rendered once at build time into a static shell. A request pays only for the dynamic share of the page:
`cost(page) ~ cost(holes)`, and a page with no holes is a file write.

**In scope**

- `runtime: 'stencilrs'` apps only (string renderer, resumable state, `compactIds`, `lazyDefine`).
- A route table, params, an async build-time `load()`, head/title, explicit dynamic regions ("holes").
- Prerender at `vite build`, a per-request path in Express and in a plain Node handler, a dev-server path, error handling.

**Non-goals**

- Stencil's own runtime and Ionic (`runtime: 'stencil'`). `@Page` there is a build error (section 3.2).
- Client-side routing or SPA navigation. A page is a document; links are ordinary navigations.
- A data layer, auth, or caching of third-party fetches. `<Dynamic load>` is where the app calls its own.
- Replacing `stencil-island` / `stencilEngine({ islands })`. Those stay for the Stencil-hydrate path. Under the stencilrs runtime a
  resumable page already hydrates per component on demand (docs/runtime.md, "Resuming"), so `@Page` pages do not use island markers.
- Incremental regeneration beyond the `fallback: 'blocking'` option in section 5.

## 2. What exists today (what the design leans on)

| Piece | Fact that matters here |
| --- | --- |
| Transform (`analyze.rs`, `codegen.rs`, `meta.rs`) | `STENCIL_DECORATORS` (`Component`, `Prop`, `State`, `Event`, `Method`, `Element`, `Watch`, `Listen`, `AttachInternals`, `PropSerialize`, `AttrDeserialize`) are consumed and fill `ComponentMeta` (shaped like Stencil's `ComponentCompilerMeta`, diffed against real Stencil). Any other decorator, `@Signal()` included, is *applied at run time* through `__rs_decorate` (docs/decorators.md). So `@Page` would silently become a run-time no-op unless the compiler learns it. |
| JSX (`fine.rs`) | JSX becomes a hoisted template plus a list of parts. `<Host>` is recognised by its import binding and compiled away; `<Dynamic>` can follow the same route. |
| String renderer (`runtime-string.js`) | `render(html)` takes markup of components and returns a string; synchronous core (`render.sync`); numbers hosts in a final pass (`number()`), writes **one** `rs/state` script; falls back to happy-dom for async hooks, signals, light-DOM slots and more. No `idBase` option. |
| Resumability | The client reads the *first* `script[type="rs/state"]`. `compactIds: 'auto'` writes bare ids (`true`) only for a complete document rendered in one call; anything stitched or streamed out of order needs `'lists'` (explicit ids). |
| Express engine | Renders a view string; `renderCache` (whole pages, sha256 of html + options), `islands.cache`, `streamView` with `in-order` / `out-of-order` modes and a `$ISL` swap, `earlyHints` (remembers the links of the last render per view), `shadowStyleLinks`, worker pool. |
| Vite plugin | `stringRenderer: true` writes the string variant of the SSR bundle; `hydrateClient` / `lazyHydration` write `components.json` and `stencilrs-hydrate.json` (chunks to preload); `configureServer` already exists for dev. |

## 3. Authoring API

### 3.1 The recommended shape

```tsx
// src/pages/product.tsx
import { Component, Prop, h } from '@stencil/core';
import { Page, Dynamic, notFound, type PageParams, type BuildCtx } from '@popcorn245/stencilrs/page';

@Page({
  route: '/products/:id',
  // Which params to prerender. Omitted: the shell is rendered per request.
  prerender: async () => (await db.productIds()).map((id) => ({ id })),
  fallback: 'blocking',            // a param not enumerated: render the shell on first hit and keep it; or '404' (default)
})
@Component({ tag: 'product-page', encapsulation: { type: 'shadow' } })
export class ProductPage {
  /** Build time. Runs once per enumerated param set (and on a 'blocking' miss). The result is the `data` prop. */
  static async load({ params }: BuildCtx<'/products/:id'>) {
    const product = await db.product(params.id);
    if (!product) return notFound();                       // build: skip the path; 'blocking' request: 404
    return { product };
  }
  @Prop() data!: Awaited<ReturnType<typeof ProductPage.load>>;
  @Prop() params!: PageParams<'/products/:id'>;

  /** Static head, from `data`. Plain objects, no JSX. */
  static head = ({ data }: ProductPage) => ({
    title: `${data.product.name} - Shop`,
    meta: [{ name: 'description', content: data.product.blurb }],
    link: [{ rel: 'canonical', href: `https://shop.example/products/${data.product.id}` }],
  });

  render() {
    const p = this.data.product;
    return (
      <main>
        <h1>{p.name}</h1>
        <product-gallery images={p.images} />
        <Dynamic
          load={(rq) => stock(p.id, rq.cookies.get('region'))}   // per request, server only, parallel with the other holes
          cache={{ ttl: 30, key: (rq) => rq.cookies.get('region') ?? '-' }}
          fallback={<span class="skeleton">Checking stock</span>}
          error={() => <span>Stock unavailable</span>}
        >
          {(s) => <stock-badge level={s.level} eta={s.eta} />}
        </Dynamic>
        <Dynamic load={(rq) => cart(rq.cookies.get('sid'))}>
          {(c) => <cart-link count={c.count} />}
        </Dynamic>
      </main>
    );
  }
}
```

Request-time code that runs before the first byte is the exception, and explicit:

```tsx
static guard = (rq: RequestCtx, { params }) => rq.locals.user ? undefined : { redirect: '/login?next=' + rq.url.pathname };
```

`RequestCtx` is a small, runtime-neutral object (`url`, `method`, `headers`, `cookies`, `signal`, `locals` for whatever the host framework put there; with Express, `res.locals`).
It exists **only** as the argument of `guard`, `dynamicHead` and a `<Dynamic load>`; there is no global accessor, which is what makes the static/dynamic split checkable (section 8).

### 3.2 How the pieces are recognised and what they emit

- `@Page(opts)` is a *stencilrs* decorator: the transform consumes it (a new `STENCILRS_DECORATORS = ["Page"]` next to `STENCIL_DECORATORS`, excluded from
  `is_custom_decorator` so it is never run through `__rs_decorate`). It must sit on a `@Component` class. It adds `page: { route, params[], prerender: bool, fallback, hasGuard, holes[] }`
  to the metadata the compiler returns, in its own `stencilrs` object so the parity diff against Stencil's `ComponentCompilerMeta` is untouched.
  `runtime: 'stencil'` plus `@Page` fails with `RS_PAGE_RUNTIME` ("@Page needs runtime: 'stencilrs'").
- `static load`, `static head`, `static guard` are ordinary static members; the compiler only checks presence and shape.
- `data` and `params` are ordinary `@Prop`s. The server sets them as properties (no attribute round trip); they travel in the resumable state like any prop that differs from a fresh instance.
- `<Dynamic>` is imported from `@popcorn245/stencilrs/page` and recognised by its import binding in `fine.rs` (as `Host` is). It is *lifted* (3.4).
- `route` grammar: `/a/:id`, `/a/:id?` (optional), `/docs/*rest` (catch-all), static segments. Params are strings; `PageParams<'/a/:id'>` derives the type from the literal.

### 3.3 Options for declaring dynamic regions

| Option | Pros | Cons |
| --- | --- | --- |
| **A. `<Dynamic>` boundary in JSX (recommended)** | Explicit, greppable, fine-grained (one hole = one subtree). Loader, fallback, error and cache sit next to the markup they serve. Compile-time checks apply to a closed region. Several holes load in parallel. Familiar from Suspense, Astro `server:defer`, Marko `<await>`. | A new JSX construct and a closure the compiler must lift (3.4). Inside the boundary `this` is restricted. |
| B. A flag on a component (`@Component({ tag, dynamic: true })`, or `<x-cart server-only>`) | The shell holds the tag, the server renders that tag. No new JSX construct, no lifting. | Coarse: a whole component, and the loader has to live in the component (async work in a component is exactly what the string renderer cannot do: it falls back). Data reaches it as attributes only. One component per hole. |
| C. Inferred from what reads request data | Zero annotation. | Needs whole-program flow analysis through imports and callbacks; a miss leaks request data into a *shared prerendered file* (a correctness and security bug, not a perf bug). Rejected as the mechanism; kept as a diagnostic (section 8). |

**Recommendation: A.** B falls out as a by-product (a hole's body is a synthetic component, 3.4) and can be offered later as sugar.

### 3.4 What `<Dynamic>` is, and what the compiler does with it

`<Dynamic>` is a functional component (the transform already compiles those to `fc(Dynamic, props, children)`); it returns a marker value, `{ $d: 1, p: props, c: children }`, that the renderers
know. The transform recognises it by its import binding from `@popcorn245/stencilrs/page` (as `Host` is) and

- checks its use: `RS_PAGE_DYNAMIC_PLACEMENT` (inside a list or a function, where a hole's identity would depend on the data), `RS_PAGE_DYNAMIC_LIVE` (an event handler, `ref` or spread on a plain element
  of the body: put it in a component, because a tagless part has no host to wake), `RS_PAGE_THIS` (`this.<member>` other than `data` and `params` in a hole),
- in a **browser build** (`serverOnly: false`), drops `load`, `cache`, `error`, `timeout` and the body, so server-only imports (`db`, secrets) leave the client bundle with them. The page's JSON-plain output is not affected.

**Where the table comes from.** At build the page renders once with the markers *recorded* instead of rendered (section 4). At request time the server runs the page's `render()` on an instance of the class with the shell's
`data` and `params` (properties set, no hook run, no HTML written) and walks the result for markers, in the same order the build met them (`k = 0, 1, ...`). The closures come out exactly as the author wrote them,
including anything `render()` computed first. The result is cached per shell. `<Dynamic>` is only allowed in the page's own `render()` (not in a component the page uses).

**What a hole renders.** `load(rq)` gives a value; the body, `(value) => <stock-badge ... />`, gives a template value; `render.part(value, { idBase })` of the string renderer renders it **with no owner host**: no `s-rs`,
no claim marks for the part itself (an element in it carries no `r:n`), only the components in it are hosts, with explicit ids from `idBase`. The output is `<!--rs-h0-->` + html + `<!--/rs-h0-->`.

Consequences, all deliberate:

1. **No element is added.** `main > h1 + stock-badge`, `:first-child` and `querySelectorAll` see the author's elements and nothing else; the two comments are not elements and do not take part in selectors.
2. **A hole's interactivity is its components'.** Events are handled by the components in the body (they have their own host, id and state); a plain element in the body may bind attributes, properties,
   classes and text, not handlers or refs (`RS_PAGE_DYNAMIC_LIVE`). Everything resumes as before: a click on `<stock-badge>` wakes it.
3. **`load` is server-only** (dropped from browser builds, above).
4. **Values need not be JSON-plain**: the loader's result is never sent to the client, only the state of the components the body renders is (their own `plain()` rule applies, as everywhere).
5. **The client does not render a hole.** `<Dynamic>` is an empty node part there; the nodes between the comments stay as the server wrote them, and when the page component hydrates (an event in its shell) its
   render finds the hole as it left it. No client revalidation of a hole in v1; an app that wants one fetches itself.

### 3.5 Head and title

Static head is a function of `data` (and `params`) returning `{ title, meta[], link[], script[] }` (JSON-LD via `JSON.stringify` with `<` escaped); it is part of the shell.
A per-request title (a search page) uses the optional `static dynamicHead = (rq, { data }) => Head`, which must be synchronous (no I/O: it runs before the first byte).

## 4. Build time: what runs where, and the output

`stencilrs({ runtime: 'stencilrs', stringRenderer: true, pages: true })`. `vite build` (client) and `vite build --ssr` (server) are unchanged; the SSR build already writes
`string/entry-server.js`. A **prerender step** runs in `closeBundle` of the SSR build, after the string variant:

```text
for each page (route table from the compiler metadata; no entry file to maintain):
  paramSets = prerender() ?? [{}]                             (concurrency 8)
  for each params:
    data = await Page.load({ params })                        # Node, on the build machine, may call the DB
    shell = stringRenderer.page(Page, { data, params }, { holes: 'placeholders', compactIds: <section 7> })
    write dist/pages/<route-key>/<params-hash>.json  and .html (+ .br .gz)
  render the shell a second time and compare                  # RS_PAGE_NONDETERMINISTIC
write dist/pages/routes.json                                  # the table the server loads at startup
```

**What renders in the shell pass.** The page component is rendered by the string renderer in a mode where each `<Dynamic>` marker is recorded instead of rendered: its position among the output pieces is noted (it becomes a pair of comments, 3.4) and its
`fallback` markup kept. A hole's `load` never runs at build time.

**Output: a static shell with holes.** `<params-hash>.json` is what the server reads; `.html` is the same page as a plain file (fallbacks in place) for static hosts and debugging:

```jsonc
{
  "v": 1,
  "status": 200,
  "links": ["</assets/runtime-a1.js>; rel=modulepreload", "</c/ab12.css>; rel=preload; as=style"],  // early hints, known at build
  "segments": [
    "<!doctype html><html lang=\"en\"><head><title>Widget - Shop</title>...</head><body><product-page s-rs=\"1\">...<h1>Widget</h1>...",
    { "hole": 0 },
    "...",
    { "hole": 1 },
    "...</product-page><script>/* event catcher, e=click,input */</script>"
  ],
  "holes": [
    { "k": 0, "idBase": 41,   "fallback": "<span class=\"skeleton\">...</span>", "defer": false },
    { "k": 1, "idBase": 1041, "fallback": "", "defer": false }
  ],
  "state": "{\"1\":{\"data\":{...}},\"2\":{...}}",       // the shell's resumable state, a JSON object string
  "stateAttrs": { "e": "click,input", "lt": ["product-gallery"] },
  "data": { "product": { } },                          // the load() result, kept in memory for the holes
  "tail": "</body></html>"
}
```

A page with no holes has one segment and is served as a file (with its precompressed `.br`/`.gz`): no render and no JSON parse.

- **Host ids.** The shell's hosts take ids `1..N`. Hole `k` gets `idBase = N + 1 + k * holeStride` (default 1000, the idea and failure mode of `islands.idStride`: a hole that uses more ids fails
  the page naming the hole). Fixed ids per hole position are also what makes a rendered hole cacheable (5.2).
- **Event catcher.** The inline catcher (docs/runtime.md, "Interactive before the runtime arrives") is in the shell, live from the first flush. Its event list `e` is the union of the shell's and every hole's events, which the
  compiler knows statically (`onX` parts in the hole template, the listeners of the tags it uses, transitively). Over-approximating is harmless: a caught event nobody wakes for is dropped, as today.
- **Hole `data`.** Holes receive `data` and `params` from the shell JSON, parsed once at startup, frozen, shared by requests.
- **Route keys.** `<route-key>` is the route with params replaced by `_`; `<params-hash>` is a sha1 of the sorted params. `routes.json` maps both ways.
- **Determinism.** A mismatch between the two shell renders (a `Date.now()`, `Math.random()`, an unordered map) is `RS_PAGE_NONDETERMINISTIC` (a warning; an error with `strict: true`). Costs build time only.
- **Shadow styles.** `shadowStyleLinks` is applied in the prerender step: the shell references shared sheet files, and the sheet store is written to `dist` instead of living in the engine's memory. No rewriting at request time.

## 5. The request path

```text
request -> match route -> early hints -> guard? -> flush head + shell up to hole 0
              |                                        ^ hole loaders started at match time, in parallel
              +- no match: next()           hole k resolves -> render -> write -> ... -> merged state + tail
```

1. **Match.** A segment trie built at startup from `routes.json`; no regex per request. Unknown path: `next()` (Express) or `null` (Node). Known route, params not prerendered: `fallback: '404'` (default; `next()`
   so the app's 404 handler decides) or `'blocking'`: run `load` and the shell pass in-process on the first request, keep the result in memory (optionally write it back to `dist/pages`).
2. **Early hints.** `res.writeEarlyHints({ link: shell.links })` at match time, before `guard` and before any loader. Today's `earlyHints` middleware has to *learn* links from a previous render of a view; here they are
   known at build time, so the first request gets them too. The Node adapter exposes `hints` for servers that send 103 themselves.
3. **Guard.** `static guard(rq)` runs first, blocking; it may redirect or set a status. It is the only request-time code before the first byte, documented as a TTFB cost.
4. **Start every hole's `load` now**, before writing anything, de-duplicated per `(hole, cache key)` while in flight. A hole with `cache` first looks up the rendered result (5.2).
5. **Write.** Status, `Content-Type`, `Link`, `Vary`, then the head and the shell up to the first hole in one write.
6. **Holes, two modes** (the names, the `$ISL` swap and the `compress` flush policy of `streamView` / `express-stream.js` are reused).
   - `in-order` (default): hole `k` is written, together with the shell text after it, when it is next in line. The fallback is never sent. No JavaScript needed, SEO-complete, no layout shift.
     A slow hole delays what follows it, so keep it late in the page or mark it `defer`.
   - `out-of-order` (per hole `<Dynamic defer>`, per route `streaming: 'out-of-order'`): the shell goes out with the fallback in place; the content follows in `<div hidden>` + a swap script that *replaces* the
     fallback node (islands insert before an anchor; same inline function otherwise). `<noscript>` reveal as today.
7. **Hole render.** `render.part(tag, { value, data, params }, { idBase })` of the string renderer returns `{ html, state, events, tags }`: no html parse, no page numbering pass, just the host and its subtree.
   In-process by default: a hole is microseconds to a millisecond, and a worker round trip would cost more than the render. With `workers` (#339) `part` is a pool message like `render`, for heavy holes.
8. **Trailer.** One `rs/state` script after the last hole: the shell's state string with each hole's entries spliced in (ids are disjoint by construction, so the merge is concatenation of JSON object bodies),
   `lt` as the union (a tag eager in any hole is removed from it), then the shell's `tail`. The client is unchanged: it reads one script, once, on demand, and the page is interactive through the
   catcher until then. State at the end of the document is what lets holes contribute without a client change.
9. **Errors and aborts**: section 9. A closed socket aborts `rq.signal`; unstarted renders are skipped.

`renderCache` is bypassed for `@Page` routes (the shell is already static; holes have their own cache). `islands.cache` is unrelated.

### 5.1 Express and plain Node

```js
import express from 'express';
import { stencilEngine } from '@popcorn245/stencilrs/express';
import { createPages } from '@popcorn245/stencilrs/pages';

const app = express();
const engine = stencilEngine({ hydrate: './dist-server/entry.js', workers: 'auto' });        // the #339 path
const pages = await createPages({ dir: './dist/pages', engine });                           // reads routes.json, loads the SSR bundle

app.use(engine.shadowStyles.base, engine.shadowStyles.middleware());                         // serves the sheets of engine pages and of prerendered pages
app.use(express.static('dist', { immutable: true, maxAge: '1y', index: false }));
app.use(pages.middleware({ streaming: 'in-order', nonce: (req, res) => res.locals.cspNonce, compress: true, onError }));  // next() on a miss
app.use(legacyRoutes);                                                                       // res.render(...) views keep working
```

`pages.handler('/products/:id')` mounts one route explicitly (to order it against other routes).

```js
// without Express
import { createServer } from 'node:http';
const pages = await createPages({ dir: './dist/pages' });                                    // no engine: an in-process string renderer
createServer((req, res) => pages.handle(req, res, () => { res.statusCode = 404; res.end(); })).listen(3000);
// fetch-style hosts: const response = await pages.fetch(request)    // Response with a ReadableStream body
```

All adapters sit on one core, `pages.stream(rq) -> { status, headers, body: AsyncIterable<string | Uint8Array> }`, which holds the logic of this section.

### 5.2 Caching of holes

- Key: `hole id + user key(rq)`. The *rendered* result `{ html, state }` is cached, not the loader result, because ids are fixed per hole position. Options: `ttl` (s), `swr`, `max`.
- Implementation: the LRU, byte bound and in-flight sharing of `createRenderCache`, with a caller-supplied key instead of a sha256 of html + options (hashing the input would cost more than the render). About 40 lines.
- A key function that returns something per user makes the cache a memory sink by design; `max` bounds it and the guide says so. `cache` is opt-in per hole.
- The shell needs no cache: it is a file or one in-memory object. Loader de-duplication (same key in flight) is on for every hole.

## 6. Streaming order, summarised

head (+ early hints before it) -> shell up to hole 0 -> hole 0 -> shell text -> hole 1 -> ... -> merged state script -> tail. The first flush never waits on a loader. In `out-of-order` the order of holes
is completion order, and the trailer waits for all of them.

## 7. Hydration and resumability interplay

- **State.** One merged `rs/state` script (5.8). The shell's `data` prop is in it, because the page component's state differs from a fresh instance. That repeats content already in the markup; see open question 6.
- **`compactIds`: the lean scheme.** The shell is rendered like a complete document: bare `s-rs` and the positional state array (`true`, bare ids numbered in document order by the client, lists compacted). A hole is rendered
  apart with `render.part(value, { idBase })`: its hosts take **explicit** ids `idBase, idBase + 1, ...` (`s-rs="1041"`), its lists are compacted, and its state entries go to an **appendix**.
  Hole `k` has `idBase = N + 1 + k * holeStride` (default 1000; a hole that needs more fails with its name), `N` the shell's host count, so ids never collide and a hole rendered for one request is the same
  bytes for the next (cacheable, 5.2). The state script:

  ```html
  <script type="rs/state" e="click" x ld="wake" lt="...">[0,{"data":{}},0,{...},{"1041":{"level":"low"},"1042":{}}]</script>
  ```

  `x` says the last element is the appendix, an object by explicit id. Without holes' entries there is no `x` and the script is what it was. The client changes (runtime-hydrate.js): `stateOf` reads the appendix for
  an explicit id on a page whose state is an array, and `canResume` accepts that one mixed case (a bare page with an appendix) where it refused any mix before. Bare hosts are numbered over `[s-rs]` elements whose
  attribute is empty, so explicit hosts do not take a number: the shell's numbering is the build's, whatever a request puts between the comments. Measured: section 11.
- **`lazyDefine`.** `lt` is the union (5.8). A hole's tag is defined on first need like any other; a hole host with nothing to run on load waits (resumes) like a card.
- **The client page component.** `<Dynamic>` is an empty node part on the client; a re-render of the page leaves the nodes between the hole's comments alone (3.4).
- **Islands.** Not used. `<Dynamic>` is the server-side half of the island idea (a part that renders separately and is stitched in); the client half is resumability, which needs no directive.
- **Hydration chunk and `nonce`.** The `hydrateChunk` modulepreload is baked into the shell (`stencilrs-hydrate.json` is a build output). `nonce` is the one per-request value in static output: the shell's inline scripts carry a
  placeholder that the writer replaces in the first segment only (the catcher is in the shell; the swap script and trailer are written per request). Pages without a CSP skip the replace.

## 8. A "static" part reads request data

Three layers, cheapest first:

1. **By construction.** There is no global request. `RequestCtx` is reachable only as an argument of `guard`, `dynamicHead` and `<Dynamic load>`. A static `render()` or `load()` that tries (a `rq` it cannot have, a
   request accessor imported from the framework adapter) is `RS_PAGE_STATIC_REQUEST` ("the static part of `ProductPage` cannot read the request; wrap it in `<Dynamic load>`").
2. **`this` restriction** inside `<Dynamic>` (`RS_PAGE_THIS`), so a hole cannot reach a page member that is not in the shell metadata.
3. **Prerender backstops** for what the compiler cannot prove: request-ish accessors an app adds (an `AsyncLocalStorage`-based one) are empty during prerender and throw with the component stack; the double
   render (`RS_PAGE_NONDETERMINISTIC`) catches `Date.now()`, `Math.random()` and `process.env` differences between runs.

Inference (option C) is not a mechanism, only a possible hint on a diagnostic.

## 9. Error handling

| Where | What happens |
| --- | --- |
| `load()` throws at build | The build fails, naming route and params. `prerender: { onError: 'skip' }` skips the path instead. `notFound()` skips that path. |
| Shell pass fails at build (render error, or the string renderer's `Fallback`) | The build fails with the component stack. A `Fallback` at build is an error, not a quiet happy-dom render: the output must be reproducible. |
| `guard` throws | `next(err)` (Express) before any byte; 500 for the plain adapter. A returned `{ redirect }` / `{ status }` is applied. |
| Hole `load` throws or exceeds `timeout` (default 2000 ms, per hole) | The `error` render if given, else the fallback markup, in the hole's place; `onError(err, { route, hole })`; the page goes on. Status and headers are already out. An errored hole has no state entry, so its host is plain markup. |
| Hole render throws, or the string renderer says `Fallback` | v1: treated as a hole error (logged with the reason). No happy-dom path for holes (open question 7). |
| Client disconnects | `rq.signal` aborts; unstarted renders and loaders that honour the signal stop. |
| Unknown route / unprerendered params with `'404'` | `next()`. |
| Shell file missing or corrupt at startup | `createPages` rejects (it validates `routes.json` and each JSON's `v`). |

## 10. Dev server

`vite dev` has no prerender step. A middleware (`configureServer`, behind `pages: true`) answers the same routes:

- The route table comes from a virtual module (`virtual:stencilrs-pages`) built from the compiler metadata (`page`), invalidated when a page file changes (the plugin already tracks components for `components.d.ts`).
- Each request runs the *same* pipeline in one process: `ssrLoadModule` the page (string runtime resolved through the existing `resolveStringRuntime` hook, so no second build), `load()`, the shell pass, then holes. No cache.
  The output structure is identical to production (shell, holes, merged state), so what dev shows is what prod does. `RS_PAGE_*` diagnostics go to the terminal and the Vite overlay.
- **HMR.** A change to a component used by the page is normal module HMR (`runtime-hot.js`). A change to the page module, its `load`, or a `<Dynamic>` body changes ids and the state shape, so the plugin sends a full
  reload for that route. Editing only a loader needs no client update, just a reload.
- Dev keeps `lazyDefine: null` and the whole runtime, as the docs already require.

## 11. Performance model (estimates, to be confirmed in Phase 5)

Inputs from the repo: the string renderer renders the 500-card, 177 KB page in about 1.5 ms (#339) to 3-5 ms (the spike's measurement, docs/runtime.md), so a component host with its template costs roughly 3-10 microseconds.

| Page | Per-request work | Expectation |
| --- | --- | --- |
| No holes | pick the file or buffer, write, optionally precompressed | bound by Node's http stack; no render, no allocation proportional to page size |
| Shell + 2 small holes, uncached | 2 loaders (I/O), 2 `part` renders (about 20-60 us each), a state concat | `max(loader latency)` plus under 0.2 ms CPU; TTFB is the head flush, independent of loaders |
| Same, hole `cache` hit | key function, LRU lookup, write | tens of microseconds |
| Mostly dynamic page (most of it is `<Dynamic>`) | renders what it renders | no better than the #339 path and slightly worse (merged state, explicit ids in the holes); that page should not use holes |

To measure: CPU per request against hole count and size; TTFB with a 200 ms loader (equal to the no-loader TTFB in `in-order` with the hole last, and the full-page time with it first); response bytes against the same page rendered
through #339 (the cost of the appendix and of explicit hole ids; the draft's `'lists'` penalty is gone). The benchmark goes in `examples/starter/bench` next to the 500-card page, run plain and with 8 workers.

## 12. Phased plan (target: about one week on top of #339)

| Phase | Work | Effort | Risk |
| --- | --- | --- | --- |
| 0. Renderer parts | `runtime-string.js`: `idBase` option, `render.part(tag, props, opts)` returning `{ html, state, events, tags }`, a `holes: 'placeholders'` mode that records positions. Reuse the oracle (`test/string-fixtures.mjs`, `string-oracle.mjs`) to assert shell + parts equals a one-call render modulo ids | 1 d | low |
| 1. Transform | `@Page` consumed (not applied as a custom decorator), `stencilrs.page` metadata, `<Dynamic>` lifting into a synthetic component and loader table, the `this` restriction, `RS_PAGE_*` diagnostics, client build drops `load` (`analyze.rs`, `codegen.rs`, `fine.rs`, `stencilrs_napi`); snapshot tests | 1.5 d | medium: lifting is new ground in `fine.rs` |
| 2. Vite plugin | `pages` option, route table, prerender step in `closeBundle`, output format and precompression, sheets written at build, determinism check, `virtual:stencilrs-pages` | 1 d | low |
| 3. Server | `createPages`: matcher, `stream()` core, guard, early hints, in-order / out-of-order writers (shared with `express-stream.js`), merged trailer, hole cache and dedupe, errors; Express and Node adapters | 1.25 d | low-medium |
| 4. Dev server | middleware, virtual-module invalidation, reload policy | 0.5 d | medium: `ssrLoadModule` with the string runtime |
| 5. Proof | Chromium test (hydrate in place; a click wakes a shell component and a hole component; catcher replay across holes), bench page and table, `docs/pages.md` user guide, an `examples/express` page | 0.75 d | low |

About 6 days: one week, 1.5 if phase 1 fights back. Phases 0 and 1 can overlap #339's tail. If time presses, ship phases 0-3 with dev rendering pages per request without HMR niceties, and without hole `cache`.

## 13. Prior art, briefly

- **Next.js partial prerendering**: a static shell with Suspense holes, dynamic parts streamed in. The closest shape; React infers the boundary from where the render suspends on request-bound APIs. We keep the
  shell/hole split and the streaming, but declare the boundary (option A): a miss here would leak request data into a shared file, and the string renderer has no suspending render to infer from.
- **Astro server islands** (`server:defer`): fallback markup in the static page, content fetched from an endpoint and swapped in. Our out-of-order mode is the same swap; an endpoint-per-hole variant
  (`GET /_rs/hole/<page>/<k>`, so the shell can live on a CDN) is a natural extension and the shell format supports it.
- **Qwik City `routeLoader$`**: loaders co-located with the route, typed into the component, resumable output. We take the co-location and the resumable page; our loaders split by time (build vs request) rather than by route.
- **Marko**: streaming `<await>` with out-of-order flush and `fallback`; the `fallback` / `error` naming and the in-order default come from there.

Sources: [Astro server islands vs React frameworks (The New Stack)](https://thenewstack.io/how-astro-and-its-server-islands-compare-to-react-frameworks/), [Astro 4.12 release notes](https://astro.build/blog/astro-4120/). Next.js, Qwik and Marko points are from general knowledge, not re-checked here.

## 14. Open questions for the owner

1. **`<Dynamic>` JSX boundary (A) or a component flag (B)?** Recommended: A, with B as later sugar. Is a new JSX construct acceptable, given `Host` is the only precedent?
2. **Is the page a component?** The design stacks `@Page` on `@Component` (a host element wraps the page; shadow styles apply). The alternative, a tagless page whose `render()` is the body, avoids the wrapper but needs a root-less render path.
3. **Default streaming mode**: `in-order` (no JS, no shift; a slow hole blocks what follows) or `out-of-order` (fast shell; needs the swap script; layout shift unless the fallback is sized). Recommended: in-order, `defer` per hole.
4. **`fallback: 'blocking'` with write-back to disk in v1**, or only prerendered paths plus `'404'` and per-request pages?
5. ~~The synthetic `<rs-hole-*>` wrapper element~~ **Decided: no element** (section 0): comment delimiters.
6. **State size.** `data` is in the resumable state (the page's prop); for big loads that doubles the weight. Add `@Prop({ resumable: false })`, or let `load` return `{ data, client }`?
7. **Hole render fallbacks.** Holes run only on the string renderer; a component it cannot reproduce (light-DOM slots, signals, async hooks) makes that hole an error. Accept for v1, or implement `part` in the happy-dom renderer too (about +1 d)?
8. ~~HTML weight of `'lists'`~~ **Decided: the lean scheme** (bare shell ids, explicit hole ids, state appendix; section 7).
9. **Request context outside Express.** Own minimal `RequestCtx` (cookie parser, `locals`) for the Node/fetch adapters, or take a parser as an option?
10. **Names**: `@popcorn245/stencilrs/page` (decorator, `<Dynamic>`, types), `/pages` (server `createPages`), the `pages` plugin option, `RS_PAGE_*` codes.
11. **Scope check.** This path is stencilrs-runtime only by design; confirm that is where new SSR investment goes, with Ionic staying on the Stencil path.
