// The hydration marks of a @Page's static elements (`s-static`, runtime-string.js), taken out of the markup: what the client would read to take them over,
// which it never does. Only a static element's own marks go. One that names another component (`r:n="2.6"`, a node an interactive component wrote into a
// static one) stays, and so does everything inside an element that is hydrated (`s-rs`). The id `x` is a static element's, where a mark names one.

const TOKEN = /<!--([\s\S]*?)-->|<(\/?)([a-zA-Z][^\s/>]*)((?:\s+[^\s=/>]+(?:="[^"]*")?)*)\s*(\/?)>/g;
const ATTR = /\s+([^\s=/>]+)(="([^"]*)")?/g;
const MARK = /^\^(t?)([\d.,x]*)(~\d+:\d+(?:\*\d+)?)?(?:@(\d+|x))?(!?)$/;
const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);
const RAW = new Set(['style', 'script', 'textarea', 'title']);

/** The claims of `list` that are another, hydrated, component's (or any hydrated one's, outside a static element). */
const kept = (list, mine) =>
  list
    .split(',')
    .filter((c) => c !== '' && !c.startsWith('x.') && (!mine || c.includes('.')))
    .join(',');

const comment = (data, mine) => {
  const m = MARK.exec(data);
  if (!m) return `<!--${data}-->`;
  const [, text, claims, skip = '', owner, hidden] = m;
  const list = kept(claims, mine);
  const slot = owner !== undefined && owner !== 'x' ? `@${owner}${hidden}` : '';
  if (list === '' && slot === '') return '';
  return `<!--^${text}${list}${list === '' ? '' : skip}${slot}-->`;
};

/** Rewrites `pieces` (the markup, as strings and hole objects) in place; a hole may be inside an element, so the open elements carry over. */
export function stripStatic(pieces) {
  const open = []; // [name, inside a static element]
  let raw = null;
  const strip = (html) =>
    html.replace(TOKEN, (whole, data, close, name, attrs, selfClosed) => {
      const tag = name?.toLowerCase();
      if (raw !== null) {
        if (close && tag === raw) (raw = null), open.pop();
        return whole;
      }
      const mine = open.length > 0 && open[open.length - 1][1];
      if (data !== undefined) return data.startsWith('^') ? comment(data, mine) : whole;
      if (close) {
        for (let i = open.length - 1; i >= 0; i--) {
          if (open[i][0] !== tag) continue;
          open.length = i;
          break;
        }
        return whole;
      }
      let self = null;
      for (const a of attrs.matchAll(ATTR)) {
        if (a[1] === 's-static') self = true;
        else if (a[1] === 's-rs') self = false;
      }
      let slotted = true;
      const out = attrs.replace(ATTR, (attr, key, _, value) => {
        if (key === 'r:n') {
          const list = kept(value, mine);
          return list === '' ? '' : ` r:n="${list}"`;
        }
        if (key === 'r:e') {
          const at = value.indexOf(':');
          return (at < 0 ? mine : value.startsWith('x:')) ? '' : attr;
        }
        if (key === 'r:l') return (slotted = value !== 'x') ? attr : '';
        if (key === 'r:h') return slotted ? attr : '';
        if (key === 'r:s') return self ? '' : attr;
        return attr;
      });
      if (!VOID.has(tag) && !selfClosed) {
        open.push([tag, self ?? mine]);
        if (RAW.has(tag)) raw = tag;
      }
      return out === attrs ? whole : `<${name}${out}${selfClosed}>`;
    });
  // The strings between two holes are one run of markup (a tag can be split over several of them).
  let out = [];
  let run = '';
  for (const piece of pieces) {
    if (typeof piece === 'string') run += piece;
    else {
      out.push(strip(run), piece);
      run = '';
    }
  }
  out.push(strip(run));
  pieces.splice(0, pieces.length, ...out);
}
