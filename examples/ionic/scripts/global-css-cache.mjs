// The disk cache of Ionic's global stylesheets (vite.config.ts `globalCss`): one JSON file per entry. A file is compiled again only when
// it or a file Sass loaded for it changed, by content hash. Keys and recorded dependencies name files relative to `root` (posix
// separators), as the plugin's own caches do, so a cache restored to a checkout at another path still hits.
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

const sha = (...parts) => parts.reduce((h, p) => h.update(p).update('\0'), createHash('sha1')).digest('hex');
const hashOf = (f) => {
  try {
    return createHash('sha1').update(readFileSync(f)).digest('hex');
  } catch {
    return 'missing';
  }
};

/**
 * @param {{ root: string, dir: string, salt: () => string, compile: (file: string) => Promise<{ css: string, deps: string[] }> }} options
 * `salt`: what else the output depends on (Sass' version and options). `compile` returns the files Sass loaded, absolute.
 * @returns {(file: string) => Promise<string>} the CSS of `file`
 */
export function cachedCompiler({ root, dir, salt, compile }) {
  const memory = new Map(); // key -> { code, deps: [relative path, content hash][] }
  const toRel = (f) => relative(root, f).replaceAll('\\', '/');
  return async (file) => {
    const key = sha('global', salt(), toRel(file), hashOf(file));
    let hit = memory.get(key);
    if (!hit) {
      try {
        hit = JSON.parse(readFileSync(join(dir, `${key}.json`), 'utf8'));
      } catch {}
    }
    if (hit?.deps.every(([f, h]) => hashOf(resolve(root, f)) === h)) {
      memory.set(key, hit);
      return hit.code;
    }
    const { css, deps } = await compile(file);
    const entry = { code: css, deps: deps.filter((f) => f !== file).map((f) => [toRel(f), hashOf(f)]) };
    memory.set(key, entry);
    try {
      mkdirSync(dir, { recursive: true });
      const tmp = join(dir, `${key}.${process.pid}.tmp`);
      writeFileSync(tmp, JSON.stringify(entry));
      renameSync(tmp, join(dir, `${key}.json`));
    } catch {}
    return css;
  };
}
