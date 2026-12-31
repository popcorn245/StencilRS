// `lazy` (docs/vite-plugin.md, "Loading components per tag"): the build side of `lazy-client.js`. Option parsing, the tags a file's templates use,
// and what a production build does with its bundle: the manifest (inlined into each entry chunk, and a file for tooling) and the `modulepreload` links of an html entry.
// (The transform half, which drops the side-effect imports of component files and adds the loader to the entry, is in vite.js: it needs the plugin's state.)
import { posix } from 'node:path';

/** The placeholder `boot(...)` is called with in the entry; replaced by the manifest when the bundle is written. */
export const MANIFEST_PLACEHOLDER = '__STENCILRS_LAZY_MANIFEST__';
const PLACEHOLDER_RE = new RegExp(`(["'\`])${MANIFEST_PLACEHOLDER}\\1`);
// An html entry with two module scripts has the loader in each, in one chunk: every call gets the manifest.
const EVERY_PLACEHOLDER_RE = new RegExp(PLACEHOLDER_RE, 'g');

/** The default `lazy.group` threshold: bytes of source (before minification) under which a chunk shared by a few tags is merged into the closest chunk. */
export const DEFAULT_GROUP_SIZE = 16000;

/** `lazy`, normalised: `false`, or `{ manifest, dir, preload, group, tags, warm }`, with `usage` and `dev: true` when it was asked for. */
export function lazyOptions(option) {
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
}

const NAME = '[a-z][a-z0-9]*(?:-[a-z0-9]+)+';
// `<x-a ...` in a template or in JSX source; `h("x-a"`, and the automatic JSX runtime's `_jsx("x-a"` / `jsxs("x-a"` / `_jsxDEV("x-a"` (the default runtime's output).
const TAGS_RE = new RegExp(`<(${NAME})(?=[\\s/>\\\\])|\\b(?:h|_?jsxs?|_?jsxDEV)\\(\\s*(["'\`])(${NAME})\\2`, 'g');

/** The custom element names a compiled file's templates (`<ion-button ...` in a template string) and `h("tag")` / `jsx("tag")` calls write. A candidate list: the build keeps the ones that are components. */
export function scanTags(code) {
  const found = new Set();
  for (const m of code.matchAll(TAGS_RE)) found.add(m[1] ?? m[3]);
  return found;
}

/**
 * Each tag's closure: the other tags its module graph writes, transitively (a parent loads with its children, in one wave).
 * `files` is file -> tag, `scanned` file -> candidate names, `ctx` the plugin context (`getModuleInfo`).
 * `scanRest`: also read the transformed code of the modules the plugin did not compile (the default runtime leaves a helper's JSX to Vite).
 */
export function tagUses(ctx, files, scanned, scanRest = false) {
  const known = new Set(files.values());
  const direct = new Map();
  const imports = new Map(); // module -> the project's modules it imports: a helper that many tags share is asked for once
  const importsOf = (id) => {
    let list = imports.get(id);
    if (!list) imports.set(id, (list = (ctx.getModuleInfo(id)?.importedIds ?? []).filter((next) => !next.includes('/node_modules/') && !next.startsWith('\0'))));
    return list;
  };
  for (const [file, tag] of files) {
    const uses = new Set();
    const seen = new Set([file]);
    const queue = [file];
    while (queue.length) {
      const id = queue.shift();
      let names = scanned.get(id);
      if (!names && scanRest) scanned.set(id, (names = scanTags(ctx.getModuleInfo(id)?.code ?? '')));
      for (const name of names ?? []) if (known.has(name)) uses.add(name);
      for (const next of importsOf(id)) {
        if (seen.has(next)) continue;
        seen.add(next);
        // Another component's file: it is a use, and its own uses come with it.
        if (files.has(next)) uses.add(files.get(next));
        else queue.push(next);
      }
    }
    uses.delete(tag);
    direct.set(tag, uses);
  }
  return closeUses(direct);
}

/** tag -> the tags its templates write, made transitive: `{ tag: [tags] }`, sorted. */
export function closeUses(direct) {
  const closure = {};
  // By name: the order of `files` is the order their compiles finished in, and the manifest is part of the entry's code.
  for (const tag of [...direct.keys()].sort()) {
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
export function writeLazy(ctx, bundle, { files, scanned, options, componentManifest, scanRest, methods = new Map(), pageGraph = null, plan = null }) {
  // A copy: what `scanRest` reads here is this bundle's code, not kept for the next rebuild.
  const uses = tagUses(ctx, files, new Map(scanned), scanRest);
  const full = JSON.parse(componentManifest(bundle, files, uses));
  const closureOf = (name, seen = new Set()) => {
    for (const i of bundle[name]?.imports ?? []) if (bundle[i] && !seen.has(i)) closureOf(i, seen.add(i));
    return seen;
  };
  const tagChunks = new Set(Object.values(full.tags));
  // `lazy: 'auto'`: a planned tag's module is its group's chunk.
  const fileOf = new Map();
  if (plan) {
    for (const chunk of Object.values(bundle)) {
      if (chunk.type !== 'chunk') continue;
      for (const id of chunk.moduleIds) if (plan.groupOf.has(id)) fileOf.set(plan.groupOf.get(id), chunk.fileName);
    }
    for (const [file, tag] of files) {
      const at = fileOf.get(plan.groupOf.get(file));
      if (!at) continue;
      full.tags[tag] = at;
      full.imports[at] = [...closureOf(at)];
    }
    full.tags = Object.fromEntries(Object.entries(full.tags).sort(([a], [b]) => (a < b ? -1 : 1)));
    full.imports = Object.fromEntries(Object.values(full.tags).sort().map((f) => [f, full.imports[f] ?? [...closureOf(f)]]));
  }
  // The page graph (docs/pages.md), only for a build that has @Page components or `lazy.usage`.
  if (pageGraph) Object.assign(full, { pages: pageGraph.records, created: pageGraph.graph.created });
  const entries = Object.values(bundle).filter((c) => c.type === 'chunk' && c.isEntry && !tagChunks.has(c.fileName) && PLACEHOLDER_RE.test(c.code));
  if (plan) {
    const chunksOf = (names) => [...new Set(names.flatMap((n) => (fileOf.has(n) ? [fileOf.get(n), ...closureOf(fileOf.get(n))] : [])))];
    const entry = [...new Set(entries.flatMap((c) => [...closureOf(c.fileName)]))];
    const first = plan.groups.filter((g) => g.kind === 'core' || g.kind === 'all').map((g) => g.name);
    full.plan = {
      collapse: plan.collapse,
      // What every page loads: the entry's own static imports and the core.
      core: [...new Set([...entry, ...chunksOf(first)])],
      routes: Object.fromEntries(Object.entries(plan.routes).map(([r, names]) => [r, [...new Set([...entry, ...chunksOf(names)])]])),
      groups: plan.groups.map(({ name, kind, routes, tags }) => ({ name, kind, file: fileOf.get(name) ?? null, routes, tags })),
    };
  }
  if (options.manifest) ctx.emitFile({ type: 'asset', fileName: options.manifest, source: JSON.stringify(full, null, 2) + '\n' });
  for (const chunk of entries) {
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
    // `lazy.warm`, restricted to the tags this build has (a subset build of a library lacks some).
    const warm = {};
    // With a page graph, what a tag creates by a literal name is warmed as if `lazy.warm` listed it.
    const wanted = { ...options.warm };
    for (const [tag, list] of Object.entries(pageGraph?.graph.created ?? {})) wanted[tag] = [...new Set([...(wanted[tag] ?? []), ...list])];
    for (const [tag, list] of Object.entries(wanted)) {
      const known = list.filter((t) => full.tags[t] && t !== tag);
      if (full.tags[tag] && known.length) warm[tag] = known;
    }
    if (plan?.collapse) {
      chunk.code = chunk.code.replace(EVERY_PLACEHOLDER_RE, () => JSON.stringify({ x: rel(fileOf.get('all')) }));
      continue;
    }
    // The page's own tag does not pull in what it hides (the loader fetches that when idle).
    const loads = { ...uses };
    for (const [tag, list] of Object.entries(plan?.hidden ?? {})) if (loads[tag]) loads[tag] = loads[tag].filter((t) => !list.includes(t));
    const core = plan?.groups.find((g) => g.kind === 'core')?.tags.filter((t) => full.tags[t]) ?? [];
    // Each tag's `@Method`s, which the loader stubs until the tag is defined.
    const calls = Object.fromEntries([...files].filter(([file, tag]) => full.tags[tag] && methods.get(file)?.length).map(([file, tag]) => [tag, methods.get(file)]).sort(([x], [y]) => (x < y ? -1 : 1)));
    const manifest = { ...(core.length ? { k: core } : {}), ...(plan && Object.keys(plan.hidden).length ? { h: plan.hidden } : {}), t: Object.fromEntries(Object.entries(full.tags).map(([t, f]) => [t, rel(f)])), ...(scanRest ? { p: 1 } : {}), ...(Object.keys(loads).length ? { u: loads } : {}), ...(Object.keys(warm).length ? { w: warm } : {}), ...(Object.keys(calls).length ? { m: calls } : {}), ...(options.preload && chunks.length ? { c: chunks, i: needs } : {}) };
    chunk.code = chunk.code.replace(EVERY_PLACEHOLDER_RE, () => JSON.stringify(manifest));
  }
  return full;
}

/** `<link rel="modulepreload">` tags for the custom elements an html entry's markup uses, from the manifest: the tags' modules and their shared chunks, with the tags they use. */
export function preloadLinks(html, full, base = '/') {
  const names = new Set();
  for (const m of html.matchAll(new RegExp(`<(${NAME})(?=[\\s/>])`, 'g'))) if (full.tags[m[1]]) names.add(m[1]);
  // `lazy: 'auto'`: every page loads the core.
  const files = new Set(full.plan?.core ?? []);
  for (const tag of [...names].flatMap((t) => [t, ...(full.uses?.[t] ?? [])])) {
    files.add(full.tags[tag]);
    for (const c of full.imports[full.tags[tag]] ?? []) files.add(c);
  }
  return [...files].map((f) => ({ tag: 'link', attrs: { rel: 'modulepreload', crossorigin: true, href: base + f }, injectTo: 'head' }));
}

/**
 * Rolldown's `output.codeSplitting` for a lazy build, or `null` to leave the chunking alone (the user's own, `lazy.group: false`, a bundler that is not Rolldown).
 * A chunk is the code a set of tags shares, so a page of 34 tags asked for 40 shared chunks next to its 34 modules. `entriesAware` groups the shared modules
 * by the set of tags that import them, as the default does, and `entriesAwareMergeThreshold` merges a group smaller than the threshold into its closest
 * neighbour: fewer requests, a few KB of code a tag does not need. Component files are left to their own entries (`test`), the loader and the runtime go with the rest.
 */
export function lazyCodeSplitting(options, outputOptions, meta, getPlan) {
  if (!options || (!options.group && !options.plan) || !meta?.rolldownVersion) return null;
  const o = outputOptions ?? {};
  if (o.codeSplitting !== undefined || o.advancedChunks || o.manualChunks || o.preserveModules) return null;
  const shared = { name: 'shared', minShareCount: 2, entriesAware: true, entriesAwareMergeThreshold: options.group || DEFAULT_GROUP_SIZE };
  if (!options.plan) return { groups: [shared] };
  // `lazy: 'auto'`: the plan names the chunk of every module but the entry's (`getPlan()`, made at `buildEnd`, before chunking). With no plan (no page is
  // known), the shared group, as with `group: true`.
  return {
    groups: [
      // `debugName`: without it Rolldown warns about a group named by a function.
      { debugName: 'stencilrs-pages', name: (id) => getPlan()?.groupOf.get(id) ?? getPlan()?.restOf.get(id) ?? null, priority: 1, includeDependenciesRecursively: false },
      { ...shared, debugName: 'stencilrs-shared', name: () => (getPlan() ? null : 'shared'), includeDependenciesRecursively: false, ...(options.group ? {} : { entriesAwareMergeThreshold: 0 }) },
    ],
  };
}

const COMPONENT_TAG_RE = /^[ \t]*@Component\s*\(\s*\{[^]*?\btag\s*:\s*(['"`])([a-z][a-z0-9]*-[a-z0-9-]*)\1/m;

/** The tag a component file defines, from its text; null when it is not a literal (the dev server then imports the file as written). */
export const tagOf = (source) => {
  const m = COMPONENT_TAG_RE.exec(source);
  return m && source.indexOf('@Component', m.index + m[0].length) === -1 ? m[2] : null; // one component per file, as Stencil has it
};
