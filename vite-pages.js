// `pages` of the Vite plugin (docs/pages.md): the prerender step that follows the SSR build and its string variant.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';

import { hydrateChunkHref } from './hydrate-chunk.js';
import { clientRecords, modulepreloadOf, prerenderPages, readTemplate } from './pages-build.js';
import { STRING_DIR } from './vite-string.js';

/** The string variant's entry: the file the SSR entry became. */
const entryOf = (dir, config) => {
  const ssr = config.build.ssr;
  const names = [];
  if (typeof ssr === 'string') names.push(basename(ssr).replace(/\.[cm]?[tj]sx?$/, '.js'));
  const input = config.build.rollupOptions?.input;
  for (const i of typeof input === 'string' ? [input] : Array.isArray(input) ? input : Object.values(input ?? {})) names.push(basename(i).replace(/\.[cm]?[tj]sx?$/, '.js'));
  names.push('entry-server.js', 'index.js', 'main.js');
  for (const n of names) if (existsSync(join(dir, n))) return join(dir, n);
  const js = readdirSync(dir).filter((f) => f.endsWith('.js'));
  if (js.length === 1) return join(dir, js[0]);
  throw new Error(`[stencilrs] pages: cannot tell which file of ${dir} is the server entry (${js.join(', ')}); name it entry-server.js`);
};

/** Runs `prerenderPages` for the SSR build `config` (the one `buildStringVariant` just wrote the variant of). */
export async function prerenderBuild(ctx, config, pages, pageGraph = null) {
  const ssrOut = resolve(config.root, config.build.outDir);
  const entry = entryOf(join(ssrOut, STRING_DIR), config);
  // The document: the browser build's index.html (its script and style tags are the page's), unless the plugin is given one.
  const templateFile = pages.template
    ? resolve(config.root, pages.template)
    : [join(dirname(ssrOut), 'client', 'index.html'), join(dirname(ssrOut), 'index.html')].find((f) => existsSync(f));
  const template = templateFile ? readTemplate(templateFile) : undefined;
  if (pages.template && template === undefined) throw new Error(`[stencilrs] pages.template: ${templateFile} does not exist`);
  let hydrateChunk = pages.hydrateChunk;
  if (hydrateChunk === undefined && templateFile) {
    const manifest = join(dirname(templateFile), 'stencilrs-hydrate.json');
    if (existsSync(manifest)) hydrateChunk = hydrateChunkHref(JSON.parse(readFileSync(manifest, 'utf8')), config.base ?? '/');
  }
  // The browser build's components.json: its `lazy: 'auto'` plan, when it has one, is what the shells preload.
  const manifestFile = [join(dirname(ssrOut), 'client', 'components.json'), ...(templateFile ? [join(dirname(templateFile), 'components.json')] : [])].find((f) => existsSync(f));
  const manifest = manifestFile ? JSON.parse(readFileSync(manifestFile, 'utf8')) : null;
  const preload = modulepreloadOf(manifest, config.base ?? '/');
  const out = pages.out ? resolve(config.root, pages.out) : join(dirname(ssrOut), 'pages');
  const started = Date.now();
  const r = await prerenderPages({
    entry,
    out,
    template,
    hydrateChunk: hydrateChunk ?? undefined,
    strict: pages.strict,
    onError: pages.onError,
    holeStride: pages.holeStride,
    concurrency: pages.concurrency,
    compress: pages.compress,
    prefetch: pages.prefetch,
    graph: pageGraph?.graph,
    preload: preload ?? undefined,
    client: clientRecords(manifest),
    warn: (m) => ctx.warn(`[stencilrs] ${m}`),
  });
  ctx.info?.(`[stencilrs] pages: ${r.shells} shell(s) of ${r.routes} route(s), ${r.holes} hole(s), ${(r.bytes / 1024).toFixed(1)} KB, in ${Date.now() - started} ms (${out})`);
  return r;
}
