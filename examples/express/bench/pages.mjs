// The pages of the Express benchmark (bench.mjs): the Express counterpart of examples/ionic/ssr-pages.mjs, on components of
// stencilrs' own (src/). Every page is a full document with no random ids, dates or counters.
//
//   list-50         bx-app / bx-content / bx-list with 50 bx-item (bx-label, bx-badge, bx-toggle): shadow DOM, markup through slots (the Ionic list-50)
//   list-50-scoped  one bxs-list of 50 bxs-item (a label, bxs-badge, bxs-toggle): scoped (light DOM) components; a slot outside shadow DOM is relocation,
//                   which the string renderer does not model, so the list renders its rows itself
//   fragment        one bx-badge
//
// `lazyDefine: null` in OPTIONS keeps the page's output to what both renderers can write (it is Stencil-only markup that differs).
export const CLIENT = '/client/main.js';

const doc = (title, body, script = '') => `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title></head>
<body>
${body}${script}
</body>
</html>`;

const shadowItems = Array.from(
  { length: 50 },
  (_, i) => `      <bx-item>
        <bx-label>Item ${i + 1}</bx-label>
        <bx-badge slot="end" count="${i + 1}"></bx-badge>
        <bx-toggle slot="end"${i % 3 === 0 ? ' checked' : ''}></bx-toggle>
      </bx-item>`,
).join('\n');

/** The body markup of each page. */
export const BODIES = {
  fragment: '<bx-badge count="7"></bx-badge>',
  'list-50': `<bx-app>
  <bx-content>
    <bx-list>
${shadowItems}
    </bx-list>
  </bx-content>
</bx-app>`,
  'list-50-scoped': '<bxs-list rows="50"></bxs-list>',
};

/** The pages as documents; `script: true` adds the client bundle's `<script type="module">`. */
export const page = (name, { script = false } = {}) => doc(name, BODIES[name], script ? `\n<script type="module" src="${CLIENT}"></script>` : '');

export const PAGES = Object.fromEntries(Object.keys(BODIES).map((name) => [name, page(name)]));
