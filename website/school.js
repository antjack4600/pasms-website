// School dashboard after login: summary + credential changes.
// Requires a school-account id token in sessionStorage (set by login.js).
const $ = (id) => document.getElementById(id);
const API = window.PASMS_API_BASE || '';
const token = sessionStorage.getItem('pasms_id_token');

const msg = (text, ok = false) => {
  const node = $('credMsg');
  node.textContent = text;
  node.classList.toggle('msg-ok', Boolean(ok));
  node.classList.toggle('msg-err', Boolean(text) && !ok);
};

function row(cells) {
  const tr = document.createElement('tr');
  for (const value of cells) {
    const td = document.createElement('td');
    td.textContent = value ?? '';
    tr.append(td);
  }
  return tr;
}

function total(label, value) {
  const div = document.createElement('div');
  div.className = 'total';
  const strong = document.createElement('span');
  strong.textContent = String(value);
  div.append(strong, document.createTextNode(label));
  return div;
}

function render(summary) {
  $('dashboard').hidden = false;
  $('schoolLine').textContent = `Signed in as ${sessionStorage.getItem('pasms_username') || ''} · school ${summary.school_id}`;
  $('schoolTotals').replaceChildren(total('Students', summary.counts.students), total('Teachers', summary.counts.teachers), total('Classes', summary.counts.classes));
  $('dashTeachers').replaceChildren(...summary.teachers.map((t) => row([t.name, t.subject_id, t.username])));
  $('dashClasses').replaceChildren(...summary.classes.map((c) => row([c.name, c.grade_level || '', c.student_count ?? ''])));
  $('dashStudents').replaceChildren(...summary.students.map((s) => row([s.name, s.class_id, s.username])));
  const target = $('credTarget');
  target.replaceChildren();
  const options = [
    { id: summary.school_account_id || '', label: 'School account' },
    ...summary.teachers.map((t) => ({ id: t.user_id, label: `Teacher: ${t.name}` })),
    ...summary.students.map((s) => ({ id: s.user_id, label: `Student: ${s.name}` })),
  ].filter((o) => o.id);
  for (const o of options) {
    const opt = document.createElement('option');
    opt.value = o.id;
    opt.textContent = o.label;
    target.append(opt);
  }
}

async function load() {
  try {
    const res = await fetch(`${API}/v1/schools/summary`, { headers: { authorization: `Bearer ${token}` } });
    if (res.status === 401) { sessionStorage.removeItem('pasms_id_token'); $('notSignedIn').hidden = false; return; }
    const body = await res.json();
    if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
    render(body);
  } catch (e) {
    $('notSignedIn').hidden = false;
    $('notSignedIn').querySelector('p').textContent = `Could not load your school: ${String(e?.message || e)}`;
  }
}

if (!token) $('notSignedIn').hidden = false; else load();

$('credForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  msg('Saving…');
  try {
    const res = await fetch(`${API}/v1/accounts/credentials`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify({ target_user_id: $('credTarget').value, new_username: $('credUser').value.trim(), new_password: $('credPass').value }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) { msg(`Could not save (HTTP ${res.status}${body.error ? ': ' + body.error : ''}).`); return; }
    msg(`Saved. New username: ${body.username}.`, true);
    $('credUser').value = '';
    $('credPass').value = '';
    await load();
  } catch (err) {
    msg(`Could not reach the server: ${String(err?.message || err)}`);
  }
});

$('logoutBtn').addEventListener('click', () => {
  sessionStorage.removeItem('pasms_id_token');
  sessionStorage.removeItem('pasms_username');
  location.href = 'login.html';
});
