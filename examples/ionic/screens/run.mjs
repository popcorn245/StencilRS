// Real Ionic app screens on the stencilrs runtime, driven in Chromium at phone size, on the default runtime build and on ours.
//
//   npm run build:stencilrs && npm run build:stencilrs-rt && npm run build:stencilrs-rt-lazy
//   node screens/run.mjs [--screens tabs,signin,settings,overlays,feed] [--mode ios|md] [--builds ref,rt,lazy]
//        [--out screens/out] [--animated] [--max-diff 0.1] [--jobs 2] [--copy <dir>]
//
// Each screen (screens/<name>/index.html + app.js, plain HTML and vanilla JS, Ionic's web components are the UI) is served
// against each build, in ios and md, at 390x844. screens/<name>/steps.mjs lists the steps (clicks, typing, selecting, overlays,
// navigation, swipes, a pull to refresh, scrolling). After every step the runner records console / page errors, takes a screenshot,
// and runs the step's DOM assertions; `state` (a small JSON the step returns) is compared across builds. Builds:
//   ref  = dist-stencilrs (default runtime, the reference)   rt = dist-stencilrs-rt (our runtime)   lazy = dist-stencilrs-rt-lazy (ours, per-tag loading)
//   dlazy = dist-stencilrs-lazy (default runtime, per-tag loading; not run unless `--builds` names it)
// rt and lazy are compared to ref: pixel diff (YIQ, as check/rt-parity.mjs, computed in Chromium), state equality, errors only they have,
// assertions that fail only on them. Writes <out>/report.md, results.json and <out>/<screen>/<mode>/<step>/*.png. Animations are off
// (`ionic:animated=false`) so screenshots are stable; --animated turns them on (pixel diffs then include in-flight frames).
import { createServer } from 'node:http';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync, cpSync } from 'node:fs';
import { extname, join, normalize, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright';
import { root } from '../scripts/paths.mjs';
import { hydrated, settle } from './lib.mjs';

const args = process.argv.slice(2);
const opt = (name, def) => (args.includes(`--${name}`) ? args[args.indexOf(`--${name}`) + 1] : def);
const flag = (name) => args.includes(`--${name}`);
const here = join(root, 'screens');
const outDir = resolve(opt('out', join(here, 'out')));
const allScreens = ['tabs', 'signin', 'settings', 'overlays', 'feed'];
const screens = opt('screens', '') ? opt('screens', '').split(',') : allScreens;
const modes = opt('mode', '') ? [opt('mode', '')] : ['ios', 'md'];
const BUILD_DIRS = { ref: 'dist-stencilrs', rt: 'dist-stencilrs-rt', lazy: 'dist-stencilrs-rt-lazy', dlazy: 'dist-stencilrs-lazy' };
const builds = (opt('builds', 'ref,rt,lazy')).split(',');
const maxDiff = Number(opt('max-diff', 0.1));
const jobs = Number(opt('jobs', 2));
const animated = flag('animated');
const W = 390, H = 844;
for (const b of builds) if (!existsSync(join(root, BUILD_DIRS[b], 'ionic.js'))) { console.error(`${BUILD_DIRS[b]} has no ionic.js: npm run build:${{ ref: 'stencilrs', rt: 'stencilrs-rt', lazy: 'stencilrs-rt-lazy', dlazy: 'stencilrs-lazy' }[b]}`); process.exit(2); }
if (!builds.includes('ref')) { console.error('the reference build (ref) is required'); process.exit(2); }

rmSync(outDir, { recursive: true, force: true });
mkdirSync(outDir, { recursive: true });

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml' };
const send = (res, file) => {
  if (!existsSync(file) || !statSync(file).isFile()) return void res.writeHead(404).end('not found');
  res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-store' }).end(readFileSync(file));
};
// /b/<build>/<screen>/  -> the screen's index.html with the build's CSS and ionic.js injected; /b/<build>/<screen>/x.js -> the screen's file;
// /b/<build>/build/... -> the build folder; /shared/... -> screens/_shared
const server = createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  const safe = (base, rel) => { const f = normalize(join(base, rel)); return f.startsWith(base) ? f : '/nonexistent'; };
  let m;
  if ((m = u.pathname.match(/^\/b\/(\w+)\/build\/(.*)$/))) return send(res, safe(join(root, BUILD_DIRS[m[1]]), m[2]));
  if ((m = u.pathname.match(/^\/b\/(\w+)\/(\w+)\/(.*)$/))) {
    const [, b, screen, rel] = m;
    if (rel === '' || rel === 'index.html') {
      const html = readFileSync(join(here, screen, 'index.html'), 'utf8').replace('<!--IONIC-->', `<link rel="icon" href="data:," /><link rel="stylesheet" href="/b/${b}/build/css/ionic.bundle.css" /><link rel="stylesheet" href="/b/${b}/build/css/palettes/dark.class.css" /><style>*{caret-color:transparent!important}${animated ? '' : '*,*::before,*::after{animation:none!important;transition:none!important}'}</style><script type="module" src="/b/${b}/build/ionic.js"></script>`);
      return void res.writeHead(200, { 'content-type': 'text/html', 'cache-control': 'no-store' }).end(html);
    }
    return send(res, safe(join(here, screen), rel));
  }
  if (u.pathname.startsWith('/shared/')) return send(res, safe(join(here, '_shared'), u.pathname.slice('/shared/'.length)));
  res.writeHead(404).end('not found');
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const origin = `http://127.0.0.1:${server.address().port}`;

const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH ?? '/opt/pw-browsers/chromium' });
const slug = (s) => s.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').toLowerCase();

// One run of one screen in one build and mode: every step's screenshot, errors, assertions and state.
const runOne = async (screen, mode, b, mod) => {
  const ctx = await browser.newContext({ viewport: { width: W, height: H }, deviceScaleFactor: 1, reducedMotion: animated ? 'no-preference' : 'reduce' });
  const page = await ctx.newPage();
  page.setDefaultTimeout(5000);
  let errors = [];
  const bare = (s) => String(s).split('\n')[0].replaceAll(origin, '').replace(/\/b\/\w+\//g, '/b/X/');
  page.on('pageerror', (e) => errors.push(`pageerror: ${bare(e.message)}`));
  page.on('console', (m) => ['error', 'warning'].includes(m.type()) && errors.push(`console.${m.type()}: ${bare(m.text())}`));
  page.on('requestfailed', (r) => errors.push(`request failed: ${bare(r.url())}`));
  page.on('response', (r) => r.status() >= 400 && errors.push(`HTTP ${r.status()}: ${bare(r.url())}`));
  const steps = [];
  try {
    await page.goto(`${origin}/b/${b}/${screen}/?ionic:mode=${mode}&ionic:animated=${animated}${mod.query ? `&${mod.query}` : ''}`, { waitUntil: 'load' });
    await hydrated(page).catch((e) => errors.push(`harness: not every ion-* hydrated: ${bare(e.message)}`));
    await settle(page, 600);
  } catch (e) {
    errors.push(`harness: load failed: ${bare(e.message)}`);
  }
  for (const [i, step] of mod.steps.entries()) {
    const rec = { name: step.name, errors: [], ok: [], state: null, shot: null };
    try {
      if (step.run) await step.run(page);
    } catch (e) {
      rec.ok.push([false, `step action threw: ${bare(e.message).slice(0, 420).replace(/\s+/g, ' ')}`]);
    }
    await page.waitForTimeout(150);
    try {
      const r = await step.check(page);
      rec.ok.push(...r.ok);
      rec.state = r.state;
    } catch (e) {
      rec.ok.push([false, `step check threw: ${bare(e.message).slice(0, 220)}`]);
    }
    // scoped (non-shadow) components: every node a component renders carries its `sc-<tag>-<mode>` class; list the descendants of a scoped host that lack it
    // (slotted app nodes lack it by design, so only the difference to the reference build is reported)
    rec.scopeMisses = await page.evaluate(() => {
      const out = new Set();
      for (const host of document.querySelectorAll('[class*="sc-ion-"]')) {
        const sc = [...host.classList].find((c) => /^sc-ion-.*-h$/.test(c))?.replace(/-h$/, '');
        if (!sc) continue;
        for (const e of host.querySelectorAll('*')) if (!e.closest('[slot]') && !(e.className.baseVal ?? e.className).toString().includes('sc-ion-')) out.add(`${host.localName} > ${e.localName}.${(e.className.baseVal ?? e.className).toString().split(' ').join('.')}`);
      }
      return [...out].sort();
    }).catch(() => []);
    const dir = join(outDir, screen, mode, `${String(i + 1).padStart(2, '0')}-${slug(step.name)}`);
    mkdirSync(dir, { recursive: true });
    if (process.env.SCREENS_EVAL) console.log(`eval ${screen} ${mode} ${b} step ${i + 1}: ${JSON.stringify(await page.evaluate(process.env.SCREENS_EVAL).catch((e) => String(e)))}`); // debugging aid: print an expression after every step
    rec.shot = join(dir, `${b}.png`);
    rec.png = await page.screenshot({ path: rec.shot, caret: 'hide' }).catch(() => null);
    rec.errors = errors;
    errors = [];
    steps.push(rec);
  }
  await ctx.close();
  return { steps, loadErrors: errors };
};

// Pixel diff in Chromium (YIQ delta, threshold 0.1, as rt-parity): count + a ref|other|diff PNG.
const cmp = await browser.newPage();
await cmp.setContent('<canvas></canvas>');
const compare = (a64, b64) =>
  cmp.evaluate(async ([a, b, w, h]) => {
    const load = (s) => new Promise((res, rej) => Object.assign(new Image(), { onload() { res(this); }, onerror: rej, src: `data:image/png;base64,${s}` }));
    const px = (img) => { const c = new OffscreenCanvas(w, h); const g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(img, 0, 0); return g.getImageData(0, 0, w, h); };
    const [ia, ib] = await Promise.all([load(a), load(b)]);
    const da = px(ia), db = px(ib);
    const out = new OffscreenCanvas(w * 3, h);
    const g = out.getContext('2d');
    g.drawImage(ia, 0, 0); g.drawImage(ib, w, 0);
    const diff = g.createImageData(w, h);
    const yiq = (r, gg, bb) => [0.29889531 * r + 0.58662247 * gg + 0.11448223 * bb, 0.59597799 * r - 0.2741761 * gg - 0.32180189 * bb, 0.21147017 * r - 0.52261711 * gg + 0.31114694 * bb];
    let n = 0;
    for (let i = 0; i < w * h * 4; i += 4) {
      const [y1, i1, q1] = yiq(da.data[i], da.data[i + 1], da.data[i + 2]);
      const [y2, i2, q2] = yiq(db.data[i], db.data[i + 1], db.data[i + 2]);
      const d = 0.5053 * (y1 - y2) ** 2 + 0.299 * (i1 - i2) ** 2 + 0.1957 * (q1 - q2) ** 2;
      if (d > 35215 * 0.01) (n++, diff.data.set([255, 0, 0, 255], i));
      else diff.data.set([255 - (255 - y1) * 0.2, 255 - (255 - y1) * 0.2, 255 - (255 - y1) * 0.2, 255], i);
    }
    g.putImageData(diff, w * 2, 0);
    const buf = new Uint8Array(await (await out.convertToBlob({ type: 'image/png' })).arrayBuffer());
    let s = '';
    for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode(...buf.subarray(i, i + 0x8000));
    return { n, png: btoa(s) };
  }, [a64, b64, W, H]);

const results = [];
const queue = screens.flatMap((screen) => modes.map((mode) => ({ screen, mode })));
const t0 = performance.now();
let qi = 0;
await Promise.all(Array.from({ length: jobs }, async () => {
  while (qi < queue.length) {
    const { screen, mode } = queue[qi++];
    const mod = await import(pathToFileURL(join(here, screen, 'steps.mjs')).href).then((m) => ({ steps: m.default, query: m.query }));
    const runs = Object.fromEntries(await Promise.all(builds.map(async (b) => [b, await runOne(screen, mode, b, mod)])));
    const rows = [];
    const seenMiss = new Set(); // a scope-class miss is reported at the first step that shows it (inline overlays stay in the DOM)
    for (const [i, step] of mod.steps.entries()) {
      const row = { step: step.name, dir: `${screen}/${mode}/${String(i + 1).padStart(2, '0')}-${slug(step.name)}`, builds: {} };
      const ref = runs.ref.steps[i];
      for (const b of builds) {
        const r = runs[b].steps[i];
        const o = { failed: r.ok.filter(([ok]) => !ok).map(([, w]) => w), passed: r.ok.filter(([ok]) => ok).length, errors: [...new Set(r.errors)], state: JSON.stringify(r.state) };
        if (b !== 'ref') {
          o.stateDiffers = o.state !== JSON.stringify(ref.state);
          o.newErrors = o.errors.filter((e) => !ref.errors.map((x) => x.replace(/\/b\/X\/build\/[^ )]*/g, '')).includes(e.replace(/\/b\/X\/build\/[^ )]*/g, '')));
          o.newScopeMisses = (r.scopeMisses ?? []).filter((x) => !ref.scopeMisses.includes(x) && !seenMiss.has(`${b}|${x}`));
          for (const x of o.newScopeMisses) seenMiss.add(`${b}|${x}`);
          o.onlyFails = o.failed.filter((w) => !ref.ok.some(([ok, w2]) => !ok && w2.replace(/\d+/g, 'N') === w.replace(/\d+/g, 'N')));
          if (r.png && ref.png) {
            const { n, png } = await compare(ref.png.toString('base64'), r.png.toString('base64'));
            o.diffPct = (n / (W * H)) * 100;
            if (n) writeFileSync(join(outDir, row.dir, `diff-${b}.png`), Buffer.from(png, 'base64'));
          } else o.diffPct = null;
        }
        row.builds[b] = o;
      }
      rows.push(row);
    }
    results.push({ screen, mode, rows, loadErrors: Object.fromEntries(builds.map((b) => [b, runs[b].loadErrors])) });
    const bad = rows.filter((r) => builds.some((b) => b !== 'ref' && (r.builds[b].newErrors.length || r.builds[b].newScopeMisses.length || r.builds[b].onlyFails.length || r.builds[b].stateDiffers || (r.builds[b].diffPct ?? 100) > maxDiff))).length;
    const refFail = rows.filter((r) => r.builds.ref.failed.length).length;
    console.log(`${bad ? 'DIFF' : 'ok  '} ${screen} ${mode}: ${rows.length} steps, ${bad} differ from ref, ${refFail} fail on ref too`);
  }
}));
await browser.close();
server.close();

// ---- report
results.sort((a, b) => allScreens.indexOf(a.screen) - allScreens.indexOf(b.screen) || a.mode.localeCompare(b.mode));
const secs = ((performance.now() - t0) / 1000).toFixed(0);
const md = [];
md.push('# Ionic app screens: default runtime vs the stencilrs runtime', '');
md.push(`${screens.length} screens x ${modes.join(', ')} x builds ${builds.map((b) => `\`${BUILD_DIRS[b]}\``).join(', ')}; Chromium ${W}x${H}, deviceScaleFactor 1, animations ${animated ? 'on' : 'off'}, ${secs}s. Pixel threshold ${maxDiff}% of the screenshot.`, '');
md.push('Legend: `a/b` = assertions passed/total; diff = % of pixels differing from the reference build; state = the step\'s DOM state equals the reference\'s; err = console/page errors not seen on the reference.', '');
md.push('Known difference (not an rt bug): in ios the default-runtime build lacks `toolbar-searchbar` on an `ion-toolbar` holding an `ion-searchbar` (the searchbar\'s first `ionStyle` is lost, README "Known differences"), so its toolbar is 6px taller; every feed ios step after the first shows that offset as a pixel diff.', '');
const cell = (o, tot) => (o ? `${o.passed}/${o.passed + o.failed.length}` : '');
const flagged = [];
for (const r of results) {
  md.push(`## ${r.screen} (${r.mode})`, '');
  const others = builds.filter((b) => b !== 'ref');
  md.push(`| # | step | ref | ${others.map((b) => `${b} | ${b} diff | ${b} state | ${b} err`).join(' | ')} |`, `|---|---|---|${'---|---:|---|---:|'.repeat(others.length)}`);
  r.rows.forEach((row, i) => {
    const f = (b) => { const o = row.builds[b]; return [cell(o), o.diffPct == null ? 'n/a' : o.diffPct.toFixed(2), o.stateDiffers ? 'DIFF' : 'same', o.newErrors.length]; };
    md.push(`| ${i + 1} | ${row.step} | ${cell(row.builds.ref)} | ${others.map((b) => f(b).join(' | ')).join(' | ')} |`);
    for (const b of builds) {
      const o = row.builds[b];
      const why = [];
      if (o.failed.length && (b === 'ref' || o.onlyFails.length)) why.push(`assertion fails: ${(b === 'ref' ? o.failed : o.onlyFails).join(' | ')}`);
      if (b !== 'ref') {
        if (o.newErrors.length) why.push(`errors not on ref: ${o.newErrors.slice(0, 3).join(' | ')}`);
        if (o.newScopeMisses?.length) why.push(`rendered nodes missing the scope class that the reference build has: ${o.newScopeMisses.slice(0, 6).join(' | ')}`);
        if (o.stateDiffers) why.push(`state differs: ref ${row.builds.ref.state} vs ${o.state}`);
        if ((o.diffPct ?? 0) > maxDiff) why.push(`pixel diff ${o.diffPct.toFixed(2)}%`);
      }
      if (why.length) flagged.push({ screen: r.screen, mode: r.mode, step: row.step, i: i + 1, b, why, dir: row.dir });
    }
  });
  const le = Object.entries(r.loadErrors).filter(([, e]) => e.length);
  for (const [b, e] of le) md.push('', `Load errors (${b}): ${[...new Set(e)].slice(0, 4).map((x) => `\`${x.slice(0, 200)}\``).join(', ')}`);
  md.push('');
}
md.push('## Flagged steps', '');
if (!flagged.length) md.push('none');
for (const f of flagged) {
  md.push(`### ${f.screen} ${f.mode} step ${f.i} "${f.step}" on ${f.b}`, ...f.why.map((w) => `- ${w}`));
  md.push(`- ref | ${f.b} | diff: ![](${f.dir}/${f.b === 'ref' ? 'ref' : 'diff-' + f.b}.png)`, '');
}
md.push('## Errors seen on every build (not counted)', '');
const common = new Map();
for (const r of results) for (const row of r.rows) for (const e of row.builds.ref.errors) common.set(e, (common.get(e) ?? 0) + 1);
for (const [e, n] of common) md.push(`- ${n}x \`${e.slice(0, 220)}\``);
if (!common.size) md.push('none');
writeFileSync(join(outDir, 'report.md'), md.join('\n') + '\n');
writeFileSync(join(outDir, 'results.json'), JSON.stringify(results, null, 1));
console.log(`\n${flagged.length} flagged step(s); report: ${join(outDir, 'report.md')}`);
const copy = opt('copy', '');
if (copy) { mkdirSync(copy, { recursive: true }); cpSync(outDir, copy, { recursive: true }); console.log(`copied to ${copy}`); }
process.exit(flagged.length ? 1 : 0);
