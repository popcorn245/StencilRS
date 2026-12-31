// ssr-serializer.js and `fastSerializerPlugin()` against the installed Stencil runner.
//
// Stencil's own `serializeNodeToHtml` became single-pass in stenciljs/core#7062 (5.0.0-rc.18, the version stencilrs pins):
// it appends to one buffer, which is what ssr-serializer.js was written to do in place of mock-doc's generators. The
// plugin therefore leaves such a runner as it is, and only patches a runner with the older generator serializer. The
// byte-for-byte differential test against that older serializer went with it, since no supported Stencil ships it.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { test } from 'node:test';

import { rolldown } from 'rolldown';

import { fastSerializeNodeToHtml } from '../ssr-serializer.js';
import { fastSerializerPlugin, hasSerializer, hasSinglePassSerializer, patchSerializer } from '../ssr.js';

const require = createRequire(import.meta.url);
const core = dirname(require.resolve('@stencil/core/package.json'));
const runner = join(core, 'dist/runtime/server/runner.mjs');
const source = readFileSync(runner, 'utf8');

const exposeInternals = {
  name: 'expose-internals',
  transform: (code, id) => (id === runner ? `${code}\nexport { MockWindow, serializeNodeToHtml as __serialize };\n` : null),
};
const stubs = {
  name: 'stubs',
  resolveId: (id) => (id === '@stencil/core/runtime/server/ssr-factory' ? '\0factory' : id === '@stencil/core/app-data' ? join(core, 'dist/app-data/index.js') : null),
  load: (id) => (id === '\0factory' ? 'export const ssrFactory = () => {}; export const ssrComponentTags = [];' : null),
};
const bundle = async (plugins) => {
  const b = await rolldown({ input: runner, treeshake: false, external: ['node:stream'], plugins: [stubs, ...plugins] });
  const { output } = await b.generate({ format: 'esm' });
  return output.find((o) => o.type === 'chunk').code;
};
const load = (code) => import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);

test('the installed runner already has a single-pass serializer, and the plugin leaves it as it is', async () => {
  assert.ok(hasSinglePassSerializer(source));
  assert.equal(hasSerializer(source), false);
  const plugin = fastSerializerPlugin();
  assert.equal(plugin.transform(source), null);
  assert.doesNotThrow(() => plugin.buildEnd());
  assert.equal(await bundle([fastSerializerPlugin(), exposeInternals]), await bundle([exposeInternals]));
});

// GHSA-r3wg-x9p9-6rq8: a `"` in a style value must not end the attribute, in Stencil's serializer and in ours.
test('a style value cannot break out of the style attribute (GHSA-r3wg-x9p9-6rq8)', async () => {
  const { MockWindow, __serialize } = await load(await bundle([exposeInternals]));
  const doc = new MockWindow('<html><body><div>x</div></body></html>').document;
  doc.body.firstElementChild.style.setProperty('font-family', '"x"><img src=x onerror=alert(1)>');
  for (const opts of [{}, { approximateLineWidth: 10, newLines: true }]) {
    for (const html of [__serialize(doc, opts), fastSerializeNodeToHtml(doc, opts, __serialize)]) {
      // The value stays inside the quoted attribute: its quotes are escaped, and `<` / `>` in a quoted value are inert.
      assert.match(html, /<div\s+style="font-family: &quot;x&quot;><img src=x onerror=alert\(1\)>;">/, html);
    }
  }
});

// A module shaped like the runners before stenciljs/core#7062: what `patchSerializer` was written for.
const LEGACY = `const HYDRATE_ID = "s-id";
function* streamToHtml(node, opts, output) {}
function serializeNodeToHtml(elm, serializationOptions = {}) { return "slow"; }
`;

test('a runner with the generator serializer is still patched, and the plugin says so', () => {
  assert.ok(hasSerializer(LEGACY));
  const patched = patchSerializer(LEGACY);
  assert.ok(patched.includes('function serializeNodeToHtml$original('));
  assert.ok(patched.includes('$stencilrsFastSerialize(elm, serializationOptions, serializeNodeToHtml$original)'));
  const plugin = fastSerializerPlugin();
  assert.ok(plugin.transform(LEGACY).code.includes('stencilrs fast serializer'));
  assert.doesNotThrow(() => plugin.buildEnd());
});

test('the guard fails loudly when the runner is not one it knows', () => {
  assert.throws(() => patchSerializer('const x = 1;'), /has mock-doc changed/);
  assert.throws(() => patchSerializer(LEGACY.replace('const HYDRATE_ID = "s-id";', 'const HYDRATE_ID = "other";')), /HYDRATE_ID/);
  assert.throws(() => patchSerializer(`${LEGACY}\nfunction serializeNodeToHtml(a) {}`), /expected one/);
  const plugin = fastSerializerPlugin();
  assert.equal(plugin.transform('const y = 2;'), null);
  assert.throws(() => plugin.buildEnd(), /slow serializer would ship/);
});
