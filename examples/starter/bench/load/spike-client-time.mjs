// Client time of the three variants of spike-lists.mjs in Chromium, interleaved loads (a fresh context each, order rotated per round), medians and
// IQR: main-thread script until interactive (CDP ScriptDuration), interactive (inline catcher's `rsinit`), first click on a card. Desktop and 4x CPU,
// no network throttling, gzip served.   node bench/load/spike-client-time.mjs [rounds=15]
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { extname, join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { chromium } from 'playwright';

const ROUNDS = +(process.argv[2] ?? 15);
const types = { '.html': 'text/html', '.js': 'text/javascript' };
const VARIANTS = ['default', 'ids', 'lists'];
const servers = {};
for (const v of VARIANTS) {
  const dir = join(import.meta.dirname, `../dist-load-v-${v}`);
  servers[v] = await new Promise((resolve) => {
    const s = createServer((req, res) => {
      try {
        const p = join(dir, req.url === '/' ? 'index.html' : req.url.split('?')[0]);
        res.writeHead(200, { 'content-type': types[extname(p)] ?? 'text/plain', 'content-encoding': 'gzip' }).end(gzipSync(readFileSync(p)));
      } catch {
        res.writeHead(404).end();
      }
    }).listen(0, () => resolve(s));
  });
}
const q = (xs, f) => [...xs].sort((a, b) => a - b)[Math.floor((xs.length - 1) * f)];
const browser = await chromium.launch({ args: ['--no-sandbox'] });
async function load(v, cpu) {
  const context = await browser.newContext();
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await cdp.send('Performance.enable');
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: cpu });
  await page.addInitScript(() => document.addEventListener('rsinit', () => (window.__interactive ??= performance.now())));
  await page.goto(`http://localhost:${servers[v].address().port}/`, { waitUntil: 'load' });
  await page.waitForFunction(() => window.__interactive, null, { timeout: 60000 });
  await page.evaluate(() => new Promise((r) => setTimeout(r, 300)));
  const interactive = await page.evaluate(() => window.__interactive);
  const metrics = Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map((x) => [x.name, x.value]));
  const box = await page.evaluate(() => {
    const b = document.querySelectorAll('button.like')[249];
    b.scrollIntoView({ block: 'center' });
    window.__t = null;
    document.addEventListener('click', (e) => (window.__start ??= e.timeStamp), { capture: true, once: true });
    new MutationObserver((_, mo) => ((window.__t = performance.now()), mo.disconnect())).observe(b, { subtree: true, characterData: true, childList: true });
    const r = b.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  });
  await page.mouse.click(box.x, box.y);
  await page.waitForFunction(() => window.__t, null, { timeout: 60000 });
  const click = await page.evaluate(() => window.__t - window.__start);
  await context.close();
  return { script: metrics.ScriptDuration * 1000, interactive, click };
}
for (const [name, cpu] of [['desktop', 1], ['4x CPU', 4]]) {
  const runs = Object.fromEntries(VARIANTS.map((v) => [v, []]));
  for (const v of VARIANTS) await load(v, cpu); // warm up
  for (let i = 0; i < ROUNDS; i++) for (let k = 0; k < 3; k++) { const v = VARIANTS[(i + k) % 3]; runs[v].push(await load(v, cpu)); }
  console.log(`\n${name} (${ROUNDS} interleaved loads each): median [IQR]`);
  for (const key of ['script', 'interactive', 'click']) {
    console.log(key.padEnd(12), VARIANTS.map((v) => { const xs = runs[v].map((r) => r[key]); return `${v} ${q(xs, 0.5).toFixed(1)} [${q(xs, 0.25).toFixed(1)}..${q(xs, 0.75).toFixed(1)}]`; }).join('   '));
  }
}
await browser.close();
process.exit(0);
