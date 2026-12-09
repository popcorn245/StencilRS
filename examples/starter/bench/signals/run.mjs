// Signals benchmark: Stencil's runtime vs the stencilrs runtime, 1,000 components.
//   npx vite build --config bench/signals/vite.stencil.config.ts
//   npx vite build --config bench/signals/vite.stencilrs.config.ts
//   node bench/signals/run.mjs [runs] [--out file.json] [--preview] [--machine "text"]
// Each case: ms from the write until the last cell shows the new value (performance.now(), so
// 0.1 ms resolution), on a fresh page: the first change, then after 5 warm-up changes.
// Runtimes are interleaved run by run.
import { createServer } from 'node:http';
import { readFileSync, readdirSync } from 'node:fs';
import { extname, join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { chromium } from 'playwright';

import { meta, runs, summary, write } from './out.mjs';

const RUNS = runs(15);
const here = import.meta.dirname;
const types = { '.html': 'text/html', '.js': 'text/javascript' };
const serve = (dir) =>
  new Promise((resolve) => {
    const server = createServer((req, res) => {
      const path = join(dir, req.url === '/' ? 'index.html' : req.url.split('?')[0]);
      try { const body = readFileSync(path); res.writeHead(200, { 'content-type': types[extname(path)] ?? 'application/octet-stream' }).end(body); }
      catch { res.writeHead(404).end(); }
    });
    server.listen(0, () => resolve(server));
  });
const median = (xs) => [...xs].sort((a, b) => a - b)[xs.length >> 1];

// [name, tag, write (in page, returns the expected text), runtimes]
const CASES = [
  ['prop on each cell (each renders)', 'bench-cell', `(() => { const v = (window.__v = (window.__v ?? 0) + 1); for (const c of host.children) c.value = v; return String(v); })()`, ['stencil', 'stencilrs']],
  ['@stencil/store value read in render (each renders)', 'bench-store-cell', `String(++window.benchStore.n)`, ['stencil', 'stencilrs']],
  ['Stencil signal in template, 1 write', 'bench-live-cell', `String(++window.benchTick.value)`, ['stencil', 'stencilrs']],
  ['Stencil signal in template, 10 writes', 'bench-live-cell', `(() => { for (let i = 0; i < 10; i++) window.benchTick.value++; return String(window.benchTick.value); })()`, ['stencil', 'stencilrs']],
  ['Stencil signal in template, 1 write, avg of 20 in a row', 'bench-live-cell', `String(++window.benchTick.value)`, ['stencil', 'stencilrs'], 20],
  ['TC39 signal in template, 1 write, avg of 20 in a row', 'bench-tc39-cell', `(() => { const s = window.benchTc39; s.set(s.get() + 1); return String(s.get()); })()`, ['stencilrs'], 20],
  ['TC39 signal in template, 1 write', 'bench-tc39-cell', `(() => { const s = window.benchTc39; s.set(s.get() + 1); return String(s.get()); })()`, ['stencilrs']],
  ['TC39 signal in template, 10 writes', 'bench-tc39-cell', `(() => { const s = window.benchTc39; for (let i = 0; i < 10; i++) s.set(s.get() + 1); return String(s.get()); })()`, ['stencilrs']],
  ['TC39 store read in tracked render() (each renders)', 'bench-tracked-cell', `(() => { const s = window.benchTracked; s.set(s.get() + 1); return String(s.get()); })()`, ['stencilrs']],
];

const browser = await chromium.launch({ executablePath: process.env.CHROME ?? '/opt/pw-browsers/chromium', args: ['--headless=new'] });
const pages = {};
const sizes = {};
for (const rt of ['stencil', 'stencilrs']) {
  const dir = join(here, `dist-${rt}`);
  const js = readdirSync(join(dir, 'assets')).filter((f) => f.endsWith('.js'));
  sizes[rt] = js.reduce((a, f) => { const b = readFileSync(join(dir, 'assets', f)); return [a[0] + b.length, a[1] + gzipSync(b).length]; }, [0, 0]);
  const server = await serve(dir);
  const page = await browser.newPage();
  await page.goto(`http://localhost:${server.address().port}/${rt}.html`);
  await page.waitForFunction(() => customElements.get('bench-cell'));
  pages[rt] = { page, server };
}

async function fill(page, tag) {
  return page.evaluate(async (tag) => {
    const host = document.getElementById('cells');
    host.innerHTML = '';
    await new Promise((r) => requestAnimationFrame(() => setTimeout(r)));
    const t = performance.now();
    for (let i = 0; i < 1000; i++) host.appendChild(Object.assign(document.createElement(tag), { label: `cell ${i}` }));
    await Promise.all([...host.children].map((c) => c.componentOnReady()));
    const create = performance.now() - t;
    await new Promise((r) => requestAnimationFrame(() => setTimeout(r)));
    return create;
  }, tag);
}

async function change(page, write, times = 1) {
  return page.evaluate(async ([write, times]) => {
   let total = 0;
   for (let k = 0; k < times; k++) {
    const host = document.getElementById('cells');
    const shown = () => host.lastElementChild.shadowRoot.querySelector('b').textContent;
    const t = performance.now();
    const want = eval(write);
    // Microtasks first, so an update on one is not charged a timer's latency (both runtimes alike).
    for (let i = 0; i < 20 && shown() !== want; i++) await Promise.resolve();
    const deadline = t + 2000;
    while (shown() !== want) {
      if (performance.now() > deadline) throw new Error(`no update: shows ${shown()}, want ${want}`);
      await new Promise((r) => setTimeout(r, 0));
    }
    total += performance.now() - t;
    const first = host.firstElementChild.shadowRoot.querySelector('b').textContent;
    if (first !== want) throw new Error(`first cell shows ${first}, want ${want}`);
   }
   return total / times;
  }, [write, times]);
}

const results = {};
for (const [name, tag, write, rts, times = 1] of CASES) {
  for (const rt of rts) (results[name] ??= {})[rt] = { wall: [], cold: [], create: [] };
  for (let i = 0; i < RUNS; i++) {
    for (const rt of rts) { // runtimes interleaved run by run
      const { page } = pages[rt];
      const r = results[name][rt];
      if (r.error) continue;
      try {
        // A fresh page each run: Stencil 5.0.0-rc.19 keeps the signal bindings of removed cells
        // (see leak-probe.mjs), which would slow its later runs.
        await page.reload();
        await page.waitForFunction(() => customElements.get('bench-cell'));
        r.create.push(await fill(page, tag));
        r.cold.push(await change(page, write)); // first change on this page (always one write)
        for (let w = 0; w < 5; w++) await change(page, write); // warm-up
        r.wall.push(await change(page, write, times)); // warm
      } catch (e) { r.error = e.message.split('\n')[0]; }
    }
  }
}
const browserVersion = browser.version();
for (const { page, server } of Object.values(pages)) { await page.close(); server.close(); }
await browser.close();
write('signals', {
  runs: RUNS,
  ...meta(browserVersion),
  units: 'ms from the write until the first and last of 1,000 cells show it; warm = after 5 warm-up changes, first = first change on a fresh page; create = 1,000 cells to componentOnReady',
  rows: Object.entries(results).map(([name, byRt]) => ({
    name,
    ...Object.fromEntries(Object.entries(byRt).map(([rt, r]) => [rt, r.error ? { error: r.error } : {
      warm: { summary: summary(r.wall), samples: r.wall },
      first: { summary: summary(r.cold), samples: r.cold },
      create: { summary: summary(r.create), samples: r.create },
    }])),
  })),
});

const f = (x) => (x == null ? '–' : x.toFixed(2));
const cell = (r) => (!r ? 'n/a' : r.error ? `fails (${r.error})` : `${f(median(r.wall))} (first: ${f(median(r.cold))})`);
console.log(`| Case, 1,000 cells (median of ${RUNS}; ms from the write until every cell shows it, warm (first change on a fresh page)) | Stencil runtime | stencilrs runtime |`);
console.log('|---|---:|---:|');
for (const name of Object.keys(results)) console.log(`| ${name} | ${cell(results[name].stencil)} | ${cell(results[name].stencilrs)} |`);
console.log(`\n| Create 1,000 cells (median wall ms) | Stencil runtime | stencilrs runtime |\n|---|---:|---:|`);
const seen = new Set();
for (const [name, tag] of CASES) {
  if (seen.has(tag)) continue; seen.add(tag);
  const c = (rt) => { const r = results[name][rt]; return !r ? 'n/a' : r.error ? 'fails' : f(median(r.create)); };
  console.log(`| ${tag} | ${c('stencil')} | ${c('stencilrs')} |`);
}
console.log(`\nJS (whole page): Stencil ${sizes.stencil[0]} B (${sizes.stencil[1]} B gzip), stencilrs ${sizes.stencilrs[0]} B (${sizes.stencilrs[1]} B gzip)`);
