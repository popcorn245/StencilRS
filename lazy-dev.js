// `lazy: { dev: true }` (docs/vite-plugin.md): the dev server's side of lazy-client.js. A build writes one manifest for the whole app when it is done; here
// each module that imported components for their side effect hands over the ones it named when it runs, and the loader starts once the entry has run.
import { boot } from './lazy-client.js';

const manifest = { t: {}, u: {}, w: {} };
let started = false;

/** `tags`: tag -> the URL of its module; `uses`: tag -> the tags it renders, which load with it; `warm`: the `lazy.warm` option. */
export const addLazy = (tags, uses, warm) => {
  if (!started && !Object.keys(manifest.t).length) {
    queueMicrotask(() => {
      started = true;
      boot(manifest);
    });
  }
  if (!started) {
    Object.assign(manifest.t, tags);
    Object.assign(manifest.u, uses);
    Object.assign(manifest.w, warm);
    return;
  }
  // A module loaded later (a route): the loader is running with the tags it was given, so these load now, as their imports would have.
  for (const [tag, url] of Object.entries(tags)) if (!manifest.t[tag]) import(/* @vite-ignore */ new URL(url, import.meta.url).href);
};
