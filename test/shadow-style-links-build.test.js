// Build-time sheets (`buildHydrate({ shadowStyles })`, `createShadowStyleStore({ manifest })`): the files are named and written exactly as render-time learning
// names and writes them, and a store that loaded the manifest does no write while rendering.
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';

import { stencilEngine } from '../express.js';
import { createShadowStyleStore } from '../ssr-shadow-styles.js';
import { ISLAND_A, ISLAND_B, SHELL } from './fixtures/islands/build.mjs';
import { buildHydrateApp } from './fixtures/islands/build.mjs';

const dir = mkdtempSync(join(tmpdir(), 'shadow-links-build-'));
const out = join(dir, 'sheets');
const built = await buildHydrateApp(join(dir, 'hydrate'), { shadowStyles: { outDir: out } });
const page = join(dir, 'page.html');
await import('node:fs').then((fs) => fs.writeFileSync(page, `<!doctype html><html><head></head><body>${SHELL(ISLAND_A, ISLAND_B)}</body></html>`));
const render = (engine) => new Promise((ok, no) => engine(page, {}, (e, h) => (e ? no(e) : ok(h))));
const options = { hydrate: built.file, renderOptions: { buildId: 'b' } };
const engines = [];
const make = (links) => engines.push(stencilEngine({ ...options, shadowStyleLinks: links })) && engines.at(-1);
after(() => Promise.all(engines.map((e) => e.close())));

test('the build emits the sheets and a manifest', () => {
  const m = built.shadowStyles;
  assert.equal(m.version, 1);
  assert.deepEqual(JSON.parse(readFileSync(join(out, 'manifest.json'), 'utf8')), m);
  assert.ok(m.sheets.some((s) => s.tag === 'isl-counter' && /^sc-isl-counter\.[0-9a-f]+\.css$/.test(s.file)));
  for (const s of m.sheets) assert.equal(readFileSync(join(out, s.file)).length, s.bytes);
  assert.deepEqual(readdirSync(out).filter((f) => f !== 'manifest.json').sort(), [...new Set(m.sheets.map((s) => s.file))].sort());
});

test('names and bytes equal what render-time learning produces; the manifest store writes nothing while rendering', async () => {
  const learned = make({ minUses: 1 });
  const html = await render(learned);
  const files = [...learned.shadowStyles.sheets.keys()];
  assert.ok(files.length >= 1);
  assert.deepEqual(files.sort(), [...new Set(built.shadowStyles.sheets.map((s) => s.file))].sort(), "the build has exactly the sheets the page learned");
  for (const f of files) assert.equal(readFileSync(join(out, f), 'utf8'), learned.shadowStyles.sheets.get(f), f);

  const writes = join(dir, 'writes');
  const store = createShadowStyleStore({ manifest: join(out, 'manifest.json'), dir: writes });
  const preloaded = make({ minUses: 1, store });
  assert.equal(await render(preloaded), html, 'the same page');
  assert.equal(store.stats().written, 0, 'no write during render');
  assert.deepEqual(readdirSync(writes), []);
  assert.equal(store.sheets.size, 0, 'nothing learned: the build had every sheet');
  for (const f of files) {
    const res = { headers: null, writeHead(code, h) { this.code = code; this.headers = h; return this; }, end(body) { this.body = body; } };
    store.middleware()({ url: `/${f}` }, res, () => assert.fail(`${f} not served`));
    assert.equal(res.code, 200);
    assert.match(res.headers['cache-control'], /immutable/);
    assert.equal(res.body, learned.shadowStyles.sheets.get(f));
  }
});

test('manifest as an object, and a bad one', () => {
  const m = JSON.parse(readFileSync(join(out, 'manifest.json'), 'utf8'));
  const s = createShadowStyleStore({ manifest: { ...m, sheets: m.sheets.map((e) => ({ ...e, css: readFileSync(join(out, e.file), 'utf8') })) } });
  assert.equal(s.stats().built, new Set(m.sheets.map((e) => e.file)).size);
  assert.throws(() => createShadowStyleStore({ manifest: { version: 2 } }), TypeError);
  assert.throws(() => createShadowStyleStore({ manifest: { version: 1, sheets: [{ file: '../x.css', css: '' }] } }), /unsafe/);
});

test('guard: sheets emitted with guard match what a guarded render links, and nothing is written', async () => {
  const { emitShadowStyles } = await import('../ssr-shadow-styles-emit.js');
  const gout = join(dir, 'sheets-guard');
  const m = await emitShadowStyles({ hydrate: built.file, components: built.components, outDir: gout, guard: true });
  const store = createShadowStyleStore({ manifest: join(gout, 'manifest.json'), dir: join(dir, 'writes-guard') });
  const html = await render(make({ minUses: 1, guard: true, store }));
  assert.match(html, /:host\{visibility:hidden\}/);
  assert.equal(store.stats().written, 0);
  assert.equal(store.sheets.size, 0, 'every guarded sheet came from the build');
  for (const s of m.sheets) assert.ok(readFileSync(join(gout, s.file), 'utf8').startsWith(':host{visibility:inherit}'));
});
