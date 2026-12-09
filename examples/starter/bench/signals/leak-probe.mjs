import { chromium } from 'playwright';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { join, extname } from 'node:path';
const rt = process.argv[2];
const dir = `/home/user/StencilRS/examples/starter/bench/signals/dist-${rt}`;
const server = createServer((q, s) => { try { const b = readFileSync(join(dir, q.url.split('?')[0])); s.writeHead(200, { 'content-type': extname(q.url) === '.js' ? 'text/javascript' : 'text/html' }).end(b); } catch { s.writeHead(404).end(); } }).listen(0);
const b = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium', args: ['--headless=new', '--js-flags=--expose-gc'] });
const p = await b.newPage();
await p.goto(`http://localhost:${server.address().port}/${rt}.html`);
await p.waitForFunction(() => customElements.get('bench-live-cell'));
const out = await p.evaluate(async () => {
  const host = document.getElementById('cells'); const res = [];
  for (let round = 0; round < 12; round++) {
    host.innerHTML = '';
    for (let i = 0; i < 1000; i++) host.appendChild(Object.assign(document.createElement('bench-live-cell'), { label: 'c' }));
    await Promise.all([...host.children].map((c) => c.componentOnReady()));
    await new Promise((r) => requestAnimationFrame(() => setTimeout(r)));
    gc();
    const t = performance.now(); window.benchTick.value++; const ms = (performance.now() - t).toFixed(1); let n = 0; for (let x = window.benchTick.t; x; x = x.x) n++; res.push(ms + 'ms/' + n);
  }
  return res.join(' ');
});
console.log(rt, out);
await b.close(); server.close();
