// Probes, not assertions about engines: what `shadowStyleLinks` and `lazyDefine: 'wake'` do in the browser PW_BROWSER names
// (chromium | firefox | webkit). It records data (FOUC with the shared link vs the inline <style>, load timings against the defaults)
// and prints it, writes it to test-results/browser-probe-<engine>.json and appends it to $GITHUB_STEP_SUMMARY.
// The only assertions are about the harness (the page rendered, the components came up); an engine that flashes does not fail it.
import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';

import { stencilEngine } from '../express.js';
import { createRenderer } from '../runtime-server.js';
import { browserType, engine, skipReason } from './browser-engine.mjs';
import { ISLAND_A, ISLAND_B, SHELL } from './fixtures/islands/build.mjs';
import { buildFixture } from './fixtures/islands/setup.mjs';
import { compiledSources, compileFixtures } from './runtime-ssr-fixture.mjs';

const skip = skipReason;
const SHEET_DELAY = 800;
const RUNS = 5;
const result = { engine, sheetDelayMs: SHEET_DELAY, runs: RUNS, fouc: {}, timings: {} };
// The region below the page's <h1>, where the shadow hosts are: what the screen shows there is the question (light DOM before them is painted by the parser in any engine).
const CLIP = { x: 0, y: 60, width: 800, height: 200 };
const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
const round = (n) => Math.round(n * 10) / 10;

after(() => {
  const line = `FOUC ${engine}: links=${result.fouc.links?.verdict ?? 'n/a'} guarded=${result.fouc.guarded?.verdict ?? 'n/a'} inline=${result.fouc.inline?.verdict ?? 'n/a'}`;
  console.log(line);
  console.log(`PROBE ${JSON.stringify(result)}`);
  mkdirSync('test-results', { recursive: true });
  writeFileSync(`test-results/browser-probe-${engine}.json`, JSON.stringify(result, null, 2));
  if (process.env.GITHUB_STEP_SUMMARY) {
    const f = result.fouc;
    const t = result.timings;
    appendFileSync(
      process.env.GITHUB_STEP_SUMMARY,
      [
        `### ${engine}`,
        '',
        `${line}  (stylesheet delayed ${SHEET_DELAY} ms)`,
        '',
        '| | unstyled frames (rAF) | frames sampled | screen at ~300 ms | screenshot wait (ms) |',
        '|---|---|---|---|---|',
        ...['links', 'guarded', 'inline'].filter((k) => f[k]).map((k) => `| ${k} | ${f[k].unstyledFrames} | ${f[k].frames} | ${f[k].screenshotAt300ms} | ${f[k].screenshotMs} |`),
        '',
        `Timings (median of ${RUNS}, ms): ${JSON.stringify(t)}`,
        '',
      ].join('\n'),
    );
  }
});

// ---- shadowStyleLinks: FOUC and hydration timing ----------------------------------------------------------------------------------
const built = await buildFixture({ client: true });
const clientJs = readFileSync(`${built.client}/components.js`, 'utf8');
const options = { renderOptions: { buildId: 'b' } };
const plain = stencilEngine({ hydrate: built.hydrate, ...options });
const linked = stencilEngine({ hydrate: built.hydrate, shadowStyleLinks: { minUses: 1 }, ...options });
const guarded = stencilEngine({ hydrate: built.hydrate, shadowStyleLinks: { minUses: 1, guard: true }, ...options });
after(() => Promise.all([plain.close(), linked.close(), guarded.close()]));
const dir = mkdtempSync(join(tmpdir(), 'browser-probe-'));
const file = join(dir, 'page.html');
writeFileSync(file, `<!doctype html><html><head><meta charset="utf-8"><title>probe</title></head><body>${SHELL(ISLAND_A, ISLAND_B)}</body></html>`);
const render = (eng) => new Promise((ok, no) => eng(file, {}, (e, h) => (e ? no(e) : ok(h))));

// Runs in the page from the first byte: every animation frame records whether the shadow content is there and styled (.box has a 1px border once its sheet applies).
const recorder = () => {
  window.__frames = [];
  const t0 = performance.now();
  const tick = () => {
    const boxes = [...document.querySelectorAll('isl-counter')].map((c) => c.shadowRoot?.querySelector('.box')).filter(Boolean);
    if (boxes.length) window.__frames.push({ t: Math.round(performance.now() - t0), borders: boxes.map((b) => getComputedStyle(b).borderTopWidth), shown: boxes.map((b) => b.getBoundingClientRect().height > 0 && getComputedStyle(b).visibility === 'visible') });
    if (performance.now() - t0 < SHEET_DELAY + 1500) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
};

const ctx2 = async (browser) => {
  const p = await (await browser.newContext()).newPage();
  await p.setContent('<!doctype html><html><body></body></html>');
  return p;
};

async function probe(browser, html, store, delayMs) {
  const ctx = await browser.newContext();
  const tab = await ctx.newPage();
  await tab.addInitScript(`(${recorder.toString().replace('SHEET_DELAY', delayMs)})()`);
  await tab.route('http://isl.test/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/') return route.fulfill({ contentType: 'text/html', body: html });
    const css = store?.get(path.replace(store.base, ''));
    if (css !== undefined) {
      await new Promise((r) => setTimeout(r, delayMs));
      return route.fulfill({ contentType: 'text/css', body: css });
    }
    return route.fulfill({ status: 404, body: '' });
  });
  await tab.goto('http://isl.test/', { waitUntil: 'commit' });
  await tab.waitForTimeout(300);
  const t = Date.now();
  let early = null;
  try {
    early = await tab.screenshot({ timeout: 10_000, clip: CLIP });
    if (process.env.PROBE_DEBUG) writeFileSync(`/tmp/early-${engine}-${delayMs}.png`, early);
  } catch {
    // no frame was produced
  }
  const screenshotMs = Date.now() - t + 300;
  await tab.waitForFunction(() => [...document.querySelectorAll('isl-counter')].every((c) => c.shadowRoot?.querySelector('.box') && getComputedStyle(c.shadowRoot.querySelector('.box')).borderTopWidth === '1px'), null, { timeout: 15_000 });
  await tab.waitForTimeout(200);
  const final = await tab.screenshot({ clip: CLIP });
  if (process.env.PROBE_DEBUG) writeFileSync(`/tmp/final-${engine}-${delayMs}.png`, final);
  const frames = await tab.evaluate(() => window.__frames);
  await ctx.close();
  const unstyled = frames.filter((f) => f.borders.some((b) => b !== '1px'));
  const unstyledShown = unstyled.filter((f) => f.shown.some(Boolean));
  // What the screen showed at ~300 ms: the final styled page, nothing yet (the page held back), or something else (unstyled content).
  const blank = await (await ctx2(browser)).screenshot({ clip: CLIP });
  const screenshotAt300ms = early === null ? 'no-frame' : early.equals(final) ? 'styled' : early.equals(blank) ? 'blank' : 'unstyled-or-partial';
  const flashed = unstyledShown.length > 0 || screenshotAt300ms === 'unstyled-or-partial';
  return { verdict: flashed ? 'yes' : 'no', unstyledFrames: unstyledShown.length, frames: frames.length, firstUnstyledMs: unstyledShown[0]?.t ?? null, screenshotAt300ms, screenshotMs };
}

test('FOUC probe: shadow content before a delayed shared stylesheet arrives, links vs inline <style>', { skip, timeout: 120_000 }, async () => {
  const [inlineHtml, linkHtml, guardHtml] = [await render(plain), await render(linked), await render(guarded)];
  assert.match(linkHtml, /<link rel="stylesheet" href="\/c\/sc-isl-counter/);
  assert.match(guardHtml, /<style sty-id="sc-isl-counter">:host\{visibility:hidden\}<\/style><link rel="stylesheet"/);
  assert.match(inlineHtml, /<style sty-id="sc-isl-counter/);
  const browser = await browserType.launch();
  try {
    result.fouc.links = await probe(browser, linkHtml, linked.shadowStyles, SHEET_DELAY);
    result.fouc.guarded = await probe(browser, guardHtml, guarded.shadowStyles, SHEET_DELAY);
    result.fouc.inline = await probe(browser, inlineHtml, null, 0);
    // the guard is what makes the linked page safe in every engine: it must not flash (the unguarded link is only recorded)
    assert.equal(result.fouc.guarded.unstyledFrames, 0, `guarded link: ${JSON.stringify(result.fouc.guarded)}`);
    assert.notEqual(result.fouc.guarded.screenshotAt300ms, 'unstyled-or-partial');
  } finally {
    await browser.close();
  }
  console.log(`FOUC ${engine}=${result.fouc.links.verdict} (links)  ${engine}=${result.fouc.inline.verdict} (inline)`);
});

async function hydrateTime(browser, html, store) {
  const ctx = await browser.newContext();
  const tab = await ctx.newPage();
  const errors = [];
  tab.on('pageerror', (e) => errors.push(e.message));
  await tab.route('http://isl.test/**', (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/') return route.fulfill({ contentType: 'text/html', body: html });
    if (path === '/components.js') return route.fulfill({ contentType: 'text/javascript', body: clientJs });
    const css = store?.get(path.replace(store.base, ''));
    return css !== undefined ? route.fulfill({ contentType: 'text/css', body: css }) : route.fulfill({ status: 404, body: '' });
  });
  await tab.goto('http://isl.test/', { waitUntil: 'load' });
  const ms = await tab.evaluate(async () => {
    const t = performance.now();
    await import('/components.js');
    while (![...document.querySelectorAll('isl-counter, isl-tag')].every((h) => h.classList.contains('hydrated'))) await new Promise((r) => setTimeout(r, 0));
    return performance.now() - t;
  });
  await ctx.close();
  assert.deepEqual(errors, []);
  return ms;
}

test('timing: import to every component hydrated, shadowStyleLinks vs the inline default', { skip, timeout: 120_000 }, async () => {
  const [inlineHtml, linkHtml] = [await render(plain), await render(linked)];
  const browser = await browserType.launch();
  try {
    const a = [];
    const b = [];
    for (let i = 0; i < RUNS; i++) {
      a.push(await hydrateTime(browser, inlineHtml, null));
      b.push(await hydrateTime(browser, linkHtml, linked.shadowStyles));
    }
    result.timings.hydrateAllMs = { inlineStyle: round(median(a)), shadowStyleLinks: round(median(b)) };
  } finally {
    await browser.close();
  }
});

// ---- lazyDefine: 'wake' timing ----------------------------------------------------------------------------------------------------
const ssr = await createRenderer(compileFixtures(), { lazyDefine: null }); // the eager baseline

async function shopTime(browser, html) {
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const files = { '/runtime.js': readFileSync(new URL('../runtime.js', import.meta.url), 'utf8'), '/runtime-hydrate.js': readFileSync(new URL('../runtime-hydrate.js', import.meta.url), 'utf8') };
  const sources = compiledSources('/runtime.js');
  for (const tag in sources) files[`/${tag}.js`] = sources[tag];
  await page.route('http://rs.test/**', (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/') return route.fulfill({ contentType: 'text/html', body: `<!doctype html><html><head></head><body>${html}</body></html>` });
    return route.fulfill({ contentType: 'text/javascript', body: files[path] ?? '' });
  });
  await page.goto('http://rs.test/');
  await page.click('ssr-shop button'); // before the runtime: replayed once the tag is defined
  const out = await page.evaluate(async () => {
    const t = performance.now();
    await Promise.all(['/ssr-badge.js', '/ssr-card.js', '/ssr-list.js', '/ssr-shop.js', '/ssr-live.js', '/ssr-deco.js', '/ssr-gauge.js'].map((f) => import(f)));
    while (document.querySelector('ssr-shop button').textContent !== '1') await new Promise((r) => setTimeout(r, 0));
    return { ms: performance.now() - t, definedTags: ['ssr-shop', 'ssr-badge'].filter((n) => customElements.get(n)).length };
  });
  await page.close();
  assert.deepEqual(errors, []);
  return out;
}

test('timing: import to the replayed click applied, lazyDefine wake vs the default', { skip, timeout: 120_000 }, async () => {
  const [eager, wake] = [await ssr('<ssr-shop></ssr-shop>'), await ssr('<ssr-shop></ssr-shop>', { lazyDefine: 'wake' })];
  const browser = await browserType.launch();
  try {
    const a = [];
    const b = [];
    let tags;
    for (let i = 0; i < RUNS; i++) {
      a.push((await shopTime(browser, eager)).ms);
      const w = await shopTime(browser, wake);
      b.push(w.ms);
      tags = w.definedTags;
    }
    result.timings.clickReplayMs = { default: round(median(a)), lazyDefineWake: round(median(b)), definedTagsAfterWake: `${tags} of 2 (shop, badge)` };
  } finally {
    await browser.close();
  }
});
