#!/usr/bin/env node
// Runs the spike's benchmarks on the connected device (adb) and prints a table: cold start,
// memory, the list operations, and scroll jank, for native views and for the WebView.
//   node native/scripts/bench-android.mjs [--runs 5] [--apk path] [--out results.json]
import { execSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);
const opt = (k, d) => (args.includes(k) ? args[args.indexOf(k) + 1] : d);
const RUNS = Number(opt('--runs', 5));
const APK = opt('--apk', join(dirname(fileURLToPath(import.meta.url)), '../android/app/build/outputs/apk/release/app-release.apk'));
const OUT = opt('--out', null);
const PKG = 'dev.stencilrs.spike';
const KINDS = { native: '.NativeActivity', web: '.WebActivity' };

const adb = (cmd) => execSync(`adb ${cmd}`, { encoding: 'utf8', maxBuffer: 64 << 20 });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[s.length >> 1] : NaN;
};
const benchLines = () => adb('logcat -d -s StencilBench:I').split('\n').filter((l) => l.includes('StencilBench'));

console.log(`device: ${adb('shell getprop ro.product.model').trim()}, Android ${adb('shell getprop ro.build.version.release').trim()}, ${adb('shell getprop ro.product.cpu.abi').trim()}`);
adb(`install -r "${APK}"`);
const results = {};

for (const [kind, activity] of Object.entries(KINDS)) {
  const r = (results[kind] = { coldStart: [], fullyDrawn: [], memoryKb: [], steps: {}, scroll: null });
  // Cold starts: `am start -W` waits for the first frame; reportFullyDrawn marks the component drawn.
  for (let i = 0; i < RUNS; i++) {
    adb('logcat -c');
    const out = adb(`shell am start -S -W -n ${PKG}/${activity}`);
    r.coldStart.push(Number(/TotalTime: (\d+)/.exec(out)?.[1]));
    await sleep(3000);
    const fd = /Fully drawn [^:]+: \+(?:(\d+)s)?(\d+)ms/.exec(adb('logcat -d -s ActivityTaskManager:I ActivityManager:I'));
    if (fd) r.fullyDrawn.push(Number(fd[1] || 0) * 1000 + Number(fd[2]));
    // Memory: the app's process, plus WebView's renderer process for the web build.
    const procs = kind === 'web' ? [`${PKG}:web`, ...sandboxed()] : [PKG];
    r.memoryKb.push(procs.reduce((s, p) => s + pss(p), 0));
  }
  // The list operations.
  adb('logcat -c');
  adb(`shell am start -S -n ${PKG}/${activity} --ez bench true`);
  for (let i = 0; i < 60 && !benchLines().some((l) => l.includes('bench done')); i++) await sleep(1000);
  for (const l of benchLines()) {
    const m = /step "([^"]+)".*total_to_frame=([\d.]+)ms/.exec(l);
    if (m) r.steps[m[1]] = Number(m[2]);
  }
  r.log = benchLines();
  // Scroll: ten flings through the list, frame stats from the platform.
  adb(`shell am start -S -n ${PKG}/${activity}`);
  await sleep(4000);
  adb(`shell dumpsys gfxinfo ${kind === 'web' ? PKG + ':web' : PKG} reset`);
  for (let i = 0; i < 10; i++) {
    adb(`shell input swipe 500 1600 500 500 120`);
    await sleep(700);
  }
  const g = adb(`shell dumpsys gfxinfo ${kind === 'web' ? PKG + ':web' : PKG}`);
  const num = (re) => Number(re.exec(g)?.[1]);
  r.scroll = {
    frames: num(/Total frames rendered: (\d+)/),
    janky: num(/Janky frames: (\d+)/),
    p50: num(/50th percentile: (\d+)ms/),
    p90: num(/90th percentile: (\d+)ms/),
    p99: num(/99th percentile: (\d+)ms/),
  };
}

function sandboxed() {
  return adb('shell ps -A -o NAME')
    .split('\n')
    .map((s) => s.trim())
    .filter((s) => s.includes('sandboxed_process') || s.includes('webview_service'));
}
function pss(proc) {
  try {
    return Number(/TOTAL PSS:\s+(\d+)/.exec(adb(`shell dumpsys meminfo ${proc}`))?.[1] ?? /TOTAL\s+(\d+)/.exec(adb(`shell dumpsys meminfo ${proc}`))?.[1] ?? 0);
  } catch {
    return 0;
  }
}

const row = (name, a, b, unit = 'ms') => console.log(`${name.padEnd(28)}| ${String(a).padStart(10)} | ${String(b).padStart(10)} | ${unit}`);
console.log(`\nmedians of ${RUNS} cold starts             native |        web |`);
console.log('----------------------------|------------|------------|');
row('cold start (am start -W)', median(results.native.coldStart), median(results.web.coldStart));
row('component drawn (fully)', median(results.native.fullyDrawn), median(results.web.fullyDrawn));
row('memory, PSS', median(results.native.memoryKb), median(results.web.memoryKb), 'KB');
for (const step of Object.keys(results.native.steps)) row(step, results.native.steps[step], results.web.steps[step]);
for (const k of ['frames', 'janky', 'p50', 'p90', 'p99']) row(`scroll ${k}`, results.native.scroll[k], results.web.scroll[k], k === 'frames' || k === 'janky' ? 'frames' : 'ms');
if (OUT) writeFileSync(OUT, JSON.stringify(results, null, 2));
