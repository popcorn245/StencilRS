import { asserts, settle, visible, sleep } from '../lib.mjs';
const title = (p) => p.locator('#detail-title:visible').first().innerText().catch(() => null);
const items = (p) => p.locator('#list-page:visible ion-item').count();
export default [
  { name: 'initial', check: async (p) => {
    const a = asserts();
    a(await items(p) === 8, 'list shows 8 people');
    a(await p.locator('ion-tab-button[tab=home].tab-selected').count() === 1, 'home tab is selected');
    a(await visible(p, 'ion-tab-button[tab=home] ion-badge'), 'tab badge visible');
    return { state: { items: await items(p), toolbar: await p.locator('#list-page ion-title').innerText() }, ok: a.list };
  } },
  { name: 'open detail', run: async (p) => { await p.locator('ion-item[data-index="2"]').click(); await p.waitForSelector('#detail-title', { state: 'visible' }); await settle(p, 500); },
    check: async (p) => { const a = asserts(); a(await title(p) === 'Alan Turing', 'detail page shows the item title'); a(await visible(p, 'ion-back-button'), 'back button is visible'); a(!(await visible(p, '#list-page ion-item')), 'list page is hidden'); a(await visible(p, 'ion-tab-bar'), 'tab bar still visible'); return { state: { title: await title(p) }, ok: a.list }; } },
  { name: 'push next', run: async (p) => { await p.locator('#detail-more:visible').click(); await sleep(600); await settle(p); },
    check: async (p) => { const a = asserts(); a(await title(p) === 'Edsger Dijkstra', 'second detail shows the next person'); return { state: { title: await title(p) }, ok: a.list }; } },
  { name: 'back', run: async (p) => { await p.locator('ion-back-button:visible').click(); await sleep(600); await settle(p); },
    check: async (p) => { const a = asserts(); a(await title(p) === 'Alan Turing', 'back returns to the first detail'); return { state: { title: await title(p) }, ok: a.list }; } },
  { name: 'back to list', run: async (p) => { await p.locator('ion-back-button:visible').click(); await sleep(600); await settle(p); },
    check: async (p) => { const a = asserts(); a(await items(p) === 8, 'list is back'); a(!(await visible(p, '#detail-title')), 'detail is gone'); return { state: { items: await items(p) }, ok: a.list }; } },
  { name: 'search tab', run: async (p) => { await p.locator('ion-tab-button[tab=search]').click(); await sleep(300); await settle(p); },
    check: async (p) => { const a = asserts(); a(await visible(p, '#search-page'), 'search tab content visible'); a(await p.locator('ion-tab-button[tab=search].tab-selected').count() === 1, 'search button selected'); a(!(await visible(p, '#list-page')), 'home content hidden'); return { state: { selected: await p.locator('ion-tab-button.tab-selected').getAttribute('tab') }, ok: a.list }; } },
  { name: 'about tab', run: async (p) => { await p.locator('ion-tab-button[tab=about]').click(); await sleep(300); await settle(p); },
    check: async (p) => { const a = asserts(); a(await visible(p, '#about-page'), 'about tab content visible'); a(await p.locator('ion-tab-button[tab=about].tab-selected').count() === 1, 'about button selected'); return { state: { selected: await p.locator('ion-tab-button.tab-selected').getAttribute('tab') }, ok: a.list }; } },
  { name: 'home tab with a detail open', run: async (p) => { await p.locator('ion-tab-button[tab=home]').click(); await sleep(300); await p.locator('ion-item[data-index="5"]').click(); await sleep(700); await settle(p); await p.locator('ion-tab-button[tab=search]').click(); await sleep(300); await p.locator('ion-tab-button[tab=home]').click(); await sleep(400); await settle(p); },
    check: async (p) => { const a = asserts(); a(await title(p) === 'Donald Knuth', 'the home tab keeps its navigation stack (detail still open)'); return { state: { title: await title(p) }, ok: a.list }; } },
];
