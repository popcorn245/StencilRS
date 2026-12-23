// Component stylesheets for the Vite plugin: @stencil/unplugin's `src/css.ts`, with Stencil's JS
// `scopeCss` replaced by stencilrs' port. Self-contained: nothing here needs `@stencil/core`.
//
// A style import the compiler emits, `./foo.css?tag=my-cmp&encapsulation=scoped[&mode=ios]`,
// resolves to a `\0stencil-css:` virtual id, and loads as `export default () => "…css…"` after
// Sass/Less -> PostCSS -> lightningcss -> `scopeCss` (scoped encapsulation only), with the scope id
// `sc-<tag>`, or `sc-<tag>-<mode>` for a mode's stylesheet (`styleUrls: { ios, md }`). (@stencil/unplugin
// scopes every mode to `sc-<tag>`, so the runtime's `sc-<tag>-ios` host class never matches its CSS.)
//
// Steps run when their package is installed, as in @stencil/unplugin. When one can't be loaded
// from here, `load` returns null so @stencil/unplugin (which resolves it from its own place)
// does the work. Global stylesheets (`globalStyle`, `stencil-component-globals`) and `docs`
// are not component styles: they stay with @stencil/unplugin.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { availableParallelism } from 'node:os';
import { dirname, extname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { scopeCss } from './index.js';
import { createStore } from './vite-css-store.js';

const STENCIL_CSS_RE = /\.(?:css|scss|sass|less|styl)\?[^/]*\btag=/;
export const STENCIL_CSS_PREFIX = '\0stencil-css:';

let reqCwd = null;
let reqInst = null;
const projectRequire = () => {
  const cwd = process.cwd();
  if (cwd !== reqCwd) {
    reqCwd = cwd;
    reqInst = createRequire(join(cwd, 'noop.js'));
  }
  return reqInst;
};

const packageExists = (name) => {
  for (let dir = process.cwd(); ; dir = dirname(dir)) {
    if (existsSync(join(dir, 'node_modules', name, 'package.json'))) return true;
    if (dirname(dir) === dir) break;
  }
  try {
    projectRequire().resolve(`${name}/package.json`);
    return true;
  } catch {
    return false;
  }
};

const packageVersionCache = new Map();

/**
 * The installed version of a package as the project (or, with `from`, that package) resolves it; null when unknown.
 * Found by walking up from the package's entry point: a package's `exports` may hide its package.json from `resolve`.
 */
const packageVersion = (name, from) => {
  const key = `${process.cwd()}\0${name}\0${from ?? ''}`;
  if (packageVersionCache.has(key)) return packageVersionCache.get(key);
  let version = null;
  try {
    let req = projectRequire();
    if (from) req = createRequire(req.resolve(`${from}/package.json`));
    for (let dir = dirname(req.resolve(name)); ; dir = dirname(dir)) {
      try {
        const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
        if (pkg.name === name) {
          version = pkg.version ?? null;
          break;
        }
      } catch {}
      if (dirname(dir) === dir) break;
    }
  } catch {}
  packageVersionCache.set(key, version);
  return version;
};

/**
 * `import(name)`, from the project first: a package linked into node_modules (`file:` dependencies,
 * workspaces) resolves from its real path, where the project's own Sass / PostCSS / lightningcss
 * are out of reach.
 */
const importFromProject = async (name) => {
  try {
    const mod = await import(pathToFileURL(projectRequire().resolve(name)).href);
    // The CommonJS build (what `require.resolve` finds): its exports are the default, not named exports.
    return mod.default && typeof mod.default === 'object' ? { ...mod.default, ...mod } : mod;
  } catch {
    return import(name);
  }
};

/**
 * Stencil's own `optimizeCss` (`@stencil/core/compiler`: autoprefix at its default targets, then its CSS parser and
 * serializer as the whitespace-only minifier), loaded from the project. Only `minify: 'stencil'` needs it.
 */
let stencilOptimizeCss;
const loadStencilOptimizeCss = () =>
  (stencilOptimizeCss ??= (async () => {
    const pkg = projectRequire().resolve('@stencil/core/package.json');
    return (await import(pathToFileURL(join(dirname(pkg), 'dist/compiler/index.mjs')).href)).optimizeCss;
  })());

/** `stripCssComments` of Stencil's `css-to-esm`: the block comments outside strings. */
const stripCssComments = (input) => {
  let inside = null;
  let out = '';
  for (let i = 0; i < input.length; i++) {
    const c = input[i];
    if (input[i - 1] !== '\\' && (c === '"' || c === "'")) {
      if (inside === c) inside = null;
      else if (!inside) inside = c;
    }
    if (!inside && c === '/' && input[i + 1] === '*') {
      let j = i + 2;
      while (j < input.length && !(input[j] === '*' && input[j + 1] === '/')) j++;
      i = j + 1;
      continue;
    }
    out += c;
  }
  return out;
};

/** @stencil/unplugin's `resolveStencilCss`. */
export function resolveStencilCss(specifier, importer) {
  if (!STENCIL_CSS_RE.test(specifier)) return null;
  const [base, query] = specifier.split('?');
  const absBase = resolve(dirname(importer), base);
  const ext = extname(absBase);
  const stem = absBase.slice(0, absBase.length - ext.length);
  return `${STENCIL_CSS_PREFIX}${stem}?${query}&__ext=${encodeURIComponent(ext.slice(1))}`;
}

/** The stylesheet's file and the `tag` / `encapsulation` of a `\0stencil-css:` id. */
export function parseStencilCssId(id) {
  const rest = id.slice(STENCIL_CSS_PREFIX.length);
  const q = rest.indexOf('?');
  const stem = q === -1 ? rest : rest.slice(0, q);
  const params = new URLSearchParams(q === -1 ? '' : rest.slice(q + 1));
  return {
    file: `${stem}.${decodeURIComponent(params.get('__ext') ?? 'css')}`,
    tag: params.get('tag') ?? '',
    encapsulation: params.get('encapsulation') ?? 'none',
    mode: params.get('mode') ?? '',
  };
}

/** lightningcss' unminified output (one declaration per line, indented) without its line breaks and indentation. */
const compactWhitespace = (css) =>
  css
    .replace(/([{};,])[ \t]*\n\s*/g, '$1')
    .replace(/\s*\n\s*/g, ' ')
    .trim();

// What this file and the package are: the output of the chain depends on this code and on stencilrs' scopeCss (the native module).
let ownKey;
const OWN_KEY = () => {
  if (ownKey) return ownKey;
  let pkg = '';
  try {
    pkg = JSON.parse(readFileSync(fileURLToPath(new URL('./package.json', import.meta.url)), 'utf8')).version;
  } catch {}
  let self = '';
  try {
    self = createHash('sha1').update(readFileSync(fileURLToPath(import.meta.url))).digest('hex');
  } catch {}
  return (ownKey = `${pkg}:${self}`);
};

const postcssConfigCache = new Map();

const sha = (...parts) => {
  const h = createHash('sha1');
  for (const p of parts) h.update(String(p)).update('\0');
  return h.digest('hex');
};
// What a file's content hashed to, by its stat: a shared Sass partial that 190 stylesheets depend on is read and hashed
// once, not once per stylesheet per rebuild. A file stamped (mtime, size) as when it was hashed is not read again, unless
// it was modified within the last 2 s (git's "racy" case: a later edit of the same size could keep the mtime).
const hashByStamp = new Map();
// `stamps` (the disk store of stamps, keyed by `rel`) carries the same across processes: a file whose (mtime, size) are as when it was
// hashed in an earlier build, and was already 2 s old then, is not read again. A dependency that changed has another stamp and is hashed.
const hashNow = (f, stamps, rel) => {
  const st = statSync(f, { bigint: true, throwIfNoEntry: false });
  if (!st?.isFile()) return 'missing'; // a dependency that vanished: differs from any recorded hash, so the stylesheet recompiles (and reports it)
  const stamp = `${st.mtimeNs}:${st.size}`;
  const known = hashByStamp.get(f);
  if (known?.stamp === stamp) return known.hash;
  const persisted = stamps?.get(rel);
  if (persisted?.[0] === stamp) {
    hashByStamp.set(f, { stamp, hash: persisted[1] });
    return persisted[1];
  }
  let hash;
  try {
    hash = createHash('sha1').update(readFileSync(f)).digest('hex');
  } catch {
    return 'missing';
  }
  if (Date.now() - Number(st.mtimeNs / 1000000n) > 2000) {
    hashByStamp.set(f, { stamp, hash });
    stamps?.set(rel, [stamp, hash]);
  } else hashByStamp.delete(f);
  return hash;
};

// A stylesheet's text, by its stat: read again only when (mtime, size) changed or it was modified within the last 2 s. The project's
// stylesheet scan (vite-fallback.js) reads through this too, so the build's `load` of the same file does not read it a second time.
const sourceByStamp = new Map();
export const readSource = (f) => {
  const st = statSync(f, { bigint: true, throwIfNoEntry: false });
  if (!st?.isFile()) return readFileSync(f, 'utf-8');
  const stamp = `${st.mtimeNs}:${st.size}`;
  const known = sourceByStamp.get(f);
  if (known?.stamp === stamp) return known.text;
  const text = readFileSync(f, 'utf-8');
  if (Date.now() - Number(st.mtimeNs / 1000000n) > 2000) sourceByStamp.set(f, { stamp, text });
  else sourceByStamp.delete(f);
  return text;
};

/** `node_modules/.cache/stencilrs/<kind>` of the nearest node_modules above the working directory, or null. */
export const diskCacheDir = (kind = 'sass') => {
  for (let dir = process.cwd(); ; dir = dirname(dir)) {
    if (existsSync(join(dir, 'node_modules'))) return join(dir, 'node_modules', '.cache', 'stencilrs', kind);
    if (dirname(dir) === dir) return null;
  }
};

/**
 * The browsers `stencil build` autoprefixes for (`DEFAULT_BROWSER_TARGETS` in @stencil/core's
 * compiler, `autoprefixCss: true`). A browserslist query, resolved when the stylesheets load.
 */
export const STENCIL_CSS_TARGETS = ['last 2 Chrome versions', 'last 2 Firefox versions', 'last 2 Safari versions', 'last 2 Edge versions', 'iOS >= 16', 'Android >= 13', '> 0.5%', 'not dead'];

/**
 * The chain's packages, loaded lazily, once. null when an installed one fails to import from
 * here: the caller leaves the stylesheet to @stencil/unplugin.
 */
export function createCssPipeline(options = {}) {
  // `targets`: a browserslist query (string or array), or lightningcss' own targets object, or false for none.
  // Default: Stencil's autoprefix targets. `minify`: `true` is lightningcss' minify (shortens values: `bold` to `700`,
  // `none` to `0 0`, `translate3d(x, 0, 0)` to `translate(x)`); `'whitespace'` (the default in a build) keeps the values
  // lightningcss prints without it and drops the whitespace, which is what `stencil build` ships (autoprefix, then its
  // own whitespace-only minifier); `false` (the default in dev) leaves the output as printed. `'stencil'` is Stencil's
  // own `transformCssToEsm` order and minifier, byte for byte: scopeCss, then its `optimizeCss` (autoprefix and its CSS
  // serializer), newlines and tabs as spaces, comments stripped. What a hydrate app's styles are (`@popcorn245/stencilrs/ssr`).
  // Needs `@stencil/core`.
  // `transform`: `(css, file) => css | undefined`, run on the stylesheet after Sass / Less and before the rest of the chain.
  // `sass`: passed to Sass' `compileString` (silenceDeprecations, loadPaths, quietDeps, ...).
  // `cache`: results are reused while a stylesheet and every file Sass loaded for it (`loadedUrls`) are unchanged, so a
  // watch rebuild recompiles only what an edit touched. In memory always; also on disk (node_modules/.cache/stencilrs)
  // for the Sass step, unless `false` / 'memory', or the Sass options hold functions or importers (not hashable).
  // The cache keys name files relative to the Vite root (posix separators), so a checkout at another path, a CI cache restored
  // elsewhere, still hits. The plugin sets the root (`load.setRoot`); until then it is the working directory.
  let root = process.cwd();
  const toRel = (f) => {
    const r = relative(root, f);
    return (isAbsolute(r) ? f : r).replaceAll('\\', '/');
  };
  const fromRel = (r) => resolve(root, r);
  const { targets: targetsOption = STENCIL_CSS_TARGETS, minify: minifyOption, sass: sassOptions = {}, cache: cacheOption = true, transform: transformOption } = options;
  const sassOptionsKey = (() => {
    if (sassOptions.functions || sassOptions.importers || sassOptions.logger) return null;
    try {
      // An absolute path inside the options (`loadPaths`) is keyed relative to the root: a moved checkout keeps its entries.
      return JSON.stringify(sassOptions, (_k, v) => (typeof v === 'string' && isAbsolute(v) ? toRel(v) : v));
    } catch {
      return null;
    }
  })();
  const memCache = cacheOption !== false;
  const diskCache = cacheOption === true && sassOptionsKey !== null ? diskCacheDir() : null;
  // Within one build a file is looked at once (`newBuild`); null until the plugin says a build starts (a dev server never does).
  let hashesOfBuild = null;
  const stamps = diskCache && createStore(join(diskCache, '..', 'stamps'));
  const sassStore = diskCache && createStore(diskCache);
  const hashFile = (f) => hashNow(f, stamps, toRel(f));
  const fileHash = (f) => {
    if (!hashesOfBuild) return hashFile(f);
    let hash = hashesOfBuild.get(f);
    if (hash === undefined) hashesOfBuild.set(f, (hash = hashFile(f)));
    return hash;
  };
  const depsCurrent = (depHashes) => depHashes.every(([f, h]) => fileHash(fromRel(f)) === h); // paths root-relative
  const sassMemo = new Map(); // key -> { css, deps, depHashes }
  const outputMemo = new Map(); // key -> { code, deps }
  let targets; // lightningcss' targets, resolved once
  let targetsPromise;
  const resolveTargets = () => {
    if (targets !== undefined) return targets;
    if (!targetsOption) return (targets = null);
    if (typeof targetsOption === 'object' && !Array.isArray(targetsOption)) return (targets = targetsOption);
    return (targetsPromise ??= (async () => {
      const explicit = targetsOption !== STENCIL_CSS_TARGETS;
      // The resolved targets are a function of the query and of the browserslist, caniuse-lite and lightningcss versions (the
      // browser data ships in caniuse-lite): kept on disk under that key, so a build does not load browserslist and its data (~40 ms).
      const versions = [packageVersion('browserslist'), packageVersion('caniuse-lite', 'browserslist'), packageVersion('lightningcss')];
      const cacheFile = diskCache && versions.every(Boolean) ? join(diskCache, '..', 'targets', `${sha('targets', ...versions, JSON.stringify(targetsOption))}.json`) : null;
      if (cacheFile) {
        try {
          return (targets = JSON.parse(readFileSync(cacheFile, 'utf8')));
        } catch {}
      }
      try {
        const mod = await importFromProject('browserslist');
        const browserslist = typeof mod === 'function' ? mod : mod.default;
        targets = mods.lightningcss.browserslistToTargets(browserslist(targetsOption));
        if (cacheFile) {
          try {
            mkdirSync(dirname(cacheFile), { recursive: true });
            const tmp = `${cacheFile}.${process.pid}.tmp`;
            writeFileSync(tmp, JSON.stringify(targets));
            renameSync(tmp, cacheFile);
          } catch {}
        }
      } catch (err) {
        if (explicit) {
          targetsPromise = undefined;
          throw new Error(`[stencilrs] css.targets needs the browserslist package: ${err.message}`);
        }
        targets = null; // no browserslist here: no targets, as before
      }
      return targets;
    })());
  };
  // Sass: `sass-embedded` when the project has it (a native compiler process: stylesheets compile concurrently, off the main
  // thread), else `sass` (compiles synchronously, one at a time).
  const hasSassEmbedded = packageExists('sass-embedded');
  const sassPackage = hasSassEmbedded ? 'sass-embedded' : 'sass';
  const has = { sass: hasSassEmbedded || packageExists('sass'), less: packageExists('less'), postcss: packageExists('postcss') && packageExists('postcss-load-config'), lightningcss: packageExists('lightningcss') };
  const mods = {};
  const loadingMods = {};
  // sass-embedded, unless it does not load (its platform binary is missing): then `sass`, if installed. Imported once; the
  // plugin starts it early (`preloadSass`) so the first stylesheet does not wait for the module to load.
  let sassModule;
  const loadSassModule = () =>
    (sassModule ??= importFromProject(sassPackage).catch((err) => {
      if (sassPackage === 'sass' || !packageExists('sass')) throw err;
      return importFromProject('sass');
    }));
  const loadMod = (name) => {
    if (name in mods) return Promise.resolve(mods[name]);
    return (loadingMods[name] ??= (name === 'sass' ? loadSassModule() : importFromProject(name))
      .then((m) => (mods[name] = m))
      .catch(() => (mods[name] = null)));
  };
  const need = async (ext) => {
    const names = [];
    const wantsSass = has.sass && (ext === 'scss' || ext === 'sass');
    if (wantsSass) names.push('sass');
    else if (has.less && ext === 'less') names.push('less');
    if (has.postcss) names.push('postcss', 'postcss-load-config');
    if (has.lightningcss) names.push('lightningcss');
    const missing = names.filter((n) => !(n in mods));
    if (missing.length) await Promise.all(missing.map(loadMod));
    return names.every((n) => mods[n]);
  };

  // sass-embedded: one compiler process, shared; at most `availableParallelism()` compilations in flight. It is started on
  // the first compilation (or warmed by `preloadSass(true)` during builds) and stopped by `dispose` (a running one keeps the
  // process alive); a compilation after `dispose` starts a new one.
  let asyncCompiler = null;
  let compilerGen = 0;
  const maxConcurrent = Math.max(1, availableParallelism());
  let running = 0;
  const waiting = [];
  const slot = async () => {
    if (running >= maxConcurrent) await new Promise((r) => waiting.push(r));
    else running++;
  };
  const release = () => {
    const next = waiting.shift();
    if (next) next(); // the slot passes on
    else running--;
  };
  const compileSassUncached = async (source, filePath, indented) => {
    const mainUrl = `file://${filePath}`;
    const opts = { ...sassOptions, url: new URL(mainUrl), syntax: indented ? 'indented' : 'scss' };
    let result;
    if (String(mods.sass.info).startsWith('sass-embedded')) {
      await slot();
      try {
        const compiler = await (asyncCompiler ??= mods.sass.initAsyncCompiler());
        result = await compiler.compileStringAsync(source, opts);
      } finally {
        release();
      }
    } else {
      result = mods.sass.compileString(source, opts);
    }
    const deps = result.loadedUrls.filter((u) => u.protocol === 'file:' && u.href !== mainUrl).map((u) => fileURLToPath(u));
    return { css: result.css, deps };
  };
  let sassVersion;
  // The key: the file, its content hash, the syntax, Sass' version and options. The entry also holds the hash of each file Sass loaded.
  const sassKeyOf = (version, source, filePath, indented, sourceHash) => sha('sass', version, sassOptionsKey, indented, toRel(filePath), sourceHash ?? sha(source));
  const cachedSass = (key) => {
    const hit = sassMemo.get(key) ?? sassStore?.get(key);
    if (!hit || !depsCurrent(hit.depHashes)) return null;
    sassMemo.set(key, hit);
    return hit;
  };
  const compileSass = async (source, filePath, indented, sourceHash = null) => {
    if (!memCache || sassOptionsKey === null) return await compileSassUncached(source, filePath, indented);
    sassVersion ??= String(mods.sass.info).split('\t')[1] ?? String(mods.sass.info); // 'dart-sass\t1.99.0\t...' and 'sass-embedded\t1.99.0\t...' alike: the cache does not depend on which package compiled
    const key = sassKeyOf(sassVersion, source, filePath, indented, sourceHash);
    const hit = cachedSass(key);
    if (hit) return { css: hit.css, deps: hit.deps.map(fromRel), key: sha(key, ...hit.depHashes.flat()) };
    const { css, deps } = await compileSassUncached(source, filePath, indented);
    const entry = { css, deps: deps.map(toRel), depHashes: deps.map((d) => [toRel(d), fileHash(d)]) };
    sassMemo.set(key, entry);
    sassStore?.set(key, entry);
    return { css, deps, key: sha(key, ...entry.depHashes.flat()) };
  };
  const compileLess = async (source, filePath) => {
    const result = await mods.less.default.render(source, { filename: filePath, paths: [dirname(filePath)] });
    return { css: result.css, deps: result.imports ?? [] };
  };
  const runPostCss = async (css, filePath) => {
    const dir = dirname(filePath);
    let config = postcssConfigCache.get(dir);
    if (config === undefined) {
      try {
        const loaded = await mods['postcss-load-config'].default({}, dir);
        config = { plugins: loaded.plugins, options: loaded.options };
      } catch {
        config = null;
      }
      postcssConfigCache.set(dir, config);
    }
    if (!config?.plugins.length) return css;
    return (await mods.postcss.default(config.plugins).process(css, { ...config.options, from: filePath })).css;
  };

  /**
   * @stencil/unplugin's `loadStencilCss`, without the final-output cache.
   * @returns `{ code, deps }`, or null to leave the stylesheet to @stencil/unplugin
   */
  const loadUncached = async (id, isDev, known = null, sourceHash = null, parsed = null) => {
    const { file, tag, encapsulation, mode } = parsed ?? parseStencilCssId(id);
    if (known === null && !existsSync(file)) return { code: 'export default () => ""', deps: [] };
    const ext = extname(file).slice(1);
    if (!(await need(ext))) return null;
    let css = known ?? readSource(file); // `known`: what `load` just read
    let deps = [];
    let sassKey = null;
    if (has.sass && (ext === 'scss' || ext === 'sass')) ({ css, deps, key: sassKey } = await compileSass(css, file, ext === 'sass', sourceHash));
    else if (has.less && ext === 'less') ({ css, deps } = await compileLess(css, file));
    // Everything after Sass is a function of the CSS it produced and of the id: reuse the whole output while both are unchanged.
    const outKey = sassKey ? sha(sassKey, id, isDev) : null;
    const memo = outKey && outputMemo.get(outKey);
    if (memo) return memo;
    // `css.transform(css, file)`: a repair for a stylesheet the toolchain cannot take as it is (the `transform` of a Stencil CSS plugin). Pure: the output is memoized.
    if (transformOption) css = (await transformOption(css, file)) ?? css;
    if (has.postcss) css = await runPostCss(css, file);
    const lightningTargets = has.lightningcss ? await resolveTargets() : null;
    const minify = minifyOption ?? (isDev ? false : 'whitespace');
    if (minify === 'stencil') {
      // Stencil scopes first, then autoprefixes and minifies (`transformCssToEsm`): not this chain's lightningcss.
      if (encapsulation === 'scoped' && tag) {
        try {
          css = scopeCss(css, mode ? `sc-${tag}-${mode}` : `sc-${tag}`, false);
        } catch {
          return null; // a stylesheet stencilrs' scopeCss rejects: Stencil's decides
        }
      }
      const { output, diagnostics } = await (await loadStencilOptimizeCss())({ input: css, filePath: file, autoprefixer: true, minify: true });
      const failed = diagnostics.find((d) => d.level === 'error');
      if (failed) throw new Error(`${file}: ${failed.messageText}`);
      const text = stripCssComments(output.replace(/[\n\r\t]/g, ' '));
      const stencilOut = { code: `export default () => ${JSON.stringify(text)};`, deps };
      if (outKey) outputMemo.set(outKey, stencilOut);
      return stencilOut;
    }
    const lower = (code) => {
      const out = mods.lightningcss.transform({ filename: file, code: Buffer.from(code), minify: minify === true, ...(lightningTargets ? { targets: lightningTargets } : {}) }).code.toString();
      return minify === 'whitespace' ? compactWhitespace(out) : out;
    };
    const scoped = encapsulation === 'scoped' && tag;
    // Stencil's getScopeId(tag, mode): a mode's stylesheet (`styleUrls: { ios, md }`) is scoped to `sc-<tag>-<mode>`,
    // the class the runtime puts on the host and its children for that mode.
    const scope = (code) => scopeCss(code, mode ? `sc-${tag}-${mode}` : `sc-${tag}`, false);
    let scopedFirst = false;
    if (has.lightningcss) {
      try {
        css = lower(css);
      } catch (err) {
        // `::slotted(*) h1` (a scoped component's own way of styling slotted content's descendants) is
        // not valid CSS: lightningcss refuses it, while `stencil build` rewrites the selector (scopeCss)
        // before it optimizes. Do the same for the stylesheets lightningcss rejects.
        // lightningcss's message has neither file nor position: `file:line:col: message`, as @stencil/unplugin (rc.20+) names it
        const at = () => `${file}${err.loc ? `:${err.loc.line}:${err.loc.column}` : ''}: ${err.message}`;
        if (!scoped) {
          err.message = at();
          throw err;
        }
        scopedFirst = true;
        try {
          css = lower(scope(css));
        } catch {
          err.message = at(); // the first error: its position is in the stylesheet as written
          throw err;
        }
      }
    }
    if (scoped && !scopedFirst) {
      try {
        css = scope(css);
      } catch {
        return null; // a stylesheet stencilrs' scopeCss rejects: Stencil's decides
      }
    }
    const out = { code: `export default () => ${JSON.stringify(css)};`, deps };
    if (outKey) outputMemo.set(outKey, out);
    return out;
  };
  // The final output of a stylesheet (Sass / Less, PostCSS, lightningcss, scopeCss), kept in memory and on disk, keyed by
  // everything the output is a function of that can be known without loading a compiler: the sheet's text, its id (tag,
  // encapsulation, mode), the mode (dev / build), the options, and the version of each package in the chain (read from its
  // package.json). Files it was built from (`deps`: what Sass loaded) are checked by content hash. A build in which every
  // stylesheet hits imports neither Sass nor lightningcss nor browserslist.
  // Not cached: a `transform` function or Sass functions / importers / logger (not hashable), PostCSS (its config is code),
  // a package whose version is unknown.
  const finalStore = diskCache && createStore(join(diskCache, '..', 'css'));
  const finalMemo = new Map(); // key -> { out: { code, deps (absolute) }, depHashes (root-relative) }
  let versionsKey;
  const chainVersions = () => {
    if (versionsKey !== undefined) return versionsKey;
    const names = [
      [sassPackage, has.sass],
      ['less', has.less],
      ['lightningcss', has.lightningcss],
      ['browserslist', has.lightningcss && targetsOption && !(typeof targetsOption === 'object' && !Array.isArray(targetsOption))],
    ];
    const parts = [];
    for (const [name, wanted] of names) {
      if (!wanted) continue;
      const v = packageVersion(name);
      if (!v) return (versionsKey = null);
      parts.push(`${name}@${v}`);
      if (name === 'browserslist') {
        const c = packageVersion('caniuse-lite', 'browserslist');
        if (!c) return (versionsKey = null);
        parts.push(`caniuse-lite@${c}`);
      }
    }
    if (minifyOption === 'stencil') {
      const v = packageVersion('@stencil/core');
      if (!v) return (versionsKey = null);
      parts.push(`@stencil/core@${v}`);
    }
    return (versionsKey = parts.join(','));
  };
  const finalKey = (parsed, isDev, sourceHash) => {
    if (!memCache || transformOption || has.postcss) return null;
    const { file, tag, encapsulation, mode } = parsed;
    const ext = extname(file).slice(1);
    if ((ext === 'scss' || ext === 'sass') && sassOptionsKey === null) return null;
    const versions = chainVersions();
    if (versions === null) return null;
    const minify = minifyOption ?? (isDev ? false : 'whitespace');
    return sha('css', OWN_KEY(), versions, ext, toRel(file), sourceHash, tag, encapsulation, mode, isDev, minify, JSON.stringify(targetsOption), ext === 'scss' || ext === 'sass' ? sassOptionsKey : '');
  };
  const load = async function load(id, isDev) {
    const parsed = parseStencilCssId(id);
    const { file } = parsed;
    if (!existsSync(file)) return { code: 'export default () => ""', deps: [] };
    const source = readSource(file);
    const sourceHash = memCache ? sha(source) : null;
    const key = sourceHash === null ? null : finalKey(parsed, isDev, sourceHash);
    if (key) {
      let hit = finalMemo.get(key);
      const disk = !hit && finalStore?.get(key);
      if (disk) hit = { out: { code: disk.code, deps: disk.deps.map(fromRel) }, depHashes: disk.depHashes };
      if (hit && depsCurrent(hit.depHashes)) {
        finalMemo.set(key, hit);
        return hit.out;
      }
    }
    const out = await loadUncached(id, isDev, source, sourceHash, parsed);
    if (key && out) {
      const depHashes = out.deps.map((d) => [toRel(d), fileHash(d)]);
      finalMemo.set(key, { out, depHashes });
      finalStore?.set(key, { code: out.code, deps: out.deps.map(toRel), depHashes });
    }
    return out;
  };
  /**
   * The Sass step alone, for `docs` (vite-project.js), which reads the comments of the compiled stylesheet: the result the component's own stylesheet
   * is made from, so a sheet is compiled once for both, and not at all when the cache has it (Sass is then not even loaded). Null when Sass is not
   * here, or its options drop the comments (`style: 'compressed'`).
   */
  load.sassCss = async (source, filePath) => {
    if (!has.sass || (sassOptions.style ?? 'expanded') !== 'expanded') return null;
    const indented = extname(filePath) === '.sass';
    if (memCache && sassOptionsKey !== null) {
      const version = sassVersion ?? packageVersion(sassPackage);
      const hit = version && cachedSass(sassKeyOf(version, source, filePath, indented, null));
      if (hit) return hit.css;
    }
    if (!(await loadMod('sass'))) return null;
    return (await compileSass(source, filePath, indented)).css;
  };
  /** The Vite root: cache keys name files relative to it. */
  load.setRoot = (dir) => {
    root = resolve(dir);
    versionsKey = undefined;
  };
  /**
   * Starts importing the Sass package without waiting for it (the plugin calls this once the project is known to have Sass
   * stylesheets). With `warmCompiler` (builds, which call `dispose`), also warms `sass-embedded`'s async compiler process.
   */
  load.preloadSass = (warmCompiler = false) => {
    // Not when the disk cache already holds stylesheets: a build that hits every one never loads Sass, and one that misses
    // starts the import at its first miss (`need`).
    try {
      if (finalStore?.populated) return;
    } catch {}
    if (!has.sass) return;
    const gen = compilerGen;
    const p = loadSassModule();
    if (warmCompiler) {
      p.then((mod) => {
        if (gen !== compilerGen || !mod || !String(mod.info).startsWith('sass-embedded')) return;
        if (!asyncCompiler) {
          const c = mod.initAsyncCompiler();
          c.catch(() => {
            if (asyncCompiler === c) asyncCompiler = null;
          });
          asyncCompiler = c;
        }
      }).catch(() => {});
    } else {
      p.catch(() => {}); // a failure surfaces in `need`, as without the preload
    }
  };
  /** Writes the cache entries made since the last call (one file per cache); also done when the process exits. */
  load.flush = () => {
    sassStore?.flush();
    finalStore?.flush();
    stamps?.flush();
  };
  // A dev server ends with Ctrl-C, a signal: no `exit` event, so what it compiled would be lost and compiled again by the next start.
  let flushTimer = null;
  let flushedAt = 0;
  /** Writes them once no stylesheet was compiled for 2 s, and not more often than every 30 s (a write is the whole file). */
  load.flushSoon = () => {
    clearTimeout(flushTimer);
    flushTimer = setTimeout(() => {
      flushedAt = Date.now();
      load.flush();
    }, Math.max(2000, flushedAt + 30_000 - Date.now()));
    flushTimer.unref();
  };
  /** Loads and warms up what compiles the stylesheet `file` (Sass, lightningcss), so that the first edit does not wait for it. Its result is dropped. */
  load.warm = async (file) => {
    const gen = compilerGen;
    const ext = extname(file).slice(1);
    try {
      if (!has.sass || !(await need(ext)) || gen !== compilerGen) return;
      await compileSassUncached(readSource(file), file, ext === 'sass');
      if (has.lightningcss) await resolveTargets();
    } catch {}
  };
  /** A build starts: what a file hashed to is remembered until the next one. */
  load.newBuild = () => {
    hashesOfBuild = new Map();
  };
  /** Files are looked at again each time (a dev server, between two hot updates). */
  load.endBuild = () => {
    hashesOfBuild = null;
  };
  /** Stops the Sass compiler process (sass-embedded). A later compilation starts it again. */
  load.dispose = async () => {
    compilerGen++;
    const compiler = asyncCompiler;
    asyncCompiler = null;
    if (compiler) {
      try {
        await (await compiler).dispose();
      } catch {}
    }
  };
  return load;
}
