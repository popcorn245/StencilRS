# Spike: resumable HTML weight

Question (docs/spike-next-wins.md, "Still open"): the stencilrs resumable SSR HTML of the 500-card page is 3.5 to 4.7x larger gzipped than Lit,
Solid and Astro. Where do the bytes go, and which of them can go without breaking resume?

Page, scripts and method: the page of docs/bench-2026-11-27.md section 2 (`examples/starter/bench/load`: header counter, 500 `load-card`s, scoped
CSS). stencilrs output from the string renderer (`createStringRenderer`, identical to the happy-dom renderer, checked byte for byte), Lit
(element per card, and templates only), Solid and Astro from `spike/compare` (`lit-page.mjs`, `dist/solid-page.mjs`, Astro under vitest). Sizes
are gzip level 9 and brotli q11 (window 4 MB) of the body HTML; they are deterministic. Astro's page is static (no interactivity), Solid's carries
hydration keys, Lit's carries DSD and `<!--lit-part-->` markers.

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
| E | Elide the per-item marks of a regular list (`<!--^7--><!--^t8-->` between cards: the marker and the next item's start are `prev+1`) | 12,909 | 3,009 (18.9%) | estimate by deletion; built together with F, see section 4 |
| F | Elide the item hosts' `r:n="2004,2005"` (arithmetic: `-2` per item) | 12,897 | 3,021 (19.0%) | estimate by deletion; built together with E, see section 4 |
| **E+F** | **`compactIds: true`: regular lists keep the marks of their first entry only** | **6,884** | **9,034 (56.8%)** | **prototyped, section 4** |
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

## 4. Prototype E+F: regular lists (`compactIds: true`)

`compactIds: true` is now ids + regular lists; `compactIds: 'ids'` is the previous prototype (section 3: ids and state only), kept so the two can
be compared and tested apart. Same flag, both renderers (the string renderer and happy-dom's, byte-identical: `test/string-oracle.mjs` renders every
fixture page in three modes and `test/runtime-string.test.js` compares them).

What the page looks like. The 500-card list was, per card, `<!--^t8--><load-card r:n="2002,2003" ...>...</load-card><!--^9-->`; now only the
first entry has marks, and the list's mark says how many entries there are:

```
<!--^t6~2005:502*500--><load-card r:n="2004,2005" s-rs>...</load-card><!--^7--><load-card s-rs>...</load-card><load-card s-rs>...</load-card>...
```

`~<last claim>:<nodes spanned>` is the existing "keep this list as the server left it" mark (`~2005:1500` before); `*500` is new and means "entries
1..499 left out their start, their marker and the `r:n` of their element".

**When a list qualifies** (server-proven, from what was actually rendered; anything else keeps every mark, exactly as before):

* compactIds `true`, resuming on, at least two entries, and the list is already skippable (`~`: its host rendered once, every component in it resumes);
* every entry is one element: a template whose only top-level node is an element (string renderer: `Frame.cnt === 1` with a top element op; happy-dom:
  start text, one element, marker, per entry), claimed by the host the list is written in (bare numbers, no `h.n` claims of another component);
* arithmetic: with `a` the first start claim, `len` entries and `last` the list's last claim, the claims per entry are `q = (last - a + 1) / len - 2`
  (an integer, > 0), entry `i` has start `a + 2i`, marker `a + 2i + 1`, and its element's claims are the first element's minus `q * i`
  (entries are built last to first). The server checks every entry against that formula, in both renderers, from their own data (frames; nodes), and
  the two must agree (that is what the oracle test checks);
* what stays: the marks inside an entry (text holes, nested lists, `r:e`, the inner marks of other hosts) are untouched, so entries with text holes
  (`<li>{name}...</li>`), nested lists and nested components qualify; their marks are just not derived. Entries of different claim counts (a conditional
  that renders another shape, a hole that is sometimes empty), several top-level nodes, text or null entries, one entry or none do not qualify.

**Client** (`runtime.js`, `expandList`, +200 B gzip on the bundle: 9,052 to 9,255). Nothing changes while the list stays as the server left it (the
common case: a card wakes, the parent re-renders with equal items, the list is skipped by its `~` mark and `*500` does not matter). When the list
has to be read (its value changed, or the skip check failed), `scan` first writes the left-out marks back into the DOM (`r:n` on each element, a
`^t<a+2i>` comment before it and a `^<a+2i+1>` comment after it: the first entry's `r:n` and the list's `last` and `*len` give them), then reads them as
always. So the resume code after that point is the one that was already tested: the adoption (`claim`) sees the same DOM the server would have sent.
If the entries are not what the mark says (fewer elements, a text node), `expandList` gives up and the claims fail as they do for any mismatch
(the host renders again from scratch; nothing new throws).

### Bytes (500-card page, body HTML; gzip level 9, brotli q11 window 4 MB; deterministic)

| | Raw B | Gzip B | Brotli B | Gzip vs default |
|---|---:|---:|---:|---:|
| default | 178,447 | 15,918 | 6,751 | 1.00 |
| `compactIds: 'ids'` (section 3) | 172,659 | 12,950 | 6,058 | 0.81 |
| **`compactIds: true` (ids + lists)** | **153,289** | **6,884** | **3,567** | **0.43** |

The estimate by deletion was 12,897 minus another 3.0 KB (E and F overlap little): 6.1 KB measured against the 5 to 6 KB estimated. Against the others
(numbers from section 1; Astro's page is static, Solid's and Lit's are not resumable):

| Page | Gzip B | stencilrs default / ids / lists, as multiples |
|---|---:|---|
| Lit, element per card | 4,548 | 3.50x / 2.85x / **1.51x** |
| Lit, templates only | 3,522 | 4.52x / 3.68x / **1.95x** |
| Solid `renderToString` (hydratable) | 4,633 | 3.44x / 2.80x / **1.49x** |
| Astro (static) | 3,244 | 4.91x / 3.99x / **2.12x** |

Brotli: 3,567 against 1,958 (Lit with elements) is 1.8x, from 3.4x. What is left, in order: the state (props), the per-card marks inside each card
(4 to 5 comments and `r:n` per card, which are card-scope, per host, not list-scope), and the content.

### Time

Server render (500-card page, `render.sync`, interleaved A/B, order alternating, 60 pairs, medians; the string renderer; the box also ran other work,
so read ratios):

| | A ms | B ms | Median per-pair ratio B/A |
|---|---:|---:|---:|
| string, default to ids | 2.37 | 2.25 | 0.97 |
| string, default to lists | 2.23 | 2.81 | **1.25** |
| string, ids to lists | 2.15 | 2.64 | **1.21** |
| happy-dom (12 pairs), default to lists | 84.4 | 84.0 | 1.01 |
| happy-dom (12 pairs), ids to lists | 82.3 | 93.3 | 1.05 |

So the string renderer pays about 0.4 to 0.5 ms (about +20%, 1 microsecond per entry) for the checks and the extra control markers of its numbering pass
(`number` is the largest function in the profile; merging the marker of one entry with the start of the next in one piece took 1.23 to 1.17). That is
the one measurable cost. Happy-dom's renderer is dominated by the DOM (the ratio is inside the noise). It could be cut further by deciding the
elision at emit time instead of at numbering; not done.

Client, Chromium (bundled, headless), a fresh context per load, 15 interleaved loads per variant (order rotated per round), the same JS bundle for all
three pages, gzip served, no network throttle (`bench/load/spike-client-time.mjs`); median [IQR]:

| | default | ids | lists |
|---|---:|---:|---:|
| desktop: script until interactive (ms) | 4.9 [4.8..5.6] | 5.2 [5.0..5.3] | 5.0 [5.0..5.2] |
| desktop: interactive (ms from navigation) | 16.6 [15.7..17.0] | 16.1 [15.4..17.2] | 15.4 [14.5..16.1] |
| desktop: first click on a card (ms) | 7.9 [7.7..8.0] | 7.8 [7.5..9.4] | 8.2 [7.6..11.9] |
| 4x CPU: script until interactive (ms) | 20.8 [20.1..22.0] | 22.7 [21.2..23.8] | 21.5 [20.8..22.6] |
| 4x CPU: interactive (ms) | 186.6 [174.9..187.6] | 185.6 [180.1..189.4] | 187.3 [179.2..194.1] |
| 4x CPU: first click on a card (ms) | 40.5 [38.2..43.3] | 38.7 [33.3..39.8] | 38.6 [38.1..40.3] |

No difference beyond the noise: a page whose list never changes does not read it, and the parse of 19 KB less markup is too small to show. On a slow link the 6 KB gzip fewer are about 30 ms at 1.6 Mbps (not
measured here, arithmetic).

### Verification

* `test/runtime-string.test.js`: every fixture page, in default, `'ids'` and `true`, is byte-identical between the string renderer and happy-dom
  (new pages: a regular list, an empty one, a one-entry one, entries of two shapes, lists in lists with equal and different entry sizes; the oracle
  child now exits after its stdout drains, the larger output was truncated).
* `test/runtime-ssr.test.js` (Chromium, 6 new tests): a qualifying list writes the first entry's marks only (and the length); a mixed-shape list, an empty
  one, a one-entry one, and a list without resuming keep every mark; nested lists elide where they qualify. Loaded in Chromium: the page with elided
  marks and the page with `'ids'` go through the same changes after resume (move, add, remove down to empty, refill, a second list host) and end
  with the same DOM, the same kept nodes (`window.before.indexOf`), no marks left, no errors; a click wakes only the host it reaches (its badges
  stay waiting); added entries keep all server nodes; a 300-entry list reversed keeps all 300 nodes. Lists in lists and the mixed list compare
  with the full-marks page the same way (with the marks of untouched inner lists normalised away: they are read later).
* `examples/starter/bench/load/check.mjs` passes on the default, `'ids'` and `true` pages, and `spike-check.mjs` (500 waiting; the parent woken twice
  keeps all 500 nodes; cards 1, 4, 251 and 500 wake alone, card 500 twice; names intact; no console errors) passes on all three.
* `node --test "test/**/*.test.js"`: 388 tests, 388 pass (382 before: 6 new).

### Risks

* Everything of section 3's risks applies (document order of ids; stitched or reordered pages; streaming).
* The client derives numbers from the DOM's siblings: anything that inserts, removes or reorders the top-level elements of a list before it is read
  (another script, an HTML minifier that drops comments is fine, one that reorders is not; a CDN edge that rewrites comments could drop the first
  entry's marks, which already broke the default pages) makes the derived claims wrong. The result is the existing mismatch path (the host
  renders again from scratch), not a wrong adoption: `claim` checks the tag of each node. A wrong-but-valid shuffle (two entries swapped) is not
  detected, though, and would adopt the wrong server node for the key. The default markup has the same weakness for any reorder of marks.
* The server's proof is arithmetic over claim numbers, not over templates: two different templates with the same claim counts qualify together, and that
  is correct for the client (it only needs the element, the start and the marker), but it means `elidable` and the happy-dom check must be kept in step
  (the oracle test is what keeps them so).
* `expandList` runs on the first read of the list, once, O(entries) and allocation of two comments per entry. A page that changes a 500-entry list on its
  first interaction pays that (about what parsing the marks cost in the default page).
* Only entries with one top-level element qualify. A list of text fragments, of fragments `<>...</>` or of components that render a different tag per
  entry keep today's marks: no size win there.
* String renderer: +20% render time for the check and the markers (see above).

### Not covered, and what works with the flag

* Works with the flag: both renderers, `createRenderer(load, { renderer: 'string' })` (the option is passed to both, per render too), the fallback from
  the string renderer to happy-dom on a page it cannot do (the oracle test is exactly that equality), lists in shadow roots (the fixture `x-shadowlist`
  is rendered in both and equal; the Chromium tests use light DOM lists and shadow hosts as entries).
* Not exercised: streaming (`express-stream.js`) and islands (`express-islands.js`) do not take or pass `compactIds` (grep), so they render the default pages;
  the render cache (`render-cache.js`) caches whatever its inner renderer returned, so a cached compact page is as consistent as a cached default one,
  but a page assembled from cached fragments would break the document-order assumption of the ids and, here, the claim numbering too. Firefox and WebKit
  were not run; only the Chromium bundled with Playwright. Ionic was not measured (no `node_modules`).
* A real page's lists were not surveyed: how many lists in typical Stencil apps are one element per entry (cards, rows, `<li>`s of components) is not
  known here; the bench page is the best case.

### Verdict

Ship `compactIds` (ids and lists together) **as an opt-in**: 57% less gzip (15.9 to 6.9 KB, brotli 6.8 to 3.6 KB) on a page whose weight was a 500-entry list, no
client cost that Chromium could show, +200 B in the client bundle, +20% on the string renderer's server time (about 0.4 ms here). The page falls to 1.5x Lit
and Solid (gzip), 2.1x Astro.

Not as the default yet, not even for non-streamed pages:

1. The 20% server time of the string renderer is not free and can be removed (decide at emit time), which is worth doing before a default.
2. It rests on the document-order ids of section 3 (stitched or cached fragments break it) and now also on the first entry's marks being the template for the
   rest; a wrong-but-valid shuffle by a third party would adopt the wrong node silently (the default markup has the same weakness, one comment at a time).
3. One bench page, one browser, one list shape. A default needs a survey of real pages (how often a list qualifies; whether the entries elided are
   what is heavy in them) and Firefox and WebKit runs.

What would change this: a default for `createRenderer`/`stringRenderer` when the page is one render in document order (no streaming, no fragment
cache) is a reasonable next step once the render-time cost is removed and the shuffle case has a cheap guard (for example one checksum character in the
list mark, `*500` turned into `*500.7`, that the client verifies on the entries' count and tags before it trusts the arithmetic).

## 5. What was not done and what is unverified

* E and F were built in section 4 (their estimate, 5 to 6 KB, held: 6.1 KB on top of `compactIds`). The sections below list what section 4 did not cover.
* Only the 500-card page was measured. Ionic (`examples/ionic`) has no `node_modules` in this clone, so its HTML was not measured; with shadow
  components, the `compactIds` numbering recurses into shadow roots (covered by the fixture test with shadow badges, not by a big page).
* Firefox/WebKit untested; Chromium only. Streaming pages untested. Throttled-network load time not measured (only bytes).
* Brotli sizes use a 4 MB window; a CDN's default window may be smaller, which shrinks the dedupe of the state against the content.

## 6. Default: `compactIds: 'lists'` (issue #325)

Section 4 left regular lists opt-in because of the render-time cost and the ids' document-order assumption. The two are separable: the list
elision does not use bare ids (the claim numbers stay explicit, the state stays keyed by id), so `compactIds` now has a `'lists'` value and it is
the **default** of `createRenderer`, `createStringRenderer` and the per-render option. `false` gives the previous full-marks format, `'ids'` and `true`
are as before. `'ids'` stays opt-in (document order of stitched or streamed pages).

Bytes, 500-card page (gzip level 9 / brotli q11, window 4 MB; deterministic, `bench/load/spike-lists.mjs`):

| Page | Raw B | Gzip B | Brotli B | Gzip over Lit (el.) / Lit (tpl) / Solid / Astro |
|---|---:|---:|---:|---|
| before (`false`, the old default) | 178,481 | 15,944 | 6,834 | 3.51x / 4.53x / 3.44x / 4.91x |
| **after (`'lists'`, the new default)** | 159,111 | **10,072** | **4,636** | **2.21x / 2.86x / 2.17x / 3.10x** |
| `'ids'` (opt-in) | 172,693 | 12,976 | 6,046 | 2.85x / 3.68x / 2.80x / 4.00x |
| `true` (opt-in) | 153,323 | 6,907 | 3,582 | 1.52x / 1.96x / 1.49x / 2.13x |

The excess over each competitor (gzip bytes above Lit el. 4,548, Lit tpl 3,522, Solid 4,633, Astro 3,244) went from 11.4 / 12.4 / 11.3 / 12.7 KB to
5.5 / 6.5 / 5.4 / 6.8 KB: halved on all four.

Render time. The elided marks used to be wrapped in two markers each (4 per entry); now one marker per piece indexes the text in a side array
(`RC.elv`, comment starts as bare numbers), and the pass writes the text back only for lists that are not kept as the server left them. Interleaved
A/B, `render.sync`, 300 pairs, median per-pair ratio: `'lists'` / `false` 1.05 to 1.06 (was 1.14 to 1.25 with the wrapped markers; `cpu-prof`:
2,196 ms against 2,265 ms for 600 renders, +3%). `'ids'` / `false` 1.01. The box ran other agents, so absolute ms moved between runs (2.7 to 3.7 ms).

## 7. Default: `compactIds: 'auto'` (issue #325)

Bare ids (`true`) are 6.9 KB against 10.1 KB for `'lists'` on the 500-card page, and were left opt-in because they rest on document order. The
default is now `'auto'`: the renderer picks per render, `true` when it knows it wrote the whole page and `'lists'` otherwise. Explicit `false`,
`'lists'`, `'ids'` and `true` mean what they did.

What the renderer can know. It sees one thing, the markup it is given. It resolves to `true` when that markup is a complete document: it opens
(after a BOM, whitespace and comments) with `<!doctype` or `<html` and ends with `</html>` (`compact-ids.js`). Everything else, a fragment, an island,
a body part for a shell, a cut-off document, is `'lists'`. The decision is made once per render, from the input, before either renderer runs, so the
string renderer, the happy-dom renderer and the hybrid one's fallback agree (each page is byte-identical between them for every mode). It cannot see
how the output is sent: a document that is streamed out of order or stitched after the render needs `compactIds: 'lists'`.

Per path:

| Path | Resolves to | Why |
|---|---|---|
| `render('<app/>')`, a fragment or body part (the bench page, any page inserted into a shell) | `'lists'` | a part that is stitched into another page; order is not the renderer's to promise |
| `render('<!doctype html><html>...</html>')`, one call | `true` | the whole page, in one piece, in document order. The string renderer does not take a document, so the hybrid one hands it to happy-dom (as it did before); the output is the head's and the body's content |
| `resumable: false` | no ids written | nothing to compact |
| Express engine, islands, streaming (`stencilEngine`, `express-islands.js`, `express-stream.js`) | not applicable | they render through Stencil's hydrate app, which has no `compactIds` (grep); ids are `s-id` with an `idBase` per island, unchanged |
| explicit `false`, `'lists'`, `'ids'`, `true` | as given | |

Mixing. The client already told the encodings apart per host (`s-rs` bare or `s-rs="n"`) and per page (the state is an array or an object). What it
did not do is stop a host of one kind from reading the state of a page of the other kind: a bare page that gets a fragment rendered with `'lists'`
stitched in (host `s-rs="1"`) would have read the first host's state by its number (test: the heading of the stitched card came back as the page's
first card's). `connectedCallback` now takes state from the page only when the host's kind matches the page's (`__sid` set, and the state script's
first character is `[`); a host of the other kind hydrates over its markup, takes no state, and renders again if the markup does not match. This is
safety, not support: two resumable renders in one page still have one state script, and the client reads the first.

Bytes (500-card page, gzip 9 / brotli 11, `bench/load/spike-lists.mjs`; `LAZY_DEFINE=null` for `spike-check.mjs`):

| Input | Raw B | Gzip B | Brotli B |
|---|---:|---:|---:|
| fragment, before (`'lists'`) and after (`'auto'`) | 159,111 | 10,072 | 4,636 |
| document, before (`'lists'`) | 159,111 | 10,072 | 4,636 |
| **document, after (`'auto'`)** | **153,323** | **6,907** | **3,582** |

The 500-card bench renders a fragment (`<load-app>` inserted into `index.html`), so its default stays at 10.1 KB; a caller that renders the whole
document gets 6.9 KB (1.52x Lit el., 1.96x Lit tpl, 1.49x Solid, 2.13x Astro in gzip).

Render time (`bench/load/spike-server-time.mjs 300`): `'lists'` against `'auto'` on a fragment, median per-pair ratio 0.99 (the check is a regex that
fails on the first character); string renderer 2.8 ms for both. A document is rendered by happy-dom, about 110 ms on this page, as it was.

Chromium (`check.mjs`, `spike-check.mjs`): the fragment and the document page pass, as do all variants; a page served in 12 chunks with the module script
in `<head>` (`async`) resumes for the fragment page, the document page and every explicit mode (500 cards, names, clicks, no errors). That check
did not break bare ids either: the runtime numbers on first need and the state script comes last, so it is no proof for out-of-order streams.
