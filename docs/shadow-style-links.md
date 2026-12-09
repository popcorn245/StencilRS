# Shared stylesheets for declarative shadow DOM (`shadowStyleLinks`)

A declarative-shadow-DOM page repeats each component's whole `<style>` inside every shadow root that uses it. Ionic's `list-50` has 151 roots
and 4 distinct sheets, and 91% of its 1 MB of HTML is those copies. `shadowStyleLinks` replaces each root's leading
`<style sty-id="x">...</style>` with `<link rel="stylesheet" href="/c/x.<hash>.css" sty-id="x">`, one cacheable file per distinct sheet that the
engine serves itself. **Default (0.9):** on as `{ minUses: 3, guard: true }` when `shadowStyleLinks` is not given, but only while the sheets can be served. Express hands a view engine no `app`, so the engine cannot mount its own sheets: the links start once `engine.shadowStyles.middleware()` has been called, and an app that never mounted it keeps today's inline pages (byte for byte; one diagnostic says why). `shadowStyleLinks: false` is off, as before (`engine.shadowStyles` is null). A page cached by `renderCache` before the mount is dropped when the middleware is created. The measurements and the reasoning are in
[spike-dsd-styles.md](spike-dsd-styles.md).

```js
import { stencilEngine } from '@popcorn245/stencilrs/express';

const engine = stencilEngine({ hydrate: './dist/hydrate/index.js', shadowStyleLinks: true });
app.engine('html', engine);
app.use(engine.shadowStyles.base, engine.shadowStyles.middleware()); // serves /c/<id>.<hash>.css, immutable
```

The middleware is required: the engine writes the links, your app serves the files.

## What you get

`list-50` (Ionic 9, 151 shadow roots, the real page from `examples/ionic`), the page alone:

| | HTML | gzip | requests for sheets |
|---|---:|---:|---:|
| today (inline `<style>`) | 1,014,174 B | 20.5 KB | 0 |
| `minUses: 1` (every sheet linked) | 107,534 B | 7.9 KB | 4 |
| `shadowStyleLinks: true` (`minUses: 3`) | 109,924 B | 8.5 KB | 3 |

Warm transfer (HTML refetched, sheets cached) fell from 20.6 to 7.9 KB, cold from 26.8 to 19.3 KB (spike, h2). Parse, style recalc and memory in
Chromium stayed inside noise: this is a bytes optimization, not a CPU one. If you compress responses, gzip already removes most of the repetition
(that is why 1 MB becomes 20 KB), so the win is mostly the warm transfer, proxies and caches that hold the raw page, and servers that do not compress.

Cost on the server: the rewrite is a handful of `indexOf` scans over the rendered string. On `list-50` (1 MB in) it takes about 0.1 ms
(the regex pass of the prototype took 2.4 ms, 5.5 ms with a threshold), next to a render of about 30 ms. With `renderCache` it runs once per cached page.

## When to use it

- **Use it for lists, tables and grids of one component repeated** (feeds, product grids, admin tables, Ionic lists): many roots, few sheets.
- **Do not use it, or keep the default threshold, for pages of many one-off components on a slow network.** Each linked sheet is a request, and a
  section of the page is not painted until its sheet arrives. Ionic's kitchen-sink (74 roots, 31 distinct sheets) with every sheet linked
  transferred 17% *more* on a cold load and its first complete view came 170 ms later on h2 (mobile profile; over HTTP/1.1, 700 ms). With a
  threshold of 3 the same page links 7 sheets and its cold transfer fell 8%, warm 26%.
- That is why `true` means `minUses: 3`: a sheet that starts fewer than 3 shadow roots of the page stays inline (no request, no wait).
  `minUses: 1` links everything; `2` is for pages with pairs.

## Options

`shadowStyleLinks: true` or `{ minUses, base, max, dir, manifest, store, preload, guard }`:

| option | default | |
|---|---|---|
| `minUses` | `3` | a sheet becomes a link only if it starts at least this many shadow roots of the page; the others stay inline |
| `base` | `'/c/'` | URL prefix of the sheets; starts and ends with `/` |
| `max` | `5000` | sheets kept in memory (least recently *used* first out, see below) |
| `dir` | none | also write each sheet to this directory and serve from it what memory no longer has |
| `manifest` | none | path of a build's `manifest.json` (or the parsed object): its sheets are preloaded, see below |
| `store` | a new one | a store you made with `createShadowStyleStore()`, to own its lifetime or share it between engines. Then `base`, `max` and `dir` are options of that call |
| `guard` | `false` | `true` hides each linked root until its sheet applies (no Firefox flash), see [The Firefox flash and `guard`](#the-firefox-flash-and-guard) |
| `preload` | `false` | `true` or `'tags'`: one `<link rel=preload as=style>` per sheet in the `<head>`. `'header'`: a `Link` header instead. `'both'` |

`engine.shadowStyles` is the store (`null` without the option): `middleware()`, `base`, `get(file)`, `stats()`.
Preload is a modest option: in the spike it did not change first paint, it only starts the requests a little earlier.

### Where it applies

| path | behaviour |
|---|---|
| whole-page render (`res.render`) | rewritten after the render |
| `renderCache` | the cached page is the rewritten one (a hit costs nothing extra) and remembers its sheets, see below |
| a view with islands (`res.render`) | the assembled page is rewritten as a whole, so `minUses` counts uses across all the islands and the shell. The islands' own renders and `islands.cache` hold what Stencil wrote |
| `engine.stream` / `streamView`, islands | each chunk is rewritten as it is sent; uses are counted over the chunks so far, so the first roots of a sheet stay inline until it reaches `minUses`. `preload` tags and the `Link` header are a no-op here (the head and the headers are gone before the sheets are known) |
| `engine.stream`, a view without islands | one chunk, rewritten like a whole page (preload tags work) |
| `renderFragment`, warm-up renders | unchanged |
| scoped rendering (`serializeShadowRoot: 'scoped'` or `false`) | nothing to rewrite, left as it is |

Why a pass over the finished HTML and not part of the serializer: with Stencil 5.0.0-rc.18 and later the hydrate runner's own single-pass
serializer writes the page (`ssr-serializer.js` is not patched in any more), the hydrate app is a prebuilt artifact running on worker threads
(a store cannot be a render option there), and the island, stream and cache paths all work on the strings that come back. `<style sty-id>` that is not the
first child of a `<template shadowrootmode>` (head styles, scoped styles, anything of yours) is never touched.

## Store lifetime: the one rule

A sheet's name has its content hash, so a page that links `/c/x.1a2b.css` is correct for as long as that file can be served. **The store must
serve a file for as long as any copy of a page that links it can be used**: a page in your `renderCache`, in a CDN, in a browser's
back/forward cache, in a crawler's index. A sheet missing from the store is a 404 and an unstyled component.

What the engine does for you:

- Every render that uses a sheet marks it recently used, and a `renderCache` hit does too (and puts it back if it had been evicted: the cached
  page keeps the sheet's css). The cache holds at most `max` entries, so with the default `max: 5000` the store holds every sheet an app
  of a few hundred components and a handful of deployments will ever produce. Distinct sheets only multiply if component CSS is generated
  per request: do not combine this option with that.
- `engine.shadowStyles.stats()` reports `{ sheets, max, evictions, written, restored, writeErrors }`. **`evictions` above zero in steady state means `max` is too small.**

What it cannot do on its own, and the options for it:

- **A restart, or a second instance behind a load balancer**, starts with an empty store, and a page cached downstream (CDN, browser) that links a sheet
  this process has not rendered yet gets a 404. Give the store a `dir`: `shadowStyleLinks: { dir: '/var/cache/app/sheets' }` writes each sheet
  once when it is first seen, serves from the directory what memory lacks, and with a shared volume covers every instance. This is the robust setting
  for a deployed app behind a cache.
- **Short-lived cached pages only** (`Cache-Control` of minutes, the default for dynamic pages): the in-memory store is enough.
- **Own it yourself**: `const store = createShadowStyleStore({ dir, max: 20000 })`, pass `shadowStyleLinks: { store }`, mount `store.middleware()`; you can warm it
  by rendering your pages at startup (`warmup` does not go through the rewrite; a request does).

The sheets are served `public, max-age=31536000, immutable`. Old deployments' sheets are not removed from `dir`; clear the directory when you deploy if size matters.

## Sheets emitted at build time

By default the store learns a sheet on the first render that uses it, and with `dir` writes it synchronously then. To have every sheet before the first request
(for a CDN, for Early Hints, for a cold instance that must not 404), emit them when you build the hydrate app:

```js
import { buildHydrate } from '@popcorn245/stencilrs/ssr';

await buildHydrate({ root, outDir: 'dist/hydrate', shadowStyles: { outDir: 'dist/sheets', modes: ['md', 'ios'] } });
// dist/sheets/sc-my-item.<hash>.css ... and dist/sheets/manifest.json
```

```js
const engine = stencilEngine({ hydrate, shadowStyleLinks: { manifest: 'dist/sheets/manifest.json' } }); // or createShadowStyleStore({ manifest })
app.use(engine.shadowStyles.base, engine.shadowStyles.middleware());
```

Build: every component tag is rendered once per mode (`modes`: values of `<html mode>`, default none) with the built app, and the shadow root styles are collected by
the same rewrite a request uses (`externalizeShadowStyles`), so the files are named `<sty-id>.<hash>.css` and hold exactly the bytes a render would link. A test
compares them with what render-time learning produces. `emitShadowStyles({ hydrate, components, outDir, modes, renderOptions, base })` does the same for an app you
already built. With `guard: true` on the store's pages, pass `guard: true` here too (`shadowStyles: { outDir, guard: true }`): a guarded sheet starts with the undo rule, so it has another hash. `manifest.json` is `{ version: 1, base, sheets: [{ tag, mode, id, file, bytes }] }`: upload `outDir` to the CDN as it is.

A store with a `manifest` reads those files once at creation, serves them from memory (never evicted), and a render whose sheet is among them does no write
and no learning: `stats().written` stays 0 and `stats().built` counts them. Sheets the build did not see (a component rendered only with some props or state,
a mode you left out) are still learned at render time as before. The hash covers the css, so a rebuild with changed styles gives new names; as above, keep old
deployments' files for as long as pages that link them live. Only the styles that a bare `<tag>` renders are collected (including those of the components it renders inside it).

## The Firefox flash and `guard`

`shadowStyleLinks: { guard: true }` (on in the default, `false` when you pass an object without it) closes the Firefox flash with standards-only CSS. Each linked root gets
`<style sty-id="x">:host{visibility:hidden}</style>` in front of its `<link>`, and the served sheet starts with `:host{visibility:inherit}`:

```html
<template shadowrootmode="open"><style sty-id="sc-ion-item">:host{visibility:hidden}</style><link rel="stylesheet" href="/c/sc-ion-item.<hash>.css" sty-id="sc-ion-item">...
```

- The content is laid out (no layout shift when it shows), only not painted, until the sheet applies. `inherit` (not `visible`) keeps a hidden ancestor hidden, the
  sheet's own `:host` rules come after the undo and win, `display: contents` hosts work (visibility is inherited, not a box property), and a rule
  in the outer document on the host (`my-el { visibility: ... }`) beats both `:host` rules, as it beats any `:host` rule: it keeps meaning what it says
  (an outer `visibility: visible` also defeats the guard, which only brings the flash back for that element).
- **Hydration**: Stencil's client does `shadowRoot.querySelector('[sty-id="x"]')` and removes that one element after adopting its own sheet. The guard
  is the first `[sty-id="x"]` of the root, so it is the element removed; the link stays (as it does without the guard). So nothing keeps hiding after
  hydration, even when the sheet has not arrived or failed (tested: the sheet answers 404, the page is still visible and styled by the adopted sheet).
- A sheet that starts with `@import` or `@charset` (the undo must come first) is linked without the guard.
- **Cost**, list-50 (151 roots, `minUses: 3`, measured with the Ionic hydrate build): 110,679 -> 120,279 bytes raw (+9,600, about 60 B per root), gzip 8,624 -> 8,662 (+38 B);
  the 3 sheets grow by 25 bytes together (18,237 -> 18,312). The inline page is 1,014,929 raw / 20,034 gzip.
- Not done: keeping the first use of each sheet inline. It costs the sheet once more in the page (list-50: up to the size of the largest sheets) and is not needed once the guard holds.
- **Risk**: if the sheet never loads *and* the client never hydrates that element (JS off, an element that is never defined), the host stays hidden. Without the guard it
  would be shown unstyled. For a page that must work without JS or with a flaky sheet host, leave the guard off, or the whole option.
- Proof: `test/browser-probe.test.js` has a `guarded` variant (sheet delayed 800 ms; 0 unstyled frames *painted*: a frame counts only if the box is visible) and
  `test/shadow-style-links-hydrate.test.js` hydrates guarded pages (sheet served, and sheet 404). Chromium was run locally (the sandbox could not download Firefox or WebKit);
  Firefox and WebKit run in CI (`browsers` job).

**Safe as a default?** Yes, with the guard, and only once the sheets are mounted: the Firefox/WebKit probe stays in CI (`browsers` job), the no-JS/failed-sheet case trades a flash for an invisible element (accepted), and an app that never mounted the middleware is left inline rather than given links that 404.

## Preload header

```js
const engine = stencilEngine({ hydrate, shadowStyleLinks: { preload: 'header' } });
app.use(engine.shadowStyleHeaders());           // before the routes
app.use(engine.shadowStyles.base, engine.shadowStyles.middleware());
```

A `res.render` of a page that links sheets then sends `Link: </c/x.<hash>.css>; rel=preload; as=style, ...` (at most 16 sheets). The engine cannot see
`res`, so it leaves the list in `res.locals` and the middleware adds the header when the page is sent; a response that bypasses `res.send` gets none.

## Early hints

```js
const engine = stencilEngine({ hydrate, shadowStyleLinks: true, islands: { client: { manifest } }, earlyHints: true });
app.use(engine.earlyHints());                   // before the routes
```

Opt-in. The middleware remembers, per view name, the links the last `res.render` of it produced: the shared sheets (`rel=preload; as=style`) and, with
`islands.client`, the modules boot loads at once and their chunks (`rel=modulepreload`). The next `res.render` of that view first calls
`res.writeEarlyHints({ link })`: a `103 Early Hints` goes out while the page renders, and the browser starts fetching. The first render of a view
sends none, and a view whose last render linked nothing forgets its list. Nothing is sent when `res.writeEarlyHints` is missing (Node before 18.11) or headers are
already sent. At most 16 links per view, 1000 views. Not for `engine.stream()`. It is independent of `preload: 'header'`, which puts the same sheets on the final response.

A view that links different things per request (islands chosen by a local) should say so: `engine.earlyHints({ key: (req, view) => `${view}:${req.query.tab}` })`
(`null` skips the view). A hint that turns out wrong costs a wasted preload, never a broken page.

The gain is the render time: the browser gets the links when the request is handled instead of when the page is. `test/early-hints.test.js` renders with an
artificial 50 ms and sees the 103 at about 1-3 ms and the 200 at about 55 ms, on loopback. Over a real network the head start is the render time on top of the
round trip the browser would otherwise wait for before discovering the sheets. Browsers act on a 103 where they support it, and a client or proxy that ignores 1xx responses drops the hint harmlessly.

## Hydration

Stencil's client finds the server's style by `sty-id` (`shadowRoot.querySelector('[sty-id="x"]')`), adopts its own constructable sheet and
removes the element. The link keeps `sty-id`, so hydration is unchanged: the tests hydrate linked pages in Chromium (whole page, cached, islands, and
streamed in order and out of order), with every server node adopted, no errors, and the click handlers working. The client does not remove the server's
`<link>` any sooner than it removes today's `<style>` (it stays in the root; same as inline).

## Caveats

- **Content Security Policy.** `style-src` must allow the origin the sheets are served from (`'self'` when `base` is on your origin). Inline `<style>`
  needs `'unsafe-inline'` or a nonce; links do not, so enabling this can let you tighten the policy for the shadow styles.
- **Firefox flashes unstyled content; Chromium and WebKit do not** ([CI run](https://github.com/popcorn245/StencilRS/actions/runs/47453201014), `test/browser-probe.test.js`, Playwright 1.64.1, sheet served 800 ms late).
  The linked-sheet hydrate tests (`test/shadow-style-links-hydrate.test.js`) pass in Chromium, Firefox and WebKit: styled before any script, same hydrated DOM, one request.
  The probe samples every animation frame during load for a shadow `.box`'s computed border (it is 1px only once the sheet applies), and screenshots the shadow hosts' region at about 300 ms:

  | engine | shared `<link>` | inline `<style>` | what the probe saw with the link |
  |---|---|---|---|
  | Chromium | no flash | no flash | 0 unstyled frames; the region is blank at 300 ms (content held back) |
  | WebKit | no flash | no flash | 0 unstyled frames; the screenshot waited about 0.83 s for the first paint, then showed the styled page |
  | Firefox | **flash** | no flash | 51 of 69 frames rendered with the shadow content unstyled, the first at 13 ms; the content is laid out and drawn before the sheet arrives |

  So a link in a shadow root in `<body>` does not block rendering in Firefox, as the HTML Standard predicts. The Firefox evidence is rendered frames with unstyled computed style (a screenshot
  there also waited for the sheet, so it could not show pixels); it is the same signal the other engines gave 0 frames on. `guard: true` (hidden-until-styled, [below](#the-firefox-flash-and-guard)) removes it. Without the guard, do not make linking a default; opting in is fine where Firefox users can see a brief flash, or for content below the fold.
- The sheets are one request each (h2/h3 make that cheap; HTTP/1.1 makes 30 of them expensive).
- The Stencil client keeps the sheet twice in memory after hydration (the link's and the adopted one), as it does with the inline style.
- `dir` writes synchronously, once per distinct sheet, on the render that first sees it.

## Outside Express

```js
import { createShadowStyleStore, externalizeShadowStyles } from '@popcorn245/stencilrs/ssr';

const store = createShadowStyleStore({ base: '/c/', dir: './sheets' });
const { html, files, sheets } = externalizeShadowStyles(result.html, store, { minUses: 3, preload: false });
```

`seen` (a `Map` you keep across the pieces of one page) counts uses across pieces, which is what the streaming responder does.
