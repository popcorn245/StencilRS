// Runs the script of `pages.prefetch` in a stand-in for the browser (test/pages-prefetch*.test.js).
import { runInNewContext } from 'node:vm';

/** Runs the prefetch script of `html` as the browser would, and returns the elements it adds to the head. */
export const run = (html, connection, nonce = '') => {
  const script = /<script(?: nonce="[^"]*")?>(\(n=>addEventListener\('load'[\s\S]*?)<\/script>/.exec(html)[1];
  const added = [];
  let load;
  runInNewContext(script, {
    window: {},
    setTimeout: (f) => f(),
    navigator: { connection },
    addEventListener: (type, f) => type === 'load' && (load = f),
    document: { currentScript: { nonce }, createElement: (tag) => ({ tag }), head: { append: (e) => added.push(e) } },
  });
  load();
  return added;
};
export const hrefs = (added) => added.filter((e) => e.tag === 'link').map((e) => e.href);
export const documents = (added) => added.filter((e) => e.tag === 'script').flatMap((e) => JSON.parse(e.textContent).prefetch[0].urls);
