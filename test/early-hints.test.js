// `earlyHints` (docs/shadow-style-links.md, "Early hints"): the second render of a view is preceded by a real `103` carrying the links the first one produced.
import assert from 'node:assert/strict';
import { test, after } from 'node:test';
import http from 'node:http';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { stencilEngine } from '../express.js';

const work = mkdtempSync(join(tmpdir(), 'early-hints-'));
const echo = join(work, 'echo.mjs');
const DELAY = 50;
writeFileSync(echo, `export const renderToString = async (html) => { await new Promise((r) => setTimeout(r, ${DELAY})); return { html, styles: [], components: [{ tag: 'x-a' }], hydratedCount: 0, diagnostics: [] }; };\n`);
const item = (n) => `<x-a><template shadowrootmode="open"><style sty-id="sc-x-a">:host{color:red}</style><slot></slot></template>${n}</x-a>`;
const page = `<!doctype html><html><head><title>t</title></head><body><stencil-island name="a" client="load">${item(1)}${item(2)}</stencil-island></body></html>`;
const file = join(work, 'page.html');
writeFileSync(file, page);
const components = { version: 1, tags: { 'x-a': 'components/x-a.js' }, imports: { 'components/x-a.js': ['runtime-1.js'] } };

const engines = [];
after(() => Promise.all(engines.map((e) => e.close())));
const make = (options) => (engines.push(stencilEngine({ hydrate: echo, ...options })), engines.at(-1));

// An Express-shaped response: `res.render(view)` calls the engine with `res.locals` as `_locals`, then `res.send`.
const serve = async (engine, { middleware = true, strip = false } = {}) => {
  const hints = engine.earlyHints();
  const server = http.createServer((req, res) => {
    res.locals = {};
    res.render = (name, cb) => {
      engine(name, { _locals: res.locals }, (err, html) => {
        if (err) return (res.statusCode = 500), res.end(String(err));
        res.send(html);
      });
    };
    res.send = (body) => (res.setHeader('content-type', 'text/html'), res.end(body));
    if (strip) res.writeEarlyHints = undefined;
    const run = () => res.render(file);
    if (middleware) hints(req, res, run);
    else run();
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { port: server.address().port, close: () => new Promise((r) => (server.closeAllConnections(), server.close(r))) };
};

// One request: the 103s seen (with the time each arrived), then the 200.
const get = (port) =>
  new Promise((resolve, reject) => {
    const start = performance.now();
    const hints = [];
    const req = http.get({ port, host: '127.0.0.1', agent: false }, (res) => {
      let body = '';
      res.on('data', (c) => (body += c));
      res.on('end', () => resolve({ hints, status: res.statusCode, body, headers: res.headers, final: performance.now() - start }));
    });
    req.on('information', (info) => hints.push({ status: info.statusCode, link: info.headers.link, at: performance.now() - start }));
    req.on('error', reject);
  });

const full = { shadowStyleLinks: { minUses: 1 }, islands: { client: { manifest: components, init: ['init.js'] } }, earlyHints: true };

test('the second request of a view gets a 103 with its sheets and modules, before the 200; the page still renders', async () => {
  const engine = make(full);
  const s = await serve(engine);
  try {
    const first = await get(s.port);
    assert.equal(first.hints.length, 0, 'nothing is known on the first render');
    assert.equal(first.status, 200);
    const second = await get(s.port);
    assert.equal(second.status, 200);
    assert.equal(second.hints.length, 1);
    assert.equal(second.hints[0].status, 103);
    const links = second.hints[0].link.split(', ');
    assert.match(links[0], /^<\/c\/sc-x-a\.[0-9a-f]+\.css>; rel=preload; as=style$/);
    assert.deepEqual(links.slice(1), ['</init.js>; rel=modulepreload', '</components/x-a.js>; rel=modulepreload', '</runtime-1.js>; rel=modulepreload']);
    assert.equal(second.body, first.body, 'the page is the same');
    assert.match(second.body, /<link rel="modulepreload" href="\/components\/x-a\.js">/);
    // The estimate: the 103 leaves before the render (`DELAY` ms) completes.
    assert.ok(second.final - second.hints[0].at >= DELAY * 0.8, `103 at ${second.hints[0].at.toFixed(1)} ms, 200 at ${second.final.toFixed(1)} ms`);
    console.log(`# 103 at ${second.hints[0].at.toFixed(1)} ms, 200 at ${second.final.toFixed(1)} ms (render ${DELAY} ms)`);
  } finally {
    await s.close();
  }
});

test('no 103 without `writeEarlyHints`, without the option, or without the middleware; the page renders in every case', async () => {
  for (const [options, serving] of [[full, { strip: true }], [{ ...full, earlyHints: false }, {}], [full, { middleware: false }]]) {
    const s = await serve(make(options), serving);
    try {
      await get(s.port);
      const again = await get(s.port);
      assert.equal(again.hints.length, 0);
      assert.equal(again.status, 200);
      assert.match(again.body, /stencil-islands/);
    } finally {
      await s.close();
    }
  }
});

test('the list is capped at 16 links', async () => {
  const many = { version: 1, tags: { 'x-a': 'a.js' }, imports: { 'a.js': Array.from({ length: 30 }, (_, i) => `c${i}.js`) } };
  const s = await serve(make({ ...full, islands: { client: { manifest: many } } }));
  try {
    await get(s.port);
    const second = await get(s.port);
    assert.equal(second.hints[0].link.split(', ').length, 16);
  } finally {
    await s.close();
  }
});

test('no hints once headers are sent, a custom key, and the option is validated', () => {
  const engine = make({ earlyHints: true, shadowStyleLinks: true });
  const mw = engine.earlyHints({ key: (req, name) => `${name}?${req.q}` });
  const sent = [];
  const res = { locals: { [Symbol.for('stencilrs.shadowStyleSheets')]: ['a.css'] }, headersSent: false, writeEarlyHints: (h) => sent.push(h), send() {}, render() { this.send('x'); } };
  mw({ q: 1 }, res, () => {});
  res.render('v');
  res.locals = { [Symbol.for('stencilrs.shadowStyleSheets')]: ['a.css'] };
  mw({ q: 2 }, res, () => {});
  res.render('v');
  assert.equal(sent.length, 0, 'q=2 is another key');
  mw({ q: 1 }, res, () => {});
  res.headersSent = true;
  res.render('v');
  assert.equal(sent.length, 0, 'headers already sent');
  res.headersSent = false;
  mw({ q: 1 }, res, () => {});
  res.render('v');
  assert.equal(sent.length, 1);
  assert.throws(() => stencilEngine({ hydrate: echo, earlyHints: 'yes' }), /`earlyHints` must be true or false/);
});
