// Animation frames on the real clock. Stencil schedules renders on requestAnimationFrame;
// jsdom's own implementation runs on the global setTimeout, which a spec's
// `vi.useFakeTimers()` freezes. Captured here, before any spec runs, these keep rendering
// going without moving the fake clock (vitest.config.ts leaves rAF out of `toFake`).
const realSetTimeout = globalThis.setTimeout.bind(globalThis);
const realClearTimeout = globalThis.clearTimeout.bind(globalThis);
globalThis.requestAnimationFrame = (cb: FrameRequestCallback) =>
  realSetTimeout(() => cb(performance.now()), 0) as unknown as number;
globalThis.cancelAnimationFrame = (id: number) => realClearTimeout(id as unknown as ReturnType<typeof setTimeout>);

// jsdom has no matchMedia; Editor.js (pop-editor) and theme code call it. Nothing matches.
if (typeof window.matchMedia !== 'function') {
  window.matchMedia = (query: string) =>
    ({
      matches: false,
      media: query,
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    }) as MediaQueryList;
}
