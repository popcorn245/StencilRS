// A persistent cache of the Rust transform's output (`transpileAsync`), so a warm restart of `vite build` or the dev server skips the
// components whose inputs are unchanged.
//
// One entry file per (build id, options, file relative to the root): it holds the source's hash, the result, and the content hash of every
// file the result reports in `deps` (imported modules, tsconfigs; `null` for a file that did not exist). A hit needs the same source and
// every dependency's content unchanged (hashes, not mtimes: a checkout changes mtimes). The root's path is stored as a placeholder, so a
// moved checkout or a CI cache restored elsewhere still hits. The entry is replaced when the source changes (one file per component).
import { createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { readFile, rename, stat, writeFile } from 'node:fs/promises';
import { join, relative } from 'node:path';

const ROOT_MARK = '<<stencilrs-root>>';
const FORMAT = 1;
const sha = (...parts) => {
  const h = createHash('sha256');
  for (const p of parts) h.update(p).update('\u0001');
  return h.digest('hex');
};
const stampOfStats = (st) => (st?.isFile() ? `${st.mtimeNs}:${st.size}` : null);

/**
 * @param {{ dir: string, root: string, buildId: string, transpile: (source: string, options: object) => Promise<any> }} o
 * @returns the same `transpile(source, options)` signature, plus `stats` (hit / miss / stored counts).
 */
export function createTransformCache({ dir, root, buildId, transpile }) {
  const rootPosix = root.replaceAll('\\', '/').replace(/\/+$/, '');
  const rootJson = JSON.stringify(rootPosix).slice(1, -1);
  const stats = { hits: 0, misses: 0, stored: 0 };
  const hashes = new Map(); // path -> { stamp, hash }: a dependency is read once per process while its stamp is the same
  let made = false;
  const ensureDir = () => {
    if (!made) mkdirSync(dir, { recursive: true });
    made = true;
  };

  // [hash | null, stamp | null] of a dependency now (a file is read once per process while its stamp is the same, however many entries ask)
  const depNow = async (path) => {
    let st = null;
    try {
      st = await stat(path, { bigint: true });
    } catch {}
    const stamp = stampOfStats(st);
    if (stamp === null) return [null, null];
    let known = hashes.get(path);
    if (known?.stamp !== stamp) {
      known = { stamp, hash: readFile(path).then(sha, () => null) };
      hashes.set(path, known);
    }
    const hash = await known.hash;
    return hash === null ? [null, null] : [hash, stamp];
  };

  const slotOf = (source, options) => {
    // The file is keyed relative to the root; every other option exactly.
    const { file, ...rest } = options;
    const rel = typeof file === 'string' ? relative(root, file).replaceAll('\\', '/') : '';
    const rooted = rootPosix.includes('\\') || rel.startsWith('..') ? `\u0001${rootPosix}` : ''; // outside the root: keyed by the absolute path
    return { name: sha(String(buildId), JSON.stringify(rest), rel, rooted, String(FORMAT)) };
  };

  const lookup = async (name, source) => {
    let raw;
    try {
      raw = await readFile(join(dir, name + '.json'), 'utf8');
    } catch {
      return null;
    }
    try {
      const entry = JSON.parse(raw.replaceAll(ROOT_MARK, rootJson));
      if (entry.format !== FORMAT || entry.source !== sha(source)) return null;
      const deps = entry.deps;
      const now = await Promise.all(deps.map(([p]) => depNow(p)));
      for (let i = 0; i < deps.length; i++) if (now[i][0] !== deps[i][1]) return null;
      const result = entry.result;
      // The stamps the bundler's in-memory caches compare against are this machine's, now.
      if (result.deps) result.deps = result.deps.map(([p], i) => [p, now[i][1]]);
      return result;
    } catch {
      return null;
    }
  };

  const store = async (name, source, result) => {
    // `deps` says what the output depends on: without it nothing could invalidate the entry.
    if (!Array.isArray(result.deps)) return;
    const now = await Promise.all(result.deps.map(([p]) => depNow(p)));
    // A dependency that changed since the compile read it: the result is of the old content, the hash would be of the new.
    if (result.deps.some(([, was], i) => was !== now[i][1])) return;
    const deps = result.deps.map(([p], i) => [p, now[i][0]]);
    const entry = JSON.stringify({ format: FORMAT, source: sha(source), deps, result }).replaceAll(rootJson, ROOT_MARK);
    ensureDir();
    const tmp = join(dir, `${name}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`);
    await writeFile(tmp, entry);
    await rename(tmp, join(dir, name + '.json'));
    stats.stored++;
  };

  const cached = async (source, options) => {
    let slot;
    try {
      slot = slotOf(source, options);
      const hit = await lookup(slot.name, source);
      if (hit) {
        stats.hits++;
        return hit;
      }
    } catch {
      slot = null;
    }
    stats.misses++;
    const result = await transpile(source, options);
    if (slot) store(slot.name, source, result).catch(() => {});
    return result;
  };
  cached.stats = stats;
  return cached;
}
