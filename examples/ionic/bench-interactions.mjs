// Issue #267: Ionic interaction speed on the stencilrs runtime (dist-stencilrs-rt) against the default Stencil runtime (dist-stencilrs).
//
//   npm run build:stencilrs && npm run build:stencilrs-rt
//   node bench-interactions.mjs [--runs 9] [--cpu 4] [--only toggle,modal] [--out file.json] [--builds stencilrs,stencilrs-rt]
//   node bench-interactions.mjs --profile toggle --builds stencilrs-rt     # CPU profile of one scenario: top self-time functions
//
// Each run is a fresh page in Chromium (executablePath /opt/pw-browsers/chromium) per (scenario, build); builds are interleaved per run. The page
// loads and hydrates unthrottled, then CDP Emulation.setCPUThrottlingRate applies and the step runs: a real mouse/keyboard event through CDP.
// Per step: `paint` = event timeStamp to the frame after its handlers (rAF + message), `eventTiming` = largest PerformanceEventTiming duration of
// the window (durationThreshold 16, so quieter events read 0), `script` / `task` / `style` / `layout` = CDP Performance metric deltas over the settle
// window, `longTasks` = count and total ms of PerformanceObserver 'longtask' entries in that window. Medians over the runs.
import { createServer } from 'node:http';
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { extname, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

process.env.TZ ??= 'UTC';
const here = fileURLToPath(new URL('.', import.meta.url));
const argv = process.argv.slice(2);
const opt = (name, def) => (argv.includes(`--${name}`) ? argv[argv.indexOf(`--${name}`) + 1] : def);
const RUNS = Number(opt('runs', 9));
const CPU = Number(opt('cpu', 4));
const ONLY = opt('only', '') ? opt('only').split(',') : null;
const PROFILE = opt('profile', null);
const OUT = opt('out', null);
const TRACE = argv.includes('--trace'); // with --profile: also a devtools.timeline trace of the step, summed by event name (native phases the JS profile calls (program))
const BUILDS = opt('builds', 'stencilrs,stencilrs-rt').split(',');
const DIRS = { stencilrs: 'dist-stencilrs', 'stencilrs-rt': 'dist-stencilrs-rt' };
// --extra name=dir: another build to serve (a copy of an earlier dist-stencilrs-rt, say), usable in --builds
if (opt('extra', null)) { const [n, d] = opt('extra').split('='); DIRS[n] = resolve(d); }

const ROWS = Number(opt('rows', 200));
const APPEND = Number(opt('append', 50)); // 50 for the measured scenario; --append 500 magnifies it for profiling
const items = (n, extra = '') => Array.from({ length: n }, (_, i) => `<ion-item id="r${i}"><ion-label>Row ${i} item label text</ion-label>${extra}</ion-item>`).join('');
const FILTER = `
  const rows = [...document.querySelectorAll('ion-item')];
  document.querySelector('ion-searchbar').addEventListener('ionInput', (e) => {
    const q = (e.detail.value || '').toLowerCase();
    for (const r of rows) r.hidden = !r.textContent.toLowerCase().includes(q);
  });`;
const RERENDER = `
  const all = Array.from({ length: ${ROWS} }, (_, i) => 'Row ' + i + ' item label text');
  const list = document.querySelector('ion-list');
  document.querySelector('ion-searchbar').addEventListener('ionInput', (e) => {
    const q = (e.detail.value || '').toLowerCase();
    list.innerHTML = all.filter((t) => t.toLowerCase().includes(q)).map((t) => '<ion-item><ion-label>' + t + '</ion-label></ion-item>').join('');
  });`;

// body: markup; script: page script run after the page hydrated; steps: [{ name, target (css, pierces shadow) | key, evt, settle }]
const SCENARIOS = {
  toggle: { body: `<ion-list>${items(ROWS, '<ion-toggle slot="end"></ion-toggle>')}</ion-list>`, steps: [{ name: 'toggle', target: `#r${ROWS >> 1} ion-toggle`, evt: 'click', settle: 600 }] },
  'searchbar-hidden': { body: `<ion-searchbar></ion-searchbar><ion-list>${items(ROWS)}</ion-list>`, script: FILTER, steps: [{ name: 'type', focus: 'ion-searchbar input', key: '1', evt: 'input', settle: 600 }] },
  'searchbar-rerender': { body: `<ion-searchbar></ion-searchbar><ion-list>${items(ROWS)}</ion-list>`, script: RERENDER, steps: [{ name: 'type', focus: 'ion-searchbar input', key: '1', evt: 'input', settle: 800 }] },
  modal: {
    body: `<button id="open">open</button><button id="close">close</button><ion-modal id="m"><ion-content><ion-list>${items(20)}</ion-list></ion-content></ion-modal>`,
    script: `open.onclick = () => m.present(); close.onclick = () => m.dismiss();`,
    steps: [{ name: 'open', target: '#open', evt: 'click', settle: 1300 }, { name: 'close', target: '#close', evt: 'click', settle: 1000 }],
  },
  popover: {
    body: `<button id="open">open</button><button id="close">close</button><ion-popover id="p"><ion-content><ion-list>${items(8)}</ion-list></ion-content></ion-popover>`,
    script: `open.onclick = () => p.present(); close.onclick = () => p.dismiss();`,
    steps: [{ name: 'open', target: '#open', evt: 'click', settle: 1000 }, { name: 'close', target: '#close', evt: 'click', settle: 800 }],
  },
  alert: {
    body: `<button id="open">open</button><button id="close">close</button>`,
    script: `let a; open.onclick = async () => { a = document.createElement('ion-alert'); Object.assign(a, { header: 'Alert', message: 'Message text', buttons: ['Cancel', 'OK'] }); document.body.append(a); await a.present(); }; close.onclick = () => a.dismiss();`,
    steps: [{ name: 'open', target: '#open', evt: 'click', settle: 1000 }, { name: 'close', target: '#close', evt: 'click', settle: 800 }],
  },
  segment: {
    body: `<ion-segment value="a">${['a', 'b', 'c', 'd'].map((v) => `<ion-segment-button value="${v}"><ion-label>Seg ${v}</ion-label></ion-segment-button>`).join('')}</ion-segment>`,
    steps: [{ name: 'switch', target: 'ion-segment-button[value=c]', evt: 'click', settle: 600 }],
  },
  tabs: {
    body: `<ion-tabs style="height:500px;position:relative">${['one', 'two', 'three'].map((t) => `<ion-tab tab="${t}"><ion-list>${items(30)}</ion-list></ion-tab>`).join('')}<ion-tab-bar slot="bottom">${['one', 'two', 'three'].map((t) => `<ion-tab-button tab="${t}"><ion-label>${t}</ion-label></ion-tab-button>`).join('')}</ion-tab-bar></ion-tabs>`,
    steps: [{ name: 'switch', target: 'ion-tab-button[tab=two]', evt: 'click', settle: 800 }],
  },
  append50: {
    body: `<button id="go">append</button><ion-list id="l">${items(20)}</ion-list>`,
    script: `go.onclick = () => { const t = document.createElement('template'); t.innerHTML = Array.from({ length: ${APPEND} }, (_, i) => '<ion-item><ion-label>New ' + i + '</ion-label><ion-note slot="end">n</ion-note></ion-item>').join(''); l.append(t.content); };`,
    steps: [{ name: 'append', target: '#go', evt: 'click', settle: 1200 }, { name: 'append-again', target: '#go', evt: 'click', settle: 1200 }],
  },
  // paint is the time from the click to the first frame with the calendar's days in it (`ready`), not to the next frame
  'datetime-mount': {
    body: `<button id="go">mount</button><div id="host"></div>`,
    script: `go.onclick = (e) => { const t0 = e.timeStamp; const dt = document.createElement('ion-datetime'); dt.presentation = 'date'; dt.value = '2026-12-07'; host.append(dt);
      const wait = () => dt.shadowRoot?.querySelector('.calendar-day') ? requestAnimationFrame(() => { const c = new MessageChannel(); c.port1.onmessage = () => { window.__ready = performance.now() - t0; }; c.port2.postMessage(0); }) : requestAnimationFrame(wait); wait(); };`,
    steps: [{ name: 'mount', target: '#go', evt: 'click', ready: true, settle: 1500 }],
  },
  datetime: {
    body: `<ion-datetime presentation="date" value="2026-12-07"></ion-datetime>`,
    steps: [{ name: 'next-month', target: 'ion-datetime .calendar-next-prev ion-button:last-child', evt: 'click', settle: 1000 }],
  },
  accordion: {
    body: `<ion-accordion-group>${[1, 2, 3].map((n) => `<ion-accordion value="a${n}"><ion-item slot="header"><ion-label>Header ${n}</ion-label></ion-item><div slot="content" style="padding:16px">Content ${n}. Lorem ipsum dolor sit amet.</div></ion-accordion>`).join('')}</ion-accordion-group>`,
    steps: [{ name: 'expand', target: 'ion-accordion[value=a2] ion-item', evt: 'click', settle: 900 }],
  },
};

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json' };
const pageHtml = (build, sc) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="stylesheet" href="/${build}/css/core.css"><link rel="stylesheet" href="/${build}/css/normalize.css"><link rel="stylesheet" href="/${build}/css/structure.css"><link rel="stylesheet" href="/${build}/css/typography.css"><link rel="stylesheet" href="/${build}/css/ionic.bundle.css">
<script type="module" src="/${build}/ionic.js"></script><style>body{margin:0;position:static;overflow:auto;contain:none}button{margin:4px}</style></head>
<body>${sc.body}</body></html>`;
const server = createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  const [, build, ...rest] = url.pathname.split('/');
  if (build === 'page') {
    res.writeHead(200, { 'content-type': 'text/html' }).end(pageHtml(url.searchParams.get('b'), SCENARIOS[url.searchParams.get('s')]));
    return;
  }
  const dir = resolve(here, DIRS[build] ?? 'none');
  const file = normalize(join(dir, rest.join('/')));
  if (!DIRS[build] || !file.startsWith(dir) || !existsSync(file) || !statSync(file).isFile()) return void res.writeHead(404).end();
  res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' }).end(readFileSync(file));
});
await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
const origin = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium' });

const median = (a) => { const s = [...a].sort((x, y) => x - y); const n = s.length; return n ? (n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2) : 0; };
const metricsOf = async (cdp) => Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map((m) => [m.name, m.value]));

// installed before any page script: Event Timing + long tasks + the paint measure
const INSTRUMENT = `(() => {
  window.__ev = []; window.__lt = []; window.__paint = null;
  new PerformanceObserver((l) => { for (const e of l.getEntries()) __ev.push(e.duration); }).observe({ type: 'event', durationThreshold: 16, buffered: true });
  new PerformanceObserver((l) => { for (const e of l.getEntries()) __lt.push(e.duration); }).observe({ type: 'longtask', buffered: true });
  window.__arm = (type) => {
    __paint = null;
    const h = (e) => { removeEventListener(type, h, true); const t0 = e.timeStamp; requestAnimationFrame(() => { const c = new MessageChannel(); c.port1.onmessage = () => { __paint = performance.now() - t0; }; c.port2.postMessage(0); }); };
    addEventListener(type, h, true);
  };
})();`;

async function hydrated(page) {
  await page.waitForFunction(() => {
    window.__dbg = [...document.querySelectorAll("*")].filter((e) => e.tagName.startsWith("ION-") && customElements.get(e.localName) && !e.classList.contains("hydrated")).slice(0, 3).map((e) => e.outerHTML.slice(0, 120));
    const els = [...document.querySelectorAll('*')].filter((e) => e.tagName.startsWith('ION-') && customElements.get(e.localName));
    return els.every((e) => e.classList.contains('hydrated'));
  }, null, { timeout: 30000 }).catch(async (e) => { console.log(await page.evaluate(() => [location.href, document.querySelectorAll("*").length, window.__dbg])); throw e; });
  await page.evaluate(() => new Promise((r) => setTimeout(() => requestAnimationFrame(() => requestAnimationFrame(r)), 400)));
}

async function point(page, sel) {
  const loc = page.locator(sel).first();
  await loc.waitFor({ state: 'attached', timeout: 10000 });
  await loc.evaluate((e) => e.scrollIntoView({ block: 'center' }));
  await page.waitForTimeout(100);
  const b = await loc.boundingBox();
  if (!b) throw new Error(`no box for ${sel}`);
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
}

async function runOnce(build, name, profile) {
  const sc = SCENARIOS[name];
  const context = await browser.newContext({ viewport: { width: 820, height: 1000 } });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.addInitScript(INSTRUMENT);
  await page.goto(`${origin}/page?b=${build}&s=${name}`);
  await page.evaluate(() => customElements.whenDefined('ion-toggle'));
  await hydrated(page);
  if (sc.script) await page.evaluate(sc.script);
  const cdp = await context.newCDPSession(page);
  await cdp.send('Performance.enable');
  const out = {};
  for (const step of sc.steps) {
    // positions and focus first, unthrottled
    const pt = step.target ? await point(page, step.target) : null;
    if (step.focus) await page.locator(step.focus).first().focus();
    await page.waitForTimeout(150);
    await page.evaluate((t) => { __ev.length = 0; __lt.length = 0; window.__ready = null; __arm(t); }, step.evt);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: CPU });
    if (profile) { await cdp.send('Profiler.enable'); await cdp.send('Profiler.setSamplingInterval', { interval: 100 }); await cdp.send('Profiler.start'); }
    if (TRACE) await browser.startTracing(page, { categories: ['devtools.timeline', 'disabled-by-default-devtools.timeline'] });
    const m0 = await metricsOf(cdp);
    if (pt) { await page.mouse.move(pt.x, pt.y); await page.mouse.down(); await page.mouse.up(); } else await page.keyboard.press(step.key);
    await page.waitForTimeout(step.settle);
    const m1 = await metricsOf(cdp);
    const trace = TRACE ? JSON.parse((await browser.stopTracing()).toString()) : null;
    const prof = profile ? (await cdp.send('Profiler.stop')).profile : null;
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
    const d = await page.evaluate((ready) => ({ paint: ready ? window.__ready : __paint, ev: [...__ev], lt: [...__lt] }), !!step.ready);
    const ms = (k) => (m1[k] - m0[k]) * 1000;
    out[step.name] = {
      paint: d.paint, eventTiming: d.ev.length ? Math.max(...d.ev) : 0, script: ms('ScriptDuration'), task: ms('TaskDuration'), style: ms('RecalcStyleDuration'), layout: ms('LayoutDuration'),
      longTasks: d.lt.length, longTaskMs: d.lt.reduce((a, b) => a + b, 0), prof, trace,
    };
  }
  if (errors.length) out.errors = errors;
  await context.close();
  return out;
}

function topSelf(profile, n = 30) {
  const byId = new Map(profile.nodes.map((x) => [x.id, x]));
  const self = new Map();
  const dt = profile.timeDeltas;
  profile.samples.forEach((id, i) => self.set(id, (self.get(id) ?? 0) + (dt[i] ?? 0)));
  const agg = new Map();
  for (const [id, t] of self) {
    const cf = byId.get(id).callFrame;
    const key = `${cf.functionName || '(anon)'} ${cf.url.split('/').pop()}:${cf.lineNumber + 1}`;
    agg.set(key, (agg.get(key) ?? 0) + t);
  }
  return [...agg].sort((a, b) => b[1] - a[1]).slice(0, n).map(([k, t]) => `${(t / 1000).toFixed(1).padStart(8)} ms  ${k}`);
}

const names = Object.keys(SCENARIOS).filter((s) => !ONLY || ONLY.includes(s));
if (PROFILE) {
  for (const b of BUILDS) {
    const r = await runOnce(b, PROFILE, true);
    for (const [step, v] of Object.entries(r)) if (v.prof) { console.log(`\n== ${b} / ${PROFILE} / ${step} (cpu x${CPU}, self time as sampled, throttled wall ms)`); console.log(topSelf(v.prof).join('\n')); writeFileSync(`/tmp/prof-${b}-${PROFILE}-${step}.cpuprofile`, JSON.stringify(v.prof)); if (v.trace) { const ev = v.trace.traceEvents ?? v.trace; const main = ev.find((x) => x.name === 'thread_name' && x.args?.name === 'CrRendererMain'); const sum = {}; for (const e of ev) if (e.ph === 'X' && e.dur && (!main || (e.tid === main.tid && e.pid === main.pid))) sum[e.name] = (sum[e.name] ?? 0) + e.dur / 1000; console.log('  renderer main thread, ms by event name (nested events overlap):'); console.log(Object.entries(sum).sort((x, y) => y[1] - x[1]).slice(0, 14).map(([k, t]) => `${t.toFixed(1).padStart(9)}  ${k}`).join('\n')); } }
  }
  await browser.close(); server.close(); process.exit(0);
}

const raw = {};
for (let i = 0; i < RUNS; i++) {
  for (const name of names) {
    for (const b of BUILDS) {
      const r = await runOnce(b, name, false);
      for (const [step, v] of Object.entries(r)) {
        if (step === 'errors') { console.log(`  page errors ${b}/${name}: ${v.join('; ')}`); continue; }
        ((raw[name] ??= {})[step] ??= {})[b] ??= [];
        raw[name][step][b].push(v);
      }
    }
  }
  console.log(`run ${i + 1}/${RUNS} done (load ${(await import('node:os')).loadavg().map((x) => x.toFixed(1)).join(' ')})`);
}
const KEYS = ['paint', 'eventTiming', 'script', 'task', 'style', 'layout', 'longTasks', 'longTaskMs'];
const summary = {};
for (const [name, steps] of Object.entries(raw)) for (const [step, byBuild] of Object.entries(steps)) for (const [b, list] of Object.entries(byBuild)) {
  (summary[`${name}/${step}`] ??= {})[b] = Object.fromEntries(KEYS.map((k) => [k, +median(list.map((x) => x[k] ?? 0)).toFixed(1)]));
}
const f = (v) => v.toFixed(1);
console.log(`\nmedian of ${RUNS} runs, cpu x${CPU}, ms (paint | eventTiming | script | task | style+layout | long tasks n/ms)`);
console.log(`${'scenario/step'.padEnd(28)}${BUILDS.map((b) => b.padEnd(46)).join('')}`);
for (const [k, byBuild] of Object.entries(summary)) {
  console.log(k.padEnd(28) + BUILDS.map((b) => { const s = byBuild[b]; return s ? `${f(s.paint)} | ${f(s.eventTiming)} | ${f(s.script)} | ${f(s.task)} | ${f(s.style + s.layout)} | ${s.longTasks}/${f(s.longTaskMs)}`.padEnd(46) : ''.padEnd(46); }).join(''));
}
if (OUT) writeFileSync(OUT, JSON.stringify({ date: new Date().toISOString(), cpu: CPU, runs: RUNS, builds: BUILDS, chromium: browser.version(), summary, raw }, null, 1));
await browser.close();
server.close();
