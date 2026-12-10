// `intlCache`: `new Intl.DateTimeFormat(locales, options)` and its siblings go through the shared cache in intl-cache.js. It runs after
// TypeScript is stripped (a `post` plugin in vite.js), so the parser only sees JavaScript.
import { createRequire } from 'node:module';

// `vite` and `magic-string` are loaded on the first module that needs them, not when the plugin loads: importing `vite` from here
// can resolve a second copy of Vite (the plugin's own node_modules, not the project's: ~75 ms), which the build never needs because
// the plugin hands in the bundler's own parser (`this.parse`).
const require = createRequire(import.meta.url);
const defaultParse = (code, id) => require('vite').parseAst(code, { lang: 'js' }, id);

export const INTL_CACHE_DEFAULT = true;

const CONSTRUCTORS = new Set(['DateTimeFormat', 'NumberFormat', 'Collator', 'PluralRules', 'RelativeTimeFormat', 'ListFormat', 'DisplayNames', 'Segmenter']);
const HELPER = '__rsIntl';

export function intlCacheOption(option) {
  if (option === undefined) return INTL_CACHE_DEFAULT;
  if (typeof option !== 'boolean') throw new Error('[stencilrs] intlCache must be a boolean');
  return option;
}

/** Every name a pattern binds. */
function bound(p, out) {
  if (!p) return;
  switch (p.type) {
    case 'Identifier': out.push(p.name); break;
    case 'ObjectPattern': for (const q of p.properties) bound(q.type === 'RestElement' ? q.argument : q.value, out); break;
    case 'ArrayPattern': for (const q of p.elements) bound(q, out); break;
    case 'AssignmentPattern': bound(p.left, out); break;
    case 'RestElement': bound(p.argument, out); break;
  }
}

/** Whether the module declares or imports a binding called `Intl` anywhere (then `Intl` may not be the global: the module is left alone). */
function bindsIntl(node, names = []) {
  if (!node || typeof node.type !== 'string') return false;
  switch (node.type) {
    case 'ImportSpecifier': case 'ImportDefaultSpecifier': case 'ImportNamespaceSpecifier': names.push(node.local.name); break;
    case 'VariableDeclarator': bound(node.id, names); break;
    case 'FunctionDeclaration': case 'FunctionExpression': case 'ClassDeclaration': case 'ClassExpression':
      if (node.id) names.push(node.id.name);
      for (const p of node.params ?? []) bound(p, names);
      break;
    case 'ArrowFunctionExpression': for (const p of node.params) bound(p, names); break;
    case 'CatchClause': bound(node.param, names); break;
  }
  return names.includes('Intl');
}

/**
 * The module with its `new Intl.X(a, b)` calls rewritten, as `{ code, map }`, or null when there is nothing to do.
 * @param {string} code JavaScript
 * @param {string} id the module id (for the map)
 * @param {string} helperFile the module that exports `intl` (intl-cache.js)
 * @param {(code: string) => object} [parse] JavaScript to ESTree: the bundler's (`this.parse`); Vite's `parseAst` when not given
 */
export function rewriteIntl(code, id, helperFile, parse) {
  if (!code.includes('Intl') || code.includes(HELPER)) return null; // cheap exit: most modules never mention it
  let ast;
  try {
    ast = parse ? parse(code) : defaultParse(code, id);
  } catch {
    return null; // not ours to report: the bundler's own parse says what is wrong
  }
  const hits = [];
  let shadowed = false;
  const walk = (node) => {
    if (shadowed || !node || typeof node.type !== 'string') return;
    if (bindsIntl(node)) return void (shadowed = true);
    if (node.type === 'NewExpression') {
      const c = node.callee;
      // `new Intl.X(...)` as written: no parentheses around the callee, no spread, at most `locales` and `options`.
      if (c.type === 'MemberExpression' && !c.computed && !c.optional && c.object.type === 'Identifier' && c.object.name === 'Intl' && CONSTRUCTORS.has(c.property.name)
        && node.arguments.length <= 2 && node.arguments.every((a) => a.type !== 'SpreadElement') && /^new\s+$/.test(code.slice(node.start, c.object.start))) hits.push(node);
    }
    for (const k in node) {
      const v = node[k];
      if (Array.isArray(v)) for (const x of v) walk(x);
      else if (v && typeof v === 'object') walk(v);
    }
  };
  walk(ast);
  if (shadowed || !hits.length) return null;
  const MagicString = require('magic-string');
  const s = new MagicString(code);
  for (const node of hits) {
    s.overwrite(node.start, node.callee.object.end, HELPER); // `new Intl` -> `__rsIntl`, so `.X(args)` stays as it is
    if (node.end === node.callee.end) s.appendLeft(node.end, '()'); // `new Intl.X` without parentheses
  }
  s.prepend(`import { intl as ${HELPER} } from ${JSON.stringify(helperFile)};\n`);
  return { code: s.toString(), map: s.generateMap({ hires: 'boundary', source: id, includeContent: true }) };
}
