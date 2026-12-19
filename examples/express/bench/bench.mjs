// Express benchmark of the two ways stencilEngine renders the same components (src/): through Stencil's hydrate app (mock-doc),
// and, for an app built with the stencilrs runtime, through its string renderer (express-string.js). The Express counterpart of
// examples/ionic/bench-ssr.mjs, on a list-50 page (pages.mjs).
//
//   node bench.mjs                                    # build if needed, then every page, plain and 8 workers
//   node bench.mjs --pages list-50 --workers 0,8 --rounds 5 --duration 5 --out result.json
//
// Rows: `stencil`    dist/hydrate/index.js, `runtime: 'stencil'`   (Stencil's hydrate app of the components, built by buildHydrate)
//       `stencilrs`  dist/server/entry-server.js, `runtime: 'stencilrs'` (the string renderer; happy-dom for what it cannot do, none here)
// Steps (both interleaved: row A, row B, row A, row B, ... so a drifting machine hits both alike; the median of the rounds is reported):
//   1. render   warm ms/render through the engine in this process (`engine(view, locals, cb)`: the inner engine is absent, the view is read once),
//               `--renders` renders per round after `--warmup`, for both rows in one process
//   2. express  one server process per row and worker count (server.mjs), GET / -> res.render -> res.send, under autocannon:
//               `--connections` connections (8) for `--duration` seconds, `--rounds` rounds, req/s and p99 latency. Every server is started first
//               and sits idle while another is measured
// Options:
//   --pages a,b        pages (list-50,list-50-scoped)          --workers 0,8   worker counts of step 2 (0 = in-process)
//   --rounds N         interleaved rounds (5)                  --renders N     timed renders per round of step 1 (200)
//   --warmup N         untimed renders before step 1 (300)     --connections N autocannon connections (8)
//   --duration S       seconds per autocannon run (5)          --cache         also measure with `renderCache: true` (100% hit rate: an upper bound)
//   --no-render / --no-express   skip a step                   --rows a,b      rows to run (stencil,stencilrs)
//   --out <file>       write the numbers as JSON               --rebuild       build dist/ again
//   --server-exec <bin> runtime for the server processes of step 2 (default: this one), e.g. `bun`, so autocannon stays on Node
// 4 shared vCPUs (this container) give noisy absolute numbers: trust the ratios, and rerun on a quiet machine.
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import os from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';

import autocannon from 'autocannon';

import { stencilEngine } from '@popcorn245/stencilrs/express';

import { buildAll } from './build.mjs';
import { PAGES } from './pages.mjs';

const here = fileURLToPath(new URL('.', import.meta.url)).replace(/[\\/]$/, '');
const argv = process.argv.slice(2);
const opt = (name, def) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : def);
const flag = (name) => argv.includes(name);
const SERVER_EXEC = opt('--server-exec', process.execPath);
const num = (name, def) => {
  const v = Number(opt(name, def));
  if (!(v >= 0)) throw new Error(`${name} must be a number`);
  return v;
};
const list = (name, def) => String(opt(name, def)).split(',').filter(Boolean);

const ROWS = {
  stencil: { runtime: 'stencil', file: join(here, 'dist/hydrate/index.js'), label: "Stencil's hydrate app (mock-doc)" },
  stencilrs: { runtime: 'stencilrs', file: join(here, 'dist/server/entry-server.js'), label: "stencilrs runtime, string renderer" },
};
const rows = list('--rows', 'stencil,stencilrs');
const pages = list('--pages', 'list-50,list-50-scoped');
const workerCounts = list('--workers', '0,8').map(Number);
const ROUNDS = num('--rounds', 5);
const RENDERS = num('--renders', 200);
const WARMUP = num('--warmup', 300);
const CONNECTIONS = num('--connections', 8);
const DURATION = num('--duration', 5);
const CACHE = flag('--cache');
for (const r of rows) if (!ROWS[r]) throw new Error(`unknown row ${r}`);
for (const p of pages) if (!PAGES[p]) throw new Error(`unknown page ${p}`);

const log = (m) => console.error(m);
const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
const fmt = (n, d = 2) => n.toFixed(d);

if (flag('--rebuild') || rows.some((r) => !existsSync(ROWS[r].file))) {
  log('building dist/ ...');
  await buildAll(join(here, 'dist'), { client: false });
}

const runtimeName = (v) => (v.bun ? `Bun ${v.bun}` : `Node ${process.version}`);
const result = { when: new Date().toISOString(), node: process.version, bun: process.versions.bun, serverExec: SERVER_EXEC, cpus: os.cpus().length, loadavg: os.loadavg(), rounds: ROUNDS, connections: CONNECTIONS, duration: DURATION, render: {}, express: {} };

// ------------------------------------------------------------------------------------------------ 1. ms/render
if (!flag('--no-render')) {
  const views = mkdtempSync(join(os.tmpdir(), 'express-bench-views-'));
  const engines = Object.fromEntries(rows.map((r) => [r, stencilEngine({ hydrate: ROWS[r].file, runtime: ROWS[r].runtime, shadowStyleLinks: false, renderOptions: { buildId: 'bench' } })]));
  const render = (engine, view) => new Promise((ok, fail) => engine(view, { cache: true }, (err, html) => (err ? fail(err) : ok(html))));
  for (const page of pages) {
    const view = join(views, `${page}.html`);
    writeFileSync(view, PAGES[page]);
    const bytes = {};
    for (const r of rows) {
      bytes[r] = (await render(engines[r], view)).length;
      for (let i = 0; i < WARMUP; i++) await render(engines[r], view);
    }
    const samples = Object.fromEntries(rows.map((r) => [r, []]));
    for (let round = 0; round < ROUNDS; round++) {
      for (const r of rows) {
        const t = performance.now();
        for (let i = 0; i < RENDERS; i++) await render(engines[r], view);
        samples[r].push((performance.now() - t) / RENDERS);
      }
    }
    result.render[page] = Object.fromEntries(rows.map((r) => [r, { msPerRender: median(samples[r]), rounds: samples[r], bytes: bytes[r] }]));
  }
  rmSync(views, { recursive: true, force: true });
  await Promise.all(Object.values(engines).map((e) => e.close()));
}

// ------------------------------------------------------------------------------------------------ 2. Express under load
const freePort = () =>
  new Promise((ok) => {
    const s = createServer().listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => ok(port));
    });
  });
const startServer = async (row, page, workers, cache) => {
  const port = await freePort();
  const child = spawn(SERVER_EXEC, [join(here, 'server.mjs'), ROWS[row].file, ROWS[row].runtime, page, String(port), String(workers), ...(cache ? ['cache'] : [])], { stdio: ['ignore', 'pipe', 'inherit'] });
  await new Promise((ok, fail) => {
    child.stdout.on('data', (d) => /listening/.test(String(d)) && ok());
    child.on('exit', (code) => fail(new Error(`server for ${row}/${page} exited ${code}`)));
  });
  return { child, url: `http://127.0.0.1:${port}/`, base: `http://127.0.0.1:${port}` };
};
const load = (url, duration) => autocannon({ url, connections: CONNECTIONS, duration });

if (!flag('--no-express')) {
  const variants = workerCounts.flatMap((w) => (CACHE ? [{ w, cache: false }, { w, cache: true }] : [{ w, cache: false }]));
  for (const page of pages) {
    for (const v of variants) {
      const key = `${v.w ? `${v.w} workers` : 'plain'}${v.cache ? ' + renderCache' : ''}`;
      const servers = {};
      for (const r of rows) servers[r] = await startServer(r, page, v.w, v.cache);
      for (const r of rows) await load(servers[r].url, 2); // warm: JIT, and every worker has served
      const samples = Object.fromEntries(rows.map((r) => [r, { reqs: [], p99: [] }]));
      for (let round = 0; round < ROUNDS; round++) {
        for (const r of rows) {
          const out = await load(servers[r].url, DURATION);
          if (out.non2xx || out.errors) throw new Error(`${r}/${page}/${key}: ${out.non2xx} non-2xx, ${out.errors} errors`);
          samples[r].reqs.push(out.requests.average);
          samples[r].p99.push(out.latency.p99);
        }
      }
      for (const r of rows) {
        const { fellBack } = await (await fetch(`${servers[r].base}/__fallbacks`)).json();
        if (fellBack) throw new Error(`${r}/${page}: the string renderer fell back to happy-dom: the numbers would be of the slow path`);
        servers[r].child.kill();
      }
      (result.express[page] ??= {})[key] = Object.fromEntries(rows.map((r) => [r, { reqPerSec: median(samples[r].reqs), p99Ms: median(samples[r].p99), rounds: samples[r].reqs }]));
    }
  }
}

// ------------------------------------------------------------------------------------------------ report
const out = [];
const speedup = (a, b) => (a && b ? `${fmt(b / a, 1)}x` : '');
if (Object.keys(result.render).length) {
  out.push('| page | ms/render stencil (hydrate) | ms/render stencilrs (string) | speedup | bytes (stencil / stencilrs) |', '|---|---|---|---|---|');
  for (const [page, r] of Object.entries(result.render)) out.push(`| ${page} | ${fmt(r.stencil?.msPerRender)} | ${fmt(r.stencilrs?.msPerRender)} | ${speedup(r.stencilrs?.msPerRender, r.stencil?.msPerRender)} | ${r.stencil?.bytes} / ${r.stencilrs?.bytes} |`);
  out.push('');
}
if (Object.keys(result.express).length) {
  out.push(`| page | engine | req/s stencil (hydrate) | req/s stencilrs (string) | speedup | p99 ms (stencil / stencilrs) |`, '|---|---|---|---|---|---|');
  for (const [page, variants] of Object.entries(result.express)) {
    for (const [key, r] of Object.entries(variants)) out.push(`| ${page} | ${key} | ${fmt(r.stencil?.reqPerSec, 0)} | ${fmt(r.stencilrs?.reqPerSec, 0)} | ${speedup(r.stencil?.reqPerSec, r.stencilrs?.reqPerSec)} | ${r.stencil?.p99Ms} / ${r.stencilrs?.p99Ms} |`);
  }
  out.push('');
}
out.push(`${result.cpus} CPUs, load average at start ${result.loadavg.map((n) => fmt(n)).join(' ')}, ${ROUNDS} interleaved rounds (median), ${CONNECTIONS} connections, ${DURATION} s per run, ${runtimeName(process.versions)}${SERVER_EXEC === process.execPath ? '' : `, servers on ${SERVER_EXEC}`}`);
console.log(out.join('\n'));
if (opt('--out', null)) writeFileSync(opt('--out'), `${JSON.stringify(result, null, 2)}\n`);
process.exit(0);
