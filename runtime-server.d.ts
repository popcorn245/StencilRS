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
     * Opt-in, off by default: a resumable page writes each host's `s-rs` bare and the state script as an array by host
     * id, instead of numbering every host and keying the state. The client numbers the hosts in document order itself.
     * 500-card page: 15.9 to 13.0 KB gzip (-19%). Needs the whole page to be one render, in document order (not for
     * fragments the client sees out of order, or pages that are split and stitched). See docs/spike-html-weight.md.
     *
     * `true` also leaves out the marks of a regular list's entries after the first (a list whose entries are each one element, with
     * claim numbers that are arithmetic; the client computes them when the list changes): 13.0 to about 8 KB gzip on the 500-card page.
     * `'ids'` is the ids and the state only. A list that is not regular keeps all its marks.
     */
    compactIds?: boolean | 'ids';
    /** `renderer: 'string'`: called with the reason, for each page rendered by the happy-dom renderer instead. */
    onFallback?: (reason: string, html: string) => void;
  },
): Promise<
  ((html: string, options?: { resumable?: boolean; /** Per render, see `lazyDefine` above. */ lazyDefine?: 'wake' | 'idle' | null | false; /** Per render, see `compactIds` above. */ compactIds?: boolean | 'ids'; /** A CSP nonce (base64 or base64url only, else a TypeError) for the inline event-queue script of a resumable render. The `rs/state` data block carries none (not executed, so CSP does not apply). Per render: fresh per response. */ nonce?: string }) => Promise<string>) & {
    /** `renderer: 'string'`: how many pages fell back to the happy-dom renderer, and why the last one did. */
    fallbacks?: number;
    lastFallback?: string | null;
  }
>;
