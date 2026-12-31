// Hydration in place of server markup, and resuming it (docs/runtime.md): the half of runtime.js that only a page a server rendered needs.
// It is a chunk of its own, loaded when the page has server-rendered hosts (`whenHydrate` in runtime.js), so a client-only app never fetches it.
// A server preloads it (`<link rel="modulepreload">`: `hydrateChunk` of the renderers) so it arrives with the runtime.
import { __H } from './runtime.js';

const SVG_NS = 'http://www.w3.org/2000/svg', HAS_LOADED = 1, DIRTY = 32;

/* eslint-disable no-undef */
// The features runtime.js has (`runtimeFeatures`), as constants of a build; the whole runtime without one.
const F_HYDRATE = typeof __RS_FEAT_HYDRATE__ === 'undefined' || !!__RS_FEAT_HYDRATE__;
const F_RESUME = F_HYDRATE && (typeof __RS_FEAT_RESUME__ === 'undefined' || !!__RS_FEAT_RESUME__);
const F_LIGHT = typeof __RS_FEAT_LIGHT__ === 'undefined' || !!__RS_FEAT_LIGHT__;
const F_SIGNALS = typeof __RS_FEAT_SIGNALS__ === 'undefined' || !!__RS_FEAT_SIGNALS__;
const F_VNODE = typeof __RS_FEAT_VNODE__ === 'undefined' || !!__RS_FEAT_VNODE__;
const O_SVG = typeof __RS_OPT_SVG__ === 'undefined' || !!__RS_OPT_SVG__;
const O_LISTEN = typeof __RS_OPT_LISTEN__ === 'undefined' || !!__RS_OPT_LISTEN__;
const O_HOOKS = typeof __RS_OPT_HOOKS__ === 'undefined' || !!__RS_OPT_HOOKS__;
const O_WATCH = typeof __RS_OPT_WATCH__ === 'undefined' || !!__RS_OPT_WATCH__;
/* eslint-enable no-undef */

export const M = { mismatch: true };

/** Looks up the next server-claimed node for `host` and checks its shape, throwing `M` on disagreement. */
export const claim = (host, shape) => {
  const n = host.__adoptMap.get(host.__seq++);
  if (n === undefined || (n.nodeType === 1 ? n.localName : n.nodeType) !== shape) throw M;
  return n;
};

/** Adopts a range of list entries during hydration (reverse order matches server claim order). */
export const mount = (host, items, lo, hi, next) => {
  for (let i = lo; i <= hi; i++) {
    next[i] = { k: __H.K(items[i]), s: claim(host, 3), p: new __H.N(claim(host, 8), host) };
  }
  for (let i = hi; i >= lo; i--) next[i].p.set(items[i]);
};

/** The instance of a template over the server's nodes (the claimed ones), in place of a clone of it. */
export const adopt = (tmpl, host) => {
  if (!tmpl.M) {
    // What adopting checks server nodes against (the shape of each marked node and of the top level), and which marks sit at the top level, from the template's content.
    const shape = (n) => (n.nodeType === 1 ? n.localName : n.nodeType);
    const marked = __H.k(tmpl.e, tmpl.o);
    tmpl.M = marked.map(shape);
    tmpl.T = marked.map((n) => n.parentNode === tmpl.e);
    tmpl.K = Array.from(tmpl.e.childNodes, shape);
  }
  const top = tmpl.K.map((shape) => claim(host, shape));
  // The range's empty first node is not worth a mark: a new one goes where it was.
  const start = document.createTextNode('');
  __H.i(top[0].parentNode, start, top[0]);
  top.unshift(start);
  const marked = tmpl.M.map((shape) => claim(host, shape));
  const parts = tmpl.p.map(([m, type, name]) => __H.p(type, marked[m], name, O_SVG && tmpl.S && marked[m].namespaceURI === SVG_NS, host));
  let topParts = null;
  tmpl.p.forEach(([m], i) => {
    const p = parts[i];
    if (tmpl.T[m] && (p instanceof __H.N || (F_LIGHT && p instanceof __H.S))) (topParts ||= new Map()).set(p.m, p);
  });
  return { t: tmpl, f: null, p: parts, a: start, b: top[top.length - 1], o: top, P: topParts };
};

/** Whether two part values render the same: templates, vnodes, arrays and plain objects by content. */
export const same = (a, b) => {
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

/* Methods of NodePart that are features of their own, outside the class so that a build without them drops them. */
/** A list kept as the server rendered it, adopted only once something in it changes (see `setList`). */
export function undefer(part) {
  const d = part.defer;
  part.defer = null;
  const host = part.h;
  const map = host.__adoptMap, seq = host.__seq;
  const { map: mine, logical } = scan(null, host.__rsid, d.first, part.m);
  host.__adoptMap = mine;
  host.__seq = d.a;
  try {
    __H.l(part, d.v);
    unmark(mine, logical);
  } catch (e) {
    if (e !== M) throw e;
    // Not what the server rendered: its nodes go, and the list renders from scratch.
    for (const n of mine.values()) __H.d(n);
    part.l = null;
  } finally {
    host.__adoptMap = map;
    host.__seq = seq;
  }
}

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
 * removed, whichever host gets to it first. Another server-rendered component's element is not
 * entered unless it holds slotted content (`r:s`, or a shadow host's own children), since none of
 * this host's nodes can be inside otherwise. A component the server didn't render is like any element.
 */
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
  const visitEl = (el) => {
    const sr = sid(el);
    // No `s-rs` and never hydrated: the server didn't render it (only the client knows it), so its nodes were written around it.
    if ((sr === null || sr === id) && el.__rsid === undefined) visit(el);
    // A shadow host's own children are always someone else's.
    else if (el.hasAttribute('r:s') || el.__rss || el.shadowRoot) {
      // Another component holding slotted content: only marks with this one's id count.
      const was = mine;
      mine = false;
      visit(el);
      mine = was;
    }
  };
  /**
   * A regular list (`^t6~2005:502*500`, compactIds): the server wrote the marks of its first entry only, and its element
   * claims, starts and markers are arithmetic: entry `i` has start `a + 2i`, marker `a + 2i + 1`, and the first
   * element's claim numbers minus `q * i`, with `q` the claims each entry took (the list spans `a` to `last`, `a + 2 * len`
   * of them starts and markers). Populates `map` directly without writing/reading temporary `r:n` attributes or `^t` comments.
   * Anything that is not that shape is left as it is (returns null; the claims then do not match, and the host renders again).
   */
  const expandList = (parent, n, m, a) => {
    const len = m.e;
    const q = (m.r - a + 1) / len - 2;
    const firstEl = n.nextSibling;
    const marker = firstEl && firstEl.nextSibling;
    const base = firstEl && firstEl.nodeType === 1 && firstEl.getAttribute('r:n');
    if (!mine || !base || !marker || marker.nodeType !== 8 || marker.data.charCodeAt(0) !== 94 || !(q > 0)) return null;
    const els = new Array(len - 1);
    let cur = marker.nextSibling;
    for (let i = 0; i < len - 1; i++) {
      if (!cur || cur.nodeType !== 1) return null;
      els[i] = cur;
      cur = cur.nextSibling;
    }
    const xs = base.split(',').map(Number);
    // Entry 0: start text node (replacing `n`), first element, and its marker comment.
    const s0 = __H.i(parent, document.createTextNode(''), firstEl);
    s0.__rsMark = m;
    __H.d(n);
    read(s0, m.n, m.l);
    read(firstEl, base, firstEl.getAttribute('r:l'));
    visitEl(firstEl);
    const mm = parseMark(marker.data);
    read(marker, mm.n, mm.l);
    // Entries 1..len-1: insert start text + marker comment directly and fill `map` numerically.
    let last = marker;
    const xlen = xs.length;
    for (let i = 1; i < len; i++) {
      const e = els[i - 1];
      const next = e.nextSibling;
      map.set(a + 2 * i, __H.i(parent, document.createTextNode(''), e));
      const off = q * i;
      for (let k = 0; k < xlen; k++) map.set(xs[k] - off, e);
      visitEl(e);
      const mk = a + 2 * i + 1;
      last = __H.i(parent, document.createComment(`^${mk}`), next);
      map.set(mk, last);
    }
    return last;
  };
  const visit = (parent, from, until) => {
    for (let n = from || parent.firstChild; n && n !== until; n = n.nextSibling) {
      if (n.nodeType === 1) {
        const ids = n.getAttribute('r:n');
        const l = n.getAttribute('r:l');
        if (ids !== null || l !== null) read(n, ids, l);
        visitEl(n);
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
        if (m.e && m.r !== null) {
          const a = own(m.n);
          if (a !== null) {
            const last = expandList(parent, n, m, a);
            if (last) {
              n = last;
              continue;
            }
          }
        }
        if (m.t) {
          let text = n.nextSibling;
          if (!text || text.nodeType !== 3 || text.__rsMark !== undefined) text = __H.i(parent, document.createTextNode(''), n.nextSibling);
          text.__rsMark = m;
          __H.d(n);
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
export const sid = (el) => {
  const v = el.__sid ?? el.getAttribute('s-rs');
  if (v !== '') return v;
  sidWalk(document);
  return el.__sid ?? null;
};

/** After hydration: the host's own marks go. */
const unmark = (map, logical) => {
  for (const n of map.values()) {
    if (n.nodeType !== 1) continue;
    if (n.hasAttribute('r:n')) n.removeAttribute('r:n');
    if (n.hasAttribute('r:e')) n.removeAttribute('r:e');
  }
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
export const rehydrate = (host, shadow, id) => {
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
let stateEl, pageState, stateIsArray, stateHasX;
const hasState = () => {
  if (stateEl === undefined) {
    stateEl = document.querySelector('script[type="rs/state"]');
    if (stateEl) {
      stateIsArray = stateEl.textContent.charCodeAt(0) === 91;
      stateHasX = stateEl.hasAttribute('x');
      for (const type of (stateEl.getAttribute('e') || '').split(',')) if (type) waitTypes.add(type);
    }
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
      if (p && p.f) p.f(e);
    }
  }
};
const stateOf = (id, explicit) => {
  if (pageState === undefined) pageState = stateEl ? JSON.parse(stateEl.textContent) : null;
  // A page of bare ids (an array) with parts rendered apart (`@Page`'s dynamic parts): their hosts have explicit ids, and their state is the
  // appendix, the last element (the script says so with `x`).
  if (explicit && Array.isArray(pageState)) return pageState[pageState.length - 1][id];
  return pageState && pageState[id];
};
const canWait = new WeakMap();
const classCanWait = (Cstr) => {
  let ok = canWait.get(Cstr);
  if (ok === undefined) {
    const p = Cstr.prototype;
    const meta = Cstr.__meta;
    ok = !(O_HOOKS && (p.componentWillLoad || p.componentDidLoad || p.__connected)) && !(F_SIGNALS && p[SIGNALS]) && !(O_LISTEN && meta.listeners.some(([, , target]) => target));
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
      // Bare: the nearest server-rendered component around the element (the one whose render wrote it). A component the
      // server didn't render, such as one the element is slotted into, wrote none of its handlers.
      for (let k = j + 1; k < path.length; k++) {
        const p = path[k];
        if (p.nodeType === 1 && p.hasAttribute('s-rs')) {
          host = p.__lazy ? p : undefined;
          break;
        }
      }
    }
    if (host) (up ||= []).push(host);
  }
  if (up) for (let i = up.length - 1; i >= 0; i--) resumeEl(up[i]);
};
const onWake = (e) => {
  if (!waiting.size && !pending.size) return;
  wakeFor(e.type, e.composedPath());
};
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
    undelegate();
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
  if (O_LISTEN) for (const [, m] of meta.listeners) own.add(m);
  if (O_WATCH) for (const k in meta.watchers) for (const m of meta.watchers[k]) own.add(m);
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
    ensureDefined(n.localName);
    // Not a selector of the tags held back: every element the page adds would be compared with each of them.
    if (n.firstElementChild) for (const el of n.querySelectorAll(':not(:defined)')) ensureDefined(el.localName);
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
      for (const r of records) {
        if (!pending.size) return;
        wokenBy(r.addedNodes);
      }
    });
    observer.observe(document, { childList: true, subtree: true });
  };
  // Not while the parser is still adding the server's own instances (they are not new).
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
  else start();
};
/** True when the tag was held back: see above. */
const deferDefine = (Cstr, tag, meta) => {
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
// A primary-button press comes before its click: what that click would wake is woken now, so the click only runs the handler. Nothing is replayed, and a press
// that ends in no click (a drag, a scroll, a long press) has only woken early. A keyboard click has no press; it wakes by itself.
const onPress = (e) => {
  if (e.button === 0 && e.isPrimary && (waiting.size || pending.size)) wakeFor('click', e.composedPath());
};
const delegate = () => {
  if (delegating) return;
  delegating = true;
  for (const type of waitTypes) document.addEventListener(type, onWake, { capture: true, passive: true });
  if (waitTypes.has('click')) document.addEventListener('pointerdown', onPress, { capture: true, passive: true });
};
const undelegate = () => {
  if (!delegating || waiting.size || pending.size) return;
  delegating = false;
  for (const type of waitTypes) document.removeEventListener(type, onWake, true);
  document.removeEventListener('pointerdown', onPress, true);
};
/** Wakes the waiting components with a handler for an event `el` is about to dispatch. */
const wakeAncestors = (el, type) => {
  if (!waiting.size) return;
  const path = [];
  for (let n = el; n; n = n.parentNode || n.host) path.push(n);
  wakeFor(type, path);
};

/** Whether a server-rendered host that is connecting waits for something to need it (and has its state ready or on the way); see Resuming. */
const canResume = (el, id) => {
  // A page's ids are all bare (its state is an array) or all written out (an object). A host of the other kind (a fragment
  // rendered on its own and stitched in) would read another host's state by its number, so it takes none: it hydrates over its
  // markup and renders again if that does not match.
  // The one mixed case is a page of bare ids (an array) that has an appendix for the hosts of its dynamic parts, whose ids are written out.
  if (!hasState()) return false;
  if ((el.__sid !== undefined) !== stateIsArray && !(stateIsArray && stateHasX)) return false;
  const wait = !el.hasAttribute('s-rh') && classCanWait(el.constructor);
  el.__ps = id;
  if (!wait) loadStateOf(el);
  return wait;
};
/** The host waits: it is woken by an event, a change, `componentOnReady` or `forceUpdate`. */
const parkEl = (el, id) => {
  el.__lazy = true;
  waiting.set(id, el);
  delegate();
};

/** The server's state for this component (see Resuming), taken when first needed. */
function loadStateOf(el) {
  const id = el.__ps;
  el.__ps = undefined;
  const s = stateOf(id, el.__sid === undefined);
  if (s) {
    const slotOf = el.constructor.__meta.slotOf;
    for (const k in s) {
      const x = slotOf[k];
      if (x !== undefined) el.__v[x] = s[k];
    }
    if (s['#']) for (const k in s['#']) if (slotOf[k] !== undefined) { const c = s['#'][k]; el.__v[slotOf[k]] = c < 0 ? Number(shownText(el, ~c)) : shownText(el, c); }
  }
}
/**
 * The text a host's own hole `n` shows (`<!--^t<n>-->text`): a string of its state the server wrote by reference (state-refs.js),
 * looked for where the server looked: the shadow root of a shadow host, else the element, leaving out other hosts and what a
 * light-DOM host relocated into its slots.
 */
const shownText = (el, n) => {
  const mark = `^t${n}`;
  // The mark's comment, or the text after it once a scan took the comment (and kept the mark on the text, `__rsMark`).
  const w = document.createTreeWalker(el.shadowRoot || el, 133, {
    acceptNode: (x) =>
      x.nodeType === 8 ? (x.data === mark ? 1 : 3)
      : x.nodeType === 3 ? (x.__rsMark && x.__rsMark.t && x.__rsMark.n === mark.slice(2) ? 1 : 3)
      : x.hasAttribute('s-rs') || x.__v !== undefined || x.hasAttribute('r:l') ? 2 : 3,
  });
  const c = w.nextNode();
  const t = c && (c.nodeType === 3 ? c : c.nextSibling);
  return t && t.nodeType === 3 ? t.data : '';
};

function resumeEl(el) {
  if (!el.__lazy) return;
  el.__lazy = false;
  if (el.__ps !== undefined) loadStateOf(el);
  waiting.delete(sid(el));
  undelegate();
  __H.L(el);
}

/** A template is about to be parsed: the held-back tags it writes are defined first. */
const prepareHtml = (html) => {
  if (pending.size) for (const tag of pending.keys()) if (html.includes(`<${tag}`)) ensureDefined(tag);
};

/** First render over server markup, keeping its nodes. False (and nothing kept) on a mismatch. */
export function hydrateEl(el, id, meta) {
  const shadow = !!meta.shadow;
  const root = shadow ? el.shadowRoot : el;
  if (!root || typeof el.render !== 'function') return false;
  const { map, logical } = scan(root, id);
  if (shadow) {
    if (meta.style && __H.a) {
      __H.w(root, el.constructor, __H.o(el, meta));
      for (const st of Array.from(root.children)) if (st.localName === 'style' && st.hasAttribute('sty-id')) __H.d(st);
    }
  } else if (F_LIGHT) {
    if (meta.style) __H.j(el.getRootNode(), el.constructor, __H.o(el, meta));
    if (__H.r(el.constructor)) {
      el.__slotted = new Set();
      el.__slotParts = new Map();
      for (const n of logical) {
        n.__lp = el;
        el.__slotted.add(n);
      }
    }
  }
  el._t = root;
  el.__adoptMap = map;
  el.__seq = 0;
  el.__rsid = id;
  el.__f &= ~DIRTY;
  try {
    __H.R(el, true);
  } catch (e) {
    if (e !== M) console.error(e);
    if (F_SIGNALS && el.__sb) for (const p of el.__sb) __H.u(p, el);
    el._o = el._h = el._H = null;
    if (F_LIGHT && !shadow) {
      for (const n of logical) n.__lp = undefined;
      el.__slotted = el.__slotParts = undefined;
    }
    return false;
  } finally {
    el.__adoptMap = null;
  }
  unmark(map, logical);
  if (el.hasAttribute('r:e')) el.removeAttribute('r:e');
  if (el.hasAttribute('r:s')) {
    el.__rss = true;
    el.removeAttribute('r:s');
  }
  el.__f |= HAS_LOADED;
  return true;
}

// Resuming's half of what runtime.js calls (nothing when the build leaves it out). Each export is its own constant, so that a build that bundles this module
// into runtime.js folds each to the function it names, and one that loads it as a chunk keeps none of resuming when `resume` is off.
export const resumable = F_RESUME ? canResume : undefined;
export const park = F_RESUME ? parkEl : undefined;
export const loadState = F_RESUME ? loadStateOf : undefined;
export const resume = F_RESUME ? resumeEl : undefined;
export const prepare = F_RESUME ? prepareHtml : undefined;
export const ensure = F_RESUME ? ensureDefined : undefined;
export const defer = F_RESUME ? deferDefine : undefined;
export const wake = F_RESUME ? wakeAncestors : undefined;
