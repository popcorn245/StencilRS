// Patches for Stencil's client runtime (`dist/runtime/client/runtime.js` and `lazy.js`), applied by the Vite plugin's `transform`
// hook to the text of the module Stencil ships (never node_modules), in the same guarded text-patch style as ssr-patches.js:
// each snippet has to occur exactly the expected number of times, otherwise it throws, naming the patch.
//
// These fix two bugs in Stencil's own runtime: a race in its hydration, which moves the light-DOM children of a shadow host back
// to their authored place, and a first render that wipes an attribute read by `@AttrDeserialize`. Remove each once Stencil fixes it.

const count = (text, needle) => text.split(needle).length - 1;

/** Replaces `from` (which must occur `times` times) with `to`. */
const swap = (patch, code, from, to, times = 1) => {
  const found = count(code, from);
  if (found !== times) throw new Error(`stencilrs client patch "${patch}": expected ${times} x \`${from.length > 90 ? `${from.slice(0, 90)}...` : from}\`, found ${found}; has Stencil's runtime changed?`);
  return code.split(from).join(to);
};

export const CLIENT_RUNTIME_PATCHES = [
  {
    name: 'orgLocationOrder',
    summary: "`initializeClientHydrate` also tests `parentElement.shadowRoot`, which is set only once that parent's module has loaded, so with per-tag modules a load-order race decides whether a light-DOM child goes back to its authored place or stays in its slot position (`s-en === \"\"` already says the parent is a shadow component)",
    from: 'if (orgLocationNode.parentElement.shadowRoot && orgLocationNode["s-en"] === "")',
    to: 'if (orgLocationNode["s-en"] === "")',
  },
  {
    name: 'serializedHostAttr',
    summary: "On the first render `renderVdom` reflects a host attribute that is already present from the prop itself, skipping the `@PropSerialize` value; since rc.18 `setAccessor` removes an attribute whose value is an object, so a `@AttrDeserialize` prop read from its attribute (a `Date`, say) had that attribute removed, then deserialized from `null`. Props with a serialized value keep it",
    from: '].includes(key)) rootVnode.$attrs$[key] = hostElm[key];',
    to: '].includes(key) && !(BUILD$1.serializer && cmpMeta.$attrsToReflect$?.some(([prop, attr]) => attr === key && hostRef.$serializerValues$.has(prop)))) rootVnode.$attrs$[key] = hostElm[key];',
  },
];

/** Stencil's client runtime files, by path. */
export const CLIENT_RUNTIME_RE = /\/node_modules\/@stencil\/core\/dist\/runtime\/client\/(?:runtime|lazy)\.js$/;

/** Applies every client patch to `code` when `file` is one of Stencil's client runtime files; anything else comes back unchanged. */
export const applyClientRuntimePatches = (code, file) => {
  if (!CLIENT_RUNTIME_RE.test(file.replaceAll('\\', '/'))) return code;
  let out = code;
  for (const p of CLIENT_RUNTIME_PATCHES) out = swap(p.name, out, p.from, p.to);
  return out;
};
