// `docs`, `types`, `include` and `exclude` in the dev server: no page and no hot update waits for the whole project, and only what they need is done.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { createServer } from 'vite';

import stencilrs from '../vite.js';
import { createProject } from '../vite-project.js';

const here = dirname(fileURLToPath(import.meta.url));
const base = join(here, '.project-dev-tmp');
mkdirSync(base, { recursive: true });
const root = realpathSync(mkdtempSync(join(base, 'p-')));
const cwd = process.cwd();
const card = join(root, 'src/card.tsx');
const dts = join(root, 'src/components.d.ts');
const component = (tag, body, member = '') => `import { Component, Prop, h } from '@stencil/core';\n/** ${tag} */\n@Component({ tag: '${tag}' })\nexport class ${tag.replace('-', '_')} { @Prop() a: string; ${member} render() { return <p>${body}</p>; } }\n`;
before(() => {
  mkdirSync(join(root, 'src'));
  writeFileSync(card, component('pd-card', 'one'));
  writeFileSync(join(root, 'src/list.tsx'), component('pd-list', 'list'));
  process.chdir(root); // the scan is of the working directory, as unplugin's
});
after(() => {
  process.chdir(cwd);
  rmSync(base, { recursive: true, force: true });
});
const until = async (cond) => {
  for (const end = Date.now() + 10_000; !cond() && Date.now() < end; ) await new Promise((r) => setTimeout(r, 20));
  assert.ok(cond(), String(cond));
};

test('components.d.ts is generated again when an interface changed, not for every edit', async () => {
  const project = createProject({ stencil: { types: true }, root, resolveImports: true });
  await project.start();
  assert.match(readFileSync(dts, 'utf8'), /pd-card[^]*pd-list/);
  rmSync(dts);
  writeFileSync(card, component('pd-card', 'two'));
  await project.changed(card);
  assert.equal(existsSync(dts), false, 'only what it renders changed');
  writeFileSync(card, component('pd-card', 'two', '@Prop() added: number;'));
  await project.changed(card);
  assert.match(readFileSync(dts, 'utf8'), /"added"\?: number/);
  writeFileSync(card, component('pd-renamed', 'two'));
  await project.changed(card);
  assert.doesNotMatch(readFileSync(dts, 'utf8'), /pd-card/);
  writeFileSync(card, component('pd-card', 'one'));
});

test('include and exclude alone compile nothing up front', async () => {
  const project = createProject({ stencil: { exclude: ['nothing/**'] }, root, resolveImports: true });
  await project.start();
  assert.deepEqual([project.counts.stencilrs, project.unsupported], [0, null]);
});

test('a component compiled before the scan is done is not read twice, one outside the project is added', async () => {
  const project = createProject({ stencil: { docs: true }, root, resolveImports: true });
  assert.equal(await project.canWait(), true);
  await project.note(card, readFileSync(card, 'utf8'));
  await project.note(join(base, 'outside.tsx'), component('pd-outside', 'x'));
  assert.equal(project.counts.stencilrs, 0);
  await project.start({ beside: true });
  assert.deepEqual(project.docsComponents().map((c) => c.tag).sort(), ['pd-card', 'pd-list', 'pd-outside']);
  assert.equal(project.counts.stencilrs, 3);
});

test('the dev server answers before it scans the project; the docs module waits for the scan', async () => {
  rmSync(dts, { force: true });
  mkdirSync(join(root, 'node_modules'), { recursive: true });
  symlinkSync(join(here, '../node_modules/@stencil'), join(root, 'node_modules/@stencil'));
  const start = async () => {
    const server = await createServer({ root, configFile: false, logLevel: 'silent', plugins: stencilrs({ docs: true, types: true, deferWatch: { cap: 1500 } }), server: { port: 0 }, optimizeDeps: { noDiscovery: true, include: [] } });
    await server.listen();
    return server;
  };
  let server = await start();
  try {
    assert.match((await server.transformRequest('/src/card.tsx')).code, /pd-card/);
    assert.equal(existsSync(dts), false, 'the component is served, the project is not scanned yet');
    await until(() => existsSync(dts));
  } finally {
    await server.close();
  }
  server = await start();
  try {
    const { code } = await server.transformRequest('\0stencil-docs:');
    assert.match(code, /pd-card[^]*pd-list/);
  } finally {
    await server.close();
  }
});

test('a page still loading at the cap keeps the project scan waiting until its requests stop', async () => {
  rmSync(dts, { force: true });
  const server = await createServer({ root, configFile: false, logLevel: 'silent', plugins: stencilrs({ types: true, deferWatch: { idle: 400, cap: 300 } }), server: { port: 0, host: '127.0.0.1' }, optimizeDeps: { noDiscovery: true, include: [] } });
  await server.listen();
  try {
    for (let i = 0; i < 25; i++) {
      await (await fetch(`${server.resolvedUrls.local[0]}src/card.tsx?n=${i}`)).text();
      await new Promise((r) => setTimeout(r, 50));
    }
    assert.equal(existsSync(dts), false, 'more than a second of requests, and no scan beside them');
    await until(() => existsSync(dts));
  } finally {
    await server.close();
  }
});
