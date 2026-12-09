// Preloaded with `node --import`: counts the Dart Sass processes sass-embedded starts during the build,
// and prints them with the per-stylesheet transform counts that stencil.config.ts's `countCalls` plugin records.
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const cp = require('node:child_process');
let dart = 0;
const spawn = cp.spawn;
cp.spawn = function (cmd, ...rest) {
  if (/dart|sass/i.test(String(cmd))) dart++;
  return spawn.call(this, cmd, ...rest);
};
const t0 = performance.now();
process.on('exit', () => {
  const perFile = globalThis.__transformCalls ?? new Map();
  const calls = [...perFile.values()].reduce((a, b) => a + b, 0);
  console.log(`\n[repro] Sass plugin: ${process.env.SHARED === '1' ? 'shared compiler (shared-sass.ts)' : '@stencil/sass'}`);
  const maxSources = Math.max(0, ...[...(globalThis.__sources ?? new Map()).values()].map((s) => s.size));
  console.log(`[repro] CSS plugin transform() calls: ${calls} for ${perFile.size} stylesheets (per stylesheet: ${[...new Set(perFile.values())].sort().join(', ')}); distinct sources per stylesheet: at most ${maxSources}`);
  console.log(`[repro] Dart Sass processes started: ${dart}`);
  console.log(`[repro] build wall: ${Math.round(performance.now() - t0)} ms`);
});
