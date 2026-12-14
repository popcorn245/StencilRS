/**
 * The DOM-free server runtime (runtime-string.js). A server bundle built with `stencilrs({ runtime: 'stencilrs',
 * stringRenderer: true })` imports it in place of the runtime; `createRenderer(load, { renderer: 'string' })`
 * (`@popcorn245/stencilrs/runtime/server`) drives it, and renders a page that uses what it cannot reproduce with the
 * happy-dom renderer instead. You rarely import this module yourself.
 */

/** Thrown for a page this renderer cannot write byte-for-byte as the happy-dom renderer does (`message` says why). */
export declare class Fallback extends Error {
  readonly name: 'Fallback';
}

export interface StringRenderOptions {
  /** Write each component's state so components resume without rendering on load (default true). */
  resumable?: boolean;
  /**
   * Default `'wake'`: do not define (`customElements.define`) the tags whose instances all wait on a resumed page until an
     * event, a render, a method call (`componentOnReady`, `forceUpdate`, a public method) or app code connecting a new element
     * needs them. Deviates from the web platform: mobile load JS on the 500-card page 23 to 11 ms, the first click +8 ms.
     * `'idle'` defines one held-back tag per idle task: it moves the work and removes none, so prefer `'wake'`. `null` (or
     * `false`) turns it off: every tag is defined on load, as before 'wake' became the default. While a tag is held back
     * `:defined` is false and `whenDefined` stays pending; a `<style>` in the page that uses `:defined` makes the server warn once
     * (stylesheets loaded by `<link>` are not checked). Only affects resumable renders (`resumable: false` writes no `ld`).
     * Applies to this runtime's renderers only, not to Stencil's hydrate app. See docs/runtime.md, "Lazy define".
   */
  lazyDefine?: 'wake' | 'idle' | null | false;
  /**
   * Which marks and ids of a resumable page are left out. Default `'auto'`.
   *
   * - `'auto'` (the default): `true` when the markup passed to the render is a complete document (it opens with a doctype or
   *   `<html>` and ends with `</html>`, so the renderer wrote the whole page in one call), `'lists'` for anything else
   *   (a fragment, an island, a part to stitch into another page). A document streamed out of order or stitched after the
   *   render needs `compactIds: 'lists'`. 500-card page: 15.9 to 6.9 KB gzip.
   * - `'lists'`: a regular list (two or more entries, each one element of the same host, claim numbers that are
   *   arithmetic) keeps the marks of its first entry only, and the list mark carries the count. 15.9 to 10.1 KB gzip (-37%).
   * - `false`: every mark of every list.
   * - `'ids'`: each host's `s-rs` is written bare and the state script is an array by host id; the client numbers the hosts
   *   in document order itself. Needs the whole page to be one render, in document order. 15.9 to 13.0 KB gzip.
   * - `true`: `'ids'` and `'lists'` together: 6.9 KB gzip.
   *
   * See docs/spike-html-weight.md.
   */
  compactIds?: boolean | 'ids' | 'lists' | 'auto';
  /**
   * The URL of the client build's hydration chunk (`hydrateChunkHref`; only a build with the Vite plugin's `lazyHydration: true` has one): a page with server-rendered components starts with
   * `<link rel="modulepreload" href="...">` for it, so the browser fetches it with the runtime instead of after it. Without it the
   * chunk still loads, one round trip later. A fragment with no components writes no link. Also a per-render option. See docs/runtime.md, "Hydration chunk".
   */
  hydrateChunk?: string | null | false;
  /**
   * Default `true` (`false`, or the `STENCILRS_SINGLE_PASS=0` environment variable, turns it off): render a page in one pass over its component tree. Components the build compiled
   * to a `static __ssr` function (see the Vite plugin's `stringRenderer`) are written straight to the string, with no instance. The first render of a page is the general
   * renderer's; the single pass takes the page from the second render on, and only if that first render met nothing it does not model. The HTML is the general renderer's,
   * byte for byte. If a later render of the page meets such a thing after all (a value of another type, say), the general renderer renders it again from the start, so a
   * `render()` with side effects can run twice that once, and the component is not tried in a single pass again. Also a per-render option. See docs/runtime.md, "Single-pass rendering".
   */
  singlePass?: boolean;
}

/** Per-render only options of a resumable page. */
export interface StringRenderCallOptions extends StringRenderOptions {
  /**
   * A CSP nonce for the inline event-queue `<script>` (base64 or base64url characters only; anything else throws a TypeError). It must be fresh per response, so it is a per-render option.
   * The `<script type="rs/state">` data block carries none: a non-JavaScript block is not executed, so CSP does not apply to it. Without a nonce the output is unchanged. Ignored when `resumable` is false.
   */
  nonce?: string;
}

/** What a `<Dynamic>` of a @Page is to a renderer (page.js): its props and children, as the page's `render()` made them. */
export interface DynamicMarker {
  $d: 1;
  p: Record<string, any>;
  c: any[];
}

/** What `render.part` writes: the markup of a part rendered with no component around it, and what the page's state script is made of. */
export interface RenderedPart {
  /** Markup with no wrapper: the components in it are hosts with explicit ids (`idBase`, `idBase + 1`, ...). */
  html: string;
  /** The `<style sty-id>` of the scoped components in it (they would be at the start of a whole page). */
  styles: string;
  /** The state of those components, by their explicit ids. */
  state: Record<string, unknown> | null;
  /** The delegated event types its components listen to (`e` of the state script). */
  types: string[];
  /** The tags it has instances of, and those of them that hydrate on load (the rest are `lt`). */
  seen: string[];
  eager: string[];
  /** How many hosts it has: its ids are `idBase` to `idBase + hosts - 1`. */
  hosts: number;
}

/** What `render.page` writes: the shell of a page, in pieces. */
export interface RenderedShell {
  /** The `<style sty-id>` blocks and the hydration chunk's preload, for the head. */
  head: string;
  /** The markup around the holes: one more than `order`. */
  segments: string[];
  /** The index (in `holes`) of the hole that goes between `segments[i]` and `segments[i + 1]`. */
  order: number[];
  holes: DynamicMarker[];
  /** The shell's state with bare ids: an array by host number (`0` for none). */
  state: unknown[] | null;
  types: string[];
  seen: string[];
  eager: string[];
  hosts: number;
}

export type StringRenderer = ((html: string, options?: StringRenderCallOptions) => Promise<string>) & {
  sync(html: string, options?: StringRenderCallOptions): string;
  /** The shell of a @Page: `<tag>` rendered with `props` set as properties, each `<Dynamic>` recorded instead of rendered. */
  page(tag: string, props: Record<string, unknown>, options?: StringRenderCallOptions): Promise<RenderedShell>;
  /** The `@Page` components of the bundle, by tag, with the options they were given. */
  styleOf(tag: string): string;
  pages(): { tag: string; cls: any; options: any }[];
  /** The `<Dynamic>` markers of the page in the order `page` meets them, from `render()` of an instance with `props`, without writing anything. */
  holes(tag: string, props: Record<string, unknown>): DynamicMarker[];
  /** What a hole's body returned, rendered with no component around it (`idBase`: the explicit id of its first host). */
  part(value: unknown, options: { idBase: number; resumable?: boolean }): RenderedPart;
};

/**
 * Imports the server bundle (built for this runtime) and returns a function that renders an HTML fragment to a string,
 * or rejects with `Fallback`. `render.sync` is the same without waiting for the microtasks a hook left (benchmarks).
 * `render.page`, `render.holes` and `render.part` are what `@Page` pages are made of (docs/pages.md).
 */
export declare function createStringRenderer(load: () => Promise<unknown>, options?: StringRenderOptions & { url?: string }): Promise<StringRenderer>;

/** What the compiled components import: the same surface as `@popcorn245/stencilrs/runtime`. */
export declare const Base: new () => any;
export declare const define: (...args: any[]) => void;
export declare const template: (...args: any[]) => any;
export declare const t: (...args: any[]) => any;
