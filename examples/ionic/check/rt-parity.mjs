// Ionic on the stencilrs runtime against the default (Stencil) runtime: a gallery page per Ionic tag, in ios and md,
// rendered in Chromium from dist-stencilrs (reference) and dist-stencilrs-rt (the plugin's own runtime).
//
//   npm run build:stencilrs && IONIC_EXCLUDE=textarea npm run build:stencilrs-rt   (IONIC_EXCLUDE: components that do not compile yet)
//   node check/rt-parity.mjs [--out check/out/rt-parity] [--only ion-button,ion-toggle] [--mode ios|md]
//        [--ref dist-stencilrs] [--rt dist-stencilrs-rt] [--max-diff 1] [--max-struct 0] [--jobs 4]
//
// Per tag and mode it records: the pixel diff (percent of 800x600 pixels that differ; computed in Chromium, no
// image library needed), console and page errors of both builds, tags that are not defined / not `hydrated`, and a
// structural diff of the composed tree (light DOM + shadow roots, attributes sorted, ids normalised, text trimmed,
// <style>/<script> skipped, `sc-*` scope classes dropped: they follow the emitted styles). Writes <out>/report.md, <out>/results.json and <out>/diff/<tag>-<mode>.png (reference |
// runtime | diff) and <out>/trees/<tag>-<mode>.{ref,rt}.txt (the serialized trees). The report is always written; exit code 1 when a tag differs by more than --max-diff percent,
// has more than --max-struct structural diff lines, or has errors / undefined tags the reference does not have.
import { createServer } from 'node:http';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { extname, join, normalize, resolve } from 'node:path';
import { chromium } from 'playwright';
import { root } from '../scripts/paths.mjs';
import { fixtures } from './rt-fixtures.mjs';

const args = process.argv.slice(2);
const opt = (name, def) => (args.includes(`--${name}`) ? args[args.indexOf(`--${name}`) + 1] : def);
const outDir = resolve(opt('out', join(root, 'check', 'out', 'rt-parity')));
const dirs = { ref: resolve(opt('ref', join(root, 'dist-stencilrs'))), rt: resolve(opt('rt', join(root, 'dist-stencilrs-rt'))) };
const maxDiff = Number(opt('max-diff', 1));
const maxStruct = Number(opt('max-struct', 0));
const jobs = Number(opt('jobs', 4));
const only = opt('only', '') ? opt('only', '').split(',').map((t) => (t.startsWith('ion-') ? t : `ion-${t}`)) : null;
const modes = opt('mode', '') ? [opt('mode', '')] : ['ios', 'md'];
for (const [k, d] of Object.entries(dirs)) {
  if (!existsSync(join(d, 'ionic.js'))) {
    console.error(`${d} has no ionic.js (${k}): npm run build:${k === 'ref' ? 'stencilrs' : 'stencilrs-rt'}`);
    process.exit(2);
  }
}
const tags = Object.keys(fixtures).filter((t) => !only || only.includes(t));
rmSync(outDir, { recursive: true, force: true });
mkdirSync(join(outDir, 'diff'), { recursive: true });
mkdirSync(join(outDir, 'trees'), { recursive: true });

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml' };
const PLACEHOLDER_SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"><path d="M64 64h384v384H64z"/></svg>';
const page = (b, tag, mode) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="stylesheet" href="/${b}/css/core.css"><link rel="stylesheet" href="/${b}/css/normalize.css"><link rel="stylesheet" href="/${b}/css/structure.css"><link rel="stylesheet" href="/${b}/css/typography.css">
<script type="module" src="/${b}/ionic.js"></script>
<style>*,*::before,*::after{caret-color:transparent!important}body{margin:0;padding:8px;position:static;overflow:hidden}.p{padding:8px}</style></head>
<body>${fixtures[tag]}<script type="module">/* after the tags are defined: the default runtime drops a property set on a not yet upgraded element, ours keeps it */for (const el of document.querySelectorAll('[data-props]')) { await customElements.whenDefined(el.localName); Object.assign(el, JSON.parse(el.getAttribute('data-props'))); }</script></body></html>`;
const server = createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  const m = u.pathname.match(/^\/(ref|rt)\/(.*)$/);
  if (u.pathname === '/page') return void res.writeHead(200, { 'content-type': 'text/html' }).end(page(u.searchParams.get('b'), u.searchParams.get('tag')));
  const file = m ? normalize(join(dirs[m[1]], m[2])) : '';
  if (m && file.startsWith(dirs[m[1]]) && existsSync(file) && statSync(file).isFile()) return void res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' }).end(readFileSync(file));
  // ion-icon fetches its svg from the asset path; the same placeholder for both builds keeps that noise out of the comparison
  if (u.pathname.endsWith('.svg')) return void res.writeHead(200, { 'content-type': 'image/svg+xml' }).end(PLACEHOLDER_SVG);
  res.writeHead(404).end('not found');
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const origin = `http://127.0.0.1:${server.address().port}`;

// In the page: the composed tree as indented lines.
const serializeTree = () => {
  const norm = (n, v) => (['id', 'for', 'aria-labelledby', 'aria-describedby', 'aria-controls', 'aria-owns', 'name'].includes(n) ? v.replace(/\d+/g, 'N') : v);
  // the Stencil runtime patches `childNodes` on scoped hosts (it hides its own nodes): read the real list
  const kids = (n) => Object.getOwnPropertyDescriptor(Node.prototype, 'childNodes').get.call(n);
  const lines = [];
  const walk = (node, depth) => {
    const pad = '  '.repeat(depth);
    if (node.nodeType === 3) {
      const t = node.textContent.replace(/\s+/g, ' ').trim();
      if (t) lines.push(`${pad}"${t}"`);
      return;
    }
    if (node.nodeType !== 1 || ['SCRIPT', 'STYLE', 'LINK', 'TEMPLATE'].includes(node.tagName)) return;
    const attrs = [...node.attributes].map((a) => [a.name, a.name === 'class' ? a.value.split(/\s+/).filter((c) => c && !/^sc-/.test(c)).sort().join(' ') : norm(a.name, a.value)]).sort((a, b) => (a[0] < b[0] ? -1 : 1));
    lines.push(`${pad}<${node.localName}${attrs.map(([n, v]) => ` ${n}="${v}"`).join('')}>`);
    if (node.shadowRoot) {
      lines.push(`${pad}  #shadow-root`);
      for (const c of kids(node.shadowRoot)) walk(c, depth + 2);
    }
    for (const c of kids(node)) walk(c, depth + 1);
  };
  for (const c of kids(document.body)) walk(c, 0);
  return lines;
};
// In the page: every ion-* tag in the composed tree, whether it is defined, whether it is hydrated.
const tagStates = () => {
  const out = {};
  const walk = (root) => {
    for (const el of root.querySelectorAll('*')) {
      if (el.localName.startsWith('ion-') && !(el.localName in out)) out[el.localName] = [!!customElements.get(el.localName), el.classList.contains('hydrated')];
      if (el.shadowRoot) walk(el.shadowRoot);
    }
  };
  walk(document);
  return out;
};

const lineDiff = (a, b) => {
  const n = a.length, m = b.length;
  if (n * m > 4e7) {
    const count = new Map();
    for (const l of a) count.set(l, (count.get(l) ?? 0) + 1);
    const out = [];
    for (const l of b) (count.get(l) ?? 0) > 0 ? count.set(l, count.get(l) - 1) : out.push(`+ ${l}`);
    for (const [l, c] of count) for (let i = 0; i < c; i++) out.push(`- ${l}`);
    return out;
  }
  const w = m + 1;
  const t = new Uint16Array((n + 1) * w);
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) t[i * w + j] = a[i] === b[j] ? t[(i + 1) * w + j + 1] + 1 : Math.max(t[(i + 1) * w + j], t[i * w + j + 1]);
  const out = [];
  let i = 0, j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && a[i] === b[j]) (i++, j++);
    else if (j < m && (i === n || t[i * w + j + 1] >= t[(i + 1) * w + j])) out.push(`+ ${b[j++]}`);
    else out.push(`- ${a[i++]}`);
  }
  return out;
};

// Known, intended differences (README "Known differences"): reported in their own section, not counted as failures.
// Each names the exact line shape that may differ and nothing else.
//  toolbar-title-class: the runtime build's <ion-toolbar> has `toolbar-title-default` / `toolbar-title-large` and the
//  reference's lacks it. <ion-title> emits `ionStyle` from its connectedCallback. In the default custom-elements build
//  that runs on connect, when ion-title is defined, before ion-toolbar: the toolbar has no listener yet and the event is
//  lost (stock Ionic on Stencil's lazy loader delivers it: listeners are attached before any instance exists). Ours
//  loses the first emit too, but a light-DOM parent that relocates its children (ion-header, ion-footer, ion-app,
//  ion-menu) renders into a fragment and moves them, which disconnects and reconnects them, so ion-title emits a second
//  time and the toolbar (defined by then) takes it. README "Known differences".
const KNOWN = [
  {
    id: 'toolbar-title-class',
    // `+ <ion-toolbar ...>` whose only extra classes are those two, paired with an identical `- <ion-toolbar ...>` without them
    strip: (l) => (/^\+ +<ion-toolbar /.test(l) ? l.replace(/ toolbar-title-(?:default|large)(?=[ "])/g, '') : null),
  },
];
const splitKnown = (lines) => {
  const gone = new Set(), known = [];
  lines.forEach((l, i) => {
    if (!l.startsWith('+ ')) return;
    for (const k of KNOWN) {
      const stripped = k.strip(l);
      if (stripped == null || stripped === l) continue;
      const j = lines.findIndex((m, jj) => m.startsWith('- ') && !gone.has(jj) && m.slice(2) === stripped.slice(2));
      if (j < 0) continue;
      gone.add(i).add(j);
      known.push({ id: k.id, line: l });
      break;
    }
  });
  return { known, rest: lines.filter((_, i) => !gone.has(i)) };
};

const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH ?? '/opt/pw-browsers/chromium' });
const W = 800, H = 600;

// Pixel diff in Chromium (a YIQ colour delta, as pixelmatch uses, threshold 0.1): returns the count and a ref|rt|diff PNG.
const cmpPage = await browser.newPage();
await cmpPage.setContent('<canvas id="c"></canvas>');
const compare = (refB64, rtB64) =>
  cmpPage.evaluate(
    async ([a, b, w, h]) => {
      const load = (s) => new Promise((res, rej) => Object.assign(new Image(), { onload() { res(this); }, onerror: rej, src: `data:image/png;base64,${s}` }));
      const px = (img) => {
        const c = new OffscreenCanvas(w, h);
        const g = c.getContext('2d', { willReadFrequently: true });
        g.drawImage(img, 0, 0);
        return g.getImageData(0, 0, w, h);
      };
      const [ia, ib] = await Promise.all([load(a), load(b)]);
      const da = px(ia), db = px(ib);
      const out = new OffscreenCanvas(w * 3, h);
      const g = out.getContext('2d');
      g.drawImage(ia, 0, 0);
      g.drawImage(ib, w, 0);
      const diff = g.createImageData(w, h);
      const yiq = (r, gg, bb) => [0.29889531 * r + 0.58662247 * gg + 0.11448223 * bb, 0.59597799 * r - 0.2741761 * gg - 0.32180189 * bb, 0.21147017 * r - 0.52261711 * gg + 0.31114694 * bb];
      let n = 0;
      for (let i = 0; i < w * h * 4; i += 4) {
        const [y1, i1, q1] = yiq(da.data[i], da.data[i + 1], da.data[i + 2]);
        const [y2, i2, q2] = yiq(db.data[i], db.data[i + 1], db.data[i + 2]);
        const d = 0.5053 * (y1 - y2) ** 2 + 0.299 * (i1 - i2) ** 2 + 0.1957 * (q1 - q2) ** 2;
        if (d > 35215 * 0.1 * 0.1) (n++, (diff.data[i] = 255), (diff.data[i + 1] = 0), (diff.data[i + 2] = 0), (diff.data[i + 3] = 255));
        else (diff.data.set([255 - (255 - y1) * 0.2, 255 - (255 - y1) * 0.2, 255 - (255 - y1) * 0.2, 255], i));
      }
      g.putImageData(diff, w * 2, 0);
      const blob = await out.convertToBlob({ type: 'image/png' });
      const buf = new Uint8Array(await blob.arrayBuffer());
      let s = '';
      for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode(...buf.subarray(i, i + 0x8000));
      return { n, png: btoa(s) };
    },
    [refB64, rtB64, W, H],
  );

const render = async (b, tag, mode) => {
  const ctx = await browser.newContext({ viewport: { width: W, height: H }, deviceScaleFactor: 1, reducedMotion: 'reduce' });
  const p = await ctx.newPage();
  const errors = [];
  p.on('pageerror', (e) => errors.push(`pageerror: ${String(e.message).split('\n')[0]}`));
  p.on('console', (m) => m.type() === 'error' && errors.push(`console.error: ${m.text().split('\n')[0]}${m.location().url ? ` (${m.location().url.replace(origin, '')})` : ''}`));
  p.on('requestfailed', (r) => errors.push(`request failed: ${r.url().replace(origin, '')}`));
  try {
    await p.goto(`${origin}/page?b=${b}&tag=${tag}&ionic:mode=${mode}&ionic:animated=false`, { waitUntil: 'load' });
    // every defined ion-* element present gets `hydrated`; give it a few seconds, an undefined or stuck one is recorded
    await p.waitForFunction(
      () => {
        return [...document.querySelectorAll('*')].filter((e) => e.localName.startsWith('ion-') && customElements.get(e.localName)).every((e) => e.classList.contains('hydrated'));
      },
      null,
      { timeout: 5000 },
    ).catch(() => {});
    await p.evaluate(() => Promise.all([...document.querySelectorAll('*')].filter((e) => e.componentOnReady).map((e) => Promise.race([e.componentOnReady(), new Promise((r) => setTimeout(r, 1500))]))));
    // overlays open and components re-render after load: wait until the serialized tree has not changed for three polls
    await p.evaluate(`(async () => { const t = ${serializeTree}; let last = '', same = 0; for (let i = 0; i < 40 && same < 3; i++) { await new Promise((r) => setTimeout(r, 150)); const cur = t().join('\\n'); same = cur === last ? same + 1 : 0; last = cur; } })()`);
    const png = await p.screenshot({ animations: 'disabled', caret: 'hide' });
    const tree = await p.evaluate(`(${serializeTree})()`);
    const states = await p.evaluate(`(${tagStates})()`);
    return { png, tree, states, errors };
  } catch (e) {
    errors.push(`harness: ${String(e.message).split('\n')[0]}`);
    return { png: null, tree: [], states: {}, errors };
  } finally {
    await ctx.close();
  }
};

const results = [];
const jobsList = tags.flatMap((tag) => modes.map((mode) => ({ tag, mode })));
const started = performance.now();
let next = 0;
await Promise.all(
  Array.from({ length: jobs }, async () => {
    while (next < jobsList.length) {
      const { tag, mode } = jobsList[next++];
      const [ref, rt] = [await render('ref', tag, mode), await render('rt', tag, mode)];
      const r = { tag, mode, diffPct: null, struct: 0, structLines: [], refErrors: ref.errors, rtErrors: rt.errors, undefinedTags: [], notHydrated: [] };
      if (ref.png && rt.png) {
        const { n, png } = await compare(ref.png.toString('base64'), rt.png.toString('base64'));
        r.diffPct = (n / (W * H)) * 100;
        if (n) writeFileSync(join(outDir, 'diff', `${tag}-${mode}.png`), Buffer.from(png, 'base64'));
      }
      writeFileSync(join(outDir, 'trees', `${tag}-${mode}.ref.txt`), ref.tree.join('\n') + '\n');
      writeFileSync(join(outDir, 'trees', `${tag}-${mode}.rt.txt`), rt.tree.join('\n') + '\n');
      const split = splitKnown(lineDiff(ref.tree, rt.tree));
      r.structLines = split.rest;
      r.knownLines = split.known;
      r.struct = r.structLines.length;
      r.refTreeLines = ref.tree.length;
      for (const [t, [def, hyd]] of Object.entries(rt.states)) {
        const [rdef, rhyd] = ref.states[t] ?? [true, true];
        if (!def && rdef) r.undefinedTags.push(t);
        else if (def && !hyd && rhyd) r.notHydrated.push(t);
      }
      for (const t of Object.keys(ref.states)) if (!(t in rt.states)) r.undefinedTags.push(`${t} (absent from the rt page)`);
      // errors the runtime build has that the reference does not
      // (the script URL is not part of the message: builds name and group their chunks differently)
      const bare = (e) => e.replace(/ \(\/(?:ref|rt)\/[^)]*\)$/, '');
      r.newErrors = r.rtErrors.filter((e) => !r.refErrors.map(bare).includes(bare(e)));
      r.bad = (r.diffPct ?? 100) > maxDiff || r.struct > maxStruct || r.newErrors.length > 0 || r.undefinedTags.length > 0 || r.notHydrated.length > 0;
      results.push(r);
      console.log(`${r.bad ? 'DIFF' : 'ok  '} ${tag} ${mode}  px ${r.diffPct == null ? 'n/a' : r.diffPct.toFixed(2) + '%'}  struct ${r.struct}  errors ${r.newErrors.length}${r.undefinedTags.length ? `  undefined ${r.undefinedTags.join(',')}` : ''}${r.notHydrated.length ? `  not-hydrated ${r.notHydrated.join(',')}` : ''}`);
    }
  }),
);
await browser.close();
server.close();

results.sort((a, b) => (b.diffPct ?? 101) - (a.diffPct ?? 101) || a.tag.localeCompare(b.tag));
const secs = ((performance.now() - started) / 1000).toFixed(0);
const md = [];
md.push('# Ionic on the stencilrs runtime: parity with the default runtime', '');
md.push(`${tags.length} tags x ${modes.join(', ')}, Chromium ${W}x${H}, deviceScaleFactor 1, ${secs}s. Reference \`${dirs.ref}\`, runtime build \`${dirs.rt}\`.`, '');
const withErr = results.filter((r) => r.newErrors.length), withStruct = results.filter((r) => r.struct), withUndef = results.filter((r) => r.undefinedTags.length || r.notHydrated.length);
md.push(`- over ${maxDiff}% pixel diff: ${results.filter((r) => (r.diffPct ?? 100) > maxDiff).length} of ${results.length}`);
md.push(`- structural (DOM) differences: ${withStruct.length}; new errors (not in the reference): ${withErr.length}; undefined / not hydrated tags: ${withUndef.length}`, '');
md.push('| component | mode | diff % | struct lines | new errors | undefined | not hydrated |', '|---|---|---:|---:|---:|---|---|');
for (const r of results) md.push(`| ${r.tag} | ${r.mode} | ${r.diffPct == null ? 'n/a' : r.diffPct.toFixed(2)} | ${r.struct} | ${r.newErrors.length} | ${r.undefinedTags.join(', ')} | ${r.notHydrated.join(', ')} |`);
md.push('', '## Errors only the runtime build has', '');
for (const r of [...withErr].sort((a, b) => a.tag.localeCompare(b.tag))) md.push(`- **${r.tag}** (${r.mode}):`, ...[...new Set(r.newErrors)].slice(0, 6).map((e) => `  - \`${e.slice(0, 300)}\``));
if (!withErr.length) md.push('none');
md.push('', '## Structural differences (composed tree; `-` reference, `+` runtime build; first 14 lines)', '');
for (const r of [...withStruct].sort((a, b) => b.struct - a.struct)) md.push(`### ${r.tag} (${r.mode}): ${r.struct} line(s) of ${r.refTreeLines}`, '```diff', ...r.structLines.slice(0, 14).map((l) => (l.length > 240 ? l.slice(0, 240) + ' ...' : l)), '```');
if (!withStruct.length) md.push('none');
md.push('', '## Known differences (intended, not counted; see README)', '');
for (const k of KNOWN) {
  const rs = results.filter((r) => r.knownLines.some((x) => x.id === k.id));
  md.push(`- \`${k.id}\`: ${rs.reduce((n, r) => n + r.knownLines.filter((x) => x.id === k.id).length, 0)} line(s) in ${rs.map((r) => `${r.tag} ${r.mode}`).join(', ') || 'none'}`);
}
md.push('', '## Errors both builds have (not counted)', '');
const both = results.filter((r) => r.refErrors.length);
for (const r of both.sort((a, b) => a.tag.localeCompare(b.tag))) md.push(`- ${r.tag} (${r.mode}): ${[...new Set(r.refErrors)].slice(0, 3).map((e) => `\`${e.slice(0, 160)}\``).join(', ')}`);
if (!both.length) md.push('none');
writeFileSync(join(outDir, 'report.md'), md.join('\n') + '\n');
writeFileSync(join(outDir, 'results.json'), JSON.stringify(results, null, 1));
const bad = results.filter((r) => r.bad);
console.log(`\n${results.length} runs in ${secs}s, ${bad.length} over a threshold (max-diff ${maxDiff}%, max-struct ${maxStruct}); report: ${join(outDir, 'report.md')}`);
process.exit(bad.length ? 1 : 0);
