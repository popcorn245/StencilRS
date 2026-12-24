// The loader of `lazy: 'auto'` builds (docs/vite-plugin.md, "Page-aware chunks"): lazy-client.js, with what the chunk plan adds to the manifest. A module of
// its own, so that the loader of a plain `lazy` build is left as it is. Tags that share a chunk have the same file in `t`, and two more keys may be there:
//
//   k: ["ion-app", ...]                  the core tags, loaded at boot in the first wave
//   h: { "feed-page": ["ion-toast"] }    tags a page can render but does not at first: fetched (not run) when the browser is idle after the page is defined
//   { x: "all.js" }                      most of the library is in use: one chunk with every component, no loader
//
// And what a @Page shell writes on its elements (docs/pages.md, "Static parts"): `s-static` asks for nothing, `s-load="idle" | "visible"` asks later.
import { boot, setGate } from './lazy-client.js';

const urlOf = (file) => new URL(file, import.meta.url).href;
const idle = (fn) => (globalThis.requestIdleCallback ? requestIdleCallback(fn, { timeout: 2000 }) : setTimeout(fn, 100));

// One chunk: its components are defined by tag, the order of the loader's first wave, and nothing else is patched.
// Once: a page with two module scripts boots twice, and a second holding of `define` would swallow the first one's.
let loading;
const bundle = (file) => (loading ??= load(file));
const load = (file) => {
  const registry = customElements;
  const define = registry.define;
  const held = [];
  const hold = (...args) => held.push(args);
  registry.define = hold;
  return import(/* @vite-ignore */ urlOf(file)).finally(() => {
    if (registry.define === hold) registry.define = define;
    for (const args of held.sort((a, b) => (a[0] < b[0] ? -1 : 1))) registry.get(args[0]) || registry.define(...args);
  });
};

export const bootAuto = (manifest) => {
  if (manifest.x) return bundle(manifest.x);
  if (globalThis.$rsLazy) return globalThis.$rsLazy;
  const { t: tags, k: core = [], h: hidden = {}, w: warm = {} } = manifest;
  // Taken before the loader makes `whenDefined` a request for the tag.
  const whenDefined = customElements.whenDefined.bind(customElements);
  const later = new Set();
  let visible;
  setGate({
    el: (el) => {
      if (el.hasAttribute('s-static')) return true;
      const when = el.getAttribute('s-load');
      if (!when || !tags[el.localName]) return false;
      later.add(el.localName);
      const ask = (node) => globalThis.$rsLazy(node.localName);
      if (when === 'idle' || !globalThis.IntersectionObserver) idle(() => ask(el));
      else {
        visible ??= new IntersectionObserver((entries) => {
          for (const e of entries) if (e.isIntersecting) (visible.unobserve(e.target), ask(e.target));
        });
        visible.observe(el);
      }
      return true;
    },
    used: (tag) => later.has(tag),
  });
  const api = boot(manifest);
  core.forEach(api);
  for (const [tag, list] of Object.entries(hidden)) {
    // A static page element is never defined: its own page fetches at once.
    (document.querySelector(`${tag}[s-static]`) ? Promise.resolve() : whenDefined(tag)).then(() =>
      idle(() => {
        for (const file of new Set(list.filter((t) => tags[t] && !customElements.get(t)).map((t) => tags[t]))) {
          const link = document.createElement('link');
          link.rel = 'modulepreload';
          link.href = urlOf(file);
          document.head.append(link);
        }
      }),
    );
  }
  // A tag whose chunk another tag brought is defined without the loader having asked for it: what it creates is still warmed when the page shows it.
  for (const [tag, list] of Object.entries(warm)) {
    whenDefined(tag).then(() => document.getElementsByTagName(tag).length && idle(() => list.forEach(api)));
  }
  return api;
};
