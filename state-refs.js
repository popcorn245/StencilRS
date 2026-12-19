// A resumable page's state by reference. A component whose render shows a member as its first text hole (`<h3>{this.name}</h3>`)
// is compiled with `static __tx = { name: <that hole's claim> }` (crates/stencilrs_transform/src/ssr.rs); when the member
// holds a string the page writes as it is, its state entry gives the hole's number instead of the text, under `#`
// (`{"price":1,"#":{"name":6}}`); a number shown as text whose text reads back as it (`$<!--^t7-->4.70`) goes
// as `~claim` (`"price":-8`), checked as the page is written, and the client reads the text from the page when the host resumes (runtime-hydrate.js,
// `shownText`). The compiled `__ssr` writes the same (`__sp.R`), so every renderer writes one page.

// STENCILRS_STATE_REFS=0 writes every string out (the format before references).
const OFF = typeof process !== 'undefined' && process.env?.STENCILRS_STATE_REFS === '0';
// A string a page writes as it is, in its markup and in JSON (no escapes), and longer than a hole's number.
const BAD = /[&<>"\\\u0000-\u001f\u2028\u2029]/;
export const refable = OFF ? () => false : (v) => typeof v === 'string' && v.length > 2 && !BAD.test(v);

/** The text a server page shows after the claim mark `^t<c>` in `html` (a host's markup), or null; with `safe` false, null as well when a
 *  host or relocated content comes before the mark, where the client's walk (runtime-hydrate.js `shownText`) would not look. */
export const textAt = (html, c, safe) => {
  const m = `<!--^t${c}-->`;
  const i = html.indexOf(m);
  if (i < 0) return null;
  if (!safe && (html.lastIndexOf('r:l', i) >= 0 || html.lastIndexOf(' s-rs', i) >= 0)) return null;
  const j = i + m.length;
  const k = html.indexOf('<', j);
  return html.slice(j, k < 0 ? html.length : k);
};
/** Whether the number `v` reads back exactly from the text `t` a page shows (`Number(t)`, as the client reads it). */
export const numRef = (t, v) => typeof v === 'number' && t !== null && t.trim() !== '' && Number(t) === v;

/** Moves the members of `e` (a state entry: an object of values) that the class shows by reference under `#`; returns `e`.
 *  A claim of 0 or more is a string shown as it is; a negative one (`~claim`) a number whose shown text reads back as it, which
 *  takes `textOf(claim)`, the text the page shows there (without it, numbers are written out). */
export const txRefs = (C, e, textOf) => {
  const tx = C.__tx;
  if (tx === undefined || OFF) return e;
  let refs = e['#'] || null;
  for (const k in tx) {
    const c = tx[k];
    if (c >= 0 ? refable(e[k]) : textOf !== undefined && numRef(textOf(~c), e[k])) {
      (refs ||= {})[k] = c;
      delete e[k];
    }
  }
  if (refs !== null) e['#'] = refs;
  return e;
};

/** Whether the class shows a number by reference (a negative claim in `__tx`), which needs the host's markup to check. */
export const hasNumRefs = (C) => {
  if (C.__tx === undefined || OFF) return false;
  for (const k in C.__tx) if (C.__tx[k] < 0) return true;
  return false;
};
