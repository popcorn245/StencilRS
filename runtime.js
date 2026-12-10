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
// Set by `@popcorn245/stencilrs/runtime/server` before this module loads.
const SERVER = F_SERVER && !!globalThis.__RS_SERVER__;
let noHydrate = false;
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
  if (F_RESUME && pending.size) for (const tag of pending.keys()) if (tmpl.html.includes(`<${tag}`)) ensureDefined(tag);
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
  const marked = [];
  let i = 0;
  for (let n = walker.nextNode(); n; n = walker.nextNode(), i++) {
    if (n.nodeType === 8 ? n.data === MARK : n.hasAttribute(MARK)) {
      order.push(i);
      marked.push(n);
      if (n.nodeType === 1) n.removeAttribute(MARK);
    }
  }
  tmpl.el = content;
  tmpl.order = order;
  // What hydration checks server nodes against, and which marks sit at the top level.
  const shape = (n) => (n.nodeType === 1 ? n.localName : n.nodeType);
  if (F_HYDRATE) {
    tmpl.markShape = marked.map(shape);
    tmpl.topMark = marked.map((n) => n.parentNode === content);
    tmpl.topShape = Array.from(content.childNodes, shape);
  }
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

const instantiate = (orig, host) => {
  const tmpl = F_LIGHT ? rescope(orig, host) : orig;
  if (!tmpl.el) prepare(tmpl);
  if (F_HYDRATE && adopting(host)) {
    const inst = adoptInstance(tmpl, host);
    inst.h = host;
    inst.tmpl = orig;
    return inst;
  }
  const inst = cloneInstance(tmpl, host);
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

const adoptInstance = (tmpl, host) => {
  const top = tmpl.topShape.map((shape) => claim(host, shape, null));
  // The range's empty first node is not worth a mark: a new one goes where it was.
  const start = document.createTextNode('');
  ins(top[0].parentNode, start, top[0]);
  top.unshift(start);
  const marked = tmpl.markShape.map((shape) => claim(host, shape, null));
  const parts = tmpl.parts.map(([m, type, name]) => makePart(type, marked[m], name, marked[m].namespaceURI === SVG_NS, host));
  let topParts = null;
  tmpl.parts.forEach(([m], i) => {
    const p = parts[i];
    if (tmpl.topMark[m] && (p instanceof NodePart || (F_LIGHT && p instanceof SlotPart))) (topParts ||= new Map()).set(p.m, p);
  });
  return { tmpl, frag: document.createDocumentFragment(), parts, start, end: top[top.length - 1], top, topParts };
};

const cloneInstance = (tmpl, host) => {
  const frag = document.importNode(tmpl.el, true);
  const marked = [];
  if (tmpl.order.length) {
    const walker = document.createTreeWalker(frag, 129);
    let i = 0, j = 0, want = tmpl.order[0];
    for (let n = walker.nextNode(); n; n = walker.nextNode(), i++) {
      if (i === want) {
        marked.push(n);
        want = tmpl.order[++j];
        if (want === undefined) break;
      }
    }
  }
  const parts = tmpl.parts.map(([m, type, name]) => makePart(type, marked[m], name, marked[m].namespaceURI === SVG_NS, host));
  // An empty text node first, so the instance is a contiguous range from `start` to `end`
  // (a hole at either edge inserts its content inside it).
  const start = document.createTextNode('');
  frag.insertBefore(start, frag.firstChild);
  // The top-level nodes and holes, for when a slotting host scatters them (see `place`).
  const top = Array.from(frag.childNodes);
  let topParts = null;
  for (const p of parts) if ((p instanceof NodePart || (F_LIGHT && p instanceof SlotPart)) && p.m.parentNode === frag) (topParts ||= new Map()).set(p.m, p);
  return { tmpl, frag, parts, start, end: frag.lastChild, top, topParts, marked };
};

const update = (inst, values, offset = 0) => {
  const parts = inst.parts;
  for (let i = 0; i < parts.length; i++) {
    const v = values[i + offset];
    if (F_SIGNALS && (bound || (v !== null && typeof v === 'object' && isSignal(v)))) bind(parts[i], v, inst.h);
    else parts[i].set(v);
  }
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
/** Whether any part was ever bound: until then, parts take their values without a look. */
let bound = false;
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
  if (v !== null && typeof v === 'object' && isSignal(v)) {
    if (p.$s === v) return;
    if (p.$u) p.$u();
    bound = true;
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
  if (F_HYDRATE && p.defer) undefer.call(p);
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
  if (F_SIGNALS && bound) unbindAll(e.part, e.part.host);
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
    if (F_HYDRATE && this.defer) undefer.call(this);
    if (F_SIGNALS && bound) unbindIn(this, this.host);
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
    if (v === this.v && (v === null || typeof v !== 'object')) return;
    if (F_HYDRATE && this.defer) {
      if (same(v, this.defer.v)) return;
      undefer.call(this);
    }
    if (v == null || v === false || v === true) {
      this.clear();
    } else if (F_VNODE && v.$h === 1) {
      setH.call(this, v);
    } else if (v.$t !== undefined) {
      if (this.inst && this.inst.tmpl === v.$t) {
        update(this.inst, v.v);
      } else {
        this.clear();
        const inst = instantiate(v.$t, this.host);
        update(inst, v.v);
        place(inst.frag, this.m);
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
      const s = String(v);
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
    const a = SERVER && host ? host.__seq : 0;
    const live = SERVER && host ? host.__live | 0 : 0;
    const parent = this.m.parentNode;
    const old = this.list || [];
    const byKey = new Map();
    for (let i = 0; i < old.length; i++) byKey.set(old[i].k, i);
    const next = new Array(items.length);
    const from = new Int32Array(items.length); // old index of each new entry, -1 when new
    const used = new Uint8Array(old.length);
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      const k = item != null && item.k != null ? item.k : `\0${i}`;
      const j = byKey.get(k);
      if (j !== undefined && !used[j]) {
        used[j] = 1;
        next[i] = old[j];
        from[i] = j;
      } else {
        const start = claim(this.host, 3, () => document.createTextNode(''));
        next[i] = { k, start, part: new NodePart(claim(this.host, 8, () => document.createComment('')), this.host) };
        from[i] = -1;
      }
    }
    for (let j = 0; j < old.length; j++) if (!used[j]) removeEntry(old[j]);
    // Entries on the longest run that kept their relative order stay put; the rest move.
    const keep = lis(from);
    let ref = this.m;
    const adopt = adopting(this.host);
    for (let i = next.length - 1; i >= 0; i--) {
      const e = next[i];
      if (from[i] === -1) {
        if (!adopt) {
          place(e.start, ref);
          place(e.part.m, ref);
        }
      } else if (!keep[i]) {
        if (F_LIGHT && e.start.__lp !== undefined) for (const n of entryNodes(e, [])) place(n, ref);
        else moveRange(e.start, e.part.m, parent, ref);
      }
      e.part.set(items[i]);
      ref = e.start;
    }
    this.list = next;
    // On the server: the claims a first render of this list took, when nothing in it has to run
    // on the client. The serializer writes them on the marker, so a client can skip the list.
    if (SERVER && host && !old.length && next.length && (host.__live | 0) === live) {
      this.m.__rsr = [a, host.__seq - 1];
      next[0].start.__rsdOf = this.m;
    }
  }
}

/* Methods of NodePart that are features of their own, outside the class so that a build without them drops them. */
/** A list kept as the server rendered it, adopted only once something in it changes (see `setList`). */
function undefer() {
  const d = this.defer;
  this.defer = null;
  const host = this.host;
  const map = host.__adoptMap, seq = host.__seq;
  const { map: mine, logical } = scan(null, host.__rsid, d.first, this.m);
  host.__adoptMap = mine;
  host.__seq = d.a;
  try {
    this.setList(d.v);
    unmark(mine, logical);
  } catch (e) {
    if (e !== MISMATCH) throw e;
    // Not what the server rendered: its nodes go, and the list renders from scratch.
    for (const n of mine.values()) detach(n);
    this.list = null;
  } finally {
    host.__adoptMap = map;
    host.__seq = seq;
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
    if (F_RESUME && pending.size) ensureDefined(v.tag);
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

/** Whether two part values render the same: templates, vnodes, arrays and plain objects by content. */
const same = (a, b) => {
  if (a === b) return true;
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return Number.isNaN(a) && Number.isNaN(b);
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!same(a[i], b[i])) return false;
    return true;
  }
  if (a.$t !== undefined) return a.$t === b.$t && a.k === b.k && same(a.v, b.v);
  if (F_VNODE && a.$h === 1) return b.$h === 1 && a.tag === b.tag && a.k === b.k && same(a.props, b.props) && same(a.children, b.children);
  if (Object.getPrototypeOf(a) !== Object.prototype || Object.getPrototypeOf(b) !== Object.prototype) return false;
  const ka = Object.keys(a);
  if (ka.length !== Object.keys(b).length) return false;
  for (const k of ka) if (!same(a[k], b[k])) return false;
  return true;
};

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
    (el.__rsev ||= {})[this.type] = this; // for replaying events the page caught early
  }
  set(fn) {
    this.fn = fn;
    if (!this.on && fn) {
      this.on = true;
      this.el.addEventListener(this.type, (e) => this.fn && this.fn(e));
    }
  }
}

const addClasses = (s, v) => {
  if (v.indexOf(' ') < 0 && v.indexOf('\n') < 0 && v.indexOf('\t') < 0) {
    if (v) s.add(v); // one name, the usual key of a class map
    return;
  }
  for (const c of v.split(/\s+/)) if (c) s.add(c);
};
const classSet = (v) => {
  const s = new Set();
  if (!v) return s;
  if (typeof v === 'string') addClasses(s, v);
  else for (const k in v) if (v[k]) addClasses(s, k);
  return s;
};

/** `class` as a string or `{ name: bool }`: adds and removes only its own classes, as Stencil does. */
class ClassPart {
  constructor(el) {
    this.el = el;
    this.cur = new Set();
    this.v = undefined;
  }
  set(v) {
    if (v === this.v && typeof v !== 'object') return;
    this.v = v;
    const next = classSet(v);
    const cl = this.el.classList;
    for (const c of this.cur) if (!next.has(c)) cl.remove(c);
    for (const c of next) if (!this.cur.has(c)) cl.add(c);
    this.cur = next;
  }
}

const importantRe = /\s*!\s*important\s*$/i;
/** The property name `style.setProperty()` expects for a style object key (as Stencil's `toCssPropertyName`). */
const cssPropName = (k) => (k.includes('-') ? k : k === 'cssFloat' ? 'float' : k.replace(/^webkit(?=[A-Z])|[A-Z]/g, '-$&').toLowerCase());

class StylePart {
  constructor(el) {
    this.el = el;
    this.cur = {};
  }
  set(v) {
    const style = this.el.style;
    if (typeof v === 'string') {
      style.cssText = v;
      this.cur = {};
      return;
    }
    v = v || {};
    for (const k in this.cur) if (!(k in v)) k.includes('-') ? style.removeProperty(k) : (style[k] = '');
    for (const k in v) {
      const x = v[k];
      if (this.cur[k] === x) continue;
      // `'red !important'`: assigning it through `style[k]` / `setProperty(k, v)` is dropped by the browser (Stencil rc.20+)
      if (typeof x === 'string' && x.includes('!') && importantRe.test(x)) style.setProperty(cssPropName(k), x.replace(importantRe, ''), 'important');
      else k.includes('-') ? style.setProperty(k, x) : (style[k] = x);
    }
    this.cur = { ...v };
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

/**
 * A hydration mark in a comment: `^` then `t` when it stands for the text node after it, the
 * claim numbers (`1.3,1.7`), `@<host>` for a logical child of that host, `!` when hidden.
 * `^t1.9` · `^1.3` · `^t@2` · `^1.4,1.5@2`
 */
const parseMark = (d) => {
  const t = d.charCodeAt(1) === 116; // t
  let end = d.length;
  const h = d.charCodeAt(end - 1) === 33; // !
  if (h) end--;
  const at = d.indexOf('@');
  const til = d.indexOf('~');
  const ids = d.slice(t ? 2 : 1, til >= 0 ? til : at < 0 ? end : at);
  let r = null, c = 0, e = 0;
  if (til >= 0) {
    const s = d.slice(til + 1, at < 0 ? end : at);
    const colon = s.indexOf(':');
    const star = s.indexOf('*');
    r = +s.slice(0, colon);
    c = +s.slice(colon + 1, star < 0 ? s.length : star);
    if (star >= 0) e = +s.slice(star + 1);
  }
  return { t, n: ids || null, l: at < 0 ? null : d.slice(at + 1, end), h, r, c, e };
};

/**
 * Reads the hydration marks the server left for host `id` (see runtime-server.js): the claimed
 * nodes by number, and the host's logical children, in document order. A `<!--^t...-->` comment
 * stands for the text node after it (an empty one is made when the text was empty) and is
 * removed, whichever host gets to it first. Another component's element is not entered unless
 * it holds slotted content (`r:s`), since none of this host's nodes can be inside otherwise.
 */
/**
 * A regular list (`^t6~2005:502*500`, compactIds): the server wrote the marks of its first entry only, and its element
 * claims, starts and markers are arithmetic: entry `i` has start `a + 2i`, marker `a + 2i + 1`, and the first
 * element's claim numbers minus `q * i`, with `q` the claims each entry took (the list spans `a` to `last`, `a + 2 * len`
 * of them starts and markers). Writes them back as the server writes them for a list that is not regular, so the marks
 * are read as usual. Anything that is not that shape is left as it is (the claims then do not match, and the host renders again).
 */
const expandList = (parent, n, m) => {
  const a = +m.n;
  const len = m.e;
  const q = (m.r - a + 1) / len - 2;
  const first = n.nextSibling;
  const marker = first && first.nextSibling;
  const base = first && first.nodeType === 1 && first.getAttribute('r:n');
  if (!base || !marker || marker.nodeType !== 8 || !(q > 0)) return;
  const xs = base.split(',').map(Number);
  let el = marker.nextSibling;
  for (let i = 1; i < len; i++) {
    if (!el || el.nodeType !== 1) return;
    const next = el.nextSibling;
    el.setAttribute('r:n', xs.map((x) => x - q * i).join(','));
    ins(parent, document.createComment(`^t${a + 2 * i}`), el);
    ins(parent, document.createComment(`^${a + 2 * i + 1}`), next);
    el = next;
  }
};

const scan = (root, id, first = null, stop = null) => {
  const map = new Map();
  const logical = [];
  const pre = `${id}.`;
  // A bare number is a claim of the component the node is written in: this one while `mine`.
  let mine = true;
  const own = (ids) => {
    if (ids) {
      for (const k of ids.split(',')) {
        if (k.startsWith(pre)) return +k.slice(pre.length);
        if (mine && k.indexOf('.') < 0) return +k;
      }
    }
    return null;
  };
  const read = (n, ids, l) => {
    if (ids) {
      for (const k of ids.split(',')) {
        if (k.startsWith(pre)) map.set(+k.slice(pre.length), n);
        else if (mine && k.indexOf('.') < 0) map.set(+k, n);
      }
    }
    if (l === id) logical.push(n);
  };
  const visit = (parent, from, until) => {
    for (let n = from || parent.firstChild; n && n !== until; n = n.nextSibling) {
      if (n.nodeType === 1) {
        const ids = n.getAttribute('r:n');
        const l = n.getAttribute('r:l');
        if (ids !== null || l !== null) read(n, ids, l);
        const sr = F_HYDRATE ? sidOf(n) : null;
        if ((sr === null || sr === id) && !(n instanceof Base)) visit(n);
        else if (n.hasAttribute('r:s') || n.__rss) {
          // Another component holding slotted content: only marks with this one's id count.
          const was = mine;
          mine = false;
          visit(n);
          mine = was;
        }
      } else if (n.nodeType === 8 && n.data.charCodeAt(0) === 94 /* ^ */) {
        const m = parseMark(n.data);
        if (m.r !== null && n !== from) {
          // The start of a list the client may keep as the server left it (`~<last claim>`):
          // its nodes are read only if it changes. Its marker is the next mark of this host
          // outside the list's claims.
          const a = own(m.n);
          if (a !== null) {
            // `:<count>` is how many nodes the list spans; the node after them must be its marker.
            let end = n;
            for (let i = 0; i < m.c && end; i++) end = end.nextSibling;
            let k = null;
            if (end && end.nodeType === 8 && end.data.charCodeAt(0) === 94) k = own(parseMark(end.data).n);
            if (k === null || (k >= a && k <= m.r)) end = null;
            if (end) {
              end.__rsd = { a, b: m.r, first: n };
              n = end.previousSibling;
              continue;
            }
          }
        }
        if (m.e && m.r !== null && own(m.n) !== null) expandList(parent, n, m);
        if (m.t) {
          let text = n.nextSibling;
          if (!text || text.nodeType !== 3 || text.__rsMark !== undefined) text = ins(parent, document.createTextNode(''), n.nextSibling);
          text.__rsMark = m;
          detach(n);
          n = text;
        }
        read(n, m.n, m.l);
      } else if (n.nodeType === 3 && n.__rsMark) {
        read(n, n.__rsMark.n, n.__rsMark.l);
      }
    }
  };
  if (first) visit(stop.parentNode, first, stop);
  else visit(root);
  return { map, logical };
};

/**
 * A host's id: its `s-rs`. A page rendered with `compactIds` writes the attribute bare, and the ids are the
 * hosts' places in document order (a host, then the hosts in its shadow tree, then those in its light
 * children), as the server counted them. Numbered the first time one is needed, over the whole document; a host that
 * parses later (a page still arriving when the runtime runs) gets the next number, which holds while the document only grows at its end.
 */
let sidK = 0;
const sidWalk = (root) => {
  for (const c of root.querySelectorAll('[s-rs]')) {
    if (c.__sid === undefined && c.getAttribute('s-rs') === '') c.__sid = String(++sidK);
    if (c.shadowRoot) sidWalk(c.shadowRoot);
  }
};
const sidOf = (el) => {
  const v = el.__sid ?? el.getAttribute('s-rs');
  if (v !== '') return v;
  sidWalk(document);
  return el.__sid ?? null;
};

const MARK_ATTRS = ['r:n', 'r:e'];
/** After hydration: the host's own marks go. */
const unmark = (map, logical) => {
  for (const n of map.values()) if (n.nodeType === 1) for (const a of MARK_ATTRS) n.removeAttribute(a);
  for (const n of logical) {
    if (n.nodeType !== 1) continue;
    n.removeAttribute('r:l');
    if (n.hasAttribute('r:h')) {
      n.removeAttribute('r:h');
      if (n.hidden) n.__hid = true;
    }
  }
};

/**
 * The fallback when the client's first render doesn't match the server's: render again from
 * scratch. A shadow host empties its declarative shadow root; a light-DOM host takes back its
 * logical children and drops the rest.
 */
const rehydrate = (host, shadow, id) => {
  if (shadow) {
    host.shadowRoot?.replaceChildren();
    return;
  }
  const { logical } = scan(host, id);
  for (const n of logical) {
    if (n.nodeType !== 1) continue;
    n.removeAttribute('r:l');
    if (n.hasAttribute('r:h')) {
      n.removeAttribute('r:h');
      n.hidden = false;
    }
  }
  host.replaceChildren(...logical);
};

// ---------------------------------------------------------------------------------------------
// Resuming (lazy hydration)
//
// A server-rendered page carries each component's state (`<script type="rs/state">`, see
// runtime-server.js), parsed the first time something needs it. A component that can wait
// doesn't render on load: it stays as the server left it, and hydrates (in place, see
// `__hydrate`) when something needs it: an event inside it (one capture listener per delegated
// event type on the document hydrates every waiting component on the event's path before the
// event reaches them), a property or state change, `forceUpdate`, `componentOnReady`, or an event a
// child emits to it. A component waits only if nothing in it has to run on load: no
// `componentWillLoad`/`componentDidLoad`/`connectedCallback`, no window or document listeners,
// no signals, and no `s-rh` (the server's word that its state doesn't go through JSON, or that it
// listens to a DOM event the document doesn't delegate). Events from before this script ran were
// caught by the page's inline catcher and are replayed (`replay`).

const SIGNALS = Symbol.for('stencilrs.signals.patched');
// The page's state script: found on the first server-rendered component, parsed on first use.
let stateEl, pageState;
const hasState = () => {
  if (stateEl === undefined) {
    stateEl = document.querySelector('script[type="rs/state"]');
    if (stateEl) for (const type of (stateEl.getAttribute('e') || '').split(',')) if (type) waitTypes.add(type);
    const early = document.__rsq;
    if (early) {
      // The page's inline catcher (runtime-server.js) held the events from before this script
      // ran. It stops now; they replay once the components are defined.
      document.__rsq = null;
      early.off();
      if (early.q.length) setTimeout(() => replay(early.q));
    }
  }
  return stateEl !== null;
};
/** Each early event: the waiting components it reaches wake, then its handlers run along its path. */
const replay = (q) => {
  for (const [e, path] of q) {
    wakeFor(e.type, path);
    for (const n of path) {
      if (e.cancelBubble) break;
      const p = n.__rsev && n.__rsev[e.type];
      if (p && p.fn) p.fn(e);
    }
  }
};
const stateOf = (id) => {
  if (pageState === undefined) pageState = stateEl ? JSON.parse(stateEl.textContent) : null;
  return pageState && pageState[id];
};
const canWait = new WeakMap();
const classCanWait = (Cstr) => {
  let ok = canWait.get(Cstr);
  if (ok === undefined) {
    const p = Cstr.prototype;
    const meta = Cstr.__meta;
    ok = !p.componentWillLoad && !p.componentDidLoad && !p.__connected && !p[SIGNALS] && !meta.listeners.some(([, , target]) => target);
    canWait.set(Cstr, ok);
  }
  return ok;
};
let delegating = false;
/** Waiting components by their server id. */
const waiting = new Map();
/** Wakes the components whose handlers for `type` sit on `path` (innermost first), outermost first. */
/** The event types some waiting component listens to. */
const waitTypes = new Set();
const wakeFor = (type, path) => {
  if (!waitTypes.has(type)) return;
  if (pending.size) for (const n of path) if (n.nodeType === 1 && pending.has(n.localName)) ensureDefined(n.localName);
  let up = null;
  for (let j = 0; j < path.length; j++) {
    const n = path[j];
    if (n.nodeType !== 1) continue;
    const a = n.getAttribute('r:e');
    if (a === null) continue;
    const i = a.indexOf(':');
    if (!a.slice(i + 1).split(',').includes(type)) continue;
    let host;
    if (i >= 0) host = waiting.get(a.slice(0, i));
    else {
      // Bare: the nearest component around the element.
      for (let k = j + 1; k < path.length; k++) {
        const p = path[k];
        if (p instanceof Base) {
          host = p.__lazy ? p : undefined;
          break;
        }
      }
    }
    if (host) (up ||= []).push(host);
  }
  if (up) for (let i = up.length - 1; i >= 0; i--) resumeEl.call(up[i]);
};
const wake = (e) => wakeFor(e.type, e.composedPath());
// Lazy define (opt-in, `ld` on the state script: "wake" or "idle"): a tag whose every instance on the
// page waits isn't registered until something needs it: an event on one of its instances (`wakeFor`), a
// template or element the client renders with the tag (`ensureDefined` in `prepare` and the node
// part), or, with "idle", when the browser has nothing else to do. Until then its instances stay
// plain HTMLElements, as the server wrote them.
const pending = new Map();
let lazyMode, lazyTags;
const ensureDefined = (tag) => {
  const Cstr = pending.get(tag);
  if (Cstr) {
    pending.delete(tag);
    unshim(tag);
    if (!pending.size) watchAdded(false);
    customElements.define(tag, Cstr);
  }
};
const defineIdle = () => {
  const run = () => {
    for (const tag of pending.keys()) {
      ensureDefined(tag);
      break;
    }
    if (pending.size) later(run);
  };
  const later = (fn) => (globalThis.scheduler?.postTask ? scheduler.postTask(fn, { priority: 'background' }) : globalThis.requestIdleCallback ? requestIdleCallback(fn) : setTimeout(fn));
  later(run);
};
// What a held-back tag's instances can't do yet: its methods. `componentOnReady` and the public methods
// of the class (`@Method`s are plain methods) are installed on HTMLElement.prototype as accessors that
// return a forwarder only for an element of a pending tag and are `undefined` for every other element, as
// before. Calling one defines the tag, upgrades the element (a detached one isn't upgraded by define) and
// calls the real method. Once the tag is defined the real method shadows the accessor, which is removed
// when no pending tag has that name. `forceUpdate(el)` doesn't need one: it defines the tag itself.
const shimmed = new Map(); // method name -> tags that hold it back
const NOT_API = /^(constructor|render|(dis)?connectedCallback|adoptedCallback|attributeChangedCallback|form\w*Callback|component(Will|Did)\w+|componentShouldUpdate|_.*)$/;
const upgrade = (el, name) => {
  ensureDefined(el.localName);
  customElements.upgrade(el);
  if (typeof el[name] !== 'function') throw new TypeError(`${el.localName}.${name} is not a function`);
};
const methodsOf = (Cstr, meta) => {
  // The compiler names the `@Method`s; a hand-written component (no `methods`) gets its public-looking ones.
  if (meta.methods) return ['componentOnReady', ...meta.methods];
  const own = new Set(meta.names);
  for (const [, m] of meta.listeners) own.add(m);
  for (const k in meta.watchers) for (const m of meta.watchers[k]) own.add(m);
  const names = ['componentOnReady'];
  for (const [k, d] of Object.entries(Object.getOwnPropertyDescriptors(Cstr.prototype))) if (typeof d.value === 'function' && !own.has(k) && !NOT_API.test(k) && !(k in HTMLElement.prototype)) names.push(k);
  return names;
};
const shim = (tag, names) => {
  for (const name of names) {
    let tags = shimmed.get(name);
    if (!tags) {
      shimmed.set(name, (tags = new Set()));
      const call = function (...args) {
        upgrade(this, name);
        return this[name](...args);
      };
      Object.defineProperty(HTMLElement.prototype, name, {
        configurable: true,
        get() {
          return shimmed.get(name)?.has(this.localName) ? call : undefined;
        },
        // A value assigned to a not yet upgraded element is its own, as on any plain element.
        set(value) {
          Object.defineProperty(this, name, { value, writable: true, configurable: true, enumerable: true });
        },
      });
    }
    tags.add(tag);
  }
};
const unshim = (tag) => {
  for (const [name, tags] of shimmed)
    if (tags.delete(tag) && !tags.size) {
      shimmed.delete(name);
      delete HTMLElement.prototype[name];
    }
};
// Elements app code creates (`createElement`, `innerHTML`, `importNode`, a framework) don't go through the
// runtime's templates, so nothing would define their tag. While any tag is held back, one observer on the
// document defines the tag of an element that gets connected (a microtask later: not synchronously, but
// before the next task, and before paint); it is disconnected when nothing is held back. Elements inside
// a shadow root of another component's render are the runtime's own and are handled by `prepare`.
let observer = null, watching = false;
const wokenBy = (nodes) => {
  for (const n of nodes) {
    if (n.nodeType !== 1) continue;
    if (pending.has(n.localName)) ensureDefined(n.localName);
    // One selector of every tag still held back, read again after each define.
    while (pending.size) {
      const el = n.querySelector([...pending.keys()].join(','));
      if (!el) break;
      ensureDefined(el.localName);
    }
  }
};
const watchAdded = (on) => {
  watching = on;
  if (!on) {
    observer?.disconnect();
    observer = null;
    return;
  }
  const start = () => {
    if (!watching || observer) return;
    observer = new MutationObserver((records) => {
      for (const r of records) wokenBy(r.addedNodes);
    });
    observer.observe(document, { childList: true, subtree: true });
  };
  // Not while the parser is still adding the server's own instances (they are not new).
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
  else start();
};
/** True when the tag was held back: see above. */
const deferDefine = (Cstr, tag, meta) => {
  if (SERVER) return false;
  if (lazyMode === undefined) {
    // `lt`: the tags the server found no instance of that hydrates on load.
    const el = document.querySelector('script[type="rs/state"]');
    lazyMode = el?.getAttribute('ld') || null;
    lazyTags = new Set((el?.getAttribute('lt') || '').split(','));
  }
  if (!lazyMode || !lazyTags.has(tag) || !classCanWait(Cstr)) return false;
  hasState(); // takes over from the inline catcher (events replay once the tag is defined)
  delegate();
  pending.set(tag, Cstr);
  shim(tag, methodsOf(Cstr, meta));
  if (!watching) watchAdded(true);
  if (lazyMode === 'idle' && pending.size === 1) defineIdle();
  return true;
};
const delegate = () => {
  if (delegating) return;
  delegating = true;
  for (const type of waitTypes) document.addEventListener(type, wake, { capture: true, passive: true });
};
/** Wakes the waiting components with a handler for an event `el` is about to dispatch. */
const wakeAncestors = (el, type) => {
  if (!waiting.size) return;
  const path = [];
  for (let n = el; n; n = n.parentNode || n.host) path.push(n);
  wakeFor(type, path);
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

/** What every compiled component extends. */
export class Base extends (F_LIGHT ? Light : HTMLElement) {
  constructor() {
    super();
    // Properties set on the element before it was upgraded would shadow the accessors; a fresh element (the usual case) has none.
    const own = Object.getOwnPropertyNames(this).length !== 0;
    this.__f = 0;
    this.__v = new Map();
    this.__seq = 0;
    const meta = this.constructor.__meta;
    let early = null;
    if (own) for (const name of meta.names) {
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
    if (F_RESUME) resumeEl.call(this);
    return this.__onReady;
  }
  /** Made on first use: most components on a resumed page are never asked. */
  get __onReady() {
    return (this.__rp ||= this.__f & READY ? Promise.resolve(this) : new Promise((r) => (this.__rr = r)));
  }
  connectedCallback() {
    const meta = this.constructor.__meta;
    if (!(this.__f & CONNECTED_ONCE)) {
      this.__f |= CONNECTED_ONCE;
      // Server-rendered on a resumable page: the component takes its state from the page, which
      // it does whether or not it waits (a parent that waits won't pass it its props).
      const id = F_HYDRATE && !SERVER ? sidOf(this) : null;
      // A build without hydration (`runtimeFeatures`) on a page the server rendered would render everything again beside the server's nodes: say so, once.
      if (!F_HYDRATE && !SERVER && !noHydrate && this.hasAttribute('s-rs')) console.error('stencilrs: server-rendered page, build without hydration (runtimeFeatures)'), (noHydrate = 1);
      // A page's ids are all bare (its state is an array) or all written out (an object). A host of the other kind (a fragment
      // rendered on its own and stitched in) would read another host's state by its number, so it takes none: it hydrates over its
      // markup and renders again if that does not match.
      const resumed = F_RESUME && id !== null && hasState() && (this.__sid !== undefined) === (stateEl.textContent.charCodeAt(0) === 91);
      const wait = resumed && !this.hasAttribute('s-rh') && classCanWait(this.constructor);
      if (resumed) {
        this.__ps = id;
        if (!wait) loadState.call(this);
      }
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
        this.__lazy = true;
        waiting.set(id, this);
        delegate();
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
  async __load() {
    if (this.__eq) {
      const q = this.__eq;
      this.__eq = null;
      for (const ev of q) this.dispatchEvent(ev);
    }
    try {
      const will = this.componentWillLoad?.();
      if (will && typeof will.then === 'function') await will;
    } catch (e) {
      console.error(e);
    }
    const meta = this.constructor.__meta;
    const ssr = F_HYDRATE && !SERVER ? sidOf(this) : null;
    if (ssr !== null) {
      this.removeAttribute('s-rs');
      if (!hydrateEl.call(this, ssr, meta)) {
        if (F_HOT && hot) console.warn(`stencilrs: <${meta.tag}> rendered differently on the client than on the server, so it rendered again from scratch.`, this);
        rehydrate(this, !!meta.shadow, ssr);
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
    if (kids) await Promise.all(kids);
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
        for (let i = 0; i < this.__host.length; i++) F_SIGNALS ? bind(this.__host[i], out.v[i], this) : this.__host[i].set(out.v[i]);
        if (this.__root.inst && this.__root.inst.tmpl === out.$t) {
          update(this.__root.inst, out.v, this.__host.length);
        } else {
          this.__root.clear();
          const inst = instantiate(out.$t, this);
          update(inst, out.v, this.__host.length);
          ins(this.__root.m.parentNode, inst.frag, this.__root.m);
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
    if (F_RESUME && this.__lazy) return resumeEl.call(this);
    if (!(this.__f & HAS_LOADED)) {
      this.__f |= DIRTY;
      return;
    }
    if (this.__f & QUEUED) return;
    this.__f |= QUEUED;
    queueMicrotask(() => {
      this.__f &= ~QUEUED;
      this.__render(false);
    });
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

// Base's hydration and resuming, outside the class so that a build without them drops them (`.call(el)`).
/** The server's state for this component (see Resuming), taken when first needed. */
function loadState() {
  const id = this.__ps;
  this.__ps = undefined;
  const s = stateOf(id);
  if (s) for (const k in s) this.__v.set(k, s[k]);
}

function resumeEl() {
  if (!this.__lazy) return;
  this.__lazy = false;
  if (this.__ps !== undefined) loadState.call(this);
  waiting.delete(sidOf(this));
  this.__load();
}

/** First render over server markup, keeping its nodes. False (and nothing kept) on a mismatch. */
function hydrateEl(id, meta) {
  const shadow = !!meta.shadow;
  const root = shadow ? this.shadowRoot : this;
  if (!root || typeof this.render !== 'function') return false;
  const { map, logical } = scan(root, id);
  if (shadow) {
    if (meta.style && canAdopt) {
      shadowStyle(root, this.constructor, styleOf(this, meta));
      for (const st of Array.from(root.children)) if (st.localName === 'style' && st.hasAttribute('sty-id')) detach(st);
    }
  } else if (F_LIGHT) {
    if (meta.style) injectStyle(this.getRootNode(), this.constructor, styleOf(this, meta));
    if (relocates(this.constructor)) {
      this.__slotted = new Set();
      this.__slotParts = new Map();
      for (const n of logical) {
        n.__lp = this;
        this.__slotted.add(n);
      }
    }
  }
  this.__target = root;
  this.__adoptMap = map;
  this.__seq = 0;
  this.__rsid = id;
  this.__f &= ~DIRTY;
  try {
    this.__render(true);
  } catch (e) {
    if (e !== MISMATCH) console.error(e);
    if (F_SIGNALS && this.__sb) for (const p of this.__sb) unbind(p, this);
    this.__root = this.__host = this.__hostT = null;
    if (F_LIGHT && !shadow) {
      for (const n of logical) n.__lp = undefined;
      this.__slotted = this.__slotParts = undefined;
    }
    return false;
  } finally {
    this.__adoptMap = null;
  }
  unmark(map, logical);
  this.removeAttribute('r:e');
  if (this.hasAttribute('r:s')) {
    this.__rss = true;
    this.removeAttribute('r:s');
  }
  this.__f |= HAS_LOADED;
  return true;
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
  if (F_RESUME && pending.size) ensureDefined(el.localName); // a held-back tag: define it, which upgrades the element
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
    for (const name of reflected) if (el.__v.get(name) != null) reflect(el, name, el.__v.get(name));
  };
  for (const [name, [flags, attr]] of Object.entries(meta.members)) {
    if (flags & PROP && attr) meta.attrs[attr] = name;
    const reflects = !!(flags & PROP && attr && (flags & REFLECT || meta.serializers[name]));
    if (reflects) reflected.push(name);
    const watchers = meta.watchers[name];
    Object.defineProperty(proto, name, {
      configurable: true,
      enumerable: true,
      get() {
        if (F_RESUME && this.__ps !== undefined) loadState.call(this);
        return this.__v.get(name);
      },
      set(value) {
        if (flags & PROP) value = parseProp(value, flags);
        // In the constructor (defaults) and before the first connect: only stored.
        if (!(this.__f & CONNECTED_ONCE)) {
          this.__v.set(name, value);
          return;
        }
        if (F_RESUME && this.__ps !== undefined) loadState.call(this);
        const old = this.__v.get(name);
        if (old === value || (Number.isNaN(old) && Number.isNaN(value))) return;
        if (F_RESUME && this.__lazy) resumeEl.call(this); // it renders what the server did, then this change
        this.__v.set(name, value);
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
  if (register && !existing && !(F_RESUME && deferDefine(Cstr, meta.tag, meta))) customElements.define(meta.tag, Cstr);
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
    if (F_RESUME && !SERVER) wakeAncestors(el, name);
    const ev = new CustomEvent(name, { bubbles: !!(flags & 4), composed: !!(flags & 2), cancelable: !!(flags & 1), detail });
    if (el.__eq && el.__eq.hold !== false) el.__eq.push(ev);
    else el.dispatchEvent(ev);
    return ev;
  },
});
