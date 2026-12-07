import { asserts, settle, visible, sleep, box, center, drag } from '../lib.mjs';
const titles = (p) => p.locator('#reorder ion-item-sliding ion-label h3').allInnerTexts();
export const query = 'hold=1';
// a mouse drag across the item; where the gesture does not open it the item is opened through its API so that the later steps still run
// (the swipe step's assertion records the failure)
const swipe = async (p, n, b, y) => {
  await drag(p, [b.x + b.width - 150, y], [b.x + 20, y], { steps: 12 });
  await sleep(500);
  const sl = p.locator(`#reorder ion-item-sliding:nth-child(${n})`);
  p.gestureOpened = Math.abs(await sl.evaluate((e) => e.getOpenAmount())) >= 50;
  if (!p.gestureOpened) { await sleep(700); await sl.evaluate((e) => e.open('end')); await sleep(700); }
};
export default [
  { name: 'skeleton while loading', check: async (p) => { const a = asserts(); a(await visible(p, '#skeleton ion-skeleton-text'), 'skeleton text visible'); a(!(await visible(p, '#list ion-item')), 'list hidden'); return { state: { sk: true }, ok: a.list }; } },
  { name: 'loaded', run: async (p) => { await p.evaluate(() => window.releaseFeed()); await sleep(400); await settle(p); await p.waitForFunction(() => [...document.querySelectorAll('#list img')].every((i) => i.complete)); },
    check: async (p) => { const a = asserts(); const t = await titles(p); a(t.length === 12, `12 posts (${t.length})`); a(!(await visible(p, '#skeleton')), 'skeleton gone'); a(await p.locator('#list ion-avatar img').first().evaluate((i) => i.naturalWidth > 0), 'avatar image decoded'); a(await p.locator('#list ion-thumbnail img').first().evaluate((i) => i.naturalWidth > 0), 'thumbnail image decoded'); return { state: { n: t.length, first: t[0] }, ok: a.list }; } },
  { name: 'search: rust', run: async (p) => { await p.locator('ion-searchbar input').fill('rust'); await sleep(300); await settle(p); },
    check: async (p) => { const a = asserts(); const t = await titles(p); a(t.length >= 1 && t.every((x) => /rust/i.test(x)), `only Rust posts left (${t.join('; ')})`); return { state: { t }, ok: a.list }; } },
  { name: 'search: no match', run: async (p) => { await p.locator('ion-searchbar input').fill('zzz'); await sleep(300); await settle(p); },
    check: async (p) => { const a = asserts(); a(await visible(p, '#empty'), 'empty message shown'); return { state: { empty: await visible(p, '#empty') }, ok: a.list }; } },
  { name: 'search: clear', run: async (p) => { await p.locator('ion-searchbar .searchbar-clear-button').click(); await sleep(300); await settle(p); },
    check: async (p) => { const a = asserts(); a((await titles(p)).length === 12, 'all 12 posts back'); a(!(await visible(p, '#empty')), 'empty message hidden'); return { state: { n: (await titles(p)).length }, ok: a.list }; } },
  { name: 'swipe item open', run: async (p) => { const b = await box(p, '#reorder ion-item-sliding:nth-child(2) ion-item'); const y = b.y + b.height / 2; await swipe(p, 2, b, y); },
    check: async (p) => { const a = asserts(); const amt = await p.locator('#reorder ion-item-sliding').nth(1).evaluate((e) => e.getOpenAmount()); a(p.gestureOpened, 'the mouse drag slid the item open (without it the harness opens the item through its API)'); a(Math.abs(amt) > 50, `item is open (${Math.round(amt)}px)`); a(await visible(p, '#reorder ion-item-sliding:nth-child(2) ion-item-option'), 'options visible'); return { state: { open: Math.abs(amt) > 50 }, ok: a.list }; } },
  { name: 'tap Archive option', run: async (p) => { await p.locator('#reorder ion-item-sliding:nth-child(2) ion-item-option[data-act=archive]').click(); await sleep(500); await settle(p); },
    check: async (p) => { const a = asserts(); const msg = await p.locator('ion-toast .toast-message').innerText().catch(() => null); a(/archived$/.test(msg ?? ''), `toast says archived (${msg})`); const amt = await p.locator('#reorder ion-item-sliding').nth(1).evaluate((e) => e.getOpenAmount()); a(amt === 0, `item closed again (${amt})`); return { state: { msg, amt }, ok: a.list }; } },
  { name: 'swipe + Delete', run: async (p) => { const b = await box(p, '#reorder ion-item-sliding:nth-child(3) ion-item'); const y = b.y + b.height / 2; await swipe(p, 3, b, y); await p.locator('#reorder ion-item-sliding:nth-child(3) ion-item-option[data-act=delete]').click(); await sleep(500); await settle(p); },
    check: async (p) => { const a = asserts(); a((await titles(p)).length === 11, `one post fewer (${(await titles(p)).length})`); return { state: { n: (await titles(p)).length }, ok: a.list }; } },
  { name: 'reorder: drag first item down', run: async (p) => { const [x, y] = center(await box(p, '#reorder ion-item-sliding:nth-child(1) ion-reorder')); await drag(p, [x, y], [x, y + 190], { steps: 20, delay: 25, hold: 150 }); await sleep(500); await settle(p); },
    check: async (p) => { const a = asserts(); const t = await titles(p); a(t[0] !== 'Stencil post #1', `first item moved away (${t.slice(0, 4).join('; ')})`); a(t.includes('Stencil post #1') && t.length === 11, 'nothing lost'); return { state: { order: t.slice(0, 5) }, ok: a.list }; } },
  { name: 'refresher: pull down', run: async (p) => { await p.evaluate(() => document.getElementById('content').scrollToTop(0)); await sleep(200); const c = [195, 300]; await drag(p, c, [195, 560], { steps: 18, delay: 30 }); await sleep(900); await settle(p); },
    check: async (p) => { const a = asserts(); const t = await titles(p); a(/^Fresh post/.test(t[0] ?? ''), `a fresh post was prepended (${t[0]})`); return { state: { first: /^Fresh/.test(t[0] ?? ''), n: t.length }, ok: a.list }; } },
  { name: 'infinite scroll: first page', run: async (p) => { await p.evaluate(() => document.getElementById('content').scrollToBottom(0)); await sleep(900); await settle(p); },
    check: async (p) => { const a = asserts(); const n = (await titles(p)).length; a(n === 22, `10 more posts loaded (${n})`); return { state: { n }, ok: a.list }; } },
  { name: 'infinite scroll: wheel to the end', run: async (p) => { for (let i = 0; i < 4; i++) { await p.evaluate(() => document.getElementById('content').scrollToBottom(0)); await p.mouse.move(195, 400); await p.mouse.wheel(0, 3000); await sleep(800); } await settle(p); },
    check: async (p) => { const a = asserts(); const n = (await titles(p)).length; a(n >= 40, `infinite scroll stops at the cap (${n})`); a(await p.locator('#infinite').evaluate((e) => e.disabled), 'infinite scroll disabled at the end'); return { state: { n }, ok: a.list }; } },
];
