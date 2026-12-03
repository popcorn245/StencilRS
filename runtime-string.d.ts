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
   * Opt-in, deviates from the web platform: do not define (`customElements.define`) the tags whose instances all wait
   * on a resumed page until an event, a render, a method call (`componentOnReady`, `forceUpdate`, a public method) or
   * app code connecting a new element needs them. `'wake'` is the recommended mode: mobile load JS on the 500-card page
   * 23 to 11 ms, the first click +8 ms. `'idle'` defines one held-back tag per idle task: it moves the work and removes
   * none, so prefer `'wake'`. `:defined` stays false, and `whenDefined` pending, until a tag wakes; a `<style>` in the page
   * that uses `:defined` makes the server warn once (stylesheets loaded by `<link>` are not checked). Needs `resumable`.
   * See docs/runtime.md, "Lazy define".
   */
  lazyDefine?: 'wake' | 'idle' | null;
}

/**
 * Imports the server bundle (built for this runtime) and returns a function that renders an HTML fragment to a string,
 * or rejects with `Fallback`. `render.sync` is the same without waiting for the microtasks a hook left (benchmarks).
 */
export declare function createStringRenderer(
  load: () => Promise<unknown>,
  options?: StringRenderOptions & { url?: string },
): Promise<((html: string, options?: StringRenderOptions) => Promise<string>) & { sync(html: string, options?: StringRenderOptions): string }>;

/** What the compiled components import: the same surface as `@popcorn245/stencilrs/runtime`. */
export declare const Base: new () => any;
export declare const define: (...args: any[]) => void;
export declare const template: (...args: any[]) => any;
export declare const t: (...args: any[]) => any;
