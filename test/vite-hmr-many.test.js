// An edit that reaches many components: what is on screen is updated first, a burst is a few passes over the page, and two quick saves do not compile everything twice.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { createServer } from 'vite';

import stencilrs from '../vite.js';
import { createLive, drain, moveToFront } from '../vite-hot.js';
import { chromium, skipReason } from './browser-engine.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const base = join(here, '.hmr-many-tmp');
mkdirSync(base, { recursive: true });
const tmp = realpathSync(mkdtempSync(join(base, 'p-')));
after(() => rmSync(base, { recursive: true, force: true }));

const N = 60;
const SHOWN = [40, 58]; // of all the project's components, on the page
const project = (root) => {
  mkdirSync(root, { recursive: true });
  const put = (name, text) => writeFileSync(join(root, name), text);
  put('_theme.scss', '$c: rgb(1, 0, 0);');
  put('util.ts', "export const label = () => 'util0';\n");
  for (let i = 0; i < N; i++) {
    put(`c${i}.scss`, "@use 'theme' as *;\ni { color: $c; }\n");
    put(`c${i}.tsx`, `import { Component, h } from '@stencil/core';\nimport { label } from './util';\n@Component({ tag: 'hm-c${i}', styleUrl: 'c${i}.scss', encapsulation: { type: 'shadow' } })\nexport class C${i} { render() { return <i>{label()}</i>; } }\n`);
  }
  put('index.html', `<!doctype html><title>t</title>${SHOWN.map((i) => `<hm-c${i}></hm-c${i}>`).join('')}<script type="module">${Array.from({ length: N }, (_, i) => `import './c${i}.tsx';`).join('')}</script>`);
  return put;
};

for (const runtime of ['stencil', 'stencilrs']) {
  test(`components on screen are updated first: ${runtime} runtime`, { skip: skipReason || !chromium ? 'no chromium' : false }, async () => {
    const root = join(tmp, runtime);
    const put = project(root);
    const server = await createServer({ root, experimental: { bundledDev: false }, configFile: false, logLevel: 'silent', plugins: stencilrs({ runtime, deferWatch: false }), server: { port: 0, host: '127.0.0.1' }, appType: 'spa' });
    await server.listen();
    const sent = [];
    const send = server.ws.send.bind(server.ws);
    server.ws.send = (...args) => {
      if (args[0]?.event === 'stencil:hmr-style') sent.push(args[0].data.tagName);
      return send(...args);
    };
    const answers = [];
    server.ws.on('stencilrs:live', ({ tags }) => answers.push(tags));
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage();
      const requests = [];
      page.on('request', (r) => requests.push(new URL(r.url())));
      await page.goto(server.resolvedUrls.local[0]);
      const shown = SHOWN.map((i) => `hm-c${i}`);
      const all = (test, arg) => page.waitForFunction(([tags, body, x]) => tags.every((t) => new Function('i', 'x', body)(document.querySelector(t)?.shadowRoot?.querySelector('i'), x)), [shown, `return i && ${test}`, arg], { timeout: 20000 });
      await all("i.textContent === 'util0'");

      requests.length = 0;
      put('util.ts', "export const label = () => 'util1';\n");
      await all("i.textContent === 'util1'");
      const deadline = Date.now() + 15000;
      const updated = () => requests.filter((u) => u.pathname.endsWith('.tsx'));
      while (updated().length < N && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
      const order = updated().map((u) => u.pathname);
      assert.equal(order.length, N, 'every component is requested, once');
      assert.deepEqual(new Set(order.slice(0, SHOWN.length)), new Set(SHOWN.map((i) => `/c${i}.tsx`)), 'the ones on screen first');

      sent.length = 0;
      put('_theme.scss', '$c: rgb(2, 0, 0);');
      await all("getComputedStyle(i).color === 'rgb(2, 0, 0)'");
      while (sent.length < N && Date.now() < deadline + 15000) await new Promise((r) => setTimeout(r, 50));
      assert.equal(new Set(sent).size, N, 'the others too: a component added later has the new style');
      assert.equal(sent.length, N, 'each once');
      assert.deepEqual(answers, [shown], 'the page said what it shows');
      await page.evaluate(() => document.body.append(document.createElement('hm-c3')));
      await page.waitForFunction(() => getComputedStyle(document.querySelector('hm-c3').shadowRoot.querySelector('i')).color === 'rgb(2, 0, 0)', null, { timeout: 15000 });
    } finally {
      await browser.close();
      await server.close();
    }
  });
}

test('stylesheets of what a page shows move to the front, whenever the page answers', async () => {
  let answer;
  const asked = [];
  const askLive = createLive({ ws: { on: (_event, fn) => (answer = fn), send: (m) => asked.push(m.data.id) } });
  const queue = Array.from({ length: 30 }, (_, i) => i);
  const done = [];
  const stop = askLive((tags) => moveToFront(queue, (i) => tags.has(`x-${i}`)));
  await drain(queue, async (i) => {
    done.push(i);
    if (done.length === 5) answer({ id: asked[0], tags: ['x-28', 'x-20'] });
    await null;
  });
  assert.deepEqual(done.slice(0, 8), [0, 1, 2, 3, 4, 20, 28, 5]);
  assert.equal(new Set(done).size, 30);
  stop();
  answer({ id: asked[0], tags: ['x-1'] }); // late: nothing to do
  answer(undefined);
});

test('a synchronous compile does not hold the event loop: what is done is sent', async () => {
  const queue = [1, 2, 3, 4, 5, 6, 7, 8];
  const doneAtTurn = [];
  const done = [];
  const count = setInterval(() => doneAtTurn.push(done.length), 1);
  await drain(queue, async (n) => {
    for (const end = performance.now() + 12; performance.now() < end; );
    done.push(n);
  });
  clearInterval(count);
  assert.deepEqual(done, [1, 2, 3, 4, 5, 6, 7, 8]);
  assert.ok(doneAtTurn[0] <= 2 && doneAtTurn.length >= 4, `timers ran after ${doneAtTurn} of 8`);
});

test('what a dev server compiled is on disk although Ctrl-C ends it', { skip: process.platform === 'win32' ? 'signals' : false }, async () => {
  const root = join(tmp, 'cache');
  project(root);
  mkdirSync(join(root, 'node_modules'));
  symlinkSync(join(here, '../node_modules/sass'), join(root, 'node_modules/sass'));
  symlinkSync(join(here, '../node_modules/lightningcss'), join(root, 'node_modules/lightningcss'));
  symlinkSync(join(here, '../node_modules/browserslist'), join(root, 'node_modules/browserslist'));
  const script = `
    import { createServer } from ${JSON.stringify(import.meta.resolve('vite'))};
    import stencilrs from ${JSON.stringify(new URL('../vite.js', import.meta.url).href)};
    const server = await createServer({ root: process.cwd(), experimental: { bundledDev: false }, configFile: false, logLevel: 'silent', plugins: stencilrs({ deferWatch: false }), server: { port: 0 }, optimizeDeps: { noDiscovery: true, include: [] } });
    await server.listen();
    await server.transformRequest('/c1.tsx');
    await server.transformRequest('\\0stencil-css:' + process.cwd() + '/c1?tag=hm-c1&encapsulation=shadow&__ext=scss');
    console.log('compiled');`;
  const child = spawn(process.execPath, ['--input-type=module', '-e', script], { cwd: root, stdio: ['ignore', 'pipe', 'inherit'] });
  await new Promise((resolve, reject) => {
    child.stdout.on('data', resolve);
    child.once('exit', () => reject(new Error('the server ended')));
  });
  await new Promise((r) => setTimeout(r, 3500));
  child.kill('SIGINT');
  await new Promise((resolve) => child.once('exit', resolve));
  const { entries } = JSON.parse(readFileSync(join(root, 'node_modules/.cache/stencilrs/css/index.json'), 'utf8'));
  assert.equal(Object.keys(entries).length, 1);
});
