import { icons } from '/shared/util.js';
const $ = (id) => document.getElementById(id);
for (const [id, k] of [['i-home', 'home'], ['i-star', 'star'], ['i-archive', 'archive']]) $(id).src = icons[k];
const status = (t) => ($('status').textContent = t);
const sheet = $('sheet');
sheet.breakpoints = [0, 0.25, 0.5, 0.75, 1];
$('sheet-close').addEventListener('click', () => sheet.dismiss());
$('sheet-grow').addEventListener('click', () => sheet.setCurrentBreakpoint(0.75));
sheet.addEventListener('didDismiss', () => status('Sheet closed'));
for (const [id, name] of [['menu-inbox', 'Inbox'], ['menu-starred', 'Starred'], ['menu-archive', 'Archive']]) $(id).addEventListener('click', () => ($('page-title').textContent = name));

const actions = $('actions');
actions.buttons = [
  { text: 'Delete', role: 'destructive', data: { action: 'delete' } },
  { text: 'Archive', data: { action: 'archive' } },
  { text: 'Cancel', role: 'cancel', data: { action: 'cancel' } },
];
const confirm = $('confirm');
confirm.buttons = [{ text: 'Keep', role: 'cancel' }, { text: 'Delete', role: 'confirm', cssClass: 'danger-button' }];
const toast = $('toast');
actions.addEventListener('didDismiss', async (e) => {
  const a = e.detail.data?.action;
  status(`Action sheet: ${a ?? e.detail.role}`);
  if (a === 'delete') await confirm.present();
  if (a === 'archive') { toast.message = 'Archived'; await toast.present(); }
});
confirm.addEventListener('didDismiss', async (e) => {
  if (e.detail.role === 'confirm') { status('Deleted'); toast.message = 'Message deleted'; await toast.present(); } else status('Kept');
});
$('plain').buttons = ['OK'];
for (const t of document.querySelectorAll('ion-menu-toggle')) t.autoHide = false;
