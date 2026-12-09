// The `stencil5` row of the SSR benchmark (bench-ssr.mjs): the migrated Stencil v5 config with only the `ssr` output
// target, i.e. Stencil's own hydrate app (`renderToString`). scripts/migrate.mjs copies this next to
// migrated/stencil.config.ts as stencil.ssr.config.ts; `npm run build:ssr` runs it. Everything else (plugins, bundles,
// global script) is the migrated config's, so it is never edited here. Own cache folder, as in the standalone config.
import type { Config } from '@stencil/core';
import { config as full } from './stencil.config';

// Issue #146, a Stencil 5 bug on Windows: the global script (src/global/ionic-global.ts) is reached under two ids, one with
// forward slashes (`J:/…/ionic-global.ts`) and one with backslashes (`J:\…\ionic-global.ts`). The bundler keeps both as
// separate modules, so `initialize()` sets the Ionic mode on a copy no component reads, and they render class="undefined".
// Since 5.0.0-rc.19 the components' relative imports resolve to the forward-slash form (before, the backslash form) and
// only absolute or aliased imports (`@stencil/core/app-globals`, `@global/ionic-global`) can come back with backslashes,
// so those are given the forward-slash form: one module again. No-op off Windows.
const windowsAbsoluteIds = {
  name: 'stencilrs-windows-absolute-ids',
  async resolveId(this: any, source: string, importer: string | undefined, options: any) {
    if (process.platform !== 'win32' || source.startsWith('.') || source.startsWith('\0')) return null;
    const resolved = await this.resolve(source, importer, { ...options, skipSelf: true });
    return resolved && /^[A-Za-z]:\\/.test(resolved.id) ? { ...resolved, id: resolved.id.replace(/\\/g, '/') } : resolved;
  },
};

export const config: Config = {
  ...full,
  cacheDir: '.stencil-ssr',
  plugins: [windowsAbsoluteIds, ...(full.plugins ?? [])],
  outputTargets: [{ type: 'ssr', dir: process.env.IONIC_SSR_DIR ?? 'dist-ssr' }],
};
