// Hot reload for the stencilrs runtime. The Vite plugin imports this in dev only, so none of it
// ships. While it is loaded the runtime also warns when hydration falls back.
import { __hot, define } from './runtime.js';

/** Live instances per tag. */
const live = new Map();
const { sheets, cssOf } = __hot({
  track(el) {
    const tag = el.constructor.__meta?.tag;
    if (!tag) return;
    let set = live.get(tag);
    if (!set) live.set(tag, (set = new Set()));
    set.add(new WeakRef(el));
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
    Object.assign(Old.__meta, New.__meta);
    sheets.delete(Old);
    for (const ref of live.get(meta.tag) || []) {
      const el = ref.deref();
      if (el?.isConnected && el.__f & 1 /* loaded */) {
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
  importMetaHot.on('stencil:hmr-style', ({ tagName, mode, css }) => {
    const Cstr = customElements.get(tagName);
    if (!Cstr?.__meta) return location.reload();
    const m = mode && mode !== '$' ? mode : '$';
    const id = m === '$' ? tagName : `${tagName}-${m}`;
    const style = Cstr.__meta.style;
    // A component with style modes keeps an object of them; one style is replaced whole.
    if (style && typeof style === 'object' && !Array.isArray(style)) style[m] = css;
    else Cstr.__meta.style = css;
    let done = false;
    const sheet = sheets.get(Cstr)?.[id];
    if (sheet) {
      sheet.replaceSync(cssOf(Cstr, css, id));
      done = true;
    }
    for (const el of document.querySelectorAll(tagName)) {
      for (const root of [el.shadowRoot, el.getRootNode()]) {
        for (const st of root?.querySelectorAll?.(`style[sty-id="${id}"]`) ?? []) {
          st.textContent = cssOf(Cstr, css, id);
          done = true;
        }
      }
    }
    if (!done && document.querySelector(tagName)) location.reload();
  });
}
