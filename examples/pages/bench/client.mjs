// What a cold visit of each page downloads: JavaScript (requests, raw and gzip bytes) and the document's gzip size; then the page's buttons are clicked.
//   npm run build && node bench/client.mjs [distDir]      (needs Chromium: CHROME_PATH, else /opt/pw-browsers/chromium, else Playwright's)
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { gzipSync } from 'node:zlib';

import { chromium } from 'playwright';

import { createApp } from '../server.mjs';

const app = await createApp({ dir: process.argv[2] ? resolve(process.argv[2]) : undefined });
const server = await new Promise((r) => {
  const s = app.listen(0, '127.0.0.1', () => r(s));
});
const origin = `http://127.0.0.1:${server.address().port}`;
const executablePath = process.env.CHROME_PATH ?? (existsSync('/opt/pw-browsers/chromium') ? '/opt/pw-browsers/chromium' : undefined);
const browser = await chromium.launch({ executablePath, args: ['--no-sandbox'] });

const failures = [];
console.log('| page | JS requests | JS raw B | JS gzip B | requests | html gzip B |\n|---|---:|---:|---:|---:|---:|');
for (const path of ['/', '/products/1']) {
  const page = await browser.newPage();
  const bodies = [];
  let requests = 0;
  page.on('pageerror', (e) => failures.push(`${path}: ${e.message}`));
  page.on('console', (m) => m.type() === 'error' && failures.push(`${path}: ${m.text()}`));
  page.on('request', (r) => r.url().startsWith(origin) && !r.url().endsWith('.ico') && requests++);
  page.on('response', (r) => new URL(r.url()).pathname.endsWith('.js') && bodies.push(r.body()));
  await page.goto(origin + path, { waitUntil: 'networkidle' });
  const js = await Promise.all(bodies);
  const html = Buffer.from(await (await fetch(origin + path)).arrayBuffer());
  console.log(`| ${path} | ${js.length} | ${js.reduce((n, b) => n + b.length, 0)} | ${js.reduce((n, b) => n + gzipSync(b, { level: 9 }).length, 0)} | ${requests} | ${gzipSync(html, { level: 9 }).length} |`);
  if (path !== '/') {
    try {
      await page.click('add-to-cart button');
      await page.waitForFunction(() => document.querySelector('add-to-cart button').textContent.includes('(1)'), null, { timeout: 5000 });
      await page.click('stock-badge button');
      await page.waitForFunction(() => document.querySelector('stock-badge button').textContent.includes('(watching)'), null, { timeout: 5000 });
    } catch (e) {
      failures.push(`${path}: ${e.message.split('\n')[0]}`);
    }
  }
  await page.close();
}
await browser.close();
server.close();
if (failures.length) console.log(`Failures:\n${failures.join('\n')}`);
process.exit(failures.length ? 1 : 0);
