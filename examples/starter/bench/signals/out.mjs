// JSON output for the signals benches (`--out <file>`), in the shape the site's charts read:
// per row and runtime the raw samples and their summary, plus the machine and the versions.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { dirname, join, resolve } from 'node:path';

const argv = process.argv.slice(2);
export const opt = (name, dflt) => {
  const i = argv.indexOf(name);
  return i >= 0 && i + 1 < argv.length ? argv[i + 1] : dflt;
};
export const flag = (name) => argv.includes(name);
/** The first argument that is not an option or an option's value: the run count. */
export const runs = (dflt) => {
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith('--')) { if (!['--preview'].includes(argv[i])) i++; continue; }
    return Number(argv[i]);
  }
  return dflt;
};

const starter = join(import.meta.dirname, '../..');
const repo = join(starter, '../..');
const version = (dir) => { try { return JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')).version; } catch { return null; } };
const git = (...a) => { try { return execFileSync('git', a, { cwd: repo, encoding: 'utf8' }).trim(); } catch { return null; } };

export const summary = (xs) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const r = (x) => Number(x.toFixed(3));
  return { median: r(s[s.length >> 1]), min: r(s[0]), max: r(s[s.length - 1]), n: s.length };
};

export const meta = (browserVersion) => {
  const cpus = os.cpus();
  return {
    machine: {
      description: opt('--machine', null),
      cpu: cpus[0]?.model.replace(/\s+/g, ' ').trim() ?? null,
      logicalCores: cpus.length,
      ramGiB: Math.round(os.totalmem() / 2 ** 30),
      os: process.platform === 'win32' ? os.version() : `${os.type()} ${os.release()}`,
      platform: `${process.platform}-${process.arch}`,
      node: process.versions.node,
      browser: browserVersion,
      loadavgAtStart: os.loadavg().map((x) => Number(x.toFixed(2))),
    },
    versions: {
      stencil: version(join(starter, 'node_modules/@stencil/core')),
      signalPolyfill: version(join(repo, 'node_modules/signal-polyfill')),
      vite: version(join(starter, 'node_modules/vite')),
      stencilrs: { package: version(repo), git: git('rev-parse', 'HEAD'), dirty: git('status', '--porcelain', '--', ':!site/data') !== '' },
    },
  };
};

/** Writes `{ bench, preview, date, runs, ...meta, units, rows }` to `--out`, if given. */
export const write = (bench, data) => {
  const file = opt('--out', null);
  if (!file) return;
  const out = resolve(process.cwd(), file);
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, JSON.stringify({ bench, preview: flag('--preview'), date: new Date().toISOString(), ...data }, null, 2) + '\n');
  console.log(`\nwrote ${out}`);
};
