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
// Fine-grained internal build-scan capabilities (all on unless folded out by `runtime-features.js`).
const F_SCOPED = F_LIGHT && (typeof __RS_OPT_SCOPED__ === 'undefined' || !!__RS_OPT_SCOPED__);
const O_PAGE = F_HYDRATE && (typeof __RS_OPT_PAGE__ === 'undefined' || !!__RS_OPT_PAGE__);
const O_ATTR = typeof __RS_OPT_ATTR__ === 'undefined' || !!__RS_OPT_ATTR__;
const O_EVENT = typeof __RS_OPT_EVENT__ === 'undefined' || !!__RS_OPT_EVENT__;
const O_CLS = typeof __RS_OPT_CLS__ === 'undefined' || !!__RS_OPT_CLS__;
const O_STYLE = typeof __RS_OPT_STYLE__ === 'undefined' || !!__RS_OPT_STYLE__;
const O_REF = typeof __RS_OPT_REF__ === 'undefined' || !!__RS_OPT_REF__;
const O_TEXT = typeof __RS_OPT_TEXT__ === 'undefined' || !!__RS_OPT_TEXT__;
const O_SVG = typeof __RS_OPT_SVG__ === 'undefined' || !!__RS_OPT_SVG__;
const O_HOST = typeof __RS_OPT_HOST__ === 'undefined' || !!__RS_OPT_HOST__;
const O_MODE = typeof __RS_OPT_MODE__ === 'undefined' || !!__RS_OPT_MODE__;
const O_REFLECT = typeof __RS_OPT_REFLECT__ === 'undefined' || !!__RS_OPT_REFLECT__;
const O_LISTEN = typeof __RS_OPT_LISTEN__ === 'undefined' || !!__RS_OPT_LISTEN__;
const O_WATCH = typeof __RS_OPT_WATCH__ === 'undefined' || !!__RS_OPT_WATCH__;
const O_HOOKS = typeof __RS_OPT_HOOKS__ === 'undefined' || !!__RS_OPT_HOOKS__;
const O_EXTEND = typeof __RS_OPT_EXTEND__ === 'undefined' || !!__RS_OPT_EXTEND__;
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
const isArr = Array.isArray;
const defProp = Object.defineProperty;
const hasOwn = Object.hasOwn;
const mkText = (s = '') => document.createTextNode(s);
const mkCmt = () => document.createComment('');
const err = (e) => console.error(e);

/**
 * A compiled template. `html` marks each element with dynamic parts with an `rs` attribute and
 * each child hole with an `<!--rs-->` comment; `parts` is `[mark index, type, name?]` per value.
 * `host` lists the parts bound to the host element (`<Host>` attributes), which come first in
 * the values.
 */
export const template = (html, parts = [], svg = false, host = null) => {
  const t = { h: html, p: parts, g: svg, H: host, e: null };
  if (F_RESUME && !SERVER) made.push(t);
  return t;
};
// Templates made so far: once a server-rendered component waits to resume, the browser's idle time prepares them, so the
// click that wakes one does not parse its templates (`warm`).
const made = [];
let warming = false;
const warm = () => {
  if (warming) return;
  warming = true;
  const idle = globalThis.requestIdleCallback || ((f) => setTimeout(() => f({ timeRemaining: () => 8 }), 50));
  const step = (d) => {
    while (made.length && d.timeRemaining() > 1) {
      const t = made.pop();
      if (!t.e) prepare(t, true);
    }
    if (made.length) idle(step);
  };
  idle(step);
};

/** A template and the values of its parts: what compiled JSX evaluates to. */
export const t = (tmpl, v, k) => ({ $t: tmpl, v, k });

// A template prepared in idle time (`warm`) loads the tags it writes when it is first used, not then.
const ready = (t) => {
  if (!t.e) prepare(t);
  else if (F_RESUME && t.q) (t.q = 0), used(t);
};
const used = (tmpl) => {
  globalThis.$rsLazy?.(tmpl.h); // a `lazy` build (lazy-client.js): loads the tags this template writes that are not there yet
  if (F_RESUME && (!F_LAZYH || H)) H.prepare(tmpl.h); // defines the held-back tags it writes
};
const prepare = (tmpl, quiet) => {
  if (F_RESUME && quiet) tmpl.q = 1;
  else used(tmpl);
  const te = document.createElement('template');
  te.innerHTML = O_SVG && tmpl.g ? `<svg>${tmpl.h}</svg>` : tmpl.h;
  let content = te.content;
  if (O_SVG && tmpl.g) {
    const svg = content.firstChild;
    content = document.createDocumentFragment();
    while (svg.firstChild) content.appendChild(svg.firstChild);
  }
  // Walk the template once to strip `rs` marks and record compact navigation ops
  // (`0` = firstChild, `>0` = N nextSiblings, `-1` = mark, `-2` = parentNode) so clones skip TreeWalker.
  const ops = [];
  let hasSvg = O_SVG && tmpl.g;
  const walk = (parent) => {
    let any = false, skip = 0, entered = false;
    for (let n = parent.firstChild; n; n = n.nextSibling) {
      const nt = n.nodeType;
      const isMark = nt === 8 ? n.data === MARK : nt === 1 && n.hasAttribute(MARK);
      if (isMark && nt === 1) {
        n.removeAttribute(MARK);
        if (O_SVG && !hasSvg && n.namespaceURI === SVG_NS) hasSvg = true;
      }
      // A build that neither hydrates nor renders on a server: a hole that is its element's only child becomes an empty text node here (see below).
      if (!F_HYDRATE && !F_SERVER && isMark && nt === 8 && parent.nodeType === 1 && n === parent.firstChild && !n.nextSibling) parent.replaceChild((n = mkText()), parent.firstChild);
      const len = ops.length;
      if (isMark || (nt === 1 && n.firstChild)) {
        if (!entered) {
          ops.push(0);
          if (skip) ops.push(skip);
        } else ops.push(skip + 1);
        if (isMark) ops.push(-1);
        const sub = nt === 1 && n.firstChild ? walk(n) : false;
        if (isMark || sub) {
          if (sub) ops.push(-2);
          any = entered = true;
          skip = 0;
        } else {
          ops.length = len;
          skip++;
        }
      } else skip++;
    }
    return any;
  };
  walk(content);
  while (ops.length && ops[ops.length - 1] === -2) ops.pop();
  const first = content.firstChild;
  tmpl.e = content;
  tmpl.s = first && !first.nextSibling && first.nodeType === 1 ? first : null;
  tmpl.o = ops;
  // Whether a clone needs an empty text node first to start its range: when it could start with a hole (or a slot), whose content goes before it.
  tmpl.z = !first || first.nodeType === 8 || first.localName === 'slot';
  if (O_SVG) tmpl.S = hasSvg;
  // Nothing in it can be a custom element: a clone stays in the template's inert document until it is placed (cheaper than
  // importing it, which makes each node in the page's document; importing is kept where it constructs components in order).
  if (!SERVER && !/<[a-zA-Z][^\s>/]*-| is=/.test(tmpl.h)) tmpl.d = 1;
  // What a client clones: a hole that is its element's only child starts as an empty text node there instead of its comment,
  // so text lands with one write and no node is created (`NodePart`). Hydration and the server keep the comments, so
  // a build with either clones a copy (one with neither changed the content in `walk`).
  if (!SERVER && (F_HYDRATE || F_SERVER)) {
    let marks = null, c = null, cm = null;
    for (const [k, type] of tmpl.p) {
      if (type !== 0) continue;
      marks ||= pick(content, ops);
      const n = marks[k];
      if (n.nodeType !== 8 || n.parentNode.nodeType !== 1 || n.parentNode.childNodes.length !== 1) continue;
      if (c === null) cm = pick((c = content.cloneNode(true)), ops);
      cm[k].parentNode.replaceChild(mkText(), cm[k]);
    }
    if (c !== null) {
      const f = c.firstChild;
      tmpl.c = c;
      tmpl.cs = f && !f.nextSibling && f.nodeType === 1 ? f : null;
    }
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

const claimServer = (host, make) => {
  const n = make();
  if (SERVER && host) {
    (n.__rsn ||= []).push(host.__seq++);
    n.__rsh = host;
  }
  return n;
};
const claim = (host, shape, make) => (F_HYDRATE && host && host.__adoptMap ? H.claim(host, shape) : SERVER ? claimServer(host, make) : make());

const instantiate = (orig, host, trackTop) => {
  const tmpl = F_SCOPED ? rescope(orig, host) : orig;
  ready(tmpl);
  if (F_HYDRATE && host && host.__adoptMap) {
    const inst = H.adopt(tmpl, host);
    inst.h = host;
    inst.t = orig;
    return inst;
  }
  const inst = cloneInstance(tmpl, host, trackTop);
  inst.h = host;
  inst.t = orig;
  if (SERVER && host) {
    for (const n of inst.o) if (n !== inst.a) claimServer(host, () => n);
    for (const p of inst.m) claimServer(host, () => p);
    // A template with something the client must run (an event, a ref, a spread, a slot): a
    // list holding one can't be kept as the server left it (see `setList`).
    if ((tmpl.l ??= tmpl.p.some(([, type]) => type === 2 || (type >= 5 && type !== 8)))) host.__live = (host.__live | 0) + 1;
  }
  inst.m = null;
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
  const own = (tmpl.$o ??= / class="(?:[^"]* )?sc-/.test(tmpl.h));
  // (A scoped component with no styles has no scope class on its own elements either.)
  if (own ? sc === old : !host.constructor.__meta.style) return tmpl;
  return ((tmpl.$m ||= {})[sc] ||= {
    ...tmpl,
    e: null,
    h: own
      ? tmpl.h.replace(/ class="([^"]*)"/g, (_, c) => ` class="${c.split(' ').map((k) => (k === old ? sc : k === `${old}-s` ? `${sc}-s` : k)).join(' ')}"`)
      : stamp(tmpl.h, sc),
  });
};

/** The marked nodes of a template's content (or a clone of it), in order, by replaying `ops` via firstChild/nextSibling. */
const pick = (root, ops, i = 0) => {
  const marked = [];
  let cur = root;
  for (; i < ops.length; i++) {
    let o = ops[i];
    if (o === -1) marked.push(cur);
    else if (o === -2) cur = cur.parentNode;
    else if (o === 0) cur = cur.firstChild;
    else while (o--) cur = cur.nextSibling;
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
  const own = !SERVER && tmpl.c !== undefined;
  const single = !SERVER && !(F_LIGHT && trackTop) && (own ? tmpl.cs : tmpl.s);
  const src = single || (own ? tmpl.c : tmpl.e);
  const frag = !SERVER && tmpl.d ? src.cloneNode(true) : document.importNode(src, true);
  const marked = pick(frag, tmpl.o, single ? 1 : 0);
  const hasSvg = O_SVG && tmpl.S;
  const ps = tmpl.p;
  const n = ps.length;
  const parts = new Array(n);
  for (let i = 0; i < n; i++) {
    const p = ps[i], node = marked[p[0]];
    parts[i] = makePart(p[1], node, p[2], O_SVG && hasSvg && node.namespaceURI === SVG_NS, host);
  }
  if (single) return { t: tmpl, f: frag, p: parts, a: frag, b: frag, o: null, P: null, m: marked, h: host };
  // An empty text node first, so the instance is a contiguous range from `start` to `end`
  // (a hole at either edge inserts its content inside it). A clone that starts with plain content starts there.
  let start = frag.firstChild;
  if (SERVER || (F_LIGHT && trackTop) || tmpl.z) frag.insertBefore((start = mkText()), frag.firstChild);
  // The top-level nodes and holes, for when a slotting host scatters them (see `place`), or when the server claims them.
  const top = (F_LIGHT && trackTop) || (SERVER && host) ? Array.from(frag.childNodes) : null;
  let topParts = null;
  if (F_LIGHT && trackTop) {
    for (const p of parts) if ((p instanceof NodePart || p instanceof SlotPart) && p.m.parentNode === frag) (topParts ||= new Map()).set(p.m, p);
  }
  return { t: tmpl, f: frag, p: parts, a: start, b: frag.lastChild, o: top, P: topParts, m: marked, h: host };
};

const setPart = (p, v, host) => {
  if (F_SIGNALS && (p.$s !== undefined || (v !== null && typeof v === 'object' && v.$t === undefined && !isArr(v) && isSignal(v)))) bind(p, v, host);
  else p.set(v);
};

const update = (inst, values, offset = 0) => {
  const parts = inst.p;
  for (let i = 0; i < parts.length; i++) {
    if (F_SIGNALS) setPart(parts[i], values[i + offset], inst.h);
    else parts[i].set(values[i + offset]);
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
  if (t !== null && p.t && !(F_HYDRATE && p.defer) && (p instanceof NodePart || (O_TEXT && p instanceof TextPart))) {
    if (p instanceof NodePart) {
      if (p.v !== v) (p.v = v), (p.t.data = t);
    } else if (p.s !== t) (p.s = t), (p.t.data = t);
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
  if (v !== null && typeof v === 'object' && v.$t === undefined && !isArr(v) && isSignal(v)) {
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
  if (p.i) for (const q of p.i.p) unbindAll(q, p.i.h);
  else if (p.l) for (const e of p.l) unbindAll(e.p, host);
  else if (p.K) unbindAll(p.K, host);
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
const place = (node, ref) => (F_LIGHT && ref.__lp !== undefined ? ref.__lp.__adopt(node, ref) : ins(ref.parentNode, node, ref));
const drop = F_LIGHT
  ? (n) => {
      detach(n);
      const lp = n.__lp;
      if (lp !== undefined) {
        lp.__slotted.delete(n);
        if (n.__slot) n.__slot.remove(n);
        n.__slot = null;
      }
    }
  : detach;
const instNodes = (inst, out) => {
  for (const n of inst.o) {
    const p = inst.P && inst.P.get(n);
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
  if (p.i) instNodes(p.i, out);
  else if (p.t) out.push(p.t);
  else if (p.n) out.push(p.n);
  else if (F_VNODE && p.e) out.push(p.e);
  else if (p.l) for (const e of p.l) entryNodes(e, out);
  return out;
};
const entryNodes = (e, out) => {
  out.push(e.s);
  if (e.p instanceof RowPart) return out;
  partNodes(e.p, out);
  out.push(e.p.m);
  return out;
};
const removeEntry = (e) => {
  if (F_SIGNALS && e.p.h?.__sb?.size) unbindAll(e.p, e.p.h);
  if (F_LIGHT && e.s.__lp !== undefined) for (const n of entryNodes(e, [])) drop(n);
  else removeRange(e.s, e.p.m);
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
  throw new Error(`stencilrs: ${what} not in build`);
};
const makePart = (type, node, name, svg, host) => {
  switch (type) {
    case 0: return new NodePart(node, host);
    case 1: if (O_ATTR) {
      const p = new AttrPart(node, name, svg);
      if (SERVER) p.h = host;
      return p;
    } break;
    case 2: if (O_EVENT) {
      const p = new EventPart(node, name);
      if (SERVER && host) {
        (host.__evs ||= new Set()).add(p.t);
        (node.__rse ||= new Set()).add(p.t);
        node.__rseh = host;
      }
      return p;
    } break;
    case 3: if (O_CLS) return new ClassPart(node); break;
    case 4: if (O_STYLE) return new StylePart(node); break;
    case 5: if (O_REF) return new RefPart(node); break;
    case 6: return F_VNODE ? new SpreadPart(node, svg) : off('spread');
    case 7: return F_LIGHT ? new SlotPart(node, name, host) : off('slot');
    case 8: if (O_TEXT) return new TextPart(node, host); break;
  }
  throw new Error(`stencilrs: part ${type}`);
};

const keyOf = (item) => (item != null && item.k != null ? item.k : undefined);

const isText = (v) => typeof v === 'string' || typeof v === 'number';
/** The entry of `item` as a row (see `RowPart`), its root not yet placed; `null` when the item is neither text nor one template with one root. */
const rowEntry = (host, item) => {
  if (isText(item)) {
    const e = { k: undefined, s: mkText(item), p: null };
    e.p = new RowPart(null, host, item, e);
    return e;
  }
  if (item === null || typeof item !== 'object' || item.$t === undefined) return null;
  const tm = F_SCOPED ? rescope(item.$t, host) : item.$t;
  ready(tm);
  if (!(tm.c !== undefined ? tm.cs : tm.s)) return null;
  const inst = instantiate(item.$t, host, false);
  update(inst, item.v, 0);
  const e = { k: keyOf(item), s: inst.a, p: null };
  e.p = new RowPart(inst, host, item, e);
  return e;
};
/**
 * The entry of a new item, placed before `ref`; its item is set. In a list a light-DOM host may relocate (`rows` 2), an element
 * for a named slot is no row: it leaves for that slot, and what comes before it in the list needs a neighbour that stays.
 */
const addEntry = (host, item, ref, rows) => {
  const row = rowEntry(host, item);
  if (row !== null && (!F_LIGHT || rows === 1 || !slotName(row.s))) return place(row.s, ref), row;
  const p = new NodePart(mkCmt(), host);
  const e = { k: keyOf(item), s: mkText(), p };
  place(e.s, ref);
  place(p.m, ref);
  if (F_LIGHT && row !== null) {
    p.v = item;
    (p.i = row.p.i).o = [row.s];
    place(row.s, p.m);
  } else p.set(item);
  return e;
};

const mountEntries = (host, items, lo, hi, next, anchor, parent, adopt, rows) => {
  if (F_HYDRATE && adopt) return H.mount(host, items, lo, hi, next);
  if (rows === 1 || !(F_LIGHT || F_HYDRATE || F_SERVER)) {
    const df = document.createDocumentFragment();
    if (F_LIGHT && parent && parent.nodeType === 1 && !parent.localName.includes('-')) df.__flat = true;
    const inSvg = F_VNODE && parent && parent.namespaceURI === SVG_NS;
    for (let i = lo; i <= hi; i++) {
      const item = items[i];
      if (!inSvg) {
        const e = rowEntry(host, item);
        if (e !== null) {
          // Straight into the parent (a fragment in between costs a second insertion of every row); what the fragment holds goes first.
          if (df.firstChild !== null) ins(parent, df, anchor);
          ins(parent, e.s, anchor);
          next[i] = e;
          continue;
        }
      }
      const s = mkText();
      const m = mkCmt();
      const p = new NodePart(m, host);
      df.appendChild(s);
      df.appendChild(m);
      if (!inSvg) p.set(item);
      next[i] = { k: keyOf(item), s, p };
    }
    ins(parent, df, anchor);
    if (inSvg) for (let i = lo; i <= hi; i++) next[i].p.set(items[i]);
    return;
  }
  if (!SERVER) {
    for (let i = lo; i <= hi; i++) next[i] = addEntry(host, items[i], anchor, rows);
    return;
  }
  let ref = anchor;
  for (let i = lo; i <= hi; i++) {
    const s = claimServer(host, mkText);
    next[i] = { k: keyOf(items[i]), s, p: new NodePart(claimServer(host, mkCmt), host) };
  }
  for (let i = hi; i >= lo; i--) {
    const e = next[i];
    place(e.s, ref);
    place(e.p.m, ref);
    e.p.set(items[i]);
    ref = e.s;
  }
};

/** Items are matched by `key` when they have one, by position otherwise. */
const setList = (part, items) => {
  const host = part.h;
  const newLen = items.length;
  const old = part.l;
  const oldLen = old ? old.length : 0;
  const parent = part.m.parentNode;
  const slotted = F_LIGHT && part.m.__lp !== undefined;
  // When the list is all its parent holds, one native call empties it.
  const wipe = () => {
    if (SERVER || oldLen < 2 || slotted || parent === null || parent.firstChild !== old[0].s || parent.lastChild !== part.m || (F_LIGHT && parent.nodeType === 1 && parent.localName.includes('-'))) return false;
    if (F_SIGNALS && host?.__sb?.size) for (let j = 0; j < oldLen; j++) unbindAll(old[j].p, host);
    parent.textContent = '';
    ins(parent, part.m, null);
    return true;
  };
  if (newLen === 0) {
    if (!wipe()) for (let j = 0; j < oldLen; j++) removeEntry(old[j]);
    part.l = [];
    return;
  }
  const adopt = F_HYDRATE && !!(host && host.__adoptMap);
  // Whether the list can hold rows: a client render that is not hydrating (2: one a light-DOM host may relocate, see `addEntry`).
  const rows = SERVER || (F_HYDRATE && adopt) ? 0 : F_LIGHT && (slotted || needsTop(part.m, host)) ? 2 : 1;
  // Fast path (a): initial mount (`oldLen === 0`).
  if (oldLen === 0) {
    const a = SERVER && host ? host.__seq : 0;
    const live = SERVER && host ? host.__live | 0 : 0;
    const next = new Array(newLen);
    mountEntries(host, items, 0, newLen - 1, next, part.m, parent, adopt, rows);
    part.l = next;
    // On the server: the claims a first render of this list took, when nothing in it has to run
    // on the client. The serializer writes them on the marker, so a client can skip the list.
    if (SERVER && host && (host.__live | 0) === live) {
      part.m.__rsr = [a, host.__seq - 1];
      next[0].s.__rsdOf = part.m;
    }
    return;
  }
  // Fast path (b): common prefix & suffix trim, updating matched entries in-place in one pass.
  let head = 0;
  let oldEnd = oldLen - 1;
  let newEnd = newLen - 1;
  for (;;) {
    while (head < oldLen && head < newLen && old[head].k === keyOf(items[head])) {
      old[head].p.set(items[head]);
      head++;
    }
    if (head === oldLen && head === newLen) return;
    while (oldEnd >= head && newEnd >= head) {
      const ek = old[oldEnd].k;
      const ik = keyOf(items[newEnd]);
      if (ek === undefined ? (ik === undefined && oldEnd === newEnd) : ek === ik) {
        old[oldEnd].p.set(items[newEnd]);
        oldEnd--;
        newEnd--;
      } else break;
    }
    // The first and last left traded places (a swap): move those two, then trim again.
    if (head < oldEnd && head < newEnd && !slotted) {
      const a = old[head], b = old[oldEnd];
      if (a.k !== undefined && a.k === keyOf(items[newEnd]) && b.k === keyOf(items[head])) {
        const after = b.p.m.nextSibling;
        moveRange(b.s, b.p.m, parent, a.s);
        moveRange(a.s, a.p.m, parent, after);
        old[head] = b;
        old[oldEnd] = a;
        continue;
      }
    }
    break;
  }
  // Pure deletion (tail, middle, or head: no new entries, no moves).
  if (head > newEnd) {
    for (let j = head; j <= oldEnd; j++) removeEntry(old[j]);
    old.splice(head, oldEnd - head + 1);
    return;
  }
  const next = new Array(newLen);
  for (let i = 0; i < head; i++) next[i] = old[i];
  const shift = oldLen - newLen;
  for (let i = newEnd + 1; i < newLen; i++) next[i] = old[i + shift];
  const anchor = oldEnd + 1 < oldLen ? old[oldEnd + 1].s : part.m;
  // Pure insertion (append, prepend, or middle insert: no removals, no moves).
  if (head > oldEnd) {
    mountEntries(host, items, head, newEnd, next, anchor, parent, adopt, rows);
    part.l = next;
    return;
  }
  // General middle reconciliation (only over `head..oldEnd` vs `head..newEnd`).
  const midOldLen = oldEnd - head + 1;
  const midNewLen = newEnd - head + 1;
  let byKey = null;
  for (let j = head; j <= oldEnd; j++) if (old[j].k !== undefined) (byKey ||= new Map()).set(old[j].k, j);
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
      // A new entry: made when it is placed (a row, when the list can hold rows).
      next[i] = rows || !(F_HYDRATE || F_SERVER) ? null : { k, s: claim(host, 3, mkText), p: new NodePart(claim(host, 8, mkCmt), host) };
      from[m] = -1;
    }
  }
  // None kept, of a list that is all its parent holds: emptied at once.
  if (!(maxFrom < 0 && midOldLen === oldLen && !adopt && wipe())) for (let j = 0; j < midOldLen; j++) if (!used[j]) removeEntry(old[head + j]);
  // Fast path (c): skip `lis()` when kept entries are already monotonically increasing.
  const keep = moved ? lis(from) : null;
  let ref = anchor;
  for (let m = midNewLen - 1; m >= 0; m--) {
    const i = head + m;
    const e = next[i];
    if (e === null) {
      ref = (next[i] = addEntry(host, items[i], ref, rows)).s;
      continue;
    }
    if (from[m] === -1) {
      if (!adopt) {
        place(e.s, ref);
        place(e.p.m, ref);
      }
    } else if (keep !== null && !keep[m]) {
      if (F_LIGHT && e.s.__lp !== undefined) for (const n of entryNodes(e, [])) place(n, ref);
      else moveRange(e.s, e.p.m, parent, ref);
    }
    e.p.set(items[i]);
    ref = e.s;
  }
  part.l = next;
};

/** A child hole: text, a template, a node, a list of those, or nothing. Content sits before the marker. */
class NodePart {
  constructor(marker, host) {
    this.m = marker;
    this.h = host;
    this.v = undefined;
    this.i = this.t = this.n = this.l = null;
    if (F_VNODE) this.e = null;
    if (F_HYDRATE) this.defer = null;
    // A hole cloned as an empty text node (see `prepare`): the node shows text, and is its marker until something else goes there.
    if (marker.nodeType === 3) {
      this.t = marker;
      this.v = '';
    }
  }
  c() {
    // (No parent: an `innerHTML` on the element took the text out.)
    if (this.t !== null && this.m === this.t && this.t.parentNode) ins(this.t.parentNode, (this.m = mkCmt()), this.t.nextSibling);
    if (F_HYDRATE && this.defer) H.undefer(this);
    if (F_SIGNALS && this.h?.__sb?.size) unbindIn(this, this.h);
    if (this.i) {
      if (F_LIGHT && this.i.a.__lp !== undefined) for (const n of instNodes(this.i, [])) drop(n);
      else removeRange(this.i.a, this.i.b);
      this.i = null;
    } else if (this.t) {
      drop(this.t);
      this.t = null;
    } else if (this.n) {
      drop(this.n);
      this.n = null;
    } else if (this.l) {
      for (const e of this.l) removeEntry(e);
      this.l = null;
    } else if (F_VNODE && this.e) {
      drop(this.e);
      this.e = null;
    }
  }
  set(v, off = 0) {
    if (this.t && !(F_HYDRATE && this.defer) && (typeof v === 'string' || typeof v === 'number')) {
      if (v !== this.v) {
        this.v = v;
        this.t.data = typeof v === 'string' ? v : String(v);
      }
      return;
    }
    if (v === this.v && (v === null || typeof v !== 'object')) return;
    if (F_HYDRATE && this.defer) {
      if (H.same(v, this.defer.v)) return;
      H.undefer(this);
    }
    if (v == null || typeof v === 'boolean') {
      this.c();
    } else if (F_VNODE && v.$h === 1) {
      setH.call(this, v);
    } else if (v.$d === 1) {
      // A `<Dynamic>` of a @Page (page.js): the server wrote it between two comments and the nodes stay as they are. Nothing here renders it.
    } else if (v.$t !== undefined) {
      if (this.i && this.i.t === v.$t) {
        update(this.i, v.v, off);
      } else {
        this.c();
        const inst = instantiate(v.$t, this.h, F_LIGHT && !off && needsTop(this.m, this.h));
        update(inst, v.v, off);
        if (inst.f !== null) place(inst.f, this.m);
        this.i = inst;
      }
    } else if (isArr(v)) {
      if (F_HYDRATE && this.m.__rsd && !this.l && this.h && this.h.__adoptMap) {
        const d = this.m.__rsd;
        // Server-rendered with nothing in it to run (no events, refs or slots of this host, and
        // every component in it resumes with its own state): kept as it is until it changes.
        this.defer = { v, a: d.a, b: d.b, first: d.first };
        this.m.__rsd = undefined;
        this.h.__seq = d.b + 1;
        this.v = v;
        return;
      }
      if (!this.l) this.c();
      setList(this, v);
    } else if (v instanceof Node) {
      if (this.n !== v) {
        if (F_HYDRATE && this.h && this.h.__adoptMap) throw H.M; // a node from outside: the server's is another
        this.c();
        place(v, this.m);
        this.n = v;
      }
    } else {
      const s = typeof v === 'string' ? v : String(v);
      if (this.t) {
        if (this.t.data !== s) this.t.data = s;
      } else {
        this.c();
        const adopt = F_HYDRATE && !!(this.h && this.h.__adoptMap);
        this.t = F_HYDRATE || SERVER ? claim(this.h, 3, () => mkText(s)) : mkText(s);
        if (!adopt) place(this.t, this.m);
        else if (this.t.data !== s) this.t.data = s;
      }
    }
    this.v = v;
  }
}

/**
 * A list entry whose item is text, or a template with one root element (a keyed row): that node is the entry's whole range,
 * with no text node before it and no comment after it. It becomes a plain entry (its own boundaries, a `NodePart`) the first
 * time its item is anything else.
 */
class RowPart extends NodePart {
  constructor(inst, host, v, e) {
    super(e.s, host);
    this.i = inst;
    this.v = v;
    this.x = e;
  }
  set(v, off = 0) {
    const { i, x: e, h } = this;
    if (i === null) {
      if (isText(v)) return super.set(v);
    } else if (v !== null && typeof v === 'object' && v.$t !== undefined && i.t === v.$t) {
      update(i, v.v, off);
      this.v = v;
      return;
    }
    if (F_SIGNALS && h?.__sb?.size) unbindIn(this, h);
    const root = e.s;
    e.p = new NodePart(mkCmt(), h);
    place((e.s = mkText()), root);
    place(e.p.m, root);
    drop(root);
    e.p.set(v, off);
  }
}
/** A vnode from `h()` called directly: one element, patched in place while the tag holds. */
function setH(v) {
  if (v.tag === Fragment) {
    if (!this.l) this.c();
    setList(this, v.children);
    return;
  }
  const c = v.children;
  const text = !SERVER && c.length === 1 && isText(c[0]);
  if (!this.e || this.T !== v.tag) {
    this.c();
    const parent = this.m.parentNode;
    const svg = v.tag === 'svg' || (!!parent && parent.namespaceURI === SVG_NS && parent.localName !== 'foreignObject');
    const adopt = F_HYDRATE && !!(this.h && this.h.__adoptMap);
    if (F_RESUME && (!F_LAZYH || H)) H.ensure(v.tag);
    globalThis.$rsLazy?.(v.tag);
    const mk = () => (svg ? document.createElementNS(SVG_NS, v.tag) : document.createElement(v.tag));
    const el = F_HYDRATE || SERVER ? claim(this.h, v.tag, mk) : mk();
    // One child that is text goes straight into the element: the hole is that text node (not hydrating, where it is a list).
    const mm = () => el.appendChild(text ? mkText() : mkCmt());
    const marker = F_HYDRATE || SERVER ? claim(this.h, 8, mm) : mm();
    // Its props may hold handlers and refs, which the client must run.
    if (SERVER && this.h) this.h.__live = (this.h.__live | 0) + 1;
    this.e = el;
    this.S = null;
    this.T = v.tag;
    this.P = new SpreadPart(el, svg);
    this.K = new NodePart(marker, this.h);
    if (!adopt) place(el, this.m);
  }
  this.P.set(v.props);
  // A dynamic tag from another module has no compiled scope: it takes the host's, as a template does (`rescope`).
  const hm = this.h?.constructor.__meta;
  const sc = (F_SCOPED && (v.sc || hm?.style) ? this.h && scopeOf(this.h) : '') || v.sc;
  if (sc && this.S !== sc) {
    this.S = sc;
    if (!this.e.classList.contains(sc)) this.e.classList.add(sc);
  }
  this.K.set(text && this.K.t !== null ? c[0] : c);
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
    this.e = el;
    this.n = name;
    this.v = undefined;
    // A custom element's members are properties, whatever their name (`type`); `list` and `form` of a
    // native element are read-only or reflect differently, so they stay attributes.
    this.c = !svg && el.localName.includes('-');
    this.p = !svg && (this.c || (name !== 'list' && name !== 'type' && name !== 'form')) && name in el;
  }
  set(v) {
    if (v === this.v) return;
    this.v = v;
    const { e, n } = this;
    const complex = v != null && (typeof v === 'object' || typeof v === 'function');
    if (SERVER && complex && this.h) this.h.__live = (this.h.__live | 0) + 1;
    const tag = e.localName;
    let C;
    const prop = this.p || (this.p = this.c && (n in e || ((C = customElements.get(tag)) !== undefined && n in C.prototype)));
    if (prop || complex) {
      e[n] = v == null && typeof e[n] === 'string' ? '' : v;
      return;
    }
    if (this.c && !n.includes('-') && !(C ??= customElements.get(tag))) {
      if (v == null) delete e[n];
      else e[n] = v;
      (e.__pa ||= new Set()).add(n.toLowerCase());
      if (!this.w) {
        this.w = true;
        customElements.whenDefined(tag).then(() => {
          if (!e.constructor.__meta && n in e && e.hasAttribute(n)) {
            e.removeAttribute(n);
            e[n] = this.v;
          }
        });
      }
    }
    if (v == null || v === false) {
      if (v !== false || e.getAttribute(n) === '') e.removeAttribute(n);
    } else e.setAttribute(n, v === true ? '' : v);
  }
}

/** The text of `textarea`, `title` or `style`: `<textarea>{value}</textarea>`. */
const textOf = (v) => {
  if (v == null || typeof v === 'boolean') return null;
  if (!isArr(v)) return String(v);
  let s = null;
  for (const x of v) {
    const t = textOf(x);
    if (t !== null) s = s === null ? t : s + t;
  }
  return s;
};
/**
 * Text children of an element that holds only text (no comment marker fits in it, so this is a
 * part of the element, not a hole).
 */
class TextPart {
  constructor(el, host) {
    this.e = el;
    this.h = host;
    this.s = undefined;
    this.t = null;
  }
  set(v) {
    const s = textOf(v);
    if (s === this.s) return;
    this.s = s;
    if (s === null) {
      if (this.t) drop(this.t);
      this.t = null;
    } else if (this.t) {
      this.t.data = s;
    } else if (F_HYDRATE && this.h && this.h.__adoptMap && this.e.firstChild) {
      const first = this.e.firstChild;
      if (first.nodeType !== 3 || first.nextSibling) throw H.M;
      this.t = first;
      if (first.data !== s) first.data = s;
    } else {
      ins(this.e, (this.t = mkText(s)), null);
    }
  }
}

/** `onClick` and friends: one listener per element and event, calling the latest handler. */
class EventPart {
  constructor(el, name) {
    this.e = el;
    // Stencil: `onClick` → `click` (a known window event), `onIonChange` → `ionChange`.
    const lower = name.toLowerCase();
    this.t = name[2] === '-' ? name.slice(3) : lower in globalThis ? lower.slice(2) : name[2].toLowerCase() + name.slice(3);
    this.f = null;
    this.o = false;
    if (F_RESUME) (el.__rsev ||= {})[this.t] = this; // for replaying events the page caught early
  }
  handleEvent(e) {
    if (this.f) this.f(e);
  }
  set(fn) {
    this.f = fn;
    if (!this.o && fn) {
      this.o = true;
      this.e.addEventListener(this.t, this);
    }
  }
}

const markClasses = (map, v, gen, cl) => {
  if (v.includes(' ') || v.includes('\n') || v.includes('\t')) {
    for (const c of v.split(/\s+/)) if (c) (map[c] === undefined && cl.add(c), (map[c] = gen));
  } else if (v) (map[v] === undefined && cl.add(v), (map[v] = gen));
};

/** `class` as a string or `{ name: bool }`: adds and removes only its own classes, as Stencil does. */
class ClassPart {
  constructor(el) {
    this.e = el;
    this.c = null; // the classes it added (made on the first that is)
    this.g = 0;
    this.v = undefined;
  }
  set(v) {
    if (v === this.v && typeof v !== 'object') return;
    this.v = v;
    if (!v && this.c === null) return;
    const cl = this.e.classList;
    const cur = (this.c ||= Object.create(null));
    const gen = ++this.g;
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
    this.e = el;
    this.c = {};
    this.s = null;
  }
  set(v) {
    const style = this.e.style;
    if (typeof v === 'string') {
      if (this.s === v) return;
      this.s = v;
      style.cssText = v;
      for (const k in this.c) delete this.c[k];
      return;
    }
    this.s = null;
    const cur = this.c;
    for (const k in cur) {
      if (!v || !(k in v)) {
        k.includes('-') ? style.removeProperty(k) : (style[k] = '');
        delete cur[k];
      }
    }
    if (!v) return;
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
    this.e = el;
    this.f = null;
  }
  set(fn) {
    if (fn !== this.f && (this.f = fn)) fn(this.e);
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
    this.slotted = new Set();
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
        this.slotted.add(n);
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
      for (let x = n.nextSibling; at && x !== ref; x = x.nextSibling) if (x.nodeType !== 8 && x.nodeType !== 3) at = false;
      if (!at && !(F_HYDRATE && this.host && this.host.__adoptMap && n.parentNode === parent)) ins(parent, n, ref);
      ref = n;
    }
  }
  /** A node the host routed here after the first render. */
  add(n) {
    this.slotted.add(n);
    // Nodes taken out natively (`el.remove()`) never tell the host: sweep them out, of the host's list too, when the list has doubled.
    if (this.slotted.size > this.cap) {
      for (const x of this.slotted) {
        if (x.__slot === this && !x.parentNode) x.__slot = null, x.__lp.__slotted.delete(x);
        if (x.__slot !== this || x.parentNode !== this.m.parentNode) this.slotted.delete(x);
      }
      this.cap = Math.max(16, this.slotted.size * 2);
    }
    if (this.fallback.v != null && real(n)) this.fallback.set(null);
  }
  /** A node that left (it was dropped, or another slot took it). */
  remove(n) {
    this.slotted.delete(n);
  }
  has() {
    for (const n of this.slotted) {
      if (n.__slot !== this) this.slotted.delete(n);
      else if (real(n)) return true;
    }
    return false;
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
const cssText = (style) => (isArr(style) ? style.map(cssText).join('') : typeof style === 'function' ? style() : style) || '';
/**
 * The style an element uses and its id (`sty-id`, the sheet's key): `tag`, or `tag-mode`. A component with style modes has
 * `style: { $, ios, md }`; the element's mode comes from `setMode`'s resolver, and `$` (the mode-less style) stands in for a mode without one.
 */
const styleOf = (el, meta) => {
  const s = meta.style;
  if (!O_MODE || !s || typeof s !== 'object' || isArr(s)) return [s, meta.tag];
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
let rendered;
/**
 * `lazyHydration`: whether the page has server-rendered hosts (or the state script): decided when a tag is defined, which a module script does after the document is parsed.
 * A page without them is a client-only page and never loads the hydration chunk: that is looked up once per page, not once per tag
 * (a server-rendered host added later waits for the chunk when it connects).
 */
const serverPage = () => rendered ??= !!document.querySelector('[s-rs],script[type="rs/state"]') || (document.readyState === 'loading' ? undefined : false);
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
      if (!hasOwn(c, '__slot') || c.__slot) {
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
    if (node.__lp !== undefined && node.__lp !== this) node.__lp.__slotted.delete(node); // it moves here from another host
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
    for (const n of nodes) this.__adopt(typeof n === 'string' ? mkText(n) : n, null);
  }
  prepend(...nodes) {
    if (this.__slotParts === undefined) return super.prepend(...nodes);
    for (const n of nodes) this.__adopt(typeof n === 'string' ? mkText(n) : n, null);
  }
  removeChild(n) {
    if (this.__slotParts !== undefined && n.__lp === this) {
      drop(n);
      return n;
    }
    return super.removeChild(n);
  }
}

/** Shared microtask flush queue for dirty components (`schedEl`). */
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
      renderEl(el, false);
    }
  } finally {
    for (; i < q.length; i++) q[i].__f &= ~QUEUED;
  }
};

const sr = (el, m) => el.shadowRoot || el.attachShadow({ mode: 'open', delegatesFocus: !!m.delegatesFocus });

const startEl = (el) => {
  if (SERVER) return O_HOOKS ? loadEl(el) : mountEl(el);
  let a = el;
  while ((a = a.parentNode || a.host) && !(a instanceof Base));
  if (a && !(F_RESUME && a.__lazy) && !(a.__f & HAS_LOADED) && a.__f & CONNECTED_ONCE) {
    (a._w ||= []).push(() => soon(el));
    (a._c ||= []).push(el.__onReady);
  } else soon(el);
};
// Elements to load, in the order they connected: one microtask loads all that connected before it runs (not one each).
let starts = null;
const soon = (el) => {
  if (starts !== null) return void starts.push(el);
  starts = [el];
  queueMicrotask(loadStarts);
};
const loadStarts = () => {
  const q = starts;
  starts = null;
  for (const el of q) {
    try {
      O_HOOKS ? loadEl(el) : mountEl(el);
    } catch (e) {
      // Reported as uncaught, as when each element loaded in its own microtask; the rest still load.
      (globalThis.reportError || err)(e);
    }
  }
};

const loadEl = (el) => {
  if (O_HOOKS && el.__eq) {
    const q = el.__eq;
    el.__eq = null;
    for (const ev of q) el.dispatchEvent(ev);
  }
  let will;
  if (O_HOOKS) {
    try {
      will = el.componentWillLoad?.();
    } catch (e) {
      err(e);
    }
  }
  if (O_HOOKS && will?.then) {
    will.then(
      () => mountEl(el),
      (e) => {
        err(e);
        mountEl(el);
      },
    );
  } else mountEl(el);
};

const mountEl = (el) => {
  const meta = el.constructor.__meta;
  const ssr = F_HYDRATE && !SERVER && (!F_LAZYH || H) ? H.sid(el) : null;
  if (ssr !== null) {
    el.removeAttribute('s-rs');
    if (!H.hydrateEl(el, ssr, meta)) {
      if (F_HOT && hot) console.warn(`stencilrs: <${meta.tag}> rendered differently on the client than on the server, so it rendered again from scratch.`, el);
      H.rehydrate(el, !!meta.shadow, ssr);
    }
  }
  if (!(el.__f & HAS_LOADED)) {
    if (meta.shadow) {
      const root = sr(el, meta);
      if (meta.style) shadowStyle(root, el.constructor, styleOf(el, meta));
      el._t = root;
    } else {
      if (F_LIGHT) {
        if (meta.style) injectStyle(el.getRootNode(), el.constructor, styleOf(el, meta));
        if (F_SCOPED && meta.scoped) el.classList.add(`${scopeOf(el)}-h`);
        // Slot relocation: the host's own children wait here until a <slot> part takes them.
        if (relocates(el.constructor)) {
          el.__slotted = new Set();
          el.__slotParts = new Map();
          for (const n of Array.from(el.childNodes)) {
            n.__lp = el;
            el.__slotted.add(n);
            el.__stash(n);
          }
        }
      }
      el._t = el;
    }
    el.__f &= ~DIRTY;
    renderEl(el, true);
    el.__f |= HAS_LOADED;
    if (F_SCOPED && meta.scoped && el.__slotParts) for (const sp of el.__slotParts.values()) if (sp.m.parentNode === el) { el.classList.add(`${scopeOf(el)}-s`); break; }
  }
  if (el._w) for (const f of el._w.splice(0)) f();
  if (el.__f & DIRTY) schedEl(el);
  const kids = el._c;
  el._c = null;
  if (kids) Promise.all(kids).then(() => didLoad(el));
  else didLoad(el);
};

const didLoad = (el) => {
  el.classList.add('hydrated');
  if (O_HOOKS) {
    try {
      el.componentDidLoad?.();
    } catch (e) {
      err(e);
    }
  }
  el.__f |= READY;
  el._r?.(el);
};

const renderEl = (el, first) => {
  if (typeof el.render !== 'function') return;
  if (SERVER) el.__rc = (el.__rc | 0) + 1;
  el.__f |= RENDERING;
  try {
    if (O_HOOKS) {
      el.componentWillRender?.();
      if (!first) el.componentWillUpdate?.();
    }
    const outer = rendering;
    rendering = el;
    let out;
    try {
      out = el.render();
    } finally {
      rendering = outer;
    }
    if (!el._o) {
      const adopt = F_HYDRATE && !!el.__adoptMap;
      const marker = F_HYDRATE || SERVER ? claim(el, 8, mkCmt) : mkCmt();
      if (!adopt) ins(el._t, marker, null);
      el._o = new NodePart(marker, el);
    }
    let off = 0;
    if (O_HOST && out?.$t?.H) {
      if (el._H !== out.$t) {
        el._H = out.$t;
        el._h = out.$t.H.map(([type, name]) => makePart(type, el, name, false, el));
      }
      for (; off < el._h.length; off++) {
        if (F_SIGNALS) setPart(el._h[off], out.v[off], el);
        else el._h[off].set(out.v[off]);
      }
    }
    el._o.set(out, off);
    if (F_LIGHT && el.__late !== undefined) {
      const late = el.__late;
      el.__late = undefined;
      for (let i = 0; i < late.length; i += 2) late[i].__place(late[i + 1]);
    }
    // The children of a slot this render took out; those of a slot still there stay as they are (a host may hold thousands).
    if (F_LIGHT && el.__slotParts !== undefined) {
      for (const sp of el.__slotParts.values()) if (!el.contains(sp.m)) for (const n of el.__slotted) if (n.nodeType === 1 && slotName(n) === sp.name && !el.contains(n)) el.__stash(n);
    }
  } catch (e) {
    if (F_HYDRATE && (!F_LAZYH || H) && e === H.M) throw e;
    err(e);
  } finally {
    el.__f &= ~RENDERING;
  }
  if (O_HOOKS) {
    try {
      el.componentDidRender?.();
      if (!first) el.componentDidUpdate?.();
    } catch (e) {
      err(e);
    }
  }
};

const schedEl = (el) => {
  if (F_RESUME && el.__lazy) return H.resume(el);
  if (!(el.__f & HAS_LOADED)) {
    el.__f |= DIRTY;
    return;
  }
  if (el.__f & QUEUED) return;
  el.__f |= QUEUED;
  dirty.push(el);
  if (!flushing) {
    flushing = true;
    queueMicrotask(flush);
  }
};

/** `@Listen`'s listeners on window, document and body: off while `el` is disconnected, or the page would hold and call every element ever removed. */
const onPage = (el, how) => {
  if (el._l) for (const [on, ev, fn] of el._l) on[how](ev, fn);
};

/** What every compiled component extends. */
export class Base extends (F_LIGHT ? Light : HTMLElement) {
  constructor() {
    super();
    const meta = this.constructor.__meta;
    this.__f = 0;
    this.__v = meta ? new Array(meta.slots) : [];
    if (SERVER) this.__seq = 0;
    let early = null;
    // Members set on the element before it upgraded. No `getOwnPropertyNames` gate: `__f` and `__v` are own already.
    if (meta) {
      for (const name of meta.names) {
        if (hasOwn(this, name)) {
          (early ||= []).push([name, this[name]]);
          delete this[name];
          const low = name.toLowerCase();
          if (this.__pa?.has(low) && !(O_REFLECT && (meta.members[name][0] & REFLECT || meta.serializers[name]))) this.removeAttribute(low);
        }
      }
    }
    this._e = early;
    if (F_HOT && hot) hot.track(this);
  }
  componentOnReady() {
    if (F_RESUME && this.__lazy) H.resume(this);
    return this.__onReady;
  }
  /** Made on first use: most components on a resumed page are never asked. */
  get __onReady() {
    return (this._p ||= this.__f & READY ? Promise.resolve(this) : new Promise((r) => (this._r = r)));
  }
  connectedCallback() {
    // A static element of a @Page (`s-static`): the server's markup is what it is. Never rendered, ready as it stands.
    if (O_PAGE && !SERVER && this.hasAttribute('s-static')) {
      this.__f |= READY;
      this._r?.(this);
      return;
    }
    const meta = this.constructor.__meta;
    if (!(this.__f & CONNECTED_ONCE)) {
      const server = F_HYDRATE && !SERVER && this.hasAttribute('s-rs');
      if (F_LAZYH && server && !H) return whenHydrate(() => this.isConnected && this.connectedCallback());
      this.__f |= CONNECTED_ONCE;
      const id = server ? H.sid(this) : null;
      if (!F_HYDRATE && !SERVER && !noHydrate && this.hasAttribute('s-rs')) err('stencilrs: server-rendered page, build without hydration (runtimeFeatures)'), (noHydrate = 1);
      const wait = F_RESUME && id !== null && H.resumable(this, id);
      if (this._e) {
        for (const [k, v] of this._e) this[k] = v;
        this._e = null;
      }
      if (meta.shadow) sr(this, meta);
      if (O_REFLECT && id === null) meta.reflectAll(this);
      if (O_LISTEN) {
        for (const [ev, method, target] of meta.listeners) {
          const fn = (e) => this[method](e);
          if (target) (this._l ||= []).push([target === 'window' ? window : target === 'document' ? document : document.body, ev, fn]);
          else this.addEventListener(ev, fn);
        }
        onPage(this, 'addEventListener');
      }
      if (O_HOOKS && this.__connected) {
        if (!SERVER) this.__eq = [];
        try {
          this.__connected();
        } finally {
          if (this.__eq) this.__eq.hold = false;
        }
      }
      if (wait) {
        H.park(this, id);
        warm();
      } else startEl(this);
    } else {
      if (O_LISTEN) onPage(this, 'addEventListener');
      if (F_SIGNALS && this.__sb) for (const p of this.__sb) if (!p.$u) p.$u = follow(p);
      if (O_HOOKS) this.__connected?.();
    }
  }
  disconnectedCallback() {
    if (O_LISTEN) onPage(this, 'removeEventListener');
    if (F_SIGNALS && this.__sb) {
      for (const p of this.__sb) {
        if (p.$u) p.$u();
        p.$u = null;
      }
    }
    if (O_HOOKS) this.__disconnected?.();
  }
  attributeChangedCallback(attr, _old, value) {
    if (O_REFLECT && this.__f & REFLECTING) return;
    const meta = this.constructor.__meta;
    const name = meta.attrs[attr];
    if (name === undefined) return;
    const des = O_REFLECT && meta.deserializers[name];
    this[name] = des ? this[des[0]](value, name) : value;
  }
}
if (F_SIGNALS) {
  Base.prototype.__schedule = function () { schedEl(this); };
  Base.prototype.__rerender = function () {
    if (this.__f & (QUEUED | RENDERING) || !(this.__f & HAS_LOADED) || (F_RESUME && this.__lazy)) return schedEl(this);
    renderEl(this, false);
  };
}
if (F_HOT) {
  Base.prototype.__render = function (first) {
    if (this.__hostT === null) (this._H = null), (this.__hostT = undefined);
    renderEl(this, first);
  };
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
  if (el instanceof Base) schedEl(el);
  else el.__schedule?.();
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
  if (O_LISTEN) meta.listeners ||= [];
  meta.names = Object.keys(members);
  if (O_WATCH) meta.watchers ||= {};
  meta.attrs = {};
  const proto = Cstr.prototype;
  if (O_REFLECT) {
    meta.serializers ||= {};
    meta.deserializers ||= {};
  }
  const reflected = O_REFLECT ? [] : null;
  const needSlotOf = F_RESUME || O_EXTEND || F_HOT || F_SERVER;
  const parent = O_EXTEND ? Object.getPrototypeOf(Cstr).__meta : undefined;
  const prev = !register && F_HOT ? customElements.get(meta.tag)?.__meta : undefined;
  const slotOf = needSlotOf ? { __proto__: null, ...(parent?.slotOf ?? null), ...(prev?.slotOf ?? null) } : null;
  let nslots = O_EXTEND || F_HOT ? Math.max(parent?.slots || 0, prev?.slots || 0) : 0;
  if (F_SERVER) meta.slotList = meta.names.map((name) => (slotOf[name] ??= nslots++));
  else if (needSlotOf) for (const name of meta.names) slotOf[name] ??= nslots++;
  else nslots = meta.names.length;
  if (needSlotOf) meta.slotOf = slotOf;
  meta.slots = nslots;
  const reflect = O_REFLECT
    ? (el, attr, ser, name, value) => {
        if (ser) value = el[ser[0]](value, name);
        el.__f |= REFLECTING;
        if (value == null || value === false) el.removeAttribute(attr);
        else el.setAttribute(attr, value === true ? '' : typeof value === 'object' ? JSON.stringify(value) : value);
        el.__f &= ~REFLECTING;
      }
    : null;
  if (O_REFLECT) {
    meta.reflectAll = (el) => {
      for (const [attr, ser, name, x] of reflected) if (el.__v[x] != null) reflect(el, attr, ser, name, el.__v[x]);
    };
  }
  let idx = 0;
  for (const name of meta.names) {
    const [flags, attr] = members[name];
    const x = needSlotOf ? slotOf[name] : idx++;
    if (flags & PROP && attr) meta.attrs[attr] = name;
    const ser = O_REFLECT && meta.serializers[name];
    const reflects = O_REFLECT && !!(flags & PROP && attr && (flags & REFLECT || ser));
    if (reflects) reflected.push([attr, ser, name, x]);
    const watchers = O_WATCH && meta.watchers[name];
    defProp(proto, name, {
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
        if (O_REFLECT && reflects) reflect(this, attr, ser, name, value);
        if (this.__f & HAS_LOADED) {
          if (O_WATCH && watchers) for (const m of watchers) this[m](value, old, name);
          schedEl(this);
        } else {
          this.__f |= DIRTY; // during the first render's lifecycle: render again once loaded
        }
      },
    });
  }
  // The user's connected/disconnected callbacks run inside Base's.
  if (O_HOOKS) {
    for (const [cb, own] of [['connectedCallback', '__connected'], ['disconnectedCallback', '__disconnected']]) {
      if (hasOwn(proto, cb)) {
        defProp(proto, own, { value: proto[cb], configurable: true });
        delete proto[cb];
      }
    }
  }
  if (F_LIGHT && f & 8) defProp(Cstr, '__slot', { value: false }); // (assigning would hit the getter a base class or mixin has)
  Cstr.__meta = meta;
  Cstr.observedAttributes = Object.keys(meta.attrs);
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

// Compact internal bridge for runtime-hydrate.js (one export instead of 18 named exports when `lazyHydration: true`).
export const __H = F_HYDRATE
  ? {
      B: Base,
      N: NodePart,
      S: F_LIGHT && SlotPart,
      p: makePart,
      k: pick,
      i: ins,
      d: detach,
      u: F_SIGNALS && unbind,
      r: F_LIGHT && relocates,
      o: styleOf,
      w: shadowStyle,
      j: F_LIGHT && injectStyle,
      a: canAdopt,
      L: O_HOOKS ? loadEl : mountEl,
      R: renderEl,
      l: setList,
      K: keyOf,
    }
  : 0;
