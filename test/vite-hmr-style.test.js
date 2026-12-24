// A stylesheet-only edit swaps the style in place (`stencil:hmr-style`): the counter keeps its state and the component
// module is not requested again. A component (TSX) edit still re-imports it. Chromium against the dev server.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { createServer } from 'vite';

import stencilrs from '../vite.js';
import { chromium, skipReason } from './browser-engine.mjs';

const here = dirname(fileURLToPath(import.meta.url));
// Inside the repo: the fixture resolves @stencil/core and the package's own runtime from here.
const base = join(here, '.hmr-style-tmp');
mkdirSync(base, { recursive: true });
const tmp = realpathSync(mkdtempSync(join(base, 'p-')));
after(() => rmSync(base, { recursive: true, force: true }));

const component = (tag, encapsulation, label = '') => `import { Component, h, State } from '@stencil/core';
@Component({ tag: '${tag}', styleUrl: '${tag}.css', encapsulation: ${encapsulation} })
export class C {
  @State() count = 0;
  render() {
    return <button onClick={() => this.count++}>${label}<output>{this.count}</output></button>;
  }
}
`;

const cases = [
  {
    name: 'stencil runtime, shadow',
    runtime: 'stencil',
    tag: 'hs-shadow',
    enc: "{ type: 'shadow' }",
  },
  {
    name: 'stencil runtime, scoped',
    runtime: 'stencil',
    tag: 'hs-scoped',
    enc: "{ type: 'scoped' }",
  },
  {
    name: 'stencilrs runtime, shadow',
    runtime: 'stencilrs',
    tag: 'hs-rs-shadow',
    enc: "{ type: 'shadow' }",
  },
];

for (const c of cases) {
  test(`stylesheet edit keeps state and does not re-request the component: ${c.name}`, { skip: skipReason || !chromium ? 'no chromium' : false }, async () => {
    const root = join(tmp, c.tag);
    mkdirSync(root);
    const css = join(root, `${c.tag}.css`);
    const tsx = join(root, `${c.tag}.tsx`);
    const color = (n) => `button { color: rgb(${n}, 0, 0); } ${c.tag} button { color: rgb(${n}, 0, 0); }`;
    writeFileSync(css, color(10));
    writeFileSync(tsx, component(c.tag, c.enc));
    writeFileSync(join(root, 'index.html'), `<!doctype html><title>t</title><${c.tag}></${c.tag}><script type="module" src="/${c.tag}.tsx"></script>`);
    const server = await createServer({ root, experimental: { bundledDev: false }, configFile: false, logLevel: 'silent', plugins: stencilrs({ runtime: c.runtime, deferWatch: false }), server: { port: 0, host: '127.0.0.1' }, appType: 'spa' });
    await server.listen();
    const url = server.resolvedUrls.local[0];
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage();
      const requests = [];
      page.on('request', (r) => requests.push(r.url()));
      await page.goto(url);
      const pick = (js) => page.evaluate(`(() => { const h = document.querySelector('${c.tag}'); const q = (s) => (h.shadowRoot || h).querySelector(s); return ${js}; })()`);
      await page.waitForFunction(`(() => { const h = document.querySelector('${c.tag}'); return !!(h && (h.shadowRoot || h).querySelector('button')); })()`);
      for (let i = 0; i < 3; i++) await pick('q("button").click()');
      await page.waitForFunction(`(document.querySelector('${c.tag}').shadowRoot || document.querySelector('${c.tag}')).querySelector('output').textContent === '3'`);
      const colorOf = () => pick('getComputedStyle(q("button")).color');
      assert.equal(await colorOf(), 'rgb(10, 0, 0)');

      requests.length = 0;
      writeFileSync(css, color(200));
      await page.waitForFunction(
        `getComputedStyle((document.querySelector('${c.tag}').shadowRoot || document.querySelector('${c.tag}')).querySelector('button')).color === 'rgb(200, 0, 0)'`,
        null,
        { timeout: 15000 },
      );
      assert.equal(await pick('q("output").textContent'), '3', 'state kept');
      await new Promise((r) => setTimeout(r, 300));
      assert.deepEqual(
        requests.filter((u) => u.includes(`${c.tag}.tsx`)),
        [],
        'the component module was not requested again',
      );
      // A new instance gets the new style too.
      await page.evaluate(`document.body.append(document.createElement('${c.tag}'))`);
      await page.waitForFunction(
        `(() => { const h = document.querySelectorAll('${c.tag}')[1]; const b = h && (h.shadowRoot || h).querySelector('button'); return b && getComputedStyle(b).color === 'rgb(200, 0, 0)'; })()`,
      );
      // A component edit still re-imports the module (the stencilrs runtime's component edits are not part of this change).
      if (c.runtime === 'stencil') {
        requests.length = 0;
        writeFileSync(tsx, component(c.tag, c.enc, 'edited '));
        await page.waitForFunction(
          `(document.querySelector('${c.tag}').shadowRoot || document.querySelector('${c.tag}')).querySelector('button').textContent.startsWith('edited')`,
          null,
          { timeout: 15000 },
        );
        assert.ok(requests.some((u) => u.includes(`${c.tag}.tsx`)));
      }
    } finally {
      await browser.close();
      await server.close();
    }
  });
}
