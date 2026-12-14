// Opt-in: declarative shadow DOM output with each shadow root's `<style>` replaced by a `<link rel="stylesheet">` to a
// shared, cacheable file (docs/shadow-style-links.md, docs/spike-dsd-styles.md). Standards-only: `<link rel=stylesheet>` is valid inside
// a shadow root in every evergreen browser, and the file is fetched and parsed once per URL however many roots use it.
//
//   import { createShadowStyleStore, externalizeShadowStyles } from '@popcorn245/stencilrs/ssr';
//   const store = createShadowStyleStore({ base: '/c/' });
//   const { html } = externalizeShadowStyles(result.html, store, { minUses: 3 });   // <style sty-id="x">..</style>  ->  <link rel=stylesheet href=/c/x.<hash>.css sty-id=x>
//   app.use(store.base, store.middleware());                                        // serves the sheets, `immutable` (the name has the content hash)
//
// `sty-id` stays on the link so Stencil's client finds the element where it looks for the server's `<style>`
// (`querySelector('[sty-id=...]')`), adopts its own constructable sheet and removes the element.
// Only the styles that are the leading children of a `<template shadowrootmode>` are touched: `<style sty-id>` in `<head>`
// (scoped components, global styles) and any other style stay inline. With `preload`, the head gets one
// `<link rel=preload as=style>` per sheet used (measured: it does not change first paint, it moves requests earlier).
//
// Why this is a pass over the finished HTML and not part of the serializer: with Stencil 5.0.0-rc.18 and later the hydrate runner's own
// single-pass serializer is what writes the page (ssr-serializer.js is not patched in), the hydrate app is a prebuilt artifact that runs
// on worker threads (a store is not something a render option can carry there), and the island, streaming and render-cache paths all
// work on the strings that come back. The pass is a few `indexOf` scans (about 1 ms for a 1 MB page, docs/shadow-style-links.md).
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

/** What `stencilEngine({ shadowStyleLinks: true })` uses: `minUses` 3 (a sheet that starts fewer roots stays inline), `max` 5000 sheets. */
export const SHADOW_STYLE_DEFAULTS = { base: '/c/', max: 5000, minUses: 3 };

// FNV-1a over UTF-16 code units, 32 bit, plus the length: a cache-busting name, not a security boundary.
const hash = (s) => {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0') + s.length.toString(16);
};

const SAFE_ID = /^[A-Za-z0-9_.-]+$/;
const SAFE_FILE = /^[A-Za-z0-9_.-]+\.css$/;
const OPEN = '<template shadowrootmode="';
const STYLE_OPEN = '<style sty-id="';
const STYLE_CLOSE = '</style>';
// `guard` (Firefox paints a shadow root before its `<link rel=stylesheet>` has loaded, the other engines wait): an inline style hides the host until the
// sheet applies, and the sheet starts with the rule that undoes it. `inherit` (not `visible`) so a hidden ancestor stays hidden, and the sheet's own `:host`
// rules come after it and win. Outer-document rules on the host beat both (`:host` loses to them), so they keep working. The sheet cannot get the rule in front of an
// `@import`/`@charset`, so such a sheet is linked unguarded.
const GUARD_CSS = ':host{visibility:hidden}';
const UNGUARD_CSS = ':host{visibility:inherit}';
const NEEDS_FIRST = /^\s*@(?:import|charset)\b/i;

// The sheets of a build manifest as a Map (file -> css); empty without one.
const loadManifest = (manifest) => {
  const out = new Map();
  if (manifest === undefined) return out;
  let root = '.';
  if (typeof manifest === 'string') {
    root = dirname(resolve(manifest));
    manifest = JSON.parse(readFileSync(manifest, 'utf8'));
  }
  if (manifest?.version !== 1 || !Array.isArray(manifest.sheets)) throw new TypeError('createShadowStyleStore: `manifest` is not a shadow style manifest (version 1)');
  for (const { file, css } of manifest.sheets) {
    if (!SAFE_FILE.test(file)) throw new TypeError(`createShadowStyleStore: unsafe file name in the manifest: ${file}`);
    out.set(file, css ?? readFileSync(join(root, file), 'utf8'));
  }
  return out;
};

/**
 * @param {{ base?: string, max?: number, dir?: string }} [options] `base`: URL prefix of the sheets (default `/c/`).
 * `max`: most sheets kept in memory (default 5000). Every render that uses a sheet marks it recently used, and the least recently used goes first.
 * `dir`: also write each new sheet to this directory and serve from it what memory no longer has, so a sheet outlives eviction, a restart, and (on a shared volume) another instance
 * `manifest`: the build's sheets (`emitShadowStyles`, docs/shadow-style-links.md): a path to `manifest.json` (the files are read from beside it), or the parsed manifest with `css` in each entry. Loaded once, never evicted, never written: a render that uses one costs no write
 */
export const createShadowStyleStore = ({ base = SHADOW_STYLE_DEFAULTS.base, max = SHADOW_STYLE_DEFAULTS.max, dir, manifest } = {}) => {
  if (!base.startsWith('/') || !base.endsWith('/')) throw new TypeError('createShadowStyleStore: `base` must start and end with "/"');
  if (!(max >= 1)) throw new TypeError('createShadowStyleStore: `max` must be at least 1');
  const sheets = new Map(); // file name -> css, least recently used first
  const headers = new Map(); // file name -> response headers object (with cached content-length)
  const memo = new Map(); // sty-id -> { css, file }: the last sheet of each id, so a repeat costs a string compare, not a hash
  const counts = { evictions: 0, written: 0, restored: 0, writeErrors: 0 };
  const built = loadManifest(manifest); // file name -> css of the build's sheets
  const makeHeaders = (css) => ({
    'content-type': 'text/css; charset=utf-8',
    'cache-control': 'public, max-age=31536000, immutable',
    'content-length': String(Buffer.byteLength(css, 'utf8')),
  });
  for (const [file, css] of built) headers.set(file, makeHeaders(css));
  if (dir) mkdirSync(dir, { recursive: true });
  const persist = (file, css) => {
    if (!dir) return;
    try {
      writeFileSync(join(dir, file), css, { flag: 'wx' }); // content-addressed: an existing file is the same bytes
      counts.written++;
    } catch (e) {
      if (e.code !== 'EEXIST') counts.writeErrors++; // memory still serves it; `stats().writeErrors` says the disk did not
    }
  };
  const put = (file, css) => {
    sheets.set(file, css);
    if (!headers.has(file)) headers.set(file, makeHeaders(css));
    while (sheets.size > max) {
      const oldest = sheets.keys().next().value;
      sheets.delete(oldest);
      headers.delete(oldest);
      counts.evictions++;
    }
  };
  /** Adds a sheet (or marks it recently used) and returns its file name. */
  const add = (id, css) => {
    const m = memo.get(id);
    let file;
    if (m !== undefined && m.css === css) file = m.file;
    else {
      file = `${SAFE_ID.test(id) ? id : 'x'}.${hash(css)}.css`;
      memo.set(id, { css, file });
    }
    if (built.has(file)) return file; // emitted at build time: already served, nothing to learn or write
    if (sheets.has(file)) {
      sheets.delete(file); // re-insert: most recent last
      sheets.set(file, css);
    } else {
      put(file, css);
      persist(file, css);
    }
    return file;
  };
  /** The css of a file: from memory, else from `dir`. */
  const get = (file) => {
    const css = built.get(file) ?? sheets.get(file);
    if (css !== undefined || !dir || !SAFE_FILE.test(file)) return css;
    try {
      const text = readFileSync(join(dir, file), 'utf8');
      counts.restored++;
      put(file, text);
      return text;
    } catch {
      return undefined;
    }
  };
  /** Connect/Express middleware, mounted at `base`: `app.use(store.base, store.middleware())`. */
  const middleware = () => (req, res, next) => {
    let file;
    try {
      file = decodeURIComponent((req.url ?? '').split('?')[0].replace(/^\//, ''));
    } catch {
      file = '';
    }
    const css = get(file);
    if (css === undefined) return next ? next() : res.writeHead(404).end();
    let h = headers.get(file);
    if (h === undefined) headers.set(file, (h = makeHeaders(css)));
    res.writeHead(200, h).end(css);
  };
  return { base, sheets, add, get, middleware, stats: () => ({ sheets: sheets.size, built: built.size, max, ...counts }) };
};

/**
 * @param {string} html a rendered document or fragment (declarative shadow DOM)
 * @param {ReturnType<typeof createShadowStyleStore>} store
 * @param {{ preload?: boolean, minUses?: number, seen?: Map, guard?: boolean }} [options] `minUses` (default 1 here, 3 in `stencilEngine`): only a sheet that starts at least this many shadow roots of the page becomes a link; the others stay inline (no request, no wait for them). 2 or 3 suits pages of many one-off components.
 * `seen`: for a page written in pieces (a stream), pass the same `Map` for each piece: the uses are counted across them (the roots before the one that reaches `minUses` stay inline)
 * `guard` (default false): each link is preceded by `<style sty-id="x">:host{visibility:hidden}</style>` and its sheet starts with `:host{visibility:inherit}`, so the shadow content stays hidden until the sheet applies (no unstyled flash in Firefox). Stencil's client removes the first `[sty-id]` of the root after it adopts its own sheet, which is the guard: nothing stays hidden after hydration.
 * @returns {{ html: string, files: string[], sheets: { id: string, css: string, file: string }[] }} `files`: the sheets the page links, in first-use order. `sheets`: the same with their css (to re-add them to a store, see `stencilEngine`'s cached pages)
 */
export const externalizeShadowStyles = (html, store, { preload = false, minUses = 1, seen = new Map(), guard = false } = {}) => {
  // 1. Find the roots whose first children are `<style sty-id>`, and group the styles by (id, css).
  let roots = null; // [from, to, item...]: the run of styles starting at `from`, each item { start, end, group }
  let at = html.indexOf(OPEN);
  while (at !== -1) {
    const tagEnd = html.indexOf('>', at);
    if (tagEnd === -1) break;
    let pos = tagEnd + 1;
    let items = null;
    while (html.startsWith(STYLE_OPEN, pos)) {
      const idFrom = pos + STYLE_OPEN.length;
      const quote = html.indexOf('"', idFrom);
      if (quote <= idFrom || html.charCodeAt(quote + 1) !== 62) break; // `sty-id="<id>">` exactly, as the serializer writes it
      const cssEnd = html.indexOf(STYLE_CLOSE, quote + 2);
      if (cssEnd === -1) break;
      const id = html.slice(idFrom, quote);
      const css = html.slice(quote + 2, cssEnd);
      let list = seen.get(id);
      if (list === undefined) seen.set(id, (list = []));
      let group = list.find((g) => g.css === css);
      if (group === undefined) list.push((group = { id, css, uses: 0, file: null, storedCss: null, replacement: null, guardFlag: null, base: null, pass: null }));
      group.uses++;
      const end = cssEnd + STYLE_CLOSE.length;
      (items ??= []).push({ start: pos, end, group });
      pos = end;
    }
    if (items !== null) (roots ??= []).push({ from: items[0].start, items });
    at = html.indexOf(OPEN, pos);
  }
  if (roots === null) return { html, files: [], sheets: [] };

  // 2. Write each root's styles as links (or leave them), and record which sheets the page uses.
  const used = new Map(); // file -> { id, css, file }
  const pass = {};
  const base = store.base;
  let out = '';
  let last = 0;
  for (const { from, items } of roots) {
    out += html.slice(last, from);
    for (const { start, end, group } of items) {
      if (group.uses < minUses) {
        out += html.slice(start, end);
        continue;
      }
      if (group.pass !== pass) {
        group.pass = pass;
        if (group.replacement === null || group.guardFlag !== guard || group.base !== base) {
          const guarded = guard && !NEEDS_FIRST.test(group.css);
          group.storedCss = guarded ? UNGUARD_CSS + group.css : group.css;
          group.file = store.add(group.id, group.storedCss);
          group.guardFlag = guard;
          group.base = base;
          group.replacement = guarded
            ? `<style sty-id="${group.id}">${GUARD_CSS}</style><link rel="stylesheet" href="${base}${group.file}" sty-id="${group.id}">`
            : `<link rel="stylesheet" href="${base}${group.file}" sty-id="${group.id}">`;
        } else {
          group.file = store.add(group.id, group.storedCss); // per piece: marks the sheet recently used again, and re-adds one that was evicted
        }
        if (!used.has(group.file)) used.set(group.file, { id: group.id, css: group.storedCss, file: group.file });
      }
      out += group.replacement;
    }
    last = items[items.length - 1].end;
  }
  out += html.slice(last);
  const sheets = [...used.values()];
  const files = sheets.map((s) => s.file);
  if (preload && files.length > 0) {
    const head = out.indexOf('</head>');
    if (head !== -1) out = out.slice(0, head) + files.map((f) => `<link rel="preload" as="style" href="${store.base}${f}">`).join('') + out.slice(head);
  }
  return { html: out, files, sheets };
};
