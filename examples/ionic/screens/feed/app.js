import { h, avatar, thumb } from '/shared/util.js';
const $ = (id) => document.getElementById(id);
const topics = ['Rust', 'Stencil', 'Ionic', 'Vite', 'Web components', 'Shadow DOM', 'Signals', 'Hydration'];
let next = 1;
const posts = []; // {id, title}
const makePost = () => ({ id: next++, title: `${topics[(next - 1) % topics.length]} post #${next - 1}` });
const render = () => {
  const q = $('search').value?.toLowerCase() ?? '';
  const shown = posts.filter((p) => p.title.toLowerCase().includes(q));
  const group = $('reorder');
  group.replaceChildren(...shown.map((p) =>
    h('ion-item-sliding', { 'data-id': p.id },
      h('ion-item', {},
        h('ion-avatar', { slot: 'start' }, h('img', { src: avatar(p.id), alt: '' })),
        h('ion-label', {}, h('h3', {}, p.title), h('p', {}, 'Posted a short while ago, with some wrapping text to check clipping.')),
        h('ion-thumbnail', { slot: 'end' }, h('img', { src: thumb(p.id), alt: '' })),
        h('ion-reorder', { slot: 'end' })),
      h('ion-item-options', { side: 'end' },
        h('ion-item-option', { color: 'medium', 'data-act': 'archive', onclick: (e) => act('archived', p, e.currentTarget) }, 'Archive'),
        h('ion-item-option', { color: 'danger', 'data-act': 'delete', expandable: true, onclick: (e) => act('deleted', p, e.currentTarget) }, 'Delete')))));
  $('empty').style.display = shown.length > 0 ? 'none' : '';
};
const act = async (what, p, el) => {
  const sliding = el.closest('ion-item-sliding');
  await sliding.close();
  if (what === 'deleted') posts.splice(posts.indexOf(p), 1);
  $('toast').message = `${p.title} ${what}`;
  render();
  $('toast').present();
};
$('reorder').addEventListener('ionItemReorder', (e) => {
  e.detail.complete(); // reorders the DOM; posts follows it
  const ids = [...$('reorder').children].map((c) => Number(c.dataset.id));
  const byId = new Map(posts.map((p) => [p.id, p]));
  const shown = new Set(ids);
  posts.splice(0, posts.length, ...ids.map((i) => byId.get(i)), ...posts.filter((p) => !shown.has(p.id)));
});
$('search').addEventListener('ionInput', render);
$('refresher').addEventListener('ionRefresh', async (e) => {
  await new Promise((r) => setTimeout(r, 600));
  posts.unshift({ id: next++, title: `Fresh post #${next - 1}` });
  render();
  e.target.complete();
});
$('infinite').addEventListener('ionInfinite', async (e) => {
  await new Promise((r) => setTimeout(r, 300));
  for (let i = 0; i < 10; i++) posts.push(makePost());
  render();
  await e.target.complete();
  if (posts.length >= 40) e.target.disabled = true;
});
// the skeleton shows while loading; with ?hold=1 the first page waits for window.releaseFeed() (the test drives it)
const loaded = () => {
  for (let i = 0; i < 12; i++) posts.push(makePost());
  $('skeleton').style.display = 'none';
  $('list').style.display = '';
  render();
};
if (new URLSearchParams(location.search).has('hold')) window.releaseFeed = loaded;
else setTimeout(loaded, 500);
$('reorder').disabled = false;
