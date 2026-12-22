// What the plugin adds to the key of Vitest's on-disk module cache (`configureVitest`): whatever a module's compiled output depends on besides
// its own source. Anything left out is a test run on last week's component.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';

import stencilrs from '../vite.js';

const root = mkdtempSync(join(tmpdir(), 'rs-vitest-key-'));
after(() => rmSync(root, { recursive: true, force: true }));
const write = (name, text) => (writeFileSync(join(root, name), text), join(root, name).replaceAll('\\', '/'));

const keyOf = (options, id, sourceCode) => {
  let generate;
  const plugin = [stencilrs(options)].flat(Infinity).find((p) => p.configureVitest);
  plugin.configureVitest({ defineCacheKeyGenerator: (fn) => (generate = fn) });
  return generate({ id, sourceCode });
};

const cmp = (body, imports = '') => `import { Component, Prop, h } from '@stencil/core';\n${imports}@Component({ tag: 'k-cmp' })\nexport class KCmp${body}\n`;

test('the options are part of the key', () => {
  const src = 'export const a = 1;\n';
  const id = write('a.ts', src);
  assert.equal(keyOf({}, id, src), keyOf({}, id, src));
  assert.notEqual(keyOf({}, id, src), keyOf({ runtime: 'stencilrs' }, id, src));
  assert.notEqual(keyOf({}, id, src), keyOf({ signals: true }, id, src));
  assert.notEqual(keyOf({ css: { transform: (c) => c } }, id, src), keyOf({ css: { transform: () => '' } }, id, src));
});

test("a component's key follows the types it reads from other files", () => {
  const src = cmp(` { @Prop() size: Size; render() { return <p>{this.size}</p>; } }`, `import type { Size } from './size';\n`);
  const id = write('k-cmp.tsx', src);
  for (const options of [{}, { runtime: 'stencilrs' }]) {
    write('size.ts', 'export type Size = string;\n');
    const before = keyOf(options, id, src);
    assert.equal(before, keyOf(options, id, src));
    write('size.ts', 'export type Size = number; // now a number\n');
    assert.notEqual(before, keyOf(options, id, src));
  }
});

test('a component with a base class, and the base class itself, are not cached', () => {
  const base = write('base.ts', `import { Prop } from '@stencil/core';\nexport class Base { @Prop() a = 1; }\n`);
  const src = cmp(` extends Base { render() { return <p>{this.a}</p>; } }`, `import { Base } from './base';\n`);
  assert.equal(keyOf({}, write('d-cmp.tsx', src), src), false);
  assert.equal(keyOf({}, `\0stencilrs-base:${base}`, ''), false);
});
