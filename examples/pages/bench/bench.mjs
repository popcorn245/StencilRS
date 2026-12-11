// @Page against the same page rendered whole, in Express, interleaved: rounds of A, B, A, B, ... on one server process, each for `--ms`, a few seconds apart in
// kind (so drift of the machine hits both the same). A median over the rounds, per metric.
//   node bench.mjs [--rounds 6] [--ms 3000] [--connections 32] [--workers 2] [--dist ../dist]
// The page: 12 reviews, a product, a stock badge. Two scenarios: `cpu` (the loaders answer at once: only render cost differs) and `io` (the stock takes
// 20 ms, delivery 60 ms, as a database would: the shell goes out while they run).
import { spawn } from 'node:child_process';
import { gzipSync, brotliCompressSync } from 'node:zlib';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Worker } from 'node:worker_threads';

const here = fileURLToPath(new URL('.', import.meta.url)).replace(/[\\/]$/, '');
const arg = (n, d) => {
  const i = process.argv.indexOf(`--${n}`);
  return i < 0 ? d : process.argv[i + 1];
};
const ROUNDS = Number(arg('rounds', 6));
const MS = Number(arg('ms', 3000));
const CONN = Number(arg('connections', 32));
const WORKERS = Number(arg('workers', 2));
const dist = arg('dist', join(here, '../dist'));
const PORT = 3900 + (process.pid % 90);

const server = spawn(process.execPath, [join(here, 'server.mjs'), dist, String(PORT)], { stdio: ['ignore', 'pipe', 'inherit'] });
await new Promise((r) => server.stdout.on('data', (d) => String(d).includes('listening') && r()));

const median = (a) => {
  const s = [...a].sort((x, y) => x - y);
  return s.length ? s[s.length >> 1] : NaN;
};
const pct = (a, p) => {
  const s = [...a].sort((x, y) => x - y);
  return s[Math.min(s.length - 1, Math.floor(s.length * p))];
};

/** One run of `path` for MS on WORKERS threads: { rps, ttfb: p50, p99, bytes per response }. */
const run = async (path, headers) => {
  const parts = await Promise.all(
    Array.from(
      { length: WORKERS },
      () =>
        new Promise((resolve, reject) => {
          const w = new Worker(join(here, 'load.mjs'), { workerData: { port: PORT, path, headers, connections: Math.ceil(CONN / WORKERS), ms: MS } });
          w.once('message', resolve);
          w.once('error', reject);
        }),
    ),
  );
  const ttfb = parts.flatMap((p) => p.ttfb);
  const total = parts.flatMap((p) => p.total);
  return { rps: total.length / (MS / 1000), ttfb: pct(ttfb, 0.5), ttfb99: pct(ttfb, 0.99), total: pct(total, 0.5), bytes: parts.reduce((n, p) => n + p.bytes, 0) / total.length };
};

const SCENARIOS = {
  cpu: { cookie: 'region=eu; delay=0; eta=0' },
  io: { cookie: 'region=eu; delay=20; eta=60' },
};
const ROUTES = { full: '/baseline/1', page: '/products/1' };

try {
  // warm both
  for (const r of Object.values(ROUTES)) await run(r, { cookie: SCENARIOS.cpu.cookie }).catch(() => {});
  const result = {};
  for (const [name, { cookie }] of Object.entries(SCENARIOS)) {
    const rounds = { full: [], page: [] };
    for (let i = 0; i < ROUNDS; i++) {
      // the order alternates so that neither route always runs first in a pair
      for (const k of i % 2 ? ['page', 'full'] : ['full', 'page']) rounds[k].push(await run(ROUTES[k], { cookie }));
    }
    result[name] = Object.fromEntries(Object.entries(rounds).map(([k, rs]) => [k, { rps: median(rs.map((r) => r.rps)), ttfb: median(rs.map((r) => r.ttfb)), ttfb99: median(rs.map((r) => r.ttfb99)), total: median(rs.map((r) => r.total)), bytes: rs[0].bytes }]));
  }
  const f = (n, d = 1) => n.toFixed(d);
  console.log(`\nExpress, ${ROUNDS} interleaved rounds of ${MS} ms, ${CONN} connections, ${WORKERS} load threads (medians)\n`);
  console.log('scenario  route  req/s    TTFB p50 (ms)  TTFB p99 (ms)  response p50 (ms)  bytes');
  for (const [name, r] of Object.entries(result)) {
    for (const k of ['full', 'page']) console.log(`${name.padEnd(9)} ${k.padEnd(6)} ${f(r[k].rps, 0).padStart(6)}  ${f(r[k].ttfb, 2).padStart(13)}  ${f(r[k].ttfb99, 2).padStart(13)}  ${f(r[k].total, 2).padStart(17)}  ${f(r[k].bytes, 0)}`);
    console.log(`${''.padEnd(9)} page/full: ${f(r.page.rps / r.full.rps, 2)}x req/s, TTFB ${f(r.full.ttfb / r.page.ttfb, 2)}x lower`);
  }
  // Document sizes: the lean ids against compactIds 'lists', on the page rendered whole (the only one both schemes can write).
  const { createStringRenderer } = await import(pathToFileURL(join(here, '../../../runtime-string.js')).href);
  const render = await createStringRenderer(() => import(pathToFileURL(join(dist, 'server/string/entry-server.js')).href));
  const doc = '<product-full pid="1" level="low" units="12" days="3"></product-full>';
  const sizes = {};
  for (const mode of [true, 'lists']) {
    const out = await render(doc, { compactIds: mode });
    sizes[String(mode)] = { raw: Buffer.byteLength(out), gzip: gzipSync(out, { level: 6 }).length, br: brotliCompressSync(out).length };
  }
  console.log('\nsize of the page, compactIds: true (bare ids and a positional state) against \'lists\':');
  for (const [m, s] of Object.entries(sizes)) console.log(`  ${m.padEnd(6)} raw ${s.raw}  gzip ${s.gzip}  br ${s.br}`);
  console.log(`  'lists' is ${f((sizes.lists.gzip / sizes.true.gzip - 1) * 100)}% larger gzipped, ${f((sizes.lists.raw / sizes.true.raw - 1) * 100)}% raw`);
} finally {
  server.kill();
}
