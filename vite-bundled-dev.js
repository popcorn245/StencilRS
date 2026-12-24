// Bundled dev by default (docs/vite-plugin.md, "Bundled dev mode"): whether `vite` (serve) may turn `experimental.bundledDev` on, and with which html pages.
//
// Under bundled dev every page has to be an input, and one input with a `<script type="module">` that does not resolve takes the whole server down
// (Vite 8.1: an unhandled rejection from its html plugin). So the pages found under the root are read first: what cannot be bundled is left out, and
// when `index.html` is one of those, or there are too many to look through, the dev server stays unbundled.
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

// Never a source page: dependencies, and what `stencil build` and test runners write.
const SKIP_DIRS = new Set(['node_modules', 'www', 'dist', 'loader', 'hydrate', 'coverage', 'test-results', 'playwright-report']);
const MAX_DEPTH = 8;
const MAX_DIRS = 3000;
const MAX_PAGES = 50;

const posix = (p) => p.replaceAll('\\', '/');

/** The `*.html` files under `root`, or null when there is more to look through than a config hook should. Folders with their own `package.json` are other projects. */
function findPages(root, skip) {
  const pages = [];
  const queue = [[root, 0]];
  for (let i = 0; i < queue.length; i++) {
    const [dir, depth] = queue[i];
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    if (depth && entries.some((e) => e.name === 'package.json')) continue;
    for (const e of entries) {
      const path = join(dir, e.name);
      if (e.isDirectory()) {
        if (depth < MAX_DEPTH && !e.name.startsWith('.') && !SKIP_DIRS.has(e.name) && !skip.has(path)) queue.push([path, depth + 1]);
      } else if (e.isFile() && e.name.endsWith('.html')) pages.push(path);
    }
    if (queue.length > MAX_DIRS || pages.length > MAX_PAGES) return null;
  }
  return pages.sort();
}

const isFile = (p) => !!statSync(p, { throwIfNoEntry: false })?.isFile();
const EXTENSIONS = ['', '.ts', '.tsx', '.js', '.jsx', '.mjs', '.mts', '/index.ts', '/index.tsx', '/index.js'];
const URL_RE = /^(?:[a-z][a-z0-9+.-]+:|\/\/)/i; // another server's, `data:`, `virtual:`

/** Whether every module script of the page, and every relative import of its inline ones, is a file. */
function bundlable(page, root, publicDir) {
  let html;
  try {
    html = readFileSync(page, 'utf8').replace(/<!--[\s\S]*?-->/g, '');
  } catch {
    return false;
  }
  const found = (spec) => {
    const path = spec.split(/[?#]/)[0];
    const bases = path.startsWith('/') ? [join(root, path), ...(publicDir ? [join(publicDir, path)] : [])] : [resolve(dirname(page), path)];
    return bases.some((b) => EXTENSIONS.some((ext) => isFile(b + ext)));
  };
  for (const [, attributes, body] of html.matchAll(/<script\b((?:"[^"]*"|'[^']*'|[^>"'])*)>([\s\S]*?)<\/script>/gi)) {
    if (!/\btype\s*=\s*["']?module\b/i.test(attributes)) continue;
    const src = /(?:^|\s)src\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(attributes);
    if (src) {
      const value = src[1] ?? src[2] ?? src[3];
      if (!URL_RE.test(value) && !found(value)) return false;
    } else {
      for (const [, spec] of body.matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*)["']([./][^"']*)["']/g)) if (!found(spec)) return false;
    }
  }
  return true;
}

const inputsOf = (input) => (typeof input === 'string' ? [input] : Object.values(input ?? {}));

/**
 * What the plugin adds to the user's config under `serve`: null when the dev server stays as it is. `skipped` are the pages left out of the bundle,
 * `reason` why bundled dev was not turned on although the user did not turn it off.
 */
export function bundledDevDefault(config) {
  const root = resolve(config.root ?? process.cwd());
  const build = config.environments?.client?.build ?? {};
  const input = build.rolldownOptions?.input ?? build.rollupOptions?.input ?? config.build?.rolldownOptions?.input ?? config.build?.rollupOptions?.input;
  if (input !== undefined) {
    // An entry that is a script: a server renders the pages and asks for the source's URL, which the bundle does not serve.
    if (inputsOf(input).some((i) => !String(i).endsWith('.html'))) return { reason: 'build input is not only html pages' };
    return { config: { experimental: { bundledDev: true } }, skipped: [] };
  }
  const publicDir = config.publicDir === false || config.publicDir === '' ? null : resolve(root, config.publicDir ?? 'public');
  const outDir = resolve(root, config.build?.outDir ?? 'dist');
  const pages = findPages(root, new Set([outDir, publicDir]));
  if (!pages) return { reason: `more than ${MAX_PAGES} html pages or ${MAX_DIRS} folders under the root` };
  const name = (page) => posix(relative(root, page));
  const ok = pages.filter((p) => bundlable(p, root, publicDir));
  const skipped = pages.filter((p) => !ok.includes(p)).map(name);
  if (skipped.includes('index.html')) return { reason: 'index.html has a module script that is not a file' };
  if (!ok.length) return { reason: 'no html page under the root' };
  return {
    config: { experimental: { bundledDev: true }, build: { rolldownOptions: { input: Object.fromEntries(ok.map((p) => [name(p).slice(0, -5), posix(p)])) } } },
    skipped,
  };
}
