// Loading a hydrate app, shared by express.js (in-process renders) and express-worker.js (pool threads).
import { enableCompileCache as enable } from 'node:module';
import { isAbsolute, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { hasStringVariant, loadStringRenderToString } from './express-string.js';

/** The `file:` URL of a hydrate app given as a path or URL; undefined for anything else (a module object, a promise). */
export const hydrateHref = (app) =>
  app instanceof URL ? app.href : typeof app === 'string' ? pathToFileURL(isAbsolute(app) ? app : resolve(app)).href : undefined;

/** The `renderToString` of a hydrate app module, or a TypeError. */
export const pickRenderToString = (app) => {
  // A CommonJS hydrate app arrives as `{ default: { renderToString } }`.
  const renderToString = app?.renderToString ?? app?.default?.renderToString;
  if (typeof renderToString !== 'function') throw new TypeError('stencilEngine: `hydrate` has no renderToString (expected a hydrate app module, or a path to one)');
  return renderToString;
};

/**
 * Node's on-disk compile cache (`module.enableCompileCache`, Node 22.1+) for every module loaded after this call: the hydrate
 * app is ~2 MB of JavaScript and the cache replaces most of its parse and compile. A no-op on a Node without it, with
 * `false`, or when `NODE_DISABLE_COMPILE_CACHE` is set (Node's own switch). `dir` is the cache directory (default:
 * Node's, under the OS temp dir). Never throws: a read-only disk just means no cache.
 */
export const enableCompileCache = (option = true) => {
  if (option === false || typeof enable !== 'function') return;
  try {
    if (typeof option === 'string') enable(option);
    else enable();
  } catch {
    // no cache: slower start, nothing else
  }
};

/**
 * The part of a `renderToString` result a fragment render hands back, as plain data (it crosses to a worker thread by structured clone,
 * so in-process and pooled renders return the same shape): the html, the `<style>` blocks of the render's head (`styles`), the components
 * it hydrated (`components`: `{ tag, mode, count, depth }`), their number (`hydratedCount`) and the diagnostics.
 */
/**
 * A fragment render's html without the component `<style sty-id>` elements Stencil 5.0.0-rc.18 moves to its start
 * (`moveComponentStylesIntoBody`, for `fullDocument: false`): those come back in `styles`, for the page to place once.
 */
const LEADING_STYLE_RE = /<style sty-id="([^"]*)"[^>]*>/y;

export const stripLeadingStyles = (html, styles) => {
  if (typeof html !== 'string' || !styles?.length) return html;
  const ids = new Set(styles.map((s) => s.id));
  let at = 0;
  for (;;) {
    LEADING_STYLE_RE.lastIndex = at;
    const m = LEADING_STYLE_RE.exec(html);
    if (!m || !ids.has(m[1])) break;
    const end = html.indexOf('</style>', at + m[0].length);
    if (end < 0) break;
    at = end + '</style>'.length;
  }
  return at ? html.slice(at) : html;
};

export const fragmentResult = (result) => ({
  html: stripLeadingStyles(result.html, result.styles),
  styles: (result.styles ?? []).map((s) => ({ ...s })),
  components: (result.components ?? []).map((c) => ({ ...c })),
  hydratedCount: result.hydratedCount ?? 0,
  diagnostics: result.diagnostics ?? [],
});

export const RUNTIMES = ['auto', 'stencil', 'stencilrs'];

/**
 * Which runtime built the app at `hydrate`: `'stencilrs'` (the string renderer, express-string.js) or `'stencil'` (Stencil's hydrate app).
 * `'auto'` is `'stencilrs'` for a path or URL with a string variant next to it (what `stringRenderer: true` writes), else `'stencil'`.
 */
export const resolveRuntime = (hydrate, runtime = 'auto') => {
  if (!RUNTIMES.includes(runtime)) throw new TypeError(`stencilEngine: \`runtime\` must be one of ${RUNTIMES.join(', ')}`);
  if (runtime !== 'auto') return runtime;
  const href = hydrateHref(hydrate);
  return href && hasStringVariant(href) ? 'stencilrs' : 'stencil';
};

/** The `renderToString` of the app at `app` (a module, or a path or URL), for the runtime it was built for. */
export const loadRenderToString = async (app, runtime) => {
  const href = hydrateHref(app);
  if (runtime === 'stencilrs') {
    if (!href) throw new TypeError("stencilEngine: with `runtime: 'stencilrs'`, `hydrate` must be a path or URL to the SSR build's entry (the string variant is found next to it)");
    return loadStringRenderToString(href);
  }
  return pickRenderToString(href ? await import(href) : app);
};
