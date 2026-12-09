import { asserts, settle, visible, presented, sleep } from '../lib.mjs';
const inv = (p, id) => p.locator(`#${id}`).evaluate((e) => e.classList.contains('ion-invalid'));
const errText = (p, id) => p.locator(`#${id} .error-text`).first().isVisible().catch(() => false);
const helper = (p, id) => p.locator(`#${id} .helper-text`).first().isVisible().catch(() => false);
const status = (p) => p.locator('#status').innerText();
export default [
  { name: 'initial', check: async (p) => { const a = asserts(); a(await helper(p, 'email'), 'email helper text visible'); a(!(await errText(p, 'email')), 'email error text hidden'); a(await visible(p, '#submit'), 'submit button visible'); return { state: { helper: await helper(p, 'email') }, ok: a.list }; } },
  { name: 'submit empty', run: async (p) => { await p.locator('#submit').click(); await sleep(300); await settle(p); },
    check: async (p) => { const a = asserts(); a(await inv(p, 'email') && await inv(p, 'password'), 'both inputs invalid'); a(await errText(p, 'email'), 'email error text visible'); a(!(await helper(p, 'email')), 'email helper text replaced'); a(await status(p) === 'Fix the errors', 'status says Fix the errors'); return { state: { e: await errText(p, 'email'), p: await errText(p, 'password') }, ok: a.list }; } },
  { name: 'type bad email', run: async (p) => { await p.locator('ion-input#email input').fill('bad'); await p.keyboard.press('Tab'); await settle(p); },
    check: async (p) => { const a = asserts(); a(await p.locator('ion-input#email').evaluate((e) => e.value) === 'bad', 'email value is bad'); a(await inv(p, 'email'), 'email still invalid'); return { state: { v: 'bad', inv: await inv(p, 'email') }, ok: a.list }; } },
  { name: 'fix email, short password', run: async (p) => { await p.locator('ion-input#email input').fill('ada@example.com'); await p.locator('ion-input#password input').fill('short'); await p.keyboard.press('Tab'); await settle(p); },
    check: async (p) => { const a = asserts(); a(!(await inv(p, 'email')), 'email now valid'); a(await inv(p, 'password'), 'password invalid'); a(await errText(p, 'password'), 'password error text visible'); return { state: { e: await inv(p, 'email'), p: await inv(p, 'password') }, ok: a.list }; } },
  { name: 'valid password, reveal', run: async (p) => { await p.locator('ion-input#password input').fill('correct-horse'); await p.keyboard.press('Tab'); await p.locator('ion-input-password-toggle button').click(); await settle(p); },
    check: async (p) => { const a = asserts(); a(!(await inv(p, 'password')), 'password valid'); a(await p.locator('ion-input#password input').getAttribute('type') === 'text', 'password toggle reveals the text'); return { state: { type: await p.locator('ion-input#password input').getAttribute('type') }, ok: a.list }; } },
  { name: 'check remember me', run: async (p) => { await p.locator('#remember').click(); await sleep(250); await settle(p); },
    check: async (p) => { const a = asserts(); a(await p.locator('#remember').evaluate((e) => e.checked), 'checkbox is checked'); return { state: { checked: true }, ok: a.list }; } },
  { name: 'submit: spinner', run: async (p) => { await p.locator('#submit').click(); await sleep(150); },
    check: async (p) => { const a = asserts(); a(await visible(p, '#submit ion-spinner'), 'spinner shown in the button'); a(await p.locator('#submit').evaluate((e) => e.disabled), 'button disabled while loading'); a(await status(p) === 'Signing in', 'status says Signing in'); return { state: { spinner: await visible(p, '#submit ion-spinner') }, ok: a.list }; } },
  { name: 'toast', run: async (p) => { await presented(p, 'ion-toast'); },
    check: async (p) => { const a = asserts(); const msg = await p.locator('ion-toast .toast-message').innerText().catch(() => ''); a(msg === 'Welcome back, ada@example.com', `toast shows the message (got "${msg}")`); a(await status(p) === 'Signed in as ada@example.com (remembered)', 'status shows the signed-in user'); a(!(await visible(p, '#submit ion-spinner')), 'spinner gone'); return { state: { msg, status: await status(p) }, ok: a.list }; } },
  { name: 'forgot password toast', run: async (p) => { await sleep(2600); await p.locator('#forgot').click(); await presented(p, 'ion-toast'); },
    check: async (p) => { const a = asserts(); const msg = await p.locator('ion-toast .toast-message').innerText().catch(() => ''); a(msg === 'Reset link sent', `second toast shows its message (got "${msg}")`); return { state: { msg }, ok: a.list }; } },
];
