// What the build step (pages-build.js) and the server (pages.js) of @Page share: routes, the files a shell is kept in, the head, the state script.
import { createHash } from 'node:crypto';

/** The shell file format; `createPages` refuses another. */
export const SHELL_VERSION = 1;

/**
 * `/a/:id`, `/a/:id?`, `/docs/*rest`, `/`: the segments of a route (the grammar of the compiler, page.rs `parse_route`).
 * @returns {{ kind: 'static' | 'param' | 'optional' | 'rest', name: string }[]}
 */
export const parseRoute = (route) => {
  if (typeof route !== 'string' || !route.startsWith('/')) throw new TypeError(`stencilrs: a page route must be a string starting with "/", got ${JSON.stringify(route)}`);
  if (route === '/') return [];
  return route
    .slice(1)
    .split('/')
    .map((s) => (s.startsWith(':') ? (s.endsWith('?') ? { kind: 'optional', name: s.slice(1, -1) } : { kind: 'param', name: s.slice(1) }) : s.startsWith('*') ? { kind: 'rest', name: s.slice(1) } : { kind: 'static', name: s }));
};

/** The route with its params replaced by `_`: the folder of its shells. */
export const routeKey = (route) => (route === '/' ? 'index' : route.slice(1).split('/').map((s) => (s[0] === ':' || s[0] === '*' ? '_' : s)).join('/'));

/** The file name of a params set: a sha1 of the params by name. */
export const paramsHash = (params) => {
  const keys = Object.keys(params).sort();
  return createHash('sha1').update(JSON.stringify(keys.map((k) => [k, params[k]]))).digest('hex').slice(0, 12);
};

/** The path of a route with these params, as a URL path (for the `.html` of a shell, and tests). */
export const pathOf = (route, params) =>
  '/' +
  parseRoute(route)
    .map((s) => (s.kind === 'static' ? s.name : params[s.name] === undefined ? null : encodeURIComponent(params[s.name]).replace(/%2F/g, '/')))
    .filter((s) => s !== null && s !== '')
    .join('/');

/**
 * A matcher over the routes of an app: a segment trie, built once. `match(pathname)` returns `{ route, params }` or null; a static segment beats a
 * parameter, a parameter beats `*rest`, whatever the order the routes were added in.
 */
export const createMatcher = (routes) => {
  const root = { static: new Map(), param: null, rest: null, here: null };
  for (const r of routes) {
    const segs = parseRoute(r.route);
    const add = (n, i) => {
      for (; i < segs.length; i++) {
        const s = segs[i];
        if (s.kind === 'static') {
          if (!n.static.has(s.name)) n.static.set(s.name, { static: new Map(), param: null, rest: null, here: null });
          n = n.static.get(s.name);
        } else if (s.kind === 'param') {
          n = (n.param ||= { name: s.name, node: { static: new Map(), param: null, rest: null, here: null } }).node;
        } else if (s.kind === 'optional') {
          // matches with and without the segment
          if (n.here !== null && n.here.route !== r.route) throw new Error(`stencilrs: the routes ${n.here.route} and ${r.route} match the same path`);
          n.here ??= r;
          n = (n.param ||= { name: s.name, node: { static: new Map(), param: null, rest: null, here: null } }).node;
        } else {
          (n.rest ||= { name: s.name, route: r });
          return;
        }
      }
      if (n.here !== null && n.here.route !== r.route) throw new Error(`stencilrs: the routes ${n.here.route} and ${r.route} match the same path`);
      n.here = r;
    };
    add(root, 0);
  }
  const walk = (node, parts, i, params) => {
    if (i === parts.length) {
      if (node.here) return { route: node.here, params };
      if (node.rest) return { route: node.rest.route, params };
      return null;
    }
    const part = parts[i];
    const s = node.static.get(part);
    if (s !== undefined) {
      const r = walk(s, parts, i + 1, params);
      if (r) return r;
    }
    if (node.param) {
      let v = part;
      try {
        v = decodeURIComponent(part);
      } catch {
        return null;
      }
      const r = walk(node.param.node, parts, i + 1, { ...params, [node.param.name]: v });
      if (r) return r;
    }
    if (node.rest) {
      let v;
      try {
        v = parts.slice(i).map(decodeURIComponent).join('/');
      } catch {
        return null;
      }
      return { route: node.rest.route, params: { ...params, [node.rest.name]: v } };
    }
    return null;
  };
  return {
    match(pathname) {
      const parts = pathname.split('/').slice(1);
      if (parts.length && parts[parts.length - 1] === '') parts.pop();
      return walk(root, parts, 0, {});
    },
  };
};

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const attrs = (o) =>
  Object.entries(o)
    .filter(([, v]) => v !== undefined && v !== null && v !== false)
    .map(([k, v]) => (v === true ? ` ${k}` : ` ${k}="${esc(v)}"`))
    .join('');

/** `static head` (`{ title, meta[], link[], script[] }`) as html. A script is `{ src, type, defer, async }` or `{ type: 'application/ld+json', json }` / `{ text }`. */
export const headHtml = (head) => {
  if (!head) return '';
  let out = '';
  if (head.title != null) out += `<title>${esc(head.title)}</title>`;
  for (const m of head.meta ?? []) out += `<meta${attrs(m)}>`;
  for (const l of head.link ?? []) out += `<link${attrs(l)}>`;
  for (const s of head.script ?? []) {
    const { json, text, ...rest } = s;
    const body = json !== undefined ? JSON.stringify(json) : (text ?? '');
    out += `<script${attrs(rest)}>${body.replace(/</g, '\\u003c')}</script>`;
  }
  return out;
};

/**
 * The `Link` values of a document (early hints and the response header): its stylesheets, module scripts and module preloads. A stylesheet's preload has the
 * tag's `crossorigin`: without the same CORS mode the browser downloads it twice. One with `media` (or an alternate one) is conditional and left out.
 */
export const linksOf = (html) => {
  const out = [];
  const seen = new Set();
  // A header is ASCII: anything else (and `<`, `>`, spaces, line breaks) is percent encoded.
  const add = (href, params) => {
    const url = href.replace(/&quot;/g, '"').replace(/&#38;|&amp;/g, '&').replace(/[^!-~]|[<>"]/gu, (c) => encodeURIComponent(c.toWellFormed?.() ?? c));
    const v = `<${url}>; ${params}`;
    if (!seen.has(v)) {
      seen.add(v);
      out.push(v);
    }
  };
  const a = (tag, name) => new RegExp(`\\s${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s"'>]+))`, 'i').exec(tag)?.slice(2).find((x) => x !== undefined);
  const live = html.replace(/<!--[\s\S]*?-->|<(noscript|template)\b[\s\S]*?<\/\1>/gi, '');
  for (const m of live.matchAll(/<link\b[^>]*>/gi)) {
    const rel = a(m[0], 'rel');
    const href = a(m[0], 'href');
    if (!href || !rel) continue;
    if (/(^|\s)stylesheet(\s|$)/i.test(rel)) {
      if (/(^|\s)alternate(\s|$)/i.test(rel) || /\s(media|disabled)\b/i.test(m[0])) continue;
      const cors = /\scrossorigin\b/i.test(m[0]) ? (/use-credentials/i.test(a(m[0], 'crossorigin') ?? '') ? '; crossorigin=use-credentials' : '; crossorigin') : '';
      add(href, `rel=preload; as=style${cors}`);
    } else if (/(^|\s)modulepreload(\s|$)/i.test(rel)) add(href, 'rel=modulepreload');
  }
  for (const m of live.matchAll(/<script\b[^>]*>/gi)) {
    if (/\stype\s*=\s*["']?module\b/i.test(m[0])) {
      const src = a(m[0], 'src');
      if (src) add(src, 'rel=modulepreload');
    }
  }
  return out;
};

/** The urls of the `rel=modulepreload` values of `linksOf`. */
export const modulesOf = (links) => links.flatMap((l) => (l.endsWith('>; rel=modulepreload') ? [l.slice(1, l.indexOf('>'))] : []));

/**
 * The `<script type="rs/state">` of a page and the inline script that catches its events until the runtime loads (runtime-string.js, `number`): the state of the shell
 * (an array by bare id), `appendix` (the state of the parts rendered apart, by explicit id), `types` the delegated events, `seen` and `eager` the tags (`lt` is the
 * ones that wait), `ld` the lazy define mode.
 */
export const stateScript = ({ state, appendix, types, seen, eager, ld, nonce = '' }) => {
  const e = types.join(',');
  const has = appendix && Object.keys(appendix).length > 0;
  const json = JSON.stringify(has ? [...state, appendix] : state);
  const eg = new Set(eager);
  let out = `<script type="rs/state" e="${e}"${has ? ' x' : ''}${ld ? ` ld="${ld}" lt="${seen.filter((t) => !eg.has(t))}"` : ''}>${json.includes('<') ? json.replace(/</g, '\\u003c') : json}</script>`;
  if (e) out += `<script${nonce}>(d=>{const q=[],t="${e}".split(","),f=e=>q.push([e,e.composedPath()]);for(const k of t)d.addEventListener(k,f,!0);d.__rsq={q,off(){for(const k of t)d.removeEventListener(k,f,!0)}};d.dispatchEvent(new Event("rsinit"))})(document)</script>`;
  return out;
};

/**
 * The inline script that prefetches what a page links to (`pages.prefetch`), once the page has loaded and the browser is idle: the client modules as
 * `<link rel=prefetch>`, the documents as speculation rules. Nothing on a connection that asks to save data or is 2g. `nonce` is `nonceAttr`'s result:
 * the elements the script adds take the script's own nonce.
 */
export const prefetchScript = (prefetch, nonce = '') => {
  if (!prefetch) return '';
  const { chunks, urls } = prefetch;
  const json = (v) => JSON.stringify(v).replace(/</g, '\\u003c');
  let add = '';
  if (chunks.length) add += `for(const h of ${json(chunks)}){const l=document.createElement('link');l.rel='prefetch';l.crossOrigin='';l.href=h;document.head.append(l)}`;
  if (urls.length) {
    const rules = json(JSON.stringify({ prefetch: [{ source: 'list', urls, eagerness: 'immediate' }] }));
    add += `const s=document.createElement('script');s.type='speculationrules';s.nonce=n;s.textContent=${rules};document.head.append(s)`;
  }
  return `<script${nonce}>(n=>addEventListener('load',()=>(window.requestIdleCallback||setTimeout)(()=>{const c=navigator.connection;if(c&&(c.saveData||/2g/.test(c.effectiveType)))return;${add}})))(document.currentScript?.nonce||'')</script>`;
};

/** The comments around a hole's content. */
export const holeOpen = (k) => `<!--rs-h${k}-->`;
export const holeClose = (k) => `<!--/rs-h${k}-->`;

/** A route's record (the page graph's `noJs` and `client`) as what the string renderer takes: `render.page(..., { directives })`; undefined when there is nothing to do. */
export const directivesOf = (record) => {
  if (!record?.noJs) return undefined;
  const later = Object.entries(record.client ?? {}).filter(([, mode]) => mode === 'idle' || mode === 'visible');
  return record.noJs.length || later.length ? { noJs: new Set(record.noJs), later: new Map(later) } : undefined;
};
