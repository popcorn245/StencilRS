// The SSR window must never run scripts that appear in the markup it renders (GHSA-834v-8h66-3h79 hardening).
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createRenderer } from '../runtime-server.js';
import { compileFixtures } from './runtime-ssr-fixture.mjs';

test('server: an inline <script> in the SSR window does not run', async () => {
  const render = await createRenderer(compileFixtures(), { lazyDefine: null });
  delete globalThis.__rsScriptRan;
  const html = await render('<ssr-badge count="1"></ssr-badge><script>globalThis.__rsScriptRan = true;</script>');
  assert.equal(globalThis.__rsScriptRan, undefined, 'inline script was evaluated');
  assert.match(html, /<ssr-badge /);
});
