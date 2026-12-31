// Vite plugin: Stencil v5 components compiled by stencilrs.
//
//   import stencilrs from '@popcorn245/stencilrs/vite';
//   export default defineConfig({ plugins: [stencilrs()] });
//
// stencilrs replaces the two steps @stencil/unplugin spends its time in: `transpileSync` on
// each component file, and the component stylesheets (Sass/Less, PostCSS, lightningcss, then
// the Rust `scopeCss`; see vite-css.js), and folds `Build.isBrowser` / `Build.isServer`. Neither
// `@stencil/unplugin` nor `@stencil/core/compiler` (which loads TypeScript, ~700 ms) is imported
// until something needs it (vite-fallback.js): a file that uses something stencilrs has not
// ported yet (serializers, @AttachInternals, …) is compiled by Stencil's own compiler through
// @stencil/unplugin, and so are the virtual global stylesheets (`@import 'stencil-hydrate'`).
// `docs`, `types`, `include` and `exclude` are done here (vite-project.js, vite-docs.js) from stencilrs'
// metadata; only a file with something not ported yet takes its metadata from Stencil's compiler, and a
// project with CSS-only components or a `stencil.config` that can't be loaded is left to @stencil/unplugin.
// Pass `{ fallback: false }` to make a file that needs the fallback an error instead. What @stencil/unplugin does, and where it went, is in
// docs/vite-plugin.md.
//
// `componentExport: 'ssr'` compiles the components for Stencil's hydrate (server-side rendering)
// runtime instead, `export class` with a static `cmpMeta` (see the ui-kit's `ssr-smoke.mjs`).
// `stencilrs({ dts: true })` writes `components.d.ts` beside the build output (element interfaces,
// `HTMLElementTagNameMap`, typed custom events, JSX `IntrinsicElements`), what `stencil build`'s
// `types` output is for a library; see vite-types.js. (`types` is @stencil/unplugin's own option.)
// The default, `'customelement'`, is the Vite / Vitest / Storybook shape.
//
// `stencilrs({ mode: 'spec-page' })` (or `stencilrsSpecPage()`) is @stencil/unplugin's spec-page
// mode: components compile for Stencil's `newSpecPage` (lazy output with `COMPILER_META`, the
// core from `@stencil/core/testing`), for Vitest. See `docs/pipeline.md`.
//
// Inheritance works as in @stencil/unplugin: a component's ancestors (`extends Base`,
// `extends Mixin(a, b)`) are read for their members, and the files they live in are served as
// virtual modules compiled with `transformAsBaseClass`, so a base class extends `HTMLElement`.
import { existsSync, readFileSync, statSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { buildId, foldBuildFlags, transpile, transpileAsync, transpileMany } from './index.js';
import { STENCIL_CSS_PREFIX, createCssPipeline, parseStencilCssId, readSource, resolveStencilCss } from './vite-css.js';
import { createUnionOrderHint } from './vite-hint.js';
import { intlCacheOption, rewriteIntl } from './vite-intl.js';
import { applyClientRuntimePatches, applyLazyRuntimePatch } from './client-patches.js';
import { STYLE_FILE_RE, createFallback, mentionsVirtualGlobalImport, scanStyleFiles, scanStyleFilesAsync, virtualGlobalAlias } from './vite-fallback.js';

// The Rust `foldBuildFlags` returns at once unless the file has a `Build` import from `@stencil/core` (its `BUILD_IMPORT`):
// the same test here keeps the many files that only mention the word off the native call. A superset of the Rust test.
const BUILD_IMPORT_RE = /\bimport\s*\{[^}]*\bBuild\b[^}]*\}\s*from\s*['"]@stencil\/core/;
const mentionsBuildImport = (code) => code.includes('Build') && BUILD_IMPORT_RE.test(code);
const DECORATORS_RE = /(@Component|@Prop|@State|@Event|@Method|@Watch|@Listen)\s*[(\s]/;
// A decorator that starts a line or statement: not the `@Component` in a doc comment.
const REAL_DECORATOR_RE = /(?:^|[;{}])[ \t]*@(?:Component|Prop|State|Event|Method|Watch|Listen|Element)\b/m;
const IMPORTS_H_RE = /import\s+\{[^}]*\bh\b[^}]*\}\s+from\s+['"]@stencil\/core['"]/;
const SIGNALS_IMPORT_RE = /from\s+['"]@stencil\/core\/signals['"]/;
const APP_DATA_ID = '@stencil/core/app-data';
const FOLDED_APP_DATA_ID = '\0stencilrs-app-data';
const BASE_PREFIX = '\0stencilrs-base:';
const STENCIL_BASE_URL = 'new URL(".", import.meta.url)';
const DIR_PREFIX = 'stencilrs-dir:';
const STENCIL_DIST_RE = /\/node_modules\/@stencil\/core\/dist\/.+\.m?js$/;
// What the compiled components import their runtime from (the `h`, `Host`, ... of every component file).
const RUNTIME_ID = '@stencil/core/runtime/client/standalone';
const STORE_ID = '@stencil/store';
const JSX_RUNTIME_IDS = new Set(['@stencil/core/jsx-runtime', '@stencil/core/jsx-dev-runtime']);
// `@popcorn245/stencilrs/signals` (experimental, `signals: true`). Its `@stencil/core` resolves from the project root, so a
// linked or nested copy of this package shares the project's Stencil runtime. Its `signal-polyfill` resolves from the project
// if it has a copy, else the copy shipped with this package: one copy either way.
const SIGNALS_ID = '@popcorn245/stencilrs/signals';
const SIGNALS_OFF = 'signals are off: set `signals: true` in stencilrs() in your Vite config';
const SIGNALS_FILE = fileURLToPath(new URL('./signals.js', import.meta.url));
const OWN_DIR = dirname(SIGNALS_FILE).replaceAll('\\', '/'); // this package's own runtime modules (signals.js, islands-client.js)
const RUNTIME_FILE = fileURLToPath(new URL('./runtime.js', import.meta.url));
const LAZY_CLIENT_FILE = fileURLToPath(new URL('./lazy-client.js', import.meta.url)).replaceAll('\\', '/');
const LAZY_AUTO_FILE = fileURLToPath(new URL('./lazy-client-auto.js', import.meta.url)).replaceAll('\\', '/');
const LAZY_DEV_FILE = fileURLToPath(new URL('./lazy-dev.js', import.meta.url)).replaceAll('\\', '/');
const INTL_CACHE_FILE = fileURLToPath(new URL('./intl-cache.js', import.meta.url)).replaceAll('\\', '/');
const SCRIPT_RE = /\.[cm]?[jt]sx?$/;
const SIDE_EFFECT_IMPORT_RE = /^[ \t]*import\s*(["'])([^"'\n]+)\1\s*;?[ \t]*$/gm;
const RUNTIME_STRING_FILE = fileURLToPath(new URL('./runtime-string.js', import.meta.url));
const RUNTIME_HOT_FILE = fileURLToPath(new URL('./runtime-hot.js', import.meta.url));
const HMR_CLIENT_FILE = fileURLToPath(new URL('./hmr-client.js', import.meta.url));
const HMR_LIVE_FILE = fileURLToPath(new URL('./hmr-live.js', import.meta.url));
// The runtime's own files: what a module imports from them is not a use of the runtime (`runtimeFeatures`).
// Forward slashes: Vite's module ids use them on Windows too, and `fileURLToPath` gives backslashes there. A backslash entry never
// matched, so the feature scan loaded runtime.js, whose own transform waits for that scan: a build that never ends on Windows.
/**
 * `createProject` (vite-project.js) as a facade that imports the module on the first `start`, `note` or `changed`: a build with `docs` or
 * `types` loads the scan and the docs generators, any other build never does. `root` is the working directory when the plugin was made.
 */
// Inline option validators and tiny constants so `import('./vite.js')` stays cold-import light and loads
// optional modules (`vite-fold.js`, `vite-lazy.js`, `vite-typecheck.js`, `vite-filter.js`, `vite-string.js`,
// `runtime-features.js`, `pages-dev.js`, `vite-pages.js`) only when the matching option/mode is active.
const MANIFEST_PLACEHOLDER = '__STENCILRS_LAZY_MANIFEST__';
const DEFAULT_GROUP_SIZE = 16000;
const STRING_RUNTIME_ID = '@popcorn245/stencilrs/runtime/string';
const STRING_MARKER = 'stencilrs:string-variant';
const isStringVariant = (config) => config.plugins.some((p) => p.name === STRING_MARKER);
const resolveStringRuntime = (id, importer) => (importer && (id === '@stencil/core' || id === '@popcorn245/stencilrs/runtime') ? { id: STRING_RUNTIME_ID, external: true } : null);
const RUNTIME_FEATURE_NAMES = ['server', 'hydrate', 'resume', 'light', 'signals', 'vnode', 'hot'];
const parseRuntimeFeaturesOption = (option = 'auto') => {
  if (option === false || option === 'all') return { mode: 'all' };
  if (option === 'auto') return { mode: 'auto' };
  if (option === 'client') return { mode: 'client' };
  if (option && typeof option === 'object' && !Array.isArray(option)) {
    const unknown = Object.keys(option).filter((k) => !RUNTIME_FEATURE_NAMES.includes(k));
    if (unknown.length) throw new Error(`[stencilrs] runtimeFeatures: unknown feature ${unknown.map((k) => JSON.stringify(k)).join(', ')} (${RUNTIME_FEATURE_NAMES.join(', ')})`);
    return { mode: 'explicit', features: option };
  }
  throw new Error(`[stencilrs] runtimeFeatures must be 'auto', 'client', 'all', false or an object, got ${JSON.stringify(option)}`);
};
const parseFoldRuntimeFlagsOption = (option) => {
  if (option === undefined) option = true;
  if (option && typeof option === 'object') {
    const { dirs, ...rest } = option;
    const unknown = Object.keys(rest);
    if (unknown.length) throw new Error(`[stencilrs] foldRuntimeFlags: unknown option ${unknown.map((k) => JSON.stringify(k)).join(', ')} (dirs)`);
    if (dirs !== undefined && !(Array.isArray(dirs) && dirs.every((d) => typeof d === 'string'))) throw new Error(`[stencilrs] foldRuntimeFlags.dirs must be an array of folders`);
    return { enabled: true, dirs: dirs?.length ? [...dirs] : ['src'] };
  }
  return { enabled: !!option, dirs: ['src'] };
};
const parseLazyOption = (option) => {
  if (!option) return false;
  const o = option === true ? {} : option === 'auto' ? { plan: 'auto' } : option;
  if (typeof o !== 'object') throw new Error(`[stencilrs] lazy must be a boolean or an object, got ${JSON.stringify(option)}`);
  const { manifest = 'components.json', dir = 'components', preload = true, group = o.plan === 'auto', tags = {}, warm = {}, usage, dev = false, plan, ...rest } = o;
  const unknown = Object.keys(rest);
  if (unknown.length) throw new Error(`[stencilrs] lazy: unknown option ${unknown.map((k) => JSON.stringify(k)).join(', ')} (manifest, dir, preload, group, tags, warm, usage, dev, plan)`);
  if (plan !== undefined && plan !== false && plan !== 'auto') throw new Error(`[stencilrs] lazy.plan must be 'auto', got ${JSON.stringify(plan)}`);
  if (!warm || typeof warm !== 'object' || Array.isArray(warm) || Object.values(warm).some((l) => !Array.isArray(l) || l.some((t) => typeof t !== 'string'))) throw new Error(`[stencilrs] lazy.warm must be { tag: [tag, ...] }, got ${JSON.stringify(warm)}`);
  if (usage !== undefined && usage !== false && usage !== true && typeof usage !== 'string' && (!usage || typeof usage !== 'object' || Array.isArray(usage))) throw new Error(`[stencilrs] lazy.usage must be true, a path to a json file or { route: [tag, ...] }, got ${JSON.stringify(usage)}`);
  if (typeof group !== 'boolean' && !(typeof group === 'number' && group >= 0)) throw new Error(`[stencilrs] lazy.group must be a boolean or a size in bytes, got ${JSON.stringify(group)}`);
  return { manifest: manifest === false ? false : String(manifest), dir: String(dir).replace(/^\/+|\/+$/g, ''), preload: !!preload, group: group === true ? DEFAULT_GROUP_SIZE : group === false ? false : group, tags: { ...tags }, warm: Object.fromEntries(Object.entries(warm).map(([t, l]) => [t, [...l]])), ...(usage ? { usage } : {}), ...(dev ? { dev: true } : {}), ...(plan ? { plan } : {}) };
};
const TYPECHECK_BINS = ['tsgo', 'tsc', 'tsrs', 'tsc-rs'];
const lazyTypecheck = (getRoot, option) => {
  if (!option) return { enabled: false, stop() {} };
  if (option !== true) {
    if (typeof option !== 'object') throw new Error(`[stencilrs] typecheck must be a boolean or { tsconfig?, bin? }, got ${JSON.stringify(option)}`);
    if (option.bin !== undefined && !TYPECHECK_BINS.includes(option.bin)) {
      throw new Error(`[stencilrs] typecheck.bin must be 'tsgo', 'tsc', 'tsrs' or 'tsc-rs', got ${JSON.stringify(option.bin)}`);
    }
    if (option.tsconfig !== undefined && typeof option.tsconfig !== 'string') throw new Error('[stencilrs] typecheck.tsconfig must be a path string');
  }
  let mod = null;
  let real = null;
  let loading = null;
  let cancelled = false;
  const load = () =>
    (loading ??= import('./vite-typecheck.js').then((m) => {
      mod = m;
      real = m.createTypecheck(getRoot, option);
      return real;
    }));
  return {
    enabled: true,
    prepare: async () => (await load()).prepare(),
    start: () => {
      cancelled = false;
      return load().then((c) => (cancelled ? null : c.start()));
    },
    wait: () => (real ? real.wait() : loading ? loading.then((c) => c.wait()) : Promise.resolve(null)),
    stop: () => {
      cancelled = true;
      real?.stop();
    },
    formatFailure: (r) => mod.formatFailure(r),
  };
};

const lazyProject = (options) => {
  const base = process.cwd();
  let real = null;
  let loading = null;
  let root = null;
  const load = () => (loading ??= import('./vite-project.js').then((m) => ((real = m.createProject({ ...options, root: base })), root !== null && real.setRoot(root), real)));
  return {
    setRoot(dir) {
      root = dir;
      real?.setRoot(dir);
    },
    get unsupported() {
      return real?.unsupported ?? null;
    },
    manifestJson: () => real.manifestJson(),
    files: () => real.files(),
    start: async (how) => (await load()).start(how),
    canWait: async () => (await load()).canWait(),
    note: async (file, code) => (await load()).note(file, code),
    changed: async (file) => (await load()).changed(file),
  };
};
const slash = (p) => p.replaceAll('\\', '/');
const OWN_RUNTIME_SET = new Set([RUNTIME_FILE, RUNTIME_HOT_FILE, HMR_CLIENT_FILE, HMR_LIVE_FILE, SIGNALS_FILE, ...['runtime-hydrate.js', 'runtime-server.js', 'islands-client.js', 'lazy-client.js', 'lazy-client-auto.js', 'lazy-dev.js'].map((f) => fileURLToPath(new URL(`./${f}`, import.meta.url)))].map(slash));
const RUNTIME_HYDRATE_FILE = slash(fileURLToPath(new URL('./runtime-hydrate.js', import.meta.url)));
const OWN_RUNTIME_FILES = { has: (file) => OWN_RUNTIME_SET.has(slash(file)) };
const SIGNALS_FILE_SLASH = slash(SIGNALS_FILE);
const SIGNALS_PEERS = new Set(['@stencil/core', 'signal-polyfill']);
const shippedPolyfill = () => fileURLToPath(import.meta.resolve('signal-polyfill'));
// Folders at the project root that `stencil build` writes build output and caches into (`www`, `dist`,
// `loader`, `hydrate`, `.stencil`) and Vitest's cache and attachments (`.vitest`). Never source: Stencil's source lives in `src/`. The dev server's file
// watcher (chokidar) opens one `fs.watch` per file under the root, ~0.9 ms each on Windows, and a project
// that has been built holds thousands of them: skipped, see `watchIgnore`.
const DEFAULT_WATCH_IGNORE = ['.stencil', 'www', 'dist', 'loader', 'hydrate', '.vitest'];

/**
 * The `hydrateClient` option, normalised: `false` (off), or `{ split, manifest }`. `split` (default true): every component is also an
 * entry of its own, `<dir>/<tag>.js`; `manifest` (default `components.json`): the asset that maps each tag to its module (false: none); `tags`: `{ tag: file }` for a custom element the
 * project does not compile (a library's `ion-icon`), whose module (a file that defines it) is emitted and listed like a component; `collections`:
 * packages built by `stencil build` (`['ionicons']`) whose components are compiled by stencilrs as the project's own (`buildHydrate`'s `collections`), so that they
 * share the runtime, and its hydration, with the rest; `islands` (default false): also emit the islands client (`islands-client.js`, docs/islands.md) as `islands.js`.
 */
export function hydrateClientOptions(option) {
  if (!option) return false;
  const o = option === true ? {} : option;
  if (typeof o !== 'object') throw new Error(`[stencilrs] hydrateClient must be a boolean or an object, got ${JSON.stringify(option)}`);
  const { split = true, manifest = 'components.json', dir = 'components', tags = {}, collections = [], islands = false, ...rest } = o;
  const unknown = Object.keys(rest);
  if (unknown.length) throw new Error(`[stencilrs] hydrateClient: unknown option ${unknown.map((k) => JSON.stringify(k)).join(', ')} (split, manifest, dir, tags, collections, islands)`);
  return { split: !!split, manifest: manifest === false ? false : String(manifest), dir: String(dir).replace(/^\/+|\/+$/g, ''), tags: { ...tags }, collections: [...collections], islands: !!islands };
}

/**
 * The `BUILD` flags a component module sets on the runtime's `BUILD` object (`import { BUILD } from '@stencil/core/app-data'`),
 * as `{ flag: value }`, in the order they are written. `hydrateClient` turns on what the client runtime needs to adopt server-rendered
 * nodes (`hydrateClientSide`: `s-id` / `c-id` markers, `<!--r.-->` comments, `s-sn` slots, `sty-id` styles); it wins over `buildFlags`.
 */
export function runtimeFlags({ signals = false, buildFlags = {}, hydrateClient = false, dev = false } = {}) {
  return {
    ...(signals ? { vdomSignals: true } : {}),
    ...buildFlags,
    ...(hydrateClient ? { hydrateClientSide: true } : {}),
    ...(dev ? { hotModuleReplacement: true, isDev: true } : {}),
  };
}

/**
 * A `server.watch.ignored` matcher for the given folders directly under `root`: true for the folder and
 * everything below it. A function, not a glob, so that characters in the root path (`(`, `[`, `\\` on
 * Windows) need no escaping. Vite adds it to the user's own `ignored` and to its defaults.
 */
export function watchIgnoreMatcher(root, folders) {
  const base = resolve(root).replaceAll('\\', '/').replace(/\/+$/, '');
  const dirs = folders.map((f) => `${base}/${String(f).replaceAll('\\', '/').replace(/^\.?\/+|\/+$/g, '')}`);
  return (path) => {
    const p = String(path).replaceAll('\\', '/');
    return dirs.some((d) => p === d || p.startsWith(`${d}/`));
  };
}

/**
 * The file of the bundle's hydration chunk (runtime-hydrate.js, `lazyHydration`, docs/runtime.md), relative to the output directory; null when the build has none: it
 * does not split it off (the default: it is part of the chunk that has runtime.js), or leaves hydration out.
 */
export const hydrateChunkOf = (bundle) => {
  const has = (c, file) => c.moduleIds?.some((id) => slash(id.split('?')[0]) === file);
  return Object.values(bundle).find((c) => c.type === 'chunk' && has(c, RUNTIME_HYDRATE_FILE) && !has(c, slash(RUNTIME_FILE)))?.fileName ?? null;
};

/**
 * The manifest of a `hydrateClient` build: `tags` maps each tag to the module that defines it, `imports` lists the chunks each of those
 * modules needs (static imports of chunks of this build, transitively), for preloading. Paths are relative to the output directory.
 */
export function componentManifest(bundle, files, uses = null) {
  const hydrate = hydrateChunkOf(bundle);
  const tags = {};
  const imports = {};
  const closure = (name, seen = new Set()) => {
    for (const i of bundle[name]?.imports ?? []) if (bundle[i] && !seen.has(i)) closure(i, seen.add(i));
    return seen;
  };
  const byId = new Map([...files].map(([file, tag]) => [file, tag]));
  for (const chunk of Object.values(bundle)) {
    if (chunk.type !== 'chunk' || !chunk.isEntry || !chunk.facadeModuleId) continue;
    const tag = byId.get(chunk.facadeModuleId.split('?')[0]);
    if (!tag || chunk.fileName.split('/').pop() !== `${tag}.js`) continue;
    tags[tag] = chunk.fileName;
    imports[chunk.fileName] = [...closure(chunk.fileName)];
  }
  const sorted = (o) => Object.fromEntries(Object.entries(o).sort(([a], [b]) => (a < b ? -1 : 1)));
  return JSON.stringify({ version: 1, ...(hydrate ? { hydrate } : {}), tags: sorted(tags), ...(uses ? { uses: sorted(uses) } : {}), imports: sorted(imports) }, null, 2) + '\n';
}

/**
 * @stencil/unplugin's `resolveSpecifier`, which stencilrs' ancestor walk mirrors: the file, when it is one of `wanted`, else null.
 * It is asked about every import of the build, and a few of them are base classes: only for those does it look at the disk.
 */
const resolveSpecifier = (specifier, importer, wanted) => {
  const base = resolve(dirname(importer), specifier);
  const candidates = [base, ...['.tsx', '.ts', '.js'].map((ext) => base + ext)];
  if (base.endsWith('.js')) candidates.push(base.slice(0, -3) + '.ts', base.slice(0, -3) + '.tsx');
  if (!candidates.some((c) => wanted.has(c.replaceAll('\\', '/')))) return null;
  const found = candidates.find((c) => existsSync(c) && statSync(c).isFile())?.replaceAll('\\', '/');
  return found && wanted.has(found) ? found : null;
};

/**
 * Whether every file a transpile read (`result.deps`: imported modules and tsconfigs, each with the
 * `<mtime ns>:<size>` stamp the native side saw, or null for a file that was absent) is as it was.
 * `stamps` memoises the stat calls of one build.
 */
const depsFresh = (deps, stamps) =>
  deps.every(([path, was]) => {
    let now = stamps.get(path);
    if (now === undefined) stamps.set(path, (now = stampOf(path)));
    return now === was;
  });
const stampOf = (path) => {
  const st = statSync(path, { bigint: true, throwIfNoEntry: false });
  return st?.isFile() ? `${st.mtimeNs}:${st.size}` : null;
};
/** What a transpile's result depends on besides its source: `result.deps`, and the ancestors' files, which `deps` does not list. */
const depsOf = (result) => [...result.deps, ...result.baseClasses.map((b) => [b, stampOf(b)])];

/** tsconfig `jsx`, or @stencil/unplugin's heuristic: classic `h` when the file imports it. */
const jsxFor = (code, tsconfigJsx) => {
  if (tsconfigJsx?.jsx === 'react') return { jsx: 'classic' };
  if (tsconfigJsx?.jsx === 'react-jsx' || tsconfigJsx?.jsx === 'react-jsxdev') {
    return { jsx: 'automatic', jsxImportSource: tsconfigJsx.jsxImportSource ?? '@stencil/core' };
  }
  return IMPORTS_H_RE.test(code) ? { jsx: 'classic' } : { jsx: 'automatic', jsxImportSource: '@stencil/core' };
};

const readTsconfigOptions = (root) => {
  const path = join(root, 'tsconfig.json');
  if (!existsSync(path)) return {};
  try {
    const raw = readFileSync(path, 'utf8').replace(/\/\/[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
    return JSON.parse(raw).compilerOptions ?? {};
  } catch {
    return {};
  }
};

/**
 * What a component module ends with in dev: it accepts itself, and hands its class to hmr-client.js, which applies it to the page.
 * `bundled` (Vite's bundled dev): the module has no URL of its own to be run again from (`import.meta.url` is the bundle's).
 */
const hmrSnippet = (tagName, className, bundled) =>
  `\nimport * as __stencil_core__ from '${RUNTIME_ID}';` +
  `\nimport { hot as __stencil_hot__ } from ${JSON.stringify(slash(HMR_CLIENT_FILE))};` +
  (bundled ? '' : `\n${className}.__stencil_module__ = import.meta.url;`) +
  `\nif (import.meta.hot) {` +
  `\n  import.meta.hot.accept(() => {});` +
  `\n  __stencil_hot__(__stencil_core__, ${JSON.stringify(tagName)}, ${className});` +
  `\n}`;

/** What @stencil/unplugin's `mode: 'spec-page'` passes to `transpileSync` (transformStencil). */
const SPEC_PAGE_OPTIONS = {
  componentExport: null,
  componentMetadata: 'compilerstatic',
  coreImportPath: '@stencil/core/testing',
  style: null,
};

/**
 * @param {import('@stencil/unplugin').StencilPluginOptions & { signals?: boolean, buildFlags?: Record<string, boolean>, fallback?: boolean, watchIgnore?: false | string[], deferWatch?: boolean | { idle?: number, cap?: number }, verbose?: boolean, css?: { targets?: string | string[] | Record<string, number> | false, minify?: boolean | 'whitespace' | 'stencil', transform?: (css: string, file: string) => string | undefined | Promise<string | undefined>, sass?: Record<string, unknown>, cache?: boolean | 'memory' }, dts?: boolean | { fileName?: string, standalone?: boolean }, typecheck?: boolean | { tsconfig?: string, bin?: 'tsgo' | 'tsc' | 'tsrs' | 'tsc-rs' }, resolveImports?: boolean, componentExport?: 'customelement' | 'ssr', hydrateClient?: boolean | { split?: boolean, manifest?: string | false, dir?: string, islands?: boolean }, foldRuntimeFlags?: boolean | { dirs?: string[] }, runtime?: 'stencil' | 'stencilrs', runtimeFeatures?: false | 'all' | 'auto' | 'client' | { server?: boolean, hydrate?: boolean, resume?: boolean, light?: boolean, signals?: boolean, vnode?: boolean, hot?: boolean }, stringRenderer?: boolean | { ssrRender?: boolean }, intlCache?: boolean, lazyHydration?: boolean }} [options]
 *   dts (default false): emit `components.d.ts` with the build output. `true`, or `{ fileName }`,
 *   a path inside the output directory (default `components.d.ts`). `standalone: true` writes declarations that need nothing
 *   from `@stencil/core` (for a consumer that is not a Stencil app): elements extend `HTMLElement`, no `declare module "@stencil/core"`.
 *   typecheck (default false): run `tsgo` (else `tsc`) `--noEmit` against the project's tsconfig in a child process, beside the
 *   build; a type error fails the build. In dev and watch it runs in the background and logs. See vite-typecheck.js and the README.
 *   buildFlags: overrides for the runtime's `BUILD` flags, which `stencil build` computes from the project and a
 *   Vite build leaves at their defaults (all features on, `hydrateClientSide` too). A client-only library
 *   sets `{ hydrateClientSide: false }`, as `stencil build` does without a hydrate output target.
 *   `{ hydrateClientSide: 'auto' }` (folded builds): on only when the project shows it server-renders (docs/vite-plugin.md).
 *   foldRuntimeFlags (default true: `FOLD_RUNTIME_FLAGS_DEFAULT` in vite-fold.js; production client builds, the default runtime; not dev, ssr or spec-page):
 *   compute the `BUILD` flags from the project's components, as `stencil build` does, and serve them as constants, so the bundle drops the runtime
 *   features no component uses (vite-fold.js, docs/vite-plugin.md). `false`: the unfolded output (every flag on, set by the components at run time).
 *   `{ dirs }`: the folders (relative to the Vite root, default `src`) to scan; local modules and aliased or workspace sources the bundle imports are
 *   followed as well. When the component set is uncertain (a file neither stencilrs nor Stencil's compiler can read, a package of prebuilt components
 *   sharing the runtime), every flag stays on and one warning names the files. `buildFlags` and `hydrateClient` still apply on top.
 *   css: the component stylesheet pipeline (vite-css.js). `targets`: the browsers lightningcss lowers for and
 *   prefixes: a browserslist query (string or array), lightningcss' targets object, or false for none; the default
 *   is what `stencil build`'s `autoprefixCss` targets. `minify`: true (lightningcss' own: shortens values), 'whitespace' (default in a build: what
 *   `stencil build` ships, values as authored), false (default in dev).
 *   `sass`: options for Sass' `compileString` (`silenceDeprecations`, `loadPaths`, `quietDeps`, ...).
 *   `cache` (default true): a stylesheet's result is reused while it and every file Sass loaded for it are unchanged (content hashes),
 *   so a watch rebuild recompiles only what an edit touched; the Sass step is also kept in node_modules/.cache/stencilrs. 'memory': no disk; false: none.
 *   lazyHydration (default false; `runtime: 'stencilrs'`, production browser builds): hydration and resuming become a chunk of their own (runtime-hydrate.js),
 *   loaded only by a page that has server-rendered hosts, so a client-only page loads about 22% less. Off: they are part of the runtime and the output is as it was
 *   without the option. Tags of a server-rendered page are then defined when the chunk has loaded. Writes `stencilrs-hydrate.json` (docs/runtime.md, "Hydration chunk").
 *   signals (default false): TC39 signals (`@popcorn245/stencilrs/signals`; docs/signals.md). `signal-polyfill` ships with stencilrs (the project's own
 *   copy is used if it has one), and `signals.js` is added to every component module, so a signal passed to a template is bound on the
 *   stencilrs runtime. Without it, importing `@popcorn245/stencilrs/signals` fails the build.
 *   hydrateClient (default false): a browser build that hydrates the server's html (`buildHydrate`, `renderToString`): sets the runtime's
 *   `BUILD.hydrateClientSide` (the one `buildFlags: { hydrateClientSide: false }` turns off), and, in a production build, emits every component
 *   as a module of its own, `components/<tag>.js` (importing it defines the tag), with `components.json` mapping tag to module and to the
 *   shared chunks it imports. `{ split: false }`: the flag only; `{ manifest, dir }`: the manifest's file name (false: none), the folder.
 *   runtimeFeatures (default `'auto'`, `runtime: 'stencilrs'` production browser builds; docs/runtime.md): which optional parts of the runtime the bundle keeps. `'auto'`: the ones the
 *   build's own modules use (components' encapsulation, `h()`, spreads, functional components, signals), plus `hydrate` and `resume`, never `server` or `hot`; `'client'`: `'auto'` without
 *   `hydrate` and `resume`, for an app no server renders;
 *   a module the plugin cannot read counts as using what it might. `false` or `'all'`: the whole runtime. `{ server, hydrate, resume, light, signals, vnode, hot }`: each
 *   `false` drops that part (one left out stays on); `light: false` with a component that is not shadow DOM fails the build.
 *   stringRenderer (default false, `runtime: 'stencilrs'`): an SSR build (`vite build --ssr`) also writes the variant of the server bundle for the DOM-free
 *   string renderer (runtime-string.js) to `<outDir>/string/`, for `createRenderer(load, { renderer: 'string' })` (docs/runtime.md, Server rendering).
 *   Eligible components of that variant get a compiled `static __ssr` (used by the string renderer's `singlePass`, on by default); `stringRenderer: { ssrRender: false }`
 *   or `STENCILRS_SSR_RENDER=0` leaves it out.
 *   resolveImports (default true): component metadata as a full `stencil build` computes it,
 *   following relative imports for prop types and defaults. false: exactly what Stencil's
 *   single-file transpileSync (and so @stencil/unplugin) produces.
 */
export function stencilrs(options = {}) {
  const { signals = false, fallback = true, watchIgnore = DEFAULT_WATCH_IGNORE, deferWatch = true, verbose = false, dts = false, resolveImports = true, componentExport = 'customelement', buildFlags = {}, foldRuntimeFlags: foldOption, hydrateClient: hydrateClientOption = false, lazy: lazyOption, css: cssOptions = {}, styleModes: styleModesOption, typecheck = false, runtime = 'stencil', runtimeFeatures: runtimeFeaturesOption, stringRenderer = false, intlCache: intlCacheOpt, lazyHydration = false, pages: pagesOption = false, ...stencilOptions } = options;
  const intlCache = intlCacheOption(intlCacheOpt);
  if (componentExport !== 'customelement' && componentExport !== 'ssr') {
    throw new Error(`[stencilrs] componentExport must be 'customelement' or 'ssr', got ${JSON.stringify(componentExport)}`);
  }
  const ssr = componentExport === 'ssr';
  // `runtimeFeatures`: `{ mode: 'all' | 'auto' | 'explicit', features? }` (runtime-features.js). Active in a production browser build of the stencilrs runtime (`config`).
  const featureOption = parseRuntimeFeaturesOption(runtimeFeaturesOption);
  let featuresMod = null;
  let featureScan = null;
  let featuresOn = false;
  let featuresChosen = null; // a promise of this build's features, made when the runtime module is first transformed (`chooseFeatures`)
  let buildInput = null;
  // `runtimeFeatures`: the features the build needs. 'auto' loads the build's modules (`this.load` runs each one's transform, which fills `featureScan`) from its entries,
  // without waiting for the runtime itself, whose transform is what asks: the constants must be literals before the bundler tree-shakes the runtime.
  const chooseFeatures = (ctx) => {
    featuresChosen ||= (async () => {
      featuresMod ??= await import('./runtime-features.js');
      featureScan ??= new featuresMod.FeatureScan();
      const { mode, features } = featureOption;
      let chosen, opts = null;
      if (mode === 'all') chosen = featuresMod.allFeatures();
      else {
        // 'auto', 'client', and 'explicit' (for fine-grained internal runtime opts)
        const entries = [].concat(typeof buildInput === 'string' ? [buildInput] : Object.values(buildInput ?? {})).filter((id) => typeof id === 'string');
        const seen = await featuresMod.walkModules(entries, splitFiles, async (from, seen) => {
          let id = from;
          if (!isAbsolute(id) && !id.startsWith('\0')) id = (await ctx.resolve(id, undefined, { isEntry: true, skipSelf: false }))?.id;
          if (!id || seen.has(id) || OWN_RUNTIME_FILES.has(id.split('?')[0])) return [];
          seen.add(id);
          const info = await ctx.load({ id, resolveDependencies: true });
          return [...info.importedIds, ...info.dynamicallyImportedIds];
        });
        chosen = mode === 'explicit'
          ? featuresMod.allFeatures(features)
          : featuresMod.autoRuntimeFeatures(featureScan.features(seen), { client: mode === 'client', signals });
        opts = featureScan.opts(seen, { vnode: chosen.vnode, light: chosen.light, signals: chosen.signals });
      }
      if (verbose) ctx.info?.(`[stencilrs] runtimeFeatures (${mode}): ${Object.entries(chosen).map(([k, v]) => `${k} ${v ? 'on' : 'off'}`).join(', ')}`);
      return { chosen, opts };
    })();
    return featuresChosen;
  };
  if (stringRenderer && runtime !== 'stencilrs') throw new Error(`[stencilrs] stringRenderer needs runtime: 'stencilrs'`);
  // `pages` (docs/pages.md): after the SSR build wrote the string variant, every @Page is prerendered into shells (pages-build.js).
  const pages = pagesOption ? (pagesOption === true ? {} : pagesOption) : null;
  if (pages) {
    if (runtime !== 'stencilrs') throw new Error(`[stencilrs] RS_PAGE_RUNTIME: pages needs runtime: 'stencilrs' (@Page renders with the stencilrs runtime's string renderer)`);
    if (!stringRenderer) throw new Error(`[stencilrs] pages needs stringRenderer: true: shells are rendered by the string renderer`);
    const unknown = Object.keys(pages).filter((k) => !['template', 'out', 'onError', 'strict', 'hydrateChunk', 'holeStride', 'concurrency', 'compress', 'entry', 'lazyDefine', 'prefetch'].includes(k));
    if (![undefined, false, true, 'chunks'].includes(pages.prefetch)) throw new Error(`[stencilrs] pages.prefetch: true, false or 'chunks', not ${JSON.stringify(pages.prefetch)}`);
    if (unknown.length) throw new Error(`[stencilrs] pages: unknown option ${unknown.map((k) => JSON.stringify(k)).join(', ')} (template, out, onError, strict, hydrateChunk, holeStride, concurrency, compress, entry, lazyDefine, prefetch)`);
  }
  // `stringRenderer`: this plugin is the one of the second build, which writes the string variant (vite-string.js).
  let stringVariant = false;
  let stringBuild = null;
  // `foldRuntimeFlags` (vite-fold.js): on by default for a production client build, `false` opts out, `{ dirs }` the folders (relative to the Vite root, default `src`).
  const { enabled: foldRuntimeFlags, dirs: foldDirs } = parseFoldRuntimeFlagsOption(foldOption);
  let foldMod = null;
  let resolvedConfig = null;
  let foldScanner = null; // made on the first folding `buildStart`, once the options of `transform` are known
  const transpileOptionsOf = (code, file) => ({ file, resolveImports, componentExport, useDefineForClassFields, sourceMap: wantSourceMap, ...(specPage ? SPEC_PAGE_OPTIONS : {}), ...jsxFor(code, tsconfigJsx) });
  // `runtime: 'stencilrs'`: what `transform` compiles a component of the browser with.
  const fineOptionsOf = (code, file, pageServer = false) => ({ file, resolveImports, componentExport: 'stencilrs', useDefineForClassFields, pageServer, ...jsxFor(code, tsconfigJsx) });
  const clientOptionsOf = (code, file) => (runtime === 'stencilrs' && !ssr && !specPage ? fineOptionsOf : transpileOptionsOf)(code, file);
  let foldScanned = new Set();
  let foldActive = false; // this build folds: components write no flags, the app-data module has them (all on when the scan cannot vouch for the set)
  let foldAllOn = null;
  let foldPending = null; // this build's scan, until it has decided `foldedFlags`
  let entryFiles = [];
  const hydrateClient = hydrateClientOptions(hydrateClientOption);
  if (hydrateClient && ssr) throw new Error(`[stencilrs] hydrateClient is the browser build: it cannot be combined with componentExport: 'ssr'`);
  // `lazy` (vite-lazy.js, lazy-client.js): a client build (of either runtime) that loads each tag's module when the tag appears.
  // Left undefined, it is decided per build (`stencilrs:lazy`'s `configResolved`, vite-lazy-default.js): `'auto'` for an app build with pages.
  let lazy = parseLazyOption(lazyOption);
  const lazyByDefault = lazyOption === undefined && !ssr && !hydrateClient && stencilOptions.mode !== 'spec-page';
  let serverEnvironment = false; // the default is the browser's: a server environment of `vite build --app` takes no part
  let lazyMod = null;
  if (lazy && ssr) throw new Error(`[stencilrs] lazy needs the browser build (not componentExport: 'ssr')`);
  if (lazy && hydrateClient) throw new Error(`[stencilrs] lazy and hydrateClient are two ways to split the client: use one (hydrateClient.split is the one for server-rendered html)`);
  const lazyActive = () => !!lazy && isBuild && !isDev && !specPage && !viteSsrBuild && !(lazyByDefault && serverEnvironment);
  // `hydrateClient.split` / `lazy`: the component files of this build (file -> tag), each emitted as an entry chunk of its own.
  const splitFiles = new Map();
  const emitSplit = (ctx, file, tag) => {
    const perTag = hydrateClient?.split ? hydrateClient : lazy;
    if (!perTag || (perTag === lazy && !lazyActive()) || isDev || specPage || splitFiles.get(file) === tag) return;
    splitFiles.set(file, tag);
    ctx.emitFile({ type: 'chunk', id: file, fileName: `${perTag.dir ? perTag.dir + '/' : ''}${tag}.js`, preserveSignature: 'strict' });
  };
  // `lazy`: the candidate custom element names each compiled file's templates write (file -> names), and the manifest of the last build.
  const scannedTags = new Map();
  // `lazy`: each compiled component file's `@Method` names (file -> names), for the loader's stubs (lazy-client.js, the manifest's `m`).
  const methodsOf = new Map();
  const noteMethods = (file, component) => (component?.methods?.length ? methodsOf.set(file, component.methods.map((m) => m.name)) : methodsOf.delete(file));
  // The page graph (page-graph.js): the source of each TypeScript module, kept (a watch rebuild may not transform it again), read only if the build has @Page or `lazy.usage`.
  const graphSources = new Map();
  let lazyManifest = null;
  // `lazy: 'auto'` (vite-lazy-plan.js): the page graph and the chunk plan made from it at `buildEnd`, before chunking.
  let lazyGraph = null;
  let chunkPlan = null;
  const planLazy = async (ctx) => {
    const { buildPageGraph } = await import('./page-graph-build.js');
    lazyGraph = buildPageGraph(ctx, { sources: graphSources, files: splitFiles, usage: lazy.usage, root, html: true });
    if (!lazyGraph || !Object.keys(lazyGraph.records).length) return;
    const { planChunks, reach } = await import('./vite-lazy-plan.js');
    const importsOf = (id) => ctx.getModuleInfo(id)?.importedIds ?? [];
    // What the entry imports is loaded before any tag: it stays where it is.
    const entries = [...ctx.getModuleIds()].filter((id) => ctx.getModuleInfo(id)?.isEntry && !splitFiles.has(id));
    const skip = new Set(entries.flatMap((id) => [...reach(id, importsOf)]));
    // Nor is the runtime a component's bytes: it is chunked as without a plan.
    for (const id of ctx.getModuleIds()) if (OWN_RUNTIME_FILES.has(id.split('?')[0]) || id.includes('/node_modules/@stencil/core/')) skip.add(id);
    chunkPlan = planChunks({
      files: splitFiles,
      records: lazyGraph.records,
      seen: new Set(Object.keys(lazyGraph.usage)),
      uses: lazyMod.tagUses(ctx, splitFiles, new Map(scannedTags), runtime === 'stencil'),
      importsOf,
      dynamicOf: (id) => ctx.getModuleInfo(id)?.dynamicallyImportedIds ?? [],
      sizeOf: (id) => ctx.getModuleInfo(id)?.code?.length ?? 0,
      skip,
      minSize: lazy.group || 0,
    });
    chunkPlan.skip = skip;
  };
  let lazyBase = '/';
  const htmlScripts = new Set();
  // `hydrateClient.collections`: a collection's components, as decorated source served at a virtual path (file -> code) and the file they came from.
  const collectionSource = new Map();
  const collectionOrigin = new Map();
  let collectionRoots = [];
  const loadCollections = async () => {
    collectionSource.clear();
    collectionOrigin.clear();
    collectionRoots = hydrateClient ? hydrateClient.collections.map((n) => `/node_modules/${n}/`) : [];
    if (!hydrateClient?.collections.length || isDev || specPage) return [];
    const { readCollections } = await import('./ssr-collection.js'); // only a `hydrateClient.collections` build reads them
    const found = readCollections(root, hydrateClient.collections);
    for (const c of found) {
      collectionSource.set(c.file, c.code);
      collectionOrigin.set(c.file, c.origin);
    }
    return found;
  };
  const emitExtraTags = async (ctx) => {
    if (hydrateClient?.islands) ctx.emitFile({ type: 'chunk', id: fileURLToPath(new URL('./islands-client.js', import.meta.url)), fileName: 'islands.js', preserveSignature: 'strict' });
    if (hydrateClient) for (const c of await loadCollections()) emitSplit(ctx, c.file, c.tagName);
    for (const [tag, file] of Object.entries((hydrateClient || lazy)?.tags ?? {})) {
      const resolved = await ctx.resolve(file, undefined, { skipSelf: true });
      if (!resolved) ctx.error(`[stencilrs] ${hydrateClient ? 'hydrateClient' : 'lazy'}.tags: cannot resolve ${JSON.stringify(file)} for <${tag}>`);
      emitSplit(ctx, resolved.id, tag);
    }
  };
  const dtsFileName = dts ? (typeof dts === 'object' && dts.fileName) || 'components.d.ts' : null;
  // Component source files seen by this build, for the declaration file.
  const dtsSources = new Map();
  // What each was analysed to, kept while its source and the files the analysis read are unchanged: a watch rebuild analyses what an edit touched.
  const dtsAnalyses = new Map();
  /** `generateTypes`' modules: every component file of this build with its analysis, the ones not known yet analysed at once on every core. */
  const analyzedModules = async (options) => {
    const known = (file, source) => {
      const a = dtsAnalyses.get(file);
      return a?.source === source && depsFresh(a.deps, stamps);
    };
    const todo = [...dtsSources].filter(([file, source]) => !known(file, source));
    if (verbose) logger?.info(`[stencilrs] ${dtsFileName}: analysed ${todo.length} of ${dtsSources.size} component file(s)`);
    const results = await transpileMany(todo.map(([file, source]) => ({ source, options: { ...options, file } })));
    todo.forEach(([file, source], i) => {
      const r = results[i];
      if (r.error) dtsAnalyses.delete(file); // `generateTypes` analyses it itself, and reports
      else dtsAnalyses.set(file, { source, deps: depsOf(r), components: r.components, diagnostics: r.diagnostics });
    });
    return [...dtsSources].map(([file, source]) => ({ file, source, components: dtsAnalyses.get(file)?.components, diagnostics: dtsAnalyses.get(file)?.diagnostics }));
  };
  const specPage = stencilOptions.mode === 'spec-page';
  // `docs`, `types`, `include` and `exclude` are done here (vite-project.js), without @stencil/unplugin. It is loaded up front,
  // and compiles every TypeScript file we don't (as it did before it was lazy), only when the project has something this
  // can't do (CSS-only components, a stencil.config that can't be loaded): `project.unsupported`, known once it has been scanned.
  let needsUnplugin = false;
  const hasUserFilter = !!(stencilOptions.include || stencilOptions.exclude);
  let userFilter = null;
  const ensureUserFilter = async () => (userFilter ??= (await import('./vite-filter.js')).createFileFilter(stencilOptions.include ?? [/\.tsx?$/], stencilOptions.exclude ?? ['node_modules/**']));
  // One line, once, when a file goes to Stencil because the order of a union in it depends on the whole program.
  let logger = null;
  let isServe = false;
  const unionHint = createUnionOrderHint(() => logger, { serve: () => isServe });
  // The project scan and the docs generators (vite-project.js, vite-docs.js: 64 KB) are imported by the first call that needs them, and only
  // by a build that has `docs`, `types`, `include` or `exclude`. The facade has the scan's own API (`unsupported` and `manifestJson` are read after `start`).
  const project = stencilOptions.docs || stencilOptions.types || hasUserFilter ? lazyProject({ stencil: stencilOptions, resolveImports, onUnported: unionHint.note, sassCss: (source, file) => loadCss.sassCss(source, file) }) : null;
  const DOCS_ID = '@stencil/unplugin/docs';
  const DOCS_MODULE = '\0stencil-docs:';
  const notifyDocsChanged = (server) => {
    const mod = server.moduleGraph.getModuleById?.(DOCS_MODULE) ?? server.moduleGraph.idToModuleMap?.get(DOCS_MODULE);
    if (mod) server.moduleGraph.invalidateModule(mod, new Set(), Date.now(), true);
    server.ws.send({ type: 'custom', event: 'stencil:docs-update' });
  };
  let foldFlags = !specPage;
  // `foldRuntimeFlags`: the whole project's `BUILD` flags as constants (vite-fold.js), set in `buildStart` of a production client build.
  let foldedFlags = null;
  let foldWarnHydration = false;
  let isBuild = false;
  let viteSsrBuild = false;
  let resolveAliases = [];
  let isDev = stencilOptions.dev ?? false;
  let root = process.cwd();
  let cacheDir = '';
  let devBase = '';
  // In dev the client runtime is pre-bundled, so the transform below never sees it, and Vite would run `stripLiteral` over it twice for the one
  // `new URL(".", import.meta.url)`: in the optimizer, and again in `vite:asset-import-meta-url` over the bundle it wrote. This plugin (before
  // Vite's own in the optimizer) writes the directory as `new URL("stencilrs-dir:<path relative to deps/>", '' + import.meta.url)`; neither
  // Vite pattern matches that, and `transform` turns the path into the URL Vite's dev plugin would write (`devUrlOfDir`) when the file is served.
  // Vite also adds the directory to `safeModulePaths`: that set is read for an exact file path only, and nothing fetches the directory itself.
  const runtimeBaseUrlOptimizerPlugin = () => ({
    name: 'stencilrs:runtime-base-url',
    transform: {
      filter: { id: STENCIL_DIST_RE },
      handler(code, id) {
        // The pre-bundled runtime of the dev server: the hydration order patch (client-patches.js) as in a build, and the base URL.
        let out = applyClientRuntimePatches(code, id);
        if (lazy?.dev) out = applyLazyRuntimePatch(out, id);
        if (out.includes(STENCIL_BASE_URL)) {
          const dir = relative(join(cacheDir, 'deps'), dirname(id)).replaceAll('\\', '/');
          out = out.replaceAll(STENCIL_BASE_URL, `new URL(${JSON.stringify(DIR_PREFIX + dir)}, '' + import.meta.url)`);
        }
        return out === code ? null : { code: out, map: null };
      },
    },
  });
  // `fileToDevUrl` of Vite: `/rel` inside the root, `/@fs/<abs>` outside it, behind the base.
  const devUrlOfDir = (rel) => {
    const abs = resolve(cacheDir, 'deps', rel).replaceAll('\\', '/');
    const rootSlash = root.replaceAll('\\', '/').replace(/\/?$/, '/');
    const moduleUrl = abs === rootSlash.slice(0, -1) ? '/' : abs.startsWith(rootSlash) ? '/' + abs.slice(rootSlash.length) : '/@fs/' + abs.replace(/^\/+/, '');
    return devBase ? devBase.replace(/\/$/, '') + moduleUrl : moduleUrl;
  };
  // Vite 8's `experimental.bundledDev` (docs/vite-plugin.md, "Bundled dev mode"): the dev server serves a Rolldown bundle. Vite then runs no
  // `handleHotUpdate`, and its file watcher leaves the root alone; Rolldown watches the files of the bundle and calls `watchChange` for them.
  let bundledDev = false;
  let devServer = null; // bundled dev only
  // Rolldown watches what is a module of the bundle, and what is named here: a type's file is neither.
  const watchDeps = (ctx, deps) => {
    if (!bundledDev) return;
    for (const [file, stamp] of deps ?? []) if (stamp && !file.endsWith('.json')) ctx.addWatchFile(file);
  };
  let tsconfigJsx = null;
  // A tsconfig with `useDefineForClassFields: false` (Stencil projects set it, so that a @Prop default is a
  // plain assignment) is honoured as Stencil does: stencilrs emits the initializers as constructor
  // assignments after `__registerHost()`. Left as class fields, Vite's own TypeScript transform (which
  // reads the same tsconfig) would move them into the constructor ahead of it, and no prop would keep
  // its default.
  let useDefineForClassFields = true;
  let wantSourceMap = true;
  const fileToTag = new Map();
  // A watch rebuild runs `transform` for every module again, changed or not (Rolldown and Rollup both do).
  // What a component compiled to is kept, keyed by module id, and reused while the module's exact source and
  // every file the compile read (`resolveImports`: imported modules, tsconfigs) are unchanged. Only clean results
  // are kept (no diagnostics, not the fallback), so a reused one has nothing to replay but the result.
  const memo = new Map();
  // The same for `runtime: 'stencilrs'`: also what the compile told the rest of the build (`runtimeFeatures`, `lazy`), which a reused result tells again.
  const fineMemo = new Map();
  const reuseFine = (ctx, key, source, file) => {
    const kept = fineMemo.get(key);
    if (!kept || kept.source !== source || !depsFresh(kept.deps, buildStamps ? stamps : new Map())) return null;
    watchDeps(ctx, kept.deps);
    if (featuresOn) featureScan?.reuse(file, kept.uses);
    if (kept.tags) scannedTags.set(file, kept.tags);
    if (!kept.tagName) return kept.result; // JSX outside components
    counts.reused++;
    handled.add(file);
    for (const base of kept.baseClasses) {
      baseClasses.add(base);
      ctx.addWatchFile(base);
    }
    fileToTag.set(file, kept.tagName);
    if (lazy && lazyMod) emitSplit(ctx, file, kept.tagName);
    return kept.result;
  };
  // Dev: what each component module was compiled from, for an edit of a file it does not import at run time (`hotUpdate`): module id -> its source, options
  // and output; the files its types were read from, and the ones its base classes are in -> the ids of the components.
  const compiled = new Map();
  const readBy = new Map();
  const inheritedBy = new Map();
  const noteCompiled = (id, source, options, result) => {
    if (!isServe) return;
    compiled.set(id, { source, options, code: result.code });
    const link = (map, file) => map.get(file)?.add(id) ?? map.set(file, new Set([id]));
    for (const [file, stamp] of result.deps ?? []) if (stamp && !file.endsWith('.json')) link(readBy, posix(file));
    for (const file of result.baseClasses) link(inheritedBy, posix(file));
  };
  // `fs.stat` results of the current build, for `depsFresh`.
  let stamps = new Map();
  const runtimeByDir = new Map();
  let buildStamps = false; // a dev server has no build boundary to reset them at
  // Per build (reset in `buildStart`): compiled now, reused from the memo, left to Stencil's compiler.
  const counts = { stencilrs: 0, reused: 0, stencil: 0 };
  // The project's stylesheets and whether each mentions a virtual global stylesheet import (see `scanStyleFiles`):
  // scanned on the first build that needs it, then kept up to date by `watchChange` / the dev server's watcher / `load`.
  let styleScan = null;
  let styleScanHasVirtual = false;
  // The dev server's scan runs in the background (see `buildStart`): a promise until it is done.
  let styleScanPending = null;
  // `typecheck`: a child-process `tsgo` / `tsc --noEmit` (vite-typecheck.js). A build starts it at `buildStart` and awaits it
  // before the bundle is written (after `components.d.ts` is written when `dts` is on); a dev server and a watch rebuild
  // run it in the background and log the verdict.
  const checker = lazyTypecheck(() => root, typecheck);
  let checkTimer = null;
  let deferCheck = false; // `dts` + a written build: the check starts in `writeBundle`
  let checkDev = false; // dev server or `vite build --watch`: report, never block
  // `deferWatch`: true from `config` until the page has loaded (`deferWatchFor`); while true, `deferred` hides the root's files.
  let deferring = false;
  let deferRoot = '';
  let watchedFromStart = new Set(); // the config file's dependencies and `publicDir`: watched at once, as Vite asks
  let envDir = '';
  let stopDeferring = () => {};
  const afterFirstPage = []; // work of `buildStart` that no page waits for
  const posix = (p) => String(p).replaceAll('\\', '/');
  const deferred = (path) => {
    if (!deferring) return false;
    const p = posix(path);
    if (!p.startsWith(`${deferRoot}/`)) return false; // the root itself, and anything outside it, is not ours to hide
    for (const w of watchedFromStart) if (p === w || p.startsWith(`${w}/`)) return false;
    // `.env`, `.env.local`, `.env.<mode>`: directly in `envDir`, which may be the root
    return !(p.startsWith(`${envDir}/.env`) && !p.slice(envDir.length + 1).includes('/'));
  };
  /**
   * Ends the deferral once the page has loaded: no request in flight for `idle` ms (200), or `cap` ms (5000) after the server
   * starts when no request comes (a health check, a user who has not opened the page, middleware mode behind another server).
   * Then the root is added to the watcher again, without the hiding. Sass and the project scan (`afterFirstPage`) also wait for
   * a page that is still loading at `cap`, for up to a minute: they would take the server's time from it. A file saved meanwhile is not reported until its next
   * save: the crawl has not seen it (`ignoreInitial`), and no event was due.
   */
  const deferWatchFor = (server) => {
    if (!deferring) return;
    const { idle = 200, cap = 5000 } = typeof deferWatch === 'object' ? deferWatch : {};
    let inflight = 0;
    let idleTimer;
    let last = 0; // when a request last came or ended
    let closed = false;
    let pageLoaded = false;
    const end = () => {
      stopDeferring();
      deferring = false;
      server.watcher.add(server.config.root);
      afterPage(Date.now() + 60_000);
    };
    const afterPage = (until) => {
      if (closed) return;
      const quiet = Date.now() - last;
      if (quiet < idle && Date.now() < until) return void setTimeout(afterPage, idle - quiet, until).unref();
      pageLoaded = true;
      // The first edit of a stylesheet should not wait for Sass to load: 0.4 s, and nothing loaded it if the cache had every stylesheet.
      const sheet = [...cssFileToIds.values()].map(([id]) => parseStencilCssId(id).file).find((f) => /\.s[ac]ss$/.test(f));
      if (sheet && server.httpServer) void loadCss.warm(sheet);
      for (const work of afterFirstPage.splice(0)) work().catch((e) => logger?.error(`[stencilrs] ${e.message}`));
    };
    const capTimer = setTimeout(end, cap);
    capTimer.unref();
    stopDeferring = () => {
      clearTimeout(capTimer);
      clearTimeout(idleTimer);
      stopDeferring = () => {};
    };
    server.middlewares.use((req, res, next) => {
      if (pageLoaded) return next();
      last = Date.now();
      inflight++;
      clearTimeout(idleTimer);
      res.once('close', () => {
        last = Date.now();
        if (--inflight > 0 || !deferring) return;
        idleTimer = setTimeout(end, idle);
        idleTimer.unref();
      });
      next();
    });
    // Middleware mode has no `httpServer` to close: the server's own `close` stops the timers.
    const close = server.close;
    server.close = () => ((closed = true), stopDeferring(), close.call(server));
  };

  const reportCheck = (r) => {
    if (!r || r.killed) return;
    if (r.ok) logger?.info(`[stencilrs] typecheck passed (${r.name})`, { timestamp: true });
    else logger?.error(checker.formatFailure(r), { timestamp: true });
  };
  const checkInBackground = () => {
    checker.start().then(reportCheck, (e) => logger?.error(e.message, { timestamp: true }));
  };
  /** Await the running check; a type error fails the build with the checker's output. */
  const awaitCheck = async (ctx) => {
    const r = await checker.wait();
    if (r && !r.ok && !r.killed) ctx.error(checker.formatFailure(r));
  };
  const stopCheck = () => {
    clearTimeout(checkTimer);
    checker.stop();
  };
  const TS_FILE_RE = /\.(?:[cm]?tsx?|json)$/;
  // After a change to a TypeScript file or a tsconfig: once edits settle, and a run still going is killed for the new one.
  const recheck = (file) => {
    if (!TS_FILE_RE.test(file) || file.includes('/node_modules/') || file.includes('\\node_modules\\')) return;
    clearTimeout(checkTimer);
    checkTimer = setTimeout(checkInBackground, 300);
  };
  const styleKey = (file) => file.split('?')[0].replaceAll('\\', '/');
  const noteStyle = (file, event) => {
    if (!styleScan) return false;
    const key = styleKey(file);
    const prev = styleScan.get(key);
    if (event === 'delete') {
      styleScan.delete(key);
      if (prev) styleScanHasVirtual = [...styleScan.values()].some(Boolean);
      return false;
    }
    const mentions = mentionsVirtualGlobalImport(file);
    styleScan.set(key, mentions);
    if (mentions) styleScanHasVirtual = true;
    else if (prev) styleScanHasVirtual = [...styleScan.values()].some(Boolean);
    return mentions;
  };
  // The project has Sass stylesheets: start loading the Sass package now, off the critical path (see `preloadSass`).
  const preloadSass = () => {
    if (!styleScan) return;
    for (const key of styleScan.keys()) if (/\.s[ac]ss$/.test(key)) return void loadCss?.preloadSass(isBuild);
  };
  // Files stencilrs compiled: @stencil/unplugin must not transform its output again.
  const handled = new Set();
  const fallbackPlugin = createFallback(stencilOptions, (id) => id.startsWith(BASE_PREFIX) || handled.has(id.split('?')[0].replaceAll('\\', '/')));
  // Files ancestor classes were read from, served as base-class virtual modules.
  const baseClasses = new Set();
  // Component stylesheets served here.
  const serveCss = true;
  const loadCss = createCssPipeline(cssOptions);
  // For HMR, as @stencil/unplugin's cssRealToVirtualIds.
  const cssFileToIds = new Map();
  const cssWithDeps = new Set(); // ids of stylesheets that load others (Sass partials), for Vitest's cache
  const trackCss = (file, id) => {
    const key = posix(file);
    if (!cssFileToIds.has(key)) cssFileToIds.set(key, new Set());
    cssFileToIds.get(key).add(id);
  };

  // Dev: which tags the open pages show (vite-hot.js, loaded with the first edit of a stylesheet).
  let hot = null;
  let hotServer = null; // `server.restart()` may keep the plugin

  /**
   * Compiles every stylesheet a changed file is in and sends each to the page as it is done (`stencil:hmr-style`: `{ tagName, mode, encapsulation, css }`),
   * the ones of elements on screen first. Resolves to the ids that did not come out as plain text, for their components to load again.
   */
  const restyled = new Map(); // id -> the newest run that compiles it: of two quick saves the first stops
  let restyleRun = 0;
  const restyle = async (file, server) => {
    const run = ++restyleRun;
    const ids = [...cssFileToIds.get(file)];
    for (const id of ids) restyled.set(id, run);
    if (hotServer !== server) [hot, hotServer] = [null, server];
    hot ??= import('./vite-hot.js').then((mod) => ({ ...mod, askLive: mod.createLive(server) }));
    const { MANY, askLive, moveToFront, drain } = await hot;
    const stopAsking = ids.length > MANY ? askLive((live) => moveToFront(ids, (id) => live.has(parseStencilCssId(id).tag))) : null;
    const failed = [];
    loadCss.newBuild(); // a partial they share is hashed once
    await drain(ids, async (id) => {
      if (restyled.get(id) !== run) return;
      let css = null;
      try {
        const m = /^export default \(\) => ("(?:[^"\\]|\\.)*");?$/s.exec((await loadCss(id, isDev))?.code);
        if (m) css = JSON.parse(m[1]);
      } catch {} // a stylesheet that does not compile: the module load reports it
      if (restyled.get(id) !== run) return;
      restyled.delete(id);
      const { tag: tagName, encapsulation, mode } = parseStencilCssId(id);
      if (css === null) failed.push(id);
      else server.ws.send({ type: 'custom', event: 'stencil:hmr-style', data: { tagName, mode, encapsulation, css } });
    });
    stopAsking?.();
    if (restyleRun === run) loadCss.endBuild();
    loadCss.flushSoon();
    return failed;
  };

  /**
   * A stylesheet's module under bundled dev. It accepts itself, so that Rolldown does not run the component's module again for it, which renders every
   * instance anew; the page gets the text as it does without bundled dev (`stencil:hmr-style`), from here: a change to a file of it loads it again.
   */
  const hotStyle = (id, code) => {
    const m = /^export default \(\) => ("(?:[^"\\]|\\.)*");?$/s.exec(code);
    if (!m) return code; // not plain text: the component loads it
    const { tag: tagName, encapsulation, mode } = parseStencilCssId(id);
    devServer?.ws.send({ type: 'custom', event: 'stencil:hmr-style', data: { tagName, mode, encapsulation, css: JSON.parse(m[1]) } });
    return `${code}\nif (import.meta.hot) import.meta.hot.accept();`;
  };

  /** The modules (Vite's nodes) of the components in `ids`, to be compiled again: what they were compiled from changed, not their own text. */
  const recompile = (ids, server) => {
    const mods = [];
    for (const id of ids) {
      const mod = server.moduleGraph.getModuleById(id);
      if (!mod) continue;
      server.moduleGraph.invalidateModule(mod, new Set(), Date.now(), true);
      mods.push(mod);
    }
    return mods;
  };

  /** Of the components whose compile read `file` (a type's declaration: no import in the output, so not in Vite's graph), those that compile to something else now. */
  const changedByDependency = async (file) => {
    const changed = await Promise.all(
      [...(readBy.get(file) ?? [])].map(async (id) => {
        const { source, options, code } = compiled.get(id);
        return (await transpileAsync(source, options)).code === code ? null : id;
      }),
    );
    return changed.filter(Boolean);
  };

  /** The HMR modules for a changed component, base class, type or stylesheet; undefined when the file is none of them. */
  const hotUpdate = async ({ file, server, modules }) => {
    const key = posix(file);
    const tagName = fileToTag.get(key);
    // The component's module accepts itself: Vite sends the update. The event is for whoever listens to unplugin's.
    if (tagName) server.ws.send({ type: 'custom', event: 'stencil:hmr', data: { tagName } });
    const inherited = new Set(inheritedBy.get(key));
    if (inherited.size || readBy.has(key)) {
      const base = inherited.size ? server.moduleGraph.getModuleById(BASE_PREFIX + key) : null; // a virtual module: Vite does not know its file
      const dependents = recompile([...inherited, ...(await changedByDependency(key)).filter((id) => !inherited.has(id))], server);
      return [...new Set([...modules, ...(base ? [base] : []), ...dependents])];
    }
    const ids = cssFileToIds.get(key);
    if (!ids) return tagName ? modules : undefined;
    // A changed stylesheet: drop its modules, for the next request of a component that imports it.
    const sheetOf = (id) => server.moduleGraph.getModuleById(id);
    for (const id of ids) if (sheetOf(id)) server.moduleGraph.invalidateModule(sheetOf(id), new Set(), Date.now(), true);
    // Only a stylesheet changed: send the new text, so the page swaps the style in place and keeps every instance's state.
    // One that does not come out as plain text (or does not compile) is loaded again by its component.
    return (await restyle(key, server)).map(sheetOf).filter(Boolean);
  };

  /** @type {import('vite').Plugin} */
  const plugin = {
    name: '@popcorn245/stencilrs',
    // Before @stencil/unplugin and before Vite's own TSX transform.
    enforce: 'pre',

    // Vitest keeps what a module compiled to on disk, keyed on its source, the config files and the plugins' names (`fsModuleCache`, on by
    // default since Vitest 5). What else our output depends on is added here: this package, the options (`COMPILER=x` read in a config
    // changes no file), and, for a component, what it compiles to now, which follows the files it reads (a type, a constant).
    configureVitest({ defineCacheKeyGenerator }) {
      const own = statSync(fileURLToPath(import.meta.url));
      const given = JSON.stringify([options, tsconfigJsx, useDefineForClassFields], (_k, v) => (typeof v === 'function' || v instanceof RegExp ? String(v) : v));
      const base = `stencilrs:${buildId}:${own.size}-${Math.round(own.mtimeMs)}:${given}:`;
      defineCacheKeyGenerator?.(({ id, sourceCode }) => {
        const file = slash(id.split('?')[0]);
        // Built from other files as well: never cached. In watch mode Vitest forgets the key of the edited file only, not of what was
        // made from it, and would serve the old output.
        if (cssWithDeps.has(id) || id.startsWith(BASE_PREFIX)) return false;
        if (id.startsWith('\0') || file.includes('/node_modules/') || !/\.tsx?$/.test(file) || !DECORATORS_RE.test(sourceCode)) return base;
        const { code, diagnostics, baseClasses: ancestors = [] } = transpile(sourceCode, clientOptionsOf(sourceCode, file));
        return ancestors.length ? false : `${base}${code}${JSON.stringify(diagnostics)}`;
      });
    },

    config(userConfig, env) {
      fallbackPlugin.remember('config', [userConfig, env]);
      const result = { resolve: { alias: [virtualGlobalAlias(userConfig, env)] } };
      // Production builds of the stencilrs runtime: the optional features (runtime.js `F_*`) are written into the bundle as constants in
      // `renderChunk` (`runtimeFeatures`), so the bundler folds them. The dev server and Vitest keep the whole runtime.
      featuresOn = runtime === 'stencilrs' && env?.command === 'build' && !ssr && !specPage && !userConfig.build?.ssr && !env?.isSsrBuild;
      if (featuresOn && hydrateClient && (featureOption.features?.hydrate === false || featureOption.mode === 'client')) throw new Error(`[stencilrs] runtimeFeatures leaves hydration out ('client' or hydrate: false) but hydrateClient is on`);
      // The dev server's startup scan reads source files, so it misses the imports the transform
      // injects (`app-data`, the runtime): pre-bundle them up front, or Vite finds them on the
      // first request and re-runs its optimizer. Only the client runtime of the default output
      // does this; ssr (`runtime/server`) and spec-page (`core/testing`) import others.
      // `optimizeDeps.noDiscovery`: Vite finds nothing on a request, so there is no re-run to avoid, and the user's `include`
      // is the whole list. Adding to it there makes `listen` wait for an optimizer run (behind the watcher's first crawl on
      // Windows) that the user turned off: ~1.4 s of the ui-kit's first response.
      // `@stencil/store` asks `@stencil/core` which component is rendering. Pre-bundled (or, in Vitest, loaded by Node),
      // it would get `@stencil/core`'s own entry, which never renders the components; left as source, its import
      // resolves to the runtime they use (`resolveId`).
      if (env?.command === 'serve' && !ssr && !specPage) {
        if (!userConfig.optimizeDeps?.noDiscovery) {
          result.optimizeDeps = { include: [APP_DATA_ID, RUNTIME_ID], exclude: [STORE_ID], rolldownOptions: { plugins: [runtimeBaseUrlOptimizerPlugin()] } };
        }
        // Stencil's client runtime too: loaded by Node, it would miss the client patches (client-patches.js) a build gets.
        result.test = { server: { deps: { inline: [STORE_ID, /\/@stencil\/core\/dist\/runtime\/client\//] } } };
      }

      // Stencil's output and cache folders are not watched (see DEFAULT_WATCH_IGNORE); `watchIgnore: false`
      // keeps them, an array of folder names replaces the list. Vite concatenates this with the user's
      // `server.watch.ignored` (a string, a function or an array) and its own defaults. `server.watch: null`
      // (the user turned the watcher off) is left alone.
      //
      // The root's first crawl (chokidar: one `readdir` and `stat` per entry, 811 on the Ionic example) runs on the main
      // thread while the page's first requests wait. Until those are served, `deferWatch` hides what is under the root from
      // that crawl; `configureServer` then adds the root again. One function, so the user's `ignored` stays one entry
      // next to ours.
      const ignoreFolders = watchIgnore && watchIgnore.length ? watchIgnoreMatcher(userConfig.root ?? process.cwd(), watchIgnore) : null;
      // Vitest runs a dev server too, but never requests a page through it: its watcher would sit hidden until the cap.
      deferring = env?.command === 'serve' && deferWatch !== false && !process.env.VITEST;
      deferRoot = posix(resolve(userConfig.root ?? process.cwd())).replace(/\/+$/, '');
      if (env?.command === 'serve' && (ignoreFolders || deferring) && userConfig.server?.watch !== null) {
        result.server = { watch: { ignored: [(path) => !!ignoreFolders?.(path) || deferred(path)] } };
      }
      return result;
    },

    configResolved(config) {
      resolvedConfig = config;
      bundledDev = config.command === 'serve' && !!config.experimental?.bundledDev;
      // Nothing to defer: the watcher does not crawl the root under bundled dev, and adding it later would.
      if (bundledDev) deferring = false;
      fallbackPlugin.remember('resolved', config);
      stringVariant = stringRenderer && isStringVariant(config);
      stringBuild = stringRenderer && !stringVariant && config.command === 'build' && !!config.build?.ssr ? config : null;
      cacheDir = config.cacheDir;
      devBase = (config.server?.origin ?? '') + (config.decodedBase ?? config.base ?? '');
      isDev = stencilOptions.dev ?? config.command === 'serve';
      foldFlags = config.command === 'build' && !specPage;
      isBuild = config.command === 'build';
      lazyBase = config.base ?? '/';
      resolveAliases = (Array.isArray(config.resolve?.alias) ? config.resolve.alias : []).map((a) => a.find);
      viteSsrBuild = !!config.build?.ssr; // a Vite SSR bundle: the server runtime, whose flags are not these
      buildStamps = config.command === 'build';
      wantSourceMap = config.command === 'serve' || !!config.build?.sourcemap;
      root = config.root;
      loadCss?.setRoot(root);
      watchedFromStart = new Set([...(config.configFileDependencies ?? []), config.publicDir || ''].filter(Boolean).map(posix));
      envDir = posix(config.envDir || root);
      project?.setRoot(root);
      isServe = config.command === 'serve';
      logger = config.logger;
      if (bundledDev && lazy?.dev) logger.warn('[stencilrs] lazy.dev is ignored under experimental.bundledDev: every component the entry imports is in the bundle');
      deferCheck = !!dtsFileName && !specPage && !ssr && config.build?.write !== false;
      const tsconfig = readTsconfigOptions(root);
      tsconfigJsx = tsconfig.jsx ? { jsx: String(tsconfig.jsx).toLowerCase(), jsxImportSource: tsconfig.jsxImportSource } : null;
      // TypeScript's own default, at the ES2022 target Stencil v5 emits: on.
      useDefineForClassFields = tsconfig.useDefineForClassFields !== false;
    },

    configureServer(server) {
      fallbackPlugin.remember('server', server);
      // A new stylesheet that imports a virtual global stylesheet: @stencil/unplugin generates it.
      // The Sass compiler process (sass-embedded) ends with the server.
      server.httpServer?.once('close', () => {
        stopCheck();
        stopDeferring();
        void loadCss?.dispose();
      });
      devServer = bundledDev ? server : null;
      deferWatchFor(server);
      if (checker.enabled) {
        for (const event of ['add', 'change', 'unlink']) server.watcher.on(event, recheck);
      }
      if (project) {
        // A component, or a stylesheet, added or deleted: docs and `components.d.ts` follow (a change is `handleHotUpdate`'s).
        const onAddedOrDeleted = async (file) => {
          if (needsUnplugin) return;
          if (await project.changed(file)) notifyDocsChanged(server);
        };
        server.watcher.on('add', onAddedOrDeleted);
        server.watcher.on('unlink', onAddedOrDeleted);
      }
      server.watcher.on('add', async (file) => {
        if (!STYLE_FILE_RE.test(file)) return;
        const mentions = styleScan ? noteStyle(file, 'create') : mentionsVirtualGlobalImport(file);
        if (!fallbackPlugin.loaded && mentions) await fallbackPlugin.ensure(this);
      });
      server.watcher.on('change', (file) => void (STYLE_FILE_RE.test(file) && noteStyle(file, 'update')));
      server.watcher.on('unlink', (file) => void (STYLE_FILE_RE.test(file) && noteStyle(file, 'delete')));
      // `pages` in dev: after Vite's own middleware (assets, modules, HMR), before its index.html fallback.
      if (pages) {
        return import('./pages-dev.js').then(({ devPagesMiddleware }) => () => {
          server.middlewares.use(devPagesMiddleware(server, pages, server.config.root, RUNTIME_STRING_FILE));
        });
      }
    },

    // A watch rebuild: a stylesheet that changed is looked at again; the rest of the project is not.
    watchChange(id, change) {
      if (STYLE_FILE_RE.test(id)) noteStyle(id, change?.event);
      if (change?.event === 'delete') {
        dtsSources.delete(id); // no longer declared
        dtsAnalyses.delete(id);
      }
      // Bundled dev runs no `handleHotUpdate`: what it does beside the update itself is done from here. The update is Rolldown's.
      if (!devServer) return undefined;
      const tagName = fileToTag.get(posix(id));
      if (tagName) devServer.ws.send({ type: 'custom', event: 'stencil:hmr', data: { tagName } });
      if (checker.enabled) recheck(id);
      if (!project || needsUnplugin) return undefined;
      // Awaited: the docs module watches the component files, and is loaded again after this.
      return project.changed(id).then(
        (changed) => changed && devServer.ws.send({ type: 'custom', event: 'stencil:docs-update' }),
        (e) => logger?.error(`[stencilrs] ${e.message}`),
      );
    },

    async buildStart(options) {
      featuresChosen = null; // `runtimeFeatures` is decided again for every build, from the modules it transforms
      buildInput = options?.input;
      if (hasUserFilter && !userFilter) await ensureUserFilter();
      if (featuresOn && !featuresMod) {
        featuresMod = await import('./runtime-features.js');
        featureScan = new featuresMod.FeatureScan();
      }
      serverEnvironment = this.environment?.config.consumer === 'server';
      if (lazyActive() && !lazyMod) lazyMod = await import('./vite-lazy.js');
      splitFiles.clear(); // `emitFile` is per build: a watch rebuild emits every component's entry again
      scannedTags.clear();
      lazyManifest = null;
      lazyGraph = chunkPlan = null;
      if ((hydrateClient || lazyActive()) && !isDev && !specPage) await emitExtraTags(this);
      foldedFlags = null;
      foldWarnHydration = false;
      foldPending = null;
      foldActive = false;
      if (foldRuntimeFlags && isBuild && !viteSsrBuild && !isDev && !ssr && !specPage && runtime === 'stencil') {
        foldMod ??= await import('./vite-fold.js');
        const appData = await foldMod.bundledAppData(this, root);
        if (!appData) {
          if (verbose) logger?.info('[stencilrs] foldRuntimeFlags: the runtime is not part of this bundle, every runtime feature stays on');
        } else {
          // Every component of the project must be known before the runtime chunk is made, as `stencil build` reads them all. Not awaited here: Vite goes on
          // resolving, loading and compiling modules, the scan compiles the components beside it (a component is compiled once, for both), and what needs the
          // flags (the runtime's `app-data`, the runtime itself) waits for `foldPending`. A component's output does not depend on them.
          if (!foldScanner) {
            entryFiles = resolvedConfig ? foldMod.entryFilesOf(resolvedConfig) : [];
            foldScanner = foldMod.createFoldScanner({ resolveImports, compileOptions: (source, file) => transpileOptionsOf(source, file) });
          }
          foldScanner.newBuild();
          foldActive = true;
          const ctx = this;
          const overrides = runtimeFlags({ signals, buildFlags, hydrateClient: !!hydrateClient });
          foldPending = (async () => {
            try {
              const folded = await foldMod.foldFlagsForBuild(ctx, foldScanner, {
                appData,
                // Only `hydrateClientSide: 'auto'` reads it. Loading stencil.config runs its imports (a Sass plugin pulls in sass-embedded:
                // about 0.45 s on Windows), so a build that does not ask does not pay.
                serverRenders: overrides.hydrateClientSide === 'auto' ? await (await import('./vite-project.js')).configServerRenders(root) : false,
                root,
                dirs: foldDirs.map((d) => resolve(root, d)).filter((d) => existsSync(d)),
                signals,
                // What the components would each set at run time: `signals`, the user's `buildFlags`, `hydrateClient`. It wins over the computed flags.
                overrides,
                entries: entryFiles,
                extraSources: [...collectionSource].map(([file, source]) => ({ file, source })),
                skipPackages: hydrateClient ? hydrateClient.collections : [],
                aliases: resolveAliases,
                verbose,
              });
              foldedFlags = folded.flags;
              foldWarnHydration = !!folded.warnHydration;
              foldAllOn = folded.allOn;
              foldScanned = folded.scan?.files ?? new Set();
            } catch (e) {
              // A scan that fails is no reason to fail the build: nothing is folded.
              ctx.warn(`[stencilrs] foldRuntimeFlags: the scan failed (${e.message}); every runtime feature stays on`);
              foldAllOn = { ...foldMod.defaultBuildFlags(appData.id.split('?')[0]), vdomSignals: true, ...overrides };
              if (foldAllOn.hydrateClientSide === 'auto') delete foldAllOn.hydrateClientSide;
            }
          })();
        }
      }
      if (checker.enabled) {
        checkDev = isServe || !!this.meta?.watchMode;
        if (checkDev) checkInBackground();
        // `dts` writes components.d.ts with the output files: the check then starts once they are written (`writeBundle`).
        else if (!deferCheck) {
          try {
            await checker.prepare(); // no checker installed: fail now, with the clear error
          } catch (e) {
            this.error(e.message);
          }
          void checker.start();
        }
      }
      if (project) {
        // Reading every component of the project takes seconds in a large one: a dev server answers the first page before it does.
        if (deferring && (await project.canWait())) afterFirstPage.push(() => project.start({ beside: true }));
        else await project.start();
        if (project.unsupported) {
          needsUnplugin = true;
          logger?.warn(`[stencilrs] docs / types / include / exclude are left to @stencil/unplugin: ${project.unsupported}`);
        }
      }
      stamps = new Map();
      counts.stencilrs = counts.reused = counts.stencil = 0;
      if (buildStamps) loadCss?.newBuild();
      runtimeByDir.clear();
      if (fallbackPlugin.loaded) return void (await fallbackPlugin.call('buildStart', this, {}));
      // Stylesheets that import the virtual global stylesheets need them written before the build.
      if (!needsUnplugin && !styleScan && !styleScanPending && isServe) {
        // Dev: the first response does not wait for every stylesheet to be read. Stylesheets loaded meanwhile check
        // `mentionsVirtualGlobalImport` on themselves lazily instead of blocking on this full scan.
        styleScanPending = scanStyleFilesAsync(root).then((found) => {
          for (const [k, v] of styleScan ?? []) found.set(k, v); // what the watcher reported meanwhile is newer
          styleScan = found;
          styleScanHasVirtual = [...found.values()].some(Boolean);
          styleScanPending = null;
          preloadSass();
        });
        styleScanPending.catch(() => {});
        return;
      }
      if (!needsUnplugin && !styleScan) {
        styleScan = scanStyleFiles(root);
        styleScanHasVirtual = [...styleScan.values()].some(Boolean);
      }
      preloadSass();
      if (needsUnplugin || styleScanHasVirtual) await fallbackPlugin.ensure(this);
    },

    transform(code, id, transformOpts) {
      if (isServe && code.includes(`"${DIR_PREFIX}`)) {
        return { code: code.replace(/"stencilrs-dir:([^"]+)"/g, (_, rel) => JSON.stringify(devUrlOfDir(rel))), map: null };
      }
      const file = id.split('?')[0].replaceAll('\\', '/');
      // `runtimeFeatures`: what each module of the build asks of the runtime (a compiled one is recorded again, from its metadata, below).
      if (featuresOn && !transformOpts?.ssr && !id.startsWith(BASE_PREFIX) && !OWN_RUNTIME_FILES.has(file) && /\.[cm]?[jt]sx?$/.test(file)) featureScan?.other(file, code);
      // `runtimeFeatures`: the runtime's own module gets its `__RS_FEAT_*__` constants as literals, before the bundler tree-shakes it.
      if (featuresOn && !transformOpts?.ssr && (code.includes('__RS_FEAT_') || code.includes('__RS_OPT_')) && /\.[cm]?js$/.test(file)) {
        return chooseFeatures(this).then(({ chosen, opts }) => ({ code: featuresMod.applyRuntimeFeatures(code, chosen, { lazyHydration, opts }), map: null }));
      }
      // `foldRuntimeFlags`: the runtime's reads of `BUILD.x` become the literals, which the bundler cannot do through the object itself.
      if (!(ssr || transformOpts?.ssr) && STENCIL_DIST_RE.test(file)) {
        if (foldPending && code.includes(APP_DATA_ID)) {
          return foldPending.then(() => {
            if (foldedFlags) {
              let out = foldMod.foldBuildReads(applyClientRuntimePatches(code, file), foldedFlags);
              if (out.includes(STENCIL_BASE_URL)) out = out.replaceAll(STENCIL_BASE_URL, `new URL(".", '' + import.meta.url)`);
              return { code: out, map: null };
            }
            let out = applyClientRuntimePatches(code, file);
            if (out.includes(STENCIL_BASE_URL)) out = out.replaceAll(STENCIL_BASE_URL, `new URL(".", '' + import.meta.url)`);
            return out === code ? null : { code: out, map: null };
          });
        }
        if (foldedFlags && code.includes(APP_DATA_ID)) {
          code = foldMod.foldBuildReads(applyClientRuntimePatches(code, file), foldedFlags);
          if (code.includes(STENCIL_BASE_URL)) code = code.replaceAll(STENCIL_BASE_URL, `new URL(".", '' + import.meta.url)`);
          return { code, map: null };
        }
        // Vite's `vite:asset-import-meta-url` would run `stripLiteral` over the whole 230 kB client runtime (about 250 ms of a cold
        // build) for its one `new URL(".", import.meta.url)`, to emit exactly this (the directory is no file, so the URL is kept).
        // Stencil's client runtime: the hydration order patch (client-patches.js), and the base URL below.
        let out = applyClientRuntimePatches(code, file);
        if (out.includes(STENCIL_BASE_URL)) out = out.replaceAll(STENCIL_BASE_URL, `new URL(".", '' + import.meta.url)`);
        if (out !== code) return { code: out, map: null };
      }
      if (!/\.tsx?$/.test(file) || file.endsWith('.d.ts')) return null;
      if (file.includes('/node_modules/')) return null;
      if (pages || lazy) graphSources.set(file, code);
      const runTransform = () => {
        // @stencil/unplugin's `transformInclude`.
        if (userFilter && !userFilter(file)) return null;
        // A folding build's components write no flags; the string variant (`stringRenderer`) of an SSR build compiles them another way.
        const memoKey = `${id}\0${transformOpts?.ssr ? 1 : 0}\0${foldActive ? 1 : 0}\0${stringVariant ? 1 : 0}`;
        // Left to Stencil's compiler (through @stencil/unplugin, loaded now if it was not):
        // it gets the file as it came in, and folds the build flags itself.
        const original = code;
        if (dtsFileName && !transformOpts?.ssr && !id.startsWith(BASE_PREFIX) && REAL_DECORATOR_RE.test(code)) dtsSources.set(file, code);
        const fallBack = async () => {
          await fallbackPlugin.ensure(this);
          return fallbackPlugin.call('transform', this, original, id, transformOpts);
        };
        // `runtime: 'stencilrs'`: JSX outside components (functional components, helpers) is
        // compiled to templates too.
        if (runtime === 'stencilrs' && !ssr && !specPage && file.endsWith('.tsx') && !DECORATORS_RE.test(code) && !id.startsWith(BASE_PREFIX) && /<[A-Za-z>]/.test(code)) {
          const kept = reuseFine(this, memoKey, code, file);
          if (kept) return kept;
          return (async () => {
            const fine = await transpileAsync(code, { file, resolveImports: false, componentExport: 'stencilrs', useDefineForClassFields, pageServer: !!transformOpts?.ssr, ...jsxFor(code, tsconfigJsx) });
            const errors = fine.diagnostics.filter((d) => d.level === 'error' && !d.message.startsWith('stencilrs:'));
            if (errors.length) this.error(`[stencilrs] ${file}:\n${errors.map((d) => d.message).join('\n')}`);
            const uses = featuresOn ? featureScan?.compiled(file, { components: [], code: fine.code, source: code }) : null;
            const tags = lazy && lazyMod ? lazyMod.scanTags(fine.code) : null;
            if (tags) scannedTags.set(file, tags);
            const result = { code: fine.code, map: null };
            fineMemo.set(memoKey, { source: code, deps: [], uses, tags, result });
            return result;
          })();
        }
        if (!DECORATORS_RE.test(code)) {
          if (needsUnplugin) return fallbackPlugin.call('transform', this, code, id, transformOpts);
          // As @stencil/unplugin does in a production build: fold the flags in every TypeScript file.
          if (!foldFlags || transformOpts?.ssr || !mentionsBuildImport(code) || handled.has(file) || id.startsWith(BASE_PREFIX)) return null;
          const folded = foldBuildFlags(code, file, { isBrowser: true, isServer: false });
          return folded === null ? null : { code: folded, map: null };
        }

        const hasProjectNote = project && !needsUnplugin && !transformOpts?.ssr && !id.startsWith(BASE_PREFIX);
        if (!hasProjectNote) {
          const kept = memo.get(memoKey);
          if (kept && kept.source === original && depsFresh(kept.deps, buildStamps ? stamps : new Map())) {
            counts.reused++;
            handled.add(file);
            watchDeps(this, kept.deps);
            for (const base of kept.baseClasses) {
              baseClasses.add(base);
              this.addWatchFile(base);
            }
            fileToTag.set(file, kept.tagName);
            if (kept.tags) scannedTags.set(file, kept.tags);
            emitSplit(this, file, kept.tagName);
            return kept.result;
          }
        }

        return (async () => {
          // A component the project scan did not see (outside the working directory) is added to the docs.
          if (hasProjectNote) await project.note(file, original);

          // As @stencil/unplugin does for production client builds: fold `Build.isBrowser` /
          // `Build.isServer` so server-only code is tree-shaken.
          let src = code;
          if (ssr) {
            if (mentionsBuildImport(src)) src = foldBuildFlags(src, file, { isBrowser: false, isServer: true }) ?? src;
          } else if (!isDev && !specPage && !transformOpts?.ssr && mentionsBuildImport(src)) {
            src = foldBuildFlags(src, file, { isBrowser: true, isServer: false }) ?? src;
          }

          if (hasProjectNote) {
            const kept = memo.get(memoKey);
            if (kept && kept.source === original && depsFresh(kept.deps, buildStamps ? stamps : new Map())) {
              counts.reused++;
              handled.add(file);
              watchDeps(this, kept.deps);
              for (const base of kept.baseClasses) {
                baseClasses.add(base);
                this.addWatchFile(base);
              }
              fileToTag.set(file, kept.tagName);
              if (kept.tags) scannedTags.set(file, kept.tags);
              emitSplit(this, file, kept.tagName);
              return kept.result;
            }
          }

          // Experimental: `runtime: 'stencilrs'` compiles client components for the stencilrs runtime
          // (compiled templates, no virtual DOM). No fallback: Stencil's compiler targets its own runtime.
          if (runtime === 'stencilrs' && !ssr && !specPage) {
            const kept = reuseFine(this, memoKey, original, file);
            if (kept) return kept;
            const options = fineOptionsOf(src, file, !!transformOpts?.ssr);
            const fine = await transpileAsync(src, options);
            const errors = fine.diagnostics.filter((d) => d.level === 'error' && !d.message.startsWith('stencilrs:'));
            if (errors.length) this.error(`[stencilrs] ${file}:\n${errors.map((d) => d.message).join('\n')}`);
            if (featuresOn) {
              const refused = featuresMod.lightOffError(file, fine.components, featureOption.features);
              if (refused) this.error(`[stencilrs] ${refused}`);
            }
            const uses = featuresOn ? featureScan?.compiled(file, { components: fine.components, code: fine.code, source: original, baseClasses: fine.baseClasses }) : null;
            if (!fine.components.length) return null;
            for (const base of fine.baseClasses) {
              baseClasses.add(base);
              this.addWatchFile(base);
            }
            counts.stencilrs++;
            handled.add(file);
            noteCompiled(id, src, options, fine);
            watchDeps(this, fine.deps);
            fileToTag.set(file, fine.components[0].tagName);
            noteMethods(file, fine.components[0]);
            const tags = lazy && lazyMod ? lazyMod.scanTags(fine.code) : null;
            if (tags) {
              scannedTags.set(file, tags);
              emitSplit(this, file, fine.components[0].tagName);
            }
            // Hot reload: the module accepts itself; `define` moves the new class onto the registered one.
            // Dev only: the runtime's hot-reload half, which also turns on its hydration warnings.
            const result = { code: isDev && !transformOpts?.ssr ? `import { moduleOf as __rs_moduleOf } from ${JSON.stringify(slash(RUNTIME_HOT_FILE))};\n${fine.code}\nif (import.meta.hot) import.meta.hot.accept(), __rs_moduleOf.set(${JSON.stringify(fine.components[0].tagName)}, import.meta.url);\n` : fine.code, map: null };
            if (fine.deps) fineMemo.set(memoKey, { source: original, deps: depsOf(fine), baseClasses: fine.baseClasses, tagName: fine.components[0].tagName, uses, tags, result });
            return result;
          }
          const result = await (foldActive ? foldScanner.compile(file, src, 'build') : transpileAsync(src, transpileOptionsOf(src, file)));

          const unported = result.diagnostics.filter((d) => d.message.startsWith('stencilrs:'));
          if (unported.length) {
            const why = [...new Set(unported.map((d) => d.message.replace(/^stencilrs: /, '')))].join(' ');
            // Stencil's compiler through @stencil/unplugin would produce the client shape, not ssr's.
            if (!fallback || ssr) this.error(`[stencilrs] ${file}: ${why}`);
            counts.stencil++;
            unionHint.note(file, unported);
            if (verbose) this.info?.(`[stencilrs] ${file}: using Stencil's compiler (${why})`);
            return fallBack();
          }
          const errors = result.diagnostics.filter((d) => d.level === 'error');
          if (errors.length) this.error(`[stencilrs] transpile error in ${file}:\n${errors.map((d) => d.message).join('\n')}`);
          for (const d of result.diagnostics) this.warn(`[stencilrs] ${file}: ${d.message}`);

          // Base classes and mixins without @Component: Stencil's compiler handles those.
          if (!result.components.length) return REAL_DECORATOR_RE.test(original) ? fallBack() : null;
          counts.stencilrs++;
          handled.add(file);
          for (const base of result.baseClasses) {
            baseClasses.add(base);
            this.addWatchFile(base); // the component's inherited members come from it
          }

          const { tagName, componentClassName } = result.components[0];
          fileToTag.set(file, tagName);
          noteMethods(file, result.components[0]);
          noteCompiled(id, src, transpileOptionsOf(src, file), result);
          const tags = lazy && lazyMod ? lazyMod.scanTags(result.code) : null;
          if (tags) scannedTags.set(file, tags);
          watchDeps(this, result.deps);
          emitSplit(this, file, tagName);

          const overrides = runtimeFlags({ signals: SIGNALS_IMPORT_RE.test(src), buildFlags, hydrateClient: !!hydrateClient, dev: isDev && !ssr && !specPage });
          const mutations = foldActive ? '' : Object.entries(overrides)
            .filter(([k, v]) => !(k === 'hydrateClientSide' && v === 'auto')) // 'auto' is foldRuntimeFlags' (vite-fold.js); unfolded, the default (on) stays
            .map(([k, v]) => `__stencilBUILD.${k}=${v};`)
            .join('');
          let out = mutations ? `import{BUILD as __stencilBUILD}from"${APP_DATA_ID}";\n${mutations}\n${result.code}` : result.code;
          // Positions in the map are relative to the transpiled code: shift past the two lines put
          // in front. Lines appended below need nothing. (Like @stencil/unplugin, a map of a
          // flag-folded file points into the folded text, which differs only within those lines.)
          const map = result.map ? JSON.parse(result.map) : null;
          if (map && mutations) map.mappings = `;;${map.mappings}`;
          if (specPage) return { code: out, map }; // lazy output keeps the class exported; no HMR
          // customelement output drops the class's `export`; consumers import it by name. ssr keeps it.
          if (!ssr && !new RegExp(`^export\\s+(const|\\{[^}]*\\b${componentClassName}\\b)`, 'm').test(out)) {
            out += `\nexport { ${componentClassName} };`;
          }
          // `signals: true`: load signals.js once in the app even if no file imports it, so it hands the runtime its binder.
          if (signals && !ssr) out += `\nimport ${JSON.stringify(SIGNALS_FILE_SLASH)};`;
          if (isDev && !ssr) out += hmrSnippet(tagName, componentClassName, bundledDev);
          const value = { code: out, map };
          if (result.diagnostics.length || !result.deps) memo.delete(memoKey);
          else memo.set(memoKey, { source: original, deps: depsOf(result), baseClasses: result.baseClasses, tagName, tags, result: value });
          return value;
        })();
      };
      if (hasUserFilter && !userFilter) return ensureUserFilter().then(runTransform);
      return runTransform();
    },

    // An import of a file an ancestor lives in gets its base-class compilation instead
    // (@stencil/unplugin's `\0stencil-base:` modules). Components are compiled before their
    // imports resolve, so the set is filled in time.
    resolveId(id, importer, options) {
      if (stringVariant) {
        const res = resolveStringRuntime(id, importer);
        if (res) return res;
      }
      // `pages` in dev: components load for `ssrLoadModule` against the string renderer's runtime. Vite runs a linked package inline, so the dev middleware takes its
      // renderer from this same module (pages-dev.js loads it with `ssrLoadModule` too): one copy, which reloads with the components.
      if (pages && isDev && options?.ssr && importer && (id === '@stencil/core' || id === '@popcorn245/stencilrs/runtime')) return RUNTIME_STRING_FILE;
      // Resolved at once: the flags are what this module's `load` waits for, so the modules that import it are not held up by the scan.
      if (id === APP_DATA_ID && foldActive) return FOLDED_APP_DATA_ID;
      if (collectionSource.size) {
        if (collectionSource.has(id)) return id;
        // A collection component's own imports are its original's neighbours; the packages it and its files use (`@stencil/core`,
        // the runtime) come from the project: a collection ships a nested `@stencil/core` of its own, with another runtime.
        const from = importer?.split('?')[0];
        if (from && (collectionOrigin.has(from) || collectionRoots.some((r) => from.replaceAll('\\', '/').includes(r)))) {
          if (collectionOrigin.has(from) && /^\.{1,2}\//.test(id)) return this.resolve(id, collectionOrigin.get(from), { skipSelf: false });
          if (id === '@stencil/core') return this.resolve(RUNTIME_ID, join(root, 'noop.js'), { skipSelf: true });
          if (/^@stencil\/core\//.test(id)) return this.resolve(id, join(root, 'noop.js'), { skipSelf: true });
        }
      }
      if (runtime === 'stencilrs' && id === '@stencil/core' && !ssr && !specPage && importer) return slash(RUNTIME_FILE);
      if (importer && slash(importer) === SIGNALS_FILE_SLASH && SIGNALS_PEERS.has(id)) {
        if (!signals) this.error(SIGNALS_OFF);
        importer = join(root, 'index.js');
        if (id === 'signal-polyfill') return this.resolve(id, importer, { skipSelf: true }).then((r) => r ?? slash(shippedPolyfill()));
        if (id !== '@stencil/core' || ssr) return this.resolve(id, importer, { skipSelf: true });
      }
      if (id === SIGNALS_ID && !signals) this.error(SIGNALS_OFF);
      if (id === DOCS_ID && project && stencilOptions.docs && !needsUnplugin) return DOCS_MODULE;
      // As @stencil/unplugin: one platform instance for the whole test file.
      if (specPage && id === '@stencil/core') return this.resolve('@stencil/core/testing', importer, { skipSelf: true });
      // A file that is not a component (a util, a global script) importing `getMode`, `setMode`, `writeTask`,
      // `h`... from '@stencil/core' gets the runtime the compiled components use. `@stencil/core`'s own
      // entry is a separate, minimal client whose mode resolver, task queue and vdom state the components
      // never see (`stencil build` rewrites these imports the same way).
      // The automatic JSX runtime too: `@stencil/core/jsx-runtime` bundles its own client, whose `BUILD` flags
      // (`vdomSignals`, set above for a file that imports `@stencil/core/signals`) the components' runtime never sees,
      // so a signal in JSX would not be bound. The runtime exports `jsx`, `jsxs`, `jsxDEV` and `Fragment` itself.
      if ((id === '@stencil/core' || (runtime !== 'stencilrs' && JSX_RUNTIME_IDS.has(id))) && importer && !specPage && !ssr && !importer.startsWith('\0')) {
        // The same answer for every file of a folder: asked once per folder and build.
        const dir = dirname(importer);
        if (!runtimeByDir.has(dir)) runtimeByDir.set(dir, this.resolve(RUNTIME_ID, importer, { skipSelf: true }));
        return runtimeByDir.get(dir);
      }
      if (importer) {
        if (serveCss) {
          const css = resolveStencilCss(id, importer);
          if (css) return css;
        }
        if (baseClasses.size) {
          const from = importer.startsWith(BASE_PREFIX) ? importer.slice(BASE_PREFIX.length) : importer.split('?')[0];
          const abs = resolveSpecifier(id, from, baseClasses);
          if (abs) return BASE_PREFIX + abs;
        }
      }
      // The docs module, the virtual global stylesheets, the base classes it compiled itself.
      return fallbackPlugin.call('resolveId', this, id, importer);
    },

    load(id) {
      if (id === FOLDED_APP_DATA_ID && foldActive) {
        return foldPending.then(() => foldMod.foldedAppDataModule(foldedFlags ?? foldAllOn, foldWarnHydration));
      }
      if (collectionSource.size && collectionSource.has(id)) return collectionSource.get(id);
      if (slash(id) === SIGNALS_FILE_SLASH && !signals) this.error(SIGNALS_OFF);
      if (id === DOCS_MODULE && project && !needsUnplugin) {
        return project.start().then(() => {
          if (bundledDev) for (const file of project.files()) this.addWatchFile(file);
          return `export default ${project.manifestJson()}`;
        });
      }
      const isStencilCss = id.startsWith(STENCIL_CSS_PREFIX);
      const sheet = isStencilCss ? parseStencilCssId(id).file : id.split('?')[0];
      const isStyleFile = isStencilCss || STYLE_FILE_RE.test(sheet);
      if (isStyleFile) {
        const loadStyle = () => {
          if (serveCss && isStencilCss) {
            if (styleModesOption) {
              // `styleModes: ['md']`: a mode's stylesheet that is not listed is an empty one (never read or compiled), with a dev warning.
              const { mode, tag } = parseStencilCssId(id);
              if (mode && !styleModesOption.includes(mode)) {
                return { code: isDev ? `export default () => { console.warn(${JSON.stringify(`[stencilrs] <${tag}> asked for style mode "${mode}", which \`styleModes\` dropped from this build (kept: ${styleModesOption.join(', ')})`)}); return ''; };` : 'export default () => "";', map: null };
              }
            }
            return (async () => {
              const { file, tag } = parseStencilCssId(id);
              const css = await loadCss(id, isDev);
              if (!css) {
                // A step's package can't be loaded from here: @stencil/unplugin resolves it from its own place.
                await fallbackPlugin.ensure(this);
                return fallbackPlugin.call('load', this, id);
              }
              this.addWatchFile(file);
              if (isServe) loadCss.flushSoon();
              if (tag) trackCss(file, id);
              if (css.deps.length) cssWithDeps.add(id);
              else cssWithDeps.delete(id);
              // Vite's own `addWatchFile` only hands files outside the root to the watcher (the root is watched already, minus the
              // ignored folders), so a dependency inside the root costs no `fs.watch`; it is still registered, because Vite links it to
              // this module for HMR and invalidation.
              for (const dep of css.deps) {
                this.addWatchFile(dep);
                if (tag) trackCss(dep, id);
              }
              return { code: bundledDev ? hotStyle(id, css.code) : css.code, map: null };
            })();
          }
          return fallbackPlugin.call('load', this, id);
        };
        if (!fallbackPlugin.loaded) {
          if (styleScanPending) {
            if (mentionsVirtualGlobalImport(sheet)) return fallbackPlugin.ensure(this).then(loadStyle);
            // A stylesheet with `@import` or `@use` could pull in a partial that mentions a virtual global import; wait for the scan.
            let text = '';
            try {
              text = readSource(sheet);
            } catch {}
            if (/@(?:import|use)\b/.test(text)) {
              return styleScanPending.then(() => (!fallbackPlugin.loaded && styleScanHasVirtual ? fallbackPlugin.ensure(this).then(loadStyle) : loadStyle()));
            }
          } else if (styleScan && (styleScanHasVirtual || (!styleScan.has(styleKey(sheet)) && noteStyle(sheet, 'create')))) {
            return fallbackPlugin.ensure(this).then(loadStyle);
          }
        }
        return loadStyle();
      }
      // The text the fold scan read a moment ago, so the file is read once, not by the scan and again by the bundler. Only for
      // component files, which this plugin transforms anyway: any other script may belong to another plugin's own load hook
      // (VitePress data loaders, for one), which answering here would bypass.
      if (foldScanner && !id.startsWith(BASE_PREFIX) && !id.startsWith('\0') && !id.includes('?') && SCRIPT_RE.test(id)) {
        const text = foldScanner.takeSource(slash(id), !this.meta?.watchMode);
        if (text != null && text.includes('@Component')) return { code: text, map: null };
      }
      if (!id.startsWith(BASE_PREFIX)) return fallbackPlugin.call('load', this, id);
      const file = id.slice(BASE_PREFIX.length);
      this.addWatchFile(file);
      // Vitest finds the specs to re-run from the modules of the edited file, and this one's id is not that file.
      const mod = process.env.VITEST && this.environment?.moduleGraph?.getModuleById(id);
      if (mod) this.environment.moduleGraph.createFileOnlyEntry(file).importers.add(mod);
      const code = readFileSync(file, 'utf8');
      const baseExport = runtime === 'stencilrs' && !ssr && !specPage ? 'stencilrs' : componentExport;
      const result = transpile(code, { file, resolveImports, componentExport: baseExport, useDefineForClassFields, sourceMap: wantSourceMap, transformAsBaseClass: true, ...jsxFor(code, tsconfigJsx) });
      if (result.diagnostics.some((d) => d.message.startsWith('stencilrs:'))) {
        if (!fallback || ssr) this.error(`[stencilrs] ${file}: ${result.diagnostics.map((d) => d.message).join(' ')}`);
        // As @stencil/unplugin's `transpileBaseClass`.
        return import('@stencil/core/compiler').then(({ transpileSync }) => {
          const st = transpileSync(code, { file, componentExport: 'customelement', styleImportData: 'queryparams', transformAsBaseClass: true });
          return { code: st.code, map: st.map ?? null };
        });
      }
      const errors = result.diagnostics.filter((d) => d.level === 'error');
      if (errors.length) this.error(`[stencilrs] transpile error in ${file}:\n${errors.map((d) => d.message).join('\n')}`);
      if (featuresOn && baseExport === 'stencilrs') featureScan?.compiled(id, { components: result.components, code: result.code, source: code });
      return { code: result.code, map: result.map ? JSON.parse(result.map) : null };
    },

    async handleHotUpdate(ctx) {
      // Docs and `components.d.ts` follow; the page does not wait for them.
      if (project && !needsUnplugin) setTimeout(() => project.changed(ctx.file).then((changed) => changed && notifyDocsChanged(ctx.server)).catch((e) => logger?.error(`[stencilrs] ${e.message}`)), 50);
      const mine = await hotUpdate(ctx);
      // A stylesheet that starts importing a virtual global stylesheet: @stencil/unplugin generates it.
      if (!fallbackPlugin.loaded && STYLE_FILE_RE.test(ctx.file) && mentionsVirtualGlobalImport(ctx.file)) await fallbackPlugin.ensure(this);
      const theirs = await fallbackPlugin.call('handleHotUpdate', this, mine ? { ...ctx, modules: mine } : ctx);
      return mine && theirs ? [...new Set([...mine, ...theirs])] : (theirs ?? mine);
    },

    async generateBundle(outputOptions, bundle) {
      // Bundled dev makes its bundle here too, in memory: `dts` is a build's, as without it.
      if (bundledDev) return;
      // The hydration chunk's file name (it has a hash): what a server preloads (`hydrateChunk` of the renderers, `hydrateChunkHref`).
      const hydrateFile = featuresOn && !ssr ? hydrateChunkOf(bundle) : null;
      if (hydrateFile) this.emitFile({ type: 'asset', fileName: 'stencilrs-hydrate.json', source: `${JSON.stringify({ file: hydrateFile })}\n` });
      let pageGraph = lazyGraph;
      if (!pageGraph && lazyActive() && splitFiles.size) {
        const { buildPageGraph } = await import('./page-graph-build.js');
        pageGraph = buildPageGraph(this, { sources: graphSources, files: splitFiles, usage: lazy.usage, root, html: true });
      }
      // With no file split (all left to Stencil's compiler), the default still has to write the loader's manifest into the entry.
      if (lazyActive() && (splitFiles.size || lazyByDefault)) lazyManifest = lazyMod.writeLazy(this, bundle, { files: splitFiles, scanned: scannedTags, options: lazy, componentManifest, scanRest: runtime === 'stencil', methods: methodsOf, pageGraph, plan: chunkPlan?.applied ? chunkPlan : null });
      if (chunkPlan?.applied && verbose) logger?.info((await import('./vite-lazy-plan.js')).planLines(chunkPlan).join('\n'));
      if (hydrateClient?.split && hydrateClient.manifest && splitFiles.size) this.emitFile({ type: 'asset', fileName: hydrateClient.manifest, source: componentManifest(bundle, splitFiles) });
      // Before the bundle is written: a type error leaves no output. `dts` with a write waits for `writeBundle`.
      if (checker.enabled && !checkDev && !deferCheck) await awaitCheck(this);
      if (!dtsFileName || !dtsSources.size || specPage || ssr) return;
      const outDir = resolve(root, outputOptions.dir ?? dirname(outputOptions.file ?? 'dist/x.js'));
      const outFile = resolve(outDir, dtsFileName);
      // Imported here, not at the top: only `dts` builds need it (38 KB the other builds do not load).
      const { ANALYZE_OPTIONS, generateTypes } = await import('./vite-types.js');
      const modules = await analyzedModules(ANALYZE_OPTIONS);
      const { code, components, diagnostics } = generateTypes(modules, { outFile, standalone: typeof dts === 'object' && !!dts.standalone });
      for (const d of diagnostics) this.warn(`[stencilrs] types: ${d.file}: ${d.message}`);
      if (!components.length) return;
      this.emitFile({ type: 'asset', fileName: dtsFileName, source: code });
    },

    // `components.d.ts` is on disk now: check against it.
    async writeBundle() {
      if (stringBuild) {
        const outer = stringBuild; // the variant's own build resolves its config through this plugin too, and clears `stringBuild`
        // Read before the variant's build: it goes through this plugin too.
        const pageGraph = pages ? (await import('./page-graph-build.js')).buildPageGraph(this, { sources: graphSources, root }) : null;
        const { buildStringVariant } = await import('./vite-string.js');
        await buildStringVariant(outer, typeof stringRenderer === 'object' ? stringRenderer : {});
        if (pages) {
          const { prerenderBuild } = await import('./vite-pages.js');
          await prerenderBuild(this, outer, pages, pageGraph);
        }
      }
      if (!checker.enabled || checkDev || !deferCheck) return;
      try {
        await checker.prepare();
      } catch (e) {
        this.error(e.message);
      }
      void checker.start();
      await awaitCheck(this);
    },

    // A build is over: stop the Sass compiler process, which would keep the process alive. `vite build --watch` keeps it
    // for the next rebuild and stops it with the watcher (`closeWatcher`).
    async closeBundle() {
      if (!this.meta?.watchMode) {
        stopCheck(); // a build that failed elsewhere must not leave the checker running
        await loadCss?.dispose();
      }
    },

    async closeWatcher() {
      stopCheck();
      await loadCss?.dispose();
    },

    async buildEnd(error) {
      await foldPending; // a scan nobody waited for (no component, no runtime) is done before the build is
      unionHint.flush();
      loadCss?.flush(); // the stylesheet cache is written once, here, not once per stylesheet
      if (!error && lazy?.plan && lazyActive() && splitFiles.size) await planLazy(this);
      if (error && !this.meta?.watchMode) await loadCss?.dispose();
      // 'auto' was decided from the modules loaded from the entries; every module is known now. One that needs a feature the choice left out
      // (something loaded another way) must not be built into a page that fails at run time.
      if (featuresOn && !error && featureOption.mode !== 'all' && featuresChosen) {
        const { chosen, opts } = await featuresChosen;
        const ids = this.getModuleIds();
        if (featureOption.mode !== 'explicit') {
          const used = featureScan.features(ids);
          const short = ['light', 'vnode', 'signals'].filter((k) => used[k] && !chosen[k]);
          if (short.length) this.error(`[stencilrs] runtimeFeatures 'auto' left out ${short.join(', ')}, which modules of this build use (${short.map((k) => `${k}: ${used.files[k].slice(0, 3).join(', ')}`).join('; ')}), found after the runtime was built. Set runtimeFeatures explicitly (\`{ ${short.map((k) => `${k}: true`).join(', ')} }\`) or \`false\`.`);
        }
        if (opts) {
          const usedOpts = featureScan.opts(ids, { vnode: chosen.vnode, light: chosen.light, signals: chosen.signals });
          const miss = featuresMod.RUNTIME_OPTS.filter((k) => usedOpts[k] && !opts[k]);
          if (miss.length) this.error(`[stencilrs] runtimeFeatures left out runtime capability ${miss.join(', ')}, needed by a module found after the runtime was built. Set \`runtimeFeatures: false\` to keep the whole runtime.`);
        }
      }
      // `foldRuntimeFlags` computed the flags from the components its scan found. A module that uses the runtime and was not scanned (reached through an
      // alias, say) has its features missing from them, and the output is made already: say so, with the files.
      if (foldedFlags) {
        const isRuntime = (i) => /\/@stencil\/core\/dist\/runtime\/client\//.test(i);
        const missed = foldMod.unscannedRuntimeUsers(this, foldScanned, isRuntime, (f) => STENCIL_DIST_RE.test(f) || collectionSource.has(f) || f.includes(BASE_PREFIX) || dirname(f) === OWN_DIR || collectionRoots.some((r) => f.includes(r)));
        if (missed.length) {
          this.warn(`[stencilrs] foldRuntimeFlags: ${missed.length} module(s) use the Stencil runtime but were not scanned, so the runtime features only they need may be missing from this bundle:${missed.slice(0, 5).map((m) => `\n  - ${m.split('/node_modules/').pop()}`).join('')}\n  Add their folders to foldRuntimeFlags.dirs, or set foldRuntimeFlags: false.`);
        }
      }
      if (verbose && counts.stencilrs + counts.reused + counts.stencil > 0) {
        this.info?.(`[stencilrs] compiled ${counts.stencilrs} component file(s), reused ${counts.reused}; ${counts.stencil} left to Stencil's compiler`);
      }
    },
  };

  /**
   * `lazy.dev`: `import './button'` of a component file becomes an entry of the loader's manifest, so a page requests the components it shows, not all of the
   * project's. The file's text is read for its tag, nothing is compiled. Any other import of a component stays (as in a build), and so do a component's own.
   */
  const lazyInDev = async (ctx, code, id) => {
    const file = id.split('?')[0].replaceAll('\\', '/');
    if (id.startsWith('\0') || !SCRIPT_RE.test(file) || OWN_RUNTIME_FILES.has(file) || /@Component\s*\(/.test(code)) return null;
    lazyMod ??= await import('./vite-lazy.js');
    const url = (abs) => `${devBase.replace(/\/$/, '')}${abs.startsWith(`${posix(root)}/`) ? abs.slice(posix(root).length) : `/@fs/${abs.replace(/^\/+/, '')}`}`;
    const tags = {};
    const found = await Promise.all(
      [...code.matchAll(SIDE_EFFECT_IMPORT_RE)].map(async (m) => {
        const target = (await ctx.resolve(m[2], id, { skipSelf: true }))?.id.split('?')[0].replaceAll('\\', '/');
        if (!target || target.startsWith('\0') || target.includes('/node_modules/') || !SCRIPT_RE.test(target)) return null;
        const source = await readFile(target, 'utf8').catch(() => '');
        const tag = lazyMod.tagOf(source);
        return tag && { text: m[0], tag, target, uses: lazyMod.scanTags(source) };
      }),
    );
    const uses = new Map(); // what a component's own templates write; a helper's are seen when they render
    let out = code;
    for (const c of found) {
      if (!c || tags[c.tag]) continue;
      tags[c.tag] = url(c.target);
      uses.set(c.tag, c.uses);
      out = out.replace(c.text, '');
    }
    if (!uses.size) return null;
    for (const [tag, target] of Object.entries(lazy.tags)) {
      const resolved = await ctx.resolve(target, undefined, { skipSelf: true });
      if (resolved) tags[tag] = url(resolved.id);
    }
    return { code: `${out}\nimport { addLazy as __rsAddLazy } from ${JSON.stringify(LAZY_DEV_FILE)};\n__rsAddLazy(${JSON.stringify(tags)}, ${JSON.stringify(lazyMod.closeUses(uses))}, ${JSON.stringify(lazy.warm)});\n`, map: null };
  };

  // `lazy`: the loader goes into each entry module (after its own imports, so Ionic-style global init modules run first), and an html entry
  // preloads the tags its markup uses. The component imports of the entry are cut where the bundle is written (`writeLazy`).
  // The default runtime tells the loader what it renders (client-patches.js). `pre`: before the main plugin patches and folds the runtime.
  let lazyDefaultMod = null;
  const lazyRuntimePlugin = (lazy || lazyByDefault) && runtime === 'stencil'
    ? {
        name: 'stencilrs:lazy-runtime',
        enforce: 'pre',
        transform: {
          filter: { id: STENCIL_DIST_RE },
          handler(code, id, options) {
            if (options?.ssr || !(lazyActive() || (lazy?.dev && isServe && !specPage))) return null;
            const out = applyLazyRuntimePatch(code, id);
            return out === code ? null : { code: out, map: null };
          },
        },
      }
    : null;
  const lazyPlugin = lazy || lazyByDefault
    ? {
        name: 'stencilrs:lazy',
        enforce: 'pre', // before the main plugin, which resolves the imports the html entry's script makes
        // A group of the plan takes the modules it names and not what they import, which Rolldown allows only with this.
        options(o) {
          return lazy?.plan && this.meta.rolldownVersion ? { ...o, preserveEntrySignatures: 'allow-extension' } : null;
        },
        // `lazy: 'auto'` and `lazy.group`: Rolldown asks for the output options before `buildStart`, so the chunking is loaded here (#418).
        async configResolved(config) {
          if (lazyByDefault) {
            lazy = false;
            // `dev: true` (the plugin's option) is a development build. Rollup has no `codeSplitting`.
            if (!stencilOptions.dev && this.meta?.rolldownVersion) {
              const { appBuild, pageInfo, lazyPatchError } = lazyDefaultMod ??= await import('./vite-lazy-default.js');
              const info = appBuild(config) ? await pageInfo(config) : null;
              // A build that did not ask for lazy never fails because of it: what the loader cannot do keeps the single bundle, with a warning.
              const patchError = info?.pages && runtime === 'stencil' ? lazyPatchError(config.root) : null;
              if (info?.pages && patchError) config.logger.warn(`[stencilrs] single bundle: the page-aware default needs a patch of Stencil's runtime that does not apply (${patchError}). lazy: 'auto' makes this an error; lazy: false silences it`);
              else if (info?.pages && info.tagTransformer) config.logger.warn("[stencilrs] single bundle: the app calls setTagTransformer, which the page-aware default does not support; lazy: false silences this");
              else if (info?.pages) {
                // `usage: true`: the html entries are pages too. Without it an app with no `@Page` has no page graph, and 'auto' is plain per-tag loading.
                lazy = parseLazyOption({ plan: 'auto', usage: true });
                config.logger.info("[stencilrs] page-aware build (lazy: 'auto', the default for an app with pages); lazy: false builds a single bundle");
              }
            }
          }
          if (lazy?.plan || lazy?.group) lazyMod ??= await import('./vite-lazy.js');
        },
        // Group the small chunks the tags share (`lazy.group`), unless the project chunks the output itself.
        outputOptions(o) {
          const codeSplitting = lazyActive() && lazyMod ? lazyMod.lazyCodeSplitting(lazy, o, this.meta, () => chunkPlan && Object.assign(chunkPlan, { applied: true })) : null;
          return codeSplitting ? { ...o, codeSplitting } : null;
        },
        // The scripts an html entry imports: the entries of the page.
        resolveId(source, importer, opts) {
          if (!importer || !lazyActive() || !importer.split('?')[0].endsWith('.html')) return null;
          return this.resolve(source, importer, { ...opts, skipSelf: true }).then((resolved) => {
            if (resolved && !resolved.external) htmlScripts.add(resolved.id.split('?')[0].replaceAll('\\', '/'));
            return resolved;
          });
        },
        transform: {
          filter: { id: { include: /\.[cm]?[jt]sx?(?:\?|$)/, exclude: [/\/node_modules\//, /^\0/] } },
          handler(code, id, options) {
            if (lazy?.dev && isServe && !bundledDev && !specPage && !options?.ssr) return lazyInDev(this, code, id);
            if (!lazyActive() || id.startsWith('\0') || id.includes('/node_modules/') || !SCRIPT_RE.test(id.split('?')[0]) || code.includes(MANIFEST_PLACEHOLDER)) return null;
            const file = id.split('?')[0].replaceAll('\\', '/');
            if (splitFiles.has(file) || fileToTag.has(file) || OWN_RUNTIME_FILES.has(file)) return null;
            return (async () => {
              // `import './button'` of a component file no longer loads it (every tag loads when it appears): the import is dropped. A module that imports
              // something from a component keeps the import, and the component loads with it.
              let out = code;
              for (const m of [...code.matchAll(SIDE_EFFECT_IMPORT_RE)]) {
                const resolved = await this.resolve(m[2], id, { skipSelf: true });
                if (!resolved || resolved.external || resolved.id.startsWith('\0') || resolved.id.includes('/node_modules/')) continue;
                const target = resolved.id.split('?')[0].replaceAll('\\', '/');
                if (!SCRIPT_RE.test(target) || !/@Component\s*\(/.test(readFileSync(target, 'utf8'))) continue;
                await this.load({ id: resolved.id }); // its transform names the tag and emits its module
                if (splitFiles.has(target)) out = out.replace(m[0], '');
              }
              // The entry: a build input, or the script an html entry loads (the html module itself is the entry then).
              const info = this.getModuleInfo(id);
              if (!info?.isEntry && !htmlScripts.has(file)) return out === code ? null : { code: out, map: null };
              const [name, from] = lazy.plan ? ['bootAuto', LAZY_AUTO_FILE] : ['boot', LAZY_CLIENT_FILE];
              return { code: `${out}\nimport { ${name} as __rsLazyBoot } from ${JSON.stringify(from)};\n__rsLazyBoot(${JSON.stringify(MANIFEST_PLACEHOLDER)});\n`, map: null };
            })();
          },
        },
        transformIndexHtml: {
          order: 'post',
          handler(html) {
            if (!lazyActive() || !lazy.preload || !lazyManifest || !lazyMod) return undefined;
            const tags = lazyMod.preloadLinks(html, lazyManifest, lazyBase.endsWith('/') || lazyBase === '' ? lazyBase : lazyBase + '/');
            return tags.length ? tags : undefined;
          },
        },
      }
    : null;
  // `intlCache` (vite-intl.js): after Vite's TypeScript transform, so what it parses is JavaScript.
  const intlPlugin = {
    name: 'stencilrs:intl-cache',
    enforce: 'post',
    transform: {
      filter: { id: { include: /\.[cm]?[jt]sx?(?:\?|$)/, exclude: [/\/node_modules\//, /\.d\.ts(?:\?|$)/, /^\0/] }, code: 'Intl' },
      handler(code, id) {
        const file = id.split('?')[0].replaceAll('\\', '/');
        if (specPage || id.startsWith('\0') || file.includes('/node_modules/') || !SCRIPT_RE.test(file) || file.endsWith('.d.ts') || OWN_RUNTIME_FILES.has(file) || file === INTL_CACHE_FILE) return null;
        return rewriteIntl(code, id, INTL_CACHE_FILE, this.parse ? (c) => this.parse(c, { lang: 'js' }) : undefined);
      },
    },
  };
  // Vite 8: the dev server is bundled unless the user says otherwise (vite-bundled-dev.js). `post`: what other plugins' `config` set
  // (the inputs, `bundledDev` itself) is seen.
  let bundledDevNote = null;
  const bundledDevPlugin = {
    name: 'stencilrs:bundled-dev-default',
    config: {
      order: 'post',
      async handler(userConfig, env) {
        bundledDevNote = null;
        if (env?.command !== 'serve' || env.isPreview || env.isSsrBuild || ssr || specPage || process.env.VITEST) return null;
        if (!(parseInt(this?.meta?.viteVersion, 10) >= 8) || userConfig.experimental?.bundledDev !== undefined) return null;
        // A server of its own renders the pages (SSR, Storybook, a backend): they are no build input. `lazy.dev` loads source URLs.
        if (userConfig.server?.middlewareMode || userConfig.appType === 'custom' || userConfig.build?.ssr || (lazy && lazy.dev)) return null;
        const { bundledDevDefault } = await import('./vite-bundled-dev.js');
        const found = bundledDevDefault(userConfig);
        if (found.reason) bundledDevNote = { level: 'info', text: `[stencilrs] dev server not bundled (${found.reason}); set experimental.bundledDev to choose` };
        else if (found.skipped.length) bundledDevNote = { level: 'warn', text: `[stencilrs] bundled dev: ${found.skipped.join(', ')} left out (a module script that is not a file); experimental.bundledDev: false serves every page unbundled` };
        return found.config ?? null;
      },
    },
    configResolved(config) {
      if (bundledDevNote) config.logger[bundledDevNote.level](bundledDevNote.text);
    },
  };
  const plugins = intlCache ? [plugin, intlPlugin] : [plugin];
    // With `lazy` undefined these two go last: `enforce: 'pre'` orders them as before, and `stencilrs()[0]` stays the compiler.
  return (lazy ? [lazyRuntimePlugin, lazyPlugin, ...plugins, bundledDevPlugin] : [...plugins, bundledDevPlugin, lazyRuntimePlugin, lazyPlugin]).filter(Boolean);
}

/** @stencil/unplugin's `stencilSpecPage`, compiled by stencilrs: for `newSpecPage` in Vitest. */
export const stencilrsSpecPage = (options = {}) => stencilrs({ ...options, mode: 'spec-page' });

export default stencilrs;
