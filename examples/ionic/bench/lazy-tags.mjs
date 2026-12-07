// What a page pays for Ionic's JS: bytes requested and time to boot, for pages that use 1, 10 and 34 tags, in each build folder given.
//
//   node bench/lazy-tags.mjs [--builds dist-stencilrs-rt,dist-stencilrs-rt-lazy,dist-stencilrs-rt-lazy:preload] [--runs 7] [--throttle 4] [--mode md]
//
// Per build and page: JS requests and gzip bytes of them (each response compressed on the spot: the server sends plain files), the time until every
// defined ion-* element on the page has the `hydrated` class (from navigation start), and the script time (CDP ScriptDuration) of the median run.
// `<dir>:preload`: the page also carries the `modulepreload` links the plugin writes into an html entry (the tags the markup uses, with their `uses` and chunks).
// Chromium with CPU throttling (default 4x), files from localhost (no network delay). Median of --runs loads.
import { createServer } from 'node:http';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { extname, join, normalize, resolve } from 'node:path';
import { gzipSync } from 'node:zlib';
import { chromium } from 'playwright';
import { root } from '../scripts/paths.mjs';

const args = process.argv.slice(2);
const opt = (name, def) => (args.includes(`--${name}`) ? args[args.indexOf(`--${name}`) + 1] : def);
const builds = opt('builds', 'dist-stencilrs-rt,dist-stencilrs-rt-lazy').split(',');
const runs = Number(opt('runs', 7));
const throttle = Number(opt('throttle', 4));
const mode = opt('mode', 'md');
const dirs = Object.fromEntries(builds.map((b) => [b.split(':')[0], resolve(root, b.split(':')[0])]));

const item = (i) => `<ion-item><ion-label>Item ${i}</ion-label><ion-toggle slot="end"></ion-toggle></ion-item>`;
const pages = {
  '1 tag': '<ion-button>Go</ion-button>',
  '10 tags': `<ion-app><ion-header><ion-toolbar><ion-title>Title</ion-title></ion-toolbar></ion-header><ion-content><ion-list>${Array.from({ length: 20 }, (_, i) => item(i)).join('')}</ion-list><ion-button>Go</ion-button></ion-content></ion-app>`,
  // the `app-tabs` subset of the harness (vite.config.ts TABS_SUBSET), one of each
  '34 tags': `<ion-app><ion-header><ion-toolbar><ion-searchbar></ion-searchbar><ion-title>T</ion-title></ion-toolbar></ion-header><ion-content>
<ion-card><ion-card-header><ion-card-title>t</ion-card-title><ion-card-subtitle>s</ion-card-subtitle></ion-card-header><ion-card-content>c <ion-badge>1</ion-badge> <ion-chip>x</ion-chip> <ion-text>t</ion-text> <ion-skeleton-text animated></ion-skeleton-text> <ion-spinner></ion-spinner></ion-card-content></ion-card>
<ion-list><ion-item><ion-avatar slot="start"></ion-avatar><ion-label>L</ion-label><ion-note slot="end">n</ion-note></ion-item><ion-item><ion-input label="Input"></ion-input></ion-item><ion-item><ion-checkbox>Check</ion-checkbox></ion-item><ion-item><ion-toggle>Toggle</ion-toggle></ion-item>
<ion-item><ion-select label="Sel"><ion-select-option value="a">A</ion-select-option></ion-select></ion-item></ion-list><ion-button>Go<ion-ripple-effect></ion-ripple-effect></ion-button><ion-popover></ion-popover><ion-backdrop></ion-backdrop></ion-content>
<ion-tabs><ion-tab tab="a">A</ion-tab><ion-tab-bar slot="bottom"><ion-tab-button tab="a"><ion-label>A</ion-label></ion-tab-button></ion-tab-bar></ion-tabs></ion-app>`,
};

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml' };
const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"><path d="M64 64h384v384H64z"/></svg>';
// the plugin's preloadLinks (vite-lazy.js), for a build folder
const preloads = (b, body) => {
  const manifest = JSON.parse(readFileSync(join(dirs[b], 'components.json'), 'utf8'));
  const files = new Set();
  for (const m of body.matchAll(/<(ion-[a-z-]+)/g)) for (const t of [m[1], ...(manifest.uses[m[1]] ?? [])]) if (manifest.tags[t]) [manifest.tags[t], ...manifest.imports[manifest.tags[t]]].forEach((f) => files.add(f));
  return [...files].map((f) => `<link rel="modulepreload" href="/${b}/${f}">`).join('');
};
const pageHtml = (b, body, preload) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">${preload ? preloads(b, body) : ''}
<link rel="stylesheet" href="/${b}/css/core.css"><link rel="stylesheet" href="/${b}/css/normalize.css"><link rel="stylesheet" href="/${b}/css/structure.css"><link rel="stylesheet" href="/${b}/css/typography.css">
<script type="module" src="/${b}/ionic.js"></script></head><body>${body}</body></html>`;
const server = createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  if (u.pathname === '/page') return void res.writeHead(200, { 'content-type': 'text/html' }).end(pageHtml(u.searchParams.get('b'), pages[u.searchParams.get('page')], u.searchParams.get('preload') === '1'));
  const m = u.pathname.match(/^\/([^/]+)\/(.*)$/);
  const file = m && dirs[m[1]] ? normalize(join(dirs[m[1]], m[2])) : '';
  if (m && file.startsWith(dirs[m[1]]) && existsSync(file) && statSync(file).isFile()) return void res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' }).end(readFileSync(file));
  if (u.pathname.endsWith('.svg')) return void res.writeHead(200, { 'content-type': 'image/svg+xml' }).end(SVG);
  res.writeHead(404).end('not found');
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const origin = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH ?? '/opt/pw-browsers/chromium', args: ['--no-sandbox'] });
const median = (a) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];

const load = async (spec, name) => {
  const [b, flag] = spec.split(':');
  const ctx = await browser.newContext({ viewport: { width: 800, height: 600 } });
  const p = await ctx.newPage();
  const cdp = await ctx.newCDPSession(p);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: throttle });
  await cdp.send('Performance.enable');
  const js = [];
  const errors = [];
  p.on('pageerror', (e) => errors.push(String(e)));
  p.on('response', async (r) => {
    if (r.url().endsWith('.js')) js.push(r.body().then((buf) => [gzipSync(buf).length, buf.length]).catch(() => [0, 0]));
  });
  await p.addInitScript(() => localStorage.setItem('ionic-persist-config', JSON.stringify({ mode })));
  await p.goto(`${origin}/page?b=${b}&preload=${flag === 'preload' ? 1 : 0}&page=${encodeURIComponent(name)}`, { waitUntil: 'commit' });
  const ready = await p.waitForFunction(
    () => {
      const els = [...document.querySelectorAll('*')].filter((e) => e.localName.startsWith('ion-'));
      return els.length && els.every((e) => customElements.get(e.localName) && e.classList.contains('hydrated')) ? performance.now() : false;
    },
    undefined,
    { polling: 'raf', timeout: 30000 }
  );
  const ms = await ready.jsonValue();
  const metrics = Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map((m) => [m.name, m.value]));
  const sizes = await Promise.all(js);
  await ctx.close();
  return { ms, script: metrics.ScriptDuration * 1000, requests: sizes.length, gzip: sizes.reduce((a, b) => a + b[0], 0), raw: sizes.reduce((a, b) => a + b[1], 0), errors };
};

const rows = [];
for (const name of Object.keys(pages)) {
  for (const b of builds) {
    await load(b, name); // warm
    const r = [];
    for (let i = 0; i < runs; i++) r.push(await load(b, name));
    const med = median(r.map((x) => x.ms));
    const row = { page: name, build: b, requests: r[0].requests, kb: +(r[0].gzip / 1024).toFixed(1), rawKb: +(r[0].raw / 1024).toFixed(1), ready: Math.round(med), script: Math.round(median(r.map((x) => x.script))), errors: r.flatMap((x) => x.errors).length };
    rows.push(row);
    console.log(JSON.stringify(row));
  }
}
console.log(`\n| page | build | JS requests | JS gzip KB | JS raw KB | ready ms (${throttle}x) | script ms | errors |\n|---|---|---:|---:|---:|---:|---:|---:|`);
for (const r of rows) console.log(`| ${r.page} | ${r.build} | ${r.requests} | ${r.kb} | ${r.rawKb} | ${r.ready} | ${r.script} | ${r.errors} |`);
await browser.close();
server.close();
