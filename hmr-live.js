// What the open page shows is updated first when an edit reaches many components (dev only; imported by hmr-client.js and runtime-hot.js).
// A util or a theme partial that 1,600 components share takes over a second to send again; the ones on screen are a few dozen of them.

/** tag -> the URL of the module that defines it. */
export const moduleOf = new Map();
/** Below this many modules an update is as fast in any order. */
const MANY = 24;

export const updateShownFirst = (hot, shownTags) => {
  // The dev server asks before it compiles many stylesheets (vite-hot.js).
  hot.on('stencilrs:live', ({ id }) => hot.send('stencilrs:live', { id, tags: shownTags() }));
  // Vite requests every module of an update at once, and what those import (the file that was edited, for one) behind all of them. The modules of the
  // components on screen are run here before Vite goes on: it then finds them loaded, under the same URL.
  hot.on('vite:beforeUpdate', ({ updates }) => {
    if (updates.length <= MANY) return undefined;
    const stamps = new Map(updates.map((u) => [u.path, u.timestamp]));
    const base = import.meta.env?.BASE_URL ?? '/';
    const load = (tag) => {
      const url = moduleOf.get(tag)?.split('?')[0];
      if (!url) return undefined;
      const path = new URL(url).pathname;
      const stamp = stamps.get(path) ?? stamps.get(path.replace(base, '/'));
      return stamp && import(/* @vite-ignore */ `${url}?t=${stamp}`).catch(() => {}); // Vite's own import reports it
    };
    return Promise.all(shownTags().map(load));
  });
};
