// `shadowStyleLinks` default of the Express engine: `{ minUses: 3, guard: true }` when the option is not given, linking once the sheets are mounted;
// `false` is the old output byte for byte.
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';

import { stencilEngine } from '../express.js';

const work = mkdtempSync(join(tmpdir(), 'express-shadow-default-'));
const echo = join(work, 'echo.mjs');
writeFileSync(echo, `export const renderToString = async (html) => ({ html, styles: [], components: [{ tag: 'x-a' }], hydratedCount: 0, diagnostics: [] });\n`);
const item = (n) => `<x-a><template shadowrootmode="open"><style sty-id="sc-x-a">:host{color:red}</style><slot></slot></template>${n}</x-a>`;
const view = (count) => `<!doctype html><html><head></head><body>${Array.from({ length: count }, (_, i) => item(i)).join('')}</body></html>`;
const files = { many: join(work, 'many.html'), few: join(work, 'few.html') };
writeFileSync(files.many, view(5));
writeFileSync(files.few, view(2));

const engines = [];
after(() => Promise.all(engines.map((e) => e.close())));
const make = (options = {}) => (engines.push(stencilEngine({ hydrate: echo, onDiagnostic: (d) => make.diagnostics.push(d.messageText), ...options })), engines.at(-1));
make.diagnostics = [];
const render = (engine, file) => new Promise((ok, no) => engine(file, {}, (e, h) => (e ? no(e) : ok(h))));
const serveSheet = (engine, file) => {
  const res = { writeHead(code, h) { this.code = code; this.headers = h; return this; }, end(body) { this.body = body; } };
  engine.shadowStyles.middleware()({ url: `/${file}` }, res, () => assert.fail('not served'));
  return res;
};

test('default: sheets are linked with the guard once the middleware is mounted, and served without further setup', async () => {
  const engine = make();
  assert.ok(engine.shadowStyles, 'a store exists by default');
  engine.shadowStyles.middleware(); // what `app.use(base, middleware())` does
  const html = await render(engine, files.many);
  const href = html.match(/<link rel="stylesheet" href="\/c\/([^"]+)" sty-id="sc-x-a">/)?.[1];
  assert.ok(href, html);
  assert.equal(html.match(/<link rel="stylesheet"/g).length, 5);
  assert.match(html, /<style sty-id="sc-x-a">:host\{visibility:hidden\}<\/style><link/, 'guard on');
  const res = serveSheet(engine, href);
  assert.equal(res.code, 200);
  assert.match(res.body, /^:host\{visibility:inherit\}/);
  assert.match(res.body, /:host\{color:red\}/);
  assert.deepEqual(make.diagnostics, []);
});

test('default: minUses is 3 (two roots stay inline)', async () => {
  const engine = make();
  engine.shadowStyles.middleware();
  const html = await render(engine, files.few);
  assert.ok(!html.includes('<link rel="stylesheet"'));
  assert.equal(html, view(2));
});

test('default, never mounted: pages stay inline byte for byte, one diagnostic, no dead links', async () => {
  make.diagnostics.length = 0;
  const engine = make();
  const off = make({ shadowStyleLinks: false });
  const html = await render(engine, files.many);
  assert.equal(html, await render(off, files.many));
  assert.equal(html, view(5));
  await render(engine, files.many);
  assert.equal(make.diagnostics.length, 1);
  assert.match(make.diagnostics[0], /shadowStyles\.middleware\(\)/);
  assert.equal(engine.shadowStyles.stats().sheets, 0);
});

test('false: off, as before (no store, input untouched, no diagnostic)', async () => {
  make.diagnostics.length = 0;
  const off = make({ shadowStyleLinks: false });
  assert.equal(off.shadowStyles, null);
  assert.equal(await render(off, files.many), view(5));
  assert.deepEqual(make.diagnostics, []);
});

test('explicit true / object link from the first render, without the mount', async () => {
  const on = make({ shadowStyleLinks: true });
  assert.match(await render(on, files.many), /<link rel="stylesheet"/);
  const noGuard = await render(on, files.many);
  assert.ok(!noGuard.includes('visibility:hidden'), 'true keeps guard off');
});

test('render cache: a page cached inline before the mount is not served after it', async () => {
  const engine = make({ renderCache: true });
  assert.equal(await render(engine, files.many), view(5));
  engine.shadowStyles.middleware();
  assert.match(await render(engine, files.many), /<link rel="stylesheet"/);
  assert.match(await render(engine, files.many), /<link rel="stylesheet"/, 'and a hit keeps the links');
});
