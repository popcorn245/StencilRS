// A stylesheet lightningcss rejects: the error names the file and line:column, as @stencil/unplugin (rc.20+) does.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';

import { createCssPipeline } from '../vite-css.js';

const dir = mkdtempSync(join(tmpdir(), 'stencilrs-csserr-'));
after(() => rmSync(dir, { recursive: true, force: true }));
mkdirSync(join(dir, 'src'));

test('lightningcss error: file:line:col, for shadow and scoped stylesheets', async () => {
  const file = join(dir, 'src', 'broken');
  writeFileSync(`${file}.css`, ':host {\n  color: red;\n}\n.a { color: red; }}\n');
  const load = createCssPipeline({ cache: 'memory' });
  load.setRoot(dir);
  try {
    for (const enc of ['shadow', 'scoped']) {
      await assert.rejects(
        load(`\0stencil-css:${file}?tag=cmp-broken&encapsulation=${enc}&__ext=css`, false),
        (err) => {
          assert.match(err.message, new RegExp(`^${file.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')}\\.css:5:1: Unexpected end of input$`), err.message);
          return true;
        },
      );
    }
  } finally {
    await load.dispose?.();
  }
});
