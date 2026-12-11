// Server render time of the 500-card page, interleaved A/B in one process (order alternates), median per-pair ratio.
//   node bench/load/spike-server-time.mjs [pairs=60] [dom pairs=12]
import { createStringRenderer } from '@popcorn245/stencilrs/runtime/string';

const PAIRS = +(process.argv[2] ?? 60);
const render = await createStringRenderer(() => import('../dist-load-stencilrs-server/string/entry-server.js'));
const V = { default: false, ids: 'ids', lists: true, listsonly: 'lists', auto: undefined }; // auto: the default ('auto') on a fragment, which resolves to 'lists'
const time = (opt) => {
  const t = process.hrtime.bigint();
  render.sync('<load-app></load-app>', { compactIds: opt });
  return Number(process.hrtime.bigint() - t) / 1e6;
};
const med = (a) => [...a].sort((x, y) => x - y)[a.length >> 1];
for (let i = 0; i < 15; i++) for (const o of Object.values(V)) time(o); // warm up
for (const [a, b] of [['default', 'lists'], ['ids', 'lists'], ['default', 'ids'], ['listsonly', 'auto']]) {
  const ta = [], tb = [], r = [];
  for (let i = 0; i < PAIRS; i++) {
    let x, y;
    if (i % 2) { y = time(V[b]); x = time(V[a]); } else { x = time(V[a]); y = time(V[b]); }
    ta.push(x); tb.push(y); r.push(y / x);
  }
  console.log(`string ${a} -> ${b}: ${med(ta).toFixed(2)} -> ${med(tb).toFixed(2)} ms, median per-pair ratio ${med(r).toFixed(3)} (${PAIRS} pairs)`);
}
// happy-dom renderer
const { createRenderer } = await import('@popcorn245/stencilrs/runtime/server');
const dom = await createRenderer(() => import('../dist-load-stencilrs-server/entry-server.js'));
const DP = +(process.argv[3] ?? 12);
const dt = async (opt) => { const t = process.hrtime.bigint(); await dom('<load-app></load-app>', { compactIds: opt }); return Number(process.hrtime.bigint() - t) / 1e6; };
for (let i = 0; i < 3; i++) for (const o of Object.values(V)) await dt(o);
for (const [a, b] of [['default', 'lists'], ['ids', 'lists'], ['listsonly', 'auto']]) {
  const ta = [], tb = [], r = [];
  for (let i = 0; i < DP; i++) {
    let x, y;
    if (i % 2) { y = await dt(V[b]); x = await dt(V[a]); } else { x = await dt(V[a]); y = await dt(V[b]); }
    ta.push(x); tb.push(y); r.push(y / x);
  }
  console.log(`happy-dom ${a} -> ${b}: ${med(ta).toFixed(1)} -> ${med(tb).toFixed(1)} ms, median per-pair ratio ${med(r).toFixed(3)} (${DP} pairs)`);
}
process.exit(0);
