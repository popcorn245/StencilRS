// Experimental: the stencilrs runtime (componentExport: 'stencilrs').
//
// Stencil components, the same source, without a virtual DOM. stencilrs compiles each JSX tree
// in `render()` to a static template (parsed once, cloned per use) plus the list of its dynamic
// parts; `render()` returns the template and the values of those parts. Updating a component
// compares each value with the last one and touches only the parts that changed, as Lit does.
// `render()` still runs on every change, so components behave as they do on Stencil's runtime.
//
// Covered: @Prop (attribute parsing, reflect, mutable), @State, @Event, @Element, @Method, @Watch,
// @Listen, the load/update/render lifecycle, componentOnReady, forceUpdate, shadow or light DOM,
// adopted styles, keyed and unkeyed lists, class/style objects, refs, spreads, events.
// Also: scoped CSS, slot relocation outside shadow DOM, functional components, child-before-parent
// load order, modes/Env, HMR, and hydration of server markup (runtime-server.js). Not covered: the
// lazy loader (Vite splits code).

// Hydration and resuming (runtime-hydrate.js; `H.<name>` below). `lazyHydration` (a Vite plugin option) is the one that changes this line: the plugin replaces it with
// `let H = null; const hydrateLoaded = (m) => (H = m);` (see `applyRuntimeFeatures`), and `whenHydrate` fills it in once the module has loaded.
import * as H from './runtime-hydrate.js'; // (a line of its own: the replacement is longer, which moves nothing after it)

// ---------------------------------------------------------------------------------------------
// Templates

const MARK = 'rs';
// Features. All on unless the build turns one off by defining its `__RS_FEAT_*__` constant as `false` (the Vite plugin's
// `runtimeFeatures` option does, docs/spike-runtime-size.md): `typeof` on an undefined name is safe, so the bundler folds
// each of these to a literal and the code behind a `false` one is dropped. A page that uses a feature the build turned off
// is not supported (the component still renders, without that feature).
/* eslint-disable no-undef */
// Rendering on the server (runtime-server.js). A browser build never needs it.
const F_SERVER = typeof __RS_FEAT_SERVER__ === 'undefined' || !!__RS_FEAT_SERVER__;
// Hydration in place of server markup (claim scanning, deferred lists).
const F_HYDRATE = typeof __RS_FEAT_HYDRATE__ === 'undefined' || !!__RS_FEAT_HYDRATE__;
// Resuming: the state script, event delegation, waking components. Needs hydration.
const F_RESUME = F_HYDRATE && (typeof __RS_FEAT_RESUME__ === 'undefined' || !!__RS_FEAT_RESUME__);
// Components without shadow DOM: slot relocation, scoped and global style injection, `scoped` classes.
const F_LIGHT = typeof __RS_FEAT_LIGHT__ === 'undefined' || !!__RS_FEAT_LIGHT__;
// Signals as part values (`{count}`), Stencil's and TC39's.
const F_SIGNALS = typeof __RS_FEAT_SIGNALS__ === 'undefined' || !!__RS_FEAT_SIGNALS__;
// `h()` vnodes rendered by node parts, and spreads: code that calls `h` directly (functional components).
const F_VNODE = typeof __RS_FEAT_VNODE__ === 'undefined' || !!__RS_FEAT_VNODE__;
// The hot-reload hooks (runtime-hot.js), dev only.
const F_HOT = typeof __RS_FEAT_HOT__ === 'undefined' || !!__RS_FEAT_HOT__;
/* eslint-enable no-undef */
// `lazyHydration` (Vite plugin option, off by default): hydration and resuming (runtime-hydrate.js) are a chunk of their own, loaded only when the page
// was rendered by a server. Off, they are part of this module, as they were before the split: the bundler follows the static import below, and the
// code that loads the chunk is dropped.
const F_LAZYH = F_HYDRATE && typeof __RS_LAZY_HYDRATION__ !== 'undefined' && !!__RS_LAZY_HYDRATION__;
// Set by `@popcorn245/stencilrs/runtime/server` before this module loads.
const SERVER = F_SERVER && !!globalThis.__RS_SERVER__;
let noHydrate = false;
// `lazyHydration`: `held` is what waits for the chunk (tags to register, hosts to connect), `loading` the chunk's load.
let held = [];
let loading;
const SVG_NS = 'http://www.w3.org/2000/svg';

/**
 * A compiled template. `html` marks each element with dynamic parts with an `rs` attribute and
 * each child hole with an `<!--rs-->` comment; `parts` is `[mark index, type, name?]` per value.
 * `host` lists the parts bound to the host element (`<Host>` attributes), which come first in
 * the values.
 */
export const template = (html, parts = [], svg = false, host = null) => ({ html, parts, svg, host, el: null, marks: 0 });

/** A template and the values of its parts: what compiled JSX evaluates to. */
export const t = (tmpl, v, k) => ({ $t: tmpl, v, k });

const prepare = (tmpl) => {
  globalThis.$rsLazy?.(tmpl.html); // a `lazy` build (lazy-client.js): loads the tags this template writes that are not there yet
  if (F_RESUME && (!F_LAZYH || H)) H.prepare(tmpl.html);
  const te = document.createElement('template');
  te.innerHTML = tmpl.svg ? `<svg>${tmpl.html}</svg>` : tmpl.html;
  let content = te.content;
  if (tmpl.svg) {
    const svg = content.firstChild;
    content = document.createDocumentFragment();
    while (svg.firstChild) content.appendChild(svg.firstChild);
  }
  // Number the marked nodes in document order; strip the attribute marks.
  const walker = document.createTreeWalker(content, 129 /* elements and comments */);
  const order = [];
  let i = 0;
  let hasSvg = tmpl.svg;
  for (let n = walker.nextNode(); n; n = walker.nextNode(), i++) {
    if (n.nodeType === 8 ? n.data === MARK : n.hasAttribute(MARK)) {
      order.push(i);
      if (n.nodeType === 1) {
        n.removeAttribute(MARK);
        if (!hasSvg && n.namespaceURI === SVG_NS) hasSvg = true;
      }
    }
  }
  tmpl.el = content;
  tmpl.order = order;
  tmpl.hasSvg = hasSvg;
};

// ---------------------------------------------------------------------------------------------
// Hydration in place
//
// Every node a render creates and later needs (an instance's first and top-level nodes, the
// nodes its parts bind to, the text and markers of holes and lists) is "claimed" in creation
// order with a number per host. On the server the number goes on the node and the serializer
// writes it out (`r:n="<host>.<n>"`, or a `<!--^...-->` comment for text and comments). On
// the client, the first render of a server-rendered host looks each claimed node up by its
// number instead of creating it, so the server's DOM is kept as it is. Any disagreement (a
// missing number, another tag) throws MISMATCH and the host renders again from scratch.

const MISMATCH = { mismatch: true };
const claim = (host, shape, make) => {
  if (!host) return make();
  const map = F_HYDRATE && host.__adoptMap;
  if (map) {
    const n = map.get(host.__seq++);
    if (n === undefined || (n.nodeType === 1 ? n.localName : n.nodeType) !== shape) throw MISMATCH;
    return n;
  }
  const n = make();
  if (SERVER) {
    (n.__rsn ||= []).push(host.__seq++);
    n.__rsh = host;
  }
  return n;
};
const adopting = (host) => F_HYDRATE && !!(host && host.__adoptMap);

const instantiate = (orig, host, trackTop) => {
  const tmpl = F_LIGHT ? rescope(orig, host) : orig;
  if (!tmpl.el) prepare(tmpl);
  if (F_HYDRATE && adopting(host)) {
    const inst = H.adopt(tmpl, host);
    inst.h = host;
    inst.tmpl = orig;
    return inst;
  }
  const inst = cloneInstance(tmpl, host, trackTop);
  inst.h = host;
  inst.tmpl = orig;
  if (SERVER && host) {
    for (const n of inst.top) if (n !== inst.start) claim(host, 0, () => n);
    for (const p of inst.marked) claim(host, 0, () => p);
    // A template with something the client must run (an event, a ref, a spread, a slot): a
    // list holding one can't be kept as the server left it (see `setList`).
    if ((tmpl.live ??= tmpl.parts.some(([, type]) => type === 2 || (type >= 5 && type !== 8)))) host.__live = (host.__live | 0) + 1;
  }
  inst.marked = null;
  return inst;
};

/**
 * Compiled templates carry `sc-<tag>` (and `-s`) on a scoped component's elements; one with style modes uses the mode's scope
 * (`sc-<tag>-<mode>`, Stencil's getScopeId). Its templates are copied once per mode with the classes renamed.
 */
const scopeOf = (host) => {
  const m = host.constructor?.__meta;
  return (host.__sc ??= m?.scoped ? `sc-${m.style ? styleOf(host, m)[1] : m.tag}` : '');
};
const TAG_RE = /<([a-zA-Z][^\s>/]*)((?:[^>"']|"[^"]*"|'[^']*')*)>/g;
/** Stamps `sc` on every element of a template compiled outside the scoped component (a helper or functional component in another module). */
const stamp = (html, sc) =>
  html.replace(TAG_RE, (_, tag, rest) => (/ class="/.test(rest) ? `<${tag}${rest.replace(/ class="([^"]*)"/, (_, c) => ` class="${c} ${sc}"`)}>` : `<${tag} class="${sc}"${rest}>`));
const rescope = (tmpl, host) => {
  const sc = host && scopeOf(host);
  if (!sc) return tmpl;
  const old = `sc-${host.constructor.__meta.tag}`;
  // A template of the component's own file carries `sc-<tag>`; one from another module carries none and takes the scope of the host rendering it.
  const own = (tmpl.$o ??= / class="(?:[^"]* )?sc-/.test(tmpl.html));
  // (A scoped component with no styles has no scope class on its own elements either.)
  if (own ? sc === old : !host.constructor.__meta.style) return tmpl;
  return ((tmpl.$m ||= {})[sc] ||= {
    ...tmpl,
    el: null,
    html: own
      ? tmpl.html.replace(/ class="([^"]*)"/g, (_, c) => ` class="${c.split(' ').map((k) => (k === old ? sc : k === `${old}-s` ? `${sc}-s` : k)).join(' ')}"`)
      : stamp(tmpl.html, sc),
  });
};

/** The marked nodes of a template's content (or a clone of it), in order: `order` is their places among its elements and comments. */
const pick = (frag, order) => {
  const marked = [];
  if (order.length) {
    const walker = document.createTreeWalker(frag, 129);
    let i = 0, j = 0, want = order[0];
    for (let n = walker.nextNode(); n; n = walker.nextNode(), i++) {
      if (i === want) {
        marked.push(n);
        want = order[++j];
        if (want === undefined) break;
      }
    }
  }
  return marked;
};

/** Whether a template placed before `marker` could have its top-level nodes relocated by another light-DOM host. */
const needsTop = (marker, host) => {
  if (marker.__lp !== undefined) return true;
  const p = marker.parentNode;
  return !!p && p !== host && !p.__flat && (p.nodeType === 11 ? !p.host : p.nodeType === 1 && p.localName.includes('-'));
};

const cloneInstance = (tmpl, host, trackTop) => {
  const frag = document.importNode(tmpl.el, true);
  const marked = pick(frag, tmpl.order);
  const hasSvg = tmpl.hasSvg;
  const parts = tmpl.parts.map(([m, type, name]) => makePart(type, marked[m], name, hasSvg && marked[m].namespaceURI === SVG_NS, host));
  // An empty text node first, so the instance is a contiguous range from `start` to `end`
  // (a hole at either edge inserts its content inside it).
  const start = document.createTextNode('');
  frag.insertBefore(start, frag.firstChild);
  // The top-level nodes and holes, for when a slotting host scatters them (see `place`), or when the server claims them.
  const top = (F_LIGHT && trackTop) || (SERVER && host) ? Array.from(frag.childNodes) : null;
  let topParts = null;
  if (F_LIGHT && trackTop) {
    for (const p of parts) if ((p instanceof NodePart || p instanceof SlotPart) && p.m.parentNode === frag) (topParts ||= new Map()).set(p.m, p);
  }
  return { tmpl, frag, parts, start, end: frag.lastChild, top, topParts, marked };
};

const setPart = (p, v, host) => {
  if (F_SIGNALS && (p.$s !== undefined || (v !== null && typeof v === 'object' && v.$t === undefined && !Array.isArray(v) && isSignal(v)))) bind(p, v, host);
  else p.set(v);
};

const update = (inst, values, offset = 0) => {
  const parts = inst.parts;
  for (let i = 0; i < parts.length; i++) setPart(parts[i], values[i + offset], inst.h);
};

// ---------------------------------------------------------------------------------------------
// Signals bound to parts
//
// A part whose value is a signal itself (`{count}`, not `{count.value}`) follows it: the part is
// set now and again whenever the signal changes, without its component rendering. Two kinds:
//
// - Stencil 5's own (`@stencil/core/signals`, Preact signals), which Stencil's vdom binds the
//   same way: anything with `peek()` and `subscribe()`.
// - TC39 signals, once `@popcorn245/stencilrs/signals` is loaded: it installs
//   `{ is(v), watch(signal, apply) }` (it owns the polyfill; this file never imports it).
//
// A binding ends when its part is given another value or removed, and pauses while its component
// is disconnected.

let sig = F_SIGNALS ? globalThis.__RS_SIGNALS__ || null : null;
if (F_SIGNALS) globalThis.__RS_BIND__ = (s) => (sig = s);
const subscribes = (v) => typeof v.peek === 'function' && typeof v.subscribe === 'function';
const isSignal = (v) => subscribes(v) || (sig !== null && sig.is(v));
const follow = (p) => {
  const s = p.$s;
  if (!subscribes(s)) return sig.watch(s, (v) => put(p, v, typeof v === 'string' || typeof v === 'number' ? String(v) : null));
  const apply = (v) => p.set(v);
  // On the server a render happens once: nothing to watch, nothing to leak per request.
  if (SERVER) return apply(s.peek()), null;
  return join(s, p);
};
// A signal's new value into a part. Text is the common case: `t` is the value as text (made once
// per write by the caller, or null), written straight to a hole already showing text (NodePart) or
// to a text-only element's text (TextPart, no `defer`). Anything else goes through `set`.
const put = (p, v, t) => {
  if (t !== null && p.text && !p.defer && (p instanceof NodePart || p instanceof TextPart)) {
    if (p instanceof NodePart) {
      if (p.v !== v) (p.v = v), (p.text.data = t);
    } else if (p.s !== t) (p.s = t), (p.text.data = t);
  } else p.set(v);
};
// Stencil signals: one subscription per source signal, however many parts show it, fanned out to
// its parts, synchronously on each write (Stencil's own semantic; `batch()` groups them).
// Preact makes an effect per `subscribe`, which was the cost of a thousand cells on one signal.
const fan = new Map();
// An entry holds one part in `p` (`parts` null: the common case, a signal of its own) until a
// second joins, then an array (`parts`, with null holes while firing), and one part again once
// it is back to one.
const join = (s, p) => {
  let e = fan.get(s);
  if (!e) {
    e = { p: null, parts: null, n: 0, firing: false, holes: false, off: null };
    const run = (v) => {
      // Text is the common case: made once here, and written straight to each text node.
      const t = typeof v === 'string' || typeof v === 'number' ? String(v) : null;
      const a = e.parts;
      if (a === null) {
        if (e.p !== null) put(e.p, v, t);
        return;
      }
      e.firing = true;
      try {
        for (let i = 0; i < a.length; i++) {
          const p = a[i];
          if (p !== null) put(p, v, t);
        }
      } finally {
        // A part that throws (as a subscriber's effect would) still leaves the list consistent.
        e.firing = false;
      }
      if (e.holes) {
        e.holes = false;
        let j = 0;
        for (let i = 0; i < a.length; i++) if (a[i] !== null) (a[j] = a[i]).$i = j++;
        a.length = j;
        if (j === 1) (e.p = a[0]), (e.parts = null), (a[0].$i = 0);
      }
    };
    fan.set(s, e);
    e.off = s.subscribe(run); // runs now, with no parts yet
  }
  if (e.n === 0) (e.p = p), (p.$i = 0);
  else if (e.parts === null) (e.parts = [e.p, p]), (e.p = null), (p.$i = 1);
  else p.$i = e.parts.push(p) - 1;
  e.n++;
  p.set(s.peek());
  return () => {
    if (p.$i < 0) return;
    const a = e.parts;
    if (a === null) e.p = null;
    else if (e.firing) (a[p.$i] = null), (e.holes = true);
    else {
      // Swap with the last: order among a signal's parts doesn't matter.
      const last = a.pop();
      if (last !== p) (a[p.$i] = last).$i = p.$i;
      if (a.length === 1) (e.p = a[0]), (e.parts = null), (e.p.$i = 0);
    }
    p.$i = -1;
    if (--e.n === 0) {
      fan.delete(s);
      e.off();
    }
  };
};
const bind = (p, v, host) => {
  if (v !== null && typeof v === 'object' && v.$t === undefined && !Array.isArray(v) && isSignal(v)) {
    if (p.$s === v) return;
    if (p.$u) p.$u();
    p.$s = v;
    if (host) {
      (host.__sb ||= new Set()).add(p);
      // The client must bind it too: a list holding it can't be kept as the server left it.
      if (SERVER) host.__live = (host.__live | 0) + 1;
    }
    p.$u = follow(p);
  } else {
    if (p.$s !== undefined) unbind(p, host);
    p.set(v);
  }
};
const unbind = (p, host) => {
  if (p.$u) p.$u();
  p.$u = p.$s = undefined;
  if (host && host.__sb) host.__sb.delete(p);
};
/** Ends the bindings in what a node part holds (the part's own binding stays). */
const unbindIn = (p, host) => {
  if (p.inst) for (const q of p.inst.parts) unbindAll(q, p.inst.h);
  else if (p.list) for (const e of p.list) unbindAll(e.part, host);
  else if (p.hkids) unbindAll(p.hkids, host);
};
const unbindAll = (p, host) => {
  if (p.$s !== undefined) unbind(p, host);
  if (p instanceof NodePart) unbindIn(p, host);
  else if (F_LIGHT && p instanceof SlotPart) unbindAll(p.fallback, host);
};

// Native removal: a host's patched removeChild must not see the runtime's own work (and
// happy-dom implements `remove()` through the parent's removeChild).
const nativeRemove = Node.prototype.removeChild;
const detach = (n) => {
  const p = n.parentNode;
  if (p) nativeRemove.call(p, n);
};

const removeRange = (start, end) => {
  for (let n = start; ; ) {
    const next = n.nextSibling;
    detach(n);
    if (n === end || !next) break;
    n = next;
  }
};

// Slot relocation outside shadow DOM. A host without a shadow root moves its own children into
// its `<slot>` parts, so what another component rendered into it (its "logical" children, marked
// with `__lp`) ends up spread over several containers. Insertions before such a node are routed
// through the host (`__adopt`), and such ranges are removed or moved node by node.
const nativeInsert = Node.prototype.insertBefore;
const ins = (parent, node, ref) => nativeInsert.call(parent, node, ref);
const place = (node, ref) => {
  const lp = F_LIGHT ? ref.__lp : undefined;
  if (lp === undefined) ins(ref.parentNode, node, ref);
  else lp.__adopt(node, ref);
};
const drop = (n) => {
  detach(n);
  const lp = F_LIGHT ? n.__lp : undefined;
  if (lp !== undefined) {
    lp.__slotted.delete(n);
    if (n.__slot) n.__slot.remove(n);
    n.__slot = null;
  }
};
const instNodes = (inst, out) => {
  for (const n of inst.top) {
    const p = inst.topParts && inst.topParts.get(n);
    if (p) partNodes(p, out);
    out.push(n);
  }
  return out;
};
const partNodes = (p, out) => {
  if (F_LIGHT && p instanceof SlotPart) {
    for (const n of p.slotted) if (n.__slot === p) out.push(n);
    return partNodes(p.fallback, out);
  }
  if (F_HYDRATE && p.defer) H.undefer(p);
  if (p.inst) instNodes(p.inst, out);
  else if (p.text) out.push(p.text);
  else if (p.node) out.push(p.node);
  else if (F_VNODE && p.hel) out.push(p.hel);
  else if (p.list) for (const e of p.list) entryNodes(e, out);
  return out;
};
const entryNodes = (e, out) => {
  out.push(e.start);
  partNodes(e.part, out);
  out.push(e.part.m);
  return out;
};
const removeEntry = (e) => {
  if (F_SIGNALS && e.part.host?.__sb?.size) unbindAll(e.part, e.part.host);
  if (F_LIGHT && e.start.__lp !== undefined) for (const n of entryNodes(e, [])) drop(n);
  else removeRange(e.start, e.part.m);
};

const moveRange = (start, end, parent, before) => {
  for (let n = start; ; ) {
    const next = n.nextSibling;
    ins(parent, n, before);
    if (n === end || !next) break;
    n = next;
  }
};

// ---------------------------------------------------------------------------------------------
// Parts

const off = (what) => {
  throw new Error(`stencilrs runtime: ${what} is not in this build (runtimeFeatures)`);
};
const makePart = (type, node, name, svg, host) => {
  switch (type) {
    case 0: return new NodePart(node, host);
    case 1: {
      const p = new AttrPart(node, name, svg);
      if (SERVER) p.h = host;
      return p;
    }
    case 2: {
      const p = new EventPart(node, name);
      // The server lists the events each component listens to, for resuming (see `resumable`).
      // and, on each element, what it listens to and for whom (`r:e`), so an event wakes only
      // the component whose handler it reaches.
      if (SERVER && host) {
        (host.__evs ||= new Set()).add(p.type);
        (node.__rse ||= new Set()).add(p.type);
        node.__rseh = host;
      }
      return p;
    }
    case 3: return new ClassPart(node);
    case 4: return new StylePart(node);
    case 5: return new RefPart(node);
    case 6: return F_VNODE ? new SpreadPart(node, svg) : off('spread');
    case 7: return F_LIGHT ? new SlotPart(node, name, host) : off('<slot> outside shadow DOM');
    case 8: return new TextPart(node, host);
    default: throw new Error(`stencilrs runtime: unknown part type ${type}`);
  }
};

const keyOf = (item) => (item != null && item.k != null ? item.k : undefined);
const mountEntries = (host, items, lo, hi, next, anchor, parent, adopt, slotted) => {
  if (!SERVER && !adopt && !slotted) {
    const df = document.createDocumentFragment();
    if (parent && parent.nodeType === 1 && !parent.localName.includes('-')) df.__flat = true;
    const inSvg = F_VNODE && parent && parent.namespaceURI === SVG_NS;
    for (let i = lo; i <= hi; i++) {
      const item = items[i];
      const start = document.createTextNode('');
      const m = document.createComment('');
      const part = new NodePart(m, host);
      df.appendChild(start);
      df.appendChild(m);
      if (!inSvg) part.set(item);
      next[i] = { k: keyOf(item), start, part };
    }
    ins(parent, df, anchor);
    if (inSvg) for (let i = lo; i <= hi; i++) next[i].part.set(items[i]);
    return;
  }
  for (let i = lo; i <= hi; i++) {
    const start = claim(host, 3, () => document.createTextNode(''));
    next[i] = { k: keyOf(items[i]), start, part: new NodePart(claim(host, 8, () => document.createComment('')), host) };
  }
  let ref = anchor;
  for (let i = hi; i >= lo; i--) {
    const e = next[i];
    if (!adopt) {
      place(e.start, ref);
      place(e.part.m, ref);
    }
    e.part.set(items[i]);
    ref = e.start;
  }
};

/** A child hole: text, a template, a node, a list of those, or nothing. Content sits before the marker. */
class NodePart {
  constructor(marker, host) {
    this.m = marker;
    this.host = host;
    this.v = undefined;
    this.hel = null;
    this.inst = null;
    this.text = null;
    this.node = null;
    this.list = null;
    this.defer = null;
  }
  clear() {
    if (F_HYDRATE && this.defer) H.undefer(this);
    if (F_SIGNALS && this.host?.__sb?.size) unbindIn(this, this.host);
    if (this.inst) {
      if (F_LIGHT && this.inst.start.__lp !== undefined) for (const n of instNodes(this.inst, [])) drop(n);
      else removeRange(this.inst.start, this.inst.end);
      this.inst = null;
    } else if (this.text) {
      drop(this.text);
      this.text = null;
    } else if (this.node) {
      drop(this.node);
      this.node = null;
    } else if (this.list) {
      for (const e of this.list) removeEntry(e);
      this.list = null;
    } else if (F_VNODE && this.hel) {
      drop(this.hel);
      this.hel = null;
    }
  }
  set(v) {
    if (this.text !== null && !this.defer && (typeof v === 'string' || typeof v === 'number')) {
      if (v !== this.v) {
        this.v = v;
        const s = typeof v === 'string' ? v : String(v);
        if (this.text.data !== s) this.text.data = s;
      }
      return;
    }
    if (v === this.v && (v === null || typeof v !== 'object')) return;
    if (F_HYDRATE && this.defer) {
      if (H.same(v, this.defer.v)) return;
      H.undefer(this);
    }
    if (v == null || v === false || v === true) {
      this.clear();
    } else if (F_VNODE && v.$h === 1) {
      setH.call(this, v);
    } else if (v.$d === 1) {
      // A `<Dynamic>` of a @Page (page.js): the server wrote it between two comments and the nodes stay as they are. Nothing here renders it.
    } else if (v.$t !== undefined) {
      if (this.inst && this.inst.tmpl === v.$t) {
        update(this.inst, v.v);
      } else {
        this.clear();
        const inst = instantiate(v.$t, this.host, F_LIGHT && needsTop(this.m, this.host));
        update(inst, v.v);
        if (inst.frag !== null) place(inst.frag, this.m);
        this.inst = inst;
      }
    } else if (Array.isArray(v)) {
      const d = this.m.__rsd;
      if (F_HYDRATE && d && !this.list && adopting(this.host)) {
        // Server-rendered with nothing in it to run (no events, refs or slots of this host, and
        // every component in it resumes with its own state): kept as it is until it changes.
        this.defer = { v, a: d.a, b: d.b, first: d.first };
        this.m.__rsd = undefined;
        this.host.__seq = d.b + 1;
        this.v = v;
        return;
      }
      if (!this.list) this.clear();
      this.setList(v);
    } else if (v instanceof Node) {
      if (this.node !== v) {
        if (F_HYDRATE && adopting(this.host)) throw MISMATCH; // a node from outside: the server's is another
        this.clear();
        place(v, this.m);
        this.node = v;
      }
    } else {
      const s = typeof v === 'string' ? v : String(v);
      if (this.text) {
        if (this.text.data !== s) this.text.data = s;
      } else {
        this.clear();
        const adopt = adopting(this.host);
        this.text = claim(this.host, 3, () => document.createTextNode(s));
        if (!adopt) place(this.text, this.m);
        else if (this.text.data !== s) this.text.data = s;
      }
    }
    this.v = v;
  }
  /** Items are matched by `key` when they have one, by position otherwise. */
  setList(items) {
    const host = this.host;
    const newLen = items.length;
    const old = this.list;
    const oldLen = old ? old.length : 0;
    if (newLen === 0) {
      if (oldLen) for (let j = 0; j < oldLen; j++) removeEntry(old[j]);
      this.list = [];
      return;
    }
    const parent = this.m.parentNode;
    const adopt = adopting(host);
    const slotted = F_LIGHT && this.m.__lp !== undefined;
    // Fast path (a): initial mount (`oldLen === 0`).
    if (oldLen === 0) {
      const a = SERVER && host ? host.__seq : 0;
      const live = SERVER && host ? host.__live | 0 : 0;
      const next = new Array(newLen);
      mountEntries(host, items, 0, newLen - 1, next, this.m, parent, adopt, slotted);
      this.list = next;
      // On the server: the claims a first render of this list took, when nothing in it has to run
      // on the client. The serializer writes them on the marker, so a client can skip the list.
      if (SERVER && host && (host.__live | 0) === live) {
        this.m.__rsr = [a, host.__seq - 1];
        next[0].start.__rsdOf = this.m;
      }
      return;
    }
    // Fast path (b): common prefix & suffix trim before allocating Map/typed arrays/lis.
    let head = 0;
    while (head < oldLen && head < newLen && old[head].k === keyOf(items[head])) head++;
    // Exact in-place update (all keys/positions unchanged).
    if (head === oldLen && head === newLen) {
      for (let i = 0; i < newLen; i++) old[i].part.set(items[i]);
      return;
    }
    let oldEnd = oldLen - 1;
    let newEnd = newLen - 1;
    while (oldEnd >= head && newEnd >= head) {
      const ek = old[oldEnd].k;
      const ik = keyOf(items[newEnd]);
      if (ek === undefined ? (ik === undefined && oldEnd === newEnd) : ek === ik) {
        oldEnd--;
        newEnd--;
      } else break;
    }
    // Pure tail/middle/head deletion (no new entries, no moves).
    if (head > newEnd) {
      for (let j = head; j <= oldEnd; j++) removeEntry(old[j]);
      if (oldEnd === oldLen - 1) {
        old.length = newLen;
        for (let i = 0; i < newLen; i++) old[i].part.set(items[i]);
        return;
      }
      const next = new Array(newLen);
      for (let i = 0; i < head; i++) (next[i] = old[i]).part.set(items[i]);
      const shift = oldLen - newLen;
      for (let i = head; i < newLen; i++) (next[i] = old[i + shift]).part.set(items[i]);
      this.list = next;
      return;
    }
    // Pure insertion (append, prepend, or middle insert: no removals, no moves).
    if (head > oldEnd) {
      const next = new Array(newLen);
      for (let i = 0; i < head; i++) (next[i] = old[i]).part.set(items[i]);
      mountEntries(host, items, head, newEnd, next, oldEnd + 1 < oldLen ? old[oldEnd + 1].start : this.m, parent, adopt, slotted);
      const shift = newLen - oldLen;
      for (let i = newEnd + 1; i < newLen; i++) (next[i] = old[i - shift]).part.set(items[i]);
      this.list = next;
      return;
    }
    // General middle reconciliation (only over `head..oldEnd` vs `head..newEnd`).
    const midOldLen = oldEnd - head + 1;
    const midNewLen = newEnd - head + 1;
    let byKey = null;
    for (let j = head; j <= oldEnd; j++) if (old[j].k !== undefined) (byKey ||= new Map()).set(old[j].k, j);
    const next = new Array(newLen);
    for (let i = 0; i < head; i++) next[i] = old[i];
    const suffixShift = oldLen - newLen;
    for (let i = newEnd + 1; i < newLen; i++) next[i] = old[i + suffixShift];
    const from = new Int32Array(midNewLen); // old index of each middle entry, -1 when new
    const used = new Uint8Array(midOldLen);
    let maxFrom = -1;
    let moved = false;
    for (let m = 0; m < midNewLen; m++) {
      const i = head + m;
      const k = keyOf(items[i]);
      let j;
      if (k !== undefined) j = byKey ? byKey.get(k) : undefined;
      else if (i <= oldEnd && old[i].k === undefined) j = i;
      if (j !== undefined && !used[j - head]) {
        used[j - head] = 1;
        next[i] = old[j];
        from[m] = j;
        if (j < maxFrom) moved = true;
        else maxFrom = j;
      } else {
        const start = claim(host, 3, () => document.createTextNode(''));
        next[i] = { k, start, part: new NodePart(claim(host, 8, () => document.createComment('')), host) };
        from[m] = -1;
      }
    }
    for (let j = 0; j < midOldLen; j++) if (!used[j]) removeEntry(old[head + j]);
    // Fast path (c): skip `lis()` when kept entries are already monotonically increasing.
    const keep = moved ? lis(from) : null;
    let ref = oldEnd + 1 < oldLen ? old[oldEnd + 1].start : this.m;
    for (let m = midNewLen - 1; m >= 0; m--) {
      const i = head + m;
      const e = next[i];
      if (from[m] === -1) {
        if (!adopt) {
          place(e.start, ref);
          place(e.part.m, ref);
        }
      } else if (keep !== null && !keep[m]) {
        if (F_LIGHT && e.start.__lp !== undefined) for (const n of entryNodes(e, [])) place(n, ref);
        else moveRange(e.start, e.part.m, parent, ref);
      }
      e.part.set(items[i]);
      ref = e.start;
    }
    for (let i = 0; i < head; i++) next[i].part.set(items[i]);
    for (let i = newEnd + 1; i < newLen; i++) next[i].part.set(items[i]);
    this.list = next;
  }
}

/** A vnode from `h()` called directly: one element, patched in place while the tag holds. */
function setH(v) {
  if (v.tag === Fragment) {
    if (!this.list) this.clear();
    this.setList(v.children);
    return;
  }
  if (!this.hel || this.htag !== v.tag) {
    this.clear();
    const parent = this.m.parentNode;
    const svg = v.tag === 'svg' || (!!parent && parent.namespaceURI === SVG_NS && parent.localName !== 'foreignObject');
    const adopt = adopting(this.host);
    if (F_RESUME && (!F_LAZYH || H)) H.ensure(v.tag);
    globalThis.$rsLazy?.(v.tag);
    const el = claim(this.host, v.tag, () => (svg ? document.createElementNS(SVG_NS, v.tag) : document.createElement(v.tag)));
    const marker = claim(this.host, 8, () => el.appendChild(document.createComment('')));
    // Its props may hold handlers and refs, which the client must run.
    if (SERVER && this.host) this.host.__live = (this.host.__live | 0) + 1;
    this.hel = el;
    this.hsc = null;
    this.htag = v.tag;
    this.hprops = new SpreadPart(el, svg);
    this.hkids = new NodePart(marker, this.host);
    if (!adopt) place(el, this.m);
  }
  this.hprops.set(v.props);
  // A dynamic tag from another module has no compiled scope: it takes the host's, as a template does (`rescope`).
  const hm = this.host?.constructor.__meta;
  const sc = (v.sc || hm?.style ? this.host && scopeOf(this.host) : '') || v.sc;
  if (sc && this.hsc !== sc) {
    this.hsc = sc;
    if (!this.hel.classList.contains(sc)) this.hel.classList.add(sc);
  }
  this.hkids.set(v.children);
}

/** Marks the positions of a longest increasing subsequence of `a` (ignoring -1). */
const lis = (a) => {
  const n = a.length;
  const keep = new Uint8Array(n);
  const prev = new Int32Array(n);
  const tails = [];
  for (let i = 0; i < n; i++) {
    const v = a[i];
    if (v < 0) continue;
    let lo = 0, hi = tails.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (a[tails[mid]] < v) lo = mid + 1;
      else hi = mid;
    }
    prev[i] = lo > 0 ? tails[lo - 1] : -1;
    tails[lo] = i;
  }
  for (let i = tails.length ? tails[tails.length - 1] : -1; i >= 0; i = prev[i]) keep[i] = 1;
  return keep;
};

/** Stencil's `setAccessor` for one name: a property when the element has it, an attribute otherwise. */
class AttrPart {
  constructor(el, name, svg) {
    this.el = el;
    this.n = name;
    this.svg = svg;
    this.v = undefined;
    // A custom element's members are properties, whatever their name (`type`); `list` and `form` of a
    // native element are read-only or reflect differently, so they stay attributes.
    this.ce = !svg && el.localName.includes('-');
    this.prop = !svg && (this.ce || (name !== 'list' && name !== 'type' && name !== 'form')) && name in el;
  }
  set(v) {
    if (v === this.v) return;
    this.v = v;
    const { el, n } = this;
    const complex = v != null && (typeof v === 'object' || typeof v === 'function');
    if (SERVER && complex && this.h) this.h.__live = (this.h.__live | 0) + 1;
    // The element may not be upgraded when the part is made (a template's clone is in an inert document,
    // and a tag can be defined later or held back), so its members aren't on it: those of its class are.
    let C;
    const prop = this.prop || (this.prop = this.ce && (n in el || ((C = customElements.get(el.localName)) !== undefined && n in C.prototype)));
    if (prop || complex) {
      el[n] = v == null && typeof el[n] === 'string' ? '' : v;
      if (complex || prop) return;
    } else if (this.ce && !n.includes('-') && !(C ??= customElements.get(el.localName))) {
      // Not defined yet, so its members aren't there to find, but will be: Stencil's proxies exist before
      // anything renders. The value goes on as a property too, which the element takes when it is
      // upgraded: for a `Base` there, the attribute is removed again unless the member reflects. If the tag
      // turns out to be one that observes attributes only, that is what it has.
      if (v == null) delete el[n];
      else el[n] = v;
      (el.__pa ||= new Set()).add(n.toLowerCase());
      if (!this.w) {
        // Defined by something else (a Stencil build of its own): the member it has by then is the value's way in.
        this.w = true;
        customElements.whenDefined(el.localName).then(() => {
          if (!el.constructor.__meta && n in el && el.hasAttribute(n)) {
            el.removeAttribute(n);
            el[n] = this.v;
          }
        });
      }
    }
    if (v == null || v === false) {
      if (v !== false || el.getAttribute(n) === '') el.removeAttribute(n);
    } else {
      el.setAttribute(n, v === true ? '' : v);
    }
  }
}

/** The text of `textarea`, `title` or `style`: `<textarea>{value}</textarea>`. */
const textOf = (v) => {
  if (v == null || v === true || v === false) return null;
  if (!Array.isArray(v)) return String(v);
  let s = null;
  for (const x of v) {
    const t = textOf(x);
    if (t !== null) s = s === null ? t : s + t;
  }
  return s;
};
/**
 * Text children of an element that holds only text (no comment marker fits in it, so this is a
 * part of the element, not a hole). As Stencil's vdom does, the text is a text node child, so it
 * sets the textarea's default value: after the user typed, a re-render changes `defaultValue` and
 * leaves what is shown (`value`) alone. On hydration it adopts the text the server wrote.
 */
class TextPart {
  constructor(el, host) {
    this.el = el;
    this.host = host;
    this.s = undefined;
    this.text = null;
  }
  set(v) {
    const s = textOf(v);
    if (s === this.s) return;
    this.s = s;
    if (s === null) {
      if (this.text) drop(this.text);
      this.text = null;
    } else if (this.text) {
      this.text.data = s;
    } else {
      const first = this.el.firstChild;
      if (F_HYDRATE && adopting(this.host) && first) {
        // Nothing else can be in it.
        if (first.nodeType !== 3 || first.nextSibling) throw MISMATCH;
        this.text = first;
        if (first.data !== s) first.data = s;
      } else {
        this.text = document.createTextNode(s);
        ins(this.el, this.text, null);
      }
    }
  }
}

/** `onClick` and friends: one listener per element and event, calling the latest handler. */
class EventPart {
  constructor(el, name) {
    this.el = el;
    // Stencil: `onClick` → `click` (a known window event), `onIonChange` → `ionChange`.
    const lower = name.toLowerCase();
    if (name[2] === '-') this.type = name.slice(3);
    else if (lower in globalThis) this.type = lower.slice(2);
    else this.type = name[2].toLowerCase() + name.slice(3);
    this.fn = null;
    this.on = false;
    if (F_RESUME) (el.__rsev ||= {})[this.type] = this; // for replaying events the page caught early
  }
  handleEvent(e) {
    if (this.fn) this.fn(e);
  }
  set(fn) {
    this.fn = fn;
    if (!this.on && fn) {
      this.on = true;
      this.el.addEventListener(this.type, this);
    }
  }
}

const markClasses = (map, v, gen, cl) => {
  if (v.indexOf(' ') < 0 && v.indexOf('\n') < 0 && v.indexOf('\t') < 0) {
    if (v) {
      if (map[v] === undefined) cl.add(v);
      map[v] = gen;
    }
    return;
  }
  for (const c of v.split(/\s+/)) {
    if (c) {
      if (map[c] === undefined) cl.add(c);
      map[c] = gen;
    }
  }
};

/** `class` as a string or `{ name: bool }`: adds and removes only its own classes, as Stencil does. */
class ClassPart {
  constructor(el) {
    this.el = el;
    this.cur = Object.create(null);
    this.gen = 0;
    this.v = undefined;
  }
  set(v) {
    if (v === this.v && typeof v !== 'object') return;
    this.v = v;
    const cl = this.el.classList;
    const cur = this.cur;
    const gen = ++this.gen;
    if (v) {
      if (typeof v === 'string') markClasses(cur, v, gen, cl);
      else for (const k in v) if (v[k]) markClasses(cur, k, gen, cl);
    }
    for (const c in cur) {
      if (cur[c] !== gen) {
        cl.remove(c);
        delete cur[c];
      }
    }
  }
}

const importantRe = /\s*!\s*important\s*$/i;
/** The property name `style.setProperty()` expects for a style object key (as Stencil's `toCssPropertyName`). */
const cssPropName = (k) => (k.includes('-') ? k : k === 'cssFloat' ? 'float' : k.replace(/^webkit(?=[A-Z])|[A-Z]/g, '-$&').toLowerCase());

class StylePart {
  constructor(el) {
    this.el = el;
    this.cur = {};
    this.str = null;
  }
  set(v) {
    const style = this.el.style;
    if (typeof v === 'string') {
      if (this.str === v) return;
      this.str = v;
      style.cssText = v;
      for (const k in this.cur) delete this.cur[k];
      return;
    }
    this.str = null;
    const cur = this.cur;
    if (!v) {
      for (const k in cur) {
        k.includes('-') ? style.removeProperty(k) : (style[k] = '');
        delete cur[k];
      }
      return;
    }
    for (const k in cur) {
      if (!(k in v)) {
        k.includes('-') ? style.removeProperty(k) : (style[k] = '');
        delete cur[k];
      }
    }
    for (const k in v) {
      const x = v[k];
      if (cur[k] === x) continue;
      cur[k] = x;
      // `'red !important'`: assigning it through `style[k]` / `setProperty(k, v)` is dropped by the browser (Stencil rc.20+)
      if (typeof x === 'string' && x.includes('!') && importantRe.test(x)) style.setProperty(cssPropName(k), x.replace(importantRe, ''), 'important');
      else k.includes('-') ? style.setProperty(k, x) : (style[k] = x);
    }
  }
}

class RefPart {
  constructor(el) {
    this.el = el;
    this.fn = null;
  }
  set(fn) {
    if (fn !== this.fn) {
      this.fn = fn;
      if (fn) fn(this.el);
    }
  }
}

/**
 * `<slot>` outside shadow DOM (scoped or no encapsulation): the host's own children for that
 * slot name are moved here on first render, as Stencil's slot relocation does; the fallback
 * content renders when there are none.
 */
class SlotPart {
  constructor(marker, name, host) {
    this.m = marker;
    this.name = name;
    this.host = host;
    this.fallback = new NodePart(marker, host);
    this.slotted = [];
    this.cap = 16;
    this.taken = false;
    this.fb = null;
    if (host?.__slotParts) host.__slotParts.set(name, this);
  }
  set(fallback) {
    this.fb = fallback;
    if (!this.taken) {
      this.taken = true;
      const take = [];
      for (const n of this.host?.__slotted || []) {
        if (slotName(n) !== this.name) continue;
        unhide(n);
        n.__slot = this;
        this.slotted.push(n);
        take.push(n);
      }
      // The marker is still in a fragment the render builds (the template, not yet in the host): the nodes are placed once
      // it has been inserted, when it is known which of them already sit where they belong.
      if (take.length) {
        if (this.m.parentNode?.nodeType === 11 && this.host) (this.host.__late ||= []).push(this, take);
        else this.__place(take);
      }
    }
    this.fallback.set(this.has() ? null : fallback);
  }
  /**
   * Stencil's relocateSlotContent: a node already in place (only the render's own comment and text markers between it and the slot) is left alone,
   * so it is not disconnected and connected again. Hydrating, the server already put it here.
   */
  __place(nodes) {
    const parent = this.m.parentNode;
    let ref = this.m;
    for (let i = nodes.length - 1; i >= 0; i--) {
      const n = nodes[i];
      let at = n.parentNode === parent;
      if (at) for (let x = n.nextSibling; x !== ref; x = x.nextSibling) if (x.nodeType !== 8 && x.nodeType !== 3) at = false;
      if (!at && !(adopting(this.host) && n.parentNode === parent)) ins(parent, n, ref);
      ref = n;
    }
  }
  /** A node the host routed here after the first render. */
  add(n) {
    this.slotted.push(n);
    // Nodes taken out natively (`el.remove()`) never tell the host: sweep them out when the list has doubled.
    if (this.slotted.length > this.cap) {
      const parent = this.m.parentNode;
      this.slotted = this.slotted.filter((x) => x.__slot === this && x.parentNode === parent);
      this.cap = Math.max(16, this.slotted.length * 2);
    }
    if (this.fallback.v != null && real(n)) this.fallback.set(null);
  }
  /** A node that left (it was dropped, or another slot took it). */
  remove(n) {
    const i = this.slotted.indexOf(n);
    if (i >= 0) this.slotted.splice(i, 1);
  }
  has() {
    this.slotted = this.slotted.filter((n) => n.__slot === this);
    return this.slotted.some(real);
  }
}

const unhide = (n) => {
  if (n.__hid) {
    n.hidden = false;
    n.__hid = false;
  }
};

/** Slotted content that hides the fallback: an element or non-blank text. */
const real = (n) => n.nodeType === 1 || (n.nodeType === 3 && n.data.trim() !== '');
const slotName = (n) => (n.nodeType === 1 && n.getAttribute('slot')) || '';

class SpreadPart {
  constructor(el, svg) {
    this.el = el;
    this.svg = svg;
    this.parts = new Map();
  }
  set(obj) {
    obj = obj || {};
    for (const [k, p] of this.parts) if (!(k in obj)) p.set(undefined);
    for (const k in obj) {
      let p = this.parts.get(k);
      if (!p) {
        p = k === 'class' || k === 'className' ? new ClassPart(this.el)
          : k === 'style' ? new StylePart(this.el)
          : k === 'ref' ? new RefPart(this.el)
          : k === 'key' || k === 'children' ? { set() {} }
          : /^on[A-Z-]/.test(k) ? new EventPart(this.el, k)
          : new AttrPart(this.el, k, this.svg);
        this.parts.set(k, p);
      }
      p.set(obj[k]);
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Components

/** Member flags, as `define` receives them. */
const PROP = 1, STATE = 2;
const T_STRING = 64, T_NUMBER = 128, T_BOOLEAN = 256, T_ANY = 512;
const MUTABLE = 16, REFLECT = 32;

const parseProp = (v, flags) => {
  if (v == null || (v !== null && typeof v === 'object') || typeof v === 'function') return v;
  if (flags & T_BOOLEAN) return v === '' || !!v; // as Stencil 5: the string "false" is truthy
  if (flags & T_NUMBER) return typeof v === 'number' ? v : parseFloat(v);
  if (flags & T_STRING) return String(v);
  return v;
};

const sheets = new WeakMap(); // class -> { [sty-id]: sheet }: one sheet per component and mode
const cssText = (style) => (Array.isArray(style) ? style.map(cssText).join('') : typeof style === 'function' ? style() : style) || '';
/**
 * The style an element uses and its id (`sty-id`, the sheet's key): `tag`, or `tag-mode`. A component with style modes has
 * `style: { $, ios, md }`; the element's mode comes from `setMode`'s resolver, and `$` (the mode-less style) stands in for a mode without one.
 */
const styleOf = (el, meta) => {
  const s = meta.style;
  if (!s || typeof s !== 'object' || Array.isArray(s)) return [s, meta.tag];
  const m = getMode(el);
  return m && s[m] ? [s[m], `${meta.tag}-${m}`] : [s.$, meta.tag];
};
const sheetFor = (Cstr, style, id) => {
  const all = sheets.get(Cstr) || sheets.set(Cstr, {}).get(Cstr);
  if (!all[id]) {
    const sheet = (all[id] = new CSSStyleSheet());
    sheet.replaceSync(cssText(style));
    sheet.$a = [sheet]; // what every instance's `adoptedStyleSheets` is set to (the setter copies it)
  }
  return all[id];
};

// On the server a `<style>` in the shadow root serializes with it; adopted sheets would not.
const canAdopt = !SERVER && typeof CSSStyleSheet === 'function' && 'replaceSync' in CSSStyleSheet.prototype && typeof ShadowRoot === 'function' && 'adoptedStyleSheets' in ShadowRoot.prototype;
const shadowStyle = (root, Cstr, [style, id]) => {
  if (!style) return;
  if (canAdopt) root.adoptedStyleSheets = sheetFor(Cstr, style, id).$a;
  else {
    const el = Object.assign(document.createElement('style'), { textContent: cssText(style) });
    el.setAttribute('sty-id', id);
    root.prepend(el);
  }
};
/** Scoped and unencapsulated styles: once per document or shadow root the component is in. */
// Kept on the root (not in this module) so the server renderer can reset it between requests.
const injectStyle = (root, Cstr, [style, id]) => {
  if (!style) return;
  const done = (root.__rsStyles ||= new Set());
  if (done.has(id)) return;
  done.add(id);
  const into = root.nodeType === 9 ? root.head : root;
  if (root.querySelector(`style[sty-id="${id}"]`)) return; // server-rendered
  const el = Object.assign(document.createElement('style'), { textContent: cssText(style) });
  el.setAttribute('sty-id', id);
  into.prepend(el);
};

/** `lazyHydration`: runs `fn` once the hydration chunk is loaded (and starts loading it). */
const whenHydrate = (fn) => {
  held.push(fn);
  loading ||= import('./runtime-hydrate.js').then(
    (m) => {
      hydrateLoaded(m);
      for (const f of held.splice(0)) f();
    },
    (e) => console.error('stencilrs: hydration chunk', e),
  );
};
let rendered = false;
/**
 * `lazyHydration`: whether the page has server-rendered hosts (or the state script): decided when a tag is defined, which a module script does after the document is parsed.
 * A page without them is a client-only page and never loads the hydration chunk.
 */
const serverPage = () => rendered ||= !!document.querySelector('[s-rs],script[type="rs/state"]');
/**
 * `lazyHydration`: whether the tag is registered here (true), or the caller defines it (false). On a page the server rendered, once the hydration chunk is
 * here: the chunk decides which tags lazy define holds back, and a host must not upgrade, and so not render, before hydration can adopt the server's nodes in it.
 */
const registerTag = (Cstr, tag, meta) => {
  if (SERVER || !(H || loading || serverPage())) return false;
  const reg = () => F_RESUME && H.defer(Cstr, tag, meta) || customElements.define(tag, Cstr);
  if (H) reg();
  else whenHydrate(reg);
  return true;
};

const HAS_LOADED = 1, QUEUED = 2, RENDERING = 4, CONNECTED_ONCE = 8, REFLECTING = 16, DIRTY = 32, READY = 64;

/**
 * Stencil's `hasSlotRelocation`: whether a light-DOM component relocates its host's children (some
 * class of its chain has a `<slot>` in its JSX; the compiler writes `static __slot`). Without it
 * the children stay where they are. A class the compiler did not see (no `__slot` on it) counts as
 * relocating, as before.
 */
const relocates = (Cstr) => {
  let r = slotCache.get(Cstr);
  if (r === undefined) {
    r = false;
    for (let c = Cstr; c && c !== Base; c = Object.getPrototypeOf(c)) {
      if (!Object.hasOwn(c, '__slot') || c.__slot) {
        r = true;
        break;
      }
    }
    slotCache.set(Cstr, r);
  }
  return r;
};
const slotCache = new WeakMap();

/** Slot relocation outside shadow DOM: the half of Base that routes children into `<slot>` parts (F_LIGHT). */
class Light extends HTMLElement {
  /** A logical child, from another component's render or the page: into the slot it names. */
  __adopt(node, ref) {
    if (node.nodeType === 11) {
      for (const c of Array.from(node.childNodes)) this.__adopt(c, ref);
      return;
    }
    node.__lp = this;
    this.__slotted.add(node);
    const sp = this.__slotParts.get(slotName(node));
    if (sp === undefined || !this.contains(sp.m)) {
      this.__stash(node);
      return;
    }
    const parent = sp.m.parentNode;
    unhide(node);
    ins(parent, node, ref && ref.__slot === sp && ref.parentNode === parent ? ref : sp.m);
    if (node.__slot) node.__slot.remove(node);
    node.__slot = sp;
    sp.add(node);
  }
  /**
   * A logical child with no slot rendered for it. As in Stencil, an element stays in the host,
   * hidden (so `el.querySelector('[slot=x]')` still finds it); text and comments leave.
   */
  __stash(n) {
    if (n.__slot) n.__slot.remove(n);
    n.__slot = null;
    if (n.nodeType === 1) {
      if (!n.hidden) {
        n.hidden = true;
        n.__hid = true;
      }
      if (n.parentNode !== this) ins(this, n, this.firstChild);
    } else {
      detach(n);
    }
  }
  // Outside shadow DOM, children added after the first render go to their slot too.
  appendChild(n) {
    if (this.__slotParts === undefined) return super.appendChild(n);
    this.__adopt(n, null);
    return n;
  }
  insertBefore(n, ref) {
    if (this.__slotParts === undefined) return super.insertBefore(n, ref);
    this.__adopt(n, ref);
    return n;
  }
  append(...nodes) {
    if (this.__slotParts === undefined) return super.append(...nodes);
    for (const n of nodes) this.__adopt(typeof n === 'string' ? document.createTextNode(n) : n, null);
  }
  prepend(...nodes) {
    if (this.__slotParts === undefined) return super.prepend(...nodes);
    for (const n of nodes) this.__adopt(typeof n === 'string' ? document.createTextNode(n) : n, null);
  }
  removeChild(n) {
    if (this.__slotParts !== undefined && n.__lp === this) {
      drop(n);
      return n;
    }
    return super.removeChild(n);
  }
}

/** Shared microtask flush queue for dirty components (`__schedule`). */
let dirty = [];
let flushing = false;
const flush = () => {
  const q = dirty;
  dirty = [];
  flushing = false;
  let i = 0;
  try {
    for (; i < q.length; i++) {
      const el = q[i];
      el.__f &= ~QUEUED;
      el.__render(false);
    }
  } finally {
    for (; i < q.length; i++) q[i].__f &= ~QUEUED;
  }
};

/** What every compiled component extends. */
export class Base extends (F_LIGHT ? Light : HTMLElement) {
  constructor() {
    super();
    // Properties set on the element before it was upgraded would shadow the accessors; a fresh element (the usual case) has none.
    const own = Object.getOwnPropertyNames(this).length !== 0;
    const meta = this.constructor.__meta;
    this.__f = 0;
    this.__v = meta ? new Array(meta.slots) : [];
    this.__seq = 0;
    let early = null;
    if (own && meta) for (const name of meta.names) {
      if (Object.hasOwn(this, name)) {
        (early ||= []).push([name, this[name]]);
        delete this[name];
        // An attribute a template wrote only because this tag wasn't defined yet (`AttrPart`).
        if (this.__pa !== undefined && this.__pa.has(name.toLowerCase()) && !(meta.members[name][0] & REFLECT) && !meta.serializers[name]) this.removeAttribute(name.toLowerCase());
      }
    }
    this.__early = early;
    if (F_HOT && hot) hot.track(this);
  }
  componentOnReady() {
    if (F_RESUME && this.__lazy) H.resume(this);
    return this.__onReady;
  }
  /** Made on first use: most components on a resumed page are never asked. */
  get __onReady() {
    return (this.__rp ||= this.__f & READY ? Promise.resolve(this) : new Promise((r) => (this.__rr = r)));
  }
  connectedCallback() {
    const meta = this.constructor.__meta;
    if (!(this.__f & CONNECTED_ONCE)) {
      const server = F_HYDRATE && !SERVER && this.hasAttribute('s-rs');
      // `lazyHydration`: a host the server rendered connects once the hydration chunk is here (nothing renders over the server's nodes before it adopts them).
      // It is usually here already (`registerTag` held the tags back); this is a page that was not seen as server-rendered when its tags were defined.
      if (F_LAZYH && server && !H) return whenHydrate(() => this.isConnected && this.connectedCallback());
      this.__f |= CONNECTED_ONCE;
      // Server-rendered on a resumable page: the component takes its state from the page, which
      // it does whether or not it waits (a parent that waits won't pass it its props).
      const id = server ? H.sid(this) : null;
      // A build without hydration (`runtimeFeatures`) on a page the server rendered would render everything again beside the server's nodes: say so, once.
      if (!F_HYDRATE && !SERVER && !noHydrate && this.hasAttribute('s-rs')) console.error('stencilrs: server-rendered page, build without hydration (runtimeFeatures)'), (noHydrate = 1);
      const wait = F_RESUME && id !== null && H.resumable(this, id);
      if (this.__early) {
        for (const [k, v] of this.__early) this[k] = v;
        this.__early = null;
      }
      // As Stencil: the shadow root exists before the component's own connectedCallback runs.
      if (meta.shadow && !this.shadowRoot) this.attachShadow({ mode: 'open', delegatesFocus: !!meta.delegatesFocus });
      // The server already reflected what it rendered.
      if (id === null) meta.reflectAll(this);
      for (const [ev, method, target] of meta.listeners) {
        const t = target === 'window' ? window : target === 'document' ? document : target === 'body' ? document.body : this;
        t.addEventListener(ev, (e) => this[method](e));
      }
      // As Stencil on the lazy loader, whose instance connects once every host of the wave exists: an event emitted
      // from here waits for the load (`createEvent`), so a listener an ancestor defined later in the wave gets it.
      if (!SERVER && this.__connected) {
        this.__eq = [];
        try {
          this.__connected();
        } finally {
          this.__eq.hold = false;
        }
      } else {
        this.__connected?.();
      }
      if (wait) {
        H.park(this, id);
      } else {
        this.__start();
      }
    } else {
      // Bindings paused while it was away follow their signals again.
      if (F_SIGNALS && this.__sb) for (const p of this.__sb) if (!p.$u) p.$u = follow(p);
      this.__connected?.();
    }
  }
  disconnectedCallback() {
    // Unwatched, a shared signal no longer holds this element.
    if (F_SIGNALS && this.__sb) {
      for (const p of this.__sb) {
        if (p.$u) p.$u();
        p.$u = null;
      }
    }
    this.__disconnected?.();
  }
  /**
   * Stencil's order: a first load never runs inside the connect, but on a microtask (so every tag the
   * page defines in the same task is defined, its methods exist and its refs are set), and a component
   * inside another that hasn't rendered yet waits for that render. The component above it in turn
   * waits for this one's componentDidLoad (`__ch`). The server render keeps loading synchronously.
   */
  __start() {
    if (SERVER) return this.__load();
    let a = this;
    while ((a = a.parentNode || a.host) && !(a instanceof Base));
    const go = () => this.__load();
    if (a && !a.__lazy && !(a.__f & HAS_LOADED) && a.__f & CONNECTED_ONCE) {
      (a.__wr ||= []).push(() => queueMicrotask(go));
      (a.__ch ||= []).push(this.__onReady);
    } else {
      queueMicrotask(go);
    }
  }
  __load() {
    if (this.__eq) {
      const q = this.__eq;
      this.__eq = null;
      for (const ev of q) this.dispatchEvent(ev);
    }
    let will;
    try {
      will = this.componentWillLoad?.();
    } catch (e) {
      console.error(e);
    }
    if (will && typeof will.then === 'function') {
      will.then(
        () => this.__mount(),
        (e) => {
          console.error(e);
          this.__mount();
        },
      );
    } else {
      this.__mount();
    }
  }
  __mount() {
    const meta = this.constructor.__meta;
    const ssr = F_HYDRATE && !SERVER && (!F_LAZYH || H) ? H.sid(this) : null;
    if (ssr !== null) {
      this.removeAttribute('s-rs');
      if (!H.hydrateEl(this, ssr, meta)) {
        if (F_HOT && hot) console.warn(`stencilrs: <${meta.tag}> rendered differently on the client than on the server, so it rendered again from scratch.`, this);
        H.rehydrate(this, !!meta.shadow, ssr);
      }
    }
    if (this.__f & HAS_LOADED) {
      // hydrated in place
    } else if (meta.shadow) {
      const root = this.shadowRoot || this.attachShadow({ mode: 'open', delegatesFocus: !!meta.delegatesFocus });
      if (meta.style) shadowStyle(root, this.constructor, styleOf(this, meta));
      this.__target = root;
    } else {
      if (F_LIGHT) {
        if (meta.style) injectStyle(this.getRootNode(), this.constructor, styleOf(this, meta));
        if (meta.scoped) this.classList.add(`${scopeOf(this)}-h`);
        // Slot relocation: the host's own children wait here until a <slot> part takes them.
        // A render without a <slot> leaves them be, as in Stencil.
        if (relocates(this.constructor)) {
          this.__slotted = new Set();
          this.__slotParts = new Map();
          for (const n of Array.from(this.childNodes)) {
            n.__lp = this;
            this.__slotted.add(n);
            this.__stash(n);
          }
        }
      }
      this.__target = this;
    }
    if (!(this.__f & HAS_LOADED)) {
      this.__f &= ~DIRTY;
      this.__render(true);
      this.__f |= HAS_LOADED;
      // Stencil puts `-s` on a slot's parent element: the host itself when a <slot> sits right under it (`.sc-x-s ion-button`).
      if (F_LIGHT && meta.scoped && this.__slotParts) for (const sp of this.__slotParts.values()) if (sp.m.parentNode === this) { this.classList.add(`${scopeOf(this)}-s`); break; }
    }
    if (this.__wr) for (const f of this.__wr.splice(0)) f();
    // State set during the first render's lifecycle (componentDidRender, say) renders again.
    if (this.__f & DIRTY) this.__schedule();
    // As Stencil: a component finishes loading after the components it rendered.
    const kids = this.__ch;
    this.__ch = null;
    if (kids) Promise.all(kids).then(() => this.__didLoad());
    else this.__didLoad();
  }
  __didLoad() {
    this.classList.add('hydrated');
    try {
      this.componentDidLoad?.();
    } catch (e) {
      console.error(e);
    }
    this.__f |= READY;
    this.__rr?.(this);
  }
  __render(first) {
    if (typeof this.render !== 'function') return;
    if (SERVER) this.__rc = (this.__rc | 0) + 1;
    this.__f |= RENDERING;
    try {
      this.componentWillRender?.();
      if (!first) this.componentWillUpdate?.();
      const outer = rendering;
      rendering = this;
      let out;
      try {
        out = this.render();
      } finally {
        rendering = outer;
      }
      if (!this.__root) {
        const adopt = adopting(this);
        const marker = claim(this, 8, () => document.createComment(''));
        if (!adopt) ins(this.__target, marker, null);
        this.__root = new NodePart(marker, this);
      }
      if (out != null && out.$t !== undefined && out.$t.host) {
        // `<Host>`: its attributes bind to this element, its children render inside.
        if (this.__hostT !== out.$t) {
          this.__hostT = out.$t;
          this.__host = out.$t.host.map(([type, name]) => makePart(type, this, name, false, this));
        }
        for (let i = 0; i < this.__host.length; i++) setPart(this.__host[i], out.v[i], this);
        if (this.__root.inst && this.__root.inst.tmpl === out.$t) {
          update(this.__root.inst, out.v, this.__host.length);
        } else {
          this.__root.clear();
          const inst = instantiate(out.$t, this, false);
          update(inst, out.v, this.__host.length);
          if (inst.frag !== null) ins(this.__root.m.parentNode, inst.frag, this.__root.m);
          this.__root.inst = inst;
          this.__root.v = out;
        }
      } else {
        this.__root.set(out);
      }
      // Slotted children wait for their slot's fragment to be in the host (SlotPart.set): the ones already in place stay.
      if (F_LIGHT && this.__late !== undefined) {
        const late = this.__late;
        this.__late = undefined;
        for (let i = 0; i < late.length; i += 2) late[i].__place(late[i + 1]);
      }
      // Logical children whose slot this render removed go back to the host, hidden.
      if (F_LIGHT && this.__slotted !== undefined && this.__slotted.size) {
        for (const n of this.__slotted) if (n.nodeType === 1 && !this.contains(n)) this.__stash(n);
      }
    } catch (e) {
      if (e === MISMATCH) throw e;
      console.error(e);
    } finally {
      this.__f &= ~RENDERING;
    }
    try {
      this.componentDidRender?.();
      if (!first) this.componentDidUpdate?.();
    } catch (e) {
      console.error(e);
    }
  }
  /** A render now, for a caller already on a microtask of its own (a signal watcher's flush). */
  __rerender() {
    if (this.__f & (QUEUED | RENDERING) || !(this.__f & HAS_LOADED) || (F_RESUME && this.__lazy)) return this.__schedule();
    this.__render(false);
  }
  __schedule() {
    if (F_RESUME && this.__lazy) return H.resume(this);
    if (!(this.__f & HAS_LOADED)) {
      this.__f |= DIRTY;
      return;
    }
    if (this.__f & QUEUED) return;
    this.__f |= QUEUED;
    dirty.push(this);
    if (!flushing) {
      flushing = true;
      queueMicrotask(flush);
    }
  }
  attributeChangedCallback(attr, _old, value) {
    if (this.__f & REFLECTING) return;
    const meta = this.constructor.__meta;
    const name = meta.attrs[attr];
    if (name === undefined) return;
    const des = meta.deserializers[name];
    this[name] = des ? this[des[0]](value, name) : value;
  }
}

/** `<Host>` and `<Fragment>` for `h()` called directly; compiled JSX never reaches them. */
export const Host = { __host: true };
export const Fragment = (_props, children) => children;

/** Stencil's `h()`, for code that calls it directly: a vnode the node parts render. */
export function h(tag, props, ...children) {
  children = children.flat(Infinity);
  if (typeof tag === 'function' && tag !== Fragment) return fc(tag, props || {}, children);
  if (tag === Host) throw new Error('stencilrs runtime: h(Host) is not supported; use JSX');
  return { $h: 1, tag, props: props || {}, children, k: props?.key };
}

/** Stencil's functional component utilities, over the values children are here. */
const fcUtils = {
  forEach: (children, cb) => children.forEach((c, i, a) => cb(toChildNode(c), i, a)),
  map: (children, cb) => children.map((c, i, a) => fromChildNode(cb(toChildNode(c), i, a))),
};
const toChildNode = (c) =>
  c && c.$h === 1
    ? { vtag: c.tag, vkey: c.k, vattrs: c.props, vchildren: c.children, vtext: null, vname: c.props?.name }
    : typeof c === 'string' || typeof c === 'number'
      ? { vtag: null, vkey: undefined, vattrs: null, vchildren: null, vtext: String(c), vname: undefined, $c: c }
      : { vtag: null, vkey: c?.k, vattrs: null, vchildren: null, vtext: null, vname: undefined, $c: c };
const fromChildNode = (n) => (n && '$c' in n ? n.$c : n && n.vtag ? h(n.vtag, n.vattrs, ...(n.vchildren || [])) : n?.vtext ?? n);

/** A functional component call (`<Fn a={1}>…</Fn>`). */
export const fc = (fn, props, children, scope) => {
  if (typeof fn === 'string') {
    // `const Tag = 'a'; <Tag/>`: an element whose name is decided at render time.
    const v = h(fn, props, ...children);
    v.sc = scope;
    return v;
  }
  return fn(props, children, fcUtils);
};

/** Stencil's `Env` (the config's `env`); empty unless the app sets it. */
export const Env = {};
let modeResolver = null;
/** Stencil's `setMode` / `getMode`. */
export const setMode = (resolver) => (modeResolver = resolver);
export const getMode = (ref) => ref?.__mode ?? (ref ? (ref.__mode = modeResolver?.(ref)) : undefined);
let assetPath = '';
export const setAssetPath = (path) => (assetPath = path);
/** Stencil's `getRenderingRef`: the component rendering now (what `@stencil/store` subscribes). */
let rendering = null;
export const getRenderingRef = () => rendering;
/** Decorators exist as values only for code the compiler did not see; they do nothing. */
const noDecorator = () => () => {};
export { noDecorator as Component, noDecorator as Prop, noDecorator as State, noDecorator as Event, noDecorator as Method, noDecorator as Watch, noDecorator as Listen, noDecorator as Element, noDecorator as AttachInternals, noDecorator as PropSerialize, noDecorator as AttrDeserialize };

/** Stencil's `Mixin`: the factories applied right to left over the runtime's base class. */
export const Mixin = (...mixins) => mixins.reduceRight((acc, mixin) => mixin(acc), Base);

/** Stencil's `Build`, as the browser sees it. */
export const Build = { isBrowser: !SERVER, isServer: SERVER, isDev: false, isTesting: false };
/** Stencil's `getElement`: a component here is its element. */
export const getElement = (ref) => ref;
export const writeTask = (cb) => requestAnimationFrame(cb);
export const readTask = (cb) => requestAnimationFrame(cb);
export const getAssetPath = (path) => new URL(path, assetPath ? new URL(assetPath, document.baseURI) : document.baseURI).href;

/** Re-render a component (Stencil's `forceUpdate`). */
export const forceUpdate = (el) => {
  if (F_RESUME && (!F_LAZYH || H)) H.ensure(el.localName); // a held-back tag: define it, which upgrades the element
  el.__schedule?.();
};

/**
 * Register a compiled component. `meta.members` is `{ name: [flags, attribute?] }`, `watchers`
 * `{ name: [method...] }`, `listeners` `[[event, method, target?]]`.
 */
export const define = (Cstr, meta, register = true) => {
  // `define` accepts the compiler's compact meta: `flags` (1 scoped, 2 shadow, 4 delegatesFocus, 8 no `<slot>` in its JSX)
  // and a bare number as a member whose attribute is its dashed name; every other field may be missing.
  const f = meta.flags | 0;
  if (meta.flags !== undefined) {
    meta.scoped = !!(f & 1);
    meta.shadow = !!(f & 2);
    meta.delegatesFocus = !!(f & 4);
  }
  const members = (meta.members ||= {});
  for (const k in members) if (typeof members[k] === 'number') members[k] = [members[k], members[k] & PROP ? k.replace(/[A-Z0-9]/g, '-$&').toLowerCase() : undefined];
  const existing = register ? customElements.get(meta.tag) : undefined;
  // A tag can't be defined twice: in dev the new class moves onto the registered one.
  if (existing && existing !== Cstr && existing.__meta) return F_HOT && hot ? hot.swap(existing, Cstr, meta) : undefined;
  meta.listeners ||= [];
  meta.names = Object.keys(meta.members);
  meta.watchers ||= {};
  meta.attrs = {};
  const proto = Cstr.prototype;
  meta.serializers ||= {};
  meta.deserializers ||= {};
  const reflected = [];
  // Where a member's value is kept in `__v`: its place among the members, after those of a defined class this one extends.
  // A member the class has from the one it extends (or from a live HMR class being swapped) keeps that slot.
  const parent = Object.getPrototypeOf(Cstr).__meta;
  const prev = !register && F_HOT ? customElements.get(meta.tag)?.__meta : undefined;
  const slotOf = { __proto__: null, ...(parent === undefined ? null : parent.slotOf), ...(prev === undefined ? null : prev.slotOf) };
  let nslots = Math.max(parent === undefined ? 0 : parent.slots, prev === undefined ? 0 : prev.slots);
  meta.slotList = meta.names.map((name) => (slotOf[name] ??= nslots++));
  meta.slotOf = slotOf;
  meta.slots = nslots;
  const reflect = (el, name, value) => {
    const [flags, attr] = meta.members[name];
    const ser = meta.serializers[name];
    if (ser) value = el[ser[0]](value, name);
    else if (!(flags & REFLECT)) return;
    el.__f |= REFLECTING;
    if (value == null || value === false) el.removeAttribute(attr);
    else el.setAttribute(attr, value === true ? '' : typeof value === 'object' ? JSON.stringify(value) : value);
    el.__f &= ~REFLECTING;
  };
  meta.reflectAll = (el) => {
    for (const [name, x] of reflected) if (el.__v[x] != null) reflect(el, name, el.__v[x]);
  };
  for (const [name, [flags, attr]] of Object.entries(meta.members)) {
    const x = slotOf[name];
    if (flags & PROP && attr) meta.attrs[attr] = name;
    const reflects = !!(flags & PROP && attr && (flags & REFLECT || meta.serializers[name]));
    if (reflects) reflected.push([name, x]);
    const watchers = meta.watchers[name];
    Object.defineProperty(proto, name, {
      configurable: true,
      enumerable: true,
      get() {
        if (F_RESUME && this.__ps !== undefined) H.loadState(this);
        return this.__v[x];
      },
      set(value) {
        if (flags & PROP) value = parseProp(value, flags);
        // In the constructor (defaults) and before the first connect: only stored.
        if (!(this.__f & CONNECTED_ONCE)) {
          this.__v[x] = value;
          return;
        }
        if (F_RESUME && this.__ps !== undefined) H.loadState(this);
        const old = this.__v[x];
        if (old === value || (Number.isNaN(old) && Number.isNaN(value))) return;
        if (F_RESUME && this.__lazy) H.resume(this); // it renders what the server did, then this change
        this.__v[x] = value;
        // Attributes can't be written from a constructor: before the first connect, reflecting waits.
        if (reflects && this.__f & CONNECTED_ONCE) reflect(this, name, value);
        if (this.__f & HAS_LOADED) {
          if (watchers) for (const m of watchers) this[m](value, old, name);
          this.__schedule();
        } else if (this.__f & CONNECTED_ONCE) {
          this.__f |= DIRTY; // during the first render's lifecycle: render again once loaded
        }
      },
    });
  }
  // The user's connected/disconnected callbacks run inside Base's.
  for (const [cb, own] of [['connectedCallback', '__connected'], ['disconnectedCallback', '__disconnected']]) {
    if (Object.hasOwn(proto, cb)) {
      Object.defineProperty(proto, own, { value: proto[cb], configurable: true });
      delete proto[cb];
    }
  }
  if (F_LIGHT && f & 8) Object.defineProperty(Cstr, '__slot', { value: false });
  Object.defineProperty(Cstr, '__meta', { value: meta });
  Object.defineProperty(Cstr, 'observedAttributes', { value: Object.keys(meta.attrs) });
  // A tag lazy define holds back is defined later (runtime-hydrate.js).
  if (register && !existing && !(F_LAZYH ? registerTag(Cstr, meta.tag, meta) : F_RESUME && !SERVER && H.defer(Cstr, meta.tag, meta))) customElements.define(meta.tag, Cstr);
};

// Hot reload lives in runtime-hot.js, which the Vite plugin imports in dev only.
let hot = null;
/** For runtime-hot.js: installs `{ track(el), swap(Old, New, meta) }`. */
export const __hot = (h) => {
  hot = h;
  return { sheets, cssText };
};

/** Stencil's `createEvent`: `this.changed.emit(detail)`. */
export const createEvent = (el, name, flags) => ({
  emit: (detail) => {
    if (F_RESUME && !SERVER && (!F_LAZYH || H)) H.wake(el, name);
    const ev = new CustomEvent(name, { bubbles: !!(flags & 4), composed: !!(flags & 2), cancelable: !!(flags & 1), detail });
    if (el.__eq && el.__eq.hold !== false) el.__eq.push(ev);
    else el.dispatchEvent(ev);
    return ev;
  },
});

// What runtime-hydrate.js (hydration and resuming, loaded when a page was server-rendered) takes from this module.
export { NodePart, SlotPart, makePart, claim, pick, ins, detach, unbind, relocates, styleOf, shadowStyle, injectStyle, canAdopt, MISMATCH, SVG_NS, HAS_LOADED, DIRTY };
