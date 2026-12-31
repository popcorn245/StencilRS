// The server half of @Page (docs/pages.md): `createPages({ dir })` reads what the build wrote (`pages-build.js`), and answers requests for its routes:
//
//   match the route -> early hints -> guard -> start every hole's loader -> write the head and the shell up to the first hole
//   -> each hole, rendered by the string renderer (`render.part`), the moment it is next in line -> the state script, merged -> the end of the document
//
// Everything sits on one core, `pages.match` and `pages.respond` (`pages.stream` is both): `{ status, headers, body }` with `body` an async iterable of strings.
// The adapters are thin: `pages.middleware()` (Express), `pages.handle(req, res, next)` (Node's http), `pages.fetch(request)` (Response with a stream).
import { createHash } from 'node:crypto';
import { createReadStream, existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { constants, createBrotliCompress, createGzip } from 'node:zlib';

import { nonceAttr } from './nonce.js';
import { buildShell, readTemplate } from './pages-build.js';
import { SHELL_VERSION, createMatcher, headHtml, holeClose, holeOpen, modulesOf, paramsHash, prefetchScript, stateScript, directivesOf } from './pages-shared.js';
import { createStringRenderer } from './runtime-string.js';

const defaultOnError = (err, { route, hole, phase }) => console.error(`[stencilrs] ${route}${hole !== undefined ? ` <Dynamic> ${hole}` : ''} (${phase}): ${err?.stack ?? err}`);

/** `Cookie: a=1; b=2` as an object, lazily. */
const parseCookies = (header) => {
  const all = {};
  if (header) {
    for (const part of String(header).split(';')) {
      const i = part.indexOf('=');
      if (i < 0) continue;
      const k = part.slice(0, i).trim();
      if (k && !(k in all)) {
        let v = part.slice(i + 1).trim();
        if (v.startsWith('"') && v.endsWith('"')) v = v.slice(1, -1);
        try {
          all[k] = decodeURIComponent(v);
        } catch {
          all[k] = v;
        }
      }
    }
  }
  return all;
};

/**
 * The request context of `guard`, `dynamicHead` and `<Dynamic load>`. `headers` is a plain object with lower-case names.
 * @param {{ url: URL, method?: string, headers?: Record<string, string | string[] | undefined>, signal?: AbortSignal, locals?: object }} o
 */
export const requestContext = (o) => {
  const headers = o.headers ?? {};
  let cookies = null;
  const all = () => (cookies ??= parseCookies(headers.cookie));
  return { url: o.url, method: o.method ?? 'GET', headers, cookies: { get: (n) => all()[n], all }, signal: o.signal ?? new AbortController().signal, locals: o.locals ?? {}, params: {} };
};

/** A least recently used map with a size bound. */
const lru = (max) => {
  const m = new Map();
  return {
    get(k) {
      const v = m.get(k);
      if (v !== undefined) {
        m.delete(k);
        m.set(k, v);
      }
      return v;
    },
    set(k, v) {
      m.delete(k);
      m.set(k, v);
      if (m.size > max) m.delete(m.keys().next().value);
    },
    delete: (k) => m.delete(k),
    get size() {
      return m.size;
    },
  };
};

const STYLE_RE = /<style sty-id="([^"]+)">[\s\S]*?<\/style>/g;
const HEAD_CLOSE_RE = /<\/head>/i;
const BR_RE = /(^|[ ,])br(;|,|$)/;
const GZIP_RE = /(^|[ ,])gzip(;|,|$)/;
const STATIC_ENCODINGS = [['br', '.br', BR_RE], ['gzip', '.gz', GZIP_RE]];
const TEXT_ENCODER = new TextEncoder();

/** The swap of an out-of-order hole: `rs-hc-<k>` holds the content (a `<div hidden>`: declarative shadow DOM does not parse inside `<template>`); it replaces what is between the hole's comments. */
const SWAP = (nonce) =>
  `<script${nonce}>function $RSH(k){var c=document.getElementById("rs-hc-"+k),s=null,e=null;(function f(r){var w=document.createTreeWalker(r,129),n;while(!e&&(n=w.nextNode())){if(n.nodeType==8){if(n.data==="rs-h"+k)s=n;else if(n.data==="/rs-h"+k)e=n}else if(n.shadowRoot)f(n.shadowRoot)}})(document);if(s&&e){while(s.nextSibling!==e)s.parentNode.removeChild(s.nextSibling);while(c.firstChild)e.parentNode.insertBefore(c.firstChild,e)}c.remove();var j=document.currentScript;j&&j.remove()}document.currentScript.remove()</script>`;

/** Module preloads in the middle of a stream: a script that puts them in the head and removes itself, so that no element stays among the page's own. */
const PRELOAD = (urls, nonce) =>
  `<script${nonce}>for(const h of ${JSON.stringify(urls).replace(/</g, '\\u003c')}){const l=document.createElement("link");l.rel="modulepreload";l.crossOrigin="";l.href=h;document.head.append(l)}document.currentScript?.remove()</script>`;

/**
 * @param {object} o
 * @param {string} o.dir the directory `prerenderPages` wrote (`dist/pages`)
 * @param {string} [o.entry] the string variant of the server bundle (default: the one the build recorded)
 * @param {string} [o.template] for a shell built on a request (`fallback: 'blocking'`): the document template (default: the build's)
 * @param {string|null} [o.hydrateChunk] for such a shell
 * @param {number} [o.shells] how many parsed shells are kept (default 1000)
 * @param {boolean} [o.earlyHints] send `103 Early Hints` where the host can (default true; the `Link` header of the response is always there)
 * @param {(err: unknown, info: { route: string, hole?: number, phase: string }) => void} [o.onError]
 * @param {(rq) => string | undefined | Promise<string | undefined>} [o.nonce] a CSP nonce per request
 * @param {boolean} [o.compress] gzip or brotli the response (default: not here; compress in front of it, or pass true)
 * @param {object} [o.table] the route table in place of `dir`'s routes.json (the dev server's: every route `fallback: 'blocking'`, no shells on disk)
 * @param {object} [o.renderer] an existing string renderer (tests, a host that has one); default: created from `entry`
 */
export async function createPages(o = {}) {
  const dir = resolve(o.dir ?? 'dist/pages');
  const table = o.table ?? JSON.parse(await readFile(join(dir, 'routes.json'), 'utf8').catch((e) => {
    throw new Error(`stencilrs: createPages: no routes.json in ${dir} (build with the \`pages\` option of the Vite plugin): ${e.message}`);
  }));
  if (table.v !== SHELL_VERSION) throw new Error(`stencilrs: createPages: ${dir} was written by another version of the build (v${table.v}, this is v${SHELL_VERSION}); build again`);
  const holeStride = table.holeStride ?? 1000;
  const entry = o.entry ? resolve(o.entry) : table.entry ? resolve(dir, table.entry) : null;
  const render = o.renderer ?? (entry ? await createStringRenderer(() => import(pathToFileURL(entry).href), { lazyDefine: table.ld === null ? null : table.ld }) : null);
  if (!render) throw new Error('stencilrs: createPages: the server bundle is unknown (pass `entry`, the string variant of it)');
  const classes = new Map(render.pages().map((p) => [p.tag, p]));
  const onError = o.onError ?? defaultOnError;
  const routes = table.routes.map((r) => {
    const page = classes.get(r.tag);
    if (!page) throw new Error(`stencilrs: createPages: <${r.tag}> (${r.route}) is not in the server bundle${entry ? ` ${entry}` : ''}`);
    return { ...r, page };
  });
  const matcher = createMatcher(routes);
  const template = readTemplate(o.template) ?? table.template;
  const graphs = new Map(table.routes.map((r) => [r.route, r.graph]));
  // A shell built on a request preloads what routes.json lists for its route.
  const preload = (route) => modulesOf(routes.find((r) => r.route === route)?.links ?? []);
  const env = { graphs, render, template, preload, hydrateChunk: o.hydrateChunk ?? table.hydrateChunk ?? undefined, holeStride, lazyDefine: table.ld === null ? null : table.ld, checkDeterminism: false, warn: (m) => console.warn(`[stencilrs] ${m}`) };
  const shells = lru(o.shells ?? 1000);
  const building = new Map();
  const holeTables = lru(o.shells ?? 1000);
  const holeCache = new Map();
  const HOLE_CACHE_MAX = 5000;

  /** The shell for this route and params: from the cache, from its file, or built now (`fallback: 'blocking'`); null when there is none. */
  const shellFor = async (route, params) => {
    const hash = paramsHash(params);
    const id = `${route.route}\0${hash}`;
    let shell = shells.get(id);
    if (shell !== undefined) return shell;
    if (route.shells[hash]) {
      const file = join(dir, route.key, `${hash}.json`);
      shell = JSON.parse(await readFile(file, 'utf8'));
      if (shell.v !== SHELL_VERSION) throw new Error(`stencilrs: ${file} is of another version (${shell.v})`);
    } else if (route.fallback === 'blocking') {
      let p = building.get(id);
      if (!p) {
        p = buildShell(env, route.page, params).finally(() => building.delete(id));
        building.set(id, p);
      }
      shell = await p;
      if (shell === null) return null;
    } else return null;
    shell.$id = id;
    shell.$hash = hash;
    shell.$route = route;
    shells.set(id, shell);
    return shell;
  };

  /** The `<Dynamic>`s of a shell, with their closures: `render.holes` on an instance with the shell's props (cached with the shell). */
  const holesOf = (shell) => {
    let t = holeTables.get(shell.$id);
    if (t === undefined) {
      const markers = render.holes(shell.tag, shell.props);
      if (markers.length !== shell.holes.length) throw new Error(`stencilrs: ${shell.route}: the page renders ${markers.length} <Dynamic> now and rendered ${shell.holes.length} at build: render() of a page must give the same holes for the same data`);
      t = markers.map((m, k) => ({
        k,
        load: m.p.load,
        error: m.p.error,
        cache: m.p.cache,
        timeout: m.p.timeout ?? 2000,
        body: Array.isArray(m.c) ? m.c.find((c) => typeof c === 'function') : undefined,
        info: shell.holes[k],
      }));
      holeTables.set(shell.$id, t);
    }
    return t;
  };

  /** Runs a hole: its loader, then its body through `render.part`. Never rejects: a hole that fails is the `error` markup, else the fallback, else nothing. */
  const runHole = (shell, hole, rq) => {
    const exec = async () => {
      let value;
      if (hole.load) {
        if (hole.timeout > 0) {
          let timer;
          const limit = new Promise((_, rej) => {
            timer = setTimeout(() => rej(new Error(`<Dynamic> ${hole.k} did not load within ${hole.timeout} ms`)), hole.timeout);
          });
          try {
            value = await Promise.race([Promise.resolve(hole.load(rq)), limit]);
          } finally {
            clearTimeout(timer);
          }
        } else {
          value = await hole.load(rq);
        }
      }
      const out = hole.body ? hole.body(value) : null;
      const r = render.part(out, { idBase: hole.info.idBase, directives: directivesOf(shell.$route.graph) });
      if (r.hosts > holeStride) throw new Error(`<Dynamic> ${hole.k} has ${r.hosts} components; a part may have ${holeStride} (holeStride)`);
      return { html: r.html, styles: r.styles, state: r.state, types: r.types, seen: r.seen, eager: r.eager };
    };
    const guarded = async () => {
      try {
        return await exec();
      } catch (err) {
        onError(err, { route: shell.route, hole: hole.k, phase: 'hole' });
        if (hole.error) {
          try {
            const r = render.part(hole.error(err), { idBase: hole.info.idBase, directives: directivesOf(shell.$route.graph) });
            return { html: r.html, styles: r.styles, state: r.state, types: r.types, seen: r.seen, eager: r.eager };
          } catch (err2) {
            onError(err2, { route: shell.route, hole: hole.k, phase: 'error' });
          }
        }
        const f = hole.info.fallback;
        return { html: f ? f.html : '', styles: f ? f.styles : '', state: null, types: [], seen: [], eager: [], failed: true };
      }
    };
    if (!hole.cache) return guarded();
    const userKey = hole.cache.key ? hole.cache.key(rq) : '';
    const key = `${shell.$id}\0${hole.k}\0${userKey}`;
    const now = Date.now();
    const hit = holeCache.get(key);
    if (hit && (hit.expires > now || hit.pending)) return hit.value;
    const value = guarded().then((r) => {
      if (r.failed) holeCache.delete(key);
      return r;
    });
    holeCache.delete(key);
    holeCache.set(key, { value, expires: now + (hole.cache.ttl ?? 0) * 1000, pending: true });
    value.then(() => {
      const e = holeCache.get(key);
      if (e && e.value === value) e.pending = false;
    });
    if (holeCache.size > (hole.cache.max ?? HOLE_CACHE_MAX)) holeCache.delete(holeCache.keys().next().value);
    return value;
  };

  /** Matches a request to a page: `{ route, params, shell }`, or null (not ours: the host's next handler). */
  async function match(rq, onRoute) {
    if (rq.method !== 'GET' && rq.method !== 'HEAD') return null;
    const m = matcher.match(rq.url.pathname);
    if (m === null) return null;
    // Early hints go before the shell is read or built, for a path that has one.
    if (onRoute && (m.route.fallback === 'blocking' || m.route.shells[paramsHash(m.params)])) onRoute(m.route);
    const shell = await shellFor(m.route, m.params);
    if (shell === null) return null;
    rq.params = m.params;
    return { route: m.route, params: m.params, shell };
  }

  /** The response of a match: `{ status, headers, body }`. Everything that can fail before the first byte (`guard`) does so here. */
  async function respond(m, rq, ropts = {}) {
    const { shell, route } = m;
    const cls = route.page.cls;
    if (typeof cls.guard === 'function') {
      const g = await cls.guard(rq, { params: m.params });
      if (g && typeof g === 'object') {
        if (g.$redirect) return { status: g.status ?? 302, headers: { location: g.$redirect, 'content-length': '0' }, body: (async function* () {})() };
        if (g.status) return { status: g.status, headers: { 'content-type': 'text/plain; charset=utf-8' }, body: (async function* () { yield g.body ?? '' })() };
      }
    }
    const nonce = nonceAttr(ropts.nonce ?? (typeof o.nonce === 'function' ? await o.nonce(rq) : o.nonce));
    const headers = { 'content-type': 'text/html; charset=utf-8', vary: 'Accept-Encoding' };
    if (shell.links.length) headers.link = shell.links.join(', ');
    const holes = shell.holes.length ? holesOf(shell) : [];
    // A page with no hole is a file: ETag, and the precompressed copies.
    const hash = shell.$hash ?? paramsHash(m.params);
    if (!holes.length && !nonce && typeof cls.dynamicHead !== 'function' && route.shells[hash]) {
      const base = join(dir, route.key, `${hash}.html`);
      headers.etag = (shell.$etag ??= `"${createHash('sha1').update(shell.$id + (shell.pre.length + shell.segments[0].length) + (shell.prefetch ? JSON.stringify(shell.prefetch) : '')).digest('hex').slice(0, 16)}"`);
      headers['cache-control'] = 'no-cache';
      if (rq.headers['if-none-match'] === headers.etag) return { status: 304, headers: { etag: headers.etag }, body: (async function* () {})() };
      const ae = String(rq.headers['accept-encoding'] ?? '');
      for (const [enc, ext, re] of STATIC_ENCODINGS) {
        if (re.test(ae) && existsSync(base + ext)) {
          headers['content-encoding'] = enc;
          return { status: m.shell.status, headers, file: base + ext, body: createReadStream(base + ext) };
        }
      }
      return { status: shell.status, headers, file: base, body: createReadStream(base) };
    }
    headers['cache-control'] = 'no-store';
    // Every loader starts now, in parallel, before the first byte.
    const started = holes.map((h) => (h.info.defer ? null : runHole(shell, h, rq)));
    const deferred = holes.map((h) => (h.info.defer ? runHole(shell, h, rq) : null));
    // The styles of scoped components a part needs (in a page's document, the head's): a page with a shadow root has its own, so every part keeps its own.
    const written = new Set(shell.styleIds);
    const shadowPage = !!cls.__meta?.shadow;
    const dedupe = (styles) => (!styles ? '' : shadowPage ? styles : styles.replace(STYLE_RE, (s, id) => (written.has(id) ? '' : (written.add(id), s))));
    let pre = shell.pre;
    if (typeof cls.dynamicHead === 'function') {
      const extra = headHtml(cls.dynamicHead(rq, { data: shell.props.data, params: m.params }));
      pre = HEAD_CLOSE_RE.test(pre) ? pre.replace(HEAD_CLOSE_RE, `${extra}</head>`) : extra + pre;
    }
    async function* body() {
      let chunk = pre + shell.segments[0];
      const appendix = {};
      const types = new Set(shell.types);
      const seen = new Set(shell.seen);
      const eager = new Set(shell.eager);
      // The chunks a hole needs beyond the shell's, each once: they go out ahead of the hole, while its loader runs.
      const preloaded = new Set();
      const preloads = (h) => {
        const urls = (h.preload ?? []).filter((u) => !preloaded.has(u));
        for (const u of urls) preloaded.add(u);
        return urls.length ? PRELOAD(urls, nonce) : '';
      };
      const take = (r) => {
        if (r.state) Object.assign(appendix, r.state);
        for (const t of r.types) types.add(t);
        for (const t of r.seen) seen.add(t);
        for (const t of r.eager) eager.add(t);
      };
      let swap = false;
      for (let i = 0; i < shell.order.length; i++) {
        const k = shell.order[i];
        const h = shell.holes[k];
        chunk += preloads(h);
        if (h.defer) {
          chunk += holeOpen(k) + (h.fallback ? h.fallback.html + h.fallback.styles : '') + holeClose(k) + shell.segments[i + 1];
          swap = true;
        } else {
          // In order: the hole is written when it is next in line, with the shell after it. What is ready goes out in one flush.
          if (chunk !== '') {
            yield chunk;
            chunk = '';
          }
          const r = await started[k];
          take(r);
          chunk += holeOpen(k) + r.html + dedupe(r.styles) + holeClose(k) + shell.segments[i + 1];
        }
      }
      if (swap) chunk += SWAP(nonce);
      yield chunk;
      // Out of order: each hole the moment it has rendered (the trailer needs every one).
      const pending = new Map();
      shell.order.forEach((k) => {
        if (deferred[k]) pending.set(k, deferred[k].then((r) => [k, r]));
      });
      while (pending.size) {
        const [k, r] = await Promise.race(pending.values());
        pending.delete(k);
        take(r);
        yield `<div hidden id="rs-hc-${k}">${r.html}${dedupe(r.styles)}</div><script${nonce}>$RSH(${k})</script>`;
      }
      yield stateScript({ state: shell.state, appendix, types: [...types], seen: [...seen], eager: [...eager], ld: shell.ld, nonce }) + prefetchScript(shell.prefetch, nonce) + shell.post;
    }
    return { status: shell.status, headers, body: body() };
  }

  const stream = async (rq, ropts) => {
    const m = await match(rq);
    return m === null ? null : respond(m, rq, ropts);
  };

  return { routes: table.routes, render, match, respond, stream, shells, ...adapters({ match, respond, o, onError }) };
}

// ---------------------------------------------------------------------------------------------------------------------
// Adapters

/** Writes a response body to a Node `ServerResponse`; compressed: one flush per chunk, so a hole is not held back by the encoder. */
const writeTo = async (res, r, rq, compress) => {
  const headers = { ...r.headers };
  const accept = String(rq.headers['accept-encoding'] ?? '');
  let sink = res;
  let encoder = null;
  let enc = null;
  if (compress && !headers['content-encoding'] && r.status === 200 && !r.file) {
    enc = BR_RE.test(accept) ? 'br' : GZIP_RE.test(accept) ? 'gzip' : null;
    if (enc) {
      headers['content-encoding'] = enc;
      encoder = enc === 'br' ? createBrotliCompress({ params: { [constants.BROTLI_PARAM_QUALITY]: 4 } }) : createGzip();
      encoder.pipe(res);
      sink = encoder;
    }
  }
  res.writeHead(r.status, headers);
  if (rq.method === 'HEAD') {
    res.end();
    r.body?.destroy?.();
    return;
  }
  const flush = () => (encoder ? encoder.flush(enc === 'br' ? constants.BROTLI_OPERATION_FLUSH : constants.Z_SYNC_FLUSH) : res.flush?.());
  for await (const chunk of r.body) {
    if (res.destroyed) break;
    if (!sink.write(chunk)) await new Promise((ok) => sink.once('drain', ok));
    if (!r.file) flush();
  }
  sink.end();
};

function adapters({ match, respond, o, onError }) {
  const fromNode = (req, res, locals) => {
    const ac = new AbortController();
    res.on('close', () => {
      if (!res.writableFinished) ac.abort();
    });
    const proto = req.socket?.encrypted ? 'https' : 'http';
    const host = req.headers.host ?? 'localhost';
    const rq = requestContext({ url: new URL(req.originalUrl ?? req.url, `${proto}://${host}`), method: req.method, headers: req.headers, signal: ac.signal, locals });
    return rq;
  };
  const serve = async (req, res, next, locals) => {
    const rq = fromNode(req, res, locals);
    // Early hints: the build knows them, so the first request has them too (before `guard` and before any loader). HTTP/1.0 has no 1xx responses.
    let hinted = o.earlyHints === false || !res.writeEarlyHints || req.httpVersion === '1.0';
    const hint = (links) => {
      if (hinted || !links?.length || res.headersSent) return;
      hinted = true;
      try {
        res.writeEarlyHints({ link: links });
      } catch (err) {
        onError(err, { route: rq.url.pathname, phase: 'hints' });
      }
    };
    const m = await match(rq, (route) => hint(route.links));
    if (m === null) return next?.();
    hint(m.shell.links); // a route table without them (the dev server's)
    let r;
    try {
      r = await respond(m, rq);
    } catch (err) {
      onError(err, { route: m.shell.route, phase: 'guard' });
      return next ? next(err) : (res.statusCode = 500), res.end();
    }
    try {
      await writeTo(res, r, rq, !!o.compress);
    } catch (err) {
      onError(err, { route: m.shell.route, phase: 'write' });
      res.destroy(err);
    }
  };
  return {
    /** Express: `app.use(pages.middleware())`; a path that is not a page goes to the next handler. */
    middleware: () => (req, res, next) => {
      serve(req, res, next, res.locals).catch(next);
    },
    /** Node's http: `createServer((req, res) => pages.handle(req, res, () => { res.statusCode = 404; res.end() }))`. */
    handle: (req, res, next) => {
      serve(req, res, next ?? (() => { res.statusCode = 404; res.end(); }), {}).catch((err) => {
        onError(err, { route: req.url, phase: 'handle' });
        if (!res.headersSent) res.statusCode = 500;
        res.end();
      });
    },
    /** A fetch-style host: a `Response` with a stream body, or null for a request that is not a page. */
    fetch: async (request) => {
      const ac = new AbortController();
      const headers = Object.fromEntries(request.headers);
      const rq = requestContext({ url: new URL(request.url), method: request.method, headers, signal: ac.signal });
      const m = await match(rq);
      if (m === null) return null;
      const r = await respond(m, rq);
      const it = r.body[Symbol.asyncIterator]();
      return new Response(
        request.method === 'HEAD'
          ? null
          : new ReadableStream({
              async pull(c) {
                const { value, done } = await it.next();
                if (done) c.close();
                else c.enqueue(typeof value === 'string' ? TEXT_ENCODER.encode(value) : value);
              },
              cancel() {
                ac.abort();
                it.return?.();
              },
            }),
        { status: r.status, headers: r.headers },
      );
    },
  };
}

