// The build side of the page graph (page-graph.js): reads what the bundle's modules say (the sources `transform` saw, else the module's code), the usage file
// and the html entries. `ctx` is the plugin context of `generateBundle` / `writeBundle`.
import { readFileSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { analyzeModule, checkUsage, componentGraph, htmlTags, pageRecords } from './page-graph.js';

// This package's own modules (the runtime, `page.js`), when it is linked from a checkout: not an app's helpers, and nothing to read about a component.
const OWN_DIR = dirname(fileURLToPath(import.meta.url)).replaceAll('\\', '/');

/**
 * `{ graph, pages, records }`, or null when the build has no @Page component and no `usage` (its output is then left as it was).
 * `sources`: module file -> the source `transform` was given; `files`: component module -> tag known from elsewhere (`lazy.tags`, the per-tag split);
 * `usage`: `lazy.usage` (true, a path, or the object itself); `html`: also read the html entries.
 */
export function buildPageGraph(ctx, { sources, files = new Map(), usage, root = process.cwd(), html = false }) {
  if (!usage && ![...sources.values()].some((s) => s.includes('@popcorn245/stencilrs/page'))) return null;
  const memo = new Map();
  const factsOf = (id) => {
    if (!memo.has(id)) {
      const source = sources.get(id.split('?')[0].replaceAll('\\', '/'));
      const code = source ?? ctx.getModuleInfo(id)?.code;
      let facts = null;
      // A module that does not parse (a collection's, a plugin's virtual one) has no facts: its component counts as interactive.
      try {
        if (code) facts = analyzeModule(ctx.parse(code, { lang: source === undefined ? 'js' : 'tsx' }));
      } catch {}
      memo.set(id, facts);
    }
    return memo.get(id);
  };
  const all = new Map(files);
  const pages = [];
  for (const file of [...sources.keys()].sort()) {
    if (!ctx.getModuleInfo(file) || !sources.get(file).includes('@Component')) continue;
    const facts = factsOf(file);
    if (!facts?.tag) continue;
    all.set(file, facts.tag);
    if (facts.clientError) ctx.error(`[stencilrs] ${file}: ${facts.clientError}`);
    if (facts.route !== null) pages.push({ route: facts.route, tag: facts.tag, ...(facts.client ? { client: facts.client } : {}) });
  }
  if (!usage && !pages.length) return null;
  const importsOf = (id) => (ctx.getModuleInfo(id)?.importedIds ?? []).filter((next) => !next.includes('/node_modules/') && !next.startsWith('\0') && dirname(next).replaceAll('\\', '/') !== OWN_DIR);
  const graph = componentGraph({ files: all, factsOf, importsOf });

  const listed = {};
  const add = (route, tags) => (listed[route] = [...new Set([...(listed[route] ?? []), ...tags])]);
  if (typeof usage === 'string') {
    const file = resolve(root, usage);
    ctx.addWatchFile?.(file);
    let read;
    try {
      read = JSON.parse(readFileSync(file, 'utf8'));
    } catch (e) {
      throw new Error(`[stencilrs] lazy.usage: cannot read ${file}: ${e.message}`);
    }
    for (const [route, tags] of Object.entries(checkUsage(read, file))) add(route, tags);
  } else if (usage && usage !== true) {
    for (const [route, tags] of Object.entries(checkUsage(usage, 'the object'))) add(route, tags);
  }
  if (html) {
    for (const id of [...ctx.getModuleIds()].filter((i) => i.endsWith('.html')).sort()) {
      const tags = htmlTags(readFileSync(id, 'utf8'), graph.tags);
      if (tags.length) add(`/${relative(root, id).replaceAll('\\', '/')}`, tags);
    }
  }
  return { graph, pages, usage: listed, records: pageRecords(graph, { pages, usage: listed }) };
}
