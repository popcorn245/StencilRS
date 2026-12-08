// Interleaved cold-build A/B over env variants: node spike/sass/ab.mjs <rounds> name=K=V,K=V name2= ...
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
const [roundsArg, ...specs] = process.argv.slice(2);
const variants = specs.map((s) => {
  const [name, rest = ''] = s.split(/=(.*)/s);
  return { name, env: rest ? rest.split(',').flatMap((kv) => ['--env', kv]) : [] };
});
const res = Object.fromEntries(variants.map((v) => [v.name, { wall: [], sass: [], hash: new Set() }]));
for (let r = 0; r < Number(roundsArg); r++) {
  for (const v of r % 2 ? [...variants].reverse() : variants) {
    const p = spawnSync(process.execPath, [resolve(import.meta.dirname, 'run-build.mjs'), '--cold', ...v.env], { encoding: 'utf8' });
    const j = JSON.parse(p.stdout.trim().split('\n').pop());
    res[v.name].wall.push(j.wallMs);
    res[v.name].sass.push(j.sass?.unionMs ?? 0);
    res[v.name].hash.add(j.outHash);
  }
}
const med = (a) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];
const base = res[variants[0].name];
for (const v of variants) {
  const x = res[v.name];
  const deltas = x.wall.map((w, i) => w - base.wall[i]);
  console.log(`${v.name.padEnd(16)} wall ${med(x.wall)} ms (${Math.min(...x.wall)}-${Math.max(...x.wall)}) | sass union ${med(x.sass)} ms | paired delta median ${med(deltas)} ms | hashes ${[...x.hash].map((h) => h.slice(0, 8)).join(',')}`);
}
