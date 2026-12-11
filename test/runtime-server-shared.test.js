// A 'dom' and a 'string' renderer in one process share one happy-dom window: the string renderer's fallback renders the
// same page as the dom renderer, whichever was created first. A child process, because the DOM renderer installs globals.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));

for (const order of ['dom-first', 'string-first']) {
  test(`createRenderer: the string renderer's fallback renders with a dom renderer in the process (${order})`, () => {
    const out = JSON.parse(execFileSync(process.execPath, ['test/shared-window-child.mjs', order], { cwd: root, maxBuffer: 1 << 26 }));
    assert.equal(out.fallbacks, 1, 'the page fell back');
    assert.match(out.dom, /<p[^>]*>async<\/p>/, 'sanity: the dom renderer rendered it');
    assert.equal(out.str, out.dom);
    assert.equal(out.strAgain, out.dom);
    assert.equal(out.domAgain, out.dom);
  });
}
