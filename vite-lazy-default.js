// Whether `lazy` left undefined means `lazy: 'auto'` for this build (docs/vite-plugin.md, "The default"). It has to be known before the first module is
// transformed (that is when component imports are dropped), so this reads the sources itself: the inputs, and what they import inside the project.
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { createRequire } from 'node:module';

import { applyLazyRuntimePatch } from './client-patches.js';
import { htmlTags } from './page-graph.js';
import { tagOf } from './vite-lazy.js';

const SCRIPT_RE = /\.[cm]?[jt]sx?$/;
const PAGE_RE = /^[ \t]*@Page\s*\(/m;
// `import x from 'a'`, `import 'a'`, `export * from 'a'`, `import('a')`; not `import type`. Group 1: what an `import` / `export` takes `from` it.
const IMPORT_RE = /(?:^|[;{}\n])\s*(?:import|export)(?!\s+type\b)(?:\s*([\w*${}\s,]*?)\bfrom)?\s*(['"])([^'"\n]+)\2|\bimport\s*\(\s*(['"])([^'"\n]+)\4/g;
const SCRIPT_TAG_RE = /<script\b((?:[^>"']|"[^"]*"|'[^']*')*)>([\s\S]*?)<\/script>/gi;

const read = (file) => {
  try {
    return statSync(file).isFile() ? readFileSync(file, 'utf8') : null;
  } catch {
    return null;
  }
};
/** `[{ spec, bound }]`: the modules `code` imports, `bound` when it takes a binding (or re-exports), which keeps a component file in the importer. */
const importsOf = (code) => [...code.replace(/\/\*[\s\S]*?\*\/|^[ \t]*\/\/.*$/gm, '').matchAll(IMPORT_RE)].map((m) => ({ spec: m[3] ?? m[5], bound: m[1] !== undefined }));

/** Does the user chunk the output themselves, or ask for a format that cannot have a chunk per tag? */
const ownOutput = (build) =>
  [build.rolldownOptions?.output, build.rollupOptions?.output]
    .flat()
    .some((o) => !!o && (o.codeSplitting !== undefined || !!o.advancedChunks || !!o.manualChunks || !!o.preserveModules || o.inlineDynamicImports !== undefined || (o.format !== undefined && !['es', 'esm', 'module'].includes(o.format))));

/** True for a browser app build (not a library, not SSR) whose chunking is the plugin's to choose. */
export const appBuild = (config) => config.command === 'build' && !config.build.lib && !config.build.ssr && !ownOutput(config.build);

const inputsOf = (config) => {
  const input = config.build.rolldownOptions?.input ?? config.build.rollupOptions?.input ?? 'index.html';
  const list = typeof input === 'string' ? [input] : Array.isArray(input) ? input : Object.values(input);
  return list.map((i) => resolve(config.root, i));
};

/**
 * Has the build page information the planner can act on: a `@Page` component, or an html input whose markup writes the tag of a component, where the component
 * gets a module of its own (no module that is not a component takes a binding from its file or re-exports it)? Without it `lazy: 'auto'` is plain per-tag
 * loading, or changes nothing but the loader, which the default does not turn on.
 */
export async function hasPageInfo(config) {
  return (await pageInfo(config)).pages;
}

/** `{ pages, tagTransformer }`: `pages` as `hasPageInfo`; `tagTransformer` when a module the build reaches calls `setTagTransformer(` (the lazy loader knows tags as written). */
export async function pageInfo(config) {
  const resolver = config.createResolver();
  const root = config.root;
  const queue = [];
  const html = [];
  const seen = new Set();
  /** The project module `spec` names, queued to be read; null for a package or anything that is not a script. */
  const add = async (spec, importer) => {
    let id = spec.startsWith('/') && existsSync(join(root, spec)) ? join(root, spec) : null;
    if (!id) {
      try {
        id = await resolver(spec, importer);
      } catch {
        return null;
      }
    }
    id = id?.split('?')[0].replaceAll('\\', '/');
    if (!id || !isAbsolute(id) || id.includes('/node_modules/') || !SCRIPT_RE.test(id)) return null;
    if (!seen.has(id)) {
      seen.add(id);
      queue.push(id);
    }
    return id;
  };
  for (const input of inputsOf(config)) {
    if (input.endsWith('.html')) {
      const source = read(input);
      if (source === null) continue;
      const markup = source.replace(/<!--[\s\S]*?-->/g, '');
      html.push(markup);
      for (const [, attrs, body] of markup.matchAll(SCRIPT_TAG_RE)) {
        if (!/\btype\s*=\s*(["']?)module\1/i.test(attrs)) continue;
        const src = /\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(attrs);
        // A `src` with no `./` is a path beside the page, not a package.
        if (src) {
          const spec = src[1] ?? src[2] ?? src[3];
          await add(/^(?:\.|\/|[a-z]+:)/i.test(spec) ? spec : join(dirname(input), spec), input);
        } else for (const { spec } of importsOf(body)) await add(spec, input);
      }
    } else await add(input, undefined);
  }
  let tagTransformer = false;
  const components = new Map(); // file -> { tag, page }
  const bound = new Set(); // files a module that is not a component takes a binding from
  for (let i = 0; i < queue.length; i++) {
    const code = read(queue[i]);
    if (code === null) continue;
    if (/\bsetTagTransformer\s*\(/.test(code)) tagTransformer = true;
    const tag = tagOf(code);
    if (tag) components.set(queue[i], { tag, page: code.includes('@popcorn245/stencilrs/page') && PAGE_RE.test(code) });
    for (const imported of importsOf(code)) {
      const id = await add(imported.spec, queue[i]);
      if (id && imported.bound && !tag) bound.add(id);
    }
  }
  const own = [...components].filter(([file]) => !bound.has(file)).map(([, c]) => c);
  const tags = own.map((c) => c.tag);
  return { pages: own.some((c) => c.page) || html.some((markup) => htmlTags(markup, tags).length > 0), tagTransformer };
}

/**
 * The default runtime: can this project's `@stencil/core` take the lazy patches (client-patches.js)? An explicit `lazy` fails the build when it cannot;
 * the default falls back to a single bundle instead. Returns the error message, or null when the patches apply.
 */
export function lazyPatchError(root) {
  let file;
  try {
    file = join(dirname(createRequire(join(root, 'package.json')).resolve('@stencil/core/package.json')), 'dist/runtime/client/runtime.js');
  } catch {
    return null; // no @stencil/core to read here: the transform decides, as for an explicit lazy
  }
  const code = read(file);
  if (code === null) return null;
  try {
    applyLazyRuntimePatch(code, file);
    return null;
  } catch (error) {
    return error.message;
  }
}
