// The stencilrs runtime for native views (spike, docs/spike-native.md).
//
// Components compiled for the stencilrs runtime (`fine.rs`: a static template and a list of
// dynamic parts) run here unchanged. Instead of the DOM, they render into the Rust node tree
// (native/core/src/engine.rs) through `globalThis.__native`; a commit there turns the tree into
// native views. Supported: props, state, watchers, events (`onClick`, `@Event`), child holes,
// keyed lists (moves by longest increasing subsequence), class and style parts, refs, child
// components, functional components, `componentWillLoad` / `componentDidLoad` /
// `componentDidRender`. Not yet: `<Host>` parts, slots, spreads, `@Listen`, `@Method` waits.

const N = globalThis.__native;

const PROP = 1;
const T_STRING = 64, T_NUMBER = 128, T_BOOLEAN = 256;
const LOADED = 1, CONNECTED = 8;
// Part types, as fine.rs writes them.
const P_NODE = 0, P_ATTR = 1, P_EVENT = 2, P_CLASS = 3, P_STYLE = 4, P_REF = 5, P_TEXT = 8;

const later = typeof queueMicrotask === 'function' ? queueMicrotask : (f) => Promise.resolve().then(f);

/** Component tag → class. */
const tags = new Map();
/** Host node id → component instance. */
const instances = new Map();
/** Node id → { event: handler }. */
const handlers = new Map();

export const template = (html, parts = [], svg = false, host = null) => {
  if (host && host.length) throw new Error('stencilrs native: <Host> attributes are not supported yet');
  return { id: N.template(html), parts };
};
export const t = (tmpl, v, k) => ({ $t: tmpl, v, k });

const parseProp = (v, flags) => {
  if (v == null || typeof v === 'object') return v;
  if (flags & T_NUMBER && typeof v === 'string') return parseFloat(v);
  if (flags & T_BOOLEAN && typeof v === 'string') return v !== 'false';
  if (flags & T_STRING && typeof v !== 'string') return String(v);
  return v;
};

export class Base {
  constructor() {
    this.__v = new Map();
    this.__f = 0;
    this.__node = 0;
    this.__hole = null;
    this.__q = false;
  }
  __schedule() {
    if (this.__q) return;
    this.__q = true;
    later(() => {
      this.__q = false;
      if (this.__node) this.__render();
    });
  }
  __render() {
    if (!this.__hole) {
      const end = N.marker();
      N.insert(this.__node, end, 0);
      this.__hole = hole(end, this.__node);
    }
    setHole(this.__hole, this.render ? this.render() : null);
    this.componentDidRender?.();
  }
  __load() {
    this.__f |= CONNECTED;
    this.connectedCallback?.();
    const go = () => {
      if (!this.__node) return;
      this.__render();
      this.__f |= LOADED;
      this.componentDidLoad?.();
    };
    const p = this.componentWillLoad?.();
    if (p && typeof p.then === 'function') p.then(go);
    else go();
  }
}

export const define = (Cstr, meta) => {
  for (const [name, m] of Object.entries(meta.members || {})) {
    const flags = typeof m === 'number' ? m : m[0];
    const watchers = meta.watchers?.[name];
    Object.defineProperty(Cstr.prototype, name, {
      configurable: true,
      enumerable: true,
      get() {
        return this.__v.get(name);
      },
      set(value) {
        if (flags & PROP) value = parseProp(value, flags);
        const old = this.__v.get(name);
        if (old === value) return;
        this.__v.set(name, value);
        if (this.__f & LOADED) {
          if (watchers) for (const w of watchers) this[w](value, old, name);
          this.__schedule();
        }
      },
    });
  }
  Object.defineProperty(Cstr, '__meta', { value: meta });
  tags.set(meta.tag, Cstr);
  N.registerTag(meta.tag, (meta.style || []).join('\n'));
};

const createComponent = (id) => {
  const Cstr = tags.get(N.tag(id));
  const el = new Cstr();
  el.__node = id;
  instances.set(id, el);
  later(() => el.__load());
  return el;
};

/** Frees what a removal returned: component hosts and nodes with handlers. */
const dropped = (ids) => {
  for (let i = 0; i < ids.length; i++) {
    const id = ids[i];
    handlers.delete(id);
    const el = instances.get(id);
    if (el) {
      instances.delete(id);
      el.__node = 0;
      el.disconnectedCallback?.();
    }
  }
};
const remove = (id) => dropped(N.remove(id));

// ---------------------------------------------------------------------------------------------
// Template instances and parts

const instantiate = (tmpl, host) => {
  const r = N.instantiate(tmpl.id, host);
  let i = 0;
  const nt = r[i++];
  const top = r.slice(i, i + nt);
  i += nt;
  const nm = r[i++];
  const marks = r.slice(i, i + nm);
  i += nm;
  const nh = r[i++];
  for (let j = 0; j < nh; j++) createComponent(r[i + j]);
  return { tmpl, top, marks, host, vals: [], holes: [] };
};

const update = (inst, vals) => {
  const parts = inst.tmpl.parts;
  const old = inst.vals;
  for (let i = 0; i < parts.length; i++) {
    const v = vals[i];
    if (i < old.length && old[i] === v && (v === null || typeof v !== 'object')) continue;
    // Indexing, not destructuring: QuickJS destructures through the iterator protocol.
    const p = parts[i];
    const type = p[1];
    const node = inst.marks[p[0]];
    switch (type) {
      case P_NODE:
        setHole((inst.holes[i] ||= hole(node, inst.host)), v);
        break;
      case P_ATTR:
        setAttr(node, p[2], v);
        break;
      case P_EVENT:
        setEvent(node, (p[3] ??= eventName(p[2])), v);
        break;
      case P_CLASS:
        N.setAttr(node, 'class', classString(v));
        break;
      case P_STYLE:
        N.setAttr(node, 'style', styleString(v));
        break;
      case P_REF:
        if (typeof v === 'function') v(instances.get(node) ?? { id: node });
        break;
      case P_TEXT:
        N.setAttr(node, 'value', v == null ? '' : String(v));
        break;
      default:
        throw new Error(`stencilrs native: part type ${type} is not supported yet`);
    }
  }
  inst.vals = vals;
};

const setAttr = (node, name, v) => {
  const el = instances.get(node);
  if (el) {
    el[name] = v;
    return;
  }
  if (name === 'key') return;
  N.setAttr(node, name, v == null || v === false ? null : v === true ? '' : String(v));
};

// Stencil maps `onClick` to `click` when `onclick` is a window event; there is no window here.
const DOM_EVENTS = new Set(['click', 'dblclick', 'input', 'change', 'focus', 'blur', 'keydown', 'keyup', 'scroll', 'touchstart', 'touchend', 'touchmove', 'submit', 'load', 'error']);
const eventName = (name) => {
  const lower = name.toLowerCase().slice(2);
  return DOM_EVENTS.has(lower) ? lower : name[2].toLowerCase() + name.slice(3);
};

const setEvent = (node, type, fn) => {
  let hs = handlers.get(node);
  if (!hs) handlers.set(node, (hs = {}));
  if (!(type in hs) && DOM_EVENTS.has(type)) N.listen(node, type);
  hs[type] = fn;
};

const classString = (v) => {
  if (v == null || v === false) return '';
  if (typeof v === 'string') return v;
  if (Array.isArray(v)) return v.filter(Boolean).join(' ');
  return Object.keys(v).filter((k) => v[k]).join(' ');
};
const UNITLESS = new Set(['opacity', 'flex', 'flexGrow', 'flexShrink', 'fontWeight', 'lineHeight', 'zIndex', 'order']);
const styleString = (v) => {
  if (v == null) return '';
  if (typeof v === 'string') return v;
  let s = '';
  for (const k in v) {
    const val = v[k];
    if (val == null || val === false) continue;
    const prop = k.startsWith('--') ? k : k.replace(/[A-Z]/g, '-$&').toLowerCase();
    s += `${prop}:${typeof val === 'number' && !UNITLESS.has(k) ? val + 'px' : val};`;
  }
  return s;
};

// ---------------------------------------------------------------------------------------------
// Holes: a child expression. `end` is its marker; what it shows sits right before it.

const hole = (end, host) => ({ end, host, kind: 0, text: 0, inst: null, items: null });
const K_TEXT = 1, K_TMPL = 2, K_LIST = 3;

const clear = (h) => {
  if (h.kind === K_TEXT) remove(h.text);
  else if (h.kind === K_TMPL) for (const n of h.inst.top) remove(n);
  else if (h.kind === K_LIST) for (const it of h.items) removeItem(it);
  h.kind = 0;
  h.inst = h.items = null;
  h.text = 0;
};

const setHole = (h, v) => {
  if (v == null || v === false || v === true || v === '') {
    if (h.kind) clear(h);
    return;
  }
  if (Array.isArray(v)) return setList(h, v);
  if (typeof v === 'object' && v.$t) {
    if (h.kind === K_TMPL && h.inst.tmpl === v.$t) return update(h.inst, v.v);
    if (h.kind) clear(h);
    h.inst = instantiate(v.$t, h.host);
    update(h.inst, v.v);
    const top = h.inst.top;
    for (let i = 0; i < top.length; i++) N.insertBefore(top[i], h.end);
    h.kind = K_TMPL;
    return;
  }
  if (typeof v === 'object') throw new Error('stencilrs native: h() vnodes are not supported yet');
  const s = String(v);
  if (h.kind === K_TEXT) return N.setText(h.text, s);
  if (h.kind) clear(h);
  h.text = N.text(s);
  N.insertBefore(h.text, h.end);
  h.kind = K_TEXT;
};

// Keyed lists. Each item is a hole of its own, ending at its own marker.
const keyOf = (v, i) => (v !== null && typeof v === 'object' && v.k !== undefined ? v.k : i);
const firstOf = (it) => (it.hole.kind === K_TMPL ? it.hole.inst.top[0] : it.hole.kind === K_TEXT ? it.hole.text : it.marker);
const nodesOf = (it) => {
  const h = it.hole;
  const ns = h.kind === K_TMPL ? [...h.inst.top] : h.kind === K_TEXT ? [h.text] : [];
  ns.push(it.marker);
  return ns;
};
const removeItem = (it) => {
  clear(it.hole);
  N.remove(it.marker);
};

const setList = (h, arr) => {
  if (h.kind !== K_LIST) {
    if (h.kind) clear(h);
    h.kind = K_LIST;
    h.items = [];
  }
  const old = h.items;
  const next = new Array(arr.length);
  const sources = new Array(arr.length);
  // Fast path: the same keys in the same order (an update in place, no moves).
  if (old.length === arr.length) {
    let same = true;
    for (let i = 0; i < arr.length; i++) {
      if (old[i].key !== keyOf(arr[i], i)) {
        same = false;
        break;
      }
    }
    if (same) {
      for (let i = 0; i < arr.length; i++) setHole(old[i].hole, arr[i]);
      return;
    }
  }
  const byKey = new Map();
  for (let i = 0; i < old.length; i++) byKey.set(old[i].key, i);
  for (let i = 0; i < arr.length; i++) {
    const v = arr[i];
    const key = keyOf(v, i);
    const j = byKey.get(key);
    if (j !== undefined) {
      byKey.delete(key);
      next[i] = old[j];
      sources[i] = j;
      setHole(old[j].hole, v);
    } else {
      next[i] = { key, v, marker: 0, hole: null };
      sources[i] = -1;
    }
  }
  byKey.forEach((j) => removeItem(old[j]));
  const keep = lis(sources);
  let ref = h.end;
  for (let i = next.length - 1; i >= 0; i--) {
    const it = next[i];
    if (sources[i] === -1) {
      it.marker = N.marker();
      N.insertBefore(it.marker, ref);
      it.hole = hole(it.marker, h.host);
      setHole(it.hole, it.v);
      it.v = undefined;
    } else if (!keep.has(i)) {
      for (const n of nodesOf(it)) N.insertBefore(n, ref);
    }
    ref = firstOf(it);
  }
  h.items = next;
};

/** Indices of `sources` (old positions, -1 for new) that form a longest increasing subsequence. */
const lis = (sources) => {
  const tails = [];
  const prev = new Array(sources.length);
  for (let i = 0; i < sources.length; i++) {
    const s = sources[i];
    if (s < 0) continue;
    let lo = 0, hi = tails.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (sources[tails[mid]] < s) lo = mid + 1;
      else hi = mid;
    }
    prev[i] = lo > 0 ? tails[lo - 1] : -1;
    tails[lo] = i;
  }
  const keep = new Set();
  for (let i = tails.length ? tails[tails.length - 1] : -1; i >= 0; i = prev[i]) keep.add(i);
  return keep;
};

// ---------------------------------------------------------------------------------------------
// Stencil APIs

export const createEvent = (el, name) => ({
  emit: (detail) => {
    const ev = dispatch(el.__node, name, detail);
    return ev;
  },
});

/** A functional component call (`<Fn a={1}>…</Fn>`). */
export const fc = (fn, props, children) => {
  if (typeof fn === 'string') throw new Error('stencilrs native: dynamic tags are not supported yet');
  return fn(props, children, { forEach: (c, cb) => c.forEach(cb), map: (c, cb) => c.map(cb) });
};

export const Build = { isBrowser: false, isServer: false, isDev: false, isTesting: false, isNative: true };
export const getElement = (ref) => ref;
export const forceUpdate = (el) => el.__schedule?.();
export const writeTask = (cb) => later(cb);
export const readTask = (cb) => later(cb);
export const getAssetPath = (path) => path;
export const Env = {};
export const Host = { __host: true };
export const Fragment = (_props, children) => children;

// ---------------------------------------------------------------------------------------------
// What the host (Rust) calls

const dispatch = (id, type, detail) => {
  const ev = {
    type,
    detail,
    target: instances.get(id) ?? { id },
    defaultPrevented: false,
    stopped: false,
    stopPropagation() {
      this.stopped = true;
    },
    preventDefault() {
      this.defaultPrevented = true;
    },
  };
  for (let n = id; n && !ev.stopped; n = N.parent(n)) {
    const f = handlers.get(n)?.[type];
    if (f) {
      ev.currentTarget = instances.get(n) ?? { id: n };
      f(ev);
    }
  }
  return ev;
};

globalThis.__rs_dispatch = dispatch;
globalThis.__rs_mount = (tag, props = {}) => {
  if (!tags.has(tag)) throw new Error(`stencilrs native: <${tag}> is not defined`);
  const id = N.createElement(tag, 0);
  N.insert(1, id, 0);
  const el = createComponent(id);
  Object.assign(el, props);
  return id;
};
globalThis.__rs_find = (tag) => {
  for (const el of instances.values()) if (el.constructor.__meta.tag === tag) return el;
  return undefined;
};
