// What a component compiled to, kept on disk between processes (`compileCache`, docs/vite-plugin.md), so that a `vite build` in a fresh
// process compiles only what changed. It is the watch rebuild's rule (vite.js `memo`) with content hashes for `<mtime>:<size>` stamps: a
// result is used while the source, the options, the compiler (the native binding's `buildId` and this package's version) and every file the
// compile read (`result.deps`, the base classes' files; an absent one stays absent) are as they were. Only clean results are kept (no
// diagnostics), so a reused one has nothing to replay. The value kept is the native result itself, so what is built from it is the same.
//
// One store key per file and options, with the few most recent sources under it (the fold scan compiles a file's own text, `transform` the
// text with `Build.isBrowser` folded): an edit replaces an entry instead of adding one, so the cache does not grow with the edits.
import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';

import { buildId, nativeOptions, transpile, transpileAsync, transpileMany } from './index.js';
import { createStore } from './vite-css-store.js';

const FORMAT = 1;
const PER_SLOT = 3;
const VERSION = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')).version;
const sha = (...parts) => parts.reduce((h, p) => h.update(p).update('\0'), createHash('sha1')).digest('base64');

/** As `Dep::report` of the native side: `<mtime ns>:<size>` of a regular file, else null. */
const stampOf = (path) => {
  const st = statSync(path, { bigint: true, throwIfNoEntry: false });
  return st?.isFile() ? `${st.mtimeNs}:${st.size}` : null;
};

/**
 * The files that would be read instead of the base class file `path` if they appeared (`resolve_specifier` in inherit.rs tries the specifier
 * as it is, then `.tsx`, `.ts`, `.js`): the compile's result depends on their being absent, and `deps` does not list them.
 */
const shadowsOf = (path) => {
  const m = /^(.*)\.(tsx|ts|js)$/.exec(path);
  if (!m) return [];
  const [, stem, ext] = m;
  const found = ext === 'tsx' ? [stem, `${stem}.js`] : ext === 'ts' ? [stem, `${stem}.js`, `${stem}.tsx`] : [stem, `${stem}.tsx`, `${stem}.ts`];
  return found.filter((f) => stampOf(f) === null);
};

/** @param {string} dir the cache folder; nothing is written until a result is kept and `flush`ed */
export function createTranspileCache(dir) {
  const store = createStore(dir);
  let files = new Map(); // path -> { stamp, hash }, looked at once per build
  const stats = { hits: 0, misses: 0 };

  const look = (path) => {
    let f = files.get(path);
    if (!f) {
      let stamp = stampOf(path);
      let hash = null;
      if (stamp !== null) {
        try {
          hash = sha(readFileSync(path));
        } catch {
          stamp = null;
        }
      }
      files.set(path, (f = { stamp, hash }));
    }
    return f;
  };

  /** The kept result of `source`, or how to keep the one a compile is about to give. */
  const lookup = (source, options) => {
    const given = JSON.stringify(nativeOptions(options));
    const slot = sha(given);
    // The working directory: a `complexType`'s paths are written relative to it.
    const key = sha(String(FORMAT), VERSION, buildId, process.cwd(), given, source);
    const kept = store.get(slot) ?? [];
    const entry = kept.find((e) => e.k === key);
    if (entry && entry.d.every(([path, hash]) => look(path).hash === hash)) {
      stats.hits++;
      const result = JSON.parse(entry.r);
      // The stamps of now, not of the process that compiled it: a watch rebuild compares them (vite.js `depsFresh`).
      for (const dep of result.deps) dep[1] = look(dep[0]).stamp;
      return { result };
    }
    stats.misses++;
    const started = Date.now();
    const keep = (result) => {
      if (result.error || result.diagnostics.length || !result.deps) return result;
      const d = new Map();
      for (const [path, stamp] of result.deps) {
        const now = look(path);
        if (now.stamp !== stamp) return result; // changed while it was compiled
        d.set(path, now.hash);
      }
      for (const base of result.baseClasses) {
        const now = look(base);
        // No stamp of what the compile saw: one written since it started is not kept.
        if (now.stamp === null || Number(BigInt(now.stamp.split(':')[0]) / 1_000_000n) > started) return result;
        d.set(base, now.hash);
        for (const shadow of shadowsOf(base)) if (!d.has(shadow)) d.set(shadow, null);
      }
      const others = (store.get(slot) ?? []).filter((e) => e.k !== key);
      store.set(slot, [{ k: key, r: JSON.stringify(result), d: [...d] }, ...others].slice(0, PER_SLOT));
      return result;
    };
    return { keep };
  };

  return {
    stats,
    /** A build starts: files are looked at again, and the counts begin at zero. */
    newBuild() {
      files = new Map();
      stats.hits = stats.misses = 0;
    },
    flush: () => store.flush(),
    transpile(source, options) {
      const found = lookup(source, options);
      return found.result ?? found.keep(transpile(source, options));
    },
    async transpileAsync(source, options) {
      const found = lookup(source, options);
      return found.result ?? found.keep(await transpileAsync(source, options));
    },
    async transpileMany(list) {
      const found = list.map(({ source, options }) => lookup(source, options));
      const todo = list.filter((_, i) => !found[i].result);
      const compiled = todo.length ? await transpileMany(todo) : [];
      let next = 0;
      return found.map((f) => f.result ?? f.keep(compiled[next++]));
    },
  };
}
