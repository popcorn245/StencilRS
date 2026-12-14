/**
 * Server rendering for the stencilrs runtime. `load` imports the components compiled for the runtime, and is called
 * with the renderer it is for: `'dom'` for the bundle built for the happy-dom renderer, `'string'` for the bundle built
 * for the DOM-free one (`stringRenderer: true` in the Vite plugin writes it to `<outDir>/string/`). It can also be the
 * URL (or path) of the SSR build's entry module: the string variant is then `string/<same name>` next to it.
 *
 * `renderer: 'dom'` (default) installs a happy-dom window's globals, runs `load`, and returns a function that renders
 * an HTML fragment to a string: declarative shadow DOM, inlined styles, and the marks the client runtime uses to hydrate.
 *
 * `renderer: 'string'` renders without a DOM, 30 to 40 times faster, and gives the same string (byte for byte). A page
 * that uses what the string renderer cannot reproduce (light-DOM slots, async hooks, signals, DOM access in a hook...,
 * docs/runtime.md) is rendered by the happy-dom renderer, whose globals exist only while it renders.
 */
export declare function createRenderer(
  load: ((context: { renderer: 'dom' | 'string' }) => Promise<unknown>) | URL | string,
  options?: {
    /** Default `'dom'`. */
    renderer?: 'dom' | 'string';
    url?: string;
    settleRounds?: number;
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
     *   (a fragment, an island, a part to stitch into another page). The renderer cannot see how the page is sent: a document
     *   that is streamed out of order or stitched after the render needs `compactIds: 'lists'`. 500-card page: 15.9 to 6.9 KB gzip.
     * - `'lists'`: a regular list (two or more entries, each one element of the same host, claim numbers that are
     *   arithmetic) keeps the marks of its first entry only, and the list mark carries the count; the client writes the rest back
     *   when the list changes. Any other list keeps every mark. 500-card page: 15.9 to 10.1 KB gzip (-37%).
     * - `false`: every mark of every list.
     * - `'ids'`: each host's `s-rs` is written bare and the state script is an array by host id; the client numbers the hosts
     *   in document order itself. Needs the whole page to be one render, in document order. 15.9 to 13.0 KB gzip.
     * - `true`: `'ids'` and `'lists'` together: 6.9 KB gzip.
     *
     * A host whose ids are of the other kind than its page's (a bare page that gets a fragment rendered with `'lists'`, or the
     * reverse) takes no state from the page; it hydrates over its markup and renders again if that does not match.
     * See docs/spike-html-weight.md.
     */
    compactIds?: boolean | 'ids' | 'lists' | 'auto';
    /**
     * The URL of the client build's hydration chunk (`hydrateChunkHref`; only a build with the Vite plugin's `lazyHydration: true` has one): a page with server-rendered components starts with
     * `<link rel="modulepreload" href="...">` for it, so the browser fetches it with the runtime instead of after it. Without it the
     * chunk still loads, one round trip later. A fragment with no components writes no link. Also a per-render option. See docs/runtime.md, "Hydration chunk".
     */
    hydrateChunk?: string | null | false;
    /** `renderer: 'string'`: the string renderer's single pass (default `true`; `false`, or `STENCILRS_SINGLE_PASS=0`, turns it off). See runtime-string.d.ts and docs/runtime.md, "Single-pass rendering". */
    singlePass?: boolean;
    /** `renderer: 'string'`: called with the reason, for each page rendered by the happy-dom renderer instead. */
    onFallback?: (reason: string, html: string) => void;
  },
): Promise<
  ((html: string, options?: { resumable?: boolean; /** Per render, see `lazyDefine` above. */ lazyDefine?: 'wake' | 'idle' | null | false; /** Per render, see `compactIds` above. */ compactIds?: boolean | 'ids' | 'lists' | 'auto'; /** A CSP nonce (base64 or base64url only, else a TypeError) for the inline event-queue script of a resumable render. The `rs/state` data block carries none (not executed, so CSP does not apply). Per render: fresh per response. */ nonce?: string; /** Per render, see `hydrateChunk` above. */ hydrateChunk?: string | null | false; /** Per render, see `singlePass` above. */ singlePass?: boolean }) => Promise<string>) & {
    /** `renderer: 'string'`: how many pages fell back to the happy-dom renderer, and why the last one did. */
    fallbacks?: number;
    lastFallback?: string | null;
  }
>;

/**
 * The URL of the hydration chunk of a production browser build (`runtime: 'stencilrs'`, `lazyHydration: true`), for the `hydrateChunk` option: from the
 * `stencilrs-hydrate.json` the build writes next to its output, or the `components.json` of a `hydrateClient` build (a path or the parsed
 * object), under `base` (where the output directory is served; default `/`). `null` for a build without the chunk (one made without `lazyHydration: true`, or with `runtimeFeatures: 'client'`).
 */
export declare function hydrateChunkHref(manifest: string | { file?: string; hydrate?: string }, base?: string): string | null;
