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
// What makes a component interactive: anything that could do something on the client. The list is of what is harmless instead, where it can be: any
// decorator but these, a lifecycle method, a handler, ref, spread or function in the markup, a base class, a global used by the class. Errs toward interactive.
const INERT_DECORATORS = new Set(['Component', 'Prop', 'Page']);
// (The decorators are here because importing one does nothing: using it does, and is seen as a decorator.)
const INERT_CORE = new Set(['Component', 'Prop', 'h', 'Host', 'Fragment', 'FunctionalComponent', 'JSX', 'VNode', 'ComponentInterface', 'State', 'Element', 'Listen', 'Event', 'EventEmitter', 'Method', 'Watch', 'AttachInternals']);
const CLIENT_MODULES = /^@stencil\/store$|(^|\/)signals$/;
const LIFECYCLE = new Set(['constructor', 'connectedCallback', 'disconnectedCallback', 'componentWillLoad', 'componentDidLoad', 'componentWillRender', 'componentDidRender', 'componentShouldUpdate', 'componentWillUpdate', 'componentDidUpdate', 'formAssociatedCallback', 'formDisabledCallback', 'formResetCallback', 'formStateRestoreCallback', 'attributeChangedCallback', 'adoptedCallback', 'hostData']);
const CLIENT_GLOBALS = new Set(['window', 'document', 'globalThis', 'self', 'navigator', 'location', 'history', 'localStorage', 'sessionStorage', 'customElements', 'setTimeout', 'setInterval', 'requestAnimationFrame', 'requestIdleCallback', 'queueMicrotask', 'matchMedia', 'IntersectionObserver', 'ResizeObserver', 'MutationObserver', 'addEventListener', 'fetch']);
// Calls whose string argument names elements the calling code works with.
const DOM_QUERIES = new Set(['querySelector', 'querySelectorAll', 'closest', 'matches', 'getElementsByTagName']);
/** `@Page({ client: { 'tag': mode } })`: when the client takes over a tag of this page. */
export const CLIENT_MODES = ['load', 'idle', 'visible', 'static'];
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

/** Does the class's own code (not its statics, which only the server runs) do anything on the client: a lifecycle method, a global, a method handed to the markup? */
const ownCodeIsLive = (cls, dynamic) => {
  const members = cls.body.body.filter((m) => !m.static);
  const methods = new Set(members.filter((m) => m.type === 'MethodDefinition' && m.kind === 'method').map((m) => keyName(m.key)));
  let live = members.some((m) => m.type === 'MethodDefinition' && LIFECYCLE.has(keyName(m.key)));
  walk(members, (n) => {
    if (dynamic && n.type === 'JSXElement' && n.openingElement.name.name === dynamic) return false;
    if (n.type === 'MemberExpression' && CLIENT_GLOBALS.has(calleeName(n.object))) live = true;
    else if ((n.type === 'CallExpression' || n.type === 'NewExpression') && CLIENT_GLOBALS.has(calleeName(n.callee))) live = true;
    else if (n.type === 'JSXAttribute') {
      const e = unwrap(n.value?.expression);
      if (e?.type === 'MemberExpression' && e.object.type === 'ThisExpression' && methods.has(e.property.name)) live = true;
    }
  });
  return live;
};

/**
 * What one module says, from its ESTree AST (TSX source, or compiled JavaScript):
 * `tag` (its @Component), `route` (its @Page), `tags` it writes, `created` tags, `queried` tags (DOM queries by name), `interactive`,
 * `unconditional` tags of its render, `client` (the @Page option) or `clientError`.
 */
export function analyzeModule(ast) {
  const facts = { tag: null, route: null, tags: new Set(), created: new Set(), queried: new Set(), interactive: false, unconditional: new Set(), client: null, clientError: null };
  let page = null;
  let dynamic = null;
  for (const s of ast.body) {
    if (s.type !== 'ImportDeclaration' || s.importKind === 'type') continue;
    if (s.source.value === PAGE_MODULE) {
      page = s.specifiers.find((i) => i.imported?.name === 'Page')?.local.name ?? page;
      dynamic = s.specifiers.find((i) => i.imported?.name === 'Dynamic')?.local.name ?? dynamic;
    }
    if (CLIENT_MODULES.test(s.source.value)) facts.interactive = true;
    if (s.source.value === '@stencil/core' && s.specifiers.some((i) => i.importKind !== 'type' && !INERT_CORE.has(i.imported?.name))) facts.interactive = true;
  }
  const query = (text) => {
    for (const m of String(text).toLowerCase().matchAll(/[a-z][a-z0-9]*(?:-[a-z0-9]+)+/g)) facts.queried.add(m[0]);
  };
  walk(ast, (n) => {
    if (n.type === 'Decorator') {
      const e = n.expression;
      const name = calleeName(e.type === 'CallExpression' ? e.callee : e);
      if (!INERT_DECORATORS.has(name) && name !== page) facts.interactive = true;
    } else if (n.type === 'ClassDeclaration' || n.type === 'ClassExpression') {
      const component = decoratorCall(n, 'Component');
      if (!component) return;
      facts.tag = literal(objectValue(component.arguments[0], 'tag'));
      if (objectValue(component.arguments[0], 'formAssociated')) facts.interactive = true;
      const paged = page && decoratorCall(n, page);
      if (paged) {
        facts.route = literal(objectValue(paged.arguments[0], 'route'));
        const client = objectValue(paged.arguments[0], 'client');
        if (client) {
          const entries = client.type === 'ObjectExpression' ? client.properties.map((p) => (p.type === 'Property' && !p.computed ? [keyName(p.key), literal(p.value)] : [])) : [[]];
          if (entries.every(([tag, mode]) => tag && CLIENT_MODES.includes(mode))) facts.client = Object.fromEntries(entries);
          else facts.clientError = `@Page client must be an object literal of { 'tag-name': ${CLIENT_MODES.map((m) => `'${m}'`).join(' | ')} }`;
        }
      }
      if (n.superClass || ownCodeIsLive(n, dynamic)) facts.interactive = true;
      const render = n.body.body.find((m) => m.type === 'MethodDefinition' && keyName(m.key) === 'render');
      if (render) facts.unconditional = unconditionalOf(render.value);
    } else if (n.type === 'JSXElement' && dynamic && n.openingElement.name.name === dynamic) {
      // `<Dynamic>`'s loader, fallback and body run on the server, per request: only the components it names are of interest.
      walk(n, (c) => void (c.type === 'JSXOpeningElement' && c.name.name?.includes('-') && facts.tags.add(c.name.name)));
      return false;
    } else if (n.type === 'JSXOpeningElement') {
      const name = n.name.type === 'JSXIdentifier' ? n.name.name : '';
      if (name.includes('-')) facts.tags.add(name);
      // A spread may carry a handler; a function or an object made for the child is only there when this component runs.
      if (n.attributes.some((a) => a.type === 'JSXSpreadAttribute' || a.name?.name === 'ref' || HANDLER.test(a.name?.name) || /Function|NewExpression/.test(unwrap(a.value?.expression)?.type))) facts.interactive = true;
    } else if (n.type === 'CallExpression') {
      const { callee } = n;
      const first = literal(n.arguments[0]);
      if (callee.type === 'MemberExpression' && !callee.computed) {
        const method = callee.property.name;
        if ((method === 'createElement' || method === 'whenDefined') && first?.includes('-')) facts.created.add(first);
        if (method === 'addEventListener') facts.interactive = true;
        if (DOM_QUERIES.has(method) && first !== null) query(first);
        const controller = calleeName(callee.object);
        if (method === 'create' && Object.hasOwn(CONTROLLER_TAGS, controller ?? '')) CONTROLLER_TAGS[controller].forEach((t) => facts.created.add(t));
      } else if (H_CALLS.test(calleeName(callee) ?? '')) {
        if (first?.includes('-')) facts.tags.add(first);
        if (n.arguments[1]?.properties?.some((p) => p.type === 'SpreadElement' || keyName(p.key) === 'ref' || HANDLER.test(keyName(p.key) ?? ''))) facts.interactive = true;
      }
    } else if (n.type === 'BinaryExpression' && /^[!=]==?$/.test(n.operator)) {
      // `el.tagName === 'ION-ITEM'`
      for (const [a, b] of [[n.left, n.right], [n.right, n.left]]) if (/^(tagName|nodeName|localName)$/.test(a.property?.name) && literal(b) !== null) query(literal(b));
    }
  });
  return facts;
}

/**
 * The per-tag tables of a build. `files`: component module -> tag; `factsOf(id)`: `analyzeModule` of a module, or null; `importsOf(id)`: the project modules it
 * imports. A component's facts are those of its module and of the helper modules it reaches (not through another component). A component with no facts
 * (compiled elsewhere) counts as interactive.
 * Returns `{ tags, uses, unconditional, created, queried, interactive }`: `uses` and `unconditional` transitive, `created` and `queried` per tag what its own modules say.
 */
export function componentGraph({ files, factsOf, importsOf }) {
  const tags = [...new Set(files.values())].sort();
  const known = new Set(tags);
  const uses = new Map();
  const unconditional = new Map();
  const created = {};
  const queried = {};
  const interactive = new Set();
  for (const [file, tag] of [...files].sort((a, b) => (a[1] < b[1] ? -1 : 1))) {
    const writes = new Set();
    const makes = new Set();
    const asks = new Set();
    const seen = new Set([file]);
    for (const id of seen) {
      const facts = factsOf(id);
      if (facts) {
        facts.tags.forEach((t) => writes.add(t));
        facts.created.forEach((t) => makes.add(t));
        facts.queried?.forEach((t) => asks.add(t));
        // A component module with no `@Component` to read (`lazy.tags`: compiled elsewhere) says nothing about what it does.
        if (facts.interactive || (id === file && !facts.tag)) interactive.add(tag);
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
    const named = [...asks].filter((t) => known.has(t) && t !== tag).sort();
    if (named.length) queried[tag] = named;
  }
  return { tags, uses: closeUses(uses), unconditional: closeUses(unconditional), created, queried, interactive: [...interactive].sort() };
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
 * nothing was seen: then the unconditional ones stand in. `client`: the @Page option.
 *
 * `noJs` (a @Page route): the tags whose server-rendered elements on this page the client leaves alone: nothing interactive on the page renders, creates or
 * queries them. `client` overrides it: 'static' adds a tag, 'load', 'idle' and 'visible' make the client take it over.
 */
export function pageRecord(graph, { tag = null, rendered = null, client = null } = {}) {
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
  const forced = Object.entries(client ?? {});
  const needed = new Set([...[...possible, ...made].filter((t) => interactive.has(t)), ...made, ...forced.filter(([, mode]) => mode !== 'static').map(([t]) => t)]);
  for (const t of needed) for (const u of [...(graph.uses[t] ?? []), ...(graph.queried?.[t] ?? [])]) needed.add(u);
  const noJs = [...possible].filter((t) => !needed.has(t) || client?.[t] === 'static');
  return {
    ...(root.length ? { tag } : {}),
    possible: sorted(possible),
    unconditional: sorted(unconditional),
    rendered: sorted(shown),
    hidden: sorted([...possible].filter((t) => !shown.has(t))),
    created: sorted(made),
    static: sorted([...possible].filter((t) => !interactive.has(t))),
    interactive: sorted([...possible].filter((t) => interactive.has(t))),
    ...(root.length ? { noJs: noJs.sort() } : {}),
    ...(root.length && forced.length ? { client } : {}),
  };
}

/**
 * `{ route: record }`. `pages`: `[{ route, tag }]` (the @Page components); `usage`: `{ route: [tags] }` from the user's file and the html entries, added to what a
 * route renders.
 */
export function pageRecords(graph, { pages = [], usage = {} } = {}) {
  const tagOfRoute = new Map(pages.map((p) => [p.route, p.tag]));
  const clientOfRoute = new Map(pages.map((p) => [p.route, p.client]));
  const routes = [...new Set([...tagOfRoute.keys(), ...Object.keys(usage)])].sort();
  return Object.fromEntries(
    routes.map((route) => {
      const tag = tagOfRoute.get(route) ?? null;
      const seen = usage[route];
      // A @Page route with a usage entry renders both.
      const rendered = seen ? [...seen, ...(tag ? [tag, ...(graph.unconditional[tag] ?? [])] : [])] : null;
      return [route, pageRecord(graph, { tag, rendered, client: clientOfRoute.get(route) })];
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
