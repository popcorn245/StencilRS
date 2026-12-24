// examples/ionic's global stylesheet cache: its entries name files relative to the project, so a CI cache restored to another checkout path hits.
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';

import { cachedCompiler } from '../examples/ionic/scripts/global-css-cache.mjs';

const base = mkdtempSync(join(tmpdir(), 'stencilrs-globalcss-'));
after(() => rmSync(base, { recursive: true, force: true }));

const compilerAt = (root, compiled) =>
  cachedCompiler({
    root,
    dir: join(root, 'cache'),
    salt: () => 'sass 1',
    compile: async (file) => {
      compiled.push(file);
      const dep = join(root, 'src', '_vars.scss');
      return { css: readFileSync(dep, 'utf8') + readFileSync(file, 'utf8'), deps: [file, dep] };
    },
  });

test('ionic global css cache: a copied checkout hits, a changed dependency recompiles, and no entry holds an absolute path', async () => {
  const first = join(base, 'first');
  mkdirSync(join(first, 'src'), { recursive: true });
  writeFileSync(join(first, 'src', '_vars.scss'), 'a');
  writeFileSync(join(first, 'src', 'core.scss'), 'b');
  const compiled = [];
  assert.equal(await compilerAt(first, compiled)(join(first, 'src', 'core.scss')), 'ab');
  for (const f of readdirSync(join(first, 'cache'))) assert.ok(!readFileSync(join(first, 'cache', f), 'utf8').includes(base), f);

  const moved = join(base, 'moved', 'second');
  cpSync(first, moved, { recursive: true });
  rmSync(first, { recursive: true });
  assert.equal(await compilerAt(moved, compiled)(join(moved, 'src', 'core.scss')), 'ab');
  assert.equal(compiled.length, 1, 'the copy hits');

  writeFileSync(join(moved, 'src', '_vars.scss'), 'c');
  assert.equal(await compilerAt(moved, compiled)(join(moved, 'src', 'core.scss')), 'cb');
  assert.equal(compiled.length, 2);
});
