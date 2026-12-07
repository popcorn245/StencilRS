// `lazy` (docs/vite-plugin.md, "Loading components per tag"): the build side of `lazy-client.js`. Option parsing, the tags a file's templates use,
// and what a production build does with its bundle: the manifest (inlined into each entry chunk, and a file for tooling) and the `modulepreload` links of an html entry.
// (The transform half, which drops the side-effect imports of component files and adds the loader to the entry, is in vite.js: it needs the plugin's state.)
import { posix } from 'node:path';

/** The placeholder `boot(...)` is called with in the entry; replaced by the manifest when the bundle is written. */
export const MANIFEST_PLACEHOLDER = '__STENCILRS_LAZY_MANIFEST__';
const PLACEHOLDER_RE = new RegExp(`(["'\`])${MANIFEST_PLACEHOLDER}\\1`);

/** `lazy`, normalised: `false`, or `{ manifest, dir, preload, tags }`. */
export function lazyOptions(option) {
  if (!option) return false;
  const o = option === true ? {} : option;
  if (typeof o !== 'object') throw new Error(`[stencilrs] lazy must be a boolean or an object, got ${JSON.stringify(option)}`);
  const { manifest = 'components.json', dir = 'components', preload = true, tags = {}, ...rest } = o;
  const unknown = Object.keys(rest);
  if (unknown.length) throw new Error(`[stencilrs] lazy: unknown option ${unknown.map((k) => JSON.stringify(k)).join(', ')} (manifest, dir, preload, tags)`);
  return { manifest: manifest === false ? false : String(manifest), dir: String(dir).replace(/^\/+|\/+$/g, ''), preload: !!preload, tags: { ...tags } };
}

const NAME = '[a-z][a-z0-9]*(?:-[a-z0-9]+)+';
const TAGS_RE = new RegExp(`<(${NAME})(?=[\\s/>\\\\])|\\bh\\(\\s*"(${NAME})"`, 'g');

/** The custom element names a compiled file's templates (`<ion-button ...` in a template string) and `h("tag")` calls write. A candidate list: the build keeps the ones that are components. */
export function scanTags(code) {
  const found = new Set();
  for (const m of code.matchAll(TAGS_RE)) found.add(m[1] ?? m[2]);
  return found;
}

/**
 * Each tag's closure: the other tags its module graph writes, transitively (a parent loads with its children, in one wave).
 * `files` is file -> tag, `scanned` file -> candidate names, `ctx` the plugin context (`getModuleInfo`).
 */
export function tagUses(ctx, files, scanned) {
  const known = new Set(files.values());
  const direct = new Map();
  for (const [file, tag] of files) {
    const uses = new Set();
    const seen = new Set([file]);
    const queue = [file];
    while (queue.length) {
      const id = queue.shift();
      for (const name of scanned.get(id) ?? []) if (known.has(name)) uses.add(name);
      for (const next of ctx.getModuleInfo(id)?.importedIds ?? []) {
        if (seen.has(next) || next.includes('/node_modules/') || next.startsWith('\0')) continue;
        seen.add(next);
        // Another component's file: it is a use, and its own uses come with it.
        if (files.has(next)) uses.add(files.get(next));
        else queue.push(next);
      }
    }
    uses.delete(tag);
    direct.set(tag, uses);
  }
  const closure = {};
  for (const tag of direct.keys()) {
    const all = new Set();
    const queue = [...direct.get(tag)];
    while (queue.length) {
      const t = queue.pop();
      if (t === tag || all.has(t)) continue;
      all.add(t);
      queue.push(...(direct.get(t) ?? []));
    }
    if (all.size) closure[tag] = [...all].sort();
  }
  return closure;
}

/**
 * Writes the bundle's lazy parts: the manifest asset, and for each entry chunk that carries the loader the manifest in place of the placeholder. Returns the manifest the html plugin preloads from.
 * `ctx` is the plugin context of `generateBundle`.
 */
export function writeLazy(ctx, bundle, { files, scanned, options, componentManifest }) {
  const uses = tagUses(ctx, files, scanned);
  const full = JSON.parse(componentManifest(bundle, files, uses));
  const tagChunks = new Set(Object.values(full.tags));
  if (options.manifest) ctx.emitFile({ type: 'asset', fileName: options.manifest, source: JSON.stringify(full, null, 2) + '\n' });
  const closureOf = (name, seen = new Set()) => {
    for (const i of bundle[name]?.imports ?? []) if (bundle[i] && !seen.has(i)) closureOf(i, seen.add(i));
    return seen;
  };
  for (const chunk of Object.values(bundle)) {
    if (chunk.type !== 'chunk' || !chunk.isEntry || tagChunks.has(chunk.fileName) || !PLACEHOLDER_RE.test(chunk.code)) continue;
    const dir = posix.dirname(chunk.fileName);
    const rel = (f) => posix.relative(dir, f);
    // What the entry loads anyway is not worth a preload link.
    const base = closureOf(chunk.fileName);
    const chunks = [];
    const index = new Map();
    const needs = {};
    for (const [tag, file] of Object.entries(full.tags)) {
      const list = full.imports[file].filter((c) => !base.has(c) && !tagChunks.has(c) && !bundle[c]?.isEntry);
      if (!list.length) continue;
      needs[tag] = list.map((c) => {
        if (!index.has(c)) (index.set(c, chunks.length), chunks.push(rel(c)));
        return index.get(c);
      });
    }
    const styles = modeSheets(bundle, full.tags, rel);
    const manifest = { t: Object.fromEntries(Object.entries(full.tags).map(([t, f]) => [t, rel(f)])), ...(Object.keys(uses).length ? { u: uses } : {}), ...(options.preload && Object.keys(styles).length ? { s: styles } : {}), ...(options.preload && chunks.length ? { c: chunks, i: needs } : {}) };
    chunk.code = chunk.code.replace(PLACEHOLDER_RE, () => JSON.stringify(manifest));
  }
  return full;
}

/** `<link rel="modulepreload">` tags for the custom elements an html entry's markup uses, from the manifest: the tags' modules and their shared chunks, with the tags they use. */
export function preloadLinks(html, full, base = '/') {
  const names = new Set();
  for (const m of html.matchAll(new RegExp(`<(${NAME})(?=[\\s/>])`, 'g'))) if (full.tags[m[1]]) names.add(m[1]);
  const files = new Set();
  for (const tag of [...names].flatMap((t) => [t, ...(full.uses?.[t] ?? [])])) {
    files.add(full.tags[tag]);
    for (const c of full.imports[full.tags[tag]] ?? []) files.add(c);
  }
  return [...files].map((f) => ({ tag: 'link', attrs: { rel: 'modulepreload', crossorigin: true, href: base + f }, injectTo: 'head' }));
}

// `import a0 from "./x.ios.scss?tag=ion-x&mode=ios&encapsulation=shadow"`: a style mode's stylesheet, as the compiler writes the import.
const MODE_SHEET_RE = /^import (\w+) from ("[^"\n]*[?&]mode=[^"\n]*");$/gm;

/**
 * A tag module's style mode sheets as chunks of their own: each mode's `import a0 from "...mode=ios"` becomes `const a0 = { l: () => import("...") }`, and the
 * runtime (`sheetsOf` in runtime.js) loads the sheet of the element's mode with the tag, before the first render. The default (mode-less) style stays static.
 * Rollup makes a sheet imported from one place a chunk of its own, so a page only downloads the modes its elements use.
 */
export function lazyModeSheets(code) {
  return code.replace(MODE_SHEET_RE, (_, name, path) => `const ${name} = { l: () => import(${path}) };`);
}

/**
 * Each tag's style mode sheets (`lazyModeSheets`): `{ "ion-badge": { ios: "../badge-a1.js", md: "../badge-b2.js" } }`, the chunks a tag module imports dynamically,
 * told apart by the `mode=` of the stylesheet module inside. The loader preloads the one for the page's mode when it requests the tag.
 */
export function modeSheets(bundle, tags, rel) {
  const out = {};
  for (const [tag, file] of Object.entries(tags)) {
    for (const d of bundle[file]?.dynamicImports ?? []) {
      const id = Object.keys(bundle[d]?.modules ?? {}).find((m) => m.startsWith('\0stencil-css:'));
      const mode = id && /[?&]mode=([^&]+)/.exec(id)?.[1];
      if (mode) (out[tag] ??= {})[decodeURIComponent(mode)] = rel(d);
    }
  }
  return out;
}
