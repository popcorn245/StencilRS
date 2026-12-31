# `@Page`: prerendered pages with streamed dynamic parts

`@Page` marks a component as a page of a route. Everything in it that does not depend on the request (the product, its reviews, the head) is rendered **at build time** into a *shell*. The parts that do
depend on the request are wrapped in `<Dynamic>`: the server writes the shell right away (head, early hints, the HTML up to the first part) and streams each part as its data arrives. A page with no
`<Dynamic>` is a file: it is served with an ETag, `304`, and precompressed `.br`/`.gz` copies.

`runtime: 'stencilrs'` only. `@Page` with `runtime: 'stencil'` is a build error (`RS_PAGE_RUNTIME`).

```tsx
import { Component, Prop, h } from '@stencil/core';
import { Dynamic, Page, notFound } from '@popcorn245/stencilrs/page';

@Page({ route: '/products/:id', prerender: () => ids.map((id) => ({ id })) })
@Component({ tag: 'product-page', encapsulation: { type: 'scoped' } })
export class ProductPage {
  @Prop() data: any;
  @Prop() params: any;
  static load({ params }) { return db.product(params.id) ?? notFound(); } // build time
  static head({ data }) { return { title: `${data.name} | Shop` }; }
  render() {
    const p = this.data;
    return (
      <main>
        <h1>{p.name}</h1>
        <Dynamic load={(rq) => stockFor(p.id, rq.cookies.get('region'))} fallback={<span>Checking stock</span>}>
          {(s) => <stock-badge level={s.level} units={s.units} />}
        </Dynamic>
        <p>{p.blurb}</p>
      </main>
    );
  }
}
```

A complete app is in `examples/pages` (a product page, a stock badge, a delivery estimate that streams out of order, an Express server, a benchmark).

## Setup

The browser build (`vite build`) of an app with `@Page` components is page-aware [by default](vite-plugin.md#the-default): chunks per page, preloaded by each shell, and no JavaScript for static parts. `lazy: false`
gives one bundle. With it on, a property read before its tag has loaded is `undefined`, and `setTagTransformer` is not supported. Build the browser before the server: the prerender reads its `components.json`.

```js
// vite.config.js (a server build: `vite build --ssr`)
stencilrs({ runtime: 'stencilrs', stringRenderer: true, pages: true })
```

`pages` is `true` or `{ template, out, onError, strict, hydrateChunk, holeStride, concurrency, compress, entry, lazyDefine, prefetch }`. After the SSR build and its string variant, every `@Page` is prerendered into
`dist/pages` (`routes.json`, a `.json` shell and a `.html` per path, `.br` and `.gz`, compressed on zlib's threads while the next pages render). The document is the browser build's `index.html` (`dist/client/index.html`, or `pages.template`); put
`<!--rs-head-->` where the page's head goes and `<!--rs-page-->` where the page goes (without them the head is injected before `</head>` and the page before `</body>`). With `lazyHydration` the
hydration chunk is preloaded, as for any server-rendered page.

```js
import { createPages } from '@popcorn245/stencilrs/pages';
const pages = await createPages({ dir: 'dist/pages' });
app.use(pages.middleware());                       // Express
http.createServer((req, res) => pages.handle(req, res, () => { res.statusCode = 404; res.end(); }));  // Node
const response = await pages.fetch(request);       // fetch hosts (null: not a page)
const r = await pages.stream(requestContext({ url, headers }));  // the core all three sit on: { status, headers, body }
```

## The options of `@Page`

| option | |
|---|---|
| `route` | `/a/:id`, `/a/:id?`, `/docs/*rest`, `/`. A string literal (the compiler reads it). |
| `prerender` | `() => params[]` (may be async), or `true`. A route with no params is prerendered once; one with params and no `prerender` is not (a warning says so). |
| `fallback` | `'404'` (default: `next()`), or `'blocking'`: the shell of an unlisted path is built on its first request and kept in memory. |
| `streaming` | `'in-order'` (default) or `'out-of-order'` for every hole (`<Dynamic defer>` chooses per hole). |
| `resumeData` | `false` keeps `data` and `params` out of the resumable state: a smaller page, for a page whose own markup has no handler. |
| `client` | `{ 'x-tag': 'load' \| 'idle' \| 'visible' \| 'static' }`, string literals: when the client takes over a tag on this page ([Static parts](#static-parts)). |

Static methods of the class: `load({ params })` (build time; `notFound()` skips a path; a throw fails the build naming the route and params, or is skipped with `onError: 'skip'`),
`head({ data, params })` (title, `meta`, `link`), `guard(rq, { params })` (per request, before the first byte: `redirect('/login')`, or `{ status, body }`), and `dynamicHead(rq, { data })` for a
per-request head tag.

## `<Dynamic>`

| prop | |
|---|---|
| `load(rq)` | the request context: `url`, `method`, `headers`, `cookies.get(name)`, `signal` (aborts when the client goes away), `locals` (`res.locals` under Express), `params`. May be async. |
| children | `(data) => markup`, rendered by the server with `load`'s result. |
| `fallback` | markup written between the comments before the data is there (and what a static host shows). |
| `error` | markup when `load` throws or times out (then `fallback`, then nothing). |
| `timeout` | ms (default 2000). |
| `defer` | stream this one out of order (see below). |
| `cache` | `{ ttl, key(rq), max }`: the rendered part is kept by `shell|hole|key`; loaders in flight with the same key are one. |

Rules, checked by the compiler (`RS_PAGE_*`) or at render:

- A hole is a statement of the page's own `render()`, not in a list. Its body can use components (they resume in the browser) and plain elements, but **no event handlers, refs or spreads on plain elements**.
- The static part cannot read the request: `this.data`/`this.params` only; `rq`, `req`, `cookies()` and `process.env` inside `load()`/`render()` of the page are `RS_PAGE_STATIC_REQUEST`.
- `this` inside a hole is a fresh instance with `data` and `params` only (`RS_PAGE_THIS`).
- Server-only code (`load`, `head`, `guard`, a hole's loader, body and fallback) is **removed from the browser build**; the hole is an empty marker there.
- `render()` of a page must give the same holes for the same data: the server runs it once per shell to take the hole closures (`render.holes`), cached per shell.

## What goes on the wire

```html
<main><h1>Trail Lantern</h1><!--rs-h0--><stock-badge ... s-rs="15">...</stock-badge><!--/rs-h0--><p>...</p></main>
<script type="rs/state" e="click" x lt="...">[0,{...},{...},{"15":{"level":"low"}}]</script>
```

- **No element is added around a hole.** It is delimited by two comments, and its body renders with no host: `main > h1 + stock-badge`, `:first-child`, `:empty` and the rest behave as if the markup had been written inline.
  A hole's scoped styles are hoisted into the head when the compiler can see the component in the hole's markup; otherwise they follow the hole's content.
- **Ids stay lean.** The shell keeps bare `s-rs` and a positional state array; each hole's components get explicit ids (`idBase = hosts + 1 + k * holeStride`, default stride 1000), and their state is an *appendix*, the last array element, flagged `x`. The
  client reads both. On the example page the cost against `compactIds: 'lists'` is none (see the numbers below).
- **In order** (default): loaders all start before the first byte; each hole is written when it is next in line, and the document waits for the slowest one.
- **Out of order** (`defer`): the shell goes out with the hole's `fallback` between its comments; the content follows in a hidden container and a small `$RSH(k)` script moves it in (it looks into shadow roots too),
  then removes the container and itself. No extra element remains in the DOM.
- Clicks made before the client has loaded are queued and replayed (the same capture script the string renderer writes for any page).

## Dev server

`pages: true` also serves pages in `vite dev`: nothing is prerendered; every route behaves as `fallback: 'blocking'`, a shell is built on the first request from the current modules, and a change to a file of the
graph throws the shells away and reloads the browser. The dev entry is `/src/entry-server.ts` (`pages.entry`). See `examples/pages/dev.mjs`.
Under Vite's `experimental.bundledDev` the template has to be a build input ([vite-plugin.md](vite-plugin.md#bundled-dev-mode-experimentalbundleddev)).

## Numbers (`examples/pages`, `node bench/bench.mjs`)

A product page (12 reviews, a stock badge, a delivery estimate): `@Page` (shell from disk, holes streamed) against the same page rendered whole by the string renderer per request, in one Express process,
6 interleaved rounds of 3 s, 32 connections, medians, on the container this was written in (one machine, no isolation; read it as a ratio, not as absolute numbers):

| scenario | route | req/s | TTFB p50 | TTFB p99 |
|---|---|---|---|---|
| cpu (loaders answer at once) | whole page | 5608 | 5.08 ms | 12.7 ms |
| | `@Page` | 5905 | 4.86 ms | 11.5 ms |
| io (stock 20 ms, delivery 60 ms) | whole page | 517 | 61.9 ms | 73.5 ms |
| | `@Page` | 523 | 0.64 ms | 7.1 ms |

With nothing to wait for the two are within noise (+5 % req/s); the gain is when data is slow: the first byte no longer waits for it (about 97x lower TTFB), and total time is the same as the
slowest loader. The page is 10.9 KB with the hole markup against 9.6 KB whole (comments, the state appendix, the swap script). Ids: on this page `compactIds: true` is 1259 B gzip against 1329 B for `'lists'`
(5.6 % smaller); the penalty is page dependent, and the dense benchmark page of the first draft measured +45 %.

## Server hints

The build writes what each route loads into `routes.json` (`links`: its stylesheets, the entry and, under `lazy: 'auto'`, the core and page chunks; with several paths,
what all of them load). The server only reads it.

- **`103 Early Hints`** (`pages.handle` and `pages.middleware()`, where the response has `writeEarlyHints`, not to HTTP/1.0): sent with these links before the shell is
  read, before `guard` and any loader. `createPages({ earlyHints: false })` turns it off, for a proxy that does not pass 1xx on.
- **`Link`** on every page response (200; `pages.fetch` included, which cannot send a 103: hosts and CDNs that make early hints from this header do).
- **Holes.** Under `lazy: 'auto'`, the chunks of the tags a `<Dynamic>` can render (and of its fallback) that the shell does not preload are written ahead of the hole,
  while its loader runs: a script adds `<link rel="modulepreload">` to the head and removes itself, so no element is left among the page's own. It carries the request's
  nonce. In a shadow page `document.currentScript` is null and the script element stays. A shell built on a request (`fallback: 'blocking'`) has no hole preloads.

**Styles.** The shell's head has the styles of the tags the page renders, and of the components a `<Dynamic>` names in its markup (hoisted, so that no `<style>` is among
the hole's content). Other hidden tags' styles come with their chunk or with the hole that renders them.

A stylesheet's preload carries the tag's `crossorigin` (otherwise the browser would download it twice); one with `media` is not hinted.

## Prefetch

`pages: { prefetch: true }` or `pages: { prefetch: 'chunks' }` (off by default, and nothing changes in the output without it) makes a prerendered page fetch what the visitor is likely to open
next. Each page's prerendered markup, the template included, is searched for links (`href` on `<a>`, `<area>` or a custom element such as `<ion-router-link>`) whose path another
`@Page` route serves. The page gets one inline script which, after `load` and when the browser is idle, adds:

- with `'chunks'` and `true`, a `<link rel=prefetch>` for each client module of those routes that this page does not load itself;
- with `true` only, a [speculation rules](https://developer.mozilla.org/en-US/docs/Web/API/Speculation_Rules_API) prefetch of the linked documents. A route with a `guard`, a `dynamicHead` or
  a `<Dynamic>` is left out, because its document depends on the request, and so is a path that was not prerendered. A browser without speculation rules ignores this part.

**What it costs.** The download happens whether or not the visitor follows a link. On the Ionic example it is about 127 KB while the page is idle. A page prefetches at most the first 5 linked
pages (in document order, counting only those with something to fetch), so a long list of links does not fetch the whole site. Nothing is fetched when the browser asks to save data
(`navigator.connection.saveData`) or reports a `2g` connection; browsers without `navigator.connection` (Safari, Firefox) cannot say so and prefetch normally. Use it when visitors
usually move on from a page to one it links to. On a fast network it gains little. Use `'chunks'` when the documents should not be requested early, for example when page views are
counted on the server.

**What it does not see.** Only links that exist at build time count: not those inside a `<Dynamic>`'s content or added on the client. Shells built on a request (`fallback: 'blocking'` and the
dev server) prefetch nothing.

**Content Security Policy.** The script is inline. A server that passes `createPages({ nonce })` writes the request's nonce on it, and the elements it adds take the same nonce. A prerendered
`.html` file served by a static host has no nonce, like the other inline scripts of the page: a `script-src` without `'unsafe-inline'` blocks it there, and the page works without prefetch.

## Page graph

Which tags each page can render, renders, hides and creates, computed at build time. Later passes (chunk planning, islands, server hints) read this JSON and never `@Page` itself. Nothing is written
for a build with no `@Page` component and no `lazy.usage`: its output is the same as before.

```json
"/products/:id": {
  "tag": "product-page",
  "possible": ["add-to-cart", "product-page", "review-card", "stock-badge"],
  "unconditional": ["add-to-cart", "product-page"],
  "rendered": ["add-to-cart", "product-page", "review-card"],
  "hidden": ["stock-badge"],
  "created": [],
  "static": ["product-page", "review-card"],
  "interactive": ["add-to-cart", "stock-badge"],
  "noJs": ["product-page", "review-card"]
}
```

| field | |
|---|---|
| `tag` | the `@Page` component; absent for a route that only the usage file or an html entry lists. It is in the lists too. |
| `possible` | every component the page's templates and component imports can reach, transitively (and whatever was seen rendered). |
| `unconditional` | a static guess at what every render writes (below). |
| `rendered` | the tags in the route's prerendered html (all its paths), plus its `lazy.usage` entry. Where there is no html (`components.json`, a route with no shell) it is the usage entry plus `unconditional`, or `unconditional`. |
| `hidden` | `possible` less `rendered`. |
| `created` | tags created on demand by the modules of the `possible` components, with what those use and create: `document.createElement('x-a')`, `customElements.whenDefined('x-a')` with a literal name, and `alertController.create()` and the other Ionic controllers. It can overlap `possible`. |
| `static`, `interactive` | `possible` split ([Static parts](#static-parts) has the rule). |
| `noJs`, `client` | `@Page` routes: what the client leaves as the server wrote it, and the page's `client` option. In `routes.json` only when the browser build is `lazy: 'auto'`. |

Where it is written:

- `dist/pages/routes.json`: each entry of `routes` has its record as `graph`.
- the browser build's `components.json` (`lazy`): `pages` (`{ route: record }`) and `created` (`{ tag: [tags] }`, per creating component). The `created` tags are also
  warmed as if `lazy.warm` listed them.

**Apps without `@Page`** (SPAs, server-rendered routes the build cannot see) turn it on with `lazy.usage`: `true`, a JSON file, or the object itself, `{ "/settings": ["x-picker"] }`. The custom
elements in the markup of each html entry are a route of their own (`/index.html`).

**What is approximate.** `unconditional` reads the JSX of each component's `render()`: tags written as markup, in every `return`. Anything inside a condition, `&&`, a loop, `<Dynamic>`, `<slot>` fallback or a
functional component is left out, as is markup held in a variable or built with `h()`, so it under-reports and never guesses upwards. A literal `createElement` in a helper module counts for every component that imports it, and a computed tag name is not seen.

The set logic is `page-graph.js` (pure functions).

## Static parts

With a browser build of `lazy: 'auto'`, a `@Page` route ships no JavaScript for its static parts. Nothing to set up: an app with `@Page` components gets `auto` [by default](vite-plugin.md#the-default). `lazy: false` in the
browser build turns both off.

A component is **static** when nothing in it can do anything on the client. It is **interactive** with any of: a decorator other than `@Component`, `@Prop` or `@Page`; a lifecycle
method (`componentWillLoad`, `componentDidLoad`, `connectedCallback`, ...) or a constructor; a base class; `formAssociated`; a `ref`, an `on*` handler, a spread, a function, a method or a `new`
object given to an element; a browser global (`window`, `document`, `setTimeout`, ...) in its own code; `addEventListener`; an import of signals, `@stencil/store` or anything from `@stencil/core`
beyond markup and decorators; or no source to read (compiled elsewhere). Server code (`static` members, the loader, fallback and body of a `<Dynamic>`) does not count.

A tag is left to the server (`noJs`) on a route when it is static **and** nothing interactive on that page renders it, creates it or queries it by name: a static `<x-row>` inside a list with
`@State` is hydrated, since the list renders rows again. For such a tag:

- the server writes its elements with `s-static` and without hydration marks or resumable state;
- the loader does not ask for its module, the shell does not preload it, and the chunk plan keeps it out of the page's chunks (`static-<routes>`, loaded only if something asks);
- if it is defined anyway (one-bundle builds, app code), the runtime leaves the element as written and it counts as ready. An element the client creates renders as usual.

`client` overrides the decision per route: `'load'` hydrates a tag the build would leave; `'idle'` asks for it when the browser is idle; `'visible'` when one of its elements scrolls into view
(its own chunk, not fetched ahead); `'static'` leaves the server's elements alone even where an interactive component uses the tag (the parent's updates do not reach them).

**What the build cannot see.** Code outside components (an app script) that sets a property on a static element or expects it to update: use `client: { 'x-tag': 'load' }`. An object that
cannot go through JSON, computed in a helper and passed by a static parent to an interactive child, is lost on the client: the same override on the parent. A helper module's side effects on import
do not run on a page that does not load the component.

The Express islands engine (`stencilEngine`, [islands.md](islands.md)) renders with Stencil's hydrate app, which cannot compile `@Page` components (`RS_PAGE_RUNTIME`), so these directives do not
apply to it: there, `<stencil-island client="...">` markers say the same thing. See [With Express](#with-express).

## With Express

An Express app serves its `@Page` routes with the pages middleware, not with a view engine. The middleware is where the page graph pays off: page-aware chunks, the
static parts above (islands without markers), early hints and `Link` headers. It reads only `dist/pages/routes.json`, so it sits beside any other routes, views or engines.

```js
import express from 'express';
import { createPages } from '@popcorn245/stencilrs/pages';

const app = express();
app.use(express.static('dist/client'));                 // the browser build: chunks, styles
app.use((await createPages({ dir: 'dist/pages' })).middleware()); // every @Page route; anything else falls through
app.get('/legacy', (req, res) => res.render('legacy'));  // views, and stencilEngine islands, as before
app.listen(3000);
```

| You have | Serve it with |
|---|---|
| `@Page` components (`runtime: 'stencilrs'`) | `createPages().middleware()`: islands, chunks and hints come from the page graph |
| Express views over a Stencil hydrate app | `stencilEngine({ islands })` ([islands.md](islands.md)): `<stencil-island>` markers place the islands by hand |

One view cannot mix the two: the engine's renderer cannot render a `@Page` component, and the middleware does not render views (#424).

## Limits

- A server build with a `<Dynamic>` whose body names a component only through another component keeps that style after the hole (not hoisted).
- The client does not rebuild a page host from scratch: if hydration found a mismatch and re-rendered the page host, content between hole comments would be lost (the hole's nodes are left alone only while resuming).
- `shadowStyleLinks` is not applied by the prerender; a shadow page keeps its parts' styles with each part.
- `fallback: 'blocking'` shells are kept in memory and not written back to `dist`.
- The browser build is not checked for imports of server-only modules; only the code of `load`, `head`, `guard` and the holes is removed, and an import left unused is dropped by the bundler.
