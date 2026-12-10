// Spike check of the variants of spike-lists.mjs: 500 cards wait; the parent wakes twice (header counter) and keeps every server node; cards 1, 4,
// 251 and 500 wake only on their own click (card 500 twice), keep their nodes, and keep their names; no console errors.
//   node bench/load/spike-check.mjs
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { extname, join } from 'node:path';
import { chromium } from 'playwright';

const types = { '.html': 'text/html', '.js': 'text/javascript' };
let bad = 0;
for (const v of ['default', 'ids', 'lists', 'listsonly', 'autofragment', 'autodocument']) {
  const dir = join(import.meta.dirname, `../dist-load-v-${v}`);
  const server = createServer((req, res) => {
    try {
      const body = readFileSync(join(dir, req.url === '/' ? 'index.html' : req.url.split('?')[0]));
      res.writeHead(200, { 'content-type': types[extname(req.url === '/' ? '/index.html' : req.url)] ?? 'text/plain' }).end(body);
    } catch {
      res.writeHead(404).end();
    }
  }).listen(0);
  const browser = await chromium.launch({ executablePath: process.env.CHROME || undefined, args: ['--no-sandbox'] });
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => ['error', 'warning'].includes(m.type()) && !/404/.test(m.text()) && errors.push(m.text()));
  await page.goto(`http://localhost:${server.address().port}/`, { waitUntil: 'commit' });
  await page.waitForSelector('load-card', { state: 'attached' });
  const like = (i) => `(document.querySelectorAll('load-card')[${i}].shadowRoot?.querySelector('.like') ?? document.querySelectorAll('load-card')[${i}].querySelector('.like'))`;
  await page.evaluate(() => (window.__n = [...document.querySelectorAll('load-card')].map((c) => c.querySelector('.card'))));
  await page.waitForFunction(() => customElements.get('load-card'));
  await page.waitForTimeout(300);
  const waiting0 = await page.evaluate(() => [...document.querySelectorAll('load-card')].filter((c) => c.__lazy).length);
  await page.click('#count');
  await page.click('#count');
  await page.waitForTimeout(100);
  const countText = await page.textContent('#count');
  const waiting1 = await page.evaluate(() => [...document.querySelectorAll('load-card')].filter((c) => c.__lazy).length);
  const clicks = [0, 3, 250, 499, 499];
  for (const i of clicks) await page.evaluate(`${like(i)}.click()`);
  await page.waitForTimeout(200);
  const info = await page.evaluate(() => {
    const cards = [...document.querySelectorAll('load-card')];
    return {
      cards: cards.length,
      kept: cards.filter((c, i) => c.querySelector('.card') === window.__n[i]).length,
      awake: cards.map((c, i) => (c.__lazy ? -1 : i)).filter((i) => i >= 0),
      names: [0, 3, 250, 499].map((i) => cards[i].querySelector('h3').textContent),
      likes: [0, 3, 250, 499].map((i) => cards[i].querySelector('.like').textContent.trim()),
      marksLeft: document.querySelectorAll('load-card [r\\:n], load-card [r\\:e]').length,
    };
  });
  const ok = waiting0 === 500 && waiting1 === 500 && countText === 'Clicked 2' && info.cards === 500 && info.kept === 500 && JSON.stringify(info.awake) === '[0,3,250,499]' && info.names.every((n) => /#\d+$/.test(n)) && info.names[0].endsWith('#1') && info.names[3].endsWith('#500') && info.likes.join() === '♥ 1,♥ 1,♥ 1,♥ 2' && !errors.length;
  console.log(v, ok ? 'ok' : 'FAIL', JSON.stringify({ waiting0, waiting1, countText, ...info, errors }));
  if (!ok) bad++;
  await browser.close();
  server.close();
}
process.exit(bad ? 1 : 0);
