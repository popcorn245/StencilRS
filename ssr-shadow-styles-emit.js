// Build-time sheets for `shadowStyleLinks` (docs/shadow-style-links.md): render every component of a hydrate app once per mode, learn the
// shadow root styles with the same store and the same rewrite a request uses, and write them as `<outDir>/<file>` (named exactly as the store names
// them: `<sty-id>.<hash>.css`) plus `<outDir>/manifest.json`, which `createShadowStyleStore({ manifest })` preloads.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { hydrateHref, pickRenderToString } from './express-hydrate.js';
import { createShadowStyleStore, externalizeShadowStyles, SHADOW_STYLE_DEFAULTS } from './ssr-shadow-styles.js';

/**
 * @param {object} options
 * @param {string | object | Function} options.hydrate the hydrate app: a path or URL of its `index.js`, its module, or its `renderToString`
 * @param {string[]} options.components tags to render (`buildHydrate` returns them as `components`)
 * @param {string} options.outDir directory of the files and `manifest.json`
 * @param {(string | null)[]} [options.modes] `mode` attribute values of `<html>` to render under (Ionic: `['md', 'ios']`); `null` is none. Default `[null]`
 * @param {object} [options.renderOptions] `renderToString` options; pass what your engine passes (`serializeShadowRoot` must be a declarative shadow DOM setting)
 * @param {string} [options.base] URL prefix recorded in the manifest. Default `/c/`
 * @returns {Promise<{ version: 1, base: string, sheets: { tag: string, mode: string | null, id: string, file: string, bytes: number, css?: string }[] }>} the manifest, as written (without `css`)
 */
export const emitShadowStyles = async ({ hydrate, components, outDir, modes = [null], renderOptions = {}, base = SHADOW_STYLE_DEFAULTS.base, guard = false }) => {
  const app = await hydrate;
  const render = typeof app === 'function' ? app : pickRenderToString(hydrateHref(app) ? await import(hydrateHref(app)) : app);
  const store = createShadowStyleStore({ base, max: Number.MAX_SAFE_INTEGER });
  const sheets = [];
  const seenEntry = new Set();
  for (const mode of modes) {
    for (const tag of components) {
      const html = `<!doctype html><html${mode ? ` mode="${mode}"` : ''}><head><meta charset="utf-8"></head><body><${tag}></${tag}></body></html>`;
      const result = await render(html, { ...renderOptions });
      const found = externalizeShadowStyles(result.html, store, { minUses: 1, guard });
      for (const s of found.sheets) {
        const key = `${tag}\0${mode}\0${s.file}`;
        if (seenEntry.has(key)) continue;
        seenEntry.add(key);
        sheets.push({ tag, mode, id: s.id, file: s.file, bytes: Buffer.byteLength(s.css), css: s.css });
      }
    }
  }
  const dir = resolve(outDir);
  mkdirSync(dir, { recursive: true });
  const written = new Set();
  for (const { file, css } of sheets) {
    if (written.has(file)) continue;
    written.add(file);
    writeFileSync(join(dir, file), css);
  }
  const manifest = { version: 1, base, sheets: sheets.map(({ css, ...entry }) => entry) };
  writeFileSync(join(dir, 'manifest.json'), `${JSON.stringify(manifest, null, 1)}\n`);
  return manifest;
};
