// `compileCache` (vite-transpile-cache.js): a `vite build` in a fresh process reuses what an earlier one compiled, with byte-identical
// output, and compiles again what an edit touched: a component, a base class, a file a type is read from.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const base = mkdtempSync(join(tmpdir(), 'stencilrs-compilecache-'));
after(() => rmSync(base, { recursive: true, force: true }));

const component = (tag, name, label) => `import { Component, Prop, h } from '@stencil/core';
import { Base } from './base';
import type { Size } from './types';

@Component({ tag: '${tag}', encapsulation: { type: 'shadow' } })
export class ${name} extends Base {
  @Prop() size: Size;
  render() {
    return <div>${label} {this.size} {this.tone}</div>;
  }
}
`;
const baseClass = (tone) => `import { Prop } from '@stencil/core';
export class Base {
  @Prop() tone: string = '${tone}';
}
`;

// A project with its own node_modules (a link to @stencil), so the cache lands there.
const makeProject = (name) => {
  const dir = join(base, name);
  mkdirSync(join(dir, 'node_modules'), { recursive: true });
  symlinkSync(join(root, 'node_modules', '@stencil'), join(dir, 'node_modules', '@stencil'), 'dir');
  mkdirSync(join(dir, 'node_modules', '@popcorn245'));
  symlinkSync(root, join(dir, 'node_modules', '@popcorn245', 'stencilrs'), 'dir');
  mkdirSync(join(dir, 'src'));
  const write = (file, text) => writeFileSync(join(dir, 'src', file), text);
  write('base.ts', baseClass('calm'));
  write('types.ts', 'export type Size = string;\n');
  write('a.tsx', component('cc-a', 'A', 'first'));
  write('b.tsx', component('cc-b', 'B', 'second'));
  write('index.ts', "export * from './a';\nexport * from './b';\n");
  return dir;
};

const script = join(base, 'build.mjs');
writeFileSync(
  script,
  `import { build } from ${JSON.stringify(pathToFileURL(join(root, 'node_modules/vite/dist/node/index.js')).href)};
import stencilrs from ${JSON.stringify(pathToFileURL(join(root, 'vite.js')).href)};
const { outDir, ...options } = JSON.parse(process.argv[2]);
await build({
  root: process.cwd(), configFile: false, logLevel: 'info',
  plugins: [stencilrs({ verbose: true, ...options })],
  build: { outDir, emptyOutDir: true, minify: false, sourcemap: true, lib: { entry: 'src/index.ts', formats: ['es'], fileName: 'out' }, rollupOptions: { external: [] } },
});
`,
);

const filesOf = (dir, at = dir) =>
  readdirSync(at, { withFileTypes: true }).flatMap((e) => {
    const path = join(at, e.name);
    return e.isDirectory() ? filesOf(dir, path) : [[relative(dir, path), readFileSync(path, 'utf8')]];
  });

/** A build in a fresh process: the output files, and what the cache said. */
const build = (dir, options = {}) => {
  const outDir = join(dir, 'dist');
  const r = spawnSync(process.execPath, [script, JSON.stringify({ outDir, ...options })], { cwd: dir, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr + r.stdout);
  const m = /compile cache: (\d+) hit\(s\), (\d+) miss\(es\)/.exec(r.stdout + r.stderr);
  return { files: Object.fromEntries(filesOf(outDir).sort()), hits: m ? +m[1] : null, misses: m ? +m[2] : null };
};
const code = (out) => Object.entries(out.files).filter(([f]) => f.endsWith('.mjs')).map(([, t]) => t).join('\n');
/** Write `text` and give the file a later mtime, whatever the file system's resolution. */
const edit = (dir, file, text) => {
  const path = join(dir, 'src', file);
  writeFileSync(path, text);
  const later = new Date(Date.now() - 1000);
  utimesSync(path, later, later);
};
const cacheFile = (dir) => join(dir, 'node_modules/.cache/stencilrs/transform/index.json');

for (const runtime of ['stencil', 'stencilrs']) {
  test(`compile cache (${runtime} runtime): a fresh process reuses every result, byte for byte; an edit compiles what it touched`, () => {
    const dir = makeProject(runtime);
    const options = runtime === 'stencilrs' ? { runtime } : {};
    const plain = build(dir, { ...options, compileCache: false });
    assert.equal(plain.hits, null);
    assert.ok(!existsSync(cacheFile(dir)), 'compileCache: false writes nothing');

    assert.match(code(plain), /first/, JSON.stringify(Object.keys(plain.files)));

    const cold = build(dir, options);
    assert.equal(cold.hits, 0);
    assert.ok(cold.misses >= 2);
    const warm = build(dir, options);
    assert.equal(warm.misses, 0, 'nothing is compiled again');
    assert.ok(warm.hits >= 2);
    assert.deepEqual(cold.files, plain.files);
    assert.deepEqual(warm.files, plain.files);

    // Each edit: not everything from the cache, the change is in the output, and it is what an uncached build gives.
    const after = (marker) => {
      const next = build(dir, options);
      assert.ok(next.misses > 0, 'compiled again');
      assert.match(code(next), marker);
      assert.deepEqual(next.files, build(dir, { ...options, compileCache: false }).files);
      return next;
    };
    edit(dir, 'a.tsx', component('cc-a', 'A', 'edited'));
    assert.ok(after(/edited/).hits > 0, 'the other component is reused');
    edit(dir, 'base.ts', baseClass('loud'));
    after(/loud/);
    edit(dir, 'types.ts', 'export type Size = number;\n');
    const before = build(dir, { ...options, compileCache: false });
    const typed = build(dir, options);
    assert.deepEqual(typed.files, before.files);
    assert.notDeepEqual(typed.files, warm.files);
    assert.equal(build(dir, options).misses, 0);

    // A file that appears and shadows the base class (`./base` tries `.tsx` before `.ts`).
    edit(dir, 'base.tsx', baseClass('shadowed'));
    const shadowed = build(dir, options);
    assert.ok(shadowed.misses > 0);
    assert.deepEqual(shadowed.files, build(dir, { ...options, compileCache: false }).files);
  });
}

test('compile cache: a damaged cache file is ignored', () => {
  const dir = makeProject('damaged');
  const cold = build(dir);
  writeFileSync(cacheFile(dir), '{ not json');
  const again = build(dir);
  assert.equal(again.hits, 0);
  assert.deepEqual(again.files, cold.files);
  assert.ok(statSync(cacheFile(dir)).size > 100, 'written anew');
});
