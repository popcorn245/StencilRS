// Patches for Stencil's client runtime (`dist/runtime/client/runtime.js` and `lazy.js`), applied by the Vite plugin's `transform`
// hook to the text of the module Stencil ships (never node_modules), in the same guarded text-patch style as ssr-patches.js:
// each snippet has to occur exactly the expected number of times, otherwise it throws, naming the patch.
//
// This fixes a race in Stencil's own hydration, which moves the light-DOM children of a shadow host back to their authored place.
// Remove this module once Stencil fixes it upstream.

/** Replaces `from` (which must occur `times` times) with `to`. */
const swap = (patch, code, from, to, times = 1) => {
  const parts = code.split(from);
  const found = parts.length - 1;
  if (found !== times) throw new Error(`stencilrs client patch "${patch}": expected ${times} x \`${from.length > 90 ? `${from.slice(0, 90)}...` : from}\`, found ${found}; has Stencil's runtime changed?`);
  return parts.join(to);
};

export const CLIENT_RUNTIME_PATCHES = [
  {
    name: 'orgLocationOrder',
    summary: "`initializeClientHydrate` also tests `parentElement.shadowRoot`, which is set only once that parent's module has loaded, so with per-tag modules a load-order race decides whether a light-DOM child goes back to its authored place or stays in its slot position (`s-en === \"\"` already says the parent is a shadow component)",
    from: 'if (orgLocationNode.parentElement.shadowRoot && orgLocationNode["s-en"] === "")',
    to: 'if (orgLocationNode["s-en"] === "")',
  },
];

/**
 * `lazy` builds only (lazy-client.js), where a tag's elements can be in the page long before the tag is defined:
 * - `lazyCreateElement`: tell the loader every custom element the virtual DOM creates. The loader's observer does not see into shadow roots, and a tag the
 *   templates do not name (`const Tag = 'x-a'; <Tag />`) is in no `uses` list; runtime.js of the stencilrs runtime makes the same call for a dynamic tag.
 * - `lazyKeepProps`: a property set on an element before its upgrade is an own property, which the component's class field (`label = ''`) then overwrites.
 *   `H` (what every component extends) reads them before the fields run and puts them in `s-pp`, which `connectedCallback` applies.
 */
export const LAZY_RUNTIME_PATCHES = [
  {
    name: 'lazyCreateElement',
    from: ': win.document.createElement(tag, registryOpts);',
    to: ': win.document.createElement(tag, registryOpts);\n\t\tif (tag.includes("-")) globalThis.$rsLazy?.(tag);',
  },
  {
    name: 'lazyKeepProps',
    from: 'const H = win.HTMLElement || class {};',
    to: 'const H = win.HTMLElement ? class extends win.HTMLElement {\n\tconstructor() {\n\t\tsuper();\n\t\tfor (const key of Object.keys(this)) if (!key.startsWith("s-")) (this["s-pp"] ||= new Map()).set(key, this[key]);\n\t}\n} : class {};',
  },
];

export const applyLazyRuntimePatch = (code, file) => {
  if (!/\/node_modules\/@stencil\/core\/dist\/runtime\/client\/runtime\.js$/.test(file.replaceAll('\\', '/').split('?')[0])) return code;
  return LAZY_RUNTIME_PATCHES.reduce((out, p) => swap(p.name, out, p.from, p.to), code);
};

/** Stencil's client runtime files, by path. */
export const CLIENT_RUNTIME_RE = /\/node_modules\/@stencil\/core\/dist\/runtime\/client\/(?:runtime|lazy)\.js$/;

/** Applies every client patch to `code` when `file` is one of Stencil's client runtime files; anything else comes back unchanged. */
export const applyClientRuntimePatches = (code, file) => {
  if (!CLIENT_RUNTIME_RE.test(file.replaceAll('\\', '/'))) return code;
  let out = code;
  for (const p of CLIENT_RUNTIME_PATCHES) out = swap(p.name, out, p.from, p.to);
  return out;
};
