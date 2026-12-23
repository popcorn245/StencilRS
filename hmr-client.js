// Hot reload for components on Stencil's own runtime (`runtime: 'stencil'`, the default). Every component module imports this in dev (`hmrSnippet`,
// vite.js), so none of it ships. One set of listeners for the page, not one per component: an edit of a file that hundreds of components share is
// one pass over the document, not hundreds. (runtime-hot.js is the same for `runtime: 'stencilrs'`.)

import { moduleOf, updateShownFirst } from './hmr-live.js';

/** Stencil's client runtime, as the components import it. */
let runtime = null;
/** What to apply in the next pass: tag -> the re-executed class, `<tag> <mode>` -> the stylesheet's payload. */
let classes = new Map();
let styles = new Map();
let scheduled = false;

// What arrives in a burst (an edit of a file hundreds of components share) is applied in few passes: the next one waits as long as the last one took.
let took = 0;
const schedule = () => {
  if (scheduled) return;
  scheduled = true;
  setTimeout(() => {
    const start = performance.now();
    flush();
    took = Math.min(performance.now() - start, 100);
  }, took);
};

/** Every live element of the `wanted` tags, and every root they can be in: the document and the open shadow roots. */
const liveElements = (wanted) => {
  const roots = [document];
  const found = new Map([...wanted].map((tag) => [tag, []]));
  for (const root of roots) {
    for (const el of root.querySelectorAll('*')) {
      if (el.shadowRoot) roots.push(el.shadowRoot);
      found.get(el.localName)?.push(el);
    }
  }
  return { roots, found };
};

/** The custom elements the page has, wherever they are. */
const shownTags = () => {
  const tags = new Set();
  for (const root of liveElements([]).roots) for (const el of root.querySelectorAll(':defined')) if (el.localName.includes('-')) tags.add(el.localName);
  return [...tags];
};

/** New CSS for the runtime's own entry of a scope id, if it has one: what a component added later is styled from, and what shadow roots adopted. */
const register = (id, css) => {
  const current = runtime.styles?.get(id);
  if (typeof current === 'string') runtime.styles.set(id, css);
  else current?.replaceSync?.(css);
  return current;
};

/** The class a module defined when it ran again: its members move onto the registered class, and every instance renders again. */
const applyClass = (tag, New, els) => {
  const Old = customElements.get(tag);
  if (!Old || Old === New) return;
  // A base class or mixin that changed is another object: the members a component inherits come from it.
  const parent = Object.getPrototypeOf(New);
  if (Object.getPrototypeOf(Old) !== parent) {
    Object.setPrototypeOf(Old, parent);
    Object.setPrototypeOf(Old.prototype, parent.prototype);
  }
  if (Old['s-hmr-apply']) {
    // The members first, here: Stencil's own copy throws on the ones its slot patches put on a scoped component's prototype for good (`textContent`).
    for (const [name, member] of Object.entries(Object.getOwnPropertyDescriptors(New.prototype))) {
      const now = Object.getOwnPropertyDescriptor(Old.prototype, name);
      if (name !== 'constructor' && (!now || now.configurable)) Object.defineProperty(Old.prototype, name, member);
    }
    const style = Object.getOwnPropertyDescriptor(New, 'style');
    const css = style && New.style;
    if (css && typeof css === 'object') {
      // A stylesheet per mode, which Stencil's copy would register as if it were one.
      Object.defineProperty(Old, 'style', style);
      for (const mode in css) register(`sc-${tag}-${mode}`, css[mode]);
    }
    Old['s-hmr-apply'](Object.defineProperties({ prototype: {} }, typeof css === 'string' ? { style } : {}));
    // Stencil looks for instances in the document only, not in the shadow roots of other components.
    for (const el of els) if (el.getRootNode() !== document) runtime.forceUpdate(el);
  } else els[0]?.['s-hmr']?.(Date.now().toString(36)); // a runtime without the hook imports the module itself
};

const rulesOf = (sheet) => Array.from(sheet.cssRules, (rule) => rule.cssText);
const sheetOf = (css) => {
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(css);
  return sheet;
};

/**
 * A changed stylesheet, in place (the runtime's scope id is `sc-<tag>[-<mode>]`). Shadow roots adopt one shared sheet per component; scoped and
 * unconstructable styles are `style[sty-id]` elements. False when there are instances and nothing that can be swapped with confidence.
 */
const applyStyle = ({ tagName, mode, css }, els, nodes) => {
  const id = `sc-${tagName}${mode ? `-${mode}` : ''}`;
  const current = register(id, css);
  const text = typeof current === 'string'; // a scoped component's
  let done = !!current?.replaceSync;
  if (!current) {
    // No instance yet: the first one registers what the class says.
    const Cstr = customElements.get(tagName);
    if (Cstr) {
      const style = mode ? { ...Cstr.style, [mode]: css } : css;
      Object.defineProperty(Cstr, 'style', { configurable: true, get: () => style });
    }
  }
  const adopted = new Set();
  if (text) {
    // In another component's shadow root Stencil makes a scoped style a sheet of its own, which only its rules tell apart.
    const before = rulesOf(sheetOf(current));
    for (const root of new Set(els.map((el) => el.getRootNode()))) {
      for (const sheet of (root !== document && root.adoptedStyleSheets) || []) {
        const rules = rulesOf(sheet);
        if (!before.length || !before.every((rule, i) => rule === rules[i])) continue;
        sheet.replaceSync([css, ...rules.slice(before.length)].join('\n')); // what the runtime added after it (slot fallbacks) stays
        done = true;
      }
    }
  } else if (!mode) {
    // The sheet of a server-rendered shadow root is not the registry's. (Of a component with modes, it does not say whose it is.)
    for (const el of els) {
      const sheets = el.shadowRoot?.adoptedStyleSheets;
      if (sheets?.length === 1 && sheets[0] !== current) adopted.add(sheets[0]);
    }
  }
  for (const sheet of adopted) sheet.replaceSync(css);
  for (const node of nodes.get(id) ?? []) node.textContent = text && node.textContent.includes(current) ? node.textContent.replace(current, () => css) : css;
  return done || adopted.size > 0 || nodes.has(id) || !els.length || (!current && !!mode); // a mode nothing on the page has asked for
};

function flush() {
  scheduled = false;
  const [newClasses, newStyles] = [classes, styles];
  classes = new Map();
  styles = new Map();
  const { roots, found } = liveElements(new Set([...newClasses.keys(), ...[...newStyles.values()].map((d) => d.tagName)]));
  for (const [tag, New] of newClasses) {
    try {
      applyClass(tag, New, found.get(tag));
    } catch (error) {
      console.error(`[stencilrs] hot reload of <${tag}> failed: reload the page`, error);
    }
  }
  if (!newStyles.size) return;
  const nodes = new Map(); // scope id -> its `<style>` elements, in every root
  for (const root of roots) {
    for (const node of root.querySelectorAll('style[sty-id]')) {
      const id = node.getAttribute('sty-id');
      if (nodes.has(id)) nodes.get(id).push(node);
      else nodes.set(id, [node]);
    }
  }
  for (const data of newStyles.values()) {
    if (applyStyle(data, found.get(data.tagName), nodes)) continue;
    // Not swapped: run the component's module again, which imports the new stylesheet and comes back here with a class.
    const url = moduleOf.get(data.tagName);
    if (url) import(/* @vite-ignore */ `${url}${url.includes('?') ? '&' : '?'}s-hmr=${Date.now().toString(36)}`);
    else location.reload(); // under bundled dev a module cannot be run on its own
  }
}

/** Called by a component's module each time it runs: the first time it has just defined its tag, later it brings the class an edit made. */
export const hot = (core, tag, Cstr) => {
  runtime = core;
  if (!moduleOf.has(tag)) moduleOf.set(tag, Cstr.__stencil_module__);
  if (typeof document === 'undefined' || customElements.get(tag) === Cstr) return;
  classes.set(tag, Cstr);
  schedule();
};

if (import.meta.hot) {
  updateShownFirst(import.meta.hot, shownTags);
  import.meta.hot.on('stencil:hmr-style', (data) => {
    if (!runtime) return;
    styles.set(`${data.tagName} ${data.mode ?? ''}`, data);
    schedule();
  });
}
