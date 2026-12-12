// The stylesheet disk cache (vite-css.js) as one file per cache, not one file per entry: `<dir>/index.json`, read once when the
// first entry is asked for and written once when the process is done with it. A build of N stylesheets costs one read (warm) or one
// write (cold), where a file per entry cost N opens, reads, writes and renames, each several times dearer on Windows than on Linux.
// Entries are plain JSON values under string keys; a key names everything its value is a function of, so a stale entry is never
// wrong, only unused. Another process may write the file meanwhile: a flush merges what is on disk, and the rename is atomic, so a
// reader sees a whole file; the worst case is an entry lost to the other writer, which its next build computes again.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const VERSION = 1;
const MAX_ENTRIES = 20_000; // the oldest go first; a project has a few hundred stylesheets

const readIndex = (file) => {
  try {
    const data = JSON.parse(readFileSync(file, 'utf8'));
    return data?.v === VERSION && data.entries && typeof data.entries === 'object' ? new Map(Object.entries(data.entries)) : new Map();
  } catch {
    return new Map();
  }
};

/** @param {string} dir the cache folder; nothing is created in it until an entry is `set` and flushed */
export function createStore(dir) {
  const file = join(dir, 'index.json');
  let entries = null;
  let added = new Map();
  let hooked = false;
  const all = () => (entries ??= readIndex(file));
  const store = {
    get(key) {
      return added.get(key) ?? all().get(key);
    },
    set(key, value) {
      added.set(key, value);
      // A dev server or a script that never says it is done: the entries are written when the process exits.
      if (!hooked) {
        hooked = true;
        process.on('exit', store.flush);
      }
    },
    /** Does the cache hold anything on disk (cheap: no parse)? */
    get populated() {
      return entries ? entries.size > 0 : existsSync(file);
    },
    /** Write what was added since the last flush (merged with what is on disk now). Never throws. */
    flush() {
      if (!added.size) return;
      try {
        const merged = existsSync(file) ? readIndex(file) : new Map();
        for (const [k, v] of added) {
          merged.delete(k); // re-added: newest last
          merged.set(k, v);
        }
        for (const k of merged.keys()) {
          if (merged.size <= MAX_ENTRIES) break;
          merged.delete(k);
        }
        mkdirSync(dir, { recursive: true });
        const tmp = `${file}.${process.pid}.tmp`;
        writeFileSync(tmp, JSON.stringify({ v: VERSION, entries: Object.fromEntries(merged) }));
        renameSync(tmp, file);
        entries = merged;
        added = new Map();
      } catch {}
    },
  };
  return store;
}
