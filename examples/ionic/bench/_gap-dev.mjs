import { spawn } from 'node:child_process';
import { rmSync } from 'node:fs';
import { chromium } from 'playwright';
const root = new URL('..', import.meta.url).pathname;
const runs = Number(process.argv[2] ?? 3);
const browser = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium', args: ['--no-sandbox'] });
const out = [];
for (let r = 0; r < runs; r++) {
  for (const d of (process.env.KEEP_SASS ? ['node_modules/.vite', 'migrated/node_modules/.vite'] : ['node_modules/.vite', 'node_modules/.cache/stencilrs', 'migrated/node_modules/.vite', 'migrated/node_modules/.cache/stencilrs'])) rmSync(root + d, { recursive: true, force: true });
  const port = 5600 + r;
  const t0 = Date.now();
  const child = spawn(process.execPath, [...(process.env.PROF ? ['--import', '/tmp/exit.mjs', '--cpu-prof', '--cpu-prof-dir', '/tmp/prof/dev'] : []), 'node_modules/vite/bin/vite.js', '--config', process.env.CFG ?? 'vite.config.ts', '--port', String(port), '--strictPort'], { cwd: root, env: { ...process.env, FORCE_COLOR: '0' } });
  let log = '';
  await new Promise((ok) => (child.stdout.on('data', (b) => { log += b; if (log.includes('Local')) ok(); }), child.stderr.on('data', (b) => { log += b; })));
  const listening = Date.now() - t0;
  const page = await (await browser.newContext()).newPage();
  const one = async () => {
    let n = 0; page.on('request', () => n++);
    const s = Date.now();
    await page.goto(`http://localhost:${port}/_gap.html`, { waitUntil: 'commit' });
    await page.waitForFunction(() => { const els = [...document.querySelectorAll('*')].filter((e) => e.localName.startsWith('ion-')); return els.length && els.every((e) => e.classList.contains('hydrated')); }, undefined, { polling: 100, timeout: 120000 });
    const ms = Date.now() - s; page.removeAllListeners('request'); return { ms, n };
  };
  const first = await one();
  const reload = await one();
  out.push({ listening, firstLoad: first.ms, requests: first.n, reload: reload.ms, reloadRequests: reload.n });
  console.log(JSON.stringify(out.at(-1)));
  if (process.env.SHOWLOG) console.log(log); child.kill(); await new Promise((r) => setTimeout(r, 500));
}
await browser.close();
