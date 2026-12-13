// School account login against Firebase Auth (REST, no SDK).
// Username -> synthetic email via app/school-auth.mjs. The id token is kept in
// sessionStorage only; it is never displayed.
import { schoolLoginEmail, validateSchoolLogin } from '../app/school-auth.mjs';

const $ = (id) => document.getElementById(id);
const msg = (text, ok = false) => {
  const node = $('loginMsg');
  node.textContent = text;
  node.classList.toggle('msg-ok', Boolean(ok));
  node.classList.toggle('msg-err', Boolean(text) && !ok);
};

$('loginForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const username = $('li-user').value.trim();
  const password = $('li-pass').value;
  const check = validateSchoolLogin({ username, password });
  if (!check.ok) { msg(check.errors.join('; ')); return; }
  if (!window.PASMS_AUTH_API_KEY) { msg('No auth API key configured (set window.PASMS_AUTH_API_KEY).'); return; }
  msg('Signing in…');
  try {
    const res = await fetch(`${window.PASMS_AUTH_URL}/accounts:signInWithPassword?key=${encodeURIComponent(window.PASMS_AUTH_API_KEY)}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: schoolLoginEmail(username), password, returnSecureToken: true }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      const code = body?.error?.message || `HTTP ${res.status}`;
      msg(/INVALID_LOGIN_CREDENTIALS|INVALID_PASSWORD|EMAIL_NOT_FOUND/.test(code) ? 'Wrong username or password.' : `Sign-in failed: ${code}`);
      return;
    }
    sessionStorage.setItem('pasms_id_token', body.idToken);
    sessionStorage.setItem('pasms_username', username);
    msg(`Welcome ${username}.`, true);
    $('loginForm').hidden = true;
    $('sessionOut').hidden = false;
    $('sessionName').textContent = username;
    $('dashboardLink').hidden = false;
  } catch (err) {
    msg(`Could not reach the sign-in service: ${String(err?.message || err)}`);
  }
});

const existing = sessionStorage.getItem('pasms_username');
if (existing) {
  $('loginForm').hidden = true;
  $('sessionOut').hidden = false;
  $('sessionName').textContent = existing;
  $('dashboardLink').hidden = false;
}

$('logoutBtn')?.addEventListener('click', () => {
  sessionStorage.removeItem('pasms_id_token');
  sessionStorage.removeItem('pasms_username');
  location.reload();
});
