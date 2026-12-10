// @Prop vs @State vs @Signal() vs a signal passed to the template: what one change costs, on
// Stencil's runtime and on the stencilrs runtime. 1,000 cells, each showing its own number.
//   npx vite build --config bench/signals/vite.stencil.config.ts
//   npx vite build --config bench/signals/vite.stencilrs.config.ts
//   node bench/signals/members.mjs [runs] [--out file.json] [--preview] [--machine "text"]
// Per case, a fresh page; the change is made 6 times and the 6th is timed.
//   shown: ms from the write until the DOM shows it (includes waiting for a frame on a runtime
//          that renders in requestAnimationFrame, as Stencil's does).
//   work:  the same, minus that wait: from the start of the frame that applied it (or from the
//          write, when it was applied without waiting for a frame) to the last DOM change.
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { extname, join } from 'node:path';
import { chromium } from 'playwright';

import { meta, runs, summary, write } from './out.mjs';

const RUNS = runs(15);
const here = import.meta.dirname;
const serve = (dir) =>
  new Promise((resolve) => {
    const server = createServer((req, res) => {
      const path = join(dir, req.url.split('?')[0]);
      try { const body = readFileSync(path); res.writeHead(200, { 'content-type': extname(path) === '.js' ? 'text/javascript' : 'text/html' }).end(body); }
      catch { res.writeHead(404).end(); }
    });
    server.listen(0, () => resolve(server));
  });
const median = (xs) => [...xs].sort((a, b) => a - b)[xs.length >> 1];

// [label, tag, write(cell index i, value v) as page code, runtimes]
const KINDS = [
  ['@Prop (set on the element)', 'bench-cell', 'host.children[i].value = v', ['stencil', 'stencilrs']],
  ['@State (set on the instance)', 'bench-state-cell', 'inst[i].n = v', ['stencil', 'stencilrs']],
  ['@Signal() field (stencilrs signals)', 'bench-sigfield-cell', 'inst[i].n = v', ['stencilrs']],
  ['Stencil signal in the template', 'bench-own-live-cell', 'inst[i].n.value = v', ['stencil', 'stencilrs']],
  ['TC39 signal in the template', 'bench-own-tc39-cell', 'inst[i].n.set(v)', ['stencilrs']],
];
const SCOPES = [
  ['one cell changes', [999]],
  ['every cell changes', null],
];

const init = () => {
  // The start time of the frame callbacks run in, for `work`.
  const raf = window.requestAnimationFrame.bind(window);
  window.requestAnimationFrame = (cb) => raf((t) => { window.__frame ??= performance.now(); cb(t); });
};

const browser = await chromium.launch({ executablePath: process.env.CHROME ?? '/opt/pw-browsers/chromium', args: ['--headless=new'] });
const pages = {};
for (const rt of ['stencil', 'stencilrs']) {
  const server = await serve(join(here, `dist-${rt}`));
  const page = await browser.newPage();
  await page.addInitScript(init);
  pages[rt] = { page, url: `http://localhost:${server.address().port}/${rt}.html`, server };
}

async function once(page, url, tag, write, which) {
  await page.goto(url);
  await page.waitForFunction(() => customElements.get('bench-cell'));
  return page.evaluate(async ([tag, write, which]) => {
    const host = document.getElementById('cells');
    window.__inst = [];
    for (let i = 0; i < 1000; i++) host.appendChild(Object.assign(document.createElement(tag), { label: `cell ${i}` }));
    await Promise.all([...host.children].map((c) => c.componentOnReady()));
    await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 20)));
    // Instances in DOM order, found by label.
    const inst = [];
    for (const x of window.__inst) inst[Number(String(x.label).slice(5))] = x;
    const set = new Function('host', 'inst', 'i', 'v', write);
    const idx = which ?? [...Array(1000).keys()];
    const last = host.children[idx[idx.length - 1]].shadowRoot;
    const b = (i) => host.children[i].shadowRoot.querySelector('b').textContent;
    let out;
    for (let run = 1; run <= 6; run++) {
      const v = run * 10;
      let lastChange = 0;
      const mo = new MutationObserver(() => (lastChange = performance.now()));
      mo.observe(last, { subtree: true, childList: true, characterData: true });
      window.__frame = undefined;
      await Promise.resolve();
      window.__frame = undefined;
      const t = performance.now();
      for (const i of idx) set(host, inst, i, v);
      for (let k = 0; k < 20 && b(idx[idx.length - 1]) !== String(v); k++) await Promise.resolve();
      const deadline = t + 2000;
      while (b(idx[idx.length - 1]) !== String(v)) {
        if (performance.now() > deadline) throw new Error(`no update (${b(idx[idx.length - 1])})`);
        await new Promise((r) => setTimeout(r, 0));
      }
      const shown = performance.now() - t;
      await Promise.resolve();
      mo.disconnect();
      if (b(idx[0]) !== String(v)) throw new Error('first changed cell not updated');
      const from = window.__frame !== undefined && window.__frame > t ? window.__frame : t;
      out = { shown, work: (lastChange || performance.now()) - from };
      await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 10)));
    }
    return out;
  }, [tag, write, which]);
}

const rows = [];
for (const [scope, which] of SCOPES) {
  for (const [kind, tag, write, rts] of KINDS) {
    const r = { scope, kind };
    const acc = Object.fromEntries(rts.map((rt) => [rt, { shown: [], work: [] }]));
    for (let n = 0; n < RUNS; n++) {
      for (const rt of rts) {
        try {
          const m = await once(pages[rt].page, pages[rt].url, tag, write, which);
          acc[rt].shown.push(m.shown); acc[rt].work.push(m.work);
        } catch (e) { acc[rt].error = e.message.split('\n')[0]; }
      }
    }
    for (const rt of rts) r[rt] = acc[rt].error ? { error: acc[rt].error } : { shown: median(acc[rt].shown), work: median(acc[rt].work), raw: acc[rt] };
    rows.push(r);
  }
}
const browserVersion = browser.version();
for (const { page, server } of Object.values(pages)) { await page.close(); server.close(); }
await browser.close();
write('signals-members', {
  runs: RUNS,
  ...meta(browserVersion),
  units: 'ms for 1,000 cells; work = from the start of the frame (or microtask) that applied the change to the last DOM change; shown = from the write until the DOM shows it, including any wait for a frame',
  rows: rows.map((r) => ({
    scope: r.scope,
    kind: r.kind,
    ...Object.fromEntries(['stencil', 'stencilrs'].filter((rt) => r[rt]).map((rt) => [rt, r[rt].error ? { error: r[rt].error } : {
      work: { summary: summary(r[rt].raw.work), samples: r[rt].raw.work.map((x) => Number(x.toFixed(3))) },
      shown: { summary: summary(r[rt].raw.shown), samples: r[rt].raw.shown.map((x) => Number(x.toFixed(3))) },
    }])),
  })),
});

const f = (c) => (!c ? 'n/a' : c.error ? `fails (${c.error})` : `${c.work.toFixed(2)} (${c.shown.toFixed(1)})`);
console.log(`| 1,000 cells, median of ${RUNS}: work ms (shown ms) | Stencil runtime | stencilrs runtime |\n|---|---:|---:|`);
for (const r of rows) console.log(`| ${r.scope}: ${r.kind} | ${f(r.stencil)} | ${f(r.stencilrs)} |`);
