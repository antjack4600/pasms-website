// Profile page: load + save the signed-in user's optional profile fields.
// Identity (name, role, username) is never edited here.
const $ = (id) => document.getElementById(id);
const API = window.PASMS_API_BASE || '';
const token = sessionStorage.getItem('pasms_id_token');
const FIELDS = ['birthday', 'photo_url', 'birthplace', 'current_city', 'education', 'school_history', 'bio'];

const msg = (text, ok = false) => {
  const node = $('profileMsg');
  node.textContent = text;
  node.classList.toggle('msg-ok', Boolean(ok));
  node.classList.toggle('msg-err', Boolean(text) && !ok);
};

if (!token) {
  $('signInNote').hidden = false;
} else {
  $('profileForm').hidden = false;
  load();
}

async function load() {
  try {
    const res = await fetch(`${API}/v1/profile`, { headers: { authorization: `Bearer ${token}` } });
    if (res.status === 401) { $('signInNote').hidden = false; $('profileForm').hidden = true; return; }
    const body = await res.json();
    const profile = body.profile || {};
    for (const f of FIELDS) {
      const input = $(`pf-${f.replaceAll('_', '-')}`);
      if (input && profile[f] != null) input.value = profile[f];
    }
  } catch (e) {
    msg(`Could not load your profile: ${String(e?.message || e)}`);
  }
}

$('profileForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const patch = {};
  for (const f of FIELDS) {
    const input = $(`pf-${f.replaceAll('_', '-')}`);
    if (input && input.value.trim()) patch[f] = input.value.trim();
  }
  msg('Saving…');
  try {
    const res = await fetch(`${API}/v1/profile`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify(patch),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) { msg(`Could not save (HTTP ${res.status}${body.error ? ': ' + body.error : ''}).`); return; }
    msg('Profile saved.', true);
  } catch (err) {
    msg(`Could not reach the server: ${String(err?.message || err)}`);
  }
});
