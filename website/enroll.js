// PASMS website enrollment flow.
// Spreadsheet enrollment reuses the same importer the backend uses
// (app/school-enrollment-import.mjs); manual entry builds the same review model.
// Nothing is submitted anywhere: the flow prepares a reviewed enrollment request.
// The school account password is never exported.

import { collectSchoolEnrollment, configureWorkbookLibrary } from '../app/school-enrollment-import.mjs';
import { makeSchoolUsername, validatePassword, makeGeneratedUsername } from '../app/school-accounts.mjs';

configureWorkbookLibrary(window.ExcelJS);

const $ = (id) => document.getElementById(id);
const slug = (v) => String(v ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
const today = () => new Date().toISOString().slice(0, 10);

const state = {
  method: '',
  school: { name: '', city: '' },
  teachers: [],
  classes: [],
  students: [],
  issues: [],
};

function setMsg(id, text, ok = false) {
  const node = $(id);
  node.textContent = text;
  node.classList.toggle('msg-ok', Boolean(ok));
  node.classList.toggle('msg-err', Boolean(text) && !ok);
}

function cell(tag, props = {}, children = []) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'text') node.textContent = v;
    else if (k === 'class') node.className = v;
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else node.setAttribute(k, v);
  }
  for (const c of children) node.append(c);
  return node;
}

// ---- 1. School account ----

function syncSchool() {
  state.school.name = $('schoolName').value.trim();
  state.school.city = $('city').value.trim();
  $('usernamePreview').textContent = makeSchoolUsername(state.school.name, state.school.city) || '—';
}
$('schoolName').addEventListener('input', syncSchool);
$('city').addEventListener('input', syncSchool);

function checkPassword() {
  const p = $('password').value;
  if (!p && !$('password2').value) { setMsg('passwordMsg', ''); return false; }
  const v = validatePassword(p);
  if (!v.ok) { setMsg('passwordMsg', v.errors.join('; ')); return false; }
  if (p !== $('password2').value) { setMsg('passwordMsg', 'Passwords do not match yet.'); return false; }
  setMsg('passwordMsg', 'Password looks good.', true);
  return true;
}
$('password').addEventListener('input', checkPassword);
$('password2').addEventListener('input', checkPassword);

// ---- 2. Method ----

function choose(method) {
  state.method = method;
  $('chooseSpreadsheets').setAttribute('aria-checked', String(method === 'spreadsheets'));
  $('chooseManual').setAttribute('aria-checked', String(method === 'manual'));
  $('spreadsheetPanel').hidden = method !== 'spreadsheets';
  $('manualPanel').hidden = method !== 'manual';
  if (method === 'spreadsheets') $('reviewPanel').hidden = true;
}
$('chooseSpreadsheets').addEventListener('click', () => choose('spreadsheets'));
$('chooseManual').addEventListener('click', () => choose('manual'));

// ---- 3a. Spreadsheets ----

async function readSelectedFiles() {
  const folder = $('folderInput').files;
  const files = folder.length ? [...folder] : [...$('filesInput').files];
  const gradebookFiles = [];
  const progressFiles = [];
  const teacherFolderNames = new Set();
  for (const f of files) {
    const path = f.webkitRelativePath || f.name;
    const top = String(path).split('/')[0];
    if (/^(tr|teacher|sayar|saya)[. ]/i.test(top)) teacherFolderNames.add(top);
    if (!/\.(xlsx|xlsm)$/i.test(f.name)) continue;
    const buffer = new Uint8Array(await f.arrayBuffer());
    if (/progress\s*report/i.test(path)) progressFiles.push({ path, buffer });
    else gradebookFiles.push({ path, buffer });
  }
  return { gradebookFiles, progressFiles, teacherFolderNames: [...teacherFolderNames], files };
}

$('analyzeBtn').addEventListener('click', async () => {
  setMsg('parseMsg', 'Reading…');
  try {
    const { gradebookFiles, progressFiles, teacherFolderNames, files } = await readSelectedFiles();
    if (!files.length) throw new Error('Choose a folder or files first.');
    if (!gradebookFiles.length) throw new Error('No Grading System workbooks found. Choose the folder that holds your student spreadsheets.');
    const out = await collectSchoolEnrollment({ gradebookFiles, progressFiles, teacherFolderNames });
    if (!state.school.name && out.school.name) { $('schoolName').value = out.school.name; }
    if (!state.school.city && out.school.city) { $('city').value = out.school.city; }
    syncSchool();
    state.teachers = out.teachers.map((t) => ({ name: t.name, subject_hint: t.subject_hint, former: t.former }));
    state.classes = out.classes.map((c) => ({ ...c }));
    state.students = out.students.map((s) => ({ ...s }));
    state.issues = out.issues.slice();
    setMsg('parseMsg', `Read ${gradebookFiles.length} gradebook(s) and ${progressFiles.length} progress report(s): ${out.totals.students} students, ${out.totals.teachers} teachers, ${out.totals.classes} classes.`, true);
    renderReview();
  } catch (e) {
    setMsg('parseMsg', String(e?.message || e));
  }
});

// ---- 3b. Manual entry ----

const manual = { teachers: [], classes: [], students: [] };

function inputRow(kind, index, fields) {
  const tr = document.createElement('tr');
  for (const f of fields) {
    const td = document.createElement('td');
    if (f.type === 'select') {
      const sel = cell('select', {});
      for (const opt of f.options) sel.append(cell('option', { value: opt, text: opt }));
      sel.value = manual[kind][index]?.[f.key] ?? '';
      sel.addEventListener('change', () => { manual[kind][index][f.key] = sel.value; });
      td.append(sel);
    } else {
      const inp = cell('input', { type: 'text', placeholder: f.placeholder || '' });
      inp.value = manual[kind][index]?.[f.key] ?? '';
      inp.addEventListener('input', () => { manual[kind][index][f.key] = inp.value; });
      td.append(inp);
    }
    tr.append(td);
  }
  const del = cell('td', {}, [cell('button', { type: 'button', class: 'btn ghost btn-sm', text: 'Remove' })]);
  del.firstChild.addEventListener('click', () => { manual[kind].splice(index, 1); renderManual(); });
  tr.append(del);
  return tr;
}

function renderManual() {
  const teacherBody = $('manualTeachers');
  const classBody = $('manualClasses');
  const studentBody = $('manualStudents');
  teacherBody.replaceChildren(...manual.teachers.map((_, i) => inputRow('teachers', i, [{ key: 'name', placeholder: 'Teacher name' }, { key: 'subject_hint', placeholder: 'Subject' }])));
  classBody.replaceChildren(...manual.classes.map((_, i) => inputRow('classes', i, [{ key: 'name', placeholder: 'Class name' }, { key: 'grade_level', placeholder: 'Grade level' }, { key: 'teacher', placeholder: 'Homeroom teacher' }])));
  const classNames = manual.classes.map((c) => c.name).filter(Boolean);
  studentBody.replaceChildren(...manual.students.map((_, i) => inputRow('students', i, [{ key: 'name', placeholder: 'Student name' }, { key: 'class_name', type: 'select', options: ['', ...classNames] }])));
}
$('addTeacher').addEventListener('click', () => { manual.teachers.push({ name: '', subject_hint: '' }); renderManual(); });
$('addClass').addEventListener('click', () => { manual.classes.push({ name: '', grade_level: '', teacher: '' }); renderManual(); });
$('addStudent').addEventListener('click', () => { manual.students.push({ name: '', class_name: '' }); renderManual(); });
renderManual();

$('reviewManualBtn').addEventListener('click', () => {
  state.teachers = manual.teachers.filter((t) => t.name.trim()).map((t) => ({ name: t.name.trim(), subject_hint: t.subject_hint.trim() }));
  state.classes = manual.classes.filter((c) => c.name.trim()).map((c) => ({ class_id: slug(c.name), name: c.name.trim(), grade_level: c.grade_level.trim(), homeroom_teacher: c.teacher.trim(), student_ids: [] }));
  state.students = manual.students.filter((s) => s.name.trim()).map((s) => ({ name: s.name.trim(), class_id: slug(s.class_name), grade: '' }));
  state.issues = [];
  if (!state.teachers.length && !state.students.length) { setMsg('manualMsg', 'Add at least one teacher or student first.'); return; }
  setMsg('manualMsg', '', true);
  renderReview();
});

// ---- 4. Review ----

function generatedUsernames(people) {
  const taken = [];
  return people.map((p) => {
    const first = String(p.name || '').trim().split(/\s+/)[0] || '';
    if (!first) return '';
    try { const u = makeGeneratedUsername(first, today(), taken); taken.push(u); return u; } catch { return ''; }
  });
}

function totalCard(label, value) {
  return cell('div', { class: 'total' }, [cell('span', { text: String(value) }), document.createTextNode(label)]);
}

function reviewInput(value, onChange) {
  const inp = cell('input', { type: 'text' });
  inp.value = value ?? '';
  inp.addEventListener('input', () => { onChange(inp.value); refreshTotals(); });
  return inp;
}

function renderReview() {
  $('reviewPanel').hidden = false;
  $('totals').replaceChildren(
    totalCard('Students', state.students.length),
    totalCard('Teachers', state.teachers.length),
    totalCard('Classes', state.classes.length),
  );
  $('issues').replaceChildren(...state.issues.map((i) => cell('li', { text: `${i.type.replaceAll('_', ' ')}${i.name ? ': ' + i.name : ''}${i.path ? ' (' + i.path + ')' : ''}` })));

  const teacherNames = generatedUsernames(state.teachers);
  $('reviewTeachers').replaceChildren(...state.teachers.map((t, i) => cell('tr', {}, [
    cell('td', {}, [reviewInput(t.name, (v) => { state.teachers[i].name = v; })]),
    cell('td', {}, [reviewInput(t.subject_hint, (v) => { state.teachers[i].subject_hint = v; })]),
    cell('td', { class: 'muted', text: teacherNames[i] }),
  ])));

  $('reviewClasses').replaceChildren(...state.classes.map((c, i) => cell('tr', {}, [
    cell('td', {}, [reviewInput(c.name, (v) => { state.classes[i].name = v; state.classes[i].class_id = slug(v); })]),
    cell('td', {}, [reviewInput(c.grade_level, (v) => { state.classes[i].grade_level = v; })]),
    cell('td', {}, [reviewInput(c.homeroom_teacher, (v) => { state.classes[i].homeroom_teacher = v; })]),
  ])));

  const studentNames = generatedUsernames(state.students);
  $('reviewStudents').replaceChildren(...state.students.map((s, i) => {
    const sel = cell('select', {});
    for (const c of state.classes) sel.append(cell('option', { value: c.class_id, text: c.name }));
    sel.value = s.class_id;
    sel.addEventListener('change', () => { state.students[i].class_id = sel.value; refreshTotals(); });
    return cell('tr', {}, [
      cell('td', {}, [reviewInput(s.name, (v) => { state.students[i].name = v; })]),
      cell('td', {}, [sel]),
      cell('td', { class: 'muted', text: studentNames[i] }),
    ]);
  }));
  $('reviewPanel').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function refreshTotals() {
  $('totals').replaceChildren(
    totalCard('Students', state.students.length),
    totalCard('Teachers', state.teachers.length),
    totalCard('Classes', state.classes.length),
  );
}

// ---- 5. Finish ----

$('finishBtn').addEventListener('click', () => {
  syncSchool();
  if (!state.school.name || !state.school.city) { setMsg('passwordMsg', 'School name and city are required.'); $('schoolName').focus(); return; }
  if (!checkPassword()) { $('password').focus(); return; }
  $('finishPanel').hidden = false;
  $('finishSummary').textContent = `School: ${state.school.name} (${state.school.city}) · Username: ${makeSchoolUsername(state.school.name, state.school.city)} · ${state.students.length} students · ${state.teachers.length} teachers · ${state.classes.length} classes`;
  setMsg('backendNote', window.PASMS_ENROLL_ENDPOINT
    ? 'Ready to submit to the trusted backend.'
    : 'Account creation runs on the trusted backend. This page prepares your enrollment request; it is submitted when the backend is connected.');
  $('finishPanel').scrollIntoView({ behavior: 'smooth', block: 'start' });
});

function buildPayload({ includePassword = false } = {}) {
  const username = makeSchoolUsername(state.school.name, state.school.city);
  return {
    request_type: 'school_enrollment',
    prepared_at: new Date().toISOString(),
    method: state.method === 'spreadsheets' ? 'spreadsheets' : 'manual',
    school: { name: state.school.name, city: state.school.city, school_id: slug(`${state.school.name} ${state.school.city}`), username },
    // The password is sent only to the trusted backend on submit; it is never downloaded.
    account: { username, password_set: true, ...(includePassword ? { password: $('password').value } : {}) },
    teachers: state.teachers.map((t, i) => ({ name: t.name, subject_hint: t.subject_hint, generated_username: generatedUsernames(state.teachers)[i] })),
    classes: state.classes.map((c) => ({ class_id: c.class_id, name: c.name, grade_level: c.grade_level, homeroom_teacher: c.homeroom_teacher, student_ids: c.student_ids || [] })),
    students: state.students.map((s, i) => ({ name: s.name, class_id: s.class_id, generated_username: generatedUsernames(state.students)[i] })),
    issues: state.issues,
  };
}

$('requestBtn').addEventListener('click', async () => {
  const downloadPayload = buildPayload();
  const blob = new Blob([JSON.stringify(downloadPayload, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = cell('a', { href: url, download: `${downloadPayload.account.username || 'school'}-enrollment-request.json`, class: 'btn', text: 'Download enrollment request' });
  const summary = cell('p', { class: 'msg-ok', text: `Request ready: ${downloadPayload.students.length} students, ${downloadPayload.teachers.length} teachers, ${downloadPayload.classes.length} classes. The school password is not included.` });
  $('requestOut').replaceChildren(summary, a);
  if (!window.PASMS_ENROLL_ENDPOINT) return;
  try {
    const res = await fetch(window.PASMS_ENROLL_ENDPOINT, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(buildPayload({ includePassword: true })) });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      $('requestOut').append(cell('p', { class: 'msg-err', text: `Backend rejected the request (HTTP ${res.status}${body.error ? ': ' + body.error : ''}).` }));
      return;
    }
    $('requestOut').append(cell('p', { class: 'msg-ok', text: `Enrolled ${body.school_username || ''}: ${body.counts?.students ?? 0} students, ${body.counts?.teachers ?? 0} teachers, ${body.counts?.classes ?? 0} classes.` }));
    if (Array.isArray(body.credentials) && body.credentials.length) {
      $('requestOut').append(cell('p', { class: 'msg-err', text: 'Save these one-time usernames and passwords now. They are shown only once.' }));
      const table = cell('table', { class: 'review' });
      table.append(cell('thead', {}, [cell('tr', {}, [cell('th', { text: 'Person' }), cell('th', { text: 'Role' }), cell('th', { text: 'Username' }), cell('th', { text: 'One-time password' })])]));
      const tbody = cell('tbody');
      for (const c of body.credentials) tbody.append(cell('tr', {}, [cell('td', { text: c.name || '' }), cell('td', { text: c.kind }), cell('td', { text: c.username }), cell('td', { text: c.password })]));
      table.append(tbody);
      $('requestOut').append(table);
    }
  } catch (e) {
    $('requestOut').append(cell('p', { class: 'msg-err', text: `Could not reach the backend: ${String(e?.message || e)}` }));
  }
});
