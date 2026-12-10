// `compactIds: 'auto'` (the default of runtime-string.js and runtime-server.js): which of `true` (bare ids and lists) and `'lists'` a render uses.

// A document's start: optional BOM, whitespace and comments, then a doctype or an <html> tag.
const DOC_START = /^(?:﻿|\s|<!--[\s\S]*?-->)*<(?:!doctype\s|html[\s>\/])/i;
const DOC_END = /<\/html\s*>(?:\s|<!--[\s\S]*?-->)*$/i;

/**
 * Bare ids number the hosts by their place in document order, so they are only safe when the whole page is one piece the client
 * sees in that order. The renderer knows that for one case only: the markup it was given is a complete document (it opens with a
 * doctype or `<html>` and ends with `</html>`), so it writes the whole page in one call. Anything else (a fragment, an island, a
 * body part that will be stitched into another page, a page cut off) keeps `'lists'`, which does not depend on order. A page that
 * is rendered whole and then sent in pieces out of order (reordered streaming) is something the renderer cannot see: pass
 * `compactIds: 'lists'` for it. Explicit `false`, `'lists'`, `'ids'` and `true` are returned as they are.
 */
export const resolveCompactIds = (cid, html) => {
  if (cid !== 'auto') return cid;
  return typeof html === 'string' && DOC_START.test(html) && DOC_END.test(html.length > 512 ? html.slice(-512) : html) ? true : 'lists';
};
