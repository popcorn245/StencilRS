import { existsSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

import { bindingName, isMusl, platformKey, unsupportedPlatformError } from './binding.js';

const require = createRequire(import.meta.url);

// The binary for this platform: a local `npm run build:native` first, then the prebuilt package
// npm installed as an optional dependency.
const musl = isMusl();
const platform = bindingName(process.platform, process.arch, musl);
if (!platform) throw unsupportedPlatformError(process.platform, process.arch, musl);

const nativePath = (() => {
  const local = fileURLToPath(new URL(`./stencilrs.${platform}.node`, import.meta.url));
  if (existsSync(local)) return local;
  try {
    return require.resolve(`@popcorn245/stencilrs-${platform}`);
  } catch (cause) {
    throw new Error(
      `stencilrs: the binary for ${platformKey(process.platform, process.arch, musl)} is not installed ` +
        `(@popcorn245/stencilrs-${platform}; npm skips it with --no-optional or --omit=optional). ` +
        'Reinstall with optional dependencies, or build it from source with Rust: npm run build:native',
      { cause },
    );
  }
})();
// `analyze` and `transpile` return their result as one JSON string, parsed here: much cheaper
// than napi building the JS objects property by property.
const native = (() => {
  try {
    return require(nativePath);
  } catch (cause) {
    throw new Error(`stencilrs: cannot load the ${platform} binary at ${nativePath}: ${cause.message}`, { cause });
  }
})();

/** Changes whenever the native binary does: for build caches keyed on plugin output. */
export const buildId = (() => {
  const s = statSync(nativePath);
  return `${s.size}-${Math.round(s.mtimeMs)}`;
})();

/**
 * Read the Stencil components in one module.
 * @param {string} source module source (TS/TSX)
 * @param {string} fileName used to pick the parser (`.ts`, `.tsx`) and resolve relative imports
 * @param {{ resolveImports?: boolean, complexTypes?: boolean }} [options] resolveImports: build-accurate,
 *   follow imports like `stencil build`. complexTypes: report a prop, event or method whose
 *   `complexType` (`resolved`, `references`) cannot be computed as not ported (an error starting
 *   with `stencilrs:`); that member's `resolved` and `references` are then empty.
 * @returns {{ components: object[], diagnostics: object[] }}
 */
export const analyze = (source, fileName, options = {}) =>
  JSON.parse(native.analyze(source, fileName, options.resolveImports ?? false, options.complexTypes ?? false));

/**
 * Generate a component module, what Stencil's transpileSync emits.
 *
 * `componentExport` picks the output, as in Stencil: `'customelement'` (default, what
 * @stencil/unplugin uses), `'module'` (the class stays exported and is registered with
 * `proxyCustomElement`) or `'lazy'` (the lazy-loading `loader-bundle` shape; Stencil spells it
 * `null`, which is accepted too) or `'ssr'` (Stencil's hydrate / server-side rendering shape: the class stays
 * exported, with static `style` and `cmpMeta`; `coreImportPath` defaults to `@stencil/core/runtime/server`).
 * Decorated base classes and mixins are not ported for `'lazy'` and `'ssr'`:
 * those files report an error starting with `stencilrs:`, the signal to compile with Stencil.
 *
 * `componentMetadata: 'compilerstatic'` adds the compiler's metadata to each class as
 * `static get COMPILER_META()`, which `newSpecPage` registers components from. With
 * `componentExport: null`, `coreImportPath: '@stencil/core/testing'` and `style: null` it is
 * what @stencil/unplugin's `spec-page` mode compiles. The metadata carries the JSDoc and the
 * `complexType` of members; with `complexTypes` (on by default here) a type stencilrs cannot
 * resolve without the type checker is an error starting `stencilrs:`, the cue to use Stencil.
 * `componentMetadata: 'result'`: the same metadata beside the code instead of in it: `code` is what no `componentMetadata` generates, and
 * `compilerMeta` has each component's `static get COMPILER_META()` member text (one analysis, one generation; `complexTypes` stays as given).
 * `style: null` leaves styles out (Stencil's option; the default `'static'` keeps them).
 * @param {string} source module source (TS/TSX)
 * @param {{ file: string, componentExport?: 'customelement' | 'module' | 'lazy' | 'ssr' | 'stencilrs' | null, componentMetadata?: 'compilerstatic' | 'result' | null, style?: 'static' | null, coreImportPath?: string, jsx?: 'classic' | 'automatic', jsxImportSource?: string, resolveImports?: boolean, complexTypes?: boolean, sourceMap?: boolean, transformAsBaseClass?: boolean, useDefineForClassFields?: boolean, pageServer?: boolean, ssrRender?: boolean }} options
 * @returns {{ code: string, map: string | null, compilerMeta: string[], components: object[], diagnostics: object[], baseClasses: string[] }}
 */
export const transpile = (source, options) => JSON.parse(native.transpile(source, nativeOptions(options)));

const SSR_RENDER_KEY = Symbol.for('stencilrs.ssrRenderDepth');
/** Run `fn` with `ssrRender` defaulted to `enabled` for SSR `componentExport: 'stencilrs'` transpiles (used by `vite-string.js`). */
export const withSsrRender = async (enabled, fn) => {
  if (!enabled) return fn();
  globalThis[SSR_RENDER_KEY] = (globalThis[SSR_RENDER_KEY] | 0) + 1;
  try {
    return await fn();
  } finally {
    globalThis[SSR_RENDER_KEY] = (globalThis[SSR_RENDER_KEY] | 0) - 1;
  }
};

/** The options as the native binding names them (Stencil's `null` and `style: null` spellings). What `compileCache` keys a result on. */
export function nativeOptions(options) {
  const { style, componentMetadata, ...rest } = options;
  const ssrRender = options.ssrRender ?? (options.componentExport === 'stencilrs' && options.pageServer && (globalThis[SSR_RENDER_KEY] | 0) > 0 ? true : false);
  return {
    ...rest,
    ...(ssrRender ? { ssrRender: true } : {}),
    ...(options.componentExport === null ? { componentExport: 'lazy' } : {}),
    ...(componentMetadata ? { componentMetadata, ...(componentMetadata === 'compilerstatic' ? { complexTypes: options.complexTypes ?? true } : {}) } : {}),
    ...(style === null ? { emitStyles: false } : {}),
  };
}

/**
 * `transpile` on the libuv thread pool, off the main thread: a promise of exactly what
 * `transpile` returns. Many calls in flight run in parallel (the pool has 4 threads unless
 * `UV_THREADPOOL_SIZE` says otherwise), which is what a bundler's `transform` hook does. Options
 * that `transpile` would throw on reject the promise.
 * @param {string} source module source (TS/TSX)
 * @param {Parameters<typeof transpile>[1]} options as for `transpile`
 * @returns {Promise<ReturnType<typeof transpile>>}
 */
export const transpileAsync = async (source, options) => JSON.parse(await native.transpileAsync(source, nativeOptions(options)));

/**
 * `transpile` for many files at once, in parallel on one thread per core, results in input
 * order. Each file stands alone: one that fails does not fail the others. A file with a syntax
 * or analysis error has it in its `diagnostics`, as with `transpile`; where `transpile` would
 * throw (options it does not accept) the entry is `{ error: string }` instead of a result.
 * @param {{ source: string, options: Parameters<typeof transpile>[1] }[]} files
 * @returns {Promise<(ReturnType<typeof transpile> | { error: string })[]>}
 */
export const transpileMany = async (files) =>
  JSON.parse(await native.transpileMany(files.map(({ source, options }) => ({ source, options: nativeOptions(options) })))).map((r) =>
    'error' in r ? { error: r.error } : r.result,
  );

/** Reprint JavaScript through one printer, comments dropped, to compare outputs. */
export const normalize = (code) => native.normalize(code);

/**
 * Stencil's `scopeCss`: CSS rewritten for a `scoped` component.
 * @param {string} css
 * @param {string} scopeId `sc-<tag>`, plus `-<mode>` for a named mode
 * @param {boolean} [commentOriginalSelector] what the runtime passes; the compiler passes false
 * @returns {string}
 */
export const scopeCss = (css, scopeId, commentOriginalSelector = false) => native.scopeCss(css, scopeId, commentOriginalSelector);

/**
 * Stencil's `foldBuildFlags`: replace `Build.<flag>` reads, where `Build` is a named import from
 * `@stencil/core`, with the boolean literals in `flags`, so a bundler can drop the gated branches.
 * Each replacement is padded to the original length, so a source map for `code` stays valid.
 * Flags left out of `flags` are not folded.
 * @param {string} code JS or TS source
 * @param {string} fileName picks the parser (`.tsx`, `.ts`, `.jsx`, else JavaScript)
 * @param {Record<string, boolean>} flags e.g. `{ isBrowser: true, isServer: false }`
 * @returns {string | null} the folded code, or null if nothing was folded
 */
export const foldBuildFlags = (code, fileName, flags) => native.foldBuildFlags(code, fileName, flags);

/**
 * `components.d.ts` text for components, without Vite (vite-types.js, loaded on the first call: the 38 KB are not parsed by a build that
 * does not write declarations).
 * @param {{ file: string, source: string, components?: object[] }[]} modules
 * @param {{ outFile?: string, standalone?: boolean, readFile?: (file: string) => string | null }} [options]
 * @returns {{ code: string, components: string[], diagnostics: { file: string, message: string }[] }}
 */
export const generateTypes = (modules, options) => require('./vite-types.js').generateTypes(modules, options);
