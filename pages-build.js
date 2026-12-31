// The build-time half of @Page (docs/pages.md): for every page and every params set it lists, `load()` runs, the page renders once with its `<Dynamic>`s
// left out, and the result is written as a shell (`dist/pages/<route-key>/<hash>.json`, plus the same page as a plain `.html` and its `.br` / `.gz`),
// with `routes.json` as the table the server reads (pages.js). `buildShell` is the one function that turns (page, params) into a shell: the build calls it for
// each enumerated params set, and the server for a `fallback: 'blocking'` request and in dev.
import { mkdirSync, readFileSync, rmSync, statSync, writeFileSync, existsSync } from 'node:fs';
import { join, relative } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { brotliCompress, constants, gzip } from 'node:zlib';

import { htmlTags, pageRecord } from './page-graph.js';
import { createStringRenderer } from './runtime-string.js';
import { NOT_FOUND } from './page.js';
import { SHELL_VERSION, directivesOf, headHtml, holeClose, holeOpen, linksOf, createMatcher, modulesOf, paramsHash, pathOf, prefetchScript, routeKey, stateScript } from './pages-shared.js';

const brotli = promisify(brotliCompress);
const gzipAsync = promisify(gzip);

/** `<!--rs-head-->` and `<!--rs-page-->` in the document template: where the head of the page and the page go. */
export const DEFAULT_TEMPLATE = '<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1">\n<!--rs-head-->\n</head>\n<body>\n<!--rs-page-->\n</body>\n</html>\n';

const HEAD_MARK = '<!--rs-head-->';
const PAGE_MARK = '<!--rs-page-->';

/** The template split around the page: `{ pre, post, head }` where `pre` has the head's place as `\0`. */
export const splitTemplate = (template) => {
  let t = template ?? DEFAULT_TEMPLATE;
  if (!t.includes(HEAD_MARK)) t = /<\/head>/i.test(t) ? t.replace(/<\/head>/i, `${HEAD_MARK}</head>`) : `${HEAD_MARK}${t}`;
  if (!t.includes(PAGE_MARK)) t = /<\/body>/i.test(t) ? t.replace(/<\/body>/i, `${PAGE_MARK}</body>`) : `${t}${PAGE_MARK}`;
  const at = t.indexOf(PAGE_MARK);
  return { before: t.slice(0, at), after: t.slice(at + PAGE_MARK.length) };
};

/** The shell of a page for these params: what the server writes around the holes. `null` for a path that does not exist (`notFound()` from `load`). */
export async function buildShell(env, page, params) {
  const { render, template, hydrateChunk, holeStride = 1000, lazyDefine } = env;
  const { cls, tag, options } = page;
  let data = {};
  if (typeof cls.load === 'function') {
    data = await cls.load({ params });
    if (data === NOT_FOUND) return null;
    if (data !== null && typeof data === 'object' && '$redirect' in data) throw new Error(`stencilrs: ${options.route}: load() redirected at build time; redirect from guard() instead`);
  }
  const directives = directivesOf(env.graphs?.get(options.route));
  const once = async () => render.page(tag, { data, params }, { compactIds: true, hydrateChunk, directives, ...(lazyDefine === undefined ? {} : { lazyDefine }) });
  const shell = await once();
  if (env.checkDeterminism !== false) {
    const again = await once();
    if (JSON.stringify([shell.segments, shell.order, shell.state, shell.head]) !== JSON.stringify([again.segments, again.order, again.state, again.head])) {
      const msg = `RS_PAGE_NONDETERMINISTIC: ${options.route} ${JSON.stringify(params)} rendered two different shells in a row (a Date.now(), Math.random(), an unordered map or process.env in the static part?); a shell is served to every request`;
      if (env.strict) throw new Error(msg);
      env.warn?.(msg);
    }
  }
  // (A static page element has no entry: the second one is then another component's.)
  if (options.resumeData === false && !directives?.noJs.has(tag) && Array.isArray(shell.state) && shell.state[1]) {
    // The page never wakes on the client (nothing in its own markup listens): its data stays in the markup only.
    const { data: _d, params: _p, ...rest } = shell.state[1];
    shell.state[1] = Object.keys(rest).length ? rest : 0;
  }
  const head = typeof cls.head === 'function' ? cls.head({ data, params }) : null;
  const { before, after } = splitTemplate(template);
  // The styles of the scoped components a hole's markup names (the compiler lists them in `$tags`) go in the head with the shell's: written inside a hole, a `<style>` would be an element among the
  // page's own (a `h1 + stock-badge` selector, `:first-child`). A shadow page keeps every part's styles with the part (the head does not reach into its root). A component the body reaches only through another one keeps its style after the hole's content.
  const have = new Set([...shell.head.matchAll(/sty-id="([^"]+)"/g)].map((m) => m[1]));
  let hoisted = '';
  for (const d of cls.__meta?.shadow ? [] : shell.holes) {
    for (const t of d.p.$tags ?? []) {
      const css = render.styleOf(t);
      const id = /sty-id="([^"]+)"/.exec(css)?.[1];
      if (css && !have.has(id)) (have.add(id), (hoisted += css));
    }
  }
  const headStyles = shell.head + hoisted;
  // `lazy: 'auto'`: what the page loads of the client, fetched with the document.
  const preload = env.preload?.(options.route, `${before}${shell.segments.join('')}${after}`) ?? [];
  const preloaded = new Set([...preload, ...modulesOf(linksOf(before + after))]);
  const pre = before.replace(HEAD_MARK, headHtml(head) + preload.map((href) => `<link rel="modulepreload" crossorigin href="${href.replaceAll('"', '&quot;')}">`).join('') + headStyles);
  const defaultDefer = options.streaming === 'out-of-order';
  const holes = shell.holes.map((d, k) => {
    const idBase = shell.hosts + 1 + k * holeStride;
    let fallback = null;
    if (d.p.fallback !== undefined && d.p.fallback !== null) {
      const f = render.part(d.p.fallback, { idBase, directives });
      if (f.hosts > holeStride) throw new Error(`stencilrs: ${options.route}: the fallback of <Dynamic> ${k} has ${f.hosts} components; a part may have ${holeStride} (holeStride)`);
      fallback = { html: f.html, styles: f.styles, state: f.state, types: f.types, seen: f.seen, eager: f.eager };
    }
    const defer = d.p.defer === undefined ? defaultDefer : !!d.p.defer;
    // What the hole can render (the tags of its markup, and its fallback's) that the shell does not preload: the server writes it with the hole (pages.js).
    const own = env.preload?.tags?.([...(d.p.$tags ?? []), ...(fallback?.seen ?? [])]).filter((u) => !preloaded.has(u)) ?? [];
    return { k, idBase, defer, fallback, ...(own.length ? { preload: own } : {}) };
  });
  return {
    v: SHELL_VERSION,
    status: 200,
    route: options.route,
    tag,
    params,
    props: { data, params },
    links: linksOf(pre + after),
    pre,
    segments: shell.segments,
    order: shell.order,
    post: after,
    holes,
    state: shell.state ?? [],
    types: shell.types,
    seen: shell.seen,
    eager: shell.eager,
    hosts: shell.hosts,
    ld: lazyDefineOf(render, lazyDefine),
    styleIds: [...headStyles.matchAll(/sty-id="([^"]+)"/g)].map((m) => m[1]),
  };
}

const lazyDefineOf = (render, v) => (v === undefined ? 'wake' : v === null || v === false ? null : v);

/** The whole page of a shell as html, each hole holding its fallback (what a static host or a browser without the server shows). */
export const staticHtml = (shell) => {
  let out = shell.pre + shell.segments[0];
  const appendix = {};
  const types = new Set(shell.types);
  const seen = new Set(shell.seen);
  const eager = new Set(shell.eager);
  shell.order.forEach((k, i) => {
    const h = shell.holes[k];
    out += holeOpen(k);
    if (h.fallback) {
      out += h.fallback.html + h.fallback.styles;
      Object.assign(appendix, h.fallback.state ?? {});
      h.fallback.types.forEach((t) => types.add(t));
      h.fallback.seen.forEach((t) => seen.add(t));
      h.fallback.eager.forEach((t) => eager.add(t));
    }
    out += holeClose(k) + shell.segments[i + 1];
  });
  return out + stateScript({ state: shell.state, appendix, types: [...types], seen: [...seen], eager: [...eager], ld: shell.ld }) + prefetchScript(shell.prefetch) + shell.post;
};

/** How many linked pages one page prefetches (`pages.prefetch`). */
const PREFETCH_LIMIT = 5;
const LINK_RE = /<(?:a|area|[a-z]+-[a-z0-9-]+)(?=[\s/])[^>]*?\shref="(\/(?!\/)[^"?#]*)/g;

/**
 * What a shell prefetches: the first `PREFETCH_LIMIT` pages of other `@Page` routes (or other paths) it links to, in document order, that there is
 * something to fetch for: client modules this page does not load itself, and, with `documents`, the document when nothing about it is per request.
 * Null when there is nothing.
 */
const prefetchOf = (shell, matcher, self, documents) => {
  const have = new Set([...modulesOf(shell.links), ...shell.holes.flatMap((h) => h.preload ?? [])]);
  const chunks = [];
  const urls = [];
  const linked = new Set([self]);
  let pages = 0;
  for (const [, path] of (shell.pre + shell.segments.join('') + shell.post).matchAll(LINK_RE)) {
    if (linked.has(path)) continue;
    linked.add(path);
    const route = matcher.match(path)?.route;
    if (!route) continue;
    const own = modulesOf(route.links).filter((u) => !have.has(u));
    const doc = documents && route.documents.has(path);
    if (!own.length && !doc) continue;
    for (const u of own) (have.add(u), chunks.push(u));
    if (doc) urls.push(path);
    if (++pages === PREFETCH_LIMIT) break;
  }
  return pages ? { chunks, urls } : null;
};

const hasRequiredParams = (route) => /\/[:*][^/?]*(?=\/|$)/.test(route);

/**
 * Prerenders every page of the server bundle at `entry` (the string variant: `dist/server/string/entry-server.js`) into `out`.
 * @param {object} o
 * @param {string} o.entry the string variant of the server bundle
 * @param {string} o.out the directory of the shells (`dist/pages`)
 * @param {string} [o.template] the document, with `<!--rs-head-->` and `<!--rs-page-->` (default: a minimal one)
 * @param {string|null} [o.hydrateChunk] the URL of the client's hydration chunk (`hydrateChunkHref`)
 * @param {boolean} [o.strict] a non-deterministic shell is an error
 * @param {'fail'|'skip'} [o.onError] what a `load()` that throws does (default: the build fails)
 * @param {number} [o.concurrency] shells in flight (default 8)
 * @param {boolean} [o.compress] write `.html.br` and `.html.gz` (default true)
 * @param {number} [o.holeStride] ids reserved per hole (default 1000)
 * @param {boolean|'chunks'} [o.prefetch] prefetch of linked `@Page` routes: their client modules (`'chunks'`), and with `true` their documents (default false)
 * @param {(msg: string) => void} [o.warn]
 * @param {(route: string, html: string) => string[]} [o.preload] the urls a route's shell preloads (`modulepreloadOf`)
 * @param {object} [o.client] `{ route: record }` of a `lazy: 'auto'` client build (`clientRecords`): its `noJs` and `client` are how the shells are written
 * @param {object} [o.graph] the per-tag tables of `componentGraph` (page-graph.js): each route of routes.json then has its page record as `graph`
 */
export async function prerenderPages(o) {
  const { entry, out, template, hydrateChunk, strict = false, onError = 'fail', concurrency = 8, compress = true, holeStride = 1000, lazyDefine, warn = (m) => console.warn(`[stencilrs] ${m}`) } = o;
  const render = await createStringRenderer(() => import(pathToFileURL(entry).href), { lazyDefine, hydrateChunk });
  const pages = render.pages();
  if (!pages.length) warn(`no @Page component in ${entry}: nothing to prerender`);
  // Each route's record; what the client leaves static is what the client's build says (`o.client`), or nothing.
  const graphs = new Map();
  const env = { render, template, hydrateChunk, holeStride, lazyDefine, strict, warn, preload: o.preload, graphs };
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  const table = [];
  const stats = { shells: 0, bytes: 0, holes: 0 };
  const seenRoutes = new Map();
  const dynamicRoutes = new Set();
  // Brotli at its best level takes longer than the render: it runs on zlib's threads while the next shells render, `concurrency` files at a time at most.
  const compressing = new Set();
  const compressFile = async (file, html) => {
    while (compressing.size >= concurrency) await Promise.race(compressing);
    const job = Promise.all([
      brotli(html, { params: { [constants.BROTLI_PARAM_QUALITY]: 11 } }).then((data) => writeFileSync(`${file}.br`, data)),
      gzipAsync(html, { level: 9 }).then((data) => writeFileSync(`${file}.gz`, data)),
    ]).then(() => void compressing.delete(job));
    job.catch(() => {}); // stays in `compressing`: awaited there, and at the end
    compressing.add(job);
  };
  for (const page of pages) {
    const { options, tag, cls } = page;
    if (typeof options.route !== 'string') throw new Error(`stencilrs: <${tag}> has @Page but no route`);
    if (seenRoutes.has(options.route)) throw new Error(`stencilrs: the route ${options.route} is on <${seenRoutes.get(options.route)}> and on <${tag}>`);
    seenRoutes.set(options.route, tag);
    const key = routeKey(options.route);
    let sets;
    if (typeof options.prerender === 'function') sets = (await options.prerender()) ?? [];
    else if (options.prerender === true || !hasRequiredParams(options.route)) sets = [{}];
    else sets = [];
    const entryOut = { route: options.route, key, tag, fallback: options.fallback ?? '404', streaming: options.streaming ?? 'in-order', hasGuard: typeof cls.guard === 'function', hasLoad: typeof cls.load === 'function', hasDynamicHead: typeof cls.dynamicHead === 'function', shells: {} };
    table.push(entryOut);
    const directivesFrom = o.client?.[options.route];
    if (directivesFrom) graphs.set(options.route, directivesFrom);
    if (!sets.length && entryOut.fallback !== 'blocking' && hasRequiredParams(options.route)) warn(`${options.route}: no prerender() and fallback is '404': no path of it will be served`);
    const todo = sets.map((p) => ({ ...p }));
    let links = null; // what every path of the route loads: the early hints the server sends before it has the shell
    let rendered = null; // the tags in the html of the route's shells
    for (let i = 0; i < todo.length; i += concurrency) {
      await Promise.all(
        todo.slice(i, i + concurrency).map(async (params) => {
          let shell;
          try {
            shell = await buildShell(env, page, params);
          } catch (e) {
            if (onError === 'skip') return warn(`${options.route} ${JSON.stringify(params)} skipped: ${e.message}`);
            e.message = `${options.route} ${JSON.stringify(params)}: ${e.message}`;
            throw e;
          }
          if (shell === null) return;
          if (shell.holes.length) dynamicRoutes.add(options.route);
          links = links === null ? shell.links : links.filter((l) => shell.links.includes(l));
          const hash = paramsHash(params);
          const dir = join(out, key);
          mkdirSync(dir, { recursive: true });
          const json = JSON.stringify(shell);
          writeFileSync(join(dir, `${hash}.json`), json);
          const html = staticHtml(shell);
          writeFileSync(join(dir, `${hash}.html`), html);
          if (o.graph) htmlTags(html, o.graph.tags).forEach((t) => (rendered ??= new Set()).add(t));
          entryOut.shells[hash] = { params, path: pathOf(options.route, params) };
          stats.shells++;
          stats.bytes += Buffer.byteLength(json);
          stats.holes += shell.holes.length;
          if (compress) await compressFile(join(dir, `${hash}.html`), html);
        }),
      );
    }
    // A route with no shell on disk (`fallback: 'blocking'`): the template and the client plan's chunks of the route.
    if (links === null) {
      const { before, after } = splitTemplate(template);
      const urls = o.preload?.(options.route, before + after) ?? [];
      links = linksOf(before.replace(HEAD_MARK, urls.map((u) => `<link rel="modulepreload" href="${u.replaceAll('"', '&quot;')}">`).join('')) + after);
    }
    entryOut.links = links;
    if (o.graph) {
      const { noJs: _, client: __, ...graph } = pageRecord(o.graph, { tag, rendered: rendered && [...rendered] });
      entryOut.graph = { ...graph, ...(directivesFrom ? { noJs: directivesFrom.noJs, ...(directivesFrom.client ? { client: directivesFrom.client } : {}) } : {}) };
    }
  }
  // `prefetch`: what a page links to is known once every route has its shells and links, so the shells that link somewhere are written again.
  if (o.prefetch) {
    await Promise.all(compressing);
    const matcher = createMatcher(
      table.map((t) => ({
        route: t.route,
        links: t.links,
        documents: new Set(t.hasGuard || t.hasDynamicHead || dynamicRoutes.has(t.route) ? [] : Object.values(t.shells).map((x) => x.path)),
      })),
    );
    for (const t of table) {
      for (const [hash, { path }] of Object.entries(t.shells)) {
        const file = join(out, t.key, hash);
        const shell = JSON.parse(readFileSync(`${file}.json`, 'utf8'));
        const prefetch = prefetchOf(shell, matcher, path, o.prefetch === true);
        if (!prefetch) continue;
        shell.prefetch = prefetch;
        const json = JSON.stringify(shell);
        stats.bytes += Buffer.byteLength(json) - statSync(`${file}.json`).size;
        writeFileSync(`${file}.json`, json);
        const html = staticHtml(shell);
        writeFileSync(`${file}.html`, html);
        if (compress) await compressFile(`${file}.html`, html);
      }
    }
  }
  await Promise.all(compressing);
  const routes = { v: SHELL_VERSION, holeStride, ld: lazyDefineOf(render, lazyDefine), entry: relative(out, entry), template: template ?? null, hydrateChunk: hydrateChunk ?? null, routes: table };
  writeFileSync(join(out, 'routes.json'), JSON.stringify(routes));
  return { ...stats, routes: table.length, out };
}

const LATER_RE = /<[a-z][a-z0-9-]*(?:\s+[^\s=/>]+(?:="[^"]*")?)*?\s+s-(?:static|load)(?=[\s=/>])/g;

/** The records of a client build the server writes static elements for: a `lazy: 'auto'` build (its manifest has the plan and each @Page route's record). */
export const clientRecords = (manifest) => (manifest?.plan ? Object.fromEntries(Object.entries(manifest.pages ?? {}).filter(([, r]) => r.noJs)) : {});

/**
 * The urls a route's shell preloads in a `lazy: 'auto'` build: what the client's plan loads for the route (core and its page chunks) and the modules of the
 * tags in `html`, with what they use. `manifest`: the client's components.json. Null for a build without a plan.
 * The function's `tags(list)` is the urls of the modules of these tags and of what they use (a `<Dynamic>`'s).
 */
export function modulepreloadOf(manifest, base = '/') {
  if (!manifest?.plan) return null;
  const { tags, uses = {}, imports, plan } = manifest;
  const root = base === '' || base.endsWith('/') ? base : `${base}/`;
  const add = (files, list) => list.forEach((t) => tags[t] && [tags[t], ...(imports[tags[t]] ?? [])].forEach((f) => files.add(f)));
  const preload = (route, html) => {
    if (plan.collapse) return [...new Set([...plan.core, ...Object.values(tags)])].map((f) => root + f);
    const files = new Set(plan.routes[route] ?? plan.core);
    // Elements the client leaves alone, or takes over later, ask for nothing now.
    for (const tag of htmlTags(html.replace(LATER_RE, ''), Object.keys(tags))) {
      // A route the client's plan does not know loads what each tag uses with it, as the loader does.
      add(files, plan.routes[route] ? [tag] : [tag, ...(uses[tag] ?? [])]);
    }
    return [...files].map((f) => root + f);
  };
  preload.tags = (list) => {
    const files = new Set();
    add(files, list.flatMap((t) => [t, ...(uses[t] ?? [])]));
    return [...files].map((f) => root + f);
  };
  return preload;
}

/** The document template of a build: a path to read, or the html itself. */
export const readTemplate = (t) => (t === undefined || t === null ? undefined : /^\s*</.test(t) ? t : existsSync(t) ? readFileSync(t, 'utf8') : undefined);
