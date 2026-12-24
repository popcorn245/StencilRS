// The DOM-free server renderer for the stencilrs runtime (docs/runtime.md, "Server rendering").
//
// Compiled components import their runtime (`@popcorn245/stencilrs/runtime`); a server bundle built with
// `stencilrs({ runtime: 'stencilrs', stringRenderer: true })` also gets a variant whose import resolves to THIS file
// (`@popcorn245/stencilrs/runtime/string`). It exports the same surface the compiled code uses (`template`, `t`,
// `Base`, `define`, ...), but a component is a plain object, not an element, and a render is a walk over the
// compiled templates that splices part values into a string. Its output is byte-identical to the happy-dom
// renderer's (runtime-server.js): the same hydration marks (`r:n`, `<!--^n-->`, `s-rs`, the `~` list skips, the
// state script, the event catcher) in the same claim order, so the client hydrates and resumes it unchanged.
//
// Whatever it does not model throws `Fallback` (see `createRenderer(load, { renderer: 'string' })` in
// runtime-server.js, which renders that page with happy-dom instead). It must never produce HTML that differs from
// the happy-dom renderer's, so anything it cannot reproduce exactly is a fallback:
//   - slot relocation beyond one default `<slot>` right in a light-DOM component's render (named or several slots, a
//     slot with fallback content, a conditional slot, a slot at the top of the template), and light children that are
//     not text or plain elements (components, comments, parts, `slot` attributes) or that the component does not slot,
//   - an async hook, a timer or microtask started by a hook, state or props changed after the first render,
//   - signals, `h()` vnodes other than a static tag with plain attributes and text or vnode children (handlers, refs,
//     functional or custom element tags, templates as children), dynamic tags, a `<table>` the parser would restructure
//     (see `tableShape`), `<select>`, `<textarea>`, `<template>`, `<math>`, and
//     elements and properties whose DOM behaviour is not reproduced (`runtime-string-dom.js` lists the DOM),
//   - a hook that touches the DOM, however it does so: while a page renders, every DOM global (`window`,
//     `document`, `HTMLElement`, ...) is an accessor that falls back, and so is any element member read from a
//     component (`this.el.classList`); except a shadow component's light children, which `this.el.querySelector`,
//     `querySelectorAll`, `children`, `hasAttribute` and `getAttribute` answer (see "The host's light children"),
//   - an event that bubbles to a listener other than the emitting element's own.
//
// The data this file needs about the DOM (event names, which attributes are properties) is generated from
// happy-dom: `node scripts/gen-string-dom.mjs`.
import { stripStatic } from './static-marks.js';
import { hydrateChunkTag } from './hydrate-chunk.js';
import { nonceAttr } from './nonce.js';
import { resolveCompactIds } from './compact-ids.js';
import { refable, txRefs, textAt, numRef, hasNumRefs } from './state-refs.js';
import { DOM_GLOBALS, ELEMENT_METHODS, ENTITIES, ELEMENT_ON, ELEMENT_PROPS, TAG_PROPS, WINDOW_ON } from './runtime-string-dom.js';

/** Thrown for anything this renderer does not model; the page is then rendered by the happy-dom renderer. */
export class Fallback extends Error {
  constructor(why) {
    super(why);
    this.name = 'Fallback';
  }
}
// The first reason of the current render. User code may catch the exception below; the render still falls back.
let FELL = null;
// While the general renderer renders a page for the first time: whether all it met is something the single pass models.
let SP_LEARN = false;
let SP_LEARN_OK = true;
const fallback = (why) => {
  if (FELL === null) FELL = why;
  throw new Fallback(why);
};

// ---------------------------------------------------------------------------------------------
// The surface compiled components use

export const template = (html, parts = [], svg = false, host = null) => ({ html, parts, svg, host, s: null });
export const t = (tmpl, v, k) => ({ $t: tmpl, v, k });

const PROP = 1;
const T_BOOLEAN = 256, T_NUMBER = 128, T_STRING = 64;
const REFLECT = 32;
const HAS_LOADED = 1, CONNECTED_ONCE = 8, DIRTY = 32, RENDERED = 1 << 10;

const parseProp = (v, flags) => {
  if ((flags & (T_BOOLEAN | T_NUMBER | T_STRING)) === T_STRING && typeof v === 'string') return v;
  if (v == null || (v !== null && typeof v === 'object') || typeof v === 'function') return v;
  if (flags & T_BOOLEAN) return v === '' || !!v; // as Stencil 5: the string "false" is truthy
  if (flags & T_NUMBER) return typeof v === 'number' ? v : parseFloat(v);
  if (flags & T_STRING) return typeof v === 'string' ? v : String(v);
  return v;
};

/** The current render (see `run`): hosts, claims, styles. Null between renders. */
let RC = null;
/** The component whose element (or shadow root) the markup being written is in: what `r:n` numbers are relative to. */
let CTX = null;
let RENDERING = null;

/**
 * What every compiled component extends: no DOM, only the members and the lifecycle bookkeeping. Anything of an
 * element's API that a component might read or write throws `Fallback` (see ELEMENT_PROPS below), except what
 * can be reproduced: listeners on the element itself, `componentOnReady`.
 */
export class Base {
  constructor() {
    this.__f = 0;
    // The values of the members, by slot (see `define`): the slots of a class come after those of the class it extends.
    const meta = new.target.__meta;
    this.__v = meta === undefined ? [] : new Array(meta.slots);
    this.__seq = 0; // claim counter (see claim in runtime.js)
    this.__live = 0; // parts of this component the client has to run (events, refs, objects...)
    this.__rc = 0;
    this.__evs = null;
    this.__ops = null; // attribute changes of the host element, in order
    this.__ls = null; // listeners on this element
    this.__ctx = RC;
    this.__idx = -1;
    this.__inner = null; // what renderComponent leaves for the host element's tag: the content, and its class list when that is all it changes
    this.__co = null;
    this.__sc = null;
    this.__first = null; // the frame of its render's template: the only place a <slot> may be
    this.__kids = null; // the light children the page wrote in its element (see `slotted`)
    this.__took = 0; // the <slot>s it rendered
  }
  addEventListener(type, fn) {
    ((this.__ls ||= {})[type] ||= []).push(fn);
  }
  removeEventListener(type, fn) {
    const l = this.__ls && this.__ls[type];
    if (l) this.__ls[type] = l.filter((f) => f !== fn);
  }
  dispatchEvent(ev) {
    for (const fn of (this.__ls && this.__ls[ev.type]) || []) fn(ev);
    return true;
  }
  componentOnReady() {
    return Promise.resolve(this);
  }
}
// ---------------------------------------------------------------------------------------------
// The host's light children: `this.el.querySelector(...)` and the rest of a small read-only set
//
// A shadow component's light children are the ones its element has in the page or template (nothing is relocated, and
// the DOM renderer runs a component's whole first load when it connects). They are
// answered when they are known now: static markup (no parts among them), no svg, no component among them. The selectors are the ones the
// `simpleSelectors` patch (ssr-patches.js) answers itself, plus `.class` and `#id`; anything else is a fallback, and so
// is any member of a result outside the set below (a result is a read-only view: `textContent`, `setAttribute`... fall back).
const LIGHT_SELECTORS = new Map();
// Attributes whose value HTML compares case-insensitively in a selector: left to the DOM (as in `simpleSelectors`).
const CASELESS = new Set('accept accept-charset align alink axis bgcolor charset checked clear codetype color compact declare defer dir direction disabled enctype face frame hreflang http-equiv lang language link media method multiple nohref noresize noshade nowrap readonly rel rev rules scope scrolling selected shape target text type valign valuetype vlink'.split(' '));
const COMPOUND = /^(?:([a-z][a-z0-9-]*)|\*)?((?:\[[a-z][a-z0-9-]*(?:=(?:"[^"'\\,]*"|[\w-]+))?\]|\.[a-zA-Z_][\w-]*|#[a-zA-Z_][\w-]*)*)((?::not\(\[[a-z][a-z0-9-]*\]\))*)$/;
const COMPOUND_PART = /\[([a-z][a-z0-9-]*)(?:=(?:"([^"'\\,]*)"|([\w-]+)))?\]|\.([a-zA-Z_][\w-]*)|#([a-zA-Z_][\w-]*)/g;
const attrOf = (nd, name) => {
  for (const a of nd.attrs) if (a[0] === name) return a[1];
  return null;
};
/** A predicate over a parsed element for one compound, or null for a selector that is not one the DOM answers the same way. */
const lightCompound = (selector) => {
  const m = selector.length > 0 ? COMPOUND.exec(selector) : null;
  if (m === null) return null;
  const tag = m[1] ?? null;
  const tests = []; // [kind, name, value]: 0 attribute present, 1 attribute equals, 2 class, 3 id
  COMPOUND_PART.lastIndex = 0;
  let part;
  while ((part = COMPOUND_PART.exec(m[2])) !== null) {
    if (part[1] !== undefined) {
      const value = part[2] ?? part[3] ?? null;
      // `class`, `id` and `style` have rules of their own, and some values compare case-insensitively.
      if (part[1] === 'class' || part[1] === 'id' || part[1] === 'style') return null;
      if (value !== null && (value === '' || CASELESS.has(part[1]))) return null;
      tests.push(value === null ? 0 : 1, part[1], value);
    } else if (part[4] !== undefined) {
      if (part[4] === 'null') return null; // nwsapi tests the class attribute's text, which is "null" when it is missing
      tests.push(2, part[4], null);
    } else {
      if (part[5] === 'null') return null;
      tests.push(3, part[5], null);
    }
  }
  const absent = [];
  for (const not of m[3].matchAll(/:not\(\[([a-z][a-z0-9-]*)\]\)/g)) {
    if (not[1] === 'class' || not[1] === 'id' || not[1] === 'style') return null;
    absent.push(not[1]);
  }
  if (tag === null && m[2] === '' && absent.length === 0) return null;
  return (nd) => {
    if (tag !== null && nd.tag !== tag) return false;
    for (let i = 0; i < tests.length; i += 3) {
      const k = tests[i];
      const v = attrOf(nd, k === 2 ? 'class' : k === 3 ? 'id' : tests[i + 1]);
      if (v === null) return false;
      if (k === 1 && v !== tests[i + 2]) return false;
      if (k === 2 && !v.split(/\s+/).includes(tests[i + 1])) return false;
      if (k === 3 && v !== tests[i + 1]) return false;
    }
    for (let i = 0; i < absent.length; i++) if (attrOf(nd, absent[i]) !== null) return false;
    return true;
  };
};
const lightSelector = (selector, what) => {
  if (typeof selector !== 'string') return fallback(`the element's ${what} with a selector that is not a string`);
  let test = LIGHT_SELECTORS.get(selector);
  if (test === undefined) {
    const tests = [];
    for (const one of selector.includes(',') ? selector.split(',') : [selector]) {
      const t = lightCompound(selector.includes(',') ? one.trim() : one);
      if (t === null) {
        tests.length = 0;
        break;
      }
      tests.push(t);
    }
    test = tests.length === 0 ? null : tests.length === 1 ? tests[0] : (nd) => tests.some((t) => t(nd));
    if (LIGHT_SELECTORS.size >= 1024) LIGHT_SELECTORS.clear();
    LIGHT_SELECTORS.set(selector, test);
  }
  if (test === null) return fallback(`the element's ${what} with the selector ${JSON.stringify(selector)} (only tag, #id, .class and [attr] compounds are answered)`);
  return test;
};
/** The descendant elements of `kids` that pass `test`, in document order: the first one, or all of them. */
const lightFind = (kids, test, all) => {
  for (const nd of kids) {
    if (nd.t !== 'e') continue;
    if (test(nd)) {
      if (!all) return nd;
      all.push(nd);
    }
    const hit = lightFind(nd.kids, test, all);
    if (hit !== null && !all) return hit;
  }
  return null;
};
/** A reason the light children are not plain markup known now, or null. */
const lightStatic = (kids) => {
  for (const nd of kids) {
    if (nd.m !== undefined) return 'parts among them';
    if (nd.t === 'e') {
      if (nd.svg) return 'svg among them';
      // A component below has rendered (or connected) by the time the host's hooks run, in the DOM renderer: it is not the markup that was parsed.
      if (tags.has(nd.tag)) return `a component (<${nd.tag}>) among them`;
      const why = lightStatic(nd.kids);
      if (why !== null) return why;
    }
  }
  return null;
};
// What a result is: a view of a parsed element. Any member outside this set falls back (and so does any write).
const view = (nd) => {
  let v = nd.w;
  if (v === undefined) {
    v = nd.w = new Proxy(nd, {
      get(_, key) {
        switch (key) {
          case 'hasAttribute':
            return (name) => lightAttr(nd.attrs, name, 'hasAttribute') !== null;
          case 'getAttribute':
            return (name) => lightAttr(nd.attrs, name, 'getAttribute');
          case 'querySelector':
            return (selector) => {
              const hit = lightFind(nd.kids, lightSelector(selector, 'querySelector'), null);
              return hit === null ? null : view(hit);
            };
          case 'querySelectorAll':
            return (selector) => nodeList(nd.kids, selector);
          case 'children':
            return elementList(nd.kids, false);
          case 'tagName':
          case 'nodeName':
            return nd.tag.toUpperCase();
          case 'localName':
            return nd.tag;
        }
        return fallback(`the element's ${String(key)} on a light child`);
      },
      set: (_, key) => fallback(`setting ${String(key)} on a light child`),
      defineProperty: (_, key) => fallback(`defining ${String(key)} on a light child`),
      deleteProperty: (_, key) => fallback(`deleting ${String(key)} on a light child`),
    });
  }
  return v;
};
const lightAttr = (attrs, name, what) => {
  if (typeof name !== 'string') return fallback(`the element's ${what} with a name that is not a string`);
  const n = name.toLowerCase();
  for (const a of attrs) if (a[0] === n) return a[1];
  return null;
};
/** A NodeList / HTMLCollection: its length, entries, `item`, iteration (and `forEach` for a NodeList). */
const collection = (nodes, nodeList) =>
  new Proxy(nodes, {
    get(_, key) {
      if (typeof key === 'string' && /^(?:0|[1-9]\d*)$/.test(key)) return key < nodes.length ? view(nodes[key]) : undefined;
      if (key === 'length') return nodes.length;
      if (key === 'item') return (i) => (i >= 0 && i < nodes.length ? view(nodes[i | 0]) : null);
      if (key === Symbol.iterator) return () => nodes.map(view)[Symbol.iterator]();
      if (key === 'forEach' && nodeList) return (fn, thisArg) => nodes.forEach((nd, i) => fn.call(thisArg, view(nd), i, nodes));
      return fallback(`the ${nodeList ? 'NodeList' : 'HTMLCollection'}'s ${String(key)}`);
    },
    set: (_, key) => fallback(`setting ${String(key)} on a node list`),
    defineProperty: (_, key) => fallback(`defining ${String(key)} on a node list`),
    deleteProperty: (_, key) => fallback(`deleting ${String(key)} on a node list`),
  });
const elementList = (kids, nodeList) => collection(kids.filter((nd) => nd.t === 'e'), nodeList);
const nodeList = (kids, selector) => {
  const all = [];
  lightFind(kids, lightSelector(selector, 'querySelectorAll'), all);
  return collection(all, true);
};
/** The light children of a host, when they are known (see above): its component's entry in the template. */
const lightOf = (host, what) => {
  const c = host.__lt;
  if (c === null) return fallback(`the element's ${what} before its light children are known`);
  if (!host.constructor.__meta.shadow) return fallback(`the element's ${what} in a light-DOM component`);
  if (c.lt === undefined) c.lt = lightStatic(c.kids);
  if (c.lt !== null) return fallback(`the element's ${what} with light children that have ${c.lt}`);
  return c;
};
// The host's own attributes: what the page wrote and what the component has changed so far (`class` is not modelled).
const hostAttr = (host, name, what) => {
  const c = lightOf(host, what);
  if (c.dyn || host.__ops === null) return fallback(`the element's ${what} on a host with attribute parts`);
  if (typeof name === 'string' && name.toLowerCase() === 'class') return fallback(`the element's ${what}('class')`);
  return lightAttr(applyOps(c.attrs, host.__ops), name, what);
};
Object.defineProperties(Base.prototype, {
  querySelector: {
    configurable: true,
    writable: true,
    value(selector) {
      const c = lightOf(this, 'querySelector');
      const hit = lightFind(c.kids, lightSelector(selector, 'querySelector'), null);
      return hit === null ? null : view(hit);
    },
  },
  querySelectorAll: {
    configurable: true,
    writable: true,
    value(selector) {
      return nodeList(lightOf(this, 'querySelectorAll').kids, selector);
    },
  },
  hasAttribute: {
    configurable: true,
    writable: true,
    value(name) {
      return hostAttr(this, name, 'hasAttribute') !== null;
    },
  },
  getAttribute: {
    configurable: true,
    writable: true,
    value(name) {
      return hostAttr(this, name, 'getAttribute');
    },
  },
  children: {
    configurable: true,
    get() {
      return elementList(lightOf(this, 'children').kids, false);
    },
    set() {
      fallback("the element's children");
    },
  },
  __lt: { configurable: true, writable: true, value: null },
});
// The element API: reading it (or setting an accessor) falls back. A method name can be assigned over, as on an element.
for (const name of ELEMENT_PROPS) {
  if (name in Base.prototype) continue;
  Object.defineProperty(Base.prototype, name, {
    configurable: true,
    get() {
      return fallback(`the element's ${name}`);
    },
    set(value) {
      if (!ELEMENT_METHODS.has(name)) fallback(`the element's ${name}`);
      Object.defineProperty(this, name, { value, writable: true, configurable: true, enumerable: true });
    },
  });
}

export const Host = { __host: true };
export const Fragment = (_props, children) => children;
// A vnode is the runtime's own (`h` in runtime.js); what it renders to is decided by `buildH`.
export const h = (tag, props, ...children) => {
  children = children.flat(Infinity);
  if (typeof tag === 'function' && tag !== Fragment) return fc(tag, props || {}, children);
  if (tag === Host) fallback('h(Host)');
  return { $h: 1, tag, props: props || {}, children, k: props?.key };
};
const fcUtils = { forEach: () => fallback('functional component utilities'), map: () => fallback('functional component utilities') };
export const fc = (fn, props, children) => (typeof fn === 'string' ? fallback('dynamic tag') : fn(props, children, fcUtils));
export const Env = {};
let modeResolver = null;
export const setMode = (resolver) => (modeResolver = resolver);
export const getMode = (ref) => ref?.__mode ?? (ref ? (ref.__mode = modeResolver?.(ref)) : undefined);
let assetPath = '';
let BASE_URL = 'http://localhost/';
export const setAssetPath = (path) => (assetPath = path);
export const getRenderingRef = () => RENDERING;
export const getElement = (ref) => ref;
// Work that runs later cannot be part of a render that is over when it would run.
export const writeTask = () => fallback('writeTask');
export const readTask = () => fallback('readTask');
export const getAssetPath = (path) => new URL(path, assetPath ? new URL(assetPath, BASE_URL) : BASE_URL).href;
export const forceUpdate = (el) => {
  if (RC) fallback('forceUpdate');
  if (el && el.__ctx) el.__ctx.late ||= 'forceUpdate after the render';
};
export const Build = { isBrowser: false, isServer: true, isDev: false, isTesting: false };
export const Mixin = (...mixins) => mixins.reduceRight((acc, mixin) => mixin(acc), Base);
export const __hot = () => ({ sheets: new WeakMap() });
const noDecorator = () => () => {};
export { noDecorator as Component, noDecorator as Prop, noDecorator as State, noDecorator as Event, noDecorator as Method, noDecorator as Watch, noDecorator as Listen, noDecorator as Element, noDecorator as AttachInternals, noDecorator as PropSerialize, noDecorator as AttrDeserialize };

/** What a listener receives: the parts of a CustomEvent that are the same here; anything else is a fallback. */
const serverEvent = (type, detail, bubbles, composed, cancelable, el) => {
  const ev = {
    type,
    detail,
    bubbles,
    composed,
    cancelable,
    target: el,
    currentTarget: el,
    defaultPrevented: false,
    preventDefault() {
      if (cancelable) ev.defaultPrevented = true;
    },
    stopPropagation() {},
  };
  return new Proxy(ev, { get: (o, k) => (k in o ? o[k] : fallback(`the event's ${String(k)}`)) });
};
export const createEvent = (el, name, flags) => ({
  emit: (detail) => {
    // Whatever else listens to this event (an ancestor, a window listener) is not run here.
    const own = (el.__ls && el.__ls[name] && el.__ls[name].length) || 0;
    if (RC && (RC.listen[name] | 0) > own) fallback(`event ${name} has listeners other than the emitter's`);
    const ev = serverEvent(name, detail, !!(flags & 4), !!(flags & 2), !!(flags & 1), el);
    el.dispatchEvent(ev);
    return ev;
  },
});

/** What a `ref` callback receives: using the element for anything is a fallback; keeping it is not. */
const REF = new Proxy(
  {},
  {
    get: () => fallback('a ref element used'),
    set: () => fallback('a ref element used'),
    has: () => fallback('a ref element used'),
    ownKeys: () => fallback('a ref element used'),
    getPrototypeOf: () => fallback('a ref element used'),
    defineProperty: () => fallback('a ref element used'),
    deleteProperty: () => fallback('a ref element used'),
    getOwnPropertyDescriptor: () => fallback('a ref element used'),
  },
);

const tags = new Map(); // tag -> class
const cssText = (style) => (Array.isArray(style) ? style.map(cssText).join('') : typeof style === 'function' ? style() : style) || '';
// Written as is, so the renderer's placeholder characters (U+0001..U+0008) cannot be in it.
// Whether `:defined` can be in a <style> of the output (see `warnDefined`): a style's CSS or <style> tag has `:defined`.
let MAYBE_DEFINED = false;
const DEFINED_RE = /:defined\b/;
const cssChecked = new Set();
const cssOf = (style) => {
  const css = cssText(style);
  if (!cssChecked.has(css)) {
    if (/[\u0000-\u0008]/.test(css)) fallback('a control character in a style');
    if (DEFINED_RE.test(css)) MAYBE_DEFINED = true;
    cssChecked.add(css);
  }
  return css;
};

const lateChange = (host) => {
  // The render is over: a timer or a promise changed a component after it was written. Its output is stale.
  if (host.__ctx && !RC) host.__ctx.late ||= 'a component changed after its render';
};

export const define = (Cstr, meta, register = true) => {
  // `define` accepts the compiler's compact meta: `flags` (1 scoped, 2 shadow, 4 delegatesFocus, 8 relocates slots)
  // and a bare number as a member whose attribute is its dashed name; every other field may be missing.
  const f = meta.flags | 0;
  if (meta.flags !== undefined) {
    meta.scoped = !!(f & 1);
    meta.shadow = !!(f & 2);
    meta.delegatesFocus = !!(f & 4);
  }
  const members = (meta.members ||= {});
  for (const k in members) if (typeof members[k] === 'number') members[k] = [members[k], members[k] & PROP ? k.replace(/[A-Z0-9]/g, '-$&').toLowerCase() : undefined];
  meta.listeners ||= [];
  meta.names = Object.keys(meta.members);
  meta.watchers ||= {};
  meta.attrs = {};
  const proto = Cstr.prototype;
  meta.serializers ||= {};
  meta.deserializers ||= {};
  const reflected = [];
  // Where a member's value is kept in `__v`: its place among the members, after those of a defined class this one extends.
  // A member the class has from the one it extends keeps that one's slot.
  const parent = Object.getPrototypeOf(Cstr).__meta;
  const slotOf = { __proto__: null, ...(parent === undefined ? null : parent.slotOf) };
  let nslots = parent === undefined ? 0 : parent.slots;
  meta.slotList = meta.names.map((name) => (slotOf[name] ??= nslots++));
  meta.slotOf = slotOf;
  meta.slots = nslots;
  const reflect = (el, name, value) => {
    const [flags, attr] = meta.members[name];
    const ser = meta.serializers[name];
    if (ser) value = el[ser[0]](value, name);
    else if (!(flags & REFLECT)) return;
    if (value == null || value === false) el.__ops.push(['r', attr]);
    else el.__ops.push(['a', attr, String(value === true ? '' : typeof value === 'object' ? JSON.stringify(value) : value)]);
  };
  meta.reflectAll = (el) => {
    for (const [name, x] of reflected) if (el.__v[x] != null) reflect(el, name, el.__v[x]);
  };
  for (const [name, [flags, attr]] of Object.entries(meta.members)) {
    const x = slotOf[name];
    if (flags & PROP && attr) meta.attrs[attr] = name;
    const reflects = !!(flags & PROP && attr && (flags & REFLECT || meta.serializers[name]));
    if (reflects) reflected.push([name, x]);
    Object.defineProperty(proto, name, {
      configurable: true,
      enumerable: true,
      get() {
        return this.__v[x];
      },
      set(value) {
        if (flags & PROP) value = parseProp(value, flags);
        // In the constructor (defaults) and before the first connect: only stored.
        if (!(this.__f & CONNECTED_ONCE)) {
          this.__v[x] = value;
          return;
        }
        const old = this.__v[x];
        if (old === value || (Number.isNaN(old) && Number.isNaN(value))) return;
        this.__v[x] = value;
        // A change once the component rendered renders it again (and runs its watchers): that is the DOM renderer's job.
        if (this.__f & (HAS_LOADED | RENDERED)) {
          if (RC) fallback('state or a prop changed after the first render');
          return lateChange(this);
        }
        if (reflects) reflect(this, name, value);
        this.__f |= DIRTY;
      },
    });
  }
  meta.reflected = reflected.length > 0;
  meta.$hasModes = !!(meta.style && typeof meta.style === 'object' && !Array.isArray(meta.style));
  for (const [cb, own] of [['connectedCallback', '__connected'], ['disconnectedCallback', '__disconnected']]) {
    if (Object.prototype.hasOwnProperty.call(proto, cb)) {
      Object.defineProperty(proto, own, { value: proto[cb], configurable: true });
      delete proto[cb];
    }
  }
  Object.defineProperty(Cstr, '__meta', { value: meta });
  if (register) tags.set(meta.tag, Cstr);
};

// ---------------------------------------------------------------------------------------------
// Template compiler: the html string -> a program of static strings and ops, once per template

const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);
// The HTML tags whose parsing and serialization are the plain case. Anything else (tables, forms controls with
// values, templates, raw-text elements...) has quirks happy-dom's parser has its own take on: a fallback.
const PLAIN = new Set('a abbr address area article aside audio b bdi bdo blockquote br button canvas cite code data dd del details dfn dialog div dl dt em embed fieldset figcaption figure footer form h1 h2 h3 h4 h5 h6 header hgroup hr i img input ins kbd label legend li main map mark menu meter nav ol output p picture progress q rp rt ruby s samp section slot small source span strong style sub summary sup time track u ul var video wbr'.split(' '));
// Opening one of these closes an open <p>.
const CLOSES_P = new Set('address article aside blockquote details dialog div dl fieldset figcaption figure footer form h1 h2 h3 h4 h5 h6 header hgroup hr main menu nav ol p pre section table ul'.split(' '));
// Entities without a semicolon. happy-dom decodes them with the `entities` package, which follows the HTML spec for
// the legacy names, but whose name table has quirks for other `&name` text (`&xiB`, `&eta=` decode to garbage). Only
// what was verified against it is reproduced: a numeric reference, one of the legacy names (the spec's table, minus
// the upper-case ones ENTITIES does not have), and a `&` + name whose first two characters start no HTML5 character
// reference name (NAME_START below), which stays literal. Everything else is a fallback.
const LEGACY = new Set('nbsp iexcl cent pound curren yen brvbar sect uml copy ordf laquo not shy reg macr deg plusmn sup2 sup3 acute micro para middot cedil sup1 ordm raquo frac14 frac12 frac34 iquest Agrave Aacute Acirc Atilde Auml Aring AElig Ccedil Egrave Eacute Ecirc Euml Igrave Iacute Icirc Iuml ETH Ntilde Ograve Oacute Ocirc Otilde Ouml times Oslash Ugrave Uacute Ucirc Uuml Yacute THORN szlig agrave aacute acirc atilde auml aring aelig ccedil egrave eacute ecirc euml igrave iacute icirc iuml eth ntilde ograve oacute ocirc otilde ouml divide oslash ugrave uacute ucirc uuml yacute thorn yuml quot amp lt gt'.split(' '));
const NAME_START = new Set('AE AM Aa Ab Ac Af Ag Al Am An Ao Ap Ar As At Au Ba Bc Be Bf Bo Br Bs Bu CH CO Ca Cc Cd Ce Cf Ch Ci Cl Co Cr Cs Cu DD DJ DS DZ Da Dc De Df Di Do Ds EN ET Ea Ec Ed Ef Eg El Em Eo Ep Eq Es Et Eu Ex Fc Ff Fi Fo Fs GJ GT Ga Gb Gc Gd Gf Gg Go Gr Gs Gt HA Ha Hc Hf Hi Ho Hs Hu IE IJ IO Ia Ic Id If Ig Im In Io Is It Iu Jc Jf Jo Js Ju KH KJ Ka Kc Kf Ko Ks LJ LT La Lc Le Lf Ll Lm Lo Ls Lt Ma Mc Me Mf Mi Mo Ms Mu NJ Na Nc Ne Nf No Ns Nt Nu OE Oa Oc Od Of Og Om Oo Op Or Os Ot Ou Ov Pa Pc Pf Ph Pi Pl Po Pr Ps QU Qf Qo Qs RB RE Ra Rc Re Rf Rh Ri Ro Rr Rs Ru SH SO Sa Sc Sf Sh Si Sm So Sq Ss St Su TH TR TS Ta Tc Tf Th Ti To Tr Ts Ua Ub Uc Ud Uf Ug Um Un Uo Up Ur Us Ut Uu VD Vb Vc Vd Ve Vf Vo Vs Vv Wc We Wf Wo Ws Xf Xi Xo Xs YA YI YU Ya Yc Yf Yo Ys Yu ZH Za Zc Zd Ze Zf Zo Zs aa ab ac ae af ag al am an ao ap ar as at au aw bN ba bb bc bd be bf bi bk bl bn bo bp br bs bu ca cc cd ce cf ch ci cl co cr cs ct cu cw cy dA dH da db dc dd de df dh di dj dl do dr ds dt du dw dz eD ea ec ed ee ef eg el em en eo ep eq er es et eu ex fa fc fe ff fi fj fl fn fo fp fr fs gE ga gb gc gd ge gf gg gi gj gl gn go gr gs gt gv hA ha hb hc he hf hk ho hs hy ia ic ie if ig ii ij im in io ip iq is it iu jc jf jm jo js ju ka kc kf kg kh kj ko ks lA lB lE lH la lb lc ld le lf lg lh lj ll lm ln lo lp lr ls lt lu lv mD ma mc md me mf mh mi ml mn mo mp ms mu nG nL nR nV na nb nc nd ne nf ng nh ni nj nl nm no np nr ns nt nu nv nw oS oa oc od oe of og oh oi ol om oo op or os ot ou ov pa pc pe pf ph pi pl pm po pr ps pu qf qi qo qp qs qu rA rB rH ra rb rc rd re rf rh ri rl rm rn ro rp rr rs rt ru rx sa sb sc sd se sf sh si sl sm so sp sq sr ss st su sw sz ta tb tc td te tf th ti to tp tr ts tw uA uH ua ub uc ud uf ug uh ul um uo up ur us ut uu uw vA vB vD va vc vd ve vf vl vn vo vp vr vs vz wc we wf wo wp wr ws xc xd xf xh xi xl xm xn xo xr xs xu xv xw ya yc ye yf yi yo ys yu za zc zd ze zf zh zi zo zs zw'.split(' '));
const decode = (s, attr) => {
  if (s.indexOf('&') < 0) return s;
  return s.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z][a-zA-Z0-9]*|#)(;?)/g, (m, e, semi, at) => {
    if (e === '#') return fallback(`character reference ${m}`);
    if (e[0] === '#') {
      const cp = e[1] === 'x' ? parseInt(e.slice(2), 16) : +e.slice(1);
      if (!(cp > 31 && cp < 0x10ffff) || (cp >= 0xd800 && cp <= 0xdfff) || (cp >= 0x7f && cp <= 0x9f)) fallback(`character reference ${m}`);
      return String.fromCodePoint(cp);
    }
    if (semi) return ENTITIES[e] ?? fallback(`html entity &${e};`);
    if (LEGACY.has(e)) return attr && s[at + m.length] === '=' ? m : ENTITIES[e];
    if (e.length === 1 || !NAME_START.has(e.slice(0, 2))) return m;
    return fallback(`html entity &${e} without a semicolon`);
  });
};
// The renderer's placeholder characters (U+0001..U+0008) cannot be in data.
const CTL = /[&<>\u0000-\u0008]/;
const escText = (s) => (CTL.test(s) ? esc(s, false) : s);
const escAttr = (s) => (/[&"\u0000-\u0008]/.test(s) ? esc(s, true) : s);
const esc = (s, attr) => {
  if (/[\u0000-\u0008]/.test(s)) fallback('a control character in text');
  s = s.replace(/&/g, '&amp;');
  return attr ? s.replace(/"/g, '&quot;') : s.replace(/</g, '&lt;').replace(/>/g, '&gt;');
};
// Tables. The HTML parser keeps a table as written only when it is already in the shape it would build itself; a
// template in that shape is the plain case, any other (a row outside a section, text or another element in a table, a
// cell outside a row) is restructured or foster-parented, and falls back. `tableShape` is the check on a start tag; a
// part inside a section or a row is checked when its value is built (`hc`, `tt`, `build`). The parts of a template
// with a row, cell or section at its top level (an item of a list in a `<tbody>`) are checked against where it goes.
const TABLE_TAGS = new Set('table caption colgroup col thead tbody tfoot tr td th'.split(' '));
const TABLE_STRUCT = new Set('table colgroup thead tbody tfoot tr'.split(' '));
// The parent a top-level table tag needs, as the context name of its hole: 'table', 'colgroup', 'tbody' (any section), 'tr'.
const TABLE_NEEDS = { caption: 'table', colgroup: 'table', thead: 'table', tbody: 'table', tfoot: 'table', col: 'colgroup', tr: 'tbody', td: 'tr', th: 'tr' };
// The context a hole in `tag` has: what a value built there must be (see `build`).
const HOLE_CTX = { thead: 'tbody', tbody: 'tbody', tfoot: 'tbody', tr: 'tr' };
const isBlank = (nodes) => nodes.every((k) => k.t === 'c' || (k.t === 't' && k.data.trim() === ''));
/** Checks that an element `tag` opened in `parent` (a stack entry, `{ kids }` at the top) keeps its place in the parser. */
const tableShape = (tag, parent) => {
  const pt = parent.tag;
  if (TABLE_TAGS.has(tag)) {
    let ok;
    if (tag === 'table') ok = !TABLE_STRUCT.has(pt);
    else if (tag === 'caption') ok = pt === undefined || (pt === 'table' && parent.kids.every((k) => k.t !== 'e'));
    else if (tag === 'colgroup') ok = pt === undefined || (pt === 'table' && parent.kids.every((k) => k.t !== 'e' || k.tag === 'caption' || k.tag === 'colgroup'));
    else if (tag === 'col') ok = pt === undefined || pt === 'colgroup';
    else if (tag === 'tr') ok = pt === undefined || pt === 'thead' || pt === 'tbody' || pt === 'tfoot';
    else if (tag === 'td' || tag === 'th') ok = pt === undefined || pt === 'tr';
    else ok = pt === undefined || pt === 'table'; // thead, tbody, tfoot
    if (!ok) fallback(`<${tag}> in ${pt === undefined ? 'the page' : `<${pt}>`} (the parser restructures it)`);
  } else if (TABLE_STRUCT.has(pt)) fallback(`<${tag}> in <${pt}> (the parser moves it out of the table)`);
};
const attrStr = (attrs) => {
  let s = '';
  for (const [n, v] of attrs) s += v === '' ? ` ${n}` : ` ${n}="${escAttr(v)}"`;
  return s;
};

/**
 * The light children of a light-DOM component in a template, as the pieces its slot writes: strings, with the host's id between
 * them (the host moves each child into its <slot> and marks it as its own: `<!--^t@id-->text`, `<b r:l="id">`). Only text and plain
 * elements without markup of their own (no parts, comments, components or `slot` attributes) are written here.
 */
const slotted = (kids) => {
  const segs = [''];
  const plain = (nd) => {
    if (nd.t === 't') return !nd.raw;
    return nd.t === 'e' && !nd.svg && nd.m === undefined && nd.tag !== 'slot' && nd.tag !== 'style' && !tags.has(nd.tag) && PLAIN.has(nd.tag) && nd.kids.every(plain);
  };
  const rest = (nd) => `>${VOID.has(nd.tag) ? '' : `${nd.kids.map(html).join('')}</${nd.tag}>`}`;
  const html = (nd) => (nd.t === 't' ? escText(nd.data) : `<${nd.tag}${attrStr(nd.attrs)}${rest(nd)}`);
  for (const nd of kids) {
    if (nd.t === 'e' && nd.attrs.some((a) => a[0] === 'slot')) fallback('a named <slot> (light children with a slot attribute)');
    if (!(nd.t === 't' ? plain(nd) : nd.t === 'e' && plain(nd))) fallback('light children of a light-DOM component that are not plain text or elements (slot relocation)');
    if (nd.t === 't') segs[segs.length - 1] += '<!--^t@', segs.push(`-->${escText(nd.data)}`);
    else {
      segs[segs.length - 1] += `<${nd.tag}${attrStr(nd.attrs)} r:l="`;
      segs.push(`"${rest(nd)}`);
    }
  }
  return segs;
};

/** html -> tree of { t: 'e' | 't' | 'c', ... }. The compiler's output is well formed; whatever is not is a fallback. */
const parse = (html, tables = false) => {
  const root = [];
  const stack = [{ kids: root }];
  const top = () => stack[stack.length - 1];
  const n = html.length;
  let i = 0;
  let svg = 0; // depth inside <svg>
  if (/[\u0000-\u0008]/.test(html)) fallback('a control character in a template');
  while (i < n) {
    if (html.charCodeAt(i) !== 60) {
      let j = html.indexOf('<', i);
      if (j < 0) j = n;
      const raw = html.slice(i, j);
      if (TABLE_STRUCT.has(top().tag) && raw.trim() !== '') fallback('text in a table (the parser moves it out)');
      top().kids.push({ t: 't', data: decode(raw, false) });
      i = j;
    } else if (html.startsWith('<!--', i)) {
      const j = html.indexOf('-->', i + 4);
      if (j < 0) fallback('an unclosed comment');
      const data = html.slice(i + 4, j);
      const par = top().tag;
      if (data === 'rs' && (par === 'table' || par === 'colgroup')) fallback(`a part directly in <${par}>`);
      top().kids.push({ t: 'c', data, par: HOLE_CTX[par] });
      i = j + 3;
    } else if (html.charCodeAt(i + 1) === 47) {
      const j = html.indexOf('>', i);
      const name = html.slice(i + 2, j).trim();
      const cur = top();
      if (stack.length < 2 || cur.tag !== (svg ? name : name.toLowerCase())) fallback(`an end tag </${name}> that does not match`);
      stack.pop();
      if (cur.tag === 'svg') svg--;
      i = j + 1;
    } else {
      let j = i + 1;
      while (j < n && !/[\s/>]/.test(html[j])) j++;
      const raw = html.slice(i + 1, j);
      const tag = svg ? raw : raw.toLowerCase();
      if (!/^[a-zA-Z][a-zA-Z0-9-]*$/.test(raw)) fallback(`markup ${JSON.stringify(html.slice(i, i + 20))}`);
      const attrs = [];
      let rs = false;
      let selfClose = false;
      for (;;) {
        while (/\s/.test(html[j])) j++;
        if (html[j] === '>') {
          j++;
          break;
        }
        if (html[j] === '/') {
          selfClose = true;
          j++;
          continue;
        }
        if (j >= n) fallback('an unclosed tag');
        selfClose = false;
        let k = j;
        while (k < n && !/[\s=/>]/.test(html[k])) k++;
        const aname = svg || tag === 'svg' ? html.slice(j, k) : html.slice(j, k).toLowerCase();
        j = k;
        let value = '';
        if (html[j] === '=') {
          j++;
          if (html[j] === '"' || html[j] === "'") {
            const q = html[j];
            k = html.indexOf(q, j + 1);
            if (k < 0) fallback('an unclosed attribute');
            value = html.slice(j + 1, k);
            j = k + 1;
          } else {
            k = j;
            while (k < n && !/[\s>]/.test(html[k])) k++;
            value = html.slice(j, k);
            j = k;
          }
        }
        if (aname === 'rs') rs = true;
        else if (attrs.some((a) => a[0] === aname)) fallback('a repeated attribute');
        else if (!/^[a-zA-Z_:][-a-zA-Z0-9_:.]*$/.test(aname)) fallback(`attribute name ${JSON.stringify(aname)}`);
        else attrs.push([aname, decode(value, true)]);
      }
      const inSvg = svg > 0 || tag === 'svg';
      if (tables && tag === 'svg' && !svg && TABLE_STRUCT.has(top().tag)) tableShape(tag, top());
      if (inSvg) {
        if (tag === 'foreignObject' || tag === 'title' || tag === 'desc' || tag === 'script' || tag === 'style') fallback(`<${tag}> in svg`);
      } else if (tables && TABLE_TAGS.has(tag)) tableShape(tag, top());
      else if (!PLAIN.has(tag) && !tag.includes('-') && tag !== 'svg') fallback(`<${tag}> in a template`);
      else if (tables && TABLE_STRUCT.has(top().tag)) tableShape(tag, top());
      if (!inSvg && stack.some((e) => e.tag === 'p') && CLOSES_P.has(tag)) fallback(`<${tag}> inside <p>`);
      if (!inSvg && tag === 'a' && stack.some((e) => e.tag === 'a')) fallback('<a> inside <a>');
      if (!inSvg && stack.some((e) => e.tag === 'button') && tag === 'button') fallback('<button> inside <button>');
      const el = { t: 'e', tag, attrs, rs, kids: [], svg: inSvg };
      top().kids.push(el);
      i = j;
      if (inSvg ? selfClose : VOID.has(tag)) continue;
      if (tag === 'style') {
        const close = html.indexOf('</style', j);
        if (close < 0) fallback('an unclosed <style>');
        if (close > j) {
          const css = html.slice(j, close);
          if (DEFINED_RE.test(css)) MAYBE_DEFINED = true;
          el.kids.push({ t: 't', data: css, raw: true });
        }
        i = html.indexOf('>', close) + 1;
        continue;
      }
      if (tag === 'svg') svg++;
      stack.push(el);
    }
  }
  if (stack.length !== 1) fallback('an element that is never closed');
  return root;
};

// Op codes of a compiled program
const OPEN = 1, PART = 2, MARK = 3, TEXT = 4, CTXIN = 5, CTXOUT = 6;

const compile = (tmpl, page) => {
  if (tmpl.svg && tmpl.parts.some((p) => p[1] === 7)) fallback('<slot> in an svg template');
  // A template made of svg's children is parsed inside an <svg>, as the runtime does.
  const tree = tmpl.svg ? parse(`<svg>${tmpl.html}</svg>`)[0].kids : parse(tmpl.html, true);
  // A table row, cell or section at the top level of a template needs a parent to match (`TABLE_NEEDS`); nothing else may be there.
  let tt = '';
  for (const nd of tree) if (nd.t === 'e' && !nd.svg && TABLE_NEEDS[nd.tag]) tt = tt || TABLE_NEEDS[nd.tag];
  if (tt && !tree.every((nd) => nd.t === 'e' && TABLE_NEEDS[nd.tag] === tt)) fallback('a template mixing table rows or cells with other nodes');
  const hc = []; // marked index -> the context of the hole

  // Marked nodes in document order (elements and comments, as the runtime's TreeWalker 129).
  let M = 0;
  const number = (nodes) => {
    for (const nd of nodes) {
      if (nd.t === 'e') {
        if (nd.rs) nd.m = M++;
        number(nd.kids);
      } else if (nd.t === 'c' && nd.data === 'rs') {
        nd.m = M++;
        if (nd.par) hc[nd.m] = nd.par;
      }
    }
  };
  number(tree);
  const prog = [];
  let buf = '';
  const flush = () => {
    if (buf) prog.push(buf), (buf = '');
  };
  const partOf = new Map(); // marked index -> part indexes
  tmpl.parts.forEach(([m], i) => (partOf.get(m) || partOf.set(m, []).get(m)).push(i));
  const topIdx = new Map(tree.map((nd, i) => [nd, i]));
  const partTop = [];
  const pSvg = []; // for a node part: whether its parent element is svg, or null at the top of the template
  const cmps = []; // the component elements, in document order
  const cmpOfM = []; // marked index -> index in `cmps`
  const tagOfM = [];
  const svgOfM = [];
  const attrsOfM = [];
  const emit = (nd, parentRaw, par) => {
    const ti = topIdx.has(nd) ? topIdx.get(nd) : -1;
    if (nd.t === 't') {
      if (ti >= 0) {
        flush();
        prog.push({ k: TEXT, data: nd.data, top: ti });
      } else buf += parentRaw || nd.raw ? nd.data : escText(nd.data);
    } else if (nd.t === 'c') {
      if (nd.m !== undefined) {
        flush();
        for (const pi of partOf.get(nd.m) || []) {
          pSvg[pi] = par === null ? null : par.svg;
          // A `<slot>` outside shadow DOM: where the host's light children go (see `slotted`). Directly under the host it would also
          // give the host a `-s` class.
          if (tmpl.parts[pi][1] === 7 && ti >= 0) fallback('<slot> at the top level of a template (slot relocation)');
          if (tmpl.parts[pi][1] === 7 && par !== null && TABLE_STRUCT.has(par.tag)) fallback('<slot> in a table row or section (slot relocation)');
          prog.push(tmpl.parts[pi][1] === 7 ? { k: PART, i: pi, slot: tmpl.parts[pi][2] } : { k: PART, i: pi });
          partTop[pi] = ti >= 0;
        }
        prog.push({ k: MARK, m: nd.m, top: ti });
      } else if (ti >= 0) {
        flush();
        prog.push({ k: MARK, m: -1, top: ti, data: nd.data });
      } else if (nd.data !== '') buf += `<!--${nd.data}-->`;
    } else {
      const cmp = !nd.svg && tags.has(nd.tag);
      if (nd.m !== undefined) {
        tagOfM[nd.m] = nd.tag;
        svgOfM[nd.m] = nd.svg;
        attrsOfM[nd.m] = nd.attrs;
      }
      const dynamic = nd.m !== undefined || ti >= 0 || cmp;
      const raw = nd.tag === 'style';
      if (!dynamic) {
        buf += `<${nd.tag}${attrStr(nd.attrs)}>`;
      } else {
        flush();
        // The light children of a light-DOM component move into its <slot>: written where the slot is (see `emitFrame`).
        const light = cmp && nd.kids.length > 0 && !tags.get(nd.tag).__meta.shadow;
        const kids = light ? slotted(nd.kids) : undefined;
        let ci = -1;
        if (cmp) {
          ci = cmps.length;
          cmps.push({ tag: nd.tag, attrs: nd.attrs, kids: nd.kids, dyn: nd.m !== undefined, lt: undefined });
          if (nd.m !== undefined) cmpOfM[nd.m] = ci;
        }
        prog.push({ k: OPEN, tag: nd.tag, attrs: nd.attrs, m: nd.m === undefined ? -1 : nd.m, top: ti, ci, str: `<${nd.tag}${attrStr(nd.attrs)}`, co: null, cstr: '', kids });
        if (light) {
          buf += `</${nd.tag}>`;
          return;
        }
      }
      const kidsCtx = cmp && nd.kids.length > 0;
      if (kidsCtx) (flush(), prog.push({ k: CTXIN, ci: cmps.length - 1 }));
      if (!VOID.has(nd.tag) || nd.svg) {
        for (const kid of nd.kids) emit(kid, raw, nd);
        if (kidsCtx) (flush(), prog.push({ k: CTXOUT }));
        buf += `</${nd.tag}>`;
      }
    }
  };
  for (const nd of tree) emit(nd, false, null);
  flush();
  // The count of top-level nodes a build of this template has, apart from its top-level parts: with a host (`cH`), where a
  // text is a mark and a text, or without (`c0`).
  let cH = 0, c0 = 0;
  const tops = []; // the top-level parts
  for (const op of prog) {
    if (typeof op === 'string') continue;
    if (op.k === OPEN || op.k === MARK) {
      if (op.top >= 0) cH++, c0++;
    } else if (op.k === PART) {
      if (partTop[op.i]) tops.push(op.i);
    } else if (op.k === TEXT) {
      cH += op.data === '' ? 1 : 2;
      c0 += op.data === '' ? 0 : 1;
    }
  }
  return {
    cH,
    c0,
    tt,
    hc,
    tops,
    // A template with no component and no attribute part writes the same text around its values every time (see `emitSimple`).
    simple: cmps.length === 0 && tmpl.parts.length <= 24 && tmpl.parts.every(([, type]) => type === 0 || type === 2 || type === 5),
    fast: null,
    prog,
    T: tree.length,
    M,
    page,
    live: tmpl.parts.some(([, type]) => type === 2 || type >= 5),
    cmps,
    cmpOfM,
    tagOfM,
    svgOfM,
    attrsOfM,
    partTop,
    pSvg,
    svgTop: !!tmpl.svg,
  };
};
const compiled = (tmpl, page) => {
  let s = tmpl.s;
  if (s === null) {
    try {
      s = tmpl.s = compile(tmpl, page);
    } catch (e) {
      if (!(e instanceof Fallback)) throw e;
      s = tmpl.s = { fb: e.message };
    }
  }
  if (s.fb !== undefined) fallback(s.fb);
  return s;
};

// ---------------------------------------------------------------------------------------------
// Parts: the attribute side of a render (what the runtime's AttrPart, ClassPart, StylePart, EventPart do to an element)

const eventTypes = new Map();
const eventType = (name) => {
  let t = eventTypes.get(name);
  if (t === undefined) eventTypes.set(name, (t = eventTypeOf(name)));
  return t;
};
const eventTypeOf = (name) => {
  const lower = name.toLowerCase();
  if (name[2] === '-') return name.slice(3);
  if (WINDOW_ON.has(lower)) return lower.slice(2);
  return name[2].toLowerCase() + name.slice(3);
};

const classSet = (v) => {
  const s = new Set();
  if (!v) return s;
  if (typeof v === 'string') {
    for (const c of v.split(/\s+/)) if (c) s.add(c);
  } else {
    for (const k in v) if (v[k]) for (const c of k.split(/\s+/)) if (c) s.add(c);
  }
  return s;
};

// What happy-dom's CSSStyleDeclaration does with a declaration is its own (drops what it finds invalid, expands
// shorthands, adds units): only the cases verified against it are written here, the rest falls back.
const STYLE_KEYWORD = /^(?:[a-z]+(?:-[a-z]+)*|#[0-9a-fA-F]{3,8})$/;
const STYLE_LENGTH = /^(?:-?\d+(?:\.\d+)?(?:px|em|rem|%|vh|vw|ch|ex|pt)|auto|0px)$/;
const STYLE_PROPS = {
  color: STYLE_KEYWORD, 'background-color': STYLE_KEYWORD, display: STYLE_KEYWORD, cursor: STYLE_KEYWORD, position: STYLE_KEYWORD,
  'text-align': STYLE_KEYWORD, visibility: STYLE_KEYWORD, overflow: STYLE_KEYWORD, 'font-weight': /^(?:[a-z]+|[1-9]00)$/, 'text-decoration': STYLE_KEYWORD,
  'white-space': STYLE_KEYWORD, 'flex-direction': STYLE_KEYWORD, 'justify-content': STYLE_KEYWORD, 'align-items': STYLE_KEYWORD, 'pointer-events': STYLE_KEYWORD,
  width: STYLE_LENGTH, height: STYLE_LENGTH, 'min-width': STYLE_LENGTH, 'max-width': STYLE_LENGTH, 'min-height': STYLE_LENGTH, 'max-height': STYLE_LENGTH,
  top: STYLE_LENGTH, left: STYLE_LENGTH, right: STYLE_LENGTH, bottom: STYLE_LENGTH, 'font-size': STYLE_LENGTH, 'border-radius': STYLE_LENGTH,
  'margin-top': STYLE_LENGTH, 'margin-bottom': STYLE_LENGTH, 'margin-left': STYLE_LENGTH, 'margin-right': STYLE_LENGTH,
  'padding-top': STYLE_LENGTH, 'padding-bottom': STYLE_LENGTH, 'padding-left': STYLE_LENGTH, 'padding-right': STYLE_LENGTH,
  opacity: /^(?:0|1|0?\.\d+)$/, 'z-index': /^-?\d+$/,
};
const kebab = (k) => (k.includes('-') ? k : k.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`));
// `var(--name)` alone as a value is kept as written (verified against happy-dom, also on shorthands: `background: var(--x)`
// stays one declaration), but a shorthand and a longhand of one family collapse in the DOM (`background: var(--x);
// background-color: red` leaves one), so a family (the property's first word) with a `var()` declaration may have no other.
const STYLE_VAR = /^var\(--[A-Za-z_][\w-]*\)$/;
const STYLE_VAR_PROPS = new Set('background margin padding border border-color border-width border-style border-top border-right border-bottom border-left font outline box-shadow transition flex gap'.split(' '));
// A custom property set directly (`--brand: #fff`): one token, which the DOM keeps as written (a longer value may be rewritten).
const STYLE_CUSTOM = /^--[A-Za-z_][\w-]*$/;
const STYLE_CUSTOM_VALUE = /^(?:[A-Za-z0-9#%.+-]+|var\(--[A-Za-z_][\w-]*\))$/;
const styleFamily = (prop) => prop.split('-', 1)[0];
const styleDecl = (out, prop, value) => {
  const custom = STYLE_CUSTOM.test(prop);
  const v = typeof value === 'number' ? String(value) : value;
  const isVar = typeof v === 'string' && STYLE_VAR.test(v);
  const re = custom ? STYLE_CUSTOM_VALUE : isVar ? (STYLE_PROPS[prop] || STYLE_VAR_PROPS.has(prop) ? STYLE_VAR : null) : STYLE_PROPS[prop];
  if (!re || typeof v !== 'string' || !re.test(v)) fallback(`style ${prop}: ${String(value).slice(0, 30)}`);
  if (typeof value === 'number' && !custom && prop !== 'opacity' && prop !== 'z-index') fallback(`style ${prop} as a number`);
  if (out.some((d) => d.startsWith(`${prop}:`))) fallback('a repeated style property');
  if (!custom) {
    const fam = styleFamily(prop);
    if (out.some((d) => !d.startsWith('--') && styleFamily(d.slice(0, d.indexOf(':'))) === fam && (isVar || d.includes(': var(')))) fallback(`style ${prop} next to a var() of its shorthand family`);
  }
  out.push(`${prop}: ${v};`);
};
const styleText = (v) => {
  const out = [];
  if (typeof v === 'string') {
    for (const d of v.split(';')) {
      if (!d.trim()) continue;
      const i = d.indexOf(':');
      if (i <= 0) fallback('a style declaration without a colon');
      styleDecl(out, d.slice(0, i).trim(), d.slice(i + 1).trim());
    }
  } else if (v && typeof v === 'object') {
    for (const k in v) {
      const x = v[k];
      if (x === '' || x == null) continue;
      styleDecl(out, kebab(k), x);
    }
  } else if (v != null && v !== '' && v !== false) fallback('a style value');
  return out.join(' ');
};

/** Applies an element's attribute changes, in order, to its static attributes. */
const applyOps = (attrs, ops) => {
  const list = attrs.map((a) => [a[0], a[1]]);
  for (const op of ops) {
    const i = list.findIndex((a) => a[0] === (op[0] === 'c' ? 'class' : op[1]));
    if (op[0] === 'r') {
      if (i >= 0) list.splice(i, 1);
    } else if (op[0] === 'f') {
      // removeAttribute for `false`, only when the attribute is empty
      if (i >= 0 && list[i][1] === '') list.splice(i, 1);
    } else if (op[0] === 'a') {
      if (i >= 0) list[i][1] = op[2];
      else list.push([op[1], op[2]]);
    } else if (op[0] === 'c') {
      // classList.add
      if (i < 0) list.push(['class', op[1]]);
      else if (!list[i][1].split(/\s+/).includes(op[1])) list[i][1] = list[i][1] ? `${list[i][1]} ${op[1]}` : op[1];
    }
  }
  return list;
};

// The element properties an attribute part sets as a property, and what they write: the verified cases (the tags
// are the ones whose property is reflected the same way by happy-dom; anything else falls back).
const STRING_PROPS = { id: null, title: null, lang: null, slot: null, role: null, href: ['a'], src: ['img'], alt: ['img'], placeholder: ['input'], name: ['input', 'button'], target: ['a'], rel: ['a'] };
const BOOLEAN_PROPS = { hidden: null, disabled: ['button', 'input'] };
const NUMBER_PROPS = { width: ['img'], height: ['img'] };
const hasProp = (tag, name) => ELEMENT_PROPS.has(name) || (TAG_PROPS[tag] !== undefined && TAG_PROPS[tag].has(name));

/**
 * `AttrPart.set(v)` (v is not undefined): a property when the element has it, an attribute otherwise. `inst` is
 * the component whose element it is, if it is one; `ops` collects the attribute changes of a native element.
 */
const setAttr = (ops, tag, inst, svg, name, v, H) => {
  const complex = v != null && (typeof v === 'object' || typeof v === 'function');
  if (complex && H) H.__live++;
  // A member of the component: its setter. Anything else of a component's element is a native element's attribute.
  if (inst && name in inst.constructor.__meta.members) {
    const cur = inst[name];
    inst[name] = v == null && typeof cur === 'string' ? '' : v;
    return;
  }
  const prop = !svg && name !== 'list' && name !== 'type' && name !== 'form' && hasProp(tag, name);
  if (prop || complex) {
    // An object is a JS property of the element that is not written out; a scalar must be a property known to be written as below.
    if (!prop) return;
    if (complex) fallback(`an object for the property ${name} of <${tag}>`);
    if (name in STRING_PROPS && (STRING_PROPS[name] === null || STRING_PROPS[name].includes(tag))) ops.push(['a', name, v == null ? '' : String(v)]);
    else if (name in BOOLEAN_PROPS && (BOOLEAN_PROPS[name] === null || BOOLEAN_PROPS[name].includes(tag))) ops.push(v ? ['a', name, ''] : ['r', name]);
    else if (name in NUMBER_PROPS && NUMBER_PROPS[name].includes(tag) && (typeof v === 'number' ? Number.isInteger(v) && v >= 0 : /^\d+$/.test(v))) ops.push(['a', name, String(v)]);
    else fallback(`the property ${name} of <${tag}>`);
    return;
  }
  const attr = svg ? name : name.toLowerCase();
  if (/[\u0000-\u0008]/.test(attr)) fallback('a control character in an attribute name');
  if (v == null) ops.push(['r', attr]);
  else if (v === false) ops.push(['f', attr]);
  else ops.push(['a', attr, v === true ? '' : String(v)]);
};

const isSignal = (v) => v !== null && typeof v === 'object' && ((typeof v.peek === 'function' && typeof v.subscribe === 'function') || (globalThis.__RS_SIGNALS__ !== undefined && globalThis.__RS_SIGNALS__.is(v)));

/** One part of a spread (`{...props}`): the part kind its key names. */
const setSpread = (ops, tag, inst, svg, obj, H) => {
  obj = obj || {};
  for (const k in obj) {
    const v = obj[k];
    if (k === 'class' || k === 'className') for (const c of classSet(v)) ops.push(['c', c]);
    else if (k === 'style') {
      if (v !== undefined) styleOp(ops, v);
    } else if (k === 'ref') {
      if (v) v(REF);
    } else if (k === 'key' || k === 'children') {
      continue;
    } else if (/^on[A-Z-]/.test(k)) {
      // An EventPart made by a spread is not recorded for resuming (see SpreadPart in runtime.js).
      if (v && inst) addListener(inst, eventType(k), v);
      else if (v) RC.listen[eventType(k)] = (RC.listen[eventType(k)] | 0) + 1;
    } else if (v !== undefined) setAttr(ops, tag, inst, svg, k, v, H);
  }
};

const addListener = (inst, type, fn) => {
  inst.addEventListener(type, fn);
  RC.listen[type] = (RC.listen[type] | 0) + 1;
};

const styleOp = (ops, v) => {
  if (ops.some((o) => o[0] === 'a' && o[1] === 'style')) fallback('two style parts on one element');
  const text = styleText(v);
  if (text) ops.push(['a', 'style', text]);
};

// ---------------------------------------------------------------------------------------------
// Phase A: the values of a template's parts (claims, props, attributes), and its component instances. Phase B,
// further down, writes the markup, which is where the components run (they connect in the order the DOM
// connects them, which is not the order their parts are set).

/** A template instance: what `instantiate` and `update` of runtime.js make. */
class Frame {
  constructor(s, H, base) {
    this.$k = 1;
    this.s = s;
    this.H = H;
    this.base = base;
    this.insts = null;
    this.ops = null;
    this.rse = null;
    this.ph = null;
    this.cnt = 0;
    this.el = null;
    this.wrapped = false;
  }
}
/** A keyed list (`setList`): the claims of its entries and what each one renders. */
class List {
  constructor(H) {
    this.$k = 2;
    this.H = H;
    this.starts = null;
    this.marks = null;
    this.items = null;
    this.cnt = 0;
    this.cand = false;
    this.last = 0;
    this.k = -1;
    this.conn = false;
    this.pieces = null;
    this.eids = [];
    this.elide = false;
  }
}
/** The number of top-level nodes of what was just built: what `serializeKids` counts. */
let CNT = 0;

const newInstance = (tag, attrs) => {
  const inst = new (tags.get(tag))();
  // The element's own attributes are its observed attributes.
  if (attrs.length) {
    const meta = inst.constructor.__meta;
    for (const [a, val] of attrs) {
      const nm = meta.attrs[a];
      if (nm !== undefined) {
        const des = meta.deserializers[nm];
        inst[nm] = des ? inst[des[0]](val, nm) : val;
      }
    }
  }
  return inst;
};

const opsOf = (f, m) => (f.ops ||= new Array(f.s.M))[m] ||= [];

// A scoped component with style modes: its templates' `sc-<tag>` (and `-s`) classes become the mode's scope, as the runtime's `rescope`.
const TAG_RE = /<([a-zA-Z][^\s>/]*)((?:[^>"']|"[^"]*"|'[^']*')*)>/g;
const stamp = (html, sc) =>
  html.replace(TAG_RE, (_, tag, rest) => (/ class="/.test(rest) ? `<${tag}${rest.replace(/ class="([^"]*)"/, (_, c) => ` class="${c} ${sc}"`)}>` : `<${tag} class="${sc}"${rest}>`));
const rescope = (tmpl, H) => {
  if (H === null || H === undefined) return tmpl;
  const m = H.constructor.__meta;
  if (!m.scoped || !m.style) return tmpl;
  // A template from another module than the component's carries no `sc-` class: it takes the host's scope.
  const own = (tmpl.$o ??= / class="(?:[^"]* )?sc-/.test(tmpl.html));
  if (own && !m.$hasModes) return tmpl;
  const sc = H.__sc;
  if (!sc) return tmpl;
  const old = (m.$old ||= `sc-${m.tag}`);
  if (own && sc === old) return tmpl;
  return ((tmpl.$m ||= {})[sc] ||= {
    ...tmpl,
    s: null,
    html: own
      ? tmpl.html.replace(/ class="([^"]*)"/g, (_, c) => ` class="${c.split(' ').map((k) => (k === old ? sc : k === `${old}-s` ? `${sc}-s` : k)).join(' ')}"`)
      : stamp(tmpl.html, sc),
  });
};

const build = (tmpl, vals, H, offset, ctx = '') => {
  tmpl = rescope(tmpl, H);
  const s = tmpl.s !== null && tmpl.s.fb === undefined ? tmpl.s : compiled(tmpl, false);
  if (s.tt !== ctx) fallback('a table row, cell or section outside the parent it needs, or something else where it goes');
  if (SP_LEARN && SP_LEARN_OK && H !== null && (tmpl.host || !spTmplInfo(tmpl, s))) SP_LEARN_OK = false;
  const parts = tmpl.parts;
  const base = H ? H.__seq : 0;
  const f = new Frame(s, H, base);
  if (H !== null && H.__first === null) H.__first = f;
  if (H) {
    H.__seq += s.T + s.M;
    if (s.live) H.__live++;
  }
  // The first use of a template parses it, which constructs its components once before the clones are made (happy-dom
  // does, and a constructor with a side effect shows it). A page is parsed inert, and its components are constructed
  // when it is appended, all before any of them connects.
  if (s.cmps.length && !s.page && !tmpl.prepared) {
    tmpl.prepared = true;
    for (const c of s.cmps) newInstance(c.tag, c.attrs);
  }
  if (s.cmps.length) {
    f.insts = new Array(s.cmps.length);
    for (let k = 0; k < s.cmps.length; k++) {
      const inst = (f.insts[k] = newInstance(s.cmps[k].tag, s.cmps[k].attrs));
      inst.__lt = s.cmps[k];
      // The page a `render.page` renders: its properties are set before it connects.
      if (RC.init !== null && s.page && RC.init(s.cmps[k].tag, inst)) RC.pageHost = inst;
    }
  }
  const n = parts.length;
  if (n) {
    f.ph = new Array(n);
    f.pc = new Array(n);
  }
  for (let i = 0; i < n; i++) {
    const part = parts[i];
    const m = part[0];
    const type = part[1];
    const name = part[2];
    const v = vals[i + offset];
    if (isSignal(v)) fallback('a signal bound to a part');
    const inst = m >= 0 && f.insts !== null && s.cmpOfM[m] !== undefined ? f.insts[s.cmpOfM[m]] : undefined;
    switch (type) {
      case 0:
        if (v === null || v === undefined || v === false || v === true) {
          f.ph[i] = '';
          f.pc[i] = 0;
        } else if (typeof v !== 'object') {
          if (s.hc[m]) fallback('text in a table row or section');
          // A text. With a host it takes a claim, which `pc` holds above the count (1 or 2): `claim * 4 + count`.
          const str = typeof v === 'number' ? String(v) : escText(String(v));
          const c = str === '' ? 1 : 2;
          f.ph[i] = str;
          f.pc[i] = H ? (H.__seq++ << 2) | c : c;
        } else {
          // The namespace an h() vnode in this part gets: that of the element the part is in (`setH` in runtime.js).
          const outer = SVGP;
          const here = s.pSvg[i];
          SVGP = here == null ? s.svgTop || outer : here;
          try {
            f.ph[i] = buildValue(v, H, false, s.hc[m]);
          } finally {
            SVGP = outer;
          }
          f.pc[i] = CNT;
        }
        break;
      case 1:
        if (v !== undefined) {
          // A member of a component is set through its setter, and leaves no attribute change.
          const meta = inst !== undefined ? inst.constructor.__meta : undefined;
          const x = meta !== undefined ? meta.slotOf[name] : undefined;
          const mem = x !== undefined ? meta.members[name] : undefined;
          if (mem !== undefined && (inst.__f & CONNECTED_ONCE) === 0) {
            // A member before the first connect: its setter only stores the parsed value, which is done here without the accessor.
            if (H !== null && v !== null && (typeof v === 'object' || typeof v === 'function')) H.__live++;
            const flags = mem[0];
            const val = v === null && typeof inst.__v[x] === 'string' ? '' : v;
            inst.__v[x] = flags & PROP ? parseProp(val, flags) : val;
          } else if (inst !== undefined && name in inst.constructor.__meta.members) {
            if (H !== null && v !== null && (typeof v === 'object' || typeof v === 'function')) H.__live++;
            const cur = inst[name];
            inst[name] = v === null && typeof cur === 'string' ? '' : v;
          } else setAttr(opsOf(f, m), s.tagOfM[m], inst, s.svgOfM[m], name, v, H);
        }
        break;
      case 2: {
        if (H === null) throw new Error('stencilrs: an event handler in a <Dynamic> body (or a page markup) has no component to wake; put it in a component');
        const type = eventType(name);
        const evs = (H.__evs ||= []);
        if (!evs.includes(type)) evs.push(type);
        const rse = (f.rse ||= [])[m];
        if (rse === undefined) f.rse[m] = type;
        else if (!rse.split(',').includes(type)) f.rse[m] = `${rse},${type}`;
        if (v) {
          if (inst) inst.addEventListener(type, v);
          RC.listen[type] = (RC.listen[type] | 0) + 1;
        }
        break;
      }
      case 3:
        for (const c of classSet(v)) opsOf(f, m).push(['c', c]);
        break;
      case 4:
        if (v != null && v !== '') {
          if (s.attrsOfM[m].some((a) => a[0] === 'style')) fallback('a style part on an element with a style attribute');
          styleOp(opsOf(f, m), v);
        }
        break;
      case 5:
        // `fn(el)`: the element is not here, and using it falls back.
        if (v) v(REF);
        break;
      case 6:
        setSpread(opsOf(f, m), s.tagOfM[m], inst, s.svgOfM[m], v, H);
        break;
      case 7:
        // A `<slot>` outside shadow DOM: the light children go before its marker (see `emitFrame`). Its own fallback content is not modelled.
        if (v !== null && v !== undefined) fallback('<slot> with fallback content (slot relocation)');
        f.ph[i] = '';
        f.pc[i] = 0;
        break;
      default:
        fallback(`part type ${type}`);
    }
  }
  // The count of top-level nodes (for list skips).
  let cnt = H ? s.cH : s.c0;
  const tops = s.tops;
  for (let p = 0; p < tops.length; p++) {
    const c = f.pc[tops[p]];
    cnt += typeof f.ph[tops[p]] === 'string' ? c & 3 : c;
  }
  f.cnt = cnt;
  return f;
};

/** Whether the element a value is written into is an svg element (not <foreignObject>): where an h() vnode is made. */
let SVGP = false;
const VNODE_NO_SVG = new Set(['foreignObject', 'title', 'desc', 'script', 'style']);

/** An element made by `h()` called directly (`setH` of runtime.js): its element and marker claims, its props, then its children as a list. */
class Elem {
  constructor(H, tag, a, b, ops, kids) {
    this.$k = 4;
    this.H = H;
    this.tag = tag;
    this.a = a;
    this.b = b;
    this.ops = ops;
    this.kids = kids;
  }
}
const buildH = (v, H, conn) => {
  const tag = v.tag;
  if (typeof tag !== 'string') fallback('an h() vnode with a tag that is not a string');
  if (H === null) fallback('an h() vnode outside a component');
  if (tag === Fragment) fallback('h(Fragment)');
  const svg = tag === 'svg' || SVGP;
  if (svg) {
    if (!/^[a-zA-Z][a-zA-Z0-9]*$/.test(tag) || VNODE_NO_SVG.has(tag) || VOID.has(tag) || PLAIN.has(tag) && tag !== 'a') fallback(`<${tag}> in an h() vnode in svg`);
  } else if (tag.includes('-')) fallback(`the custom element <${tag}> in an h() vnode`);
  else if (!PLAIN.has(tag) || tag === 'style' || tag === 'slot' || VOID.has(tag)) fallback(`<${tag}> in an h() vnode`);
  const props = v.props;
  for (const k in props) {
    const x = props[k];
    if (k === 'key' || k === 'children') continue;
    if (k === 'ref') fallback('a ref on an h() vnode');
    if (/^on[A-Z-]/.test(k)) fallback(`the event handler ${k} on an h() vnode`);
    if (k === 'style' && svg) fallback('a style on an svg h() vnode');
    if (k === 'class' || k === 'className' || k === 'style') {
      if (typeof x === 'function' || typeof x === 'symbol' || typeof x === 'bigint') fallback(`the ${k} of an h() vnode`);
    } else if (x !== null && typeof x !== 'string' && typeof x !== 'number' && typeof x !== 'boolean' && x !== undefined) fallback(`the prop ${k} of an h() vnode is not a plain value`);
  }
  const children = v.children;
  for (let i = 0; i < children.length; i++) {
    const c = children[i];
    if (c !== null && c !== undefined && typeof c !== 'string' && typeof c !== 'number' && typeof c !== 'boolean' && !(typeof c === 'object' && c.$h === 1)) fallback('an h() vnode child that is not text or a vnode');
  }
  // claim the element and its marker, then the props (no claims), then the children
  const a = H.__seq++;
  const b = H.__seq++;
  H.__live++; // its props may hold handlers and refs, which the client must run
  const ops = [];
  setSpread(ops, tag, undefined, svg, props, H);
  // A scoped component's styled elements get its scope class after the props.
  const m = H.constructor.__meta;
  if (m.style && m.scoped && H.__sc) ops.push(['c', H.__sc]);
  const outer = SVGP;
  SVGP = svg; // <foreignObject> is a fallback: the children of an svg element are svg
  let kids;
  try {
    kids = buildList(children, H, conn);
  } finally {
    SVGP = outer;
  }
  CNT = 1;
  return new Elem(H, tag, a, b, ops, kids);
};

/** What `NodePart.set` makes of a value: text (a string, already written), a template, or a list. */
const buildValue = (v, H, conn = false, ctx = '') => {
  if (v == null || v === false || v === true) {
    CNT = 0;
    return '';
  }
  if (typeof v === 'object') {
    if (SP_LEARN && v.$t === undefined && !Array.isArray(v)) SP_LEARN_OK = false;
    if (v.$h === 1) {
      if (ctx) fallback('an h() vnode in a table row or section');
      return buildH(v, H, conn);
    }
    if (v.$t !== undefined) {
      const f = build(v.$t, v.v, H, 0, ctx);
      CNT = f.cnt;
      return f;
    }
    if (Array.isArray(v)) return buildList(v, H, conn, ctx);
    // A `<Dynamic>` of a @Page (page.js): a part the server renders per request. It takes no claim, so what is around it is numbered as if it was not there.
    if (v.$d === 1) return hole(v, H);
  }
  if (ctx) fallback('text in a table row or section');
  const s = escText(String(v));
  // text: its own claim, and a `<!--^t<n>-->` mark before it
  const n = H ? H.__seq++ : 0;
  CNT = s === '' ? 1 : 2;
  return H ? new Text(n, s, H) : s;
};
/** A `<Dynamic>` met by a render: `k` is its order of appearance (what `render.page` and `render.holes` agree on). */
class Hole {
  constructor(k, d) {
    this.$k = 6;
    this.k = k;
    this.d = d;
  }
}
const hole = (d, H) => {
  if (RC === null || !RC.holes) return fallback('<Dynamic> outside of a render of a page');
  if (H !== RC.pageHost) throw new Error('stencilrs: <Dynamic> is only allowed in the render() of the @Page component, not in a component it uses');
  if (RC.inList > 0) throw new Error('stencilrs: <Dynamic> cannot be inside a list: a hole\'s identity would depend on the data');
  CNT = 0;
  RC.holes.push(d);
  return new Hole(RC.holes.length - 1, d);
};
class Text {
  constructor(n, s, H) {
    this.$k = 3;
    this.n = n;
    this.s = s;
    this.H = H;
  }
}

/** `setList` on a first render: every entry claims a start text and a marker, then entries are built last to first. */
const buildList = (items, H, conn, ctx = '') => {
  const len = items.length;
  if (H === null) {
    // No component owns it (a tagless part): nothing to claim, so the entries are only written one after the other.
    const seq = { $k: 5, a: new Array(len) };
    let total = 0;
    for (let i = 0; i < len; i++) {
      seq.a[i] = buildValue(items[i], null);
      total += CNT;
    }
    CNT = total;
    return seq;
  }
  const list = new List(H);
  if (!len) {
    CNT = 0;
    return list;
  }
  const live = H.__live;
  const a = H.__seq;
  if (RC.holes) RC.inList++;
  list.starts = new Array(len);
  list.marks = new Array(len);
  for (let i = 0; i < len; i++) {
    list.starts[i] = H.__seq++;
    list.marks[i] = H.__seq++;
  }
  // A list written straight into a connected parent connects each entry as it is made (so, last to first); inside a
  // template that is not connected yet, the entries connect when the template does, first to last (`emitList`).
  list.items = new Array(len);
  const lists = (RC.cid === true || RC.cid === 'lists') && RC.resume;
  if (lists) list.pieces = new Array(len);
  let total = 0;
  for (let i = len - 1; i >= 0; i--) {
    const piece = buildValue(items[i], H, conn, ctx);
    if (lists) {
      list.pieces[i] = piece;
      if (i > 0 && piece instanceof Frame) piece.el = list;
    }
    total += CNT + 2;
    if (conn) emitValue(piece, (list.items[i] = []));
    else list.items[i] = piece;
  }
  list.conn = conn;
  if (RC.holes) RC.inList--;
  // `~<last claim>:<nodes>` on the first start mark: the client steps over a list nothing in it has to run. Whether
  // every component in it resumes is known once they have rendered (the numbering pass).
  list.cand = H.__live === live && RC.resume && H.__rc === 1;
  list.last = H.__seq - 1;
  list.total = total;
  void a;
  CNT = total;
  return list;
};

// ---------------------------------------------------------------------------------------------
// Phase B: the markup, as a list of pieces. What the numbering pass fills in later (a component's `s-rs`, the id of the
// component that claimed a node, the start and end of a list) is a marker among them: a number, `val * 16 + kind`. A
// piece is a string, a marker, or a list of pieces (a component's content, written before its host's tag is).

const M_HOST = 1, M_LISTSTART = 2, M_LISTEND = 3, M_DOT = 4, M_COLON = 5, M_HOLE = 8;
// compactIds: what a regular list leaves out of its entries 1.. (see `elidable`) is a marker with an index into `RC.elv`
// (the text as the server writes it for a list that is not regular); the numbering pass writes that text back, and blanks it
// when the list is kept as the server left it (`~`).
const M_EO = 7;
// The id of the component (a host's light children are marked `@id`, see `slotted`).
const M_ID = 6;
const mark = (kind, val) => val * 16 + kind;

/** One or two claim numbers of a node, as `marks` writes them: bare for the component the node is written in, else with its id. Pushes what is complete to `w`, returns the rest. */
const claims = (w, buf, H, a, b, kind) => {
  if (H === CTX) return b === undefined ? buf + a : `${buf}${a},${b}`;
  const m = mark(kind, H.__idx);
  if (b === undefined) {
    w.push(buf, m);
    return String(a);
  }
  w.push(buf, m);
  const first = `${a},`;
  w.push(first, m);
  return String(b);
};

/** Writes a string piece: onto the one before it when that is a string too (the output is the same, the walk has fewer pieces). */
const put = (w, str) => {
  if (str === '') return;
  const n = w.length;
  if (n !== 0 && typeof w[n - 1] === 'string') w[n - 1] += str;
  else w.push(str);
};

const emitValue = (p, w) => {
  if (typeof p === 'string') put(w, p);
  else if (p === null || p === undefined) return;
  else if (p.$k === 1) emitFrame(p, w);
  else if (p.$k === 2) emitList(p, w);
  else if (p.$k === 3) put(w, claims(w, '<!--^t', p.H, p.n, undefined, M_DOT) + `-->${p.s}`);
  else if (p.$k === 4) {
    // `<tag attrs r:n="a">` the children, then the marker, which is the last child
    put(w, claims(w, `<${p.tag}${attrStr(applyOps([], p.ops))} r:n="`, p.H, p.a, undefined, M_DOT) + '">');
    emitValue(p.kids, w);
    put(w, claims(w, '<!--^', p.H, p.b, undefined, M_DOT) + `--></${p.tag}>`);
  } else if (p.$k === 6) {
    if (RC.place) w.push(mark(M_HOLE, p.k));
  } else if (p.$k === 5) for (let i = 0; i < p.a.length; i++) emitValue(p.a[i], w);
};

/**
 * A regular list (compactIds, resuming): every entry is one element, written by the same kind of template, and the claim
 * numbers of its start text, its marker and its element are what the client can compute from the first entry's: the starts
 * and markers are `a + 2i` and `a + 2i + 1`, and the element's claims are the first entry's minus `q * i`, where `q` is the
 * claims each entry took (entries are built last to first). The client (`expandList` in runtime.js) writes them back.
 * Anything else keeps every mark.
 */
const elidable = (list) => {
  const fr = list.pieces;
  const H = list.H;
  const len = fr ? fr.length : 0;
  if (len < 2 || H !== CTX) return false;
  const a = list.starts[0];
  const span = list.last - a + 1;
  if (span % len !== 0 || span / len < 3) return false;
  const q = span / len - 2;
  let x0 = null;
  for (let i = 0; i < len; i++) {
    const f = fr[i];
    if (!(f instanceof Frame) || f.H !== H || f.cnt !== 1 || (i > 0 && !f.wrapped)) return false;
    const s = f.s;
    const op = (s.topOp ??= s.prog.find((o) => typeof o !== 'string' && o.k === OPEN && o.top >= 0) || null);
    if (op === null) return false;
    const x = f.base + op.top;
    const y = op.m >= 0 ? f.base + s.T + op.m : -1;
    if (i === 0) x0 = [x, y];
    else if (x !== x0[0] - q * i || (y !== -1 ? y !== x0[1] - q * i : x0[1] !== -1)) return false;
  }
  return true;
};

const emitList = (list, w) => {
  const items = list.items;
  if (items === null) return;
  const H = list.H;
  const len = items.length;
  let k = -1;
  if (list.cand) {
    k = RC.lists.push(list) - 1;
    list.k = k;
  }
  // Entries that were not connected as they were made connect now, first to last.
  let bodies = items;
  if (!list.conn) {
    bodies = new Array(len);
    for (let i = 0; i < len; i++) emitValue(items[i], (bodies[i] = []));
  }
  const el = k >= 0 && list.pieces !== null && elidable(list);
  list.elide = el;
  if (el) {
    // Entry 0 whole; then, between two bodies, the marker of the entry before and the start of the next, in one piece.
    let buf = claims(w, '<!--^t', H, list.starts[0], undefined, M_DOT);
    w.push(buf, mark(M_LISTSTART, k));
    w.push('-->', bodies[0]);
    buf = claims(w, '<!--^', H, list.marks[0], undefined, M_DOT);
    w.push(buf + '-->');
    for (let i = 1; i < len; i++) {
      // As a number, until the pass needs the text (`elvText`): the start of the entry, negated when no marker precedes it.
      list.eids.push(RC.elv.push(i > 1 ? list.starts[i] : -list.starts[i]) - 1);
      w.push('', mark(M_EO, RC.elv.length - 1));
      for (let k = 0, b = bodies[i]; k < b.length; k++) w.push(b[k]);
    }
    list.eids.push(RC.elv.push(`<!--^${list.marks[len - 1]}-->`) - 1);
    w.push('', mark(M_EO, RC.elv.length - 1));
  } else {
    for (let i = 0; i < len; i++) {
      let buf = claims(w, '<!--^t', H, list.starts[i], undefined, M_DOT);
      if (i === 0 && k >= 0) {
        w.push(buf, mark(M_LISTSTART, k));
        buf = '';
      }
      w.push(buf + '-->', bodies[i]);
      buf = claims(w, '<!--^', H, list.marks[i], undefined, M_DOT);
      w.push(buf + '-->');
    }
  }
  if (k >= 0) w.push('', mark(M_LISTEND, k));
};

/**
 * `build` and `emitFrame` in one for a template `emitSimple` has already made the segments of, when the values are texts:
 * the claims are in the segments, so a render only counts them, collects the texts and joins. Returns false (nothing done)
 * when it does not apply.
 */
const SCRATCH = [];
const quick = (tmpl, vals, H, offset, w) => {
  tmpl = rescope(tmpl, H);
  const s = tmpl.s;
  if (s === null || !s.simple || s.fast === null || s.fb !== undefined || H !== CTX) return false;
  if (SP_LEARN && SP_LEARN_OK && (tmpl.host || !spTmplInfo(tmpl, s))) SP_LEARN_OK = false;
  const parts = tmpl.parts;
  const n = parts.length;
  let mask = 0;
  for (let i = 0; i < n; i++) {
    const v = vals[i + offset];
    if (v === null || v === undefined || v === false || v === true) continue;
    if (typeof v === 'object') return false;
    if (parts[i][1] === 0) mask |= 1 << i;
  }
  const base = H.__seq;
  const e = s.fast.get(base * 16777216 + mask);
  if (e === undefined || e === false) return false;
  H.__seq += s.T + s.M;
  if (s.live) H.__live++;
  for (let i = 0; i < n; i++) {
    const part = parts[i];
    const v = vals[i + offset];
    switch (part[1]) {
      case 0:
        if ((mask >> i) & 1) {
          SCRATCH[i] = typeof v === 'number' ? String(v) : escText(String(v));
          H.__seq++;
        }
        break;
      case 2: {
        const type = eventType(part[2]);
        const evs = (H.__evs ||= []);
        if (!evs.includes(type)) evs.push(type);
        if (v) RC.listen[type] = (RC.listen[type] | 0) + 1;
        break;
      }
      default:
        if (v) v(REF);
    }
  }
  const segs = e.segs;
  const order = e.order;
  let str = segs[0];
  for (let k = 0; k < order.length; k++) str = str + SCRATCH[order[k]] + segs[k + 1];
  put(w, str);
  return true;
};

/**
 * A frame of a template with no component and no attribute part, whose values are all texts, written in its own component's
 * context: the markup is the same every time but for the texts, so the text around them is made once per (claim base, which
 * parts are texts), by running `emitFrame` with a placeholder (U+0001, which no text or template can hold) for each text.
 * A frame is then its text and its values, in a few concatenations instead of a program. Returns false when it does not apply.
 */
const SENTINEL = '\u0001';
let MAKING = false;
const emitSimple = (f, s, w) => {
  const ph = f.ph;
  const n = ph === null ? 0 : ph.length;
  let mask = 0;
  for (let i = 0; i < n; i++) {
    const v = ph[i];
    if (v === undefined) continue;
    if (typeof v !== 'string') return false;
    if (f.pc[i] > 3) mask |= 1 << i;
  }
  const key = f.base * 16777216 + mask;
  let cache = s.fast;
  if (cache === null) cache = s.fast = new Map();
  let e = cache.get(key);
  if (e === undefined) {
    if (cache.size >= 64) return false;
    cache.set(key, (e = segmentsOf(f, s, mask)));
  }
  if (e === false) return false;
  const segs = e.segs;
  const order = e.order;
  let str = segs[0];
  for (let k = 0; k < order.length; k++) str = str + ph[order[k]] + segs[k + 1];
  put(w, str);
  return true;
};
const segmentsOf = (f, s, mask) => {
  const order = [];
  const ph = new Array(f.ph === null ? 0 : f.ph.length);
  for (const op of s.prog) {
    if (typeof op === 'string' || op.k !== PART) continue;
    if ((mask >> op.i) & 1) {
      order.push(op.i);
      ph[op.i] = SENTINEL;
    } else ph[op.i] = '';
  }
  const t = new Frame(s, f.H, f.base);
  t.ph = ph;
  t.pc = f.pc;
  t.rse = f.rse;
  t.ops = f.ops;
  const out = [];
  MAKING = true;
  try {
    emitFrame(t, out);
  } finally {
    MAKING = false;
  }
  if (out.length !== 1 || typeof out[0] !== 'string') return false;
  const segs = out[0].split(SENTINEL);
  return segs.length === order.length + 1 ? { segs, order } : false;
};

const emitFrame = (f, w) => {
  const s = f.s;
  const H = f.H;
  if (s.simple && H !== null && H === CTX && f.el === null && !MAKING && emitSimple(f, s, w)) return;
  const prog = s.prog;
  let buf = '';
  let saved = null;
  for (let p = 0; p < prog.length; p++) {
    const op = prog[p];
    if (typeof op === 'string') {
      buf += op;
      continue;
    }
    switch (op.k) {
      case OPEN: {
        let ops = op.m >= 0 && f.ops ? f.ops[op.m] : undefined;
        // A part that only set a component's property leaves an empty list: no attribute changes.
        if (ops !== undefined && ops.length === 0) ops = undefined;
        let res = null;
        if (op.ci >= 0) {
          res = f.insts[op.ci];
          if (op.kids !== undefined) res.__kids = op.kids;
          renderComponent(res);
          if (op.kids !== undefined && res.__took === 0) fallback('light children in a component that renders no <slot> for them (slot relocation)');
        }
        // Two writers of `style` (the parent's part or attribute, and <Host>) merge their declarations in the DOM.
        if (res && (ops || op.attrs.length) && res.__ops.some((o) => o[0] === 'a' && o[1] === 'style') && ((ops && ops.some((o) => o[0] === 'a' && o[1] === 'style')) || op.attrs.some((a) => a[0] === 'style'))) fallback('style set by a parent and by <Host>');
        let str;
        if (!ops && !(res && res.__ops.length)) str = op.str;
        else if (res && !ops && !op.attrs.length && res.__co) str = op.co === res.__co ? op.cstr : ((op.co = res.__co), (op.cstr = `<${op.tag} class="${res.__co}"`));
        else str = `<${op.tag}${attrStr(applyOps(op.attrs, res ? (ops ? ops.concat(res.__ops) : res.__ops) : ops))}`;
        buf += str;
        if (H && f.el !== null && op.top >= 0 && H === CTX) {
          // Entry 1.. of a list that may leave its claims out (`elidable`); the numbering pass decides.
          const e = RC.elv.push(claims(w, ' r:n="', H, f.base + op.top, op.m >= 0 ? f.base + s.T + op.m : undefined, M_DOT) + '"') - 1;
          f.el.eids.push(e);
          f.wrapped = true;
          w.push(buf, mark(M_EO, e));
          buf = '';
        } else if (H && (op.top >= 0 || op.m >= 0)) {
          buf = (op.top >= 0 ? claims(w, buf + ' r:n="', H, f.base + op.top, op.m >= 0 ? f.base + s.T + op.m : undefined, M_DOT) : claims(w, buf + ' r:n="', H, f.base + s.T + op.m, undefined, M_DOT)) + '"';
        }
        if (res) {
          if (buf !== '') put(w, buf);
          w.push(mark(M_HOST, res.__idx));
          buf = '';
        }
        if (op.m >= 0 && f.rse && f.rse[op.m]) buf = claims(w, buf + ' r:e="', H, f.rse[op.m], undefined, M_COLON) + '"';
        if (op.kids !== undefined) buf += ' r:s';
        buf += '>';
        if (res) {
          const inner = res.__inner;
          if (typeof inner === 'string') buf += inner;
          else {
            put(w, buf);
            w.push(inner);
            buf = '';
          }
        }
        break;
      }
      case PART: {
        if (op.slot !== undefined) {
          // The host's light children move here, before the marker; each is marked as the host's own.
          if (H.__first !== f || ++H.__took > 1) fallback(H.__first !== f ? '<slot> not directly in the render of its component (slot relocation)' : 'more than one <slot> (slot relocation)');
          const kids = H.__kids;
          if (kids !== null) {
            if (op.slot !== '') fallback('a named <slot> (slot relocation)');
            const id = mark(M_ID, H.__idx);
            put(w, buf + kids[0]);
            buf = '';
            for (let k = 1; k < kids.length; k++) {
              w.push(id);
              put(w, kids[k]);
            }
          }
          break;
        }
        const v = f.ph[op.i];
        if (typeof v === 'string') {
          // A text (see `build`: its claim is above 3 in `pc`), written after a `<!--^t<n>-->` mark.
          const c = f.pc[op.i];
          buf = c > 3 ? claims(w, buf + '<!--^t', H, c >> 2, undefined, M_DOT) + '-->' + v : buf + v;
        } else {
          put(w, buf);
          buf = '';
          emitValue(v, w);
        }
        break;
      }
      case MARK:
        if (!H) {
          if (op.m < 0 && op.data !== '' && op.data !== 'rs') buf += `<!--${op.data}-->`;
        } else {
          buf = (op.top >= 0 ? claims(w, buf + '<!--^', H, f.base + op.top, op.m >= 0 ? f.base + s.T + op.m : undefined, M_DOT) : claims(w, buf + '<!--^', H, f.base + s.T + op.m, undefined, M_DOT)) + '-->';
        }
        break;
      case TEXT:
        if (H) {
          buf = claims(w, buf + '<!--^t', H, f.base + op.top, undefined, M_DOT) + '-->';
        }
        buf += escText(op.data);
        break;
      case CTXIN: {
        // The children of a component's element are written in that component's context.
        (saved ||= []).push(CTX);
        CTX = f.insts[op.ci];
        break;
      }
      case CTXOUT:
        CTX = saved.pop();
        break;
    }
  }
  put(w, buf);
};

// ---------------------------------------------------------------------------------------------
// Components

const thrown = (e, what) => {
  if (e instanceof Fallback) throw e;
  // A hook that reaches for the DOM (or fails): the DOM renderer will say what happens.
  return fallback(`${what} threw ${e && e.constructor && e.constructor.name}: ${e && e.message}`);
};
const AsyncFunction = (async () => {}).constructor;
/** Calls a lifecycle hook: a hook that is async, or returns a thenable, is a fallback (its continuation is part of the render). */
const hook = (host, name, what) => {
  const fn = host[name];
  if (typeof fn !== 'function') return;
  if (fn instanceof AsyncFunction) fallback(`async ${what}`);
  let r;
  try {
    r = fn.call(host);
  } catch (e) {
    thrown(e, what);
  }
  if (r && typeof r.then === 'function') fallback(`${what} returned a promise`);
};

const SIGNALS = Symbol.for('stencilrs.signals.patched');

const HYDRATED = ['c', 'hydrated'];
const ONLY_HYDRATED = [HYDRATED];
const POOL = []; // the lists a component's content is written to, when it came out as one string

/**
 * connectedCallback + __load + __render of runtime.js for a first server render. What the host element needs from it is left
 * on the instance: its content (`__inner`: a string, or a list of pieces), its attribute changes (`__ops`), its id (`__idx`)
 * and its class list when that is all it changes (`__co`).
 */
const renderComponent = (host) => {
  const C = host.constructor;
  const meta = C.__meta;
  if (host[SIGNALS]) fallback('a component with signals');
  if (SP_LEARN && SP_LEARN_OK && !spClassOk(C)) SP_LEARN_OK = false;
  host.__idx = RC.hosts.push(host) - 1;
  host.__ops = [];
  host.__f |= CONNECTED_ONCE;
  if (meta.reflected) meta.reflectAll(host);
  const listeners = meta.listeners;
  for (let i = 0; i < listeners.length; i++) RC.listen[listeners[i][0]] = (RC.listen[listeners[i][0]] | 0) + 1;
  if (host.__connected !== undefined) hook(host, '__connected', 'connectedCallback');
  if (host.componentWillLoad !== undefined) hook(host, 'componentWillLoad', 'componentWillLoad');
  // `style` is one style, or `{ $, ios, md }` for a component with style modes: the host's mode picks (`$` otherwise), as the client does.
  let style = meta.style, sid = meta.tag;
  if (meta.$hasModes) {
    const m = getMode(host);
    if (m && style[m]) (style = style[m]), (sid += `-${m}`);
    else style = style.$;
  }
  // What a scoped component's host is given (per tag and mode, shared): its scope class, and the class list it ends up with.
  let sc = null;
  if (meta.scoped) {
    sc = meta.$sc;
    if (sc === undefined || sc.sid !== sid) sc = meta.$sc = { sid, cls: `sc-${sid}`, op: ['c', `sc-${sid}-h`], pair: null, co: `sc-${sid}-h hydrated` };
    host.__sc = sc.cls;
  }
  const root = RC.root;
  const shadow = !!meta.shadow;
  let rc = root;
  let styles = null;
  let scAt = -1; // where the scope class goes among the host's attribute changes: after what the hooks made, before what the render makes
  if (shadow) {
    styles = [];
    rc = { styles, done: new Set() };
    if (style) styles.push(`<style sty-id="${sid}">${cssOf(style)}</style>`);
  } else {
    if (style && !root.done.has(sid)) {
      root.done.add(sid);
      root.styles.unshift(`<style sty-id="${sid}">${cssOf(style)}</style>`);
    }
    if (sc !== null) scAt = host.__ops.length;
  }
  host.__f &= ~DIRTY;
  // render
  host.__rc++;
  const content = POOL.length === 0 ? [] : POOL.pop();
  const ctx = CTX;
  RC.root = rc;
  CTX = host;
  try {
    if (typeof host.render === 'function') {
      if (host.componentWillRender !== undefined) hook(host, 'componentWillRender', 'componentWillRender');
      const outer = RENDERING;
      RENDERING = host;
      let out;
      try {
        // Whether `render` is async: asked once per function (it is the class's, the same for every instance).
        const rf = host.render;
        if (rf !== meta.$rf) {
          meta.$rf = rf;
          meta.$ra = rf instanceof AsyncFunction;
        }
        if (meta.$ra) fallback('an async render');
        try {
          out = host.render();
        } catch (e) {
          thrown(e, 'render');
        }
      } finally {
        RENDERING = outer;
      }
      host.__seq = 0;
      host.__seq++; // the root marker: claim 0
      if (out != null && out.$t !== undefined && out.$t.host) {
        const hostParts = out.$t.host;
        for (let i = 0; i < hostParts.length; i++) {
          const [type, name] = hostParts[i];
          const v = out.v[i];
          if (type === 1) {
            if (v !== undefined) setAttr(host.__ops, meta.tag, host, false, name, v, host);
          } else if (type === 3) for (const c of classSet(v)) host.__ops.push(['c', c]);
          else if (type === 4) {
            if (v != null && v !== '') styleOp(host.__ops, v);
          } else fallback(`<Host> part type ${type}`);
        }
        if (!quick(out.$t, out.v, host, hostParts.length, content)) emitFrame(build(out.$t, out.v, host, hostParts.length), content);
      } else if (out === null || out === undefined || typeof out !== 'object' || out.$t === undefined || !quick(out.$t, out.v, host, 0, content)) {
        // A list written straight into the (connected) host: its entries connect last to first.
        emitValue(buildValue(out, host, true), content);
      }
      put(content, '<!--^0-->');
      if (host.componentDidRender !== undefined) hook(host, 'componentDidRender', 'componentDidRender');
    }
  } finally {
    RC.root = root;
    CTX = ctx;
  }
  if (host.__f & DIRTY) fallback('state changed during the first render');
  host.__f |= RENDERED;
  let ops = host.__ops;
  let classOnly = null;
  if (scAt === 0 && ops.length === 0) {
    // Nothing but the scope class and `hydrated` (the usual case): one list for every instance.
    ops = host.__ops = sc.pair ||= [sc.op, HYDRATED];
    classOnly = sc.co;
  } else if (scAt < 0 && ops.length === 0) {
    ops = host.__ops = ONLY_HYDRATED;
    classOnly = 'hydrated';
  } else {
    if (scAt >= 0) ops.splice(scAt, 0, sc.op);
    ops.push(HYDRATED);
  }
  if (host.componentDidLoad !== undefined) hook(host, 'componentDidLoad', 'componentDidLoad');
  host.__f |= HAS_LOADED;
  // The content: a string when it is one piece (the usual case), else a list of pieces.
  let inner = content;
  if (content.length === 1 && typeof content[0] === 'string') {
    inner = content[0];
    content.pop();
    POOL.push(content);
  }
  if (shadow) {
    const head = `<template shadowrootmode="open"${meta.delegatesFocus ? ' shadowrootdelegatesfocus' : ''}>${styles.join('')}`;
    inner = typeof inner === 'string' ? `${head}${inner}</template>` : [head, inner, '</template>'];
  }
  // The host's only attribute may be its class list.
  if (classOnly === null)
    for (let i = 0; i < ops.length; i++) {
      const op = ops[i];
      if (op[0] !== 'c') {
        classOnly = null;
        break;
      }
      classOnly = classOnly === null ? op[1] : classOnly.split(' ').includes(op[1]) ? classOnly : `${classOnly} ${op[1]}`;
    }
  host.__inner = inner;
  host.__co = classOnly;
};

// A component's state as the page should resume it: its members that differ from a fresh instance's (undefined
// when none do; null when a value cannot go through JSON, and the component then hydrates on load).
const fresh = new Map();
const plain = (v) => {
  if (v === null || typeof v === 'string' || typeof v === 'boolean') return true;
  if (typeof v === 'number') return Number.isFinite(v);
  if (Array.isArray(v)) return v.every(plain);
  if (typeof v === 'object' && Object.getPrototypeOf(v) === Object.prototype) return Object.values(v).every(plain);
  return false;
};
const stateEntry = (host, inner) => {
  const C = host.constructor;
  let def = fresh.get(C);
  if (!def) {
    const ctx = RC;
    fresh.set(C, (def = new C()));
    void ctx;
  }
  let s = null;
  const names = C.__meta.names;
  const slotList = C.__meta.slotList;
  for (let i = 0; i < names.length; i++) {
    const name = names[i];
    const v = host.__v[slotList[i]];
    const d = def.__v[slotList[i]];
    if (v === d || (v === undefined && d === undefined)) continue;
    if (typeof v === 'object' && v !== null) {
      if (!plain(v)) return null;
      if (JSON.stringify(v) === JSON.stringify(d)) continue;
    } else if (!plain(v)) return null;
    (s ||= {})[name] = v;
  }
  return s === null ? undefined : txRefs(C, s, inner === undefined ? undefined : (c) => textAt(inner, c, false));
};

// ---------------------------------------------------------------------------------------------
// The renderer

// The DOM events a resumable page delegates: a component listening to any other hydrates on load.
const DELEGATED = new Set(['click', 'dblclick', 'auxclick', 'contextmenu', 'input', 'change', 'beforeinput', 'submit', 'reset', 'keydown', 'keyup', 'keypress', 'pointerdown', 'pointerup', 'pointerover', 'pointerenter', 'pointerleave', 'pointerout', 'mousedown', 'mouseup', 'mouseover', 'mouseenter', 'mouseleave', 'mouseout', 'touchstart', 'touchend', 'focus', 'blur', 'focusin', 'focusout', 'paste', 'copy', 'cut', 'dragstart', 'drop']);

const pageCache = new Map();
const PAGES = 256;

/** The DOM globals, as accessors that fall back while a page renders. */
const trapDescriptors = DOM_GLOBALS.map((name) => ({
  configurable: true,
  get() {
    return fallback(`${name} (a DOM global)`);
  },
  set() {
    return fallback(`${name} (a DOM global)`);
  },
}));
const TIMERS = ['setTimeout', 'setInterval', 'setImmediate', 'queueMicrotask'];
const TIMER_TRAPS = TIMERS.map((name) => () => fallback(`${name} in a render`));
const SAVED_TIMERS = new Array(TIMERS.length);
const ARM_STATE = { saved: null, proto: null };

/**
 * Installs the traps: every DOM global falls back, and so does a timer or microtask (their work would be part of
 * the render the DOM renderer waits for). Returns what to put back.
 *
 * The globals the host does not define are traps on an object put between `globalThis` and its prototype for the render
 * (one `setPrototypeOf` each way instead of 499 `defineProperty` and `deleteProperty`); a global the host has defined (Node's
 * `navigator`, or another DOM renderer's whole set) is an own property, which the chain would not shadow, so those are
 * replaced by own traps and put back, as before. Where the prototype cannot be changed, all of them are.
 */
let ORIG = null; // the descriptors of the globals the host has (`undefined` for the others), when it has no DOM
let OWN = null; // the indices of the globals ORIG has
let TRAPS = null; // the object with all the traps, to sit between `globalThis` and its prototype
let F_LEN = -1; // cached own DOM global indices when a foreign DOM shim is installed on globalThis
let F_OWN = null;
let F_DESC = null;
const HAS_OWN = Object.prototype.hasOwnProperty;
const ensureTraps = (n) => {
  if (TRAPS === null) {
    TRAPS = Object.create(Object.getPrototypeOf(globalThis));
    for (let i = 0; i < n; i++) Object.defineProperty(TRAPS, DOM_GLOBALS[i], trapDescriptors[i]);
  }
};
const arm = () => {
  const n = DOM_GLOBALS.length;
  // When another DOM renderer has installed its globals, they are shadowed for the render and put back.
  const foreign = 'document' in globalThis;
  let saved = null;
  let ownList = null;
  let proto = null;
  if (foreign) {
    ensureTraps(n);
    const p = Object.getPrototypeOf(globalThis);
    // Read all own descriptors BEFORE mutating globalThis's prototype so missing globals never trigger TRAPS.
    const len = Object.getOwnPropertyNames(globalThis).length;
    let rescan = F_OWN === null || len !== F_LEN;
    let own = F_OWN;
    let desc = F_DESC;
    if (!rescan) {
      for (let k = 0; k < own.length; k++) {
        const d = Object.getOwnPropertyDescriptor(globalThis, DOM_GLOBALS[own[k]]);
        if (d === undefined) {
          rescan = true;
          break;
        }
        desc[k] = d;
      }
    }
    if (rescan) {
      F_LEN = len;
      own = F_OWN = [];
      desc = F_DESC = [];
      for (let i = 0; i < n; i++) {
        if (HAS_OWN.call(globalThis, DOM_GLOBALS[i])) {
          own.push(i);
          desc.push(Object.getOwnPropertyDescriptor(globalThis, DOM_GLOBALS[i]));
        }
      }
    }
    if ((Object.getPrototypeOf(TRAPS) === p || Reflect.setPrototypeOf(TRAPS, p)) && Reflect.setPrototypeOf(globalThis, TRAPS)) {
      proto = p;
      ownList = own;
      saved = desc;
      for (let k = 0; k < ownList.length; k++) Reflect.defineProperty(globalThis, DOM_GLOBALS[ownList[k]], trapDescriptors[ownList[k]]);
    } else {
      saved = new Array(n);
      for (let i = 0; i < n; i++) saved[i] = Object.getOwnPropertyDescriptor(globalThis, DOM_GLOBALS[i]);
      for (let i = 0; i < n; i++) Reflect.defineProperty(globalThis, DOM_GLOBALS[i], trapDescriptors[i]);
    }
  } else {
    if (ORIG === null) {
      ORIG = new Array(n);
      OWN = [];
      for (let i = 0; i < n; i++) if ((ORIG[i] = Object.getOwnPropertyDescriptor(globalThis, DOM_GLOBALS[i])) !== undefined) OWN.push(i);
      ensureTraps(n);
    }
    const p = Object.getPrototypeOf(globalThis);
    if ((Object.getPrototypeOf(TRAPS) === p || Reflect.setPrototypeOf(TRAPS, p)) && Reflect.setPrototypeOf(globalThis, TRAPS)) proto = p;
    if (proto === null) for (let i = 0; i < n; i++) Reflect.defineProperty(globalThis, DOM_GLOBALS[i], trapDescriptors[i]);
    else for (let k = 0; k < OWN.length; k++) Reflect.defineProperty(globalThis, DOM_GLOBALS[OWN[k]], trapDescriptors[OWN[k]]);
  }
  for (let i = 0; i < TIMERS.length; i++) {
    const name = TIMERS[i];
    SAVED_TIMERS[i] = globalThis[name];
    globalThis[name] = TIMER_TRAPS[i];
  }
  ARM_STATE.saved = saved;
  ARM_STATE.own = ownList;
  ARM_STATE.proto = proto;
  return ARM_STATE;
};
const disarm = (st) => {
  const n = DOM_GLOBALS.length;
  if (st.proto !== null) {
    Reflect.setPrototypeOf(globalThis, st.proto);
    if (st.own !== null) {
      const own = st.own;
      const desc = st.saved;
      for (let k = 0; k < own.length; k++) Reflect.defineProperty(globalThis, DOM_GLOBALS[own[k]], desc[k]);
    } else {
      for (let k = 0; k < OWN.length; k++) Reflect.defineProperty(globalThis, DOM_GLOBALS[OWN[k]], ORIG[OWN[k]]);
    }
  } else {
    const was = st.saved || ORIG;
    for (let i = 0; i < n; i++) {
      const d = was[i];
      if (d) Reflect.defineProperty(globalThis, DOM_GLOBALS[i], d);
      else Reflect.deleteProperty(globalThis, DOM_GLOBALS[i]);
    }
  }
  for (let i = 0; i < TIMERS.length; i++) globalThis[TIMERS[i]] = SAVED_TIMERS[i];
};

/**
 * `lazyDefine` leaves the instances of a held-back tag undefined until something wakes them, so a rule such as
 * `:not(:defined) { visibility: hidden }` would keep them hidden. Warns once per process (the hybrid renderer
 * runs both renderers) when a <style> in the output uses `:defined`. Stylesheets loaded by <link> aren't read.
 */
const warnDefined = (html) => {
  const key = Symbol.for('stencilrs.lazyDefine.definedWarned');
  if (globalThis[key] || !html.includes(':defined')) return;
  for (const m of html.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)) {
    if (/:defined\b/.test(m[1])) {
      globalThis[key] = true;
      console.warn('stencilrs: lazyDefine (the default, \'wake\') holds back customElements.define, so `:defined` is false for a tag that has not woken yet: a rule such as `:not(:defined) { visibility: hidden }` would keep those elements hidden. Pass `lazyDefine: null` to createRenderer (or per render) to turn it off. Stylesheets loaded by <link> are not checked (docs/runtime.md, "Lazy define").');
      return;
    }
  }
};

/** `lazyDefine` as the renderers use it: `undefined` is the default, 'wake'; `null` and `false` are off. */
export const lazyMode = (v) => {
  if (v === undefined) return 'wake';
  if (v === null || v === false) return null;
  if (v === 'wake' || v === 'idle') return v;
  throw new TypeError(`stencilrs: lazyDefine must be 'wake', 'idle', null or false, got ${JSON.stringify(v)}`);
};

/**
 * `createStringRenderer(load, { resumable, url, lazyDefine })`: `load` imports the server bundle built for this
 * runtime. `render(html)` returns the same string as runtime-server.js's renderer, or throws `Fallback` when the
 * page uses something this renderer does not model (runtime-server.js's `createRenderer(load, { renderer: 'string' })`
 * catches it and renders that page with happy-dom).
 */
export async function createStringRenderer(load, { resumable = true, url = 'http://localhost/', lazyDefine, compactIds = 'auto', hydrateChunk, singlePass } = {}) {
  // On by default; `singlePass: false` (or `STENCILRS_SINGLE_PASS=0`) renders every page with the general renderer only.
  const spDefault = singlePass ?? !(typeof process !== 'undefined' && process.env?.STENCILRS_SINGLE_PASS === '0');
  lazyDefine = lazyMode(lazyDefine);
  BASE_URL = url;
  globalThis.__RS_SERVER__ = true;
  await load();
  if (!tags.size) throw new Error('stencilrs: the string renderer found no components. The server bundle must import its runtime from @popcorn245/stencilrs/runtime/string (build it with `stringRenderer: true`), and from this copy of the package.');

  const run = (html, resume, ld, cid, nonce, preload, o = null, spOpt = spDefault) => {
    cid = resolveCompactIds(cid, html);
    FELL = null;
    let tmpl = pageCache.get(html);
    if (!tmpl) {
      if (pageCache.size >= PAGES) pageCache.delete(pageCache.keys().next().value);
      pageCache.set(html, (tmpl = template(html, [])));
    }
    // The single pass takes a page only once the general renderer has rendered it and saw nothing the single pass
    // does not model; until then (and for a page it saw something in) the general renderer writes it.
    let learn = false;
    if (spOpt && o === null) {
      const seen = tmpl.s === null ? undefined : tmpl.s.$spSeen;
      if (seen === true) {
        const spRes = spTryRun(tmpl, resume, ld, cid, nonce, preload);
        if (spRes !== null) return spRes;
        // What the single pass met is the general renderer's to find again, from the start.
        FELL = null;
      } else if (seen === undefined) learn = true;
    }
    SP_LEARN = learn;
    SP_LEARN_OK = true;
    const st = arm();
    const page = (RC = { hosts: [], lists: [], listen: Object.create(null), resume, cid, elv: [], root: { styles: [], done: new Set() }, late: null, init: o ? o.init : null, holes: o && o.holes ? [] : null, place: !!(o && o.holes), inList: 0, pageHost: null });
    CTX = null;
    try {
      compiled(tmpl, true);
      const f = build(tmpl, [], null, 0);
      const w = [];
      emitFrame(f, w);
      const out = number(w, page, resume, ld, cid, nonce, preload, o && o.holes ? { pieces: true, directives: o.directives } : null);
      if (typeof out === 'string' && ld && resume && MAYBE_DEFINED) warnDefined(out);
      if (FELL !== null) throw new Fallback(FELL);
      // What a component's `disconnectedCallback` does when the page is thrown away.
      for (const host of page.hosts) if (host.__disconnected !== undefined) hook(host, '__disconnected', 'disconnectedCallback');
      if (FELL !== null) throw new Fallback(FELL);
      if (learn) tmpl.s.$spSeen = SP_LEARN_OK && spPageOk(tmpl.s);
      return { html: out, ctx: page };
    } catch (e) {
      if (e instanceof Fallback) throw e;
      const fb = new Fallback(`${e && e.constructor && e.constructor.name}: ${e && e.message}`);
      fb.cause = e;
      throw fb;
    } finally {
      SP_LEARN = false;
      RC = null;
      CTX = null;
      RENDERING = null;
      disarm(st);
    }
  };
  const render = async (html, { resumable: resume = resumable, lazyDefine: ld = lazyDefine, compactIds: cid = compactIds, nonce, hydrateChunk: chunk = hydrateChunk, singlePass: sp = spDefault } = {}) => {
    const { html: out, ctx, pure } = run(html, resume, lazyMode(ld), cid, nonceAttr(nonce), hydrateChunkTag(chunk), null, sp);
    // Whatever a hook left for a microtask has happened by now; if it changed a component, the page is stale.
    if (pure) await Promise.resolve();
    else await new Promise((r) => setImmediate(r));
    if (ctx.late) throw new Fallback(ctx.late);
    return out;
  };
  render.sync = (html, opts = {}) => run(html, opts.resumable ?? resumable, lazyMode(opts.lazyDefine === undefined ? lazyDefine : opts.lazyDefine), opts.compactIds ?? compactIds, nonceAttr(opts.nonce), hydrateChunkTag(opts.hydrateChunk === undefined ? hydrateChunk : opts.hydrateChunk), null, opts.singlePass ?? spDefault).html;
  /**
   * `render.page(tag, props, { compactIds, nonce, hydrateChunk })`: the shell of a page (`@Page`, pages.js). `<tag>` renders with `props` set
   * as properties; each `<Dynamic>` is recorded and left out. The result is not a string but its pieces: `segments` (one more than `order`, the
   * holes by their index in `holes` in document order), `head` (the styles and the hydration chunk's preload, for the head), the host count and what
   * the state script is made of (`state`: the positional array with bare ids, `types`, `seen`, `eager`), so a server can write the holes' content and the
   * script after them. `holes` are the `<Dynamic>` markers (`{ p, c }`) in the order they were met.
   */
  render.page = async (tag, props, opts = {}) => {
    const C = tags.get(tag);
    if (C === undefined) throw new Error(`stencilrs: render.page: no component <${tag}>`);
    const { html: r, ctx } = run(`<${tag}></${tag}>`, opts.resumable ?? resumable, lazyMode(opts.lazyDefine === undefined ? lazyDefine : opts.lazyDefine), opts.compactIds ?? true, nonceAttr(opts.nonce), hydrateChunkTag(opts.hydrateChunk === undefined ? hydrateChunk : opts.hydrateChunk), {
      holes: true,
      directives: opts.directives,
      init: (t, inst) => {
        if (t !== tag) return false;
        for (const k in props) inst[k] = props[k];
        return true;
      },
    });
    await new Promise((res) => setImmediate(res));
    if (ctx.late) throw new Fallback(ctx.late);
    const segments = [''];
    const order = [];
    for (const piece of r.pieces) {
      if (typeof piece === 'string') segments[segments.length - 1] += piece;
      else {
        order.push(piece.hole);
        segments.push('');
      }
    }
    return { head: r.head, segments, order, holes: ctx.holes, state: r.state, types: r.types, seen: r.seen, eager: r.eager, hosts: r.hosts };
  };
  /** The `<style sty-id>` of a scoped (non-shadow) component: what a shell hoists into the head for the components a hole names. */
  render.styleOf = (tag) => {
    const meta = tags.get(tag)?.__meta;
    if (!meta || meta.shadow) return '';
    let style = meta.style;
    if (style && typeof style === 'object' && !Array.isArray(style)) style = style.$;
    return style ? `<style sty-id="${meta.tag}">${cssOf(style)}</style>` : '';
  };
  /** The `@Page` components of the bundle: `{ tag, cls, options }` (`options` is what `@Page({...})` was given, as the compiler left it in `Class.__page`). */
  render.pages = () => [...tags.values()].filter((C) => C.__page !== undefined).map((cls) => ({ tag: cls.__meta.tag, cls, options: cls.__page }));
  /**
   * `render.holes(tag, props)`: the `<Dynamic>` markers of the page, in the order `render.page` meets them, without writing anything: `render()` of an instance with `props`
   * and the build of its template. No hook runs. What a server needs to run the closures of a shell it did not render itself (pages.js).
   */
  render.holes = (tag, props) => {
    const C = tags.get(tag);
    if (C === undefined) throw new Error(`stencilrs: render.holes: no component <${tag}>`);
    FELL = null;
    const st = arm();
    const page = (RC = { hosts: [], lists: [], listen: Object.create(null), resume: false, cid: 'lists', elv: [], root: { styles: [], done: new Set() }, late: null, init: null, holes: [], place: false, inList: 0, pageHost: null });
    CTX = null;
    try {
      const host = new C();
      for (const k in props) host[k] = props[k];
      page.pageHost = host;
      host.__seq = 1;
      CTX = host;
      RENDERING = host;
      const out = host.render();
      if (out != null && out.$t !== undefined) build(out.$t, out.v, host, out.$t.host ? out.$t.host.length : 0);
      else buildValue(out, host, true);
      if (FELL !== null) throw new Fallback(FELL);
      return page.holes;
    } catch (e) {
      if (e instanceof Fallback) throw e;
      const fb = new Fallback(`${e && e.constructor && e.constructor.name}: ${e && e.message}`);
      fb.cause = e;
      throw fb;
    } finally {
      RC = null;
      CTX = null;
      RENDERING = null;
      disarm(st);
    }
  };
  /**
   * `render.part(value, { idBase })`: what a hole's body (or fallback) returned, rendered with no component around it: no `s-rs`, no claim of its own, only
   * the components in it are hosts. Their ids are explicit, `idBase`, `idBase + 1`, ... in document order, and their state is an object by those ids; lists inside it are
   * written as they are. Returns `{ html, styles, state, types, seen, eager, hosts }`: the markup, the `<style sty-id>` of scoped components it needs, and what the
   * state script is made of. Synchronous: a part is rendered like a page is, by a walk over compiled templates; anything it cannot model throws `Fallback`.
   */
  render.part = (value, opts = {}) => {
    const idBase = opts.idBase;
    if (!Number.isInteger(idBase) || idBase < 1) throw new TypeError('stencilrs: render.part needs an integer idBase of 1 or more');
    FELL = null;
    const resume = opts.resumable ?? resumable;
    const st = arm();
    const page = (RC = { hosts: [], lists: [], listen: Object.create(null), resume, cid: 'lists', elv: [], root: { styles: [], done: new Set() }, late: null, init: null, holes: null, place: false, inList: 0, pageHost: null });
    CTX = null;
    try {
      const piece = buildValue(value, null);
      const w = [];
      emitValue(piece, w);
      const r = number(w, page, resume, null, 'lists', '', '', { idBase, pieces: true, directives: opts.directives });
      if (FELL !== null) throw new Fallback(FELL);
      for (const host of page.hosts) if (host.__disconnected !== undefined) hook(host, '__disconnected', 'disconnectedCallback');
      if (FELL !== null) throw new Fallback(FELL);
      return { html: r.pieces.join(''), styles: r.head, state: r.state, types: r.types, seen: r.seen, eager: r.eager, hosts: r.hosts };
    } catch (e) {
      if (e instanceof Fallback) throw e;
      const fb = new Fallback(`${e && e.constructor && e.constructor.name}: ${e && e.message}`);
      fb.cause = e;
      throw fb;
    } finally {
      RC = null;
      CTX = null;
      RENDERING = null;
      disarm(st);
    }
  };
  return render;
}

// ---------------------------------------------------------------------------------------------
// Single-pass SSR path (on by default; `singlePass: false` or `STENCILRS_SINGLE_PASS=0` turns it off).
// A page it cannot finish goes to the general renderer from the start. A page that keeps doing so stops being tried
// (more than one bail in nine attempts), so a page the single pass does not model costs one extra attempt, not one per render.

const SP_BAIL = {};
const BASE_KEY_COUNT = Object.keys(new Base()).length;
const PURE_CTOR_RE = /^class\b[^{]*\{[\s\S]*?\bconstructor\s*\([^)]*\)\s*\{([^}]*)\}/;
const PURE_STMT_RE = /^(?:\s*super\s*\([^)]*\)\s*;?|\s*this(?:\[["'][a-zA-Z_$][a-zA-Z0-9_$]*["']\]|\.[a-zA-Z_$][a-zA-Z0-9_$]*)\s*=\s*(?:"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null|undefined|void\s+0|!0|!1)\s*;?)*\s*$/;
const JSON_ESC = /["\\<\u0000-\u001f\ud800-\udfff]/;
const SAFE_STR = /["&\\<>\u0000-\u001f\ud800-\udfff]/;
const escJson = (v) => {
  const j = JSON.stringify(v);
  return j.includes('<') ? j.replace(/</g, '\\u003c') : j;
};

/** Compiled `__ssr` helpers (also exposed on `SpCtx` so compiled bundles need no extra imports). */
export const __rs_ssrEsc = escText;
export const __rs_ssrJson = (v) => {
  if (typeof v === 'string') return JSON_ESC.test(v) ? escJson(v) : `"${v}"`;
  if (typeof v === 'number') return Number.isFinite(v) ? `${v}` : null;
  if (typeof v === 'boolean') return v ? 'true' : 'false';
  if (v === null) return 'null';
  return plain(v) ? escJson(v) : null;
};
const hasOwnSsr = (C) => C !== undefined && Object.prototype.hasOwnProperty.call(C, '__ssr') && typeof C.__ssr === 'function';
export const __rs_ssrTag = (tag, props) => {
  const C = tags.get(tag);
  if (!hasOwnSsr(C)) return null;
  if (props) {
    const meta = C.__meta;
    let ok = meta.$ssrOk;
    if (ok === undefined) ok = meta.$ssrOk = Object.create(null);
    let r = ok[props];
    if (r === undefined) {
      r = true;
      const parts = props.split(',');
      for (let i = 0; i < parts.length; i++) {
        if (!(parts[i] in meta.members)) {
          r = false;
          break;
        }
      }
      ok[props] = r;
    }
    if (!r) return null;
  }
  return C;
};
/**
 * True when `C.__ssr`, and that of every child it renders, can reach nothing outside itself (the compiler's
 * `__ssrSealed`, a list of its child tags). Such a render cannot see a DOM global or start a timer, so it runs
 * without the traps: swapping them in is slow on JavaScriptCore (`arm`).
 */
const ssrSealed = (C) => {
  if (!hasOwnSsr(C)) return false;
  if (C.__meta.$sealed) return true;
  const queue = [C];
  for (let i = 0; i < queue.length; i++) {
    const c = queue[i];
    if (!hasOwnSsr(c) || !Object.prototype.hasOwnProperty.call(c, '__ssrSealed')) return false;
    for (const tag of c.__ssrSealed.split(',')) {
      if (tag === '') continue;
      const child = tags.get(tag);
      if (child === undefined) return false;
      if (!queue.includes(child)) queue.push(child);
    }
  }
  return (C.__meta.$sealed = true);
};
const ssrChildAttr = (C, cls) => {
  const meta = C.__meta;
  let cache = meta.$ssrCa;
  if (cache === undefined) cache = meta.$ssrCa = Object.create(null);
  let res = cache[cls];
  if (res === undefined) {
    const sc = meta.scoped ? (meta.$sc ||= { sid: meta.tag, cls: `sc-${meta.tag}`, op: ['c', `sc-${meta.tag}-h`], pair: null, co: `sc-${meta.tag}-h hydrated` }) : null;
    res = cache[cls] = attrStr(applyOps([['class', cls]], sc ? [sc.op, HYDRATED] : ONLY_HYDRATED));
  }
  return res;
};
const ssrRootArgs = (C, attrs) => {
  if (attrs.length === 0) return [null, undefined];
  const meta = C.__meta;
  const props = {};
  for (let i = 0; i < attrs.length; i++) {
    const [a, val] = attrs[i];
    const nm = meta.attrs[a];
    if (nm !== undefined) {
      if (meta.deserializers[nm]) return null;
      props[nm] = val;
    }
  }
  const sc = meta.scoped ? (meta.$sc ||= { sid: meta.tag, cls: `sc-${meta.tag}`, op: ['c', `sc-${meta.tag}-h`], pair: null, co: `sc-${meta.tag}-h hydrated` }) : null;
  return [props, attrStr(applyOps(attrs, sc ? [sc.op, HYDRATED] : ONLY_HYDRATED))];
};
class SpCtx {
  constructor() {
    this.S = SAFE_STR;
    this.resume = false;
    this.cid = false;
    this.bare = false;
    this.next = 0;
    this.stateless = 0;
    this.lastTag = null;
    this.lastType = null;
    this.lastNow = false;
    this.lastEvs = null;
    this.lastEvsNow = false;
    this.buf = null;
    this.state = null;
    this.types = new Set();
    this.seen = new Set();
    this.eager = new Set();
    this.styles = null;
    this.done = null;
    this.listen = null;
  }
  reset(resume, cid, bare, useBuf, page) {
    this.resume = resume;
    this.cid = cid;
    this.bare = bare;
    this.next = 0;
    this.stateless = 0;
    this.lastTag = null;
    this.lastType = null;
    this.lastNow = false;
    this.lastEvs = null;
    this.lastEvsNow = false;
    this.buf = resume && useBuf ? (bare ? '0' : '') : null;
    this.state = resume && !useBuf ? (bare ? ['0'] : []) : null;
    if (this.types.size) this.types.clear();
    if (this.seen.size) this.seen.clear();
    if (this.eager.size) this.eager.clear();
    this.styles = page.root.styles;
    this.done = page.root.done;
    this.listen = page.listen;
    return this;
  }
  e(s) {
    return escText(s);
  }
  ea(s) {
    return escAttr(s);
  }
  j(v) {
    return __rs_ssrJson(v);
  }
  /** Whether a member the class shows as a hole goes by reference (state-refs.js). */
  R(v) {
    return refable(v);
  }
  /** Whether the number `v` goes by reference to the text after claim `c` in `h`, a compiled leaf's markup (state-refs.js). */
  N(h, c, v) {
    return numRef(textAt(h, c, true), v);
  }
  /** `N` for markup that may hold other hosts or relocated content (a leaf's general path). */
  M(h, c, v) {
    return numRef(textAt(h, c, false), v);
  }
  js(s) {
    return JSON_ESC.test(s) ? escJson(s) : `"${s}"`;
  }
  tag(t, p) {
    return __rs_ssrTag(t, p);
  }
  ca(C, cls) {
    return ssrChildAttr(C, cls);
  }
  sty(tag, style) {
    this.done.add(tag);
    this.styles.unshift(`<style sty-id="${tag}">${cssOf(style)}</style>`);
  }
}
const SP_CTX = new SpCtx();
const SP_ROOT = { styles: [], done: new Set() };
const SP_PAGE = { hosts: [], lists: [], listen: null, resume: false, cid: false, elv: [], root: SP_ROOT, late: null, init: null, holes: null, place: false, inList: 0, pageHost: null };
const NO_LATE = Object.freeze({ late: null });
let SP_IN_USE = false;
let SP_BLAMED = false;

const spClassOk = (C) => {
  if (C === undefined) return false;
  const meta = C.__meta;
  if (meta.$sp !== undefined) return meta.$sp;
  const p = C.prototype;
  return (meta.$sp =
    !meta.shadow &&
    meta.listeners.length === 0 &&
    !meta.reflected &&
    !meta.$hasModes &&
    typeof p.render === 'function' &&
    !(p.render instanceof AsyncFunction) &&
    p.__connected === undefined &&
    p.__disconnected === undefined &&
    p.componentWillLoad === undefined &&
    p.componentWillRender === undefined &&
    p.componentDidRender === undefined &&
    p.componentDidLoad === undefined);
};

const spFlyweight = (C) => {
  const meta = C.__meta;
  if (meta.$spFw !== undefined) return meta.$spFw;
  let def = fresh.get(C);
  if (!def) fresh.set(C, (def = new C()));
  if (def[SIGNALS] || Object.keys(def).length !== BASE_KEY_COUNT || Object.getOwnPropertySymbols(def).length !== 0) return (meta.$spFw = null);
  const dv = def.__v;
  for (let i = 0; i < meta.slots; i++) {
    const v = dv[i];
    if (v !== undefined && v !== null && (typeof v === 'object' || typeof v === 'function')) return (meta.$spFw = null);
  }
  const src = Function.prototype.toString.call(C);
  if (/\bconstructor\s*\(/.test(src)) {
    const m = PURE_CTOR_RE.exec(src);
    if (!m || !PURE_STMT_RE.test(m[1])) return (meta.$spFw = null);
  }
  const fw = new C();
  fw.__lt = null;
  return (meta.$spFw = { fw, defV: dv, slots: meta.slots, keyCount: Object.getOwnPropertyNames(fw).length, inUse: false });
};

/** Direct per-class JSON state emitter: returns `undefined` (no diff), `null` (non-plain/eager), or a JSON object string with `<` escaped as `\u003c`. */
const spStateJson = (C) => {
  const meta = C.__meta;
  if (meta.$spJson !== undefined) return meta.$spJson;
  let def = fresh.get(C);
  if (!def) fresh.set(C, (def = new C()));
  const names = meta.names;
  const slots = meta.slotList;
  if (names.length === 0) return (meta.$spJson = () => undefined);
  let canCompile = C.__tx === undefined; // members by reference (state-refs.js): through `stateEntry`
  for (let i = 0; i < names.length; i++) {
    const d = def.__v[slots[i]];
    if (d !== undefined && d !== null && typeof d !== 'boolean' && typeof d !== 'string' && (typeof d !== 'number' || Number.isNaN(d))) {
      canCompile = false;
      break;
    }
    if (!/^[a-zA-Z_$][a-zA-Z0-9_$]*$/.test(names[i])) {
      canCompile = false;
      break;
    }
  }
  if (!canCompile) {
    return (meta.$spJson = (host, inner) => {
      const e = stateEntry(host, inner);
      return e === null || e === undefined ? e : escJson(e);
    });
  }
  const lines = ['const v = host.__v; let s = "";'];
  for (let i = 0; i < names.length; i++) {
    const x = slots[i];
    const key = `"${names[i]}":`;
    lines.push(
      `const v${i} = v[${x}];`,
      `if (v${i} !== def[${x}]) {`,
      `  let j;`,
      `  if (typeof v${i} === 'string') j = JSON_ESC.test(v${i}) ? escJson(v${i}) : '"' + v${i} + '"';`,
      `  else if (typeof v${i} === 'number') { if (!Number.isFinite(v${i})) return null; j = '' + v${i}; }`,
      `  else if (typeof v${i} === 'boolean') j = v${i} ? 'true' : 'false';`,
      `  else if (v${i} === null) j = 'null';`,
      `  else { if (!plain(v${i})) return null; j = escJson(v${i}); }`,
      i === 0
        ? `  s = ${JSON.stringify(key)} + j;`
        : `  s += (s === "" ? ${JSON.stringify(key)} : ${JSON.stringify(',' + key)}) + j;`,
      `}`,
    );
  }
  lines.push('return s === "" ? undefined : "{" + s + "}";');
  try {
    const fn = new Function('def', 'plain', 'JSON_ESC', 'escJson', `return function(host) {\n${lines.join('\n')}\n}`)(def.__v, plain, JSON_ESC, escJson);
    return (meta.$spJson = fn);
  } catch {
    return (meta.$spJson = (host) => {
      const e = stateEntry(host);
      return e === null || e === undefined ? e : escJson(e);
    });
  }
};

const spRecordEvents = (evs, sp) => {
  if (evs === null) return false;
  if (evs === sp.lastEvs) return sp.lastEvsNow;
  let now = false;
  for (let e = 0; e < evs.length; e++) {
    const type = evs[e];
    if (type === sp.lastType) {
      if (sp.lastNow) now = true;
      continue;
    }
    sp.lastType = type;
    if (DELEGATED.has(type)) {
      sp.types.add(type);
      sp.lastNow = false;
    } else sp.lastNow = ELEMENT_ON.has(`on${type}`);
    if (sp.lastNow) now = true;
  }
  if (Object.isFrozen(evs)) {
    sp.lastEvs = evs;
    sp.lastEvsNow = now;
  }
  return now;
};

const spPageOk = (s) => {
  if (s.$spPage !== undefined) return s.$spPage;
  if (s.tt !== '' || s.svgTop || s.cmps.length === 0) return (s.$spPage = false);
  for (let i = 0; i < s.cmps.length; i++) {
    const c = s.cmps[i];
    if (c.kids.length > 0 || !spClassOk(tags.get(c.tag))) return (s.$spPage = false);
  }
  // Elements, components, and the text and comments between them (whitespace around a document's body, say).
  for (let i = 0; i < s.prog.length; i++) {
    const op = s.prog[i];
    if (typeof op !== 'string' && op.k !== OPEN && op.k !== TEXT && op.k !== MARK) return (s.$spPage = false);
  }
  return (s.$spPage = true);
};

const spTmplInfo = (tmpl, s) => {
  if (s.$sp !== undefined) return s.$sp;
  if (s.tt !== '' || s.svgTop || s.hc.some(Boolean)) return (s.$sp = false);
  for (let i = 0; i < s.cmps.length; i++) {
    const c = s.cmps[i];
    if (c.kids.length > 0 || !spClassOk(tags.get(c.tag))) return (s.$sp = false);
  }
  for (let i = 0; i < s.prog.length; i++) {
    const op = s.prog[i];
    if (typeof op !== 'string' && (op.k === CTXIN || op.k === CTXOUT || (op.k === PART && op.slot !== undefined))) return (s.$sp = false);
  }
  const parts = tmpl.parts;
  const byM = new Array(s.M).fill(null);
  let hasNodePart = false;
  for (let i = 0; i < parts.length; i++) {
    const [m, type, name] = parts[i];
    if (type === 0) {
      hasNodePart = true;
      continue;
    }
    if (type > 4) return (s.$sp = false);
    if (type === 4 && s.attrsOfM[m].some((a) => a[0] === 'style')) return (s.$sp = false);
    (byM[m] ||= []).push([i, type, name]);
  }
  const listEntry = s.cH === 1 && s.tops.length === 0 && s.cmps.length <= 1 && !hasNodePart && !s.live;
  let fastCmp = null;
  if (listEntry && s.cmps.length === 1 && s.prog.length === 2 && typeof s.prog[1] === 'string') {
    const op0 = s.prog[0];
    if (typeof op0 !== 'string' && op0.k === OPEN && op0.ci === 0 && op0.top >= 0) {
      const C = tags.get(op0.tag);
      const meta = C.__meta;
      let ok = true;
      for (let j = 0; j < op0.attrs.length; j++) {
        if (meta.attrs[op0.attrs[j][0]] !== undefined) { ok = false; break; }
      }
      const mp = op0.m >= 0 ? byM[op0.m] : null;
      const propSlots = [];
      const propFlags = [];
      const propIdx = [];
      const propNames = [];
      if (ok && mp !== null) {
        for (let j = 0; j < mp.length; j++) {
          const [pi, type, name] = mp[j];
          const x = meta.slotOf[name];
          if (type !== 1 || x === undefined) { ok = false; break; }
          propIdx.push(pi);
          propSlots.push(x);
          propFlags.push(meta.members[name][0]);
          propNames.push(name);
        }
      }
      if (ok) fastCmp = { C, meta, tag: op0.tag, attrs: op0.attrs, top: op0.top, m: op0.m, close: s.prog[1], propIdx, propSlots, propFlags, propNames };
    }
  }
  return (s.$sp = { byM, listEntry, fastCmp });
};

const spSimple = (tmpl, s, vals, H, offset, sp) => {
  const parts = tmpl.parts;
  const n = parts.length;
  let mask = 0;
  for (let i = 0; i < n; i++) {
    const v = vals[i + offset];
    if (v === null || v === undefined || v === false || v === true) continue;
    if (typeof v === 'object') return null;
    if (parts[i][1] === 0) mask |= 1 << i;
  }
  const base = H.__seq;
  const key = base * 16777216 + mask;
  let e = s.$fk === key ? s.$fe : undefined;
  if (e === undefined) {
    let cache = s.fast;
    if (cache === null) cache = s.fast = new Map();
    e = cache.get(key);
    if (e === undefined) {
      if (cache.size >= 64) return null;
      const f = new Frame(s, H, base);
      if (n) {
        f.ph = new Array(n);
        f.pc = new Array(n);
        let seq = base + s.T + s.M;
        for (let i = 0; i < n; i++) {
          const part = parts[i];
          if (part[1] === 0) {
            const isText = (mask >> i) & 1;
            f.ph[i] = isText ? SENTINEL : '';
            f.pc[i] = isText ? (seq++ << 2) | 2 : 0;
          } else if (part[1] === 2) {
            const m = part[0];
            const et = eventType(part[2]);
            const rse = (f.rse ||= [])[m];
            if (rse === undefined) f.rse[m] = et;
            else if (!rse.split(',').includes(et)) f.rse[m] = `${rse},${et}`;
          }
        }
      }
      e = segmentsOf(f, s, mask);
      cache.set(key, e);
    }
    s.$fk = key;
    s.$fe = e;
  }
  if (e === false) return null;
  if (s.$spEv === undefined) {
    let evParts = null, evU = null, refParts = null;
    for (let i = 0; i < n; i++) {
      const part = parts[i];
      if (part[1] === 2) {
        const et = eventType(part[2]);
        (evParts ||= []).push(i, et);
        if (evU === null) evU = [et];
        else if (!evU.includes(et)) evU.push(et);
      } else if (part[1] === 5) {
        (refParts ||= []).push(i);
      }
    }
    s.$spEv = evParts;
    s.$spEvU = evU === null ? null : Object.freeze(evU);
    s.$spRef = refParts;
  }
  const segs = e.segs;
  const order = e.order;
  const ol = order.length;
  H.__seq += s.T + s.M + ol;
  if (s.live) H.__live++;
  const evParts = s.$spEv;
  if (evParts !== null) {
    const evU = s.$spEvU;
    if (H.__evs === null) H.__evs = evU;
    else if (H.__evs !== evU) {
      let evs = H.__evs;
      for (let i = 0; i < evU.length; i++) {
        const et = evU[i];
        if (!evs.includes(et)) {
          if (Object.isFrozen(evs)) evs = H.__evs = evs.slice();
          evs.push(et);
        }
      }
    }
    for (let i = 0; i < evParts.length; i += 2) {
      if (vals[evParts[i] + offset]) {
        const et = evParts[i + 1];
        sp.listen[et] = (sp.listen[et] | 0) + 1;
      }
    }
  }
  const refParts = s.$spRef;
  if (refParts !== null) {
    for (let i = 0; i < refParts.length; i++) {
      const v = vals[refParts[i] + offset];
      if (v) v(REF);
    }
  }
  let str = segs[0];
  for (let k = 0; k < ol; k++) {
    const v = vals[order[k] + offset];
    str += (typeof v === 'string' ? escText(v) : typeof v === 'number' ? v : escText(String(v))) + segs[k + 1];
  }
  return str;
};

const spEmitList = (items, H, sp) => {
  const len = items.length;
  if (len === 0) return '';
  if (H === null) {
    let out = '';
    for (let i = 0; i < len; i++) out += spEmitValue(items[i], null, sp);
    return out;
  }
  const first = items[0];
  if (first === null || typeof first !== 'object' || first.$t === undefined) throw SP_BAIL;
  const tmpl0 = rescope(first.$t, H);
  const s0 = tmpl0.s !== null && tmpl0.s.fb === undefined ? tmpl0.s : compiled(tmpl0, false);
  const info0 = spTmplInfo(tmpl0, s0);
  if (!info0 || !info0.listEntry) throw SP_BAIL;
  for (let i = 1; i < len; i++) {
    const it = items[i];
    if (it === null || typeof it !== 'object' || it.$t !== first.$t) throw SP_BAIL;
  }
  const liveBefore = H.__live;
  const q = s0.T + s0.M;
  const a = H.__seq;
  H.__seq += len * (2 + q);
  const last = H.__seq - 1;
  const total = len * 3;
  const elide = sp.resume && H.__rc === 1 && (sp.cid === true || sp.cid === 'lists') && len >= 2 && H === CTX;
  const startStateless = sp.stateless;
  const fc = info0.fastCmp;
  if (fc !== null) {
    const { C, meta, tag, attrs, top, m, close, propIdx, propSlots, propFlags, propNames } = fc;
    if (!spClassOk(C)) throw SP_BAIL;
    if (hasOwnSsr(C)) {
      const np = propIdx.length;
      const sc = meta.scoped ? (meta.$sc ||= { sid: tag, cls: `sc-${tag}`, op: ['c', `sc-${tag}-h`], pair: null, co: `sc-${tag}-h hydrated` }) : null;
      const ca = attrs.length === 0 ? undefined : attrStr(applyOps(attrs, sc ? [sc.op, HYDRATED] : ONLY_HYDRATED));
      const cp = np > 0 ? {} : null;
      const runSsr = (vals, base, emitMarks) => {
        for (let j = 0; j < np; j++) {
          const v = vals[propIdx[j]];
          if (v !== null && (typeof v === 'object' || typeof v === 'function')) throw SP_BAIL;
          cp[propNames[j]] = v;
        }
        const rn = emitMarks ? (m >= 0 ? ` r:n="${base + top},${base + s0.T + m}"` : ` r:n="${base + top}"`) : '';
        const out = C.__ssr(cp, sp, rn, ca);
        if (out === null) throw SP_BAIL;
        return out;
      };
      const entry0 = runSsr(first.v, a + 2 * len + q * (len - 1), true);
      let rest = '';
      for (let i = 1; i < len; i++) {
        const body = runSsr(items[i].v, a + 2 * len + q * (len - 1 - i), !elide);
        if (elide) rest += body;
        else rest += `<!--^t${a + 2 * i}-->${body}<!--^${a + 2 * i + 1}-->`;
      }
      if (elide && sp.stateless !== startStateless) throw SP_BAIL;
      const cand = H.__live === liveBefore && sp.resume && H.__rc === 1;
      const skip = cand && sp.stateless === startStateless ? (elide ? `~${last}:${total - 2 * (len - 1)}*${len}` : `~${last}:${total}`) : '';
      return `<!--^t${a}${skip}-->${entry0}<!--^${a + 1}-->${rest}`;
    }
    if (!tmpl0.prepared) {
      tmpl0.prepared = true;
      new C();
    }
    const np = propIdx.length;
    const sc = meta.scoped ? (meta.$sc ||= { sid: tag, cls: `sc-${tag}`, op: ['c', `sc-${tag}-h`], pair: null, co: `sc-${tag}-h hydrated` }) : null;
    if (meta.style && !sp.done.has(tag)) {
      sp.done.add(tag);
      sp.styles.unshift(`<style sty-id="${tag}">${cssOf(meta.style)}</style>`);
    }
    const openPrefix = attrs.length === 0
      ? `<${tag} class="${sc ? sc.co : 'hydrated'}"`
      : `<${tag}${attrStr(applyOps(attrs, sc ? [sc.op, HYDRATED] : ONLY_HYDRATED))}`;
    const stateFn = sp.resume ? spStateJson(C) : null;
    let fwInfo = spFlyweight(C);
    const fwSlots = fwInfo !== null ? fwInfo.slots : 0;
    const cmpLt = s0.cmps[0];
    if (tag !== sp.lastTag) {
      sp.seen.add(tag);
      sp.lastTag = tag;
    }
    const bare = sp.bare;
    const resume = sp.resume;
    const scCls = sc !== null ? sc.cls : null;
    const renderOne = (vals, base, emitMarks) => {
      const reuse = fwInfo !== null && !fwInfo.inUse;
      let inst;
      if (reuse) {
        fwInfo.inUse = true;
        inst = fwInfo.fw;
        const iv = inst.__v;
        const dv = fwInfo.defV;
        for (let k = 0; k < fwSlots; k++) iv[k] = dv[k];
        inst.__f = CONNECTED_ONCE;
        inst.__rc = 1;
        inst.__evs = null;
        inst.__seq = 1;
        inst.__live = 0;
        inst.__ctx = RC;
        inst.__ls = null;
        inst.__lt = cmpLt;
        inst.__sc = scCls;
      } else {
        inst = new C();
        if (inst[SIGNALS]) throw SP_BAIL;
        inst.__f = CONNECTED_ONCE;
        inst.__rc = 1;
        inst.__seq = 1;
        inst.__lt = cmpLt;
        if (scCls !== null) inst.__sc = scCls;
      }
      let ok = false;
      try {
        const iv = inst.__v;
        for (let j = 0; j < np; j++) {
          const v = vals[propIdx[j]];
          if (v !== undefined) {
            if (isSignal(v)) throw SP_BAIL;
            if (v !== null && (typeof v === 'object' || typeof v === 'function')) H.__live++;
            const fl = propFlags[j];
            const sl = propSlots[j];
            const val = v === null && typeof iv[sl] === 'string' ? '' : v;
            iv[sl] = fl & PROP ? parseProp(val, fl) : val;
          }
        }
        const id = ++sp.next;
        inst.__idx = id;
        if (bare && resume) sp.state.push('0');
        const prevCtx = CTX;
        const outer = RENDERING;
        CTX = inst;
        RENDERING = inst;
        let out;
        try {
          out = inst.render();
        } catch (e) {
          thrown(e, 'render');
        } finally {
          RENDERING = outer;
        }
        if (out != null && out.$t !== undefined && out.$t.host) throw SP_BAIL;
        let inner;
        try {
          if (out != null && out.$t !== undefined) {
            const rt = rescope(out.$t, inst);
            if (rt.s !== null && rt.s.simple && !rt.s.fb) {
              const simple = spSimple(rt, rt.s, out.v, inst, 0, sp);
              inner = (simple !== null ? simple : spEmitValue(out, inst, sp)) + '<!--^0-->';
            } else {
              inner = spEmitValue(out, inst, sp) + '<!--^0-->';
            }
          } else {
            inner = spEmitValue(out, inst, sp) + '<!--^0-->';
          }
        } finally {
          CTX = prevCtx;
        }
        if (inst.__f & DIRTY) fallback('state changed during the first render');
        inst.__f |= RENDERED | HAS_LOADED;
        let now = false;
        if (resume) {
          if (inst.__evs !== null) now = spRecordEvents(inst.__evs, sp);
          const entry = stateFn(inst, inner);
          if (entry === null) {
            now = true;
            sp.stateless++;
          } else if (entry !== undefined) {
            sp.state[id] = bare ? entry : `"${id}":${entry}`;
          }
          if (now) sp.eager.add(tag);
        }
        let rn = '';
        if (emitMarks) {
          rn = m >= 0 ? ` r:n="${base + top},${base + s0.T + m}"` : ` r:n="${base + top}"`;
        }
        ok = true;
        return `${openPrefix}${rn} s-rs${bare ? '' : `="${id}"`}${now ? ' s-rh' : ''}>${inner}${close}`;
      } finally {
        if (reuse) {
          fwInfo.inUse = false;
          if (!ok || Object.getOwnPropertyNames(inst).length !== fwInfo.keyCount || Object.getOwnPropertySymbols(inst).length !== 0) {
            meta.$spFw = null;
            fwInfo = null;
          }
        }
      }
    };
    const entry0 = renderOne(first.v, a + 2 * len + q * (len - 1), true);
    let rest = '';
    for (let i = 1; i < len; i++) {
      const body = renderOne(items[i].v, a + 2 * len + q * (len - 1 - i), !elide);
      if (elide) rest += body;
      else rest += `<!--^t${a + 2 * i}-->${body}<!--^${a + 2 * i + 1}-->`;
    }
    if (elide && sp.stateless !== startStateless) throw SP_BAIL;
    const cand = H.__live === liveBefore && sp.resume && H.__rc === 1;
    const skip = cand && sp.stateless === startStateless ? (elide ? `~${last}:${total - 2 * (len - 1)}*${len}` : `~${last}:${total}`) : '';
    return `<!--^t${a}${skip}-->${entry0}<!--^${a + 1}-->${rest}`;
  }
  const entry0 = spEmitTemplate(tmpl0, first.v, H, 0, sp, a + 2 * len + q * (len - 1), true);
  let rest = '';
  for (let i = 1; i < len; i++) {
    const body = spEmitTemplate(tmpl0, items[i].v, H, 0, sp, a + 2 * len + q * (len - 1 - i), !elide);
    if (elide) rest += body;
    else rest += `<!--^t${a + 2 * i}-->${body}<!--^${a + 2 * i + 1}-->`;
  }
  if (elide && sp.stateless !== startStateless) throw SP_BAIL;
  const cand = H.__live === liveBefore && sp.resume && H.__rc === 1;
  const skip = cand && sp.stateless === startStateless ? (elide ? `~${last}:${total - 2 * (len - 1)}*${len}` : `~${last}:${total}`) : '';
  return `<!--^t${a}${skip}-->${entry0}<!--^${a + 1}-->${rest}`;
};

const spEmitValue = (v, H, sp) => {
  if (v == null || v === false || v === true) return '';
  if (typeof v === 'object') {
    if (v.$t !== undefined) return spEmitTemplate(v.$t, v.v, H, 0, sp, -1, true);
    if (Array.isArray(v)) return spEmitList(v, H, sp);
    throw SP_BAIL;
  }
  const s = escText(String(v));
  return H ? `<!--^t${H.__seq++}-->${s}` : s;
};

const spEmitTemplate = (tmpl, vals, H, offset, sp, baseOverride, emitMarks) => {
  tmpl = rescope(tmpl, H);
  const s = tmpl.s !== null && tmpl.s.fb === undefined ? tmpl.s : compiled(tmpl, false);
  const info = spTmplInfo(tmpl, s);
  if (!info) throw SP_BAIL;
  if (s.simple && H !== null && baseOverride < 0) {
    const simple = spSimple(tmpl, s, vals, H, offset, sp);
    if (simple !== null) return simple;
  }
  if (s.cmps.length && !s.page && !tmpl.prepared) {
    tmpl.prepared = true;
    for (const c of s.cmps) newInstance(c.tag, c.attrs);
  }
  const base = baseOverride >= 0 ? baseOverride : H ? H.__seq : 0;
  if (baseOverride < 0 && H) {
    H.__seq += s.T + s.M;
    if (s.live) H.__live++;
  }
  const prog = s.prog;
  const byM = info.byM;
  let out = '';
  for (let p = 0; p < prog.length; p++) {
    const op = prog[p];
    if (typeof op === 'string') {
      out += op;
      continue;
    }
    switch (op.k) {
      case OPEN: {
        // A component the single pass does not take stops it before its constructor runs.
        if (op.ci >= 0 && !spClassOk(tags.get(op.tag))) throw SP_BAIL;
        const res = op.ci >= 0 ? newInstance(op.tag, op.attrs) : null;
        if (res !== null) res.__lt = s.cmps[op.ci];
        let ops = null;
        let rse = '';
        const mp = op.m >= 0 ? byM[op.m] : null;
        if (mp !== null) {
          for (let j = 0; j < mp.length; j++) {
            const [pi, type, name] = mp[j];
            const v = vals[pi + offset];
            if (isSignal(v)) throw SP_BAIL;
            switch (type) {
              case 1:
                if (v !== undefined) {
                  if (res !== null) {
                    const meta = res.constructor.__meta;
                    const x = meta.slotOf[name];
                    const mem = x !== undefined ? meta.members[name] : undefined;
                    if (mem !== undefined) {
                      if (H !== null && v !== null && (typeof v === 'object' || typeof v === 'function')) H.__live++;
                      const flags = mem[0];
                      const val = v === null && typeof res.__v[x] === 'string' ? '' : v;
                      res.__v[x] = flags & PROP ? parseProp(val, flags) : val;
                    } else setAttr((ops ||= []), op.tag, res, false, name, v, H);
                  } else setAttr((ops ||= []), op.tag, undefined, s.svgOfM[op.m], name, v, H);
                }
                break;
              case 2: {
                if (H === null) throw SP_BAIL;
                const et = eventType(name);
                let evs = (H.__evs ||= []);
                if (!evs.includes(et)) {
                  if (Object.isFrozen(evs)) evs = H.__evs = evs.slice();
                  evs.push(et);
                }
                if (!rse) rse = et;
                else if (!rse.split(',').includes(et)) rse = `${rse},${et}`;
                if (v) {
                  if (res !== null) res.addEventListener(et, v);
                  sp.listen[et] = (sp.listen[et] | 0) + 1;
                }
                break;
              }
              case 3:
                for (const c of classSet(v)) (ops ||= []).push(['c', c]);
                break;
              case 4:
                if (v != null && v !== '') styleOp((ops ||= []), v);
                break;
            }
          }
        }
        let rn = '';
        if (emitMarks && H && (op.top >= 0 || op.m >= 0)) {
          if (op.top >= 0 && op.m >= 0) rn = ` r:n="${base + op.top},${base + s.T + op.m}"`;
          else if (op.top >= 0) rn = ` r:n="${base + op.top}"`;
          else rn = ` r:n="${base + s.T + op.m}"`;
        }
        const re = rse ? ` r:e="${rse}"` : '';
        if (res !== null) {
          out += spRenderHost(res, sp, op.attrs, ops, rn, re);
        } else {
          out += (ops ? `<${op.tag}${attrStr(applyOps(op.attrs, ops))}` : op.str) + rn + re + '>';
        }
        break;
      }
      case PART:
        out += spEmitValue(vals[op.i + offset], H, sp);
        break;
      case MARK:
        if (!emitMarks && op.top >= 0) break;
        if (!H) {
          if (op.m < 0 && op.data !== '' && op.data !== 'rs') out += `<!--${op.data}-->`;
        } else {
          if (op.top >= 0 && op.m >= 0) out += `<!--^${base + op.top},${base + s.T + op.m}-->`;
          else if (op.top >= 0) out += `<!--^${base + op.top}-->`;
          else out += `<!--^${base + s.T + op.m}-->`;
        }
        break;
      case TEXT:
        if (H) out += `<!--^t${base + op.top}-->`;
        out += escText(op.data);
        break;
    }
  }
  return out;
};

const spRenderHost = (host, sp, attrs, parentOps, rn, re) => {
  const C = host.constructor;
  if (!spClassOk(C)) throw SP_BAIL;
  if (host[SIGNALS]) throw SP_BAIL;
  const meta = C.__meta;
  const id = ++sp.next;
  host.__idx = id;
  if (sp.bare && sp.resume) sp.state.push('0');
  host.__f |= CONNECTED_ONCE;
  let sc = null;
  if (meta.scoped) {
    sc = meta.$sc;
    if (sc === undefined) sc = meta.$sc = { sid: meta.tag, cls: `sc-${meta.tag}`, op: ['c', `sc-${meta.tag}-h`], pair: null, co: `sc-${meta.tag}-h hydrated` };
    host.__sc = sc.cls;
  }
  if (meta.style && !sp.done.has(meta.tag)) {
    sp.done.add(meta.tag);
    sp.styles.unshift(`<style sty-id="${meta.tag}">${cssOf(meta.style)}</style>`);
  }
  if (meta.tag !== sp.lastTag) {
    sp.seen.add(meta.tag);
    sp.lastTag = meta.tag;
  }
  host.__f &= ~DIRTY;
  host.__rc++;
  const prevCtx = CTX;
  const outer = RENDERING;
  CTX = host;
  RENDERING = host;
  let out;
  try {
    out = host.render();
  } catch (e) {
    thrown(e, 'render');
  } finally {
    RENDERING = outer;
  }
  let inner;
  try {
    if (out != null && out.$t !== undefined && out.$t.host) throw SP_BAIL;
    host.__seq = 1;
    inner = spEmitValue(out, host, sp) + '<!--^0-->';
  } catch (e) {
    // The innermost component whose output the single pass could not write is not tried again: the next page with it
    // goes to the general renderer before any `render()` runs, so a component's `render()` runs twice at most once.
    if (e === SP_BAIL && !SP_BLAMED) {
      SP_BLAMED = true;
      meta.$sp = false;
    }
    throw e;
  } finally {
    CTX = prevCtx;
  }
  if (host.__f & DIRTY) fallback('state changed during the first render');
  host.__f |= RENDERED | HAS_LOADED;

  let now = false;
  if (sp.resume) {
    if (host.__evs !== null) now = spRecordEvents(host.__evs, sp);
    const entry = spStateJson(C)(host, inner);
    if (entry === null) {
      now = true;
      sp.stateless++;
    } else if (entry !== undefined) {
      sp.state[id] = sp.bare ? entry : `"${id}":${entry}`;
    }
    if (now) sp.eager.add(meta.tag);
  }
  let attrPart;
  if (!parentOps && !attrs.length) attrPart = ` class="${sc ? sc.co : 'hydrated'}"`;
  else {
    const ops = parentOps ? [...parentOps] : [];
    if (sc) ops.push(sc.op);
    ops.push(HYDRATED);
    attrPart = attrStr(applyOps(attrs, ops));
  }
  return `<${meta.tag}${attrPart}${rn} s-rs${sp.bare ? '' : `="${id}"`}${now ? ' s-rh' : ''}${re}>${inner}`;
};

const spTryRun = (tmpl, resume, ld, cid, nonce, preload) => {
  if (SP_IN_USE) return null;
  const s0 = tmpl.s;
  if (s0 !== null && (s0.$spPage === false || (s0.$spMiss !== undefined && s0.$spMiss * 8 > (s0.$spHit | 0)))) return null;
  let spPage = null;
  SP_BLAMED = false;
  SP_IN_USE = true;
  let st = null;
  if (SP_ROOT.styles.length) SP_ROOT.styles.length = 0;
  if (SP_ROOT.done.size) SP_ROOT.done.clear();
  CTX = null;
  try {
    compiled(tmpl, true);
    const s = tmpl.s;
    if (!spPageOk(s)) return null;
    if (s.$spMiss !== undefined && s.$spMiss * 8 > (s.$spHit | 0)) return null;
    spPage = s;
    const bare = cid === true || cid === 'ids';
    let allRootSsr = true;
    let sealed = true;
    for (let i = 0; i < s.cmps.length; i++) {
      const C = tags.get(s.cmps[i].tag);
      if (!hasOwnSsr(C)) {
        allRootSsr = sealed = false;
        break;
      }
      sealed &&= ssrSealed(C);
    }
    if (!sealed) st = arm();
    // Pure `__ssr` trees never construct `Base` instances, so `lateChange` can never fire and `SP_PAGE`
    // is safe to reuse; mixed trees allocate a per-render `page` so concurrent `await render()` calls
    // cannot share `ctx.late`.
    const page = (RC = allRootSsr
      ? ((SP_PAGE.resume = resume), (SP_PAGE.cid = cid), (SP_PAGE.late = null), (SP_PAGE.listen = resume ? null : Object.create(null)), SP_PAGE)
      : { hosts: [], lists: [], listen: Object.create(null), resume, cid, elv: [], root: SP_ROOT, late: null, init: null, holes: null, place: false, inList: 0, pageHost: null });
    const sp = SP_CTX.reset(resume, cid, bare, allRootSsr, page);
    let body = '';
    const prog = s.prog;
    if (allRootSsr && prog.length === 2 && typeof prog[0] !== 'string' && prog[0].ci === 0 && prog[0].attrs.length === 0 && typeof prog[1] === 'string' && prog[1].length === prog[0].tag.length + 3) {
      const rendered = tags.get(prog[0].tag).__ssr(null, sp, '');
      if (rendered === null) throw SP_BAIL;
      body = rendered;
    } else {
      for (let p = 0; p < prog.length; p++) {
        const op = prog[p];
        if (typeof op === 'string') {
          body += op;
        } else if (op.k === TEXT) {
          body += escText(op.data);
        } else if (op.k === MARK) {
          if (op.m < 0 && op.data !== '' && op.data !== 'rs') body += `<!--${op.data}-->`;
        } else if (op.ci >= 0) {
          const C = tags.get(op.tag);
          if (hasOwnSsr(C)) {
            const args = ssrRootArgs(C, op.attrs);
            if (args !== null) {
              const rendered = C.__ssr(args[0], sp, '', args[1]);
              if (rendered === null) throw SP_BAIL;
              body += rendered;
              const next = prog[p + 1];
              const closeLen = op.tag.length + 3;
              if (typeof next === 'string') {
                if (next.length > closeLen) body += next.slice(closeLen);
                p++;
              }
              continue;
            }
            if (allRootSsr) throw SP_BAIL;
          }
          if (!spClassOk(C)) throw SP_BAIL;
          const inst = newInstance(op.tag, op.attrs);
          inst.__lt = s.cmps[op.ci];
          body += spRenderHost(inst, sp, op.attrs, null, '', '');
        } else {
          body += op.str + '>';
        }
      }
    }
    if (FELL !== null) throw new Fallback(FELL);
    let head = sp.styles.length ? sp.styles.join('') : '';
    if (sp.next && preload) head = preload + head;
    let tail = '';
    if (resume) {
      const e = sp.types.size === 0 ? '' : sp.types.size === 1 ? sp.types.values().next().value : [...sp.types].join(',');
      let json;
      if (sp.buf !== null) {
        json = bare ? `[${sp.buf}]` : sp.buf ? `{${sp.buf.slice(1)}}` : '{}';
      } else if (bare) {
        json = `[${sp.state.join(',')}]`;
      } else {
        let js = '';
        const stArr = sp.state;
        for (let id = 1, n = sp.next; id <= n; id++) {
          const item = stArr[id];
          if (item !== undefined) js += js === '' ? item : `,${item}`;
        }
        json = `{${js}}`;
      }
      const lt = ld ? (sp.eager.size === 0 ? [...sp.seen].join(',') : [...sp.seen].filter((t) => !sp.eager.has(t)).join(',')) : '';
      tail += `<script type="rs/state" e="${e}"${ld ? ` ld="${ld}" lt="${lt}"` : ''}>${json}</script>`;
      if (e) tail += `<script${nonce}>(d=>{const q=[],t="${e}".split(","),f=e=>q.push([e,e.composedPath()]);for(const k of t)d.addEventListener(k,f,!0);d.__rsq={q,off(){for(const k of t)d.removeEventListener(k,f,!0)}};d.dispatchEvent(new Event("rsinit"))})(document)</script>`;
    }
    const out = head + body + tail;
    if (ld && resume && MAYBE_DEFINED) warnDefined(out);
    if (FELL !== null) throw new Fallback(FELL);
    spPage.$spHit = (spPage.$spHit | 0) + 1;
    // A tree with instances waits for what their renders left for later, as the general renderer does.
    return { html: out, ctx: allRootSsr ? NO_LATE : page, pure: allRootSsr };
  } catch (e) {
    // Whatever stopped it (something it does not model, a fallback, an error a render threw), the general renderer
    // renders the page from the start and reaches its own verdict, so a page's result never depends on this path.
    if (spPage !== null) spPage.$spMiss = (spPage.$spMiss | 0) + 1;
    return null;
  } finally {
    RC = null;
    CTX = null;
    RENDERING = null;
    SP_IN_USE = false;
    if (st !== null) disarm(st);
  }
};

/** State by host id as an array (compactIds): the ids are the document order of the hosts, so the index is the id; hosts without state hold 0. */
const positional = (state, n) => {
  const a = new Array(n + 1).fill(0);
  for (const id in state) a[id] = state[id];
  return a;
};

/** A host's content as `renderComponent` left it, as one string: a marker (another host's id) breaks it, so no mark reads across one. */
const flatInner = (x) => {
  if (typeof x === 'string') return x;
  if (!Array.isArray(x)) return undefined;
  let s = '';
  const put = (l) => {
    for (const y of l) {
      if (typeof y === 'string') s += y;
      else if (Array.isArray(y)) put(y);
      else s += '\u0001';
    }
  };
  put(x);
  return s;
};

/** The numbering pass: the markers among the pieces of the markup become ids, `s-rs`, list skips and the state script. */
/** What an elided mark writes when the list is not kept as the server left it (see `RC.elv`): a string as it is, else the comments of a start. */
const elvText = (v) => (typeof v === 'string' ? v : v > 0 ? `<!--^${v - 1}--><!--^t${v}-->` : `<!--^t${-v}-->`);
const number = (w, page, resume, ld, cid, nonce = '', preload = '', o = null) => {
  // `o.idBase`: a part rendered apart (`render.part`): its hosts have explicit ids from there on, whatever `cid` says.
  const explicit = o !== null && o.idBase !== undefined;
  const bare = !explicit && (cid === true || cid === 'ids');
  const state = resume ? {} : null;
  const types = new Set();
  const seen = new Set(), eager = new Set();
  const ids = new Array(page.hosts.length);
  const startAt = [];
  const startCount = [];
  const elAt = [];
  const OUT = [page.root.styles.join('')];
  const dir = (o !== null && o.directives) || null;
  let statics = false;
  let next = 0;
  let stateless = 0;
  let lastTag = null;
  let lastType = null;
  let lastNow = false;
  // Walks the pieces in document order; a marker's slot in OUT becomes what it stands for.
  const walk = (list) => {
    for (let n = 0; n < list.length; n++) {
      const x = list[n];
      if (typeof x === 'string') {
        if (x !== '') OUT.push(x);
        continue;
      }
      if (typeof x !== 'number') {
        walk(x);
        continue;
      }
      const kind = x & 15;
      const val = x >> 4;
      const i = OUT.length;
      switch (kind) {
        case M_HOST: {
          const host = page.hosts[val];
          const tag = host.constructor.__meta.tag;
          // A static element (`directives.noJs`, docs/pages.md "Static parts"): no number, no state; `stripStatic` takes its marks out.
          if (dir !== null && dir.noJs.has(tag)) {
            ids[val] = 'x';
            statics = true;
            OUT.push(' s-static');
            break;
          }
          const later = dir !== null ? dir.later.get(tag) : undefined;
          const id = explicit ? o.idBase + next++ : ++next;
          ids[val] = id;
          let now = false;
          if (state) {
            const entry = stateEntry(host, hasNumRefs(host.constructor) ? flatInner(host.__inner) : undefined);
            const evs = host.__evs;
            if (evs !== null) {
              for (let e = 0; e < evs.length; e++) {
                const type = evs[e];
                // The events of the host before this one, as they were seen: the same answer.
                if (type === lastType) {
                  if (lastNow) now = true;
                  continue;
                }
                lastType = type;
                if (DELEGATED.has(type)) {
                  types.add(type);
                  lastNow = false;
                } else lastNow = ELEMENT_ON.has(`on${type}`);
                if (lastNow) now = true;
              }
            }
            if (entry === null) {
              now = true;
              stateless++;
            } else if (entry) state[id] = entry;
          }
          if (tag !== lastTag) {
            seen.add(tag);
            lastTag = tag;
          }
          if (now) eager.add(tag);
          OUT.push(` s-rs${bare ? '' : `="${id}"`}${now ? ' s-rh' : ''}${later === undefined ? '' : ` s-load="${later}"`}`);
          break;
        }
        case M_LISTSTART:
          startAt[val] = i;
          startCount[val] = stateless;
          OUT.push('');
          break;
        case M_LISTEND: {
          const list = page.lists[val];
          if (state && stateless === startCount[val]) {
            if (list.elide) {
              const len = list.items.length;
              OUT[startAt[val]] = `~${list.last}:${list.total - 2 * (len - 1)}*${len}`;
              for (const e of list.eids) elAt[e] = -1;
            } else OUT[startAt[val]] = `~${list.last}:${list.total}`;
          }
          break;
        }
        case M_EO:
          elAt[val] = i;
          OUT.push('');
          break;
        case M_HOLE:
          OUT.push({ hole: val });
          break;
        case M_DOT:
          OUT.push(`${ids[val]}.`);
          break;
        case M_ID:
          OUT.push(`${ids[val]}`);
          break;
        default:
          OUT.push(`${ids[val]}:`);
      }
    }
  };
  walk(w);
  // What a list that is not kept as the server left it (or not regular) writes in full; kept lists were blanked above (-1).
  for (let e = 0; e < elAt.length; e++) if (elAt[e] >= 0) OUT[elAt[e]] = elvText(page.elv[e]);
  if (statics) {
    // (The first piece is the head's styles, apart from the markup.)
    const head = OUT.shift();
    stripStatic(OUT);
    OUT.unshift(head);
  }
  // A page with hosts is hydrated by the client's hydration chunk: fetched alongside the runtime.
  if (next && preload) OUT[0] = preload + OUT[0];
  if (o !== null && o.pieces) {
    // A page or a part for `pages.js`: the pieces and what the state script is made of, not the script.
    return { head: OUT[0], pieces: OUT.slice(1), state: state === null ? null : bare ? positional(state, next) : state, types: [...types], seen: [...seen], eager: [...eager], hosts: next, bare };
  }
  if (state) {
    const e = [...types].join(',');
    const json = JSON.stringify(bare ? positional(state, next) : state);
    OUT.push(`<script type="rs/state" e="${e}"${ld ? ` ld="${ld}" lt="${[...seen].filter((t) => !eager.has(t))}"` : ''}>${json.includes('<') ? json.replace(/</g, '\\u003c') : json}</script>`);
    if (e) OUT.push(`<script${nonce}>(d=>{const q=[],t="${e}".split(","),f=e=>q.push([e,e.composedPath()]);for(const k of t)d.addEventListener(k,f,!0);d.__rsq={q,off(){for(const k of t)d.removeEventListener(k,f,!0)}};d.dispatchEvent(new Event("rsinit"))})(document)</script>`);
  }
  const out = OUT.join('');
  return out;
};
