// The page graph (docs/pages.md, "Page graph"): which tags each page can render, renders, hides and creates. Pure: ASTs and plain objects in, plain objects
// out, so the Vite plugin, the prerender and later passes share one set logic. Consumers read the JSON this produces, never @Page.
import { closeUses } from './vite-lazy.js';

/** Ionic-style controllers: `<name>.create(...)` builds these tags. */
export const CONTROLLER_TAGS = {
  alertController: ['ion-alert'],
  actionSheetController: ['ion-action-sheet'],
  loadingController: ['ion-loading'],
  modalController: ['ion-modal'],
  pickerController: ['ion-picker', 'ion-picker-legacy'],
  popoverController: ['ion-popover'],
  toastController: ['ion-toast'],
};

const PAGE_MODULE = '@popcorn245/stencilrs/page';
const INTERACTIVE_DECORATORS = new Set(['State', 'Listen', 'Event', 'Method', 'Watch']);
const H_CALLS = /^(?:h|_?jsxs?|_?jsxDEV)$/;
const HANDLER = /^on[A-Z]/;

const literal = (n) => (n?.type === 'Literal' && typeof n.value === 'string' ? n.value : n?.type === 'TemplateLiteral' && !n.expressions.length ? n.quasis[0].value.cooked : null);
const calleeName = (c) => (c?.type === 'Identifier' ? c.name : null);
const keyName = (k) => (k?.type === 'Identifier' ? k.name : literal(k));
const unwrap = (n) => {
  while (n && (n.type === 'ParenthesizedExpression' || n.type === 'TSAsExpression' || n.type === 'TSSatisfiesExpression' || n.type === 'TSNonNullExpression')) n = n.expression;
  return n;
};

/** Calls `visit` on every node below (and including) `node`; a `false` result skips the node's children. */
const walk = (node, visit) => {
  if (Array.isArray(node)) return node.forEach((n) => walk(n, visit));
  if (!node || typeof node.type !== 'string') return;
  if (visit(node) === false) return;
  for (const key in node) {
    const v = node[key];
    if (v && typeof v === 'object') walk(v, visit);
  }
};

const objectValue = (object, name) => object?.properties?.find((p) => p.type === 'Property' && keyName(p.key) === name)?.value;
const decoratorCall = (node, name) => (node.decorators ?? []).map((d) => d.expression).find((e) => e.type === 'CallExpression' && calleeName(e.callee) === name);

/** The tags `node` (what `render` returns) writes on every render: conditions, loops, calls, `<Dynamic>`, `<slot>` fallbacks and functional components are left out. */
const alwaysWritten = (node, out) => {
  const n = unwrap(node);
  if (!n) return out;
  if (n.type === 'JSXExpressionContainer') return alwaysWritten(n.expression, out);
  if (n.type === 'JSXFragment') n.children.forEach((c) => alwaysWritten(c, out));
  if (n.type !== 'JSXElement') return out;
  const name = n.openingElement.name.type === 'JSXIdentifier' ? n.openingElement.name.name : '';
  if (name.includes('-')) out.add(name);
  else if (name !== 'Host' && name !== 'Fragment' && (name === 'slot' || !/^[a-z]/.test(name))) return out;
  n.children.forEach((c) => alwaysWritten(c, out));
  return out;
};

/** The tags every path through `render()` writes; empty when a path can end without a `return`. */
const unconditionalOf = (fn) => {
  const body = fn.body?.body;
  if (!body) return new Set();
  const returns = [];
  walk(body, (n) => {
    if (/Function|Class/.test(n.type)) return false;
    if (n.type === 'ReturnStatement') returns.push(alwaysWritten(n.argument, new Set()));
  });
  if (body.at(-1)?.type !== 'ReturnStatement' || !returns.length) return new Set();
  return returns.reduce((a, b) => new Set([...a].filter((t) => b.has(t))));
};

/**
 * What one module says, from its ESTree AST (TSX source, or compiled JavaScript):
 * `tag` (its @Component), `route` (its @Page), `tags` it writes, `created` tags, `interactive`, `unconditional` tags of its render.
 */
export function analyzeModule(ast) {
  const facts = { tag: null, route: null, tags: new Set(), created: new Set(), interactive: false, unconditional: new Set() };
  let page = null;
  for (const s of ast.body) {
    if (s.type === 'ImportDeclaration' && s.source.value === PAGE_MODULE) page = s.specifiers.find((i) => i.imported?.name === 'Page')?.local.name ?? page;
  }
  walk(ast, (n) => {
    if (n.type === 'Decorator') {
      const e = n.expression;
      if (INTERACTIVE_DECORATORS.has(calleeName(e.type === 'CallExpression' ? e.callee : e))) facts.interactive = true;
    } else if (n.type === 'ClassDeclaration' || n.type === 'ClassExpression') {
      const component = decoratorCall(n, 'Component');
      if (!component) return;
      facts.tag = literal(objectValue(component.arguments[0], 'tag'));
      const paged = page && decoratorCall(n, page);
      if (paged) facts.route = literal(objectValue(paged.arguments[0], 'route'));
      const render = n.body.body.find((m) => m.type === 'MethodDefinition' && keyName(m.key) === 'render');
      if (render) facts.unconditional = unconditionalOf(render.value);
    } else if (n.type === 'JSXOpeningElement') {
      const name = n.name.type === 'JSXIdentifier' ? n.name.name : '';
      if (name.includes('-')) facts.tags.add(name);
      // A spread on an element may carry a handler.
      if (/^[a-z]/.test(name) && n.attributes.some((a) => a.type === 'JSXSpreadAttribute' || HANDLER.test(a.name?.name))) facts.interactive = true;
    } else if (n.type === 'CallExpression') {
      const { callee } = n;
      const first = literal(n.arguments[0]);
      if (callee.type === 'MemberExpression' && !callee.computed) {
        const method = callee.property.name;
        if ((method === 'createElement' || method === 'whenDefined') && first?.includes('-')) facts.created.add(first);
        const controller = calleeName(callee.object);
        if (method === 'create' && Object.hasOwn(CONTROLLER_TAGS, controller ?? '')) CONTROLLER_TAGS[controller].forEach((t) => facts.created.add(t));
      } else if (H_CALLS.test(calleeName(callee) ?? '')) {
        if (first?.includes('-')) facts.tags.add(first);
        if (objectValue(n.arguments[1], 'onClick') || n.arguments[1]?.properties?.some((p) => HANDLER.test(keyName(p.key) ?? ''))) facts.interactive = true;
      }
    }
  });
  return facts;
}

/**
 * The per-tag tables of a build. `files`: component module -> tag; `factsOf(id)`: `analyzeModule` of a module, or null; `importsOf(id)`: the project modules it
 * imports. A component's facts are those of its module and of the helper modules it reaches (not through another component). A component with no facts
 * (compiled elsewhere) counts as interactive.
 * Returns `{ tags, uses, unconditional, created, interactive }`: `uses` and `unconditional` transitive, `created` per tag what its own modules create.
 */
export function componentGraph({ files, factsOf, importsOf }) {
  const tags = [...new Set(files.values())].sort();
  const known = new Set(tags);
  const uses = new Map();
  const unconditional = new Map();
  const created = {};
  const interactive = new Set();
  for (const [file, tag] of [...files].sort((a, b) => (a[1] < b[1] ? -1 : 1))) {
    const writes = new Set();
    const makes = new Set();
    const seen = new Set([file]);
    for (const id of seen) {
      const facts = factsOf(id);
      if (facts) {
        facts.tags.forEach((t) => writes.add(t));
        facts.created.forEach((t) => makes.add(t));
        if (facts.interactive) interactive.add(tag);
      } else if (id === file) interactive.add(tag);
      for (const next of importsOf(id)) {
        if (files.has(next)) writes.add(files.get(next));
        else seen.add(next);
      }
    }
    uses.set(tag, new Set([...writes].filter((t) => known.has(t) && t !== tag)));
    unconditional.set(tag, new Set([...(factsOf(file)?.unconditional ?? [])].filter((t) => known.has(t))));
    const list = [...makes].filter((t) => known.has(t) && t !== tag).sort();
    if (list.length) created[tag] = list;
  }
  return { tags, uses: closeUses(uses), unconditional: closeUses(unconditional), created, interactive: [...interactive].sort() };
}

const sorted = (set) => [...set].sort();
/** `tags` and everything they use, transitively. */
const withUses = (graph, tags) => new Set(tags.flatMap((t) => [t, ...(graph.uses[t] ?? [])]));

/** The custom elements written in `html` that are among `known`. */
export function htmlTags(html, known) {
  const set = new Set(known);
  const found = new Set();
  for (const m of String(html).replace(/<!--[^]*?-->/g, '').matchAll(/<([a-z][a-z0-9]*-[a-z0-9-]*)(?=[\s/>])/g)) if (set.has(m[1])) found.add(m[1]);
  return sorted(found);
}

/**
 * One page's record. `tag`: the page component (@Page), if any; `rendered`: tags seen in its html (prerendered shells, a usage file, an html entry), or null when
 * nothing was seen: then the unconditional ones stand in.
 */
export function pageRecord(graph, { tag = null, rendered = null } = {}) {
  const known = new Set(graph.tags);
  const root = tag && known.has(tag) ? [tag] : [];
  const seen = rendered?.filter((t) => known.has(t)) ?? null;
  const possible = withUses(graph, [...root, ...(seen ?? [])]);
  const unconditional = new Set(root.flatMap((t) => [t, ...(graph.unconditional[t] ?? [])]));
  const shown = new Set(seen ?? unconditional);
  const made = new Set();
  const queue = [...possible];
  for (let i = 0; i < queue.length; i++) {
    for (const t of graph.created[queue[i]] ?? []) {
      for (const u of [t, ...(graph.uses[t] ?? [])]) {
        if (made.has(u)) continue;
        made.add(u);
        queue.push(u);
      }
    }
  }
  const interactive = new Set(graph.interactive);
  return {
    ...(root.length ? { tag } : {}),
    possible: sorted(possible),
    unconditional: sorted(unconditional),
    rendered: sorted(shown),
    hidden: sorted([...possible].filter((t) => !shown.has(t))),
    created: sorted(made),
    static: sorted([...possible].filter((t) => !interactive.has(t))),
    interactive: sorted([...possible].filter((t) => interactive.has(t))),
  };
}

/**
 * `{ route: record }`. `pages`: `[{ route, tag }]` (the @Page components); `usage`: `{ route: [tags] }` from the user's file and the html entries, added to what a
 * route renders.
 */
export function pageRecords(graph, { pages = [], usage = {} } = {}) {
  const tagOfRoute = new Map(pages.map((p) => [p.route, p.tag]));
  const routes = [...new Set([...tagOfRoute.keys(), ...Object.keys(usage)])].sort();
  return Object.fromEntries(
    routes.map((route) => {
      const tag = tagOfRoute.get(route) ?? null;
      const seen = usage[route];
      // A @Page route with a usage entry renders both.
      const rendered = seen ? [...seen, ...(tag ? [tag, ...(graph.unconditional[tag] ?? [])] : [])] : null;
      return [route, pageRecord(graph, { tag, rendered })];
    }),
  );
}

/** The usage file's content, checked: `{ route: [tags] }`. */
export function checkUsage(usage, from) {
  if (!usage || typeof usage !== 'object' || Array.isArray(usage) || Object.values(usage).some((l) => !Array.isArray(l) || l.some((t) => typeof t !== 'string'))) {
    throw new Error(`[stencilrs] lazy.usage: ${from} must be { route: [tag, ...] }`);
  }
  return usage;
}
