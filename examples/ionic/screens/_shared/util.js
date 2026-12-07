// Shared by every screen: inline SVG/data-URL images (no network), a tiny hyperscript, a readout for tests.
const hues = [210, 340, 120, 30, 270, 180, 50, 300];
export const avatar = (seed, size = 64) => {
  const h = hues[seed % hues.length];
  const letter = String.fromCharCode(65 + (seed % 26));
  return 'data:image/svg+xml,' + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 64 64"><rect width="64" height="64" fill="hsl(${h} 60% 55%)"/><circle cx="32" cy="26" r="12" fill="hsl(${h} 60% 85%)"/><path d="M8 64c2-16 14-22 24-22s22 6 24 22z" fill="hsl(${h} 60% 85%)"/><text x="32" y="58" font-size="14" text-anchor="middle" fill="#fff" font-family="sans-serif">${letter}</text></svg>`);
};
export const thumb = (seed) => {
  const h = hues[(seed * 3) % hues.length];
  return 'data:image/svg+xml,' + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="80" height="80" viewBox="0 0 80 80"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="hsl(${h} 70% 60%)"/><stop offset="1" stop-color="hsl(${(h + 60) % 360} 70% 40%)"/></linearGradient></defs><rect width="80" height="80" fill="url(#g)"/><circle cx="56" cy="24" r="8" fill="#fff" fill-opacity=".8"/><path d="M0 80l28-34 22 22 12-12 18 24z" fill="#fff" fill-opacity=".6"/></svg>`);
};
const icon = (d) => 'data:image/svg+xml,' + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"><path d="${d}" fill="currentColor"/></svg>`);
export const icons = {
  home: icon('M256 48L48 224v240h144V320h128v144h144V224z'),
  search: icon('M221 48a173 173 0 100 346 173 173 0 000-346zm130 300l110 110-32 32-110-110z'),
  info: icon('M256 32a224 224 0 100 448 224 224 0 000-448zm-24 112h48v48h-48zm0 96h48v128h-48z'),
  menu: icon('M64 128h384v48H64zm0 104h384v48H64zm0 104h384v48H64z'),
  trash: icon('M128 128h256l-16 320H144zM96 80h320v32H96zM208 32h96v48h-96z'),
  star: icon('M256 32l66 140 150 20-110 104 28 150-134-72-134 72 28-150L40 192l150-20z'),
  archive: icon('M64 96h384v96H64zM96 224h320v224H96zm96 48v40h128v-40z'),
};
// `h('ion-item', {button: true, onclick}, child, 'text')`: attributes (true -> empty attribute), `.prop` sets a property, `on*` listens.
export const h = (tag, attrs = {}, ...kids) => {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs ?? {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k.startsWith('.')) el[k.slice(1)] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat()) el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return el;
};
export const $ = (sel, root = document) => root.querySelector(sel);
