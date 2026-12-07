import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';

import { buildId, transpileAsync } from '../index.js';
import { createTransformCache } from '../vite-cache.js';

const tmp = mkdtempSync(join(tmpdir(), 'rs-tcache-'));
after(() => rmSync(tmp, { recursive: true, force: true }));

const BASE = `export interface Opts { a: string }\n`;
const CMP = `import { Component, Prop, h } from '@stencil/core';\nimport { Opts } from './types';\n@Component({ tag: 'x-cmp' })\nexport class XCmp { @Prop() o!: Opts; render() { return <div>{this.o.a}</div>; } }\n`;
const project = (name) => {
  const root = join(tmp, name);
  mkdirSync(join(root, 'src'), { recursive: true });
  writeFileSync(join(root, 'src/types.ts'), BASE);
  writeFileSync(join(root, 'src/x.tsx'), CMP);
  return root;
};
const optsOf = (root) => ({ file: join(root, 'src/x.tsx'), resolveImports: true, componentExport: 'stencilrs' });
const make = (root, dir, calls) => createTransformCache({ dir, root, buildId, transpile: (s, o) => (calls.n++, transpileAsync(s, o)) });
const settle = () => new Promise((r) => setTimeout(r, 150));

test('a warm hit is identical to the compile; a changed dependency, source or option misses', async () => {
  const root = project('a');
  const dir = join(tmp, 'cache-a');
  const calls = { n: 0 };
  const first = make(root, dir, calls);
  const plain = await transpileAsync(CMP, optsOf(root));
  const cold = await first(CMP, optsOf(root));
  assert.deepEqual(cold, plain);
  await settle();
  assert.equal(readdirSync(dir).length, 1);

  const second = make(root, dir, calls);
  const warm = await second(CMP, optsOf(root));
  assert.equal(calls.n, 1, 'the second process did not compile');
  assert.deepEqual(warm, plain);
  assert.ok(warm.deps.length > 0);

  // mtimes alone change nothing (a fresh checkout)
  const later = new Date(Date.now() + 60_000);
  utimesSync(join(root, 'src/types.ts'), later, later);
  const touched = make(root, dir, calls);
  const hit = await touched(CMP, optsOf(root));
  assert.deepEqual({ ...hit, deps: hit.deps.map(([p]) => p) }, { ...plain, deps: plain.deps.map(([p]) => p) });
  assert.equal(hit.deps.find(([p]) => p.endsWith('types.ts'))[1], (await transpileAsync(CMP, optsOf(root))).deps.find(([p]) => p.endsWith('types.ts'))[1], 'stamps are the current ones');
  assert.equal(calls.n, 1);
  assert.equal(touched.stats.hits, 1);

  // another option: another entry
  await make(root, dir, calls)(CMP, { ...optsOf(root), resolveImports: false });
  assert.equal(calls.n, 2);

  // a changed dependency
  writeFileSync(join(root, 'src/types.ts'), `export interface Opts { a: string; b: number }\n`);
  const changed = make(root, dir, calls);
  const fresh = await changed(CMP, optsOf(root));
  assert.equal(changed.stats.misses, 1);
  assert.deepEqual(fresh, await transpileAsync(CMP, optsOf(root)));

  // a changed source
  const edited = CMP.replace('x-cmp', 'y-cmp');
  const src = make(root, dir, calls);
  assert.equal((await src(edited, optsOf(root))).components[0].tagName, 'y-cmp');
  assert.equal(src.stats.misses, 1);
});

test('a moved root still hits, with the new root in the result', async () => {
  const rootA = project('m1');
  const dir = join(tmp, 'cache-m');
  const calls = { n: 0 };
  await make(rootA, dir, calls)(CMP, optsOf(rootA));
  await settle();
  const rootB = join(tmp, 'm2');
  cpSync(rootA, rootB, { recursive: true });
  const moved = make(rootB, dir, calls);
  const hit = await moved(CMP, optsOf(rootB));
  assert.equal(calls.n, 1);
  assert.deepEqual(hit, await transpileAsync(CMP, optsOf(rootB)));
  assert.ok(!JSON.stringify(hit).includes('m1/'));
});

test('a corrupt entry is a miss', async () => {
  const root = project('c');
  const dir = join(tmp, 'cache-c');
  const calls = { n: 0 };
  await make(root, dir, calls)(CMP, optsOf(root));
  await settle();
  for (const f of readdirSync(dir)) writeFileSync(join(dir, f), '{not json');
  const again = make(root, dir, calls);
  assert.deepEqual(await again(CMP, optsOf(root)), await transpileAsync(CMP, optsOf(root)));
  assert.equal(again.stats.misses, 1);
});
