// Ionic core through stencilrs (npm run build:stencilrs): the same migrated/ source `stencil build` takes,
// compiled by the @popcorn245/stencilrs Vite plugin into dist-stencilrs/.
//
//   dist-stencilrs/ionic.js    one ES module: Ionic's global script (`initialize()`), ion-icon, then every
//                              component registered with customElements.define (the "bundle" a script
//                              tag loads; mode styles ios/md come from the .ios.scss/.md.scss files)
//   dist-stencilrs/css/        Ionic's global stylesheets (core, normalize, structure, typography, utilities,
//                              palettes), from src/css/**/*.scss, as `stencil build` writes them to css/
//
// The compiler runs from this folder (process.cwd()) so that Sass is found in this node_modules.
import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import stencilrs from '@popcorn245/stencilrs/vite';
import { cachedCompiler } from './scripts/global-css-cache.mjs';
import { ionicHydrateOptions } from './scripts/hydrate-options.mjs';
import { defineConfig, type Plugin } from 'vite';

// Ionic's Sass still uses `@import`, global built-ins and other deprecated features (about 2,000 lines of warnings per build).
const silenceDeprecations = ['import', 'global-builtin', 'color-functions', 'if-function'] as const;
const here = fileURLToPath(new URL('.', import.meta.url));
const src = join(here, 'migrated/src');
const walk = (d: string): string[] =>
  readdirSync(d).flatMap((n) => (statSync(join(d, n)).isDirectory() ? walk(join(d, n)) : [join(d, n)]));

// One entry: Ionic's global script first (it sets the mode before any element connects), then ion-icon,
// then every file that declares a @Component. Written on each build, git-ignored.
// IONIC_SUBSET=tabs: only what the islands `app-tabs` page renders (docs/spike-build-flags.md), for the bundle-size measurements.
// IONIC_FOLD=0: `foldRuntimeFlags: false` (the plugin's default is on), for the unfolded baseline.
const TABS_SUBSET = ['app', 'tabs', 'tab', 'tab-bar', 'tab-button', 'label', 'header', 'toolbar', 'title', 'content', 'card', 'card-header', 'card-title', 'card-subtitle', 'card-content', 'list', 'item', 'avatar', 'note', 'searchbar', 'toggle', 'select', 'select-option', 'input', 'checkbox', 'button', 'ripple-effect', 'backdrop', 'spinner', 'popover', 'text', 'badge', 'chip', 'skeleton-text'];
const subset = process.env.IONIC_SUBSET === 'tabs' ? new Set(TABS_SUBSET) : null;
// IONIC_EXCLUDE=textarea,select: drop these component folders from the entry (a build that runs while one fails to compile).
const exclude = new Set((process.env.IONIC_EXCLUDE ?? '').split(',').map((s) => s.trim()).filter(Boolean));
// IONIC_RUNTIME=stencilrs: the plugin's own runtime (`stencilrs({ runtime: 'stencilrs' })`), not the default Stencil one.
const runtime = process.env.IONIC_RUNTIME === 'stencilrs' ? ({ runtime: 'stencilrs' } as const) : {};
// IONIC_LAZY=1 (either runtime): `lazy: true`, each tag a module of its own that the loader imports when the tag appears (docs/vite-plugin.md).
// ionic.js is then the loader entry, so pages and the harness load it as before. ion-icon (ionicons ships it compiled) is a tag of its own through `lazy.tags`.
// `lazy.warm`: ion-select builds its popover in the click handler; loaded only then, the handler stops at the import and the click's label focus lands mid-presentation (issue #285).
const lazy = process.env.IONIC_LAZY === '1';
const components = walk(join(src, 'components'))
  .filter((f) => f.endsWith('.tsx') && /^\s*@Component\(/m.test(readFileSync(f, 'utf8')))
  // walk() joins with the platform separator: compare on forward slashes, or every Windows build throws here.
  .filter((f) => !subset || subset.has(f.replaceAll('\\', '/').split('/components/')[1].split('/')[0]))
  .filter((f) => !exclude.has(f.replaceAll('\\', '/').split('/components/')[1].split('/')[0]))
  .sort();
// IONIC_PAGES=1: the @Page app's components (pages/, scripts/build-pages.mjs) are part of the client too.
if (process.env.IONIC_PAGES === '1') components.push(...walk(join(here, 'pages')).filter((f) => f.endsWith('.tsx')).sort());
const libDir = join(here, '.lib');
mkdirSync(libDir, { recursive: true });
const entry = join(libDir, 'ionic.ts');
const rel = (f: string) => relative(libDir, f).replace(/\\/g, '/');
// Ionic's global script has to run before the first component is defined: defining a component upgrades the
// elements already in the page, which read their mode at once. Its own module, imported first, does that.
writeFileSync(join(libDir, 'init.ts'), `import initialize from '${rel(join(src, 'global/ionic-global.ts'))}';\ninitialize();\n`);
writeFileSync(join(libDir, 'ion-icon.ts'), `import { defineCustomElement } from 'ionicons/components/ion-icon.js';\ndefineCustomElement();\n`);
writeFileSync(
  entry,
  [
    `import './init';`,
    ...(process.env.IONIC_HYDRATE_CLIENT === '1' || lazy ? [] : [`import { defineCustomElement as defineIonIcon } from 'ionicons/components/ion-icon.js';`]),
    `export { initialize } from '${rel(join(src, 'global/ionic-global.ts'))}';`,
    ...components.map((f) => `import '${rel(f)}';`),
    ...(process.env.IONIC_HYDRATE_CLIENT === '1' ? [`import '/__stencilrs_collection__/ionicons/components/icon/icon.js.tsx';`] : lazy ? [] : [`defineIonIcon();`]),
    '',
  ].join('\n'),
);

// src/css/**/*.scss to css/**/*.css, what the `stencil build` output keeps in css/: compressed Sass, as `stencil build`'s
// build:stencil step does (scripts/build.mjs). Vite's own preprocessCSS is not used: its
// Sass worker pool keeps the process alive after the build.
// Compiled with sass-embedded when the harness has it (all sheets at once, in one compiler process that is disposed when
// the build ends), else with `sass`, one after another. Cached as the plugin caches component styles (vite-css.js): in
// memory across rebuilds of `vite build --watch`, and on disk (node_modules/.cache/stencilrs/ionic-global-css); a file is
// recompiled only when it or a file Sass loaded for it (`loadedUrls`) changed, by content hash.
const sassOptions = { style: 'compressed' as const, silenceDeprecations: [...silenceDeprecations] };
type AsyncCompiler = { compileAsync(path: string, options: typeof sassOptions): Promise<{ css: string; loadedUrls: URL[] }>; dispose(): Promise<void> };
let embedded: Promise<AsyncCompiler | null> | undefined;
const embeddedCompiler = () =>
  (embedded ??= import('sass-embedded').then(
    (m) => (m.initAsyncCompiler() as Promise<AsyncCompiler>),
    () => null, // not installed: `sass`
  ));
const disposeCompiler = async () => {
  const c = embedded;
  embedded = undefined;
  await (await c)?.dispose();
};
// The Sass version for the cache key, from the package.json of the package that compiles: `import * as sass` would load
// Sass (about 100 ms) on every config load, dev server included. `sass` is imported only when sass-embedded is missing.
const requireFrom = createRequire(import.meta.url);
const sassVersion = (pkg: string): string => {
  try {
    return (JSON.parse(readFileSync(requireFrom.resolve(`${pkg}/package.json`), 'utf8')) as { version: string }).version;
  } catch {
    return 'unknown';
  }
};
const hasEmbedded = (() => {
  try {
    requireFrom.resolve('sass-embedded/package.json');
    return true;
  } catch {
    return false;
  }
})();
// Which package compiles is known from node_modules, without importing it: a build whose sheets all hit loads no Sass.
const compileGlobal = cachedCompiler({
  root: here,
  dir: join(here, 'node_modules/.cache/stencilrs/ionic-global-css'),
  salt: () => `${sassVersion(hasEmbedded ? 'sass-embedded' : 'sass')} ${JSON.stringify(sassOptions)}`,
  compile: async (file: string) => {
    const compiler = await embeddedCompiler();
    const result = compiler ? await compiler.compileAsync(file, sassOptions) : (await import('sass')).compile(file, sassOptions);
    return { css: result.css, deps: result.loadedUrls.filter((u) => u.protocol === 'file:').map((u) => fileURLToPath(u)) };
  },
});
const globalCss = (): Plugin => {
  // Started at buildStart, so Sass runs beside the bundle rather than after it; awaited where css/ is emitted.
  let pending: Promise<{ files: string[]; codes: string[] }> | undefined;
  return {
    name: 'ionic-global-css',
    apply: 'build', // the dev server never emitted css/, and must not start Sass
    buildStart() {
      const files = walk(join(src, 'css')).filter((f) => f.endsWith('.scss'));
      pending = Promise.all(files.map(compileGlobal)).then((codes) => ({ files, codes }));
      pending.catch(() => {}); // reported where it is awaited: a build that fails first must not leave it unhandled
    },
    async generateBundle() {
      const { files, codes } = await pending!;
      files.forEach((file, i) => {
        this.emitFile({ type: 'asset', fileName: `css/${relative(join(src, 'css'), file).replace(/\.scss$/, '.css')}`, source: codes[i] + '\n' });
      });
    },
    // The compiler process would keep the process alive: stopped when a build ends, and with the watcher in `--watch`.
    async closeBundle() {
      if (!this.meta.watchMode) await disposeCompiler();
    },
    async closeWatcher() {
      await disposeCompiler();
    },
  };
};

// IONIC_HYDRATE_CLIENT=1: the hydrating client (`hydrateClient`, docs/vite-plugin.md): the runtime adopts server-rendered nodes, every
// component is its own module (components/<tag>.js, listed in components.json), and Ionic's global script is init.js (load it first).
const hydrateClient = process.env.IONIC_HYDRATE_CLIENT === '1';
// ion-icon is the one component outside migrated/: the ionicons package ships it compiled, with a runtime of its own that does not hydrate.
// `hydrateClient.collections` compiles it from the collection as the hydrate build does (scripts/hydrate-options.mjs), with the same stylesheet repair.
const hydrateCss = ionicHydrateOptions(here.replace(/[\\/]$/, '')).stencilrs.css;

export default defineConfig({
  root: join(here, 'migrated'),
  // Ionic's tsconfig `paths`, which Vite does not read.
  resolve: {
    alias: [
      { find: /^src\//, replacement: `${src}/` },
      { find: /^@utils\/test$/, replacement: join(src, 'utils/test/utils') },
      { find: /^@utils\//, replacement: `${join(src, 'utils')}/` },
      { find: /^@global\//, replacement: `${join(src, 'global')}/` },
    ],
  },
  // The dev server's watcher opens an fs.watch per file under migrated/ (slow on Windows). `stencil build` (npm run
  // build:stencil, in this folder) writes dist/ (types, collection) and .stencil/ there; the plugin's default also
  // skips www/, loader/ and hydrate/. `components/` is Stencil's standalone output folder (never source: that is src/).
  plugins: [stencilrs({ ...runtime, ...(lazy ? { lazy: { group: true, ...(process.env.IONIC_LAZY_AUTO === '1' ? { plan: 'auto' as const } : {}), tags: { 'ion-icon': join(libDir, 'ion-icon.ts') }, warm: { 'ion-select': ['ion-popover', 'ion-select-popover'] } } } : {}), dts: process.env.IONIC_DTS === '1', watchIgnore: ['.stencil', '.stencil-standalone', 'www', 'dist', 'loader', 'hydrate', 'components'], css: { sass: { silenceDeprecations: [...silenceDeprecations] } }, verbose: true, ...(process.env.IONIC_MODES ? { styleModes: process.env.IONIC_MODES.split(',') } : {}), ...(process.env.IONIC_FOLD === '0' ? { foldRuntimeFlags: false } : subset ? { foldRuntimeFlags: { dirs: [...subset].map((c) => join(src, 'components', c)) } } : {}), ...(hydrateClient ? { hydrateClient: { collections: ['ionicons'], islands: true, split: process.env.IONIC_HYDRATE_SPLIT !== '0' }, css: hydrateCss } : { buildFlags: { hydrateClientSide: false } }) }), globalCss()],
  build: {
    outDir: process.env.IONIC_OUT_DIR ?? join(here, 'dist-stencilrs'),
    emptyOutDir: true,
    minify: process.env.IONIC_NO_MINIFY ? false : true,
    lib: hydrateClient && process.env.IONIC_HYDRATE_SPLIT !== '0' ? { entry: { ionic: entry, init: join(libDir, 'init.ts') }, formats: ['es'], fileName: (_f, name) => `${name}.js` } : { entry, formats: ['es'], fileName: 'ionic' },
    // Lazy builds: the plugin groups the small chunks the tags share (`lazy.group`), and nothing is tuned here.
    rollupOptions: { output: { assetFileNames: '[name][extname]' } },
  },
});
