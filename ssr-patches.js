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
				if (hit !== void 0) return type ? (hit.length === 1 ? [hit[0]] : hit.slice()) : hit;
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
	const children = elementChildren(elm);
	for (let i = 0, ii = children.length; i < ii; i++) {
		const childElm = children[i];`, `function getElementsByClassName(elm, classNames, foundElms) {
	const children = elm._childNodes;
	for (let i = 0, ii = children.length; i < ii; i++) {
		const childElm = children[i];
		if (childElm.nodeType !== 1) continue;`);
      out = swap('elementChildren', out, `function getElementsByTagName(elm, tagName, foundElms) {
	const children = elementChildren(elm);
	for (let i = 0, ii = children.length; i < ii; i++) {
		const childElm = children[i];`, `function getElementsByTagName(elm, tagName, foundElms) {
	const children = elm._childNodes;
	for (let i = 0, ii = children.length; i < ii; i++) {
		const childElm = children[i];
		if (childElm.nodeType !== 1) continue;`);
      return out;
    },
  },
  {
    name: 'simpleSelectors',
    summary: "`closest`, `matches`, `querySelector` and `querySelectorAll` answer a single compound selector (a tag and attribute tests, or a comma list of them: `style`, `ion-app`, `meta[name=csp-nonce]`, `[slot]`, `ion-toggle:not([disabled]), ion-radio:not([disabled])`) with a plain tree walk, not nwsapi's compile-and-run (Stencil's own `addStyle` asks `meta[name=csp-nonce]` and `style` per component, `closest('ion-app')` per Ionic component; nwsapi also collects every match for `querySelector`, then takes the first). Anything else goes to nwsapi",
    anchor: '\tclosest(selector) {\n\t\treturn (this.ownerDocument ?? this)._getDOMSelector().closest(selector, this);',
    apply: (code) => {
      let out = code;
      out = swap(
        'simpleSelectors',
        out,
        '\tclosest(selector) {\n\t\treturn (this.ownerDocument ?? this)._getDOMSelector().closest(selector, this);',
        '\tclosest(selector) {\n\t\tconst simple = $stencilrsSimple(selector, false);\n\t\tif (simple !== null) return $stencilrsClosest(this, simple);\n\t\treturn (this.ownerDocument ?? this)._getDOMSelector().closest(selector, this);',
      );
      out = swap(
        'simpleSelectors',
        out,
        '\tmatches(selector) {\n\t\treturn (this.ownerDocument ?? this)._getDOMSelector().match(selector, this);',
        '\tmatches(selector) {\n\t\tconst simple = $stencilrsSimple(selector, false);\n\t\tif (simple !== null) return this.nodeType === 1 && simple(this);\n\t\treturn (this.ownerDocument ?? this)._getDOMSelector().match(selector, this);',
      );
      out = swap(
        'simpleSelectors',
        out,
        '\tquerySelector(selector) {\n\t\treturn (this.ownerDocument ?? this)._getDOMSelector().select(selector, this)[0] ?? null;',
        '\tquerySelector(selector) {\n\t\tconst simple = $stencilrsSimple(selector, true);\n\t\tif (simple !== null) return $stencilrsFind(this, simple, null);\n\t\treturn (this.ownerDocument ?? this)._getDOMSelector().select(selector, this)[0] ?? null;',
      );
      out = swap(
        'simpleSelectors',
        out,
        '\tquerySelectorAll(selector) {\n\t\treturn (this.ownerDocument ?? this)._getDOMSelector().select(selector, this);',
        '\tquerySelectorAll(selector) {\n\t\tconst simple = $stencilrsSimple(selector, true);\n\t\tif (simple !== null) {\n\t\t\tconst found = [];\n\t\t\t$stencilrsFind(this, simple, found);\n\t\t\treturn found;\n\t\t}\n\t\treturn (this.ownerDocument ?? this)._getDOMSelector().select(selector, this);',
      );
      return (
        out +
        region(
          'simpleSelectors',
          `const $stencilrsSimpleCache = new Map();
const $stencilrsSimpleMatchCache = new Map();
// Attributes whose value HTML compares case-insensitively in a selector: left to nwsapi.
const $stencilrsCaseless = new Set(["accept", "accept-charset", "align", "alink", "axis", "bgcolor", "charset", "checked", "clear", "codetype", "color", "compact", "declare", "defer", "dir", "direction", "disabled", "enctype", "face", "frame", "hreflang", "http-equiv", "lang", "language", "link", "media", "method", "multiple", "nohref", "noresize", "noshade", "nowrap", "readonly", "rel", "rev", "rules", "scope", "scrolling", "selected", "shape", "target", "text", "type", "valign", "valuetype", "vlink"]);
const $stencilrsCompound = /^(?:([a-z][a-z0-9-]*)|\\*)?((?:\\[[a-z][a-z0-9-]*(?:=(?:"[^"'\\\\,]*"|[\\w-]+))?\\]|\\.[a-zA-Z_][\\w-]*|#[a-zA-Z_][\\w-]*)*)((?::not\\((?:\\[[a-z][a-z0-9-]*\\]|\\.[a-zA-Z_][\\w-]*)\\))*)$/;
const $stencilrsPart = /\\[([a-z][a-z0-9-]*)(?:=(?:"([^"'\\\\,]*)"|([\\w-]+)))?\\]|\\.([a-zA-Z_][\\w-]*)|#([a-zA-Z_][\\w-]*)/g;
const $stencilrsNot = /:not\\((?:\\[([a-z][a-z0-9-]*)\\]|\\.([a-zA-Z_][\\w-]*))\\)/g;
function $stencilrsItems(e) {
	let map = e.__attributeMap;
	if (map == null) return null;
	if (typeof $stencilrsRawAttributes === "function") map = $stencilrsRawAttributes(e);
	return map.__items;
}
function $stencilrsFindAttr(items, name) {
	if (items === null) return null;
	for (let i = 0, ii = items.length; i < ii; i++) {
		const attr = items[i];
		if (attr.localName === name && (attr.namespaceURI == null || attr.namespaceURI === "http://www.w3.org/1999/xhtml")) return attr.value;
	}
	return null;
}
function $stencilrsHasClass(cls, name, spaceOnly) {
	if (cls === null) return false;
	const nlen = name.length;
	const clen = cls.length;
	if (clen < nlen) return false;
	if (clen === nlen) return cls === name;
	let pos = 0;
	for (;;) {
		const idx = cls.indexOf(name, pos);
		if (idx === -1) return false;
		const before = idx === 0 ? 32 : cls.charCodeAt(idx - 1);
		const after = idx + nlen === clen ? 32 : cls.charCodeAt(idx + nlen);
		if (spaceOnly) {
			if (before === 32 && after === 32) return true;
		} else if ((before === 32 || before === 9 || before === 10 || before === 12 || before === 13) && (after === 32 || after === 9 || after === 10 || after === 12 || after === 13)) return true;
		pos = idx + 1;
	}
}
/** A predicate for a selector that is one compound (or a comma list of them), or null for anything else (nwsapi handles those). */
function $stencilrsSimple(selector, forSelect) {
	if (typeof selector !== "string") return null;
	const cache = forSelect ? $stencilrsSimpleCache : $stencilrsSimpleMatchCache;
	let test = cache.get(selector);
	if (test !== void 0) return test;
	test = $stencilrsCompileList(selector, forSelect);
	if (cache.size >= 1024) cache.clear();
	cache.set(selector, test);
	return test;
}
function $stencilrsCompileList(selector, forSelect) {
	if (!selector.includes(",")) return $stencilrsCompileSimple(selector, forSelect);
	const tests = [];
	for (const one of selector.split(",")) {
		const test = $stencilrsCompileSimple(one.trim(), forSelect);
		if (test === null) return null;
		tests.push(test);
	}
	return (e) => {
		for (let i = 0; i < tests.length; i++) if (tests[i](e)) return true;
		return false;
	};
}
function $stencilrsCompileSimple(selector, forSelect) {
	const m = selector.length > 0 ? $stencilrsCompound.exec(selector) : null;
	if (m === null) return null;
	const tag = m[1] ?? null;
	const rest = m[2];
	const attrs = [];
	const classes = [];
	let id = null;
	$stencilrsPart.lastIndex = 0;
	let part;
	while ((part = $stencilrsPart.exec(rest)) !== null) {
		if (part[1] !== void 0) {
			const value = part[2] ?? part[3] ?? null;
			// \`class\`, \`id\` and \`style\` have rules of their own in nwsapi, and some values compare case-insensitively: those stay with it.
			if (part[1] === "class" || part[1] === "id" || part[1] === "style") return null;
			if (value !== null && (value === "" || $stencilrsCaseless.has(part[1]))) return null;
			attrs.push(part[1], value);
		} else if (part[4] !== void 0) {
			if (part[4] === "null") return null;
			classes.push(part[4]);
		} else {
			if (part[5] === "null" || (id !== null && id !== part[5])) return null;
			id = part[5];
		}
	}
	const absent = [];
	const notClasses = [];
	$stencilrsNot.lastIndex = 0;
	let not;
	while ((not = $stencilrsNot.exec(m[3])) !== null) {
		if (not[1] !== void 0) {
			if (not[1] === "class" || not[1] === "id" || not[1] === "style") return null;
			absent.push(not[1]);
		} else {
			if (not[2] === "null") return null;
			notClasses.push(not[2]);
		}
	}
	if (tag === null && rest === "" && absent.length === 0 && notClasses.length === 0) return null;
	const upper = tag === null ? null : tag.toUpperCase();
	const needAttrs = attrs.length > 0 || classes.length > 0 || id !== null || absent.length > 0 || notClasses.length > 0;
	const needClass = classes.length > 0 || notClasses.length > 0;
	// Stencil 5.0.0-rc.26 (stenciljs/core#7084) splits class tokens on any ASCII whitespace in getElementsByClassName too, so select(), match() and closest() agree.
	const optClassIdx = -1;
	return (e) => {
		if (upper !== null) {
			const name = e.nodeName;
			if (name !== upper && name.toLowerCase() !== tag) return false;
		}
		if (!needAttrs) return true;
		const items = $stencilrsItems(e);
		if (id !== null && $stencilrsFindAttr(items, "id") !== id) return false;
		if (needClass) {
			const cls = $stencilrsFindAttr(items, "class");
			for (let i = 0; i < classes.length; i++) if (!$stencilrsHasClass(cls, classes[i], i === optClassIdx)) return false;
			for (let i = 0; i < notClasses.length; i++) if ($stencilrsHasClass(cls, notClasses[i], false)) return false;
		}
		for (let i = 0; i < attrs.length; i += 2) {
			const v = $stencilrsFindAttr(items, attrs[i]);
			if (attrs[i + 1] === null) {
				if (v === null) return false;
			} else if (v !== attrs[i + 1]) return false;
		}
		for (let i = 0; i < absent.length; i++) if ($stencilrsFindAttr(items, absent[i]) !== null) return false;
		return true;
	};
}
function $stencilrsClosest(from, test) {
	for (let e = from; e; e = e.parentElement) if (e.nodeType === 1 && test(e)) return e;
	return null;
}
/** Descendants of \`root\` (not root itself) that pass \`test\`, in document order: the first one, or all of them pushed to \`all\`. */
function $stencilrsFind(root, test, all) {
	const nodes = root.childNodes;
	for (let i = 0, ii = nodes.length; i < ii; i++) {
		const node = nodes[i];
		if (node.nodeType !== 1) continue;
		if (test(node)) {
			if (all === null) return node;
			all.push(node);
		}
		const hit = $stencilrsFind(node, test, all);
		if (hit !== null && all === null) return hit;
	}
	return null;
}`,
        )
      );
    },
  },
  {
    name: 'idBase',
    summary: "the `idBase` render option: a render with `idBase: n` numbers its hydration ids (`s-id`, `c-id`, `o.`/`t.` annotations) from n, with counters of its own, instead of the process-wide ones that only ever grow. Renders without it are untouched",
    anchor: '\tdoc[STENCIL_DOC_DATA] = factoryOpts.docData ?? (factoryOpts.fullDocument === false ? fragmentDocData : createDocData());',
    apply: (code) =>
      swap(
        'idBase',
        code,
        '\tdoc[STENCIL_DOC_DATA] = factoryOpts.docData ?? (factoryOpts.fullDocument === false ? fragmentDocData : createDocData());',
        '\tdoc[STENCIL_DOC_DATA] = factoryOpts.docData ?? (typeof opts.idBase === "number" ? { hostIds: opts.idBase, rootLevelIds: opts.idBase, staticComponents: new Set() } : factoryOpts.fullDocument === false ? fragmentDocData : createDocData());',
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
