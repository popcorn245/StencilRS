# Spike: resumable HTML weight

Question (docs/spike-next-wins.md, "Still open"): the stencilrs resumable SSR HTML of the 500-card page is 3.5 to 4.7x larger gzipped than Lit,
Solid and Astro. Where do the bytes go, and which of them can go without breaking resume?

Page, scripts and method: the page of docs/bench-2026-11-27.md section 2 (`examples/starter/bench/load`: header counter, 500 `load-card`s, scoped
CSS). stencilrs output from the string renderer (`createStringRenderer`, identical to the happy-dom renderer, checked byte for byte), Lit
(element per card, and templates only), Solid and Astro from `spike/compare` (`lit-page.mjs`, `dist/solid-page.mjs`, Astro under vitest). Sizes
are gzip level 9 and brotli q11 (window 4 MB) of the body HTML; they are deterministic. Astro's page is static (no interactivity), Solid's carries
hydration keys, Lit's carries DSD and `<!--lit-part-->` markers.

**Status:** the `compactIds` prototype described below is not in the tree yet (decision 2026-12-05): it waits for the list-marks
spike so the two ship together. The code is kept as a patch (commit 2d4116c, also on the `spike/compact-ids` branch).

## 1. Baseline

| Page | Raw B | Gzip B | Brotli B | Gzip vs stencilrs |
|---|---:|---:|---:|---:|
| **stencilrs (default)** | 178,447 | **15,918** | 6,751 | 1.0 |
| Lit, element per card | 213,760 | 4,548 | 1,958 | 3.5x smaller |
| Lit, templates only | 133,136 | 3,522 | 1,994 | 4.5x smaller |
| Solid `renderToString` (hydratable) | 80,421 | 4,633 | 2,314 | 3.4x smaller |
| Astro (static) | 63,012 | 3,244 | 1,829 | 4.9x smaller |

Breakdown of the stencilrs page by removing one category after the other and re-gzipping (so the gzip column is the marginal gain of each, in this
order; shares add up to 100%):

| Category | Raw B | Gzip B | Share of gzip |
|---|---:|---:|---:|
| Serialized state (`<script type="rs/state">`: `{"2":{"name":..,"price":..},...}`) | 23,251 | 4,773 | 30.0% |
| Hydration comments (`<!--^t6-->` text starts, `<!--^2-->` hole/list markers) | 44,455 | 3,126 | 19.6% |
| `r:n="..."` attributes (claim numbers) | 16,016 | 2,887 | 18.1% |
| `s-rs="<id>"` attributes (host ids) | 5,403 | 1,491 | 9.4% |
| Event catcher script | 246 | 244 | 1.5% |
| `class="sc-load-card-h hydrated"` on hosts | 11,522 | 144 | 0.9% |
| `r:e="click"` | 6,012 | 2 | 0% (repeats) |
| **Content** (tags, static attributes, text) | 71,542 | **3,251** | 20.4% |
| Styles | 0 | 0 | scoped CSS ships in JS here (the page has no `<style>`) |

Findings:

* The content is as small as Astro's (3,251 against 3,244 gzip). Everything above it is overhead: 12.7 KB of 15.9 KB gzip (80%).
* Per card (500 cards): state 9.5 B gzip, comments 6.3 B, `r:n` 5.8 B, `s-rs` 3.0 B, content 6.5 B. The state is the largest single item, and the
  names in it repeat the h3 text 150 KB earlier: gzip's 32 KB window cannot link them (brotli, with a 4 MB window, can: its whole state costs
  about 1.6 KB, and the page is 6.7 KB against Lit 2.0 KB, 3.4x instead of 3.5x).
* What is left of the ratio is mostly numbers: ids and claim numbers are sequential (`2004,2005`, `2002,2003`, ..., `s-rs="17"`) so they
  compress poorly. Keys such as `"name"` and `"price"` and the repeated `class`/`r:e` text cost almost nothing under gzip.
* Real component props (the name and the price) are needed in the state, since the parent that passed them does not run on load. They cannot be
  dropped; only their framing can.

## 2. Candidates

Estimated by rewriting the rendered string (not implemented) or measured with a prototype. Gzip level 9, 500-card page; baseline 15,918.

| # | Idea | Gzip B after | Saved | Status |
|---|---|---:|---:|---|
| A | State ids as deltas, values unchanged (`[[1,1,1...],[{..}]]`) | 14,349 | 1,569 (9.9%) | estimate, superseded by D |
| B | State without keys (`{"2":["Pretty..",1]}`), per-tag schema | 15,626 | 292 (1.8%) | estimate; drop (needs a schema per tag for little) |
| C | State chunked every 50 cards, next to its cards (to fit gzip's window) | 15,519 | 399 (2.5%) | estimate; drop (brotli does it already, script per chunk) |
| **D** | **`compactIds`: bare `s-rs`, ids by document order, state as an array by id** | **12,950** | **2,968 (18.6%)** | **prototyped, measured below** |
| E | Elide the per-item marks of a regular list (`<!--^7--><!--^t8-->` between cards: the marker and the next item's start are `prev+1`) | 12,909 | 3,009 (18.9%) | estimate (deleting them), not built |
| F | Elide the item hosts' `r:n="2004,2005"` (arithmetic: `-2` per item) | 12,897 | 3,021 (19.0%) | estimate (deleting them), not built |
| G | Drop every text-start `<!--^tN-->` | 14,434 | 1,484 (9.3%) | estimate (deleting them); would need the client to find the text by structure |
| H | Drop every end marker `<!--^N-->` | 14,414 | 1,504 (9.4%) | estimate; the client needs those comments as the parts' anchors |
| I | Drop `<!--^0-->` (instance end) | 15,858 | 60 | not worth it |
| J | Drop `r:e` | 15,855 | 63 | not worth it |

E and F are the large ones left and they overlap (together about 5 to 6 KB, 35%, as list item claim numbers are `2i`-arithmetic): the keyed-list
scan (`setList` and `scan`) would have to derive the numbers from the list's mark (`~last:count`, plus a start and a stride) and from one fully
marked item, and the server would have to prove that every item has the same shape. That is the next spike; it is a client scan change, so it was not
attempted in the box. G and H are not safe by deletion: the numbers say what a mark is worth, not that it can go.

## 3. Prototype D: `compactIds` (opt-in)

What changes (`createRenderer(load, { compactIds: true })`, `createStringRenderer(load, { compactIds: true })`, or per render
`render(html, { compactIds: true })`; both renderers, `.d.ts` documented):

* The server writes a host's attribute as ` s-rs` instead of ` s-rs="17"`. Ids were already the position of the host in the markup, i.e. document
  order with a host's shadow tree before its light children.
* The state script is an array by id (`[0,0,{"heading":"List"},0,{...}]`, index 0 and hosts without state are `0`) instead of an object. The client
  reads `pageState[id]`, which works for both, so the state reader is unchanged.
* The client (`runtime.js`, `sidOf`) reads `s-rs` through one function. A bare attribute means "number me": one `querySelectorAll('[s-rs]')` over the
  document, recursing into each host's shadow root right after the host (so the order is the server's), gives every host its id the first time one
  is needed, kept on the element (`__sid`, as `s-rs` is removed once a host hydrates). Explicit ids (every page rendered without the option) go
  through the same function unchanged. No new markup, no change to the claim numbers or `r:n`, so the scan and the lists are untouched.

Output and bytes (same page, gzip level 9 / brotli q11):

| | Raw B | Gzip B | Brotli B |
|---|---:|---:|---:|
| default | 178,447 | 15,918 | 6,751 |
| `compactIds` | 172,659 (-3.2%) | **12,950 (-18.6%)** | 6,058 (-10.3%) |

After the change the page is 2.85x Lit-with-elements gzip (was 3.50x), 3.68x the Lit templates (was 4.52x), 2.8x
Solid and 4.0x Astro (was 4.9x). The remaining breakdown: state 3,210 (the props), comments 3,186, `r:n` 2,917, content 3,251, the rest 400.

Server render time (500-card page; interleaved A/B in one process, order alternating, medians; the box ran another agent, so read ratios; 3
repeats of 60 pairs for the string renderer, 12 pairs for happy-dom):

| Renderer | default ms | `compactIds` ms | Median per-pair ratio |
|---|---:|---:|---:|
| string, run 1 / 2 / 3 | 2.09 / 2.28 / 2.36 | 2.04 / 2.26 / 2.38 | 0.96 / 0.99 / 1.02 |
| happy-dom | 103.7 | 101.0 | 1.03 (ratio of medians 0.98) |

No measurable difference (the pass does the same work, it prints less).

Client, Chromium (system Chrome, headless), fresh context per load, 15 interleaved loads each, medians; same JS bundle for both pages (`loadJs`
9.0 KB gzip). Desktop and 4x CPU slowdown (no network throttle):

| | default | `compactIds` |
|---|---:|---:|
| desktop: main-thread script before interactive | 5.2 ms | 6.5 ms (+1.3, IQR 4.8..5.6 against 5.5..7.2) |
| desktop: interactive (inline catcher `rsinit`, ms from navigation) | 20.6 | 21.8 |
| desktop: first click on a card (wake + handler) | 9.0 | 8.5 |
| 4x CPU: script | 22.4 | 22.6 |
| 4x CPU: interactive | 205.8 | 196.8 (inside the noise, IQR 193..210 / 185..213) |
| 4x CPU: first click | 43.0 | 39.1 |

So the cost is about 1 ms of script on desktop (the one pass that numbers 501 hosts and sets `__sid` on each), and not distinguishable from noise at
4x. A smaller HTML would shorten the transfer on a slow link (3 KB gzip is about 15 ms at 1.6 Mbps), which these runs did not throttle, so that
gain is not in the table. The client bundle of the page grew by 75 B gzip (8,959 to 9,034 B, +0.8%; `sidOf`/`sidWalk`).

Verification:

* `test/runtime-ssr.test.js`: a server test (same page as default after normalising ids and state; ids are 1..n in document order; the array
  equals the object by index) and a Chromium test on a page with a light-DOM list, shadow-DOM badges and a keyed list: every component waits,
  state is read before any render (`heading === 'Other'`), a click wakes only the card it reaches, a property change keeps the server's list
  nodes, no page errors.
* `test/runtime-string.test.js`: every fixture page of the string renderer with `compactIds` is byte-identical to the happy-dom renderer with
  `compactIds` (counter fixtures compared with digits blanked, since the oracle runs them in a different process state), and is the default output
  with only the ids and the state changed.
* The 500-card bench page, rendered by both renderers (identical output), loaded in Chromium with a script that goes beyond
  `examples/starter/bench/load/check.mjs`: 500 cards waiting, all 500 server nodes kept after waking the parent twice and clicking cards 1, 4, 251
  and 500 (card 500 twice: `♥ 2`), the card's name intact after its wake (so its state came from the right slot of the array), no console
  errors or warnings. Same result as the default page. `check.mjs` itself passes on both.

Risks:

* Ids are derived from document order. The server's order is the markup order, which is the document order for one rendered page, so it holds for
  `createRenderer`, the string renderer and their fallback; it does not hold when someone stitches several rendered pages (each starts at 1 and the
  state script is one per page) or reorders the HTML after rendering (a fragment cache that moves a host). The default stays explicit ids for that
  reason. Islands, `render-cache` and the express middlewares do not pass the option through; nothing in them reads `s-rs` (grep).
* The client numbers the document the first time a host connects. If the runtime runs while the page is still arriving (a non-module script in the
  head, streaming HTML), later hosts get the following numbers (`sidWalk` continues), which is right only while the document grows at its end.
  A module script (deferred) or a script at the end of the body is not affected. Not tested with a streamed page.
* A client that wakes a host that is not in the document (a detached clone with a bare `s-rs`) gets no id and renders from scratch; a walk per such
  element (O(n) each); none of the code paths create one.
* Third-party code reading `s-rs` as a number (none in this repo) breaks on pages with the option.
* The page's `.d.ts` option is per render too, so mixing compact and default pages in one process is fine (checked by the tests).

Verdict: **opt-in** (`compactIds`). A clean, mechanical 19% gzip on this page (3 KB of the 12.7 KB overhead) for about 1 ms of client script on
desktop. It is not default because of the document-order assumption (stitching, streaming), not because of measured cost. Not made the default of
`stringRenderer` either, since a page's markup could be post-processed by users.

## 4. What was not done and what is unverified

* E and F (regular list marks) are estimates by deletion only; E+F together are worth about 35% on a list-heavy page and are the next candidate.
* Only the 500-card page was measured. Ionic (`examples/ionic`) has no `node_modules` in this clone, so its HTML was not measured; with shadow
  components, the `compactIds` numbering recurses into shadow roots (covered by the fixture test with shadow badges, not by a big page).
* Firefox/WebKit untested; Chromium only. Streaming pages untested. Throttled-network load time not measured (only bytes).
* Brotli sizes use a 4 MB window; a CDN's default window may be smaller, which shrinks the dedupe of the state against the content.
