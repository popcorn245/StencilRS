import { asserts, settle, visible, presented, dismissed, sleep, box, center, drag } from '../lib.mjs';
const status = (p) => p.locator('#status').innerText();
const toastMsg = (p) => p.locator('ion-toast .toast-message').innerText().catch(() => null);
const bp = (p) => p.locator('#sheet').evaluate((e) => e.getCurrentBreakpoint());
export default [
  { name: 'initial', check: async (p) => { const a = asserts(); a(await status(p) === 'No action yet', 'status initial'); a(await visible(p, '#menu-button'), 'menu button visible'); a(!(await p.locator('#menu').evaluate((m) => m.isOpen())), 'menu closed'); return { state: {}, ok: a.list }; } },
  { name: 'open menu', run: async (p) => { await p.locator('#menu-button').click(); await sleep(500); await settle(p); },
    check: async (p) => { const a = asserts(); a(await p.locator('#menu').evaluate((m) => m.isOpen()), 'menu is open'); a(await visible(p, '#menu-starred'), 'menu items visible'); return { state: { open: true }, ok: a.list }; } },
  { name: 'pick Starred', run: async (p) => { await p.locator('#menu-starred').click(); await sleep(600); await settle(p); },
    check: async (p) => { const a = asserts(); a(await p.locator('#page-title').innerText() === 'Starred', 'page title is Starred'); a(!(await p.locator('#menu').evaluate((m) => m.isOpen())), 'menu closed after the pick'); return { state: { t: await p.locator('#page-title').innerText() }, ok: a.list }; } },
  { name: 'sheet modal open', run: async (p) => { await p.locator('#open-sheet').click(); await presented(p, '#sheet'); await sleep(400); },
    check: async (p) => { const a = asserts(); a(await bp(p) === 0.5, `initial breakpoint is 0.5 (${await bp(p)})`); const vh = 844 - (await box(p, '#sheet .modal-wrapper')).y; a(Math.abs(vh - 844 * 0.5) < 60, `sheet is about half the viewport (${Math.round(vh)}px)`); a(await visible(p, '#sheet .modal-handle'), 'handle visible'); return { state: { bp: await bp(p), h: Math.round(vh / 20) }, ok: a.list }; } },
  { name: 'sheet: to 75%', run: async (p) => { await p.locator('#sheet-grow').click(); await sleep(600); await settle(p); },
    check: async (p) => { const a = asserts(); a(await bp(p) === 0.75, `breakpoint is 0.75 (${await bp(p)})`); const vh = 844 - (await box(p, '#sheet .modal-wrapper')).y; a(Math.abs(vh - 844 * 0.75) < 60, `sheet is about 75% (${Math.round(vh)}px)`); return { state: { bp: await bp(p) }, ok: a.list }; } },
  { name: 'sheet: drag handle to 25%', run: async (p) => { const [x, y] = center(await box(p, '#sheet .modal-handle')); await drag(p, [x, y], [x, y + 330], { steps: 16 }); await sleep(700); await settle(p); },
    check: async (p) => { const a = asserts(); const b = await bp(p); a(b === 0.25 || b === 0.5, `dragging the handle down snapped to a lower breakpoint (${b})`); return { state: { lowered: b < 0.75 }, ok: a.list }; } },
  { name: 'sheet: close button', run: async (p) => { await p.locator('#sheet-close').click(); await dismissed(p, '#sheet'); },
    check: async (p) => { const a = asserts(); a(await status(p) === 'Sheet closed', 'didDismiss fired'); a(!(await visible(p, '#sheet .modal-wrapper')), 'sheet gone'); return { state: { s: await status(p) }, ok: a.list }; } },
  { name: 'action sheet open', run: async (p) => { await p.locator('#open-actions').click(); await presented(p, '#actions'); },
    check: async (p) => { const a = asserts(); a(await p.locator('#actions .action-sheet-button').count() === 3, '3 buttons'); a(await visible(p, '#actions .action-sheet-destructive'), 'destructive button visible'); return { state: { n: 3 }, ok: a.list }; } },
  { name: 'action sheet: Archive -> toast', run: async (p) => { await p.locator('#actions .action-sheet-button', { hasText: 'Archive' }).click(); await dismissed(p, '#actions'); await presented(p, '#toast'); },
    check: async (p) => { const a = asserts(); a(await status(p) === 'Action sheet: archive', `status (${await status(p)})`); a(await toastMsg(p) === 'Archived', `toast says Archived (${await toastMsg(p)})`); return { state: { s: await status(p), t: await toastMsg(p) }, ok: a.list }; } },
  { name: 'action sheet: Delete -> alert', run: async (p) => { await sleep(2200); await p.locator('#open-actions').click(); await presented(p, '#actions'); await p.locator('#actions .action-sheet-button', { hasText: 'Delete' }).click(); await dismissed(p, '#actions'); await presented(p, '#confirm'); },
    check: async (p) => { const a = asserts(); a(await p.locator('#confirm .alert-title').innerText() === 'Delete message?', 'confirm alert shows its header'); a(await p.locator('#confirm .alert-button').count() === 2, 'two alert buttons'); return { state: { buttons: 2 }, ok: a.list }; } },
  { name: 'alert: Keep', run: async (p) => { await p.locator('#confirm .alert-button', { hasText: 'Keep' }).click(); await dismissed(p, '#confirm'); },
    check: async (p) => { const a = asserts(); a(await status(p) === 'Kept', 'status Kept'); return { state: { s: await status(p) }, ok: a.list }; } },
  { name: 'alert: Delete confirmed -> toast', run: async (p) => { await p.locator('#open-actions').click(); await presented(p, '#actions'); await p.locator('#actions .action-sheet-button', { hasText: 'Delete' }).click(); await dismissed(p, '#actions'); await presented(p, '#confirm'); await p.locator('#confirm .alert-button', { hasText: 'Delete' }).click(); await dismissed(p, '#confirm'); await presented(p, '#toast'); },
    check: async (p) => { const a = asserts(); a(await status(p) === 'Deleted', 'status Deleted'); a(await toastMsg(p) === 'Message deleted', `toast says Message deleted (${await toastMsg(p)})`); return { state: { s: await status(p), t: await toastMsg(p) }, ok: a.list }; } },
  { name: 'plain alert', run: async (p) => { await sleep(2200); await p.locator('#open-alert').click(); await presented(p, '#plain'); },
    check: async (p) => { const a = asserts(); a(await p.locator('#plain .alert-sub-title').innerText() === 'Plain alert', 'sub header shown'); a(await p.locator('#plain .alert-message').innerText() === 'Something happened.', 'message shown'); return { state: {}, ok: a.list }; } },
  { name: 'alert: backdrop dismiss', run: async (p) => { await p.mouse.click(10, 10); await dismissed(p, '#plain'); },
    check: async (p) => { const a = asserts(); a(!(await visible(p, '#plain .alert-wrapper')), 'alert dismissed by the backdrop'); return { state: {}, ok: a.list }; } },
];
