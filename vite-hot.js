// The dev server's side of an edit that many stylesheets share (vite.js `restyle`): the ones of components on screen are compiled first. A theme partial
// in 1,600 stylesheets takes over a second to compile; the open page shows a few dozen of them (hmr-live.js is the page's side).

/** Below this many stylesheets an update is as fast in any order: the pages are not asked. */
export const MANY = 24;

/** Asks the open pages which custom elements they show (hmr-live.js answers): `onAnswer(tags)` for each page, until the function returned is called. */
export const createLive = (server) => {
  const asked = new Map();
  let last = 0;
  server.ws.on('stencilrs:live', ({ id, tags } = {}) => {
    if (Array.isArray(tags)) asked.get(id)?.(new Set(tags));
  });
  return (onAnswer) => {
    const id = ++last;
    asked.set(id, onAnswer);
    server.ws.send({ type: 'custom', event: 'stencilrs:live', data: { id } });
    return () => asked.delete(id);
  };
};

/** Moves the items for which `first` holds to the front of `queue`. */
export const moveToFront = (queue, first) => queue.sort((a, b) => first(b) - first(a));

/**
 * Empties `queue` from the front, a few at a time. Every 10 ms the event loop gets a turn, to send what is done and to hear what comes first
 * (a synchronous Sass would keep it all back).
 */
export const drain = async (queue, work) => {
  let last = performance.now();
  let turn = null;
  const worker = async () => {
    while (queue.length) {
      if (performance.now() - last > 10) {
        await (turn ??= new Promise(setImmediate).then(() => ((turn = null), (last = performance.now()))));
        continue;
      }
      await work(queue.shift());
    }
  };
  await Promise.all(Array.from({ length: 8 }, worker));
};
