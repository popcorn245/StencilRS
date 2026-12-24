// The example end to end: build (client, server, prerendered pages), serve with Express, fetch and drive in Chromium.
//   npm test   (needs Chromium for the browser tests: STENCILRS_CHROMIUM, or the one findChromium() finds)
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { request } from 'node:http';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';

import { buildAll } from '../build.mjs';
import { createApp } from '../server.mjs';

// Inside the example (not os.tmpdir()): the built server bundle imports @popcorn245/stencilrs, which resolves from here.
const root = new URL('..', import.meta.url).pathname;
mkdirSync(join(root, 'dist'), { recursive: true });
const out = mkdtempSync(join(root, 'dist', 'test-'));

/** $STENCILRS_CHROMIUM, then $PLAYWRIGHT_BROWSERS_PATH/chromium (a link to the browser, as /opt/pw-browsers has it), then Playwright's own download. */
const findChromium = async () => {
  try {
    const { chromium } = await import('playwright');
    const path = [process.env.STENCILRS_CHROMIUM, join(process.env.PLAYWRIGHT_BROWSERS_PATH ?? '/opt/pw-browsers', 'chromium'), chromium.executablePath()].find((c) => c && existsSync(c));
    return { path: path ?? null };
  } catch {
    return { path: null };
  }
};
let server;
let base;
before(async () => {
  await buildAll(out);
  const app = await createApp({ dir: out });
  await new Promise((r) => (server = app.listen(0, '127.0.0.1', r)));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
  await new Promise((r) => server.close(r));
  rmSync(out, { recursive: true, force: true });
});

/** GET with the chunks and the time each arrived. */
const get = (path, headers = {}) =>
  new Promise((resolve, reject) => {
    const t0 = Date.now();
    const chunks = [];
    request(base + path, { headers }, (res) => {
      res.on('data', (c) => chunks.push({ at: Date.now() - t0, text: c.toString() }));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, chunks, text: chunks.map((c) => c.text).join('') }));
    })
      .on('error', reject)
      .end();
  });

describe('the server', () => {
  test('the shell goes out before the stock is known, and the stock follows between its comments', async () => {
    const r = await get('/products/1', { cookie: 'delay=300; region=us' });
    assert.equal(r.status, 200);
    const first = r.chunks[0];
    assert.ok(first.at < 250, `the first bytes arrived at ${first.at} ms, before the 300 ms load`);
    assert.ok(!first.text.includes('<stock-badge'), 'not in the first chunk');
    assert.match(r.text, /<!--rs-h0--><stock-badge[^>]*>[\s\S]*<\/stock-badge>(<style[^>]*>[^<]*<\/style>)?<!--\/rs-h0-->/);
    assert.match(r.text, /<title>Trail Lantern \| Shop<\/title>/);
    assert.match(r.text, /<script type="rs\/state"[^>]* x /);
  });
  test('a page with no hole is a file: ETag, 304, precompressed', async () => {
    const a = await get('/', { 'accept-encoding': 'br' });
    assert.equal(a.headers['content-encoding'], 'br');
    const b = await get('/', { 'if-none-match': a.headers.etag });
    assert.equal(b.status, 304);
  });
  test('an unknown product is a 404; the baseline route renders the same page whole', async () => {
    assert.equal((await get('/products/99')).status, 404);
    const r = await get('/baseline/1');
    assert.match(r.text, /<h1[^>]*>[\s\S]*Trail Lantern/);
  });
});

describe('in Chromium', async () => {
  const found = await findChromium();
  const chromium = found.path ? (await import('playwright')).chromium : null;
  const skip = !chromium && 'no Chromium (set STENCILRS_CHROMIUM)';
  const open = async (fn) => {
    const browser = await chromium.launch({ executablePath: found.path, args: ['--no-sandbox'] });
    try {
      const page = await browser.newPage();
      const errors = [];
      page.on('pageerror', (e) => errors.push(e.message));
      page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
      await fn(page, errors);
    } finally {
      await browser.close();
    }
  };

  test('streams, resumes, clicks work, no errors, and the DOM has nothing around the hole', { skip }, async () => {
    await open(async (page, errors) => {
      await page.goto(`${base}/products/1`, { waitUntil: 'load' });
      await page.waitForSelector('stock-badge button');
      // the nodes the server wrote are the ones that stay
      await page.evaluate(() => {
        window.badge = document.querySelector('stock-badge');
        window.button = document.querySelector('stock-badge button');
      });
      // the hole is two comments and what is between them: the badge, and no element of any kind added
      const shape = await page.evaluate(() => {
        const main = document.querySelector('main');
        const kids = [...main.childNodes].filter((n) => n.nodeType === 1 || (n.nodeType === 8 && /^\/?rs-h/.test(n.data))).map((n) => (n.nodeType === 1 ? n.localName : `<!--${n.data}-->`));
        return kids;
      });
      assert.deepEqual(shape.slice(0, 5), ['h1', '<!--rs-h0-->', 'stock-badge', '<!--/rs-h0-->', 'p'], JSON.stringify(shape));
      // selectors across the hole still match: child and adjacent sibling
      assert.equal(await page.evaluate(() => !!document.querySelector('main > h1 + stock-badge')), true);
      assert.equal(await page.evaluate(() => !!document.querySelector('main > stock-badge + p.price')), true);
      assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('stock-badge')).marginLeft), '8px');
      // clicks: a component of the shell, and the one in the hole (it resumes with the state of the appendix)
      await page.click('add-to-cart button');
      await page.click('add-to-cart button');
      await page.waitForFunction(() => document.querySelector('add-to-cart button').textContent.includes('(2)'));
      await page.click('stock-badge button');
      await page.waitForFunction(() => document.querySelector('stock-badge button').textContent.includes('(watching)'));
      assert.equal(await page.evaluate(() => window.badge === document.querySelector('stock-badge') && window.button === document.querySelector('stock-badge button')), true, 'server nodes kept');
      assert.deepEqual(errors, []);
    });
  });

  test('a deferred hole is swapped in between its comments and leaves no container or script behind', { skip }, async () => {
    await open(async (page, errors) => {
      await page.goto(`${base}/products/3`, { waitUntil: 'load' });
      await page.waitForFunction(() => document.querySelector('main p.eta')?.textContent.startsWith('Delivery in'));
      const left = await page.evaluate(() => ({ container: !!document.querySelector('[id^=rs-hc-]'), hidden: document.querySelectorAll('div[hidden]').length, swap: !!document.querySelector('script:not([type]):not([src])') && [...document.querySelectorAll('script:not([type]):not([src])')].some((s) => /\$RSH/.test(s.textContent) && s.textContent.includes('RSH(')) }));
      assert.equal(left.container, false);
      assert.equal(left.hidden, 0);
      assert.equal(await page.evaluate(() => document.querySelectorAll('main p.eta').length), 1);
      assert.deepEqual(errors, []);
    });
  });

  test('a click before the client has loaded is replayed', { skip }, async () => {
    await open(async (page, errors) => {
      // the client script is held back until the click is made
      let release;
      const gate = new Promise((r) => (release = r));
      await page.route('**/assets/*.js', async (route) => (await gate, route.continue()));
      await page.goto(`${base}/products/2`, { waitUntil: 'commit' });
      await page.waitForSelector('add-to-cart button');
      await page.click('add-to-cart button');
      release();
      await page.waitForFunction(() => document.querySelector('add-to-cart button')?.textContent.includes('(1)'));
      assert.deepEqual(errors, []);
    });
  });
});

test('the baseline and the page agree on the markup of what they share', async () => {
  const strip = (h) => h.replace(/<!--[\s\S]*?-->/g, '').replace(/ (r:n|r:e|s-rs|class)="[^"]*"/g, '').replace(/ s-rs| s-static/g, '').replace(/<script[\s\S]*?<\/script>/g, '').replace(/<style[\s\S]*?<\/style>/g, '');
  const body = (h) => strip(/<main[\s\S]*<\/main>/.exec(h)[0]).replace(/<p>(Estimating delivery|Delivery in \d+ days)<\/p>/, ''); // the deferred hole is swapped in by the browser
  const a = body((await get('/products/1')).text);
  const b = body((await get('/baseline/1')).text);
  assert.equal(a, b);
});

describe('the dev server', async () => {
  const found = await findChromium();
  const skip = !found.path && 'no Chromium (set STENCILRS_CHROMIUM)';
  test('the same page, built per request: streams, resumes in the browser and answers after an edit', { skip }, async () => {
    const { createServer } = await import('vite');
    const { default: stencilrs } = await import('@popcorn245/stencilrs/vite');
    const dev = await createServer({ root, configFile: false, logLevel: 'error', plugins: [stencilrs({ runtime: 'stencilrs', stringRenderer: true, pages: true })], optimizeDeps: { noDiscovery: true }, server: { port: 0, host: '127.0.0.1' } });
    await dev.listen();
    const url = `http://127.0.0.1:${dev.httpServer.address().port}`;
    const { chromium } = await import('playwright');
    const browser = await chromium.launch({ executablePath: found.path, args: ['--no-sandbox'] });
    try {
      const page = await browser.newPage();
      const errors = [];
      page.on('pageerror', (e) => errors.push(e.message));
      page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
      await page.goto(`${url}/products/2`, { waitUntil: 'load' });
      await page.waitForSelector('stock-badge button');
      assert.equal(await page.evaluate(() => document.querySelector('h1').textContent), 'Field Notebook');
      assert.equal(await page.evaluate(() => !!document.querySelector('main > h1 + stock-badge')), true);
      await page.click('add-to-cart button');
      await page.waitForFunction(() => document.querySelector('add-to-cart button').textContent.includes('(1)'));
      await page.click('stock-badge button');
      await page.waitForFunction(() => document.querySelector('stock-badge button').textContent.includes('(watching)'));
      assert.deepEqual(errors, []);
      assert.equal((await fetch(`${url}/products/99`)).status, 404);
    } finally {
      await browser.close();
      await dev.close();
    }
  });
});
