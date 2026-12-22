// Hot reload for the stencilrs runtime. The Vite plugin imports this in dev only, so none of it
// ships. While it is loaded the runtime also warns when hydration falls back.
import { moduleOf, updateShownFirst } from './hmr-live.js';
import { __hot, define } from './runtime.js';

export { moduleOf };

/** Live instances per tag, wherever they are (a component's shadow root is out of `querySelectorAll`'s reach). */
const live = new Map();
const instances = function* (tag) {
  for (const ref of live.get(tag) ?? []) {
    const el = ref.deref();
    if (el) yield el;
  }
};
/** Drops the elements that are gone once a tag's set has doubled: a page that replaces its rows all day keeps the live ones only. */
const prune = (set) => {
  for (const ref of set) if (!ref.deref()) set.delete(ref);
  set.limit = Math.max(1000, set.size * 2);
};
/** A component's styles by mode (`$` is the mode-less one), and the `sty-id` its sheet and `<style>` have in each. */
const byMode = (style) => (style && typeof style === 'object' && !Array.isArray(style) ? style : { $: style });
const styleId = (tag, mode) => (mode === '$' ? tag : `${tag}-${mode}`);
/** Swaps the text of the sheet and of every `<style>` with this id: `done` if there was one, `any` if an instance is on the page. */
const replaceCss = (Cstr, tag, id, css) => {
  const sheet = sheets.get(Cstr)?.[id];
  sheet?.replaceSync(cssText(css));
  let done = !!sheet;
  let any = false;
  const roots = new Set(); // each once: a list of 10,000 rows shares one
  for (const el of instances(tag)) {
    if (!el.isConnected) continue;
    any = true;
    roots.add(el.getRootNode());
    if (el.shadowRoot) roots.add(el.shadowRoot);
  }
  for (const root of roots) {
    for (const st of root.querySelectorAll?.(`style[sty-id="${id}"]`) ?? []) {
      st.textContent = cssText(css);
      done = true;
    }
  }
  return { done, any };
};
const { sheets, cssText } = __hot({
  track(el) {
    const tag = el.constructor.__meta?.tag;
    if (!tag) return;
    let set = live.get(tag);
    if (!set) live.set(tag, (set = Object.assign(new Set(), { limit: 1000 })));
    set.add(new WeakRef(el));
    if (set.size > set.limit) prune(set);
  },
  /**
   * A custom element can't be defined twice, so the new class's methods, accessors and metadata
   * move onto the registered one and every live instance renders again.
   */
  swap(Old, New, meta) {
    define(New, meta, false); // accessors and callbacks on New, not registered
    for (const [k, d] of Object.entries(Object.getOwnPropertyDescriptors(New.prototype))) {
      if (k !== 'constructor') Object.defineProperty(Old.prototype, k, d);
    }
    // A base class or mixin that changed is another object: the members a component inherits come from it.
    const parent = Object.getPrototypeOf(New);
    if (Object.getPrototypeOf(Old) !== parent) {
      Object.setPrototypeOf(Old, parent);
      Object.setPrototypeOf(Old.prototype, parent.prototype);
    }
    const before = byMode(Old.__meta.style);
    Object.assign(Old.__meta, New.__meta);
    // The sheets stay: live instances have adopted them, and a render does not adopt again.
    for (const [m, css] of Object.entries(byMode(New.__meta.style))) {
      if (cssText(css) !== cssText(before[m])) replaceCss(Old, meta.tag, styleId(meta.tag, m), css);
    }
    for (const el of instances(meta.tag)) {
      if (el.isConnected && el.__f & 1 /* loaded */) {
        el.__hostT = null;
        el.__render(false);
      }
    }
  },
});

// A stylesheet-only edit (`stencil:hmr-style`, vite.js): swap the style in place. Instances keep their state and the
// component module is not requested again. Without the sheet or a `<style>` to swap, nothing changes on the page's side
// but the class's style, which the next render of a new instance reads.
const importMetaHot = import.meta.hot;
if (importMetaHot) {
  updateShownFirst(importMetaHot, () => [...live.keys()].filter((tag) => [...instances(tag)].some((el) => el.isConnected)));
  importMetaHot.on('stencil:hmr-style', ({ tagName, mode, css }) => {
    const Cstr = customElements.get(tagName);
    if (!Cstr) return; // not on this page (yet): its module is loaded with the new style
    if (!Cstr.__meta) return location.reload();
    const m = mode && mode !== '$' ? mode : '$';
    const style = Cstr.__meta.style;
    // A component with style modes keeps an object of them; one style is replaced whole.
    if (style && typeof style === 'object' && !Array.isArray(style)) style[m] = css;
    else Cstr.__meta.style = css;
    const { done, any } = replaceCss(Cstr, tagName, styleId(tagName, m), css);
    // The style of a mode nothing on the page has asked for is swapped with the class's, above.
    if (!done && any && m === '$') location.reload();
  });
}
