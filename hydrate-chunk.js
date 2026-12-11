// The server's half of the hydration chunk (runtime-hydrate.js, docs/runtime.md "Hydration chunk"): a browser build loads it when the page has
// server-rendered hosts, so a page that has any tells the browser to fetch it with the runtime (`<link rel="modulepreload">`) instead of after it.

import { readFileSync } from 'node:fs';

const ATTR = (s) => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

/** The `<link rel="modulepreload">` for `href` (a URL as the page uses it), or '' for none (`undefined`, `null`, `false`, ''). */
export const hydrateChunkTag = (href) => {
  if (href == null || href === false || href === '') return '';
  if (typeof href !== 'string') throw new TypeError('stencilrs: hydrateChunk must be a URL string (see hydrateChunkHref)');
  return `<link rel="modulepreload" href="${ATTR(href)}">`;
};

/**
 * The URL of the hydration chunk of a production browser build, from what the build wrote: `stencilrs-hydrate.json` or the `components.json` of a
 * `hydrateClient` build (a path, or the parsed object), under `base` (default '/', where the build's output directory is served). `null` when the build has no
 * such chunk (`runtimeFeatures: 'client'`, or `hydrate: false`).
 */
export const hydrateChunkHref = (manifest, base = '/') => {
  const m = typeof manifest === 'string' ? JSON.parse(readFileSync(manifest, 'utf8')) : manifest;
  const file = m?.file ?? m?.hydrate;
  if (!file) return null;
  return (base.endsWith('/') ? base : `${base}/`) + file;
};
