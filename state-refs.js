// A resumable page's state by reference. A component whose render shows a member as its first text hole (`<h3>{this.name}</h3>`)
// is compiled with `static __tx = { name: <that hole's claim> }` (crates/stencilrs_transform/src/ssr.rs); when the member
// holds a string the page writes as it is, its state entry gives the hole's number instead of the text, under `#`
// (`{"price":1,"#":{"name":6}}`), and the client reads the text from the page when the host resumes (runtime-hydrate.js,
// `shownText`). The compiled `__ssr` writes the same (`__sp.R`), so every renderer writes one page.

// STENCILRS_STATE_REFS=0 writes every string out (the format before references).
const OFF = typeof process !== 'undefined' && process.env?.STENCILRS_STATE_REFS === '0';
// A string a page writes as it is, in its markup and in JSON (no escapes), and longer than a hole's number.
const BAD = /[&<>"\\\u0000-\u001f\u2028\u2029]/;
export const refable = OFF ? () => false : (v) => typeof v === 'string' && v.length > 2 && !BAD.test(v);

/** Moves the members of `e` (a state entry: an object of values) that the class shows by reference under `#`; returns `e`. */
export const txRefs = (C, e) => {
  const tx = C.__tx;
  if (tx === undefined || OFF) return e;
  let refs = null;
  for (const k in tx) {
    if (refable(e[k])) {
      (refs ||= {})[k] = tx[k];
      delete e[k];
    }
  }
  if (refs !== null) e['#'] = refs;
  return e;
};
