// Bundle-time patches for Stencil's hydrate runner, in the same guarded text-patch style as the serializer swap in
// ssr.js (`patchSerializer`): each one rewrites the text of a module Stencil ships (mock-doc inside
// `runtime/server/runner.mjs`, or the server runtime inside the ssr factory), never node_modules. All but `idBase` are
// byte-identical by construction (a faster way to compute the same value, or a memo of a pure function); `idBase` adds a
// render option and changes nothing while the option is unset.
//
//   buildHydrate({ runtimePatches: true })                     // default: all of them
//   buildHydrate({ runtimePatches: { selectorCache: false } }) // opt one out
//   buildHydrate({ runtimePatches: false })                    // none (Stencil's own code)
//
// A patch has an `anchor` (text that says "this module has my target") and an `apply` that replaces exact snippets,
// each of which has to occur exactly the expected number of times; otherwise it throws, naming the patch and the
// snippet, rather than ship a runtime that silently lost an optimization or, worse, a half-patched one. The plugin
// also fails the build when an enabled patch found no module to patch (`buildEnd`). A Stencil upgrade that moves
// code lands here as a build error: bump the snippet together with test/ssr-patches.test.js.

const count = (text, needle) => text.split(needle).length - 1;

/** Replaces `from` (which must occur `times` times) with `to`. */
const swap = (patch, code, from, to, times = 1) => {
  const found = count(code, from);
  if (found !== times) throw new Error(`stencilrs ssr patch "${patch}": expected ${times} x \`${from.length > 90 ? `${from.slice(0, 90)}...` : from}\`, found ${found}; has Stencil's runtime changed?`);
  return code.split(from).join(to);
};

/** Text appended to a patched module: the helpers its replacements call. Module scope, so shared by every render. */
const region = (name, body) => `\n//#region stencilrs ssr patch: ${name}\n${body}\n//#endregion\n`;

export const RUNTIME_PATCHES = [
  {
    name: 'selectorCache',
    summary: "memoize nwsapi's selector parse (`closest`, `matches`, `querySelector` re-parse the same selector string on every call, and every render has a new nwsapi instance)",
    anchor: '}, parse = function(selectors, type) {',
    apply: (code) => {
      const out = swap(
        'selectorCache',
        code,
        '}, parse = function(selectors, type) {',
        `}, parse = function(selectors, type) {
			if (typeof selectors === "string" && arguments.length === 2) {
				const hit = $stencilrsParsed.get(selectors);
				if (hit !== void 0) return hit.slice();
				const parsed = parse$original(selectors, type);
				if (Array.isArray(parsed)) {
					if ($stencilrsParsed.size >= 4096) $stencilrsParsed.clear();
					$stencilrsParsed.set(selectors, parsed.slice());
				}
				return parsed;
			}
			return parse$original.apply(this, arguments);
		}, parse$original = function(selectors, type) {`,
      );
      return out + region('selectorCache', 'const $stencilrsParsed = new Map();');
    },
  },
  {
    name: 'attributes',
    summary: 'mock-doc attribute lookups without the Proxy round trips (a trap per property read)',
    anchor: 'var MockAttributeMap = class {',
    apply: (code) => {
      let out = code;
      // The map reaches itself without the Proxy: one trap, once, instead of one per property a method reads.
      out = swap('attributes', out, 'var MockAttributeMap = class {\n\tcaseInsensitive;\n\t__items = [];', 'var MockAttributeMap = class {\n\tcaseInsensitive;\n\t__items = [];\n\t__raw = this;');
      // `getNamedItemNS` already loops over `__items` since Stencil 5.0.0-rc.18 (stenciljs/core#7062).
      // Element methods go straight to the map behind the Proxy (cached per element, valid while `attributes` is the same object).
      out = swap('attributes', out, 'this.attributes.getNamedItem(', '$stencilrsRawAttributes(this).getNamedItem(', 2);
      out = swap('attributes', out, 'this.attributes.getNamedItemNS(', '$stencilrsRawAttributes(this).getNamedItemNS(', 2);
      out = swap('attributes', out, 'this.attributes.removeNamedItemNS(', '$stencilrsRawAttributes(this).removeNamedItemNS(', 2);
      out = swap('attributes', out, 'const attributes = this.attributes;', 'const attributes = $stencilrsRawAttributes(this);', 2);
      return (
        out +
        region(
          'attributes',
          `const $stencilrsAttrOf = Symbol("stencilrs.attributes");
const $stencilrsAttrRaw = Symbol("stencilrs.attributes.raw");
function $stencilrsRawAttributes(elm) {
	let map = elm.__attributeMap;
	if (map == null) map = elm.attributes;
	if (elm[$stencilrsAttrOf] !== map) {
		elm[$stencilrsAttrOf] = map;
		elm[$stencilrsAttrRaw] = map.__raw ?? map;
	}
	return elm[$stencilrsAttrRaw];
}`,
        )
      );
    },
  },
  {
    name: 'elementChildren',
    summary: 'the tree walks behind `getElementsByTagName` / `getElementsByClassName` (nwsapi runs them per query) read `childNodes` in a loop, not through `children` and a throwaway array per node. Stencil 5.0.0-rc.18 (stenciljs/core#7062) took the `children`, `childElementCount` and `firstElementChild` loops this patch used to add',
    anchor: 'function getElementsByTagName(elm, tagName, foundElms) {',
    apply: (code) => {
      let out = code;
      // The same elements in the same order, no array per node.
      out = swap('elementChildren', out, `function getElementsByClassName(elm, classNames, foundElms) {
	const children = elm.children;
	for (let i = 0, ii = children.length; i < ii; i++) {
		const childElm = children[i];`, `function getElementsByClassName(elm, classNames, foundElms) {
	const children = elm.childNodes;
	for (let i = 0, ii = children.length; i < ii; i++) {
		const childElm = children[i];
		if (childElm.nodeType !== 1) continue;`);
      out = swap('elementChildren', out, `function getElementsByTagName(elm, tagName, foundElms) {
	const children = elm.children;
	for (let i = 0, ii = children.length; i < ii; i++) {
		const childElm = children[i];`, `function getElementsByTagName(elm, tagName, foundElms) {
	const children = elm.childNodes;
	for (let i = 0, ii = children.length; i < ii; i++) {
		const childElm = children[i];
		if (childElm.nodeType !== 1) continue;`);
      return out;
    },
  },
  {
    name: 'idBase',
    summary: "the `idBase` render option: a render with `idBase: n` numbers its hydration ids (`s-id`, `c-id`, `o.`/`t.` annotations) from n, with counters of its own, instead of the process-wide ones that only ever grow. Renders without it are untouched",
    anchor: '\tdoc[STENCIL_DOC_DATA] = opts.fullDocument === false ? fragmentDocData : createDocData();',
    apply: (code) =>
      swap(
        'idBase',
        code,
        '\tdoc[STENCIL_DOC_DATA] = opts.fullDocument === false ? fragmentDocData : createDocData();',
        '\tdoc[STENCIL_DOC_DATA] = typeof opts.idBase === "number" ? { hostIds: opts.idBase, rootLevelIds: opts.idBase, staticComponents: new Set() } : opts.fullDocument === false ? fragmentDocData : createDocData();',
      ),
  },
];

/**
 * Patches Stencil now does itself (5.0.0-rc.18, stenciljs/core#7062): `cssCache` became its `ssrCachedCss`. Their names
 * are still accepted in a `runtimePatches` object, and do nothing.
 */
export const RETIRED_PATCHES = ['cssCache'];

/** The patches an `runtimePatches` option selects: `true` or leaving it out is all of them, `false` none, an object opts out by name. */
export const selectPatches = (option = true) => {
  if (option === true) return RUNTIME_PATCHES;
  if (option === false || option == null) return [];
  if (Array.isArray(option)) return option;
  const known = new Set([...RUNTIME_PATCHES.map((p) => p.name), ...RETIRED_PATCHES]);
  for (const name of Object.keys(option)) if (!known.has(name)) throw new Error(`stencilrs ssr: unknown runtime patch "${name}" (known: ${[...known].join(', ')})`);
  return RUNTIME_PATCHES.filter((p) => option[p.name] !== false);
};

/**
 * Applies the given patches to a module's text: each patch whose anchor is in it. Returns the new text and the names
 * applied (a module that has none of the anchors comes back unchanged).
 */
export const patchRuntime = (code, patches = RUNTIME_PATCHES) => {
  const applied = [];
  for (const patch of patches) {
    if (!code.includes(patch.anchor)) continue;
    code = patch.apply(code);
    applied.push(patch.name);
  }
  return { code, applied };
};

/** A Rolldown/Rollup/Vite plugin applying `patchRuntime` to the runner bundle's modules; fails the build if a patch found nothing to patch. */
export const runtimePatchesPlugin = (option = true) => {
  const patches = selectPatches(option);
  const applied = new Set();
  return {
    name: 'stencilrs-runtime-patches',
    transform(code) {
      const result = patchRuntime(code, patches);
      if (!result.applied.length) return null;
      for (const name of result.applied) applied.add(name);
      return { code: result.code, map: null };
    },
    buildEnd() {
      const missing = patches.filter((p) => !applied.has(p.name)).map((p) => p.name);
      if (missing.length) throw new Error(`stencilrs ssr: runtime patch(es) ${missing.join(', ')} found no module to patch, so the unpatched runtime would ship; has Stencil's runtime changed? (opt out with runtimePatches: { name: false })`);
    },
  };
};
