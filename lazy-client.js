// The loader of `lazy` builds (docs/vite-plugin.md, "Loading components per tag"). The plugin adds `boot(manifest)` to the build's entry module;
// the manifest is written into the entry when the bundle is written:
//
//   { t: { "ion-button": "components/ion-button.js" },      the module that defines each tag (paths relative to the entry)
//     u: { "ion-select": ["ion-icon", ...] },              the tags a tag's templates use, transitively: they load with it, in one wave
//     c: ["chunk-a1b2.js", ...], i: { "ion-select": [0] },  the shared chunks a tag's module imports, to preload (not the entry's own)
//     w: { "ion-select": ["ion-popover"] },                 the tags a tag creates at runtime (`lazy.warm`): loaded when the browser is idle after it is defined
//     p: 1,                                                 default runtime: after the first pass, define a tag before the tags nested in it
//     m: { "ion-modal": ["present", "dismiss"] } }         each tag's `@Method`s: called before the tag is defined, they load it and then run
//
// A tag loads the first time it shows up: in the document at boot, in a node added later (one MutationObserver on the document), in a template or
// element the runtime renders (`$rsLazy`, called by runtime.js with the template's html or the tag), in `customElements.whenDefined(tag)` (Ionic's
// controllers wait for it before `document.createElement('ion-alert')`), or through `componentOnReady()` on an element whose tag is not defined yet.
// `document.createElement('<known tag>')` alone, before the element is connected, is a hint: the tag's module, its `uses` and their shared chunks are
// fetched (`modulepreload`, which evaluates nothing) so that the load that follows the connection finds them in the cache. Nothing is defined early,
// and `whenDefined` stays pending until the tag really loads (`ion-select` creates an `ion-alert` to warm it up and may never open it).
//
// Every tag of a wave is imported with `customElements.define` held back, then defined in one synchronous pass once no import is in flight:
// a parent that sets props on its children in `componentWillLoad` must find them defined (islands-client.js has the same rule). A tag is
// requested once and defined once. `$rsLazy.load(...tags)` loads on purpose; it resolves when they are defined.

// `lazy: 'auto'` only (lazy-client-auto.js, @Page's static parts): `el(element)` true leaves an element's tag unasked for, `used(tag)` a tag out of the
// wave of one that uses it.
let gate = null;
export const setGate = (g) => (gate = g);

export const boot = (manifest) => {
  if (globalThis.$rsLazy) return globalThis.$rsLazy;
  const { t: tags, u: uses = {}, c: chunks = [], i: needs = {}, w: warm = {}, p: parentsFirst, m: methods = {} } = manifest;
  const names = Object.keys(tags);
  let observer = null;
  const registry = customElements;
  const define = registry.define.bind(registry);
  const whenDefined = registry.whenDefined.bind(registry);
  const requested = new Set();
  const batch = new Set();
  const preloaded = new Set();
  let held = [];
  let inflight = 0;
  let scheduled = false;

  // The manifest's order (the tags sorted, which is the order a single bundle defines them in), not the order the network delivered the modules in:
  // defining a tag upgrades its elements, so which tag is defined first decides what an event emitted at connect time finds listening.
  const order = new Map(names.map((tag, i) => [tag, i]));
  // Default runtime (`p`): define a wave's ancestors before its descendants, in every pass. Stencil's runtime makes a child wait for the parent it finds
  // registered when it connects: a parent defined first runs its componentWillLoad (props it sets on its children, issue #419) before they render, and hears
  // what they emit as they connect (`ion-title`'s `ionStyle`, which `ion-toolbar` listens for). Defined child first, the child renders with its defaults.
  const byAncestry = (list) => {
    const byTag = new Map(list.map((args) => [args[0], args]));
    const seen = new Set();
    const out = [];
    const visit = (tag) => {
      if (seen.has(tag)) return;
      seen.add(tag);
      for (const el of document.getElementsByTagName(tag)) for (let p = el.parentElement; p; p = p.parentElement) if (byTag.has(p.localName)) visit(p.localName);
      out.push(byTag.get(tag));
    };
    for (const tag of byTag.keys()) visit(tag);
    return out;
  };
  const pass = () => {
    let list = held.sort((a, b) => (order.get(a[0]) ?? names.length) - (order.get(b[0]) ?? names.length));
    if (parentsFirst) list = byAncestry(list);
    held = [];
    for (const args of list) registry.get(args[0]) || define(...args);
  };
  registry.define = (...args) => (inflight ? held.push(args) : define(...args));

  const preload = (file) => {
    if (preloaded.has(file) || !document.head) return;
    preloaded.add(file);
    const link = document.createElement('link');
    link.rel = 'modulepreload';
    link.href = new URL(file, import.meta.url).href;
    document.head.append(link);
  };

  // `createElement('<known tag>')` before connection: fetch, do not define.
  const hint = (tag) => {
    if (requested.has(tag) || registry.get(tag)) return;
    for (const t of [tag, ...(uses[tag] ?? [])]) {
      if (!tags[t] || requested.has(t) || registry.get(t)) continue;
      preload(tags[t]);
      for (const i of needs[t] ?? []) preload(chunks[i]);
    }
  };
  const createElement = Document.prototype.createElement;
  Document.prototype.createElement = function (name, ...rest) {
    if (typeof name === 'string' && tags[name.toLowerCase()]) hint(name.toLowerCase());
    return createElement.call(this, name, ...rest);
  };

  const syncObserver = () => {
    if (!names.some((t) => !requested.has(t) && !registry.get(t))) {
      observer?.disconnect();
      observer = null;
    } else if (!observer) {
      observer = new MutationObserver((records) => {
        for (const r of records) for (const n of r.addedNodes) scan(n);
      });
      observer.observe(document, { childList: true, subtree: true });
    }
  };

  const run = (list) => {
    const need = new Set();
    for (const tag of list) for (const t of [tag, ...(uses[tag] ?? [])]) if (tags[t] && !requested.has(t) && !registry.get(t) && !(gate && t !== tag && gate.used(t))) need.add(t);
    if (!need.size) return;
    inflight++;
    for (const t of need) {
      requested.add(t);
      for (const i of needs[t] ?? []) preload(chunks[i]);
    }
    syncObserver();
    Promise.all(
      [...need].map((t) =>
        import(/* @vite-ignore */ new URL(tags[t], import.meta.url).href).catch((error) => {
          requested.delete(t); // a later sighting tries again
          syncObserver();
          console.error(`[stencilrs] <${t}> did not load`, error);
        })
      )
    ).finally(() => {
      if (!--inflight) pass();
      // `lazy.warm`: what a tag creates at runtime (an overlay a controller builds on a click) is loaded once the browser is idle, so that the click finds it defined.
      for (const t of need) if (warm[t] && registry.get(t)) idle(() => warm[t].forEach(add));
    });
  };
  const idle = (fn) => (globalThis.requestIdleCallback ? requestIdleCallback(fn, { timeout: 2000 }) : setTimeout(fn, 100));

  // What is seen in one task is one wave.
  const add = (tag) => {
    if (!tags[tag] || requested.has(tag)) return;
    batch.add(tag);
    if (scheduled) return;
    scheduled = true;
    queueMicrotask(() => {
      scheduled = false;
      const list = [...batch];
      batch.clear();
      run(list);
    });
  };
  const scan = (node) => {
    if (node.nodeType !== 1) return;
    if (!(gate && gate.el(node))) add(node.localName);
    // Not a selector of the tags left to load: every element the page adds would be compared with each of them.
    if (node.firstElementChild) for (const el of node.querySelectorAll(':not(:defined)')) if (!(gate && gate.el(el))) add(el.localName);
  };

  const api = (what) => {
    if (what[0] === '<') for (const m of what.matchAll(/<([a-z][a-z0-9]*-[a-z0-9-]*)/g)) add(m[1]);
    else add(what);
  };
  api.load = (...list) => {
    for (const t of list) add(t);
    return Promise.all(list.map((t) => whenDefined(t)));
  };
  api.tags = tags;
  api.requested = requested;
  globalThis.$rsLazy = api;

  registry.whenDefined = (tag) => (add(tag), whenDefined(tag));

  // `el.componentOnReady()` on an element whose tag is not defined yet: load it, then ask the element.
  const stub = function () {
    const el = this;
    const tag = el.localName;
    add(tag);
    return whenDefined(tag).then(() => {
      registry.upgrade(el);
      // A class that has no `componentOnReady` of its own (a component of another runtime, before it connects) is as ready as it gets.
      return typeof el.componentOnReady === 'function' ? el.componentOnReady() : el;
    });
  };
  Object.defineProperty(HTMLElement.prototype, 'componentOnReady', {
    configurable: true,
    get() {
      return tags[this.localName] && !registry.get(this.localName) ? stub : undefined;
    },
    set(value) {
      Object.defineProperty(this, 'componentOnReady', { value, writable: true, configurable: true, enumerable: true });
    },
  });

  // `el.present()` (a `@Method`, which is always async) on an element whose tag is not defined yet: load it, then call the method, as Stencil's lazy
  // build does with the proxy element it defines up front. The manifest's `m` lists each tag's methods; a name the element already has is left alone.
  const callLater = new Map();
  for (const name of new Set(Object.values(methods).flat())) {
    if (name in HTMLElement.prototype) continue;
    callLater.set(name, function (...args) {
      const el = this;
      add(el.localName);
      return whenDefined(el.localName).then(() => (registry.upgrade(el), el[name](...args)));
    });
    Object.defineProperty(HTMLElement.prototype, name, {
      configurable: true,
      get() {
        return methods[this.localName]?.includes(name) && !registry.get(this.localName) ? callLater.get(name) : undefined;
      },
      set(value) {
        Object.defineProperty(this, name, { value, writable: true, configurable: true, enumerable: true });
      },
    });
  }

  if (document.documentElement) scan(document.documentElement);
  syncObserver();
  return api;
};
