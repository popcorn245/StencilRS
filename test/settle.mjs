// A page that server rendered registers its tags once the hydration chunk (runtime-hydrate.js) has loaded, a little after the component modules
// have run (docs/runtime.md, "Hydration chunk"). `settle(page)` waits for that; at once on a page with no server-rendered host.
export const settle = (page) =>
  page.evaluate(async () => {
    const chunk = () => performance.getEntriesByType('resource').find((r) => r.name.endsWith('/runtime-hydrate.js'));
    for (let i = 0; i < 400 && document.querySelector('[s-rs]') && !(chunk() && chunk().responseEnd > 0); i++) await new Promise((r) => setTimeout(r, 5));
    await new Promise((r) => setTimeout(r, 20));
  });
