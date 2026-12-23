// The @Page app (pages/) under a slow network, per build mode (scripts/build-pages.mjs): what a cold visit of each page downloads and how long it takes until
// every custom element in it (shadow roots included) is defined and hydrated.
//   npm run bench:pages                          build the three modes, then measure
//   node bench-pages.mjs [--modes single,lazy] [--runs 5] [--kbps 1600] [--rtt 150] [--out bench-pages-out] [--shots]
// Writes <out>/results.md and <out>/results.json. After the timed runs, one unthrottled visit of the overlays page opens its select, sheet and alert, so a mode
// that is fast because something is missing fails the bench.
import { createServer } from 'node:http';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { extname, join, normalize, resolve } from 'node:path';
import { gzipSync } from 'node:zlib';
import { chromium } from 'playwright';
import { root } from './scripts/paths.mjs';

const args = process.argv.slice(2);
const opt = (name, def) => (args.includes(`--${name}`) ? args[args.indexOf(`--${name}`) + 1] : def);
const modes = opt('modes', 'single,lazy,page-aware').split(',');
const runs = Number(opt('runs', 5));
const kbps = Number(opt('kbps', 1600));
const rtt = Number(opt('rtt', 150));
const outDir = resolve(opt('out', join(root, 'bench-pages-out')));
mkdirSync(outDir, { recursive: true });

for (const mode of modes) {
  if (!existsSync(join(root, 'dist-pages', mode, 'pages/routes.json'))) {
    console.error(`dist-pages/${mode} is missing: node scripts/build-pages.mjs ${mode}`);
    process.exit(2);
  }
}

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml' };
const cache = new Map(); // file -> { raw, gz }
const serve = async (mode) => {
  const dir = join(root, 'dist-pages', mode);
  const { routes } = JSON.parse(readFileSync(join(dir, 'pages/routes.json'), 'utf8'));
  const pages = new Map(routes.flatMap((r) => Object.entries(r.shells).map(([hash, s]) => [s.path, join(dir, 'pages', r.key, `${hash}.html`)])));
  const server = createServer((req, res) => {
    const path = new URL(req.url, 'http://x').pathname;
    const file = pages.get(path) ?? normalize(join(dir, 'client', path));
    if ((!pages.has(path) && !file.startsWith(join(dir, 'client'))) || !existsSync(file) || !statSync(file).isFile()) return void res.writeHead(404).end('not found');
    let entry = cache.get(file);
    if (!entry) {
      const raw = readFileSync(file);
      cache.set(file, (entry = { raw, gz: gzipSync(raw, { level: 9 }) }));
    }
    res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream', 'content-encoding': 'gzip', 'content-length': entry.gz.length, 'cache-control': 'max-age=3600' }).end(entry.gz);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { server, origin: `http://127.0.0.1:${server.address().port}`, sizes: (path) => cache.get(pages.get(path) ?? join(dir, 'client', path)) };
};

// In the page: `__definedAt` is when the document last became complete, i.e. every custom element in it and in its shadow roots is defined (ion-*: and
// hydrated). A component that renders more elements makes it incomplete again. The prerendered page host is left out: `s-static` is never taken over, and
// an `s-rs` one is defined only when something wakes it (lazy define, docs/runtime.md), which on such a page is never.
const watch = () => {
  const complete = () => {
    if (document.readyState === 'loading') return false;
    let count = 0;
    const walk = (root) => {
      for (const e of root.querySelectorAll('*')) {
        if (e.localName.includes('-') && !e.hasAttribute('s-rs') && !e.hasAttribute('s-static')) {
          count++;
          if (!e.matches(':defined') || (e.localName.startsWith('ion-') && !e.classList.contains('hydrated'))) return false;
        }
        if (e.shadowRoot && !walk(e.shadowRoot)) return false;
      }
      return true;
    };
    return walk(document) && count > 0;
  };
  const tick = () => {
    if (!complete()) window.__definedAt = null;
    else window.__definedAt ??= performance.now();
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
};

// CHROME_PATH, else a preinstalled Chromium (as screens/run.mjs), else the one Playwright installed.
const executablePath = process.env.CHROME_PATH ?? (existsSync('/opt/pw-browsers/chromium') ? '/opt/pw-browsers/chromium' : undefined);
const browser = await chromium.launch({ executablePath });
const PAGES = ['/one', '/feed', '/overlays'];

const visit = async (site, path, throttled) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  const errors = [];
  const requests = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  page.on('request', (r) => r.url().startsWith(site.origin) && requests.push(new URL(r.url()).pathname));
  if (throttled) {
    const cdp = await context.newCDPSession(page);
    await cdp.send('Network.enable');
    await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: rtt, downloadThroughput: (kbps * 1000) / 8, uploadThroughput: (750 * 1000) / 8 });
  }
  await page.addInitScript(watch);
  await page.goto(site.origin + path, { waitUntil: 'load', timeout: 60000 });
  await page.waitForLoadState('networkidle', { timeout: 60000 });
  await page.waitForFunction(() => window.__definedAt != null, null, { timeout: 60000 }).catch(async (e) => {
    const missing = await page.evaluate(() => [...document.querySelectorAll('*')].filter((el) => el.localName.includes('-') && !el.hasAttribute('s-rs') && !el.hasAttribute('s-static') && (!el.matches(':defined') || !el.classList.contains('hydrated'))).map((el) => el.localName));
    throw new Error(`${path}: never complete; not hydrated in the light DOM: ${[...new Set(missing)].join(', ')}; errors: ${errors.join(' | ')}`, { cause: e });
  });
  return { context, page, errors, requests };
};

const median = (list) => [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)];
const results = [];
const failures = [];
for (const mode of modes) {
  const site = await serve(mode);
  for (const path of PAGES) {
    const samples = [];
    for (let i = 0; i < runs; i++) {
      const { context, page, errors, requests } = await visit(site, path, true);
      const js = requests.filter((p) => p.endsWith('.js'));
      samples.push({
        ms: await page.evaluate(() => window.__definedAt),
        requests: requests.length,
        jsRequests: js.length,
        jsRaw: js.reduce((n, p) => n + (site.sizes(p)?.raw.length ?? 0), 0),
        jsGzip: js.reduce((n, p) => n + (site.sizes(p)?.gz.length ?? 0), 0),
        ionTags: await page.evaluate(() => {
          const tags = new Set();
          const walk = (r) => r.querySelectorAll('*').forEach((e) => (e.localName.startsWith('ion-') && tags.add(e.localName), e.shadowRoot && walk(e.shadowRoot)));
          walk(document);
          return tags.size;
        }),
      });
      if (args.includes('--shots') && i === 0) await page.screenshot({ path: join(outDir, `${mode}${path.replace('/', '-')}.png`) });
      if (errors.length) failures.push(`${mode} ${path}: ${[...new Set(errors)].join(' | ')}`);
      await context.close();
    }
    const m = Object.fromEntries(Object.keys(samples[0]).map((k) => [k, median(samples.map((s) => s[k]))]));
    results.push({ mode, page: path, ...m, ms: Math.round(m.ms), samplesMs: samples.map((s) => Math.round(s.ms)) });
    console.log(`${mode} ${path}: ${Math.round(m.ms)} ms, ${(m.jsGzip / 1024).toFixed(1)} KB gzip JS, ${m.requests} requests`);
  }
  // The overlays work.
  const { context, page, errors } = await visit(site, '/overlays', false);
  let step = 'select';
  try {
    page.setDefaultTimeout(8000);
    const shown = (sel) => page.waitForSelector(`${sel}:not(.overlay-hidden)`);
    await page.locator('ion-select').click();
    await shown('ion-popover');
    await page.keyboard.press('Escape');
    await page.waitForSelector('ion-popover', { state: 'detached' });
    step = 'alert';
    await page.locator('#open-alert').click();
    await shown('ion-alert');
    await page.locator('ion-alert .alert-button').click();
    await page.waitForSelector('ion-alert', { state: 'detached' });
    step = 'sheet';
    await page.locator('#open-sheet').click();
    await shown('ion-modal');
  } catch (e) {
    failures.push(`${mode} overlays, ${step}: ${e.message.split('\n')[0]}`);
  }
  if (errors.length) failures.push(`${mode} overlays: ${[...new Set(errors)].join(' | ')}`);
  await context.close();
  site.server.close();
}
await browser.close();

const kb = (n) => (n / 1024).toFixed(1);
const md = [
  `Cold visit, ${kbps / 1000} Mbps / ${rtt} ms RTT (CDP), median of ${runs} runs. JS in KB; requests are all requests of the page (HTML, CSS, JS).`,
  '',
  '| page | ion tags | mode | JS raw KB | JS gzip KB | JS requests | requests | all defined (ms) |',
  '|---|---:|---|---:|---:|---:|---:|---:|',
  ...PAGES.flatMap((p) => results.filter((r) => r.page === p).map((r) => `| ${p} | ${r.ionTags} | ${r.mode} | ${kb(r.jsRaw)} | ${kb(r.jsGzip)} | ${r.jsRequests} | ${r.requests} | ${r.ms} |`)),
  '',
  ...(failures.length ? ['Failures:', ...failures.map((f) => `- ${f}`), ''] : []),
].join('\n');
writeFileSync(join(outDir, 'results.md'), md);
writeFileSync(join(outDir, 'results.json'), JSON.stringify({ network: { kbps, rtt }, runs, results, failures }, null, 2) + '\n');
console.log(`\n${md}\n${join(outDir, 'results.md')}`);
process.exit(failures.length ? 1 : 0);
