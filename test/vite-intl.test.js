import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { build } from 'vite';

import { INTL_CACHE_SIZE, intl } from '../intl-cache.js';
import stencilrs from '../vite.js';
import { intlCacheOption, rewriteIntl } from '../vite-intl.js';

const HELPER = '/h/intl-cache.js';
const rewrite = (code) => rewriteIntl(code, '/a.js', HELPER)?.code ?? null;

test('rewrite: each constructor goes through the helper, with its arguments as written', () => {
  for (const name of ['DateTimeFormat', 'NumberFormat', 'Collator', 'PluralRules', 'RelativeTimeFormat', 'ListFormat', 'DisplayNames', 'Segmenter']) {
    const out = rewrite(`export const f = new Intl.${name}('en', { a: 1 });`);
    assert.ok(out.includes(`export const f = __rsIntl.${name}('en', { a: 1 });`), name);
    assert.ok(out.startsWith(`import { intl as __rsIntl } from "${HELPER}";\n`));
  }
  assert.ok(rewrite('x(new Intl.NumberFormat, new Intl.Collator ());').includes('x(__rsIntl.NumberFormat(), __rsIntl.Collator ());'));
});

test('rewrite: untouched without a global `Intl`', () => {
  assert.equal(rewrite('export const x = 1;'), null);
  assert.equal(rewrite('const Intl = {}; new Intl.DateTimeFormat();'), null);
  assert.equal(rewrite('import Intl from "x"; new Intl.DateTimeFormat();'), null);
  assert.equal(rewrite('import { a as Intl } from "x"; new Intl.DateTimeFormat();'), null);
  assert.equal(rewrite('function f(Intl) { return new Intl.DateTimeFormat(); }'), null);
  assert.equal(rewrite('const f = ({ x: [Intl] }) => new Intl.DateTimeFormat();'), null);
  assert.equal(rewrite('try {} catch (Intl) { new Intl.DateTimeFormat(); }'), null);
  assert.equal(rewrite('class Intl {} new Intl.DateTimeFormat();'), null);
});

test('rewrite: calls it cannot swap are left alone', () => {
  for (const src of [
    'Intl.DateTimeFormat("en");', // no `new`
    'new Intl.DateTimeFormat(...args);',
    'new Intl.DateTimeFormat("en", {}, 3);',
    'new Intl.DateTimeFormat("en", ...rest);',
    'new Intl.Locale("en");', // not a formatter
    'new Intl["DateTimeFormat"]("en");',
    'new globalThis.Intl.DateTimeFormat("en");',
    'new (Intl.DateTimeFormat)("en");',
  ]) assert.equal(rewrite(src), null, src);
  // The others in the module are still done.
  const out = rewrite('Intl.NumberFormat("en"); new Intl.NumberFormat("en");');
  assert.ok(out.includes('Intl.NumberFormat("en"); __rsIntl.NumberFormat("en");'));
});

test('rewrite: a source map accompanies the edit', () => {
  const r = rewriteIntl('const a = 1;\nexport const f = new Intl.NumberFormat("en");\n', '/a.js', HELPER);
  assert.equal(r.map.sources[0], '/a.js');
  assert.ok(r.map.mappings.length > 0);
});

test('helper: equal arguments share a formatter', () => {
  const a = intl.DateTimeFormat('en-US', { month: 'long', timeZone: 'UTC' });
  assert.equal(a, intl.DateTimeFormat('en-US', { month: 'long', timeZone: 'UTC' }));
  assert.ok(a instanceof Intl.DateTimeFormat);
  assert.notEqual(a, intl.DateTimeFormat('en-US', { month: 'short', timeZone: 'UTC' }));
  assert.notEqual(a, intl.DateTimeFormat('de', { month: 'long', timeZone: 'UTC' }));
  assert.equal(intl.NumberFormat(), intl.NumberFormat(undefined, undefined));
  assert.equal(intl.NumberFormat(['en', 'de']), intl.NumberFormat(['en', 'de']));
  assert.ok(intl.PluralRules('en') instanceof Intl.PluralRules);
});

test('helper: arguments that are not exact keys build a fresh formatter', () => {
  const cases = {
    'nested object': ['en', { x: { y: 1 } }],
    'getter': ['en', { get month() { return 'long'; } }],
    'class instance': ['en', new (class O {})()],
    'Date value': ['en', { timeStyle: new Date(0) }],
    'locale object': [new Intl.Locale('en'), {}],
    'null options': ['en', null],
    'NaN': ['en', { maximumFractionDigits: NaN }],
  };
  for (const [what, args] of Object.entries(cases)) {
    const make = () => { try { return intl.NumberFormat(...args); } catch (e) { return e; } };
    const a = make();
    const b = make();
    assert.notEqual(a, b, what); // fresh each time (or the same error, never a shared object)
  }
  const nullProto = Object.assign(Object.create(null), { style: 'percent' });
  assert.equal(intl.NumberFormat('en', nullProto), intl.NumberFormat('en', { style: 'percent' }));
});

test('helper: a throw is not cached; the cache is bounded', () => {
  assert.throws(() => intl.NumberFormat('en', { style: 'currency' }), TypeError);
  assert.throws(() => intl.NumberFormat('en', { style: 'currency' }), TypeError);
  const first = intl.NumberFormat('en', { minimumFractionDigits: 0, maximumFractionDigits: 0, minimumIntegerDigits: 1 });
  for (let i = 0; i < INTL_CACHE_SIZE + 10; i++) intl.NumberFormat('en', { maximumSignificantDigits: 1 + (i % 20), minimumIntegerDigits: 1 + Math.floor(i / 20), useGrouping: i % 2 === 0, style: 'decimal', notation: `${i}`.length ? 'standard' : 'compact' });
  // The oldest entry was dropped: the same arguments build a new formatter now.
  assert.notEqual(first, intl.NumberFormat('en', { minimumFractionDigits: 0, maximumFractionDigits: 0, minimumIntegerDigits: 1 }));
  // A used entry stays while others age out.
  const keep = intl.Collator('en', { numeric: true });
  for (let i = 0; i < INTL_CACHE_SIZE + 10; i++) {
    intl.Collator('en', { numeric: true, sensitivity: 'base', usage: i % 2 ? 'sort' : 'search', ignorePunctuation: i % 3 === 0, caseFirst: ['upper', 'lower', 'false'][i % 3], collation: `x${i}`.length > 0 ? undefined : 'x', ...{ ['_' + i]: i } });
    assert.equal(intl.Collator('en', { numeric: true }), keep);
  }
});

test('option: a boolean, on by default', () => {
  assert.equal(intlCacheOption(undefined), true);
  assert.equal(intlCacheOption(false), false);
  assert.throws(() => intlCacheOption('no'), /intlCache must be a boolean/);
});

// A TypeScript module through the whole plugin: the rewrite runs on what Vite's own transform left.
const bundle = async (intlCache) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'stencilrs-intl-')));
  writeFileSync(join(root, 'entry.ts'), 'export const fmt = (d: Date): string => new Intl.DateTimeFormat("en-US", { month: "long", timeZone: "UTC" } as Intl.DateTimeFormatOptions).format(d);\n');
  try {
    const out = await build({ root, configFile: false, logLevel: 'silent', plugins: [stencilrs({ intlCache })], build: { write: false, minify: false, lib: { entry: join(root, 'entry.ts'), formats: ['es'] } } });
    return (Array.isArray(out) ? out[0] : out).output[0].code;
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
};

test('plugin: TypeScript helper modules are rewritten; intlCache: false leaves them', async () => {
  const on = await bundle(true);
  assert.ok(/fmt = .*intl\.DateTimeFormat\("en-US"/s.test(on) && !on.includes('new Intl.DateTimeFormat("en-US"'), on);
  assert.ok((await bundle(false)).includes('new Intl.DateTimeFormat("en-US"'));
});
