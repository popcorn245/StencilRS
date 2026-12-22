// A write to a TC39 signal, and the end of a binding, cost what changed, not every signal the page watches (signals.js `watching`): a shared
// `Signal.subtle.Watcher` filters all it watches to find what is pending and walks all of it to unwatch one, so clearing a list of
// n rows with a signal each cost n². Counted here as the array elements the polyfill visits.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';

const dir = mkdtempSync(join(tmpdir(), 'rs-watch-'));
writeFileSync(join(dir, 'core.mjs'), 'export const Build = { isBrowser: true };\nexport const forceUpdate = (inst) => inst.update();\n');
writeFileSync(
  join(dir, 'signals.mjs'),
  readFileSync(new URL('../signals.js', import.meta.url), 'utf8').replace("'@stencil/core'", "'./core.mjs'").replace("'signal-polyfill'", JSON.stringify(pathToFileURL(createRequire(import.meta.url).resolve('signal-polyfill')).href)),
);
const { signal, track } = await import(pathToFileURL(join(dir, 'signals.mjs')).href);
const parts = globalThis.__RS_SIGNALS__;
const tick = () => new Promise((r) => setTimeout(r, 0));

/** Array elements visited by `filter` and `includes` while `fn` runs. */
const visits = async (fn) => {
  const { filter, includes } = Array.prototype;
  let n = 0;
  Array.prototype.filter = function (...a) { n += this.length; return filter.apply(this, a); };
  Array.prototype.includes = function (...a) { n += this.length; return includes.apply(this, a); };
  try {
    await fn();
  } finally {
    Object.assign(Array.prototype, { filter, includes });
  }
  return n;
};

test('one write among many bound signals, and ending every binding, visit what changed', async () => {
  const N = 500;
  const seen = [];
  const sigs = Array.from({ length: N }, (_, i) => signal(i));
  const stops = sigs.map((s, i) => parts.watch(s, (v) => (seen[i] = v)));
  const write = await visits(async () => {
    sigs[7].set('x');
    sigs[7].set('y');
    await tick();
  });
  assert.equal(seen[7], 'y');
  assert.ok(write <= 8, `one write visited ${write} of ${N}`);
  const stop = await visits(() => stops.forEach((f) => f()));
  assert.ok(stop <= 4 * N, `ending ${N} bindings visited ${stop}`);
  for (const s of sigs) s.set('late');
  await tick();
  assert.ok(!seen.includes('late'), 'no binding left');
});

test('signals written together are delivered in the order they were bound, and a failing one stops none', async () => {
  const log = [];
  const [a, b, c] = [signal(0), signal(0), signal(0)];
  parts.watch(a, (v) => v && log.push('a'));
  parts.watch(b, (v) => { if (v) { log.push('b'); throw new Error('b'); } });
  parts.watch(c, (v) => v && log.push('c'));
  const { error } = console;
  const errors = [];
  console.error = (e) => errors.push(e.message);
  c.set(1);
  b.set(1);
  a.set(1);
  await tick();
  console.error = error;
  assert.deepEqual(log, ['a', 'b', 'c']);
  assert.deepEqual(errors, ['b']);
});

test('a signal written while the change is being delivered, or after a render read it, is not lost', async () => {
  const src = signal(0);
  const echo = signal(0);
  const seen = [];
  parts.watch(echo, (v) => seen.push(v));
  parts.watch(src, (v) => v && echo.set(v * 10));
  src.set(1);
  await tick();
  src.set(2);
  await tick();
  assert.deepEqual(seen, [0, 10, 20]);

  // A component whose update writes a signal its own render read (as a componentDidRender would).
  const s = signal(0);
  class Cmp {
    out = [];
    render() { return s.get(); }
    update() {
      this.out.push(this.render());
      if (s.get() === 1) s.set(2);
    }
  }
  track(Cmp.prototype);
  const el = new Cmp();
  el.update();
  s.set(1);
  await tick();
  s.set(5);
  await tick();
  assert.deepEqual(el.out, [0, 1, 2, 5]);
  el.disconnectedCallback();
  s.set(6);
  await tick();
  assert.deepEqual(el.out, [0, 1, 2, 5], 'not while disconnected');
  el.connectedCallback();
  assert.equal(el.out.at(-1), 6);
});
