const $ = (id) => document.getElementById(id);
const email = $('email'), password = $('password'), remember = $('remember'), submit = $('submit'), toast = $('toast'), status = $('status');
const rules = { email: (v) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v ?? ''), password: (v) => (v ?? '').length >= 8 };
const mark = (el, ok) => { el.classList.toggle('ion-valid', ok); el.classList.toggle('ion-invalid', !ok); el.classList.add('ion-touched'); return ok; };
const check = (el) => mark(el, rules[el.id](el.value));
for (const el of [email, password]) {
  el.addEventListener('ionBlur', () => check(el));
  el.addEventListener('ionInput', () => el.classList.contains('ion-touched') && check(el));
}
$('form').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (submit.disabled) return;
  const ok = [check(email), check(password)].every(Boolean);
  if (!ok) { status.textContent = 'Fix the errors'; return; }
  status.textContent = 'Signing in';
  submit.disabled = true;
  $('submit-label').replaceWith(Object.assign(document.createElement('ion-spinner'), { id: 'spinner', name: 'crescent' }));
  await new Promise((r) => setTimeout(r, 700));
  $('spinner').replaceWith(Object.assign(document.createElement('span'), { id: 'submit-label', textContent: 'Sign in' }));
  submit.disabled = false;
  status.textContent = `Signed in as ${email.value}${remember.checked ? ' (remembered)' : ''}`;
  toast.message = `Welcome back, ${email.value}`;
  toast.color = 'success';
  await toast.present();
});
$('forgot').addEventListener('click', async () => { toast.message = 'Reset link sent'; toast.color = 'medium'; await toast.present(); });
