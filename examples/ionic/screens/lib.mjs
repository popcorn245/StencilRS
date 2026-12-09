// Helpers shared by the step scripts. Locators pierce open shadow roots, so 'ion-input#email input' reaches the native input.
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const asserts = () => {
  const list = [];
  const a = (cond, what) => (list.push([!!cond, what]), !!cond);
  return Object.assign(a, { list });
};
// every ion-* element in the light DOM is defined and `hydrated` (lazy builds define a tag when it is first seen)
export const hydrated = (page, timeout = 15000) =>
  page.waitForFunction(() => [...document.querySelectorAll('*')].filter((e) => e.localName.startsWith('ion-')).every((e) => customElements.get(e.localName) && e.classList.contains('hydrated')), null, { timeout });
export const settle = async (page, ms = 350) => {
  await page.evaluate(() => Promise.all([...document.querySelectorAll('*')].filter((e) => e.componentOnReady).map((e) => Promise.race([e.componentOnReady(), new Promise((r) => setTimeout(r, 1500))]))));
  await sleep(ms);
};
// an overlay is presented once Ionic drops overlay-hidden (and, for a modal, adds show-modal)
export const presented = async (page, sel, timeout = 8000) => {
  await page.waitForFunction((s) => { const e = document.querySelector(s); return e && e.classList.contains('hydrated') && !e.classList.contains('overlay-hidden'); }, sel, { timeout });
  await settle(page, 250);
};
export const dismissed = async (page, sel, timeout = 8000) => {
  await page.waitForFunction((s) => { const e = document.querySelector(s); return !e || e.classList.contains('overlay-hidden'); }, sel, { timeout });
  await settle(page, 250);
};
// text of a shadow-root part
export const part = (page, host, inner) => page.locator(`${host} ${inner}`).first().innerText().catch(() => null);
export const visible = (page, sel) => page.locator(sel).first().isVisible().catch(() => false);
export const box = async (page, sel) => {
  const b = await page.locator(sel).first().boundingBox();
  if (!b) throw new Error(`no box for ${sel}`);
  return b;
};
export const center = (b) => [b.x + b.width / 2, b.y + b.height / 2];
// mouse drag along points, in small steps
export const drag = async (page, [x0, y0], [x1, y1], { steps = 14, delay = 16, hold = 0 } = {}) => {
  await page.mouse.move(x0, y0);
  await page.mouse.down();
  if (hold) await sleep(hold);
  for (let i = 1; i <= steps; i++) {
    await page.mouse.move(x0 + ((x1 - x0) * i) / steps, y0 + ((y1 - y0) * i) / steps);
    await sleep(delay);
  }
  await page.mouse.up();
};
