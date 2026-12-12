// The stencilrs runtime's server renderer as a `hydrate` app of stencilEngine (express.js): `renderToString(html, options)`
// with the result shape of Stencil's hydrate app, rendered by runtime-string.js (no DOM, with runtime-server.js's per-page
// happy-dom fallback) instead of Stencil's hydrate app on mock-doc.
//
// An app built with `stencilrs({ runtime: 'stencilrs', stringRenderer: true })` has `dist/server/entry-server.js` (the happy-dom
// bundle) and `dist/server/string/entry-server.js` (the string variant). Giving the engine the first is enough: the second is
// found next to it, which is also how `runtime: 'auto'` tells such an app from a hydrate app of Stencil's runtime (docs/runtime.md).
//
// What differs from a Stencil hydrate app:
//   - the stencilrs renderer renders a page's body markup, not a document. A document view is split at its `<body>`: what is
//     before and after goes through as it is, the body is rendered, and the `<style sty-id>` blocks and the hydration chunk's
//     `<link rel=modulepreload>` the render starts with move into the `<head>`. Bare ids (`compactIds: true`) are used for it, as
//     `compactIds: 'auto'` does for a complete document (a fragment gets 'lists').
//   - its options are the stencilrs ones (`resumable`, `lazyDefine`, `compactIds`, `hydrateChunk`, `nonce`, `fullDocument`);
//     Stencil's (`serializeShadowRoot`, `prettyHtml`, `buildId`, ...) are ignored: encapsulation is each component's own.
//   - no `idBase`: hydration ids are numbered per render (and per page), which is why islands are not available (express.js).
//   - a page the string renderer cannot reproduce is rendered by happy-dom (which has to be installed): a `warn` diagnostic
//     names the reason, once per reason.
import { existsSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { createRenderer } from './runtime-server.js';

/** The subfolder of an SSR build that holds the string variant (vite-string.js). */
const STRING_DIR = 'string';

/** The `file:` URL of the string variant next to the SSR entry `href`. */
const stringVariant = (href) => {
  const url = new URL(href);
  return new URL(`${STRING_DIR}/${url.pathname.slice(url.pathname.lastIndexOf('/') + 1)}`, url);
};

/** True when `href` (a `file:` URL of a module) has a string variant next to it: what `stringRenderer: true` builds write. */
export const hasStringVariant = (href) => {
  try {
    const url = new URL(href);
    if (url.protocol !== 'file:') return false;
    const file = fileURLToPath(url);
    return existsSync(join(dirname(file), STRING_DIR, basename(file)));
  } catch {
    return false;
  }
};

// The markup a document view has around its body: `<html>`, the head and `<body ...>` before, `</body></html>` after. Quote-aware, so a `>` in an attribute is not the end of the tag.
const BODY_OPEN = /<body\b(?:"[^"]*"|'[^']*'|[^>"'])*>/i;
const AFTER_HEAD = /<\/head\s*>/i;
const AFTER_HTML = /<html\b(?:"[^"]*"|'[^']*'|[^>"'])*>/i;
const BODY_RES = [BODY_OPEN, AFTER_HEAD, AFTER_HTML];
const HEAD_END = Symbol('headEnd');

/** `{ before, body, after }`: the document cut where its body's content starts and ends (HTML puts an unwritten `<body>` after `</head>`, or after `<html>`). */
export const splitDocument = (html) => {
  let start = 0;
  let headEnd;
  for (let i = 0; i < BODY_RES.length; i++) {
    const m = BODY_RES[i].exec(html);
    if (m) {
      start = m.index + m[0].length;
      if (i === 1) headEnd = m.index;
      else if (i === 2) headEnd = -1;
      break;
    }
  }
  let end = html.lastIndexOf('</body');
  if (end < start) end = html.lastIndexOf('</html');
  if (end < start) end = html.length;
  const parts = { before: html.slice(0, start), body: html.slice(start, end), after: html.slice(end) };
  if (headEnd !== undefined) Object.defineProperty(parts, HEAD_END, { value: headEnd });
  return parts;
};

// What a render starts with: the hydration chunk's modulepreload, then the `<style sty-id>` of the scoped and light components.
const LEADING = /^(?:<link rel="modulepreload" href="[^"]*">)?(?:<style sty-id="[^"]*"[^>]*>[^<]*<\/style>)*/;

/** The document `before` + the render `out` + `after`, with the render's leading `<link>` and `<style>` blocks put at the end of the `<head>` (the browser reads them first there). */
export const assemble = (parts, out) => {
  const { before, after } = parts;
  const lead = LEADING.exec(out)[0];
  let head = -1;
  if (lead) {
    head = parts[HEAD_END];
    if (head === undefined) {
      head = before.search(AFTER_HEAD);
      Object.defineProperty(parts, HEAD_END, { value: head });
    }
  }
  if (head < 0) return before + out + after;
  return before.slice(0, head) + lead + before.slice(head) + out.slice(lead.length) + after;
};

// A `<script>` in the markup is not something the string renderer renders (a template with one falls back to happy-dom), and a page's
// own scripts (the client bundle's `<script type="module">`, inline data) are in its body as often as not. They are static: each is
// swapped for a comment while the page renders and put back as it was. No component renders inside a script, and the claim numbers
// of the page count what components write, so the render and the hydration marks do not depend on them.
const SCRIPT = /<script\b[^>]*>[\s\S]*?<\/script\s*>/gi;
const STASH = 'stencilrs-script-';
const RESTORE_RE = new RegExp(`<!--${STASH}(\\d+)-->`, 'g');
const DOC_RE = /^\s*(?:<!--[\s\S]*?-->\s*)*<(?:!doctype\b|html[\s>])/i;
const stashScripts = (markup) => {
  if (!markup.includes('<script') && !markup.includes('<SCRIPT')) return null;
  const scripts = [];
  const text = markup.replace(SCRIPT, (m) => `<!--${STASH}${scripts.push(m) - 1}-->`);
  return scripts.length ? { text, scripts } : null;
};
const restoreScripts = (out, scripts) => {
  let n = 0;
  const back = out.replace(RESTORE_RE, (_, i) => (n++, scripts[i]));
  return n === scripts.length ? back : null; // a comment that did not come out as it went in: the caller renders the page whole
};

const DOC_OPTIONS = ['resumable', 'lazyDefine', 'compactIds', 'hydrateChunk', 'nonce'];

/**
 * `renderToString` of the stencilrs runtime's string renderer, for the SSR entry at `href`.
 * @param href the `file:` URL of the SSR build's entry (the string variant is found next to it)
 */
export const loadStringRenderToString = async (href) => {
  if (!hasStringVariant(href)) {
    throw new TypeError(`stencilEngine: ${href} has no string variant (\`${STRING_DIR}/${basename(new URL(href).pathname)}\` next to it). Build the app with \`stencilrs({ runtime: 'stencilrs', stringRenderer: true })\` and \`vite build --ssr\` (docs/vite-plugin.md), or pass \`runtime: 'stencil'\` for a hydrate app of Stencil's runtime`);
  }
  const fell = new Map(); // body html -> why the string renderer gave it to happy-dom
  const render = await createRenderer(href, { renderer: 'string', onFallback: (why, html) => fell.set(html, why) });
  return async (html, options = {}) => {
    const doc = options.fullDocument ?? DOC_RE.test(html);
    if (options.idBase) throw new TypeError('stencilEngine: `idBase` is not supported by the stencilrs runtime: its hydration ids are numbered per render');
    const parts = doc ? splitDocument(html) : null;
    const whole = parts ? parts.body : html;
    const stash = stashScripts(whole);
    const markup = stash ? stash.text : whole;
    const call = {};
    for (const key of DOC_OPTIONS) if (options[key] !== undefined) call[key] = options[key];
    // A document is one render in document order: bare ids, as `'auto'` picks for a complete document. A fragment keeps 'auto' ('lists').
    if (parts && (call.compactIds === undefined || call.compactIds === 'auto')) call.compactIds = true;
    let rendered = markup;
    let out;
    try {
      out = await render(markup, call);
      if (stash && (out = restoreScripts(out, stash.scripts)) === null) {
        fell.delete(markup);
        out = await render((rendered = whole), call);
      }
    } catch (e) {
      fell.delete(rendered);
      throw e;
    }
    const diagnostics = [];
    const why = fell.get(rendered);
    if (why !== undefined) {
      fell.delete(rendered);
      diagnostics.push({ level: 'warn', type: 'string-renderer', messageText: `the string renderer fell back to happy-dom for a page: ${why}` });
    }
    return { html: parts ? assemble(parts, out) : out, diagnostics };
  };
};
