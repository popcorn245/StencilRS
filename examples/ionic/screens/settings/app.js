import { icons } from '/shared/util.js';
const $ = (id) => document.getElementById(id);
$('i-low').src = icons.star;
const summary = () => {
  $('summary').textContent = JSON.stringify({ notify: $('notify').checked, dark: $('dark').checked, lang: $('sel-alert').value, theme: $('sel-popover').value, sync: $('sel-sheet').value ?? null, volume: $('volume').value, seg: $('seg').value, size: $('radios').value, dt: $('dt').value });
};
for (const id of ['notify', 'dark', 'sel-alert', 'sel-popover', 'sel-sheet', 'volume', 'seg', 'radios', 'dt']) $(id).addEventListener('ionChange', summary);
$('dt').addEventListener('ionChange', summary);
$('dark').addEventListener('ionChange', (e) => document.documentElement.classList.toggle('ion-palette-dark', e.detail.checked));
// lazy builds define a tag when it is first needed: read the properties once they are defined
await Promise.all(['ion-toggle', 'ion-select', 'ion-range', 'ion-segment', 'ion-radio-group', 'ion-datetime'].map((t) => customElements.whenDefined(t)));
summary();
