// The project-wide part of the Vite plugin's `docs`, `types`, `include` and `exclude` options, which
// @stencil/unplugin does with Stencil's compiler (and so with TypeScript, ~700 ms): the file filter
// (`transformInclude`), the scan of the project's components, the manifest behind the `@stencil/unplugin/docs`
// virtual module, and `components.d.ts` in `srcDir`. The generators are in vite-docs.js; this is the
// bookkeeping around them, as unplugin's `project-scan.ts` and `component-types.ts` do it.
//
// Nothing here loads TypeScript while every component compiles in stencilrs. A file with something stencilrs
// does not port yet (a `stencilrs:` diagnostic) gets its metadata from Stencil's compiler, for that file only.
// What this cannot do (CSS-only components, a `stencil.config` it can not load) is reported by `unsupported`, and
// the plugin then hands `docs` / `types` to @stencil/unplugin as before.
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, extname, join, posix, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { transpileMany } from './index.js';
import { createFileFilter, globFileFilter } from './vite-filter.js';

export { createFileFilter, globFileFilter };

import { addGeneratedDocTags, cmpMetaToDocsComponent, collectStyleDocs, generateComponentTypesFile, generateManifest, hasComponentDecorator, metaOfResult, metaOptions, normalizePath, stencilMeta, stencilrsMeta } from './vite-docs.js';

// ---- stencil.config ---------------------------------------------------------------------------------------------

const CONFIG_CANDIDATES = ['stencil.config.ts', 'stencil.config.mts', 'stencil.config.js', 'stencil.config.mjs'];
const STENCIL_CONFIG_KEYS = new Set(['namespace', 'srcDir', 'outputTargets', 'plugins', 'signalBacking', 'compat']);
const looksLikeConfig = (v) => v !== null && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).some((k) => STENCIL_CONFIG_KEYS.has(k));

/** jiti, which @stencil/unplugin loads `stencil.config.ts` with: from the project, or from where unplugin is. */
async function importJiti(root) {
  const tries = [() => createRequire(join(root, 'noop.js')).resolve('jiti'), () => createRequire(import.meta.resolve('@stencil/unplugin')).resolve('jiti')];
  for (const resolveJiti of tries) {
    try {
      return await import(pathToFileURL(resolveJiti()).href);
    } catch {}
  }
  return null;
}

/** The fields of the project's `stencil.config` that docs and types read (`srcDir`, `signalBacking`), or `undefined` if it can't be read. */
async function loadConfigSubset(root) {
  for (const name of CONFIG_CANDIDATES) {
    const path = join(root, name);
    if (!existsSync(path)) continue;
    const jiti = await importJiti(root);
    if (!jiti) return undefined;
    try {
      const mod = await jiti.createJiti(import.meta.url).import(path);
      const raw = mod.config ?? (looksLikeConfig(mod.default) ? mod.default : null);
      if (!raw || typeof raw !== 'object') return {};
      const result = {};
      if (raw.signalBacking === true) result.signalBacking = true;
      if (typeof raw.srcDir === 'string') result.srcDir = raw.srcDir;
      // An output target that server-renders: Stencil then builds its client with `hydrateClientSide` on.
      if (Array.isArray(raw.outputTargets) && raw.outputTargets.some((t) => t && (t.type === 'dist-hydrate-script' || t.type === 'ssr'))) result.serverRenders = true;
      return result;
    } catch {
      return {};
    }
  }
  return {};
}

/** Whether the project's `stencil.config` has an output target that server-renders (`dist-hydrate-script`, `ssr`). False when there is none or it can't be read. */
export async function configServerRenders(root) {
  return !!(await loadConfigSubset(root))?.serverRenders;
}

// ---- the project ---------------------------------------------------------------------------------------------

const isTsSourceFile = (abs) => (abs.endsWith('.tsx') || abs.endsWith('.ts')) && !abs.endsWith('.d.ts');

function collectFiles(dir, matches, out) {
  let entries;
  try {
    // By name, as Node lists them on Linux: Bun gives the directory's own order, and the docs follow the order of the files.
    entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1));
  } catch {
    return;
  }
  for (const entry of entries) {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
    const abs = join(dir, entry.name);
    if (entry.isDirectory()) collectFiles(abs, matches, out);
    else if (entry.isFile() && matches(abs)) out.push(abs);
  }
}

/** Resolve a package the way the project does (then from the working directory, then from here), and import it; null when it is not installed. */
async function importFromProject(name, root) {
  for (const base of [join(root, 'noop.js'), join(process.cwd(), 'noop.js'), import.meta.url]) {
    try {
      return await import(pathToFileURL(createRequire(base).resolve(name)).href);
    } catch {}
  }
  return null;
}

/**
 * The stylesheet tools `docs` needs: Sass and Less to compile a stylesheet (as unplugin's `compileCssForDocs`: no other
 * step), and postcss for a stylesheet with custom properties. `sassCss` (the plugin's: vite-css.js) compiles a Sass stylesheet
 * with the component stylesheets' own compiler, options and cache; without it, or when it gives null, `sass` does it here.
 */
function createStyleTools(getRoot, sassCss = async () => null) {
  let loading;
  let sassLoading;
  let mods = null;
  let compiled = new Map(); // stylesheet -> `{ css }` or `{ error }`, while a scan runs
  const unwrap = (m) => (m && m.default && !m.compileString && !m.render && !m.parse ? m.default : m);
  const loadSass = () => (sassLoading ??= (async () => unwrap((await importFromProject('sass', getRoot())) ?? (await importFromProject('sass-embedded', getRoot()))))());
  const load = () =>
    (loading ??= (async () => {
      const less = unwrap(await importFromProject('less', getRoot()));
      const postcss = await importFromProject('postcss', getRoot());
      mods = { less, postcss: postcss?.default ?? postcss };
      return mods;
    })());
  const compile = async (abs) => {
    const { less } = await load();
    const ext = extname(abs).slice(1);
    const text = readFileSync(abs, 'utf-8');
    if (ext === 'scss' || ext === 'sass') {
      const css = await sassCss(text, abs);
      if (css !== null) return css;
      const sass = await loadSass();
      const url = new URL(`file://${abs}`);
      return sass ? sass.compileString(text, { url, syntax: ext === 'sass' ? 'indented' : 'scss' }).css : text;
    }
    if (less && ext === 'less') return (await less.render(text, { filename: abs, paths: [dirname(abs)] })).css;
    return text;
  };
  return {
    async prepare() {
      return load();
    },
    /** Compile these stylesheets at once; `css` has them until `release`. */
    async precompile(files) {
      await Promise.all([...new Set(files)].filter((f) => existsSync(f)).map((f) => compile(f).then((css) => compiled.set(f, { css }), (error) => compiled.set(f, { error }))));
    },
    release() {
      compiled = new Map();
    },
    hasPostcss: async () => !!(await load()).postcss,
    async css(abs) {
      if (!existsSync(abs)) return null;
      const known = compiled.get(abs);
      if (!known) return compile(abs);
      if (known.error) throw known.error;
      return known.css;
    },
    // Read once `prepare` has run. Stencil's own parser needs postcss for a stylesheet with custom properties: without it, unsupported.
    get postcss() {
      return (
        mods?.postcss ??
        (() => {
          throw Object.assign(new Error('postcss is not installed'), { code: 'NO_POSTCSS' });
        })
      );
    },
  };
}

/** The stylesheet files a component links. `componentPath`: its file. */
const stylesheetsOf = (cmp, componentPath) =>
  (cmp.styles ?? []).flatMap((style) => (style.externalStyles ?? []).map((external) => resolve(dirname(componentPath), external.originalComponentPath ?? external.relativePath)));

/**
 * @param {object} options
 * @param {{ docs?: boolean, types?: boolean, include?: unknown, exclude?: unknown, stencilConfig?: object }} options.stencil the plugin's @stencil/unplugin options
 * @param {string} [options.root] the project root (`setRoot` changes it)
 * @param {boolean} options.resolveImports follow imports for prop and event types, as `stencil build` does
 * @param {(source: string, file: string) => Promise<string | null>} [options.sassCss] compiles a Sass stylesheet for `docs` (`load.sassCss` of vite-css.js)
 * @param {boolean} [options.generatedTags] docs carry the `@default` and `@readonly` tags `stencil build` adds (docs-json has them); false: as @stencil/unplugin's
 */
export function createProject({ stencil, root = process.cwd(), resolveImports, generatedTags = true, onUnported, sassCss }) {
  const filter = createFileFilter(stencil.include ?? [/\.tsx?$/], stencil.exclude ?? ['node_modules/**']);
  const docsOn = !!stencil.docs;
  const typesOn = !!stencil.types;
  const tools = createStyleTools(() => root, sassCss);
  /** tag -> docs component, tag -> compiler metadata, source file -> tags. */
  const docsRegistry = new Map();
  const metaRegistry = new Map();
  const tagsByFile = new Map();
  /** stylesheet -> tags of the components that link it. */
  const tagsByStylesheet = new Map();
  let typesConfig = null;
  let unsupported = null;
  let scanned = null;
  let done = false;
  let background = false;
  /** Component files `note`d before the scan is done. */
  const notedEarly = new Map();
  const counts = { stencilrs: 0, stencil: 0 };
  /** The files whose metadata came from Stencil's compiler. */
  const fallbackFiles = new Set();

  /** The metadata of the components of one file: stencilrs' (`result`, when the scan compiled it already), or Stencil's for a file stencilrs does not port yet. */
  async function metaOf(file, code, result) {
    const own = result ? metaOfResult(file, result, { onUnported }) : stencilrsMeta(file, code, { resolveImports, onUnported });
    if (own) {
      counts.stencilrs++;
      return own;
    }
    counts.stencil++;
    fallbackFiles.add(normalizePath(file, false));
    return stencilMeta(file, code);
  }

  /** The components of a file, in place of what it had before. `metas`: its metadata, when the scan has it already. */
  async function register(file, code, metas) {
    const abs = normalizePath(file, false);
    for (const tag of tagsByFile.get(abs) ?? []) {
      docsRegistry.delete(tag);
      metaRegistry.delete(tag);
    }
    tagsByFile.delete(abs);
    if (!hasComponentDecorator(code)) return false;
    const items = (metas ?? (await metaOf(file, code))).filter((item) => item.tagName);
    if (!items.length) return false;
    if (docsOn) await tools.prepare();
    for (const item of items) {
      if (generatedTags) addGeneratedDocTags(item);
      if (stencil.docs === true) {
        try {
          await collectStyleDocs(item, abs, tools);
        } catch (e) {
          if (e.code !== 'NO_POSTCSS') throw e;
          unsupported = 'stylesheets with custom properties, and no postcss installed';
          return false;
        }
      }
      docsRegistry.set(item.tagName, cmpMetaToDocsComponent(item, abs));
      metaRegistry.set(item.tagName, item);
      for (const sheet of stylesheetsOf(item, abs)) {
        const css = normalizePath(sheet, false);
        if (!tagsByStylesheet.has(css)) tagsByStylesheet.set(css, new Set());
        tagsByStylesheet.get(css).add(item.tagName);
      }
    }
    tagsByFile.set(abs, items.map((i) => i.tagName));
    return true;
  }

  /** What can be told without reading a component: `unsupported`, and the project's TypeScript files. */
  let checked = null;
  async function check() {
    await loadConfig();
    if (unsupported) return [];
    // CSS-only components (`@component` in a stylesheet) are parsed by Stencil's compiler.
    const files = [];
    collectFiles(process.cwd(), (abs) => isTsSourceFile(abs) || abs.endsWith('.css'), files);
    for (const css of files) {
      if (!css.endsWith('.css')) continue;
      try {
        if (readFileSync(css, 'utf-8').includes('@component')) {
          unsupported = `CSS-only components (${css})`;
          return [];
        }
      } catch {}
    }
    return files.filter((abs) => isTsSourceFile(abs) && filter(abs));
  }

  async function scan(files) {
    if (!docsOn && !typesOn) return; // `include` / `exclude` alone: nothing reads the registries
    if (background) await scanBetween(files);
    else await scanAtOnce(files);
    for (const [file, code] of notedEarly) if (!tagsByFile.has(file)) await register(file, code);
  }

  /** A dev server that scans beside the page's requests answers them in between. */
  async function scanBetween(files) {
    const { drain } = await import('./vite-hot.js');
    await drain([...files], async (abs) => {
      let code;
      try {
        code = readFileSync(abs, 'utf-8');
      } catch {
        return;
      }
      await register(abs, code);
    });
  }

  /** A build: every file in one batch, on every core and off the main thread. */
  async function scanAtOnce(files) {
    const sources = [];
    for (const abs of files) {
      try {
        const code = readFileSync(abs, 'utf-8');
        if (hasComponentDecorator(code)) sources.push([abs, code]);
      } catch {}
    }
    const results = await transpileMany(sources.map(([abs, code]) => ({ source: code, options: metaOptions(abs, { resolveImports }) })));
    const metas = await Promise.all(sources.map(([abs, code], i) => metaOf(abs, code, results[i].error ? undefined : results[i])));
    if (stencil.docs === true) await tools.precompile(sources.flatMap(([abs], i) => metas[i].flatMap((item) => stylesheetsOf(item, abs))));
    // In the order of the files, those Stencil's compiler read last.
    const byStencil = (i) => fallbackFiles.has(normalizePath(sources[i][0], false));
    for (const wave of [false, true]) await Promise.all(sources.map(([abs, code], i) => (byStencil(i) === wave ? register(abs, code, metas[i]) : null)));
    tools.release();
  }

  /** The `docs`-and-`types` config; `undefined` when it can't be read (`unsupported`). */
  async function loadConfig() {
    const detected = await loadConfigSubset(root);
    if (detected === undefined) {
      unsupported = 'a stencil.config it can not load (jiti is not installed)';
      return;
    }
    const merged = { ...detected, ...stencil.stencilConfig };
    typesConfig = { srcDir: resolve(root, merged.srcDir ?? 'src'), signalBacking: !!merged.signalBacking };
  }

  const metaOfFile = (abs) => JSON.stringify((tagsByFile.get(abs) ?? []).map((tag) => metaRegistry.get(tag)));
  const byTagName = (a, b) => a.tagName.localeCompare(b.tagName);
  const typesContent = () => generateComponentTypesFile([...metaRegistry.values()].sort(byTagName), typesConfig);

  /** Write `<srcDir>/components.d.ts` unless it already has this content. */
  function writeTypes() {
    if (!typesOn || !typesConfig) return false;
    const filePath = join(typesConfig.srcDir, 'components.d.ts');
    const content = typesContent();
    let existing;
    try {
      existing = readFileSync(filePath, 'utf-8');
    } catch {}
    if (existing === content) return false;
    writeFileSync(filePath, content);
    return true;
  }

  return {
    filter,
    /** The Vite project root (`stencil.config` and `srcDir` are read from it), known once the config is resolved. */
    setRoot(dir) {
      root = dir;
    },
    counts,
    fallbackFiles,
    /** Why docs / types need @stencil/unplugin after all (known after `start`), or null. */
    get unsupported() {
      return unsupported;
    },
    /** Scan the project once (unplugin's `buildStart`): the registries, then `components.d.ts`. */
    start({ beside = false } = {}) {
      background = beside;
      scanned ??= (async () => {
        const files = await (checked ??= check());
        if (!unsupported) await scan(files);
        done = true;
        if (!unsupported) writeTypes();
      })();
      return scanned;
    },
    /** Whether `start` can wait: `unsupported` is known now and will not change. */
    async canWait() {
      await (checked ??= check());
      return !unsupported && !(stencil.docs === true && !(await tools.hasPostcss()));
    },
    /** The docs components (`JsonDocsComponent`, without readme, usage and dependencies) of the scanned project. */
    docsComponents() {
      return [...docsRegistry.values()];
    },
    /** The component files the registries were read from. */
    files() {
      return [...tagsByFile.keys()];
    },
    /** `@stencil/unplugin/docs`: the manifest, as JSON. */
    manifestJson() {
      return JSON.stringify(generateManifest([...docsRegistry.values()]));
    },
    /** A component file the scan did not see (outside the working directory): added when it is compiled. */
    async note(file, code) {
      if (!docsOn || unsupported) return;
      const abs = normalizePath(file, false);
      if (tagsByFile.has(abs) || !filter(abs)) return;
      if (!done) notedEarly.set(abs, code);
      else await register(abs, code);
    },
    /**
     * A source file or stylesheet changed, was added or deleted: bring the registries up to date and rewrite
     * `components.d.ts`. Resolves to whether the docs changed.
     */
    async changed(file) {
      if (unsupported || !scanned) return false;
      await scanned;
      const abs = normalizePath(file, false);
      let docsChanged = false;
      let typesChanged = false;
      if (isTsSourceFile(abs) && filter(abs)) {
        const before = JSON.stringify((tagsByFile.get(abs) ?? []).map((t) => docsRegistry.get(t)));
        let code = '';
        try {
          code = readFileSync(abs, 'utf-8');
        } catch {}
        const typesBefore = typesOn && metaOfFile(abs);
        try {
          await register(abs, code);
        } catch {
          return false;
        }
        // Most edits leave the component's interface alone: the declarations of the whole project are not generated again for them.
        typesChanged = typesOn && typesBefore !== metaOfFile(abs);
        docsChanged = docsOn && before !== JSON.stringify((tagsByFile.get(abs) ?? []).map((t) => docsRegistry.get(t)));
      } else if (!abs.endsWith('.css')) {
        return false;
      } else if (docsOn) {
        for (const tag of tagsByStylesheet.get(abs) ?? []) {
          const owner = [...tagsByFile].find(([, tags]) => tags.includes(tag))?.[0];
          if (!owner) continue;
          const before = JSON.stringify(docsRegistry.get(tag));
          try {
            await register(owner, readFileSync(owner, 'utf-8'));
          } catch {}
          if (JSON.stringify(docsRegistry.get(tag)) !== before) docsChanged = true;
        }
      }
      if (typesChanged) writeTypes();
      return docsChanged;
    },
  };
}
