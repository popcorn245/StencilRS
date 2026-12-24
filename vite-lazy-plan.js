// `lazy: 'auto'` (docs/vite-plugin.md, "Page-aware chunks"): which modules of a lazy build share a chunk, decided from the page graph (page-graph.js) before
// chunking. Pure: page records and a module table in, groups out; vite.js feeds it from Rolldown's module graph and gives the groups to `output.codeSplitting`.
//
//   core      what every page (or `share` of them) renders: one chunk the entry loads at boot, in one wave
//   page      what one page renders that is not core: one chunk per page, preloaded by the page's shell
//   shared    the same for a set of pages: one chunk per set
//   hidden    what pages can render but did not (known from html or `lazy.usage`): fetched when the browser is idle
//   demand    what pages only create at runtime (an overlay): loaded once its creator is defined
//   all       the core is most of the components' bytes: one chunk for everything, no loader
// A tag no page mentions keeps its own module.

/** The share of the pages a tag must be rendered by to be core. */
export const CORE_SHARE = 0.8;
/** Core above this share of the components' bytes: one bundle. */
export const COLLAPSE_AT = 0.6;

/** The kinds of need, the most urgent first. */
const RANK = { eager: 4, hidden: 3, demand: 2, visible: 1, static: 0 };

/** `name` and what it reaches over `next`, without the ids in `skip`. */
export const reach = (name, next, skip) => {
  const seen = new Set();
  const queue = [name];
  while (queue.length) {
    const id = queue.pop();
    if (seen.has(id) || skip?.has(id)) continue;
    seen.add(id);
    queue.push(...next(id));
  }
  return seen;
};

/** What each page renders (`eager`), hides and creates, with what those tags use. A route with no html to read renders everything it can (its `possible`). */
export function pageSets(records, { seen = new Set(), uses = {} } = {}) {
  const closed = (tags, but) => new Set(tags.flatMap((t) => [t, ...(t === but ? [] : (uses[t] ?? []))]));
  return Object.fromEntries(
    Object.entries(records).map(([route, r]) => {
      // With html to read, the page component's own tags are those the html shows: its `uses` also has the ones behind a condition.
      const eager = seen.has(route) ? closed(r.rendered, r.tag) : closed(r.possible);
      const hidden = seen.has(route) ? new Set(r.hidden.filter((t) => !eager.has(t))) : new Set();
      // `noJs` (a @Page route): what the server rendered and the client leaves alone. A tag it does not render there is still loaded when seen, as its own chunk.
      const noJs = new Set(r.noJs ?? []);
      // `client: 'idle' | 'visible'`: not part of the first load. A 'visible' one is not fetched ahead either, so it has a chunk of its own kind.
      const mode = (t) => r.client?.[t];
      for (const t of eager) if (mode(t) === 'idle') hidden.add(t);
      const visible = new Set([...eager, ...hidden].filter((t) => mode(t) === 'visible'));
      for (const t of [...noJs, ...visible, ...hidden]) if (noJs.has(t) || mode(t) === 'idle' || visible.has(t)) eager.delete(t);
      for (const t of [...noJs, ...visible]) hidden.delete(t);
      const demand = new Set([...closed(r.created)].filter((t) => !eager.has(t) && !hidden.has(t) && !visible.has(t) && !noJs.has(t)));
      return [route, { eager, hidden, demand, visible, static: noJs, tag: r.tag ?? null }];
    }),
  );
}

const fileName = (id) => id.split('?')[0].replaceAll('\\', '/').split('/').pop().replace(/\.[^.]*$/, '').replace(/[^a-zA-Z0-9._-]+/g, '-') || 'chunk';
const slug = (route) => route.replace(/[^a-zA-Z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'index';
const nameOf = (kind, routes, total) => {
  if (kind === 'eager' && routes.length === 1) return `page-${slug(routes[0])}`;
  const prefix = kind === 'eager' ? 'shared' : kind;
  const joined = routes.map(slug).join('.');
  return `${prefix}-${joined.length <= 40 ? joined : `${routes.length}of${total}-${slug(routes[0]).slice(0, 24)}`}`;
};

/**
 * @param {object} o
 * @param {Map<string, string>} o.files component module -> tag
 * @param {object} o.records `{ route: record }` of the page graph
 * @param {Set<string>} [o.seen] the routes whose `rendered` comes from html or `lazy.usage`
 * @param {object} [o.uses] tag -> the tags its templates write, transitively (the loader's `u`)
 * @param {(id: string) => string[]} o.importsOf the static imports of a module
 * @param {(id: string) => string[]} [o.dynamicOf] the `import()` targets of a module
 * @param {(id: string) => number} o.sizeOf the bytes of a module
 * @param {Set<string>} [o.skip] modules the entry loads itself: not grouped
 * @param {number} [o.minSize] a group under this many bytes joins the closest larger one that all its pages load anyway
 * @returns `{ collapse, coreShare, groups: [{ name, kind, routes, later, modules, tags, bytes }], groupOf: Map(module -> name), hidden: { pageTag: [tags] }, routes: { route: [names] } }`
 */
export function planChunks({ files, records, seen, uses, importsOf, dynamicOf = () => [], sizeOf, skip = new Set(), minSize = 16000, share = CORE_SHARE, collapseAt = COLLAPSE_AT }) {
  const sets = pageSets(records, { seen, uses });
  const routes = Object.keys(sets).sort();
  const coreAt = Math.max(1, Math.ceil(share * routes.length - 1e-9));
  // module -> the pages that need it, per kind of need
  const need = new Map();
  const all = new Set();
  const dynamic = []; // [what a component reaches only through an `import()`, its pages]
  for (const [file, tag] of [...files].sort((a, b) => (a[1] < b[1] ? -1 : 1))) {
    const pages = Object.fromEntries(Object.keys(RANK).map((kind) => [kind, routes.filter((r) => sets[r][kind].has(tag))]));
    const own = reach(file, importsOf, skip);
    const anyway = [...new Set([...pages.eager, ...pages.hidden, ...pages.demand, ...pages.visible])];
    if (anyway.length) dynamic.push([[...reach(file, (id) => [...importsOf(id), ...dynamicOf(id)], skip)].filter((id) => !own.has(id)), anyway]);
    for (const id of own) {
      all.add(id);
      let have = need.get(id);
      if (!have) need.set(id, (have = { eager: new Set(), hidden: new Set(), demand: new Set(), visible: new Set(), static: new Set() }));
      for (const kind in RANK) pages[kind].forEach((r) => have[kind].add(r));
    }
  }

  // A module one page loads and another may `import()` (Ionic's gestures) is one the other page needs later. What is only ever imported that way is left alone.
  for (const [ids, pages] of dynamic) for (const id of ids) pages.forEach((r) => need.get(id)?.demand.add(r));

  // A module is grouped by the pages that need it first (`routes`, at the most urgent kind) and by those that need it too but later (`later`: an overlay of one
  // page built from the controls another renders). Without the second, that page would fetch the other page's whole chunk for them.
  const groups = new Map();
  for (const [id, have] of need) {
    const kind = Object.keys(RANK).find((k) => have[k].size);
    if (!kind) continue;
    const core = kind === 'eager' && have.eager.size >= coreAt;
    const list = core ? routes : [...have[kind]].sort();
    const later = core ? [] : [...new Set([...have.hidden, ...have.demand])].filter((r) => !list.includes(r)).sort();
    const key = core ? 'core' : `${kind}:${list.join(' ')}:${later.join(' ')}`;
    let group = groups.get(key);
    if (!group) groups.set(key, (group = { kind: core ? 'core' : kind, routes: list, later, modules: [], bytes: 0 }));
    group.modules.push(id);
    group.bytes += sizeOf(id);
  }
  const total = [...all].reduce((n, id) => n + sizeOf(id), 0);
  const coreShare = total ? (groups.get('core')?.bytes ?? 0) / total : 0;

  let list = [...groups.values()];
  const collapse = coreShare > collapseAt;
  if (collapse) {
    list = [{ kind: 'all', routes, later: [], modules: [...all], bytes: total }];
  } else {
    // Small groups join the nearest group with every page of theirs, smallest first: a page outside the small group then loads a few bytes it does not use.
    // Only when what the small group imports is loaded wherever the larger one is, so that a chunk never pulls in one its pages do not load (and, being the
    // nearest, no import cycle between chunks).
    const lazy = (g) => g.kind === 'hidden' || g.kind === 'demand';
    const rank = (g) => (lazy(g) ? 0 : 1);
    /** Is `a` loaded by every page that loads `b`, no later than it? */
    const covers = (a, b) => rank(a) >= rank(b) && b.routes.every((r) => a.routes.includes(r) || (lazy(b) && a.later.includes(r))) && b.later.every((r) => a.routes.includes(r) || a.later.includes(r));
    const reachOf = (g) => g.routes.length * 2 + g.later.length;
    const of = new Map(list.flatMap((g) => g.modules.map((id) => [id, g])));
    for (const g of [...list].sort((a, b) => a.bytes - b.bytes || reachOf(a) - reachOf(b))) {
      if (g.kind === 'core' || g.kind === 'visible' || g.kind === 'static' || g.bytes >= minSize) continue;
      const imported = [...new Set(g.modules.flatMap((id) => importsOf(id).map((d) => of.get(d))))].filter((d) => d && d !== g);
      const [into] = list
        .filter((h) => h !== g && h.kind !== 'static' && h.kind !== 'visible' && rank(h) === rank(g) && (!lazy(g) || h.kind === g.kind))
        .filter((h) => g.routes.every((r) => h.routes.includes(r)) && g.later.every((r) => h.routes.includes(r) || h.later.includes(r)))
        .filter((h) => imported.every((d) => d === h || covers(d, h)))
        .sort((a, b) => reachOf(a) - reachOf(b) || b.bytes - a.bytes);
      if (!into) continue;
      into.modules.push(...g.modules);
      into.bytes += g.bytes;
      for (const id of g.modules) of.set(id, into);
      list = list.filter((h) => h !== g);
    }
  }

  const order = ['all', 'core', 'eager', 'hidden', 'demand', 'visible', 'static'];
  list.sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind) || b.routes.length - a.routes.length || (a.routes.join() < b.routes.join() ? -1 : 1));
  const groupOf = new Map();
  const names = new Set();
  for (const g of list) {
    const base = g.kind === 'core' || g.kind === 'all' ? g.kind : `${nameOf(g.kind, g.routes, routes.length)}${g.later.length ? '-reused' : ''}`;
    g.name = base;
    for (let n = 2; names.has(g.name); n++) g.name = `${base}~${n}`;
    names.add(g.name);
    if (g.kind === 'eager') g.kind = g.routes.length === 1 ? 'page' : 'shared';
    g.modules.sort();
    g.tags = g.modules.flatMap((id) => (files.has(id) ? [files.get(id)] : [])).sort();
    for (const id of g.modules) groupOf.set(id, g.name);
  }

  const loaded = (g, route) => g.kind === 'all' || g.kind === 'core' || ((g.kind === 'page' || g.kind === 'shared') && g.routes.includes(route));
  const hidden = {};
  if (!collapse) {
    for (const route of routes) {
      const { tag, hidden: tags } = sets[route];
      if (tag && tags.size) hidden[tag] = [...tags].sort();
    }
  }
  // What no group holds (tags no page mentions, `import()` targets) is chunked by which of those reach it, so that no chunk of the plan is pulled in by it and
  // it lands in none: left to Rolldown, such a module could join any group and drag that group's imports into a page.
  const roots = new Set(files.keys());
  for (const file of files.keys()) for (const id of reach(file, (i) => [...importsOf(i), ...dynamicOf(i)], skip)) dynamicOf(id).forEach((t) => roots.add(t));
  const reachedBy = new Map();
  for (const root of [...roots].sort()) {
    for (const id of reach(root, importsOf, skip)) {
      if (!groupOf.has(id)) reachedBy.set(id, [...(reachedBy.get(id) ?? []), root]);
    }
  }
  const restNames = new Map(); // the set of roots -> its chunk's name
  const restOf = new Map();
  for (const [id, from] of [...reachedBy].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    const key = from.join('\n');
    // One name per set: two sets under one name would be one chunk, and a group's name (`core`) would add to that group.
    if (!restNames.has(key)) {
      const base = fileName(from.includes(id) ? id : from[0]);
      let name = base;
      for (let n = 2; names.has(name); n++) name = `${base}~${n}`;
      names.add(name);
      restNames.set(key, name);
    }
    restOf.set(id, restNames.get(key));
  }
  return { collapse, coreShare, groups: list, groupOf, restOf, hidden, routes: Object.fromEntries(routes.map((r) => [r, list.filter((g) => loaded(g, r)).map((g) => g.name)])) };
}

/** The plan for `verbose`, one line per group. */
export const planLines = (plan) => [
  `lazy 'auto': ${plan.collapse ? `one bundle (core is ${Math.round(plan.coreShare * 100)}% of the component bytes)` : `${plan.groups.length} group(s), core ${Math.round(plan.coreShare * 100)}% of the component bytes`}`,
  ...plan.groups.map((g) => `  ${g.name}: ${g.tags.length} tag(s), ${(g.bytes / 1024).toFixed(1)} KB, ${g.routes.length} page(s)${g.later.length ? ` (+${g.later.length} later)` : ''}${g.tags.length ? `: ${g.tags.join(' ')}` : ''}`),
];
