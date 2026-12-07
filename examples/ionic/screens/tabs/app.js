import { h, avatar, icons } from '/shared/util.js';
const people = ['Ada Lovelace', 'Grace Hopper', 'Alan Turing', 'Edsger Dijkstra', 'Barbara Liskov', 'Donald Knuth', 'Margaret Hamilton', 'Linus Torvalds'];
for (const [id, k] of [['i-home', 'home'], ['i-search', 'search'], ['i-info', 'info']]) document.getElementById(id).src = icons[k];

const nav = document.getElementById('home-nav');
const detail = (i) =>
  h('div', { class: 'ion-page', id: 'detail-page' },
    h('ion-header', {}, h('ion-toolbar', {}, h('ion-buttons', { slot: 'start' }, h('ion-back-button', { text: 'People', 'default-href': '/' })), h('ion-title', {}, people[i]))),
    h('ion-content', { class: 'ion-padding' },
      h('div', { style: 'text-align:center' }, h('ion-avatar', { style: 'width:96px;height:96px;margin:16px auto' }, h('img', { src: avatar(i, 96), alt: '' })), h('h1', { id: 'detail-title' }, people[i])),
      h('p', { id: 'detail-body' }, `Entry number ${i + 1} of ${people.length}. Lorem ipsum dolor sit amet, consectetur adipiscing elit, sed do eiusmod tempor incididunt ut labore.`),
      h('ion-button', { id: 'detail-more', expand: 'block', onclick: () => nav.push(detail((i + 1) % people.length)) }, 'Next person')));
const list = () =>
  h('div', { class: 'ion-page', id: 'list-page' },
    h('ion-header', {}, h('ion-toolbar', {}, h('ion-title', {}, 'People'))),
    h('ion-content', {}, h('ion-list', { id: 'people' }, people.map((p, i) =>
      h('ion-item', { button: true, detail: true, 'data-index': i, onclick: () => nav.push(detail(i)) },
        h('ion-avatar', { slot: 'start' }, h('img', { src: avatar(i), alt: '' })),
        h('ion-label', {}, h('h2', {}, p), h('p', {}, 'Pioneer of computing')))))));
nav.root = list();
