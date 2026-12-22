// `prerenderPages` compresses the pages on zlib's threads while the next ones render. In a file of its own: the page registry is per process.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';

import { prerenderPages } from '../pages-build.js';
import { paramsHash } from '../pages-shared.js';
import { STRING_URL, writeBundle, writeEntry } from './pages-fixtures.mjs';

test('a site of many pages: every file has its .br and .gz, whole, however many compress at a time', async () => {
  const site = {
    'site-page': `import { Component, Prop, h } from '@stencil/core';
import { Page } from '@popcorn245/stencilrs/page';
@Page({ route: '/s/:id', prerender: () => Array.from({ length: 25 }, (_, i) => ({ id: String(i) })) })
@Component({ tag: 'site-page', encapsulation: { type: 'scoped' } })
export class SitePage { @Prop() data: any; @Prop() params: any; static load({ params }: any) { return { n: params.id }; } render() { return <p>page {this.data.n}</p>; } }`,
  };
  const entry = writeEntry(writeBundle(STRING_URL, site));
  for (const concurrency of [1, 3, 8]) {
    const out = mkdtempSync(join(tmpdir(), 'rs-pages-out-'));
    const result = await prerenderPages({ entry, out, concurrency });
    const routes = JSON.parse(readFileSync(join(out, 'routes.json'), 'utf8'));
    assert.equal(result.shells, 25);
    assert.deepEqual(Object.values(routes.routes[0].shells).map((s) => s.params.id), Array.from({ length: 25 }, (_, i) => String(i)), 'the table is in the order of prerender()');
    for (let i = 0; i < 25; i++) {
      const file = join(out, 's/_', `${paramsHash({ id: String(i) })}.html`);
      const html = readFileSync(file, 'utf8');
      assert.match(html, new RegExp(`page (<!--.*?-->)?${i}`));
      assert.equal(brotliDecompressSync(readFileSync(file + '.br')).toString(), html);
      assert.equal(gunzipSync(readFileSync(file + '.gz')).toString(), html);
    }
  }
});
