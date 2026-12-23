// `vite build --watch`: a rebuild calls every hook for every module again. What the plugin does then is about what was edited: a compile is reused while its
// source and the files it read are unchanged, also with `runtime: 'stencilrs'`, `lazy` and `dts`, and the output is what a build from nothing writes.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { build, createLogger } from 'vite';

import stencilrs from '../vite.js';

const repo = fileURLToPath(new URL('..', import.meta.url));
const tmp = mkdtempSync(join(tmpdir(), 'stencilrs-watch-'));
after(() => rmSync(tmp, { recursive: true, force: true }));

const COUNT = 6;
const component = (i, extra = '') => `import { Component, Prop, h } from '@stencil/core';
import { Sized } from '../base';
import { label } from '../label';
import { Row } from '../types';
@Component({ tag: 'x-c${i}' })
export class C${i} extends Sized {
  @Prop() row?: Row;
  ${extra}
  render() { return <div class="c${i}">{label(this.size)}${i ? `<x-c${i - 1}></x-c${i - 1}>` : ''}</div>; }
}
`;
const base = (extra = '') => `import { Prop } from '@stencil/core';\nexport class Sized {\n  @Prop() size: string = 'a';\n${extra}}\n`;

/** A project of its own; `write` changes a file of it. */
const makeProject = (name) => {
  const root = join(tmp, name);
  const write = (file, text) => {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
  };
  write('tsconfig.json', JSON.stringify({ compilerOptions: { jsx: 'react', jsxFactory: 'h', experimentalDecorators: true } }));
  write('src/base.ts', base());
  write('src/label.tsx', `import { h } from '@stencil/core';\nexport const label = (s: string) => <b>{s}</b>;\n`);
  write('src/types.ts', `export interface Row { id: string }\n`);
  for (let i = 0; i < COUNT; i++) write(`src/c/c${i}.tsx`, component(i));
  write('src/index.ts', Array.from({ length: COUNT }, (_, i) => `export * from './c/c${i}';\n`).join(''));
  mkdirSync(join(root, 'node_modules/@popcorn245'), { recursive: true });
  symlinkSync(join(repo, 'node_modules/@stencil'), join(root, 'node_modules/@stencil'), 'dir');
  symlinkSync(repo, join(root, 'node_modules/@popcorn245/stencilrs'), 'dir');
  return { root, write };
};

const filesOf = (dir) => Object.fromEntries(readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => join(e.parentPath, e.name)).sort().map((f) => [relative(dir, f), readFileSync(f, 'utf8')]));

const config = (root, options, outDir, log, build = {}) => {
  const customLogger = createLogger('silent');
  customLogger.info = (m) => void log?.push(m);
  return { root, configFile: false, customLogger, plugins: [stencilrs({ ...options, verbose: true })], build: { minify: false, outDir: join(root, outDir), emptyOutDir: true, lib: { entry: join(root, 'src/index.ts'), formats: ['es'], fileName: 'out' }, ...build } };
};

/** Runs `steps` (each edits files) under one watcher; `check(step, log)` after each rebuild. The output each leaves equals a cold build's. */
async function watchSteps(project, options, steps) {
  const { root } = project;
  const log = [];
  const watcher = await build(config(root, options, 'dist', log, { watch: {} }));
  const ended = [];
  let wake = () => {};
  watcher.on('event', (e) => {
    if (e.code === 'BUNDLE_END') e.result?.close?.();
    if (e.code !== 'END' && e.code !== 'ERROR') return;
    ended.push(e);
    wake();
  });
  const next = async (ms) => {
    const late = ms && setTimeout(() => wake(), ms);
    if (!ended.length) await new Promise((r) => (wake = r));
    clearTimeout(late);
    return ended.shift();
  };
  try {
    const first = await next();
    if (first.code === 'ERROR') throw first.error;
    for (const { edit, check } of steps) {
      await new Promise((r) => setTimeout(r, 100)); // the watcher has settled, and the new mtime differs
      log.length = ended.length = 0;
      edit();
      // The watcher may see one edit as two (a file truncated, then written; two files): the last rebuild is the one that counts, and `log` has them all.
      for (let e = await next(); ; ) {
        try {
          if (e.code === 'ERROR') throw e.error;
          check(log.join('\n'));
          const watched = filesOf(join(root, 'dist'));
          await build(config(root, options, 'cold', null));
          assert.deepEqual(watched, filesOf(join(root, 'cold')), 'the rebuild wrote what a build from nothing writes');
          break;
        } catch (error) {
          e = await next(1000);
          if (!e) throw error;
        }
      }
    }
  } finally {
    await watcher.close();
  }
}

for (const [name, options] of [
  ['default', {}],
  ['resolve-off', { resolveImports: false }],
  ['stencilrs', { runtime: 'stencilrs' }],
  ['stencilrs-lazy', { runtime: 'stencilrs', lazy: true }],
  ['default-lazy', { lazy: true }],
]) {
  test(`watch, ${name}: a rebuild compiles the edited component; a base class's edit reaches the components that extend it`, { timeout: 120_000 }, async () => {
    const project = makeProject(name);
    await watchSteps(project, options, [
      {
        edit: () => project.write('src/c/c2.tsx', component(2, '@Prop() added: number = 1;')),
        check: (log) => assert.match(log, new RegExp(`compiled 1 component file\\(s\\), reused ${COUNT - 1};`)),
      },
      // A helper with JSX, compiled too with `runtime: 'stencilrs'`: no component is.
      {
        edit: () => project.write('src/label.tsx', `import { h } from '@stencil/core';\nexport const label = (s: string) => <i>{s}</i>;\n`),
        check: (log) => assert.match(log, new RegExp(`compiled 0 component file\\(s\\), reused ${COUNT};`)),
      },
      // The members of a base class are in the metadata of what extends it.
      {
        edit: () => project.write('src/base.ts', base('  @Prop() inherited: number = 1;\n')),
        check: (log) => {
          assert.match(log, new RegExp(`compiled ${COUNT} component file\\(s\\), reused 0;`));
          const out = Object.values(filesOf(join(project.root, 'dist'))).join('\n');
          assert.ok(out.includes('inherited'));
        },
      },
    ]);
  });
}

test('watch, dts: a rebuild analyses the edited component, and a type file\'s or base class\'s users', { timeout: 120_000 }, async () => {
  const project = makeProject('dts');
  const types = () => readFileSync(join(project.root, 'dist/components.d.ts'), 'utf8');
  const analysed = (log) => Number(/components\.d\.ts: analysed (\d+) of 6/.exec(log)?.[1]);
  await watchSteps(project, { dts: true }, [
    {
      edit: () => project.write('src/c/c2.tsx', component(2, '@Prop() added: number = 1;')),
      check: (log) => {
        assert.equal(analysed(log), 1);
        assert.match(types(), /"added"\?: number/);
      },
    },
    {
      edit: () => project.write('src/label.tsx', `import { h } from '@stencil/core';\nexport const label = (s: string) => <i>{s}</i>;\n`),
      check: (log) => assert.equal(analysed(log), 0),
    },
    {
      edit: () => project.write('src/base.ts', base('  @Prop() inherited: number = 1;\n')),
      check: (log) => {
        assert.equal(analysed(log), COUNT);
        assert.equal(types().match(/"inherited"\?: number/g).length % COUNT, 0);
      },
    },
    // No longer part of the project.
    {
      edit: () => {
        project.write('src/index.ts', Array.from({ length: COUNT - 1 }, (_, i) => `export * from './c/c${i}';\n`).join(''));
        rmSync(join(project.root, `src/c/c${COUNT - 1}.tsx`));
      },
      check: () => assert.doesNotMatch(types(), /x-c5/),
    },
  ]);
});
