// Which optional features of runtime.js (`F_*` there) a build needs, so that the Vite plugin's `runtimeFeatures` option can compile the
// others out of the bundle (docs/runtime.md). `runtime: 'stencilrs'` production browser builds only.
//
// 'auto' is decided from what the build compiled: the plugin hands every module it transforms to a `FeatureScan` (components with
// their metadata, the code compiled from them, and the other modules that import the runtime), and `renderChunk` asks for the
// features of the modules that are in the bundle. A module the scan cannot read the use of a feature in counts as using it: a wrong
// `false` renders a page broken, a wrong `true` costs bytes.

export const RUNTIME_FEATURES = ['server', 'hydrate', 'resume', 'light', 'signals', 'vnode', 'hot'];

/**
 * What `runtimeFeatures` is when the option is not set, for `runtime: 'stencilrs'` production browser builds: `'auto'` (the features the
 * build uses), `'all'` (the whole runtime, as before `runtimeFeatures` existed) or an object. The one place to change the default.
 */
export const DEFAULT_RUNTIME_FEATURES = 'auto';

/**
 * The option as a mode: `{ mode: 'all' }` (`false`, `'all'`), `{ mode: 'auto' }`, `{ mode: 'client' }` (auto for a client-only app: no
 * hydration, no resuming), or `{ mode: 'explicit', features }` (an object:
 * `{ hydrate: false }`; a feature left out is on). Unset is `DEFAULT_RUNTIME_FEATURES`.
 */
export function resolveRuntimeFeatures(option = DEFAULT_RUNTIME_FEATURES) {
  if (option === false || option === 'all') return { mode: 'all' };
  if (option === 'auto') return { mode: 'auto' };
  if (option === 'client') return { mode: 'client' };
  if (option && typeof option === 'object' && !Array.isArray(option)) {
    const unknown = Object.keys(option).filter((k) => !RUNTIME_FEATURES.includes(k));
    if (unknown.length) throw new Error(`[stencilrs] runtimeFeatures: unknown feature ${unknown.map((k) => JSON.stringify(k)).join(', ')} (${RUNTIME_FEATURES.join(', ')})`);
    return { mode: 'explicit', features: option };
  }
  throw new Error(`[stencilrs] runtimeFeatures must be 'auto', 'client', 'all', false or an object, got ${JSON.stringify(option)}`);
}

/** Every feature, on unless `features` turns it off: `{ server: true, ..., hot: true }`. */
export const allFeatures = (features = {}) => Object.fromEntries(RUNTIME_FEATURES.map((k) => [k, features[k] ?? true]));

/**
 * The `define` entries for `features`: `__RS_FEAT_<NAME>__` as `'true'` or `'false'` (the whole runtime when no feature is given).
 * `applyRuntimeFeatures` does the same to bundled code.
 */
export function runtimeFeatureDefines(features) {
  const given = features && typeof features === 'object' ? features : {};
  if (features && typeof features !== 'object') throw new Error(`[stencilrs] runtimeFeatures must be an object, got ${JSON.stringify(features)}`);
  const unknown = Object.keys(given).filter((k) => !RUNTIME_FEATURES.includes(k));
  if (unknown.length) throw new Error(`[stencilrs] runtimeFeatures: unknown feature ${unknown.map((k) => JSON.stringify(k)).join(', ')} (${RUNTIME_FEATURES.join(', ')})`);
  return Object.fromEntries(RUNTIME_FEATURES.map((k) => [`__RS_FEAT_${k.toUpperCase()}__`, String(given[k] ?? true)]));
}

const FEAT_RE = /__RS_FEAT_([A-Z]+)__/g;
/** Internal fine-grained runtime capabilities scanned from the build's modules (not public `runtimeFeatures` keys). */
export const RUNTIME_OPTS = ['scoped', 'attr', 'event', 'cls', 'style', 'ref', 'text', 'svg', 'host', 'mode', 'reflect', 'listen', 'watch', 'hooks', 'extend', 'page'];
const OPT_RE = /__RS_OPT_([A-Z]+)__/g;
/** `lazyHydration` (Vite plugin option) as the runtime's constant: not a feature (nothing is left out), a choice of how the hydration code is loaded. Off unless set. */
const LAZY_HYDRATION_RE = /__RS_LAZY_HYDRATION__/g;
const HYDRATE_IMPORT_RE = /^import \* as H from '\.\/runtime-hydrate\.js';[^\n]*/m;

/**
 * The runtime's `__RS_FEAT_<NAME>__` constants in `code` written as `true` / `false`, each padded with spaces to the length of the name, so
 * that no position moves (the chunk's source map stays valid). The bundler's minifier then folds the `typeof` checks around them.
 * `lazyHydration` does the same to `__RS_LAZY_HYDRATION__` (`false` when not given). `opts` (internal build scan) does the same to
 * `__RS_OPT_<NAME>__` (all `true` when omitted). Returns the code unchanged (the same string) when it has none.
 */
export function applyRuntimeFeatures(code, features, { lazyHydration = false, opts = null } = {}) {
  if (!code.includes('__RS_FEAT_') && !code.includes('__RS_OPT_')) return code;
  const padded = (whole, lit) => lit + ' '.repeat(Math.max(0, whole.length - lit.length));
  return code
    .replace(FEAT_RE, (whole, name) => {
      const key = name.toLowerCase();
      return RUNTIME_FEATURES.includes(key) ? padded(whole, String(features[key] ?? true)) : whole;
    })
    .replace(OPT_RE, (whole, name) => {
      const key = name.toLowerCase();
      return RUNTIME_OPTS.includes(key) ? padded(whole, String(opts ? !!opts[key] : true)) : whole;
    })
    .replace(LAZY_HYDRATION_RE, (whole) => padded(whole, String(!!lazyHydration)))
    // A static import would keep the module in this chunk, so a build with `lazyHydration` takes it out (the runtime then loads it with `import()`).
    .replace(HYDRATE_IMPORT_RE, (whole) => (lazyHydration ? padded(whole, 'let H = null; const hydrateLoaded = (m) => (H = m);') : whole));
}

/** The text of a call's argument list, from the `(` after `at`: up to its matching `)` (respecting quoted strings). */
const callArgs = (code, at) => {
  const open = code.indexOf('(', at);
  let depth = 0, q = '';
  for (let i = open; i < code.length; i++) {
    const ch = code[i];
    if (q) {
      if (ch === '\\') i++;
      else if (ch === q) q = '';
    } else if (ch === '"' || ch === "'" || ch === '`') q = ch;
    else if (ch === '(') depth++;
    else if (ch === ')' && --depth === 0) return code.slice(open, i + 1);
  }
  return code.slice(open);
};

/** Splits `(a, b, c, d)` into top-level argument strings (respecting quotes and brackets). */
const splitTopArgs = (args) => {
  const out = [];
  let depth = 0, q = '', start = 1;
  for (let i = 1; i < args.length - 1; i++) {
    const ch = args[i];
    if (q) {
      if (ch === '\\') i++;
      else if (ch === q) q = '';
    } else if (ch === '"' || ch === "'" || ch === '`') q = ch;
    else if (ch === '(' || ch === '[' || ch === '{') depth++;
    else if (ch === ')' || ch === ']' || ch === '}') depth--;
    else if (ch === ',' && depth === 0) {
      out.push(args.slice(start, i).trim());
      start = i + 1;
    }
  }
  if (start < args.length - 1) out.push(args.slice(start, args.length - 1).trim());
  return out;
};

const allOptsTrue = () => Object.fromEntries(RUNTIME_OPTS.map((k) => [k, true]));
const allOptsFalse = () => Object.fromEntries(RUNTIME_OPTS.map((k) => [k, false]));
const PART_KEYS = { 1: 'attr', 2: 'event', 3: 'cls', 4: 'style', 5: 'ref', 8: 'text' };
const HOOKS_RE = /\b(?:connectedCallback|disconnectedCallback|component(?:Will|Did)(?:Load|Render|Update)|createEvent)\b/;

/** Fine-grained runtime capabilities used by a compiled component/TSX module. */
const compiledOpts = ({ components = [], code = '', source = '', baseClasses = [] }) => {
  const o = allOptsFalse();
  if (source.includes('@popcorn245/stencilrs/page')) o.page = true;
  const names = importedNames(code);
  const setAllParts = () => { o.attr = o.event = o.cls = o.style = o.ref = o.text = true; };
  for (let at = code.indexOf('template('); at >= 0; at = code.indexOf('template(', at + 1)) {
    const [html = '', parts = '', svg = '', host = ''] = splitTopArgs(callArgs(code, at));
    if (/<svg\b/i.test(html) || (svg && svg !== 'false')) o.svg = true;
    if (parts) {
      if (parts[0] === '[') {
        for (const m of parts.matchAll(/\[\s*\d+\s*,\s*(\d+)\s*[,\]]/g)) {
          const t = +m[1];
          if (t === 6) { setAllParts(); o.svg = true; }
          else if (PART_KEYS[t]) o[PART_KEYS[t]] = true;
        }
      } else setAllParts();
    }
    if (host && host !== 'null' && host !== 'undefined') {
      o.host = true;
      if (host[0] === '[') {
        for (const m of host.matchAll(/\[\s*(\d+)\s*[,\]]/g)) {
          const t = +m[1];
          if (t === 6) { setAllParts(); o.svg = true; }
          else if (PART_KEYS[t]) o[PART_KEYS[t]] = true;
        }
      } else setAllParts();
    }
  }
  if (components.some((c) => c.encapsulation === 'scoped')) o.scoped = true;
  if (names.has('setMode') || names.has('getMode') || /\bstyle\s*:\s*\{/.test(code)) o.mode = true;
  if (components.some((c) => c.properties?.some((p) => p.reflect) || c.serializers?.length || c.deserializers?.length) || /\b(?:serializers|deserializers)\s*:/.test(code)) o.reflect = true;
  // Base classes (`components: []`) can also carry reflected members in any `members: { ... }` block.
  if (!o.reflect && !components.length) {
    for (const m of code.matchAll(/\bmembers\s*:\s*\{([^}]*)\}/g)) {
      for (const num of m[1].matchAll(/:\s*(?:\[\s*)?(\d+)/g)) if (+num[1] & 32) o.reflect = true;
    }
  }
  if (components.some((c) => c.listeners?.length) || /\blisteners\s*:/.test(code)) o.listen = true;
  if (components.some((c) => c.watchers?.length) || /\bwatchers\s*:/.test(code)) o.watch = true;
  if (HOOKS_RE.test(code) || components.some((c) => c.events?.length)) o.hooks = true;
  // A decorator stencilrs does not know (`__rs_decorate`) gets the prototype before `define()` does, and may put a lifecycle
  // callback on it (`track(proto)` of the signals module adds `connectedCallback`): the scan cannot see that, so hooks stay.
  if (code.includes('__rs_decorate(')) o.hooks = true;
  if (baseClasses.length > 0 || names.has('Mixin') || /\bextends\s+(?!__rs_Base\b|Base\b)[A-Za-z_$]/.test(code)) o.extend = true;
  return o;
};

/** Fine-grained runtime capabilities for a module stencilrs did not compile. */
const otherOpts = (code) => {
  const hasStencil = code.includes('@stencil/core') || code.includes('@popcorn245/stencilrs');
  if (!hasStencil) {
    // Plain mixin factories (`export const M = (B) => class extends B { componentWillLoad() {} }`) don't import `@stencil/core`.
    if (HOOKS_RE.test(code)) {
      const o = allOptsFalse();
      o.hooks = true;
      return o;
    }
    return null;
  }
  const names = importedNames(code);
  if ([...names].some((n) => CLASS_NAMES.has(n)) || code.includes('template(')) return allOptsTrue();
  const o = allOptsFalse();
  let any = false;
  if (names.has('setMode') || names.has('getMode')) (o.mode = true), (any = true);
  if (names.has('createEvent') || HOOKS_RE.test(code)) (o.hooks = true), (any = true);
  if ([...names].some((n) => VNODE_NAMES.has(n))) {
    o.attr = o.event = o.cls = o.style = o.ref = o.svg = true;
    any = true;
  }
  return any ? o : null;
};

const SIGNALS_RE = /\b(?:from\s*|import\s*\(?\s*|require\s*\(\s*)['"](?:@stencil\/core\/signals|@popcorn245\/stencilrs\/signals)['"]/;
/** What a module that is not a component takes from the runtime (`@stencil/core` is the runtime's alias here, `@popcorn245/stencilrs/runtime` its own name). */
const RUNTIME_IMPORT_RE = /import\s*(?:type\s+)?\{([^}]*)\}\s*from\s*['"](?:@stencil\/core|@popcorn245\/stencilrs\/runtime)['"]/g;
const VNODE_NAMES = new Set(['h', 'Fragment', 'FunctionalComponent', 'VNode', 'fc']);
const CLASS_NAMES = new Set(['Base', 'define', 'Mixin']);
// A template's part list: `[node, 6]` is a spread, `[node, 7, name]` a `<slot>` outside shadow DOM (runtime.js `makePart`).
const SPREAD_PART_RE = /\[\s*\d+\s*,\s*6\s*[,\]]/;
const HOST_SPREAD_RE = /\[\s*6\s*[,\]]/;
const SLOT_PART_RE = /\[\s*\d+\s*,\s*7\s*[,\]]/;

const importedNames = (code) => {
  const names = new Set();
  for (const m of code.matchAll(RUNTIME_IMPORT_RE)) {
    for (const part of m[1].split(',')) {
      const name = part.trim().split(/\s+as\s+/)[0].replace(/^type\s+/, '');
      if (name) names.add(name);
    }
  }
  return names;
};

/**
 * The features a compiled component module uses (what `transpile` returned: `components` with their metadata, `code` the output; `source`
 * the text it was compiled from):
 * - `light`: a component whose `encapsulation` is not `shadow` (metadata), or a `<slot>` part in a template
 * - `vnode`: `h`, `Fragment` and the like imported, a functional component called (`fc`), a spread part
 * - `signals`: a signals import
 * and `components`, each component's tag and encapsulation, for messages.
 */
export function compiledUses({ components = [], code = '', source = '' }) {
  // The output's imports are the ones in use (an `h` imported for JSX and never called is dropped); the source is read for signals only.
  const names = importedNames(code);
  const aliased = /\bfc\s+as\s+__rs_fc\b|\b__rs_fc\s*\(/.test(code);
  let spread = false;
  let slot = false;
  for (let at = code.indexOf('template('); at >= 0; at = code.indexOf('template(', at + 1)) {
    const args = callArgs(code, at);
    const [, , , host = ''] = splitTopArgs(args);
    spread ||= SPREAD_PART_RE.test(args) || (!!host && HOST_SPREAD_RE.test(host));
    slot ||= SLOT_PART_RE.test(args);
  }
  return {
    light: components.some((c) => c.encapsulation !== 'shadow') || slot,
    vnode: aliased || spread || [...names].some((n) => VNODE_NAMES.has(n)),
    signals: SIGNALS_RE.test(code) || SIGNALS_RE.test(source),
    components: components.map((c) => ({ tag: c.tagName, encapsulation: c.encapsulation })),
  };
}

/**
 * The features a module that stencilrs did not compile uses, from its text: a signals import; `h` and the like imported from the runtime
 * (`vnode`); `Base`, `define` or `Mixin` (a hand-written component: `light` and `vnode`, as nothing says what it renders).
 */
export function otherUses(code) {
  const none = { light: false, vnode: false, signals: false };
  if (!code.includes('@stencil/core') && !code.includes('@popcorn245/stencilrs')) return none;
  const names = importedNames(code);
  const hand = [...names].some((n) => CLASS_NAMES.has(n));
  return { light: hand, vnode: hand || [...names].some((n) => VNODE_NAMES.has(n)), signals: SIGNALS_RE.test(code) };
}

/**
 * Visits every module a build reaches from `entries`, then the files of `late` (`lazy`: the components it emits, which no module imports any more; more are
 * added while the walk loads others), until neither has a new one. `visit(id, seen)` adds what it takes to `seen` and returns the modules it imports.
 * `late` is read when the walk runs dry, not after each module: a project's components are each queued once.
 */
export async function walkModules(entries, late, visit) {
  const seen = new Set();
  const queue = [...entries];
  const queued = new Set();
  for (let i = 0; ; i++) {
    if (i === queue.length) {
      for (const file of late.keys()) if (!queued.has(file)) queue.push(file), queued.add(file);
      if (i === queue.length) return seen;
    }
    if (!seen.has(queue[i])) queue.push(...(await visit(queue[i], seen)));
  }
}

/**
 * What the Vite plugin collected during a build, per module file. Entries are kept across watch rebuilds (a module that is not
 * transformed again keeps its entry) and `features` asks only for the modules in the current bundle, so a deleted component stops counting.
 */
export class FeatureScan {
  #files = new Map();
  #opts = new Map();
  #read = new Map(); // file -> the text `other` last read, so that a watch rebuild looks again only at what changed

  /** Forget everything (a build that starts again from nothing). */
  clear() {
    this.#files.clear();
    this.#opts.clear();
    this.#read.clear();
  }

  /** A module compiled to a component module (or a base class: `components` empty): see `compiledUses`. Returns what `reuse` takes. */
  compiled(file, result) {
    const found = [compiledUses(result), compiledOpts(result)];
    this.reuse(file, found);
    return found;
  }

  /** A module whose compiled result is reused (a watch rebuild): what `compiled` found in it then. */
  reuse(file, [uses, opts]) {
    this.#files.set(file, uses);
    this.#opts.set(file, opts);
  }

  /** A module that was not compiled: see `otherUses`. The same text as last time keeps its entry, also the one `compiled` wrote for it. */
  other(file, code) {
    if (this.#read.get(file) === code) return;
    this.#read.set(file, code);
    const uses = otherUses(code);
    if (uses.light || uses.vnode || uses.signals) this.#files.set(file, uses);
    else this.#files.delete(file);
    const o = otherOpts(code);
    if (o) this.#opts.set(file, o);
    else this.#opts.delete(file);
  }

  /** Fine-grained internal runtime capabilities for `moduleIds`, expanded for `vnode` / `light` / `signals` when needed. */
  opts(moduleIds, { vnode = false, light = true, signals = false } = {}) {
    const inBundle = moduleIds ? new Set([...moduleIds].map((id) => id.split('?')[0].replaceAll('\\', '/'))) : null;
    const used = allOptsFalse();
    for (const [file, o] of this.#opts) {
      if (inBundle && !inBundle.has(file)) continue;
      for (const k of RUNTIME_OPTS) if (o[k]) used[k] = true;
    }
    if (vnode) used.attr = used.event = used.cls = used.style = used.ref = used.svg = true;
    // The signals module (not scanned: it is the package's own) patches `connectedCallback` / `disconnectedCallback` onto prototypes (`track`).
    if (used.extend || signals) used.hooks = true;
    if (!light) used.scoped = false;
    return used;
  }

  /** `{ light, vnode, signals }` for the files in `moduleIds` (the bundle's modules; `undefined`: every file seen), the components found, and which files use each feature. */
  features(moduleIds) {
    const inBundle = moduleIds ? new Set([...moduleIds].map((id) => id.split('?')[0].replaceAll('\\', '/'))) : null;
    const used = { light: false, vnode: false, signals: false };
    const components = [];
    const files = { light: [], vnode: [], signals: [] };
    for (const [file, u] of this.#files) {
      if (inBundle && !inBundle.has(file)) continue;
      for (const k of ['light', 'vnode', 'signals']) {
        if (u[k]) {
          used[k] = true;
          files[k].push(file);
        }
      }
      for (const c of u.components ?? []) components.push({ file, ...c });
    }
    return { ...used, files, components };
  }
}

/**
 * `runtimeFeatures: 'auto'`: server and hot reload off (a production browser build), `light`, `vnode` and `signals` as the build uses
 * them, `hydrate` and `resume` on (a page the server rendered cannot be told from the client build, and dropping them would render it
 * again without a word), `signals` also on with the plugin's `signals` option. `client` (`'client'`): the same with `hydrate` and
 * `resume` off, for an app no server renders.
 */
export function autoRuntimeFeatures(used, { client = false, signals = false } = {}) {
  return { server: false, hot: false, hydrate: !client, resume: !client, light: !!used.light, signals: !!used.signals || !!signals, vnode: !!used.vnode };
}

/**
 * An explicit `{ light: false }` with a component that is not shadow DOM would render without its slots and styles: the message to fail
 * the build with, or null when the component is fine.
 */
export function lightOffError(file, components, features) {
  if (!features || features.light !== false) return null;
  const bad = components.filter((c) => c.encapsulation !== 'shadow');
  if (!bad.length) return null;
  const list = bad.map((c) => `<${c.tagName ?? c.tag}> (${c.encapsulation || 'none'})`).join(', ');
  return `runtimeFeatures.light is false, but ${file} has ${list}: a component without shadow DOM needs the light-DOM half of the runtime (slots, scoped and global styles). Use \`encapsulation: { type: 'shadow' }\` for it, or leave \`light\` on ('auto' turns it on when a component needs it).`;
}
