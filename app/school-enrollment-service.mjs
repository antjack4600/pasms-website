// Pacific Atlantic School Management System — school enrollment service.
//
// Server-side enrollment: takes the reviewed request from the website
// (school + school account password + teachers/classes/students) and creates,
// in ONE transaction: the school record, the school account, one linked
// account per teacher/student with generated usernames and one-time passwords,
// and the teacher/class/student records.
//
// Never overwrites: duplicates are conflicts. Plain passwords are never
// stored or returned; person credentials are returned ONCE to the caller.

import fs from 'node:fs';
import {
  makeSchoolUsername,
  validateSchoolUsername,
  validatePassword,
  makeSchoolAccount,
  hashPassword,
  provisionPersonAccounts,
} from './school-accounts.mjs';
import { assignStudentIds } from './school-enrollment-import.mjs';
import { syncIdentityLinks } from './identity-registry.mjs';

export class EnrollmentError extends Error {
  constructor(code, message) {
    super(`${code}: ${message}`);
    this.name = 'EnrollmentError';
    this.code = code;
  }
}

const slug = (v) => String(v ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
const clone = (v) => JSON.parse(JSON.stringify(v ?? {}));
const COLLECTIONS = ['schools', 'users', 'teachers', 'classes', 'students'];

/** In-memory store with atomic (rolled-back on error) transactions. */
export function createMemoryStore(initial = {}) {
  let state = { ...Object.fromEntries(COLLECTIONS.map((c) => [c, {}])), ...clone(initial) };
  const store = {
    async runTransaction(fn) {
      const draft = clone(state);
      const tx = {
        async get(collection, id) { const d = draft[collection]?.[id]; return d ? { id, ...clone(d) } : null; },
        async list(collection) { return Object.entries(draft[collection] || {}).map(([id, d]) => ({ id, ...clone(d) })); },
        async put(collection, id, data) {
          if (!draft[collection]) draft[collection] = {};
          if (draft[collection][id]) throw new EnrollmentError('conflict', `${collection}/${id} already exists`);
          draft[collection][id] = clone(data);
          return { id, ...clone(data) };
        },
        async update(collection, id, patch) {
          if (!draft[collection]?.[id]) throw new EnrollmentError('not-found', `${collection}/${id} missing`);
          draft[collection][id] = { ...draft[collection][id], ...clone(patch) };
          return { id, ...clone(draft[collection][id]) };
        },
      };
      const out = await fn(tx);
      state = draft; // commit only on success
      return out;
    },
    async getDoc(collection, id) { const d = state[collection]?.[id]; return d ? { id, ...clone(d) } : null; },
    async list(collection) { return Object.entries(state[collection] || {}).map(([id, d]) => ({ id, ...clone(d) })); },
    async findUserByUsername(username) { return Object.values(state.users || {}).find((u) => u.username === username) || null; },
    async listUsers(role) { return Object.values(state.users || {}).filter((u) => !role || u.role === role).map(clone); },
    async snapshot() { return clone(state); },
  };
  return store;
}

/** JSON-file store (mode 600) for local development; same interface as createMemoryStore. */
export function createFileStore(filePath = 'enrollment-local.json') {
  const load = () => { try { return JSON.parse(fs.readFileSync(filePath, 'utf8')); } catch { return {}; } };
  const save = (state) => { fs.writeFileSync(filePath, JSON.stringify(state, null, 2), { mode: 0o600 }); fs.chmodSync(filePath, 0o600); };
  const memory = createMemoryStore(load());
  return {
    async runTransaction(fn) { const out = await memory.runTransaction(fn); save(await memory.snapshot()); return out; },
    getDoc: (c, id) => memory.getDoc(c, id),
    list: (c) => memory.list(c),
    findUserByUsername: (u) => memory.findUserByUsername(u),
    listUsers: (r) => memory.listUsers(r),
    snapshot: () => memory.snapshot(),
  };
}

/**
 * Enroll one school. All-or-nothing. Returns one-time credentials for the
 * created person accounts (never the school password, never a hash).
 */
export async function enrollSchool(payload = {}, { store, rng = Math.random, makeUid = null, now = () => new Date() } = {}) {
  if (!store || typeof store.runTransaction !== 'function') throw new EnrollmentError('invalid-argument', 'store required');

  const name = String(payload?.school?.name ?? '').trim();
  const city = String(payload?.school?.city ?? '').trim();
  if (!name) throw new EnrollmentError('invalid-argument', 'school name required');
  if (!city) throw new EnrollmentError('invalid-argument', 'city required');
  const username = makeSchoolUsername(name, city);
  const usernameCheck = validateSchoolUsername(username);
  if (!usernameCheck.ok) throw new EnrollmentError('invalid-argument', usernameCheck.errors.join('; '));

  const password = payload?.account?.password;
  const passwordCheck = validatePassword(password);
  if (!passwordCheck.ok) throw new EnrollmentError('invalid-argument', passwordCheck.errors.join('; '));

  const classesIn = Array.isArray(payload.classes) ? payload.classes : [];
  const studentsIn = Array.isArray(payload.students) ? payload.students : [];
  const teachersIn = Array.isArray(payload.teachers) ? payload.teachers : [];

  const classes = classesIn.map((c, i) => {
    const cname = String(c?.name ?? '').trim();
    if (!cname) throw new EnrollmentError('invalid-argument', `class ${i + 1} name required`);
    return {
      class_id: String(c.class_id || slug(cname)),
      name: cname,
      grade_level: String(c.grade_level ?? '').trim(),
      homeroom_teacher: String(c.homeroom_teacher ?? '').trim(),
    };
  });
  if (new Set(classes.map((c) => c.class_id)).size !== classes.length) throw new EnrollmentError('invalid-argument', 'duplicate class_id');
  const classIds = new Set(classes.map((c) => c.class_id));

  const students = studentsIn.map((s, i) => {
    const sname = String(s?.name ?? '').trim();
    if (!sname) throw new EnrollmentError('invalid-argument', `student ${i + 1} name required`);
    const class_id = String(s?.class_id ?? '').trim();
    if (!classIds.has(class_id)) throw new EnrollmentError('invalid-argument', `student ${sname} has no matching class`);
    return { name: sname, class_id, grade_level: String(s?.grade_level ?? '').trim() };
  });

  const teacherNames = [];
  for (const t of teachersIn) {
    const tname = String(t?.name ?? '').trim();
    if (tname && !teacherNames.some((x) => x.toLowerCase() === tname.toLowerCase())) teacherNames.push(tname);
  }
  const teacherSubjects = new Map(teacherNames.map((n) => {
    const src = teachersIn.find((t) => String(t?.name ?? '').trim().toLowerCase() === n.toLowerCase());
    return [n, String(src?.subject_hint ?? '').trim()];
  }));

  const provisional = assignStudentIds(students, { prefix: 'STU' }); // ids as shown in the review
  const studentIds = new Set(provisional.map((s) => s.student_id));
  const parents = (Array.isArray(payload.parents) ? payload.parents : []).map((p, i) => {
    const pname = String(p?.name ?? '').trim();
    if (!pname) throw new EnrollmentError('invalid-argument', `parent ${i + 1} name required`);
    const student_id = String(p?.student_id ?? '').trim();
    if (!studentIds.has(student_id)) throw new EnrollmentError('invalid-argument', `parent ${pname} has no matching student`);
    return { name: pname, student_id };
  });

  const school_id = slug(`${name} ${city}`);
  const newUid = makeUid || (() => globalThis.crypto.randomUUID());

  return store.runTransaction(async (tx) => {
    if (await tx.get('schools', school_id)) throw new EnrollmentError('conflict', `school ${school_id} already exists`);
    const existingUsers = await tx.list('users');
    if (existingUsers.some((u) => u.username === username)) throw new EnrollmentError('conflict', `username ${username} already exists`);

    const created_at = now().toISOString();
    const schoolUser = {
      ...makeSchoolAccount({ school_id, school_name: name, short_name: name, city, user_id: newUid(), created_at }),
      ...hashPassword(password),
    };

    const people = [
      ...teacherNames.map((n) => ({ first_name: n, role: 'teacher', enrolled_at: created_at })),
      ...students.map((s) => ({ first_name: s.name, role: 'student', enrolled_at: created_at })),
      ...parents.map((p) => ({ first_name: p.name, role: 'parent', enrolled_at: created_at })),
    ];
    const provisioned = provisionPersonAccounts({
      actor: schoolUser,
      people,
      existingUsernames: existingUsers.map((u) => u.username),
      rng,
      makeUid,
      now,
    });
    if (provisioned.errors.length) throw new EnrollmentError('invalid-argument', provisioned.errors.map((e) => e.error).join('; '));

    const teacherAccounts = provisioned.accounts.slice(0, teacherNames.length);
    const studentAccounts = provisioned.accounts.slice(teacherNames.length, teacherNames.length + students.length);
    const parentAccounts = provisioned.accounts.slice(teacherNames.length + students.length);
    parentAccounts.forEach((a, i) => { a.student_id = parents[i].student_id; });

    // ids are globally unique per collection and never reused across schools
    const reservedIds = new Map(); // collection -> ids reserved in this transaction
    const uniqueId = async (collection, base) => {
      const set = reservedIds.get(collection) || new Set();
      reservedIds.set(collection, set);
      let candidate = base || 'item';
      let n = 1;
      while (set.has(candidate) || (await tx.get(collection, candidate))) { n += 1; candidate = `${base}-${n}`; }
      set.add(candidate);
      return candidate;
    };

    const teacherIds = [];
    for (const n of teacherNames) teacherIds.push(await uniqueId('teachers', slug(n)));
    const teachers = teacherNames.map((n, i) => ({
      teacher_id: teacherIds[i],
      name: n,
      subject_id: slug(teacherSubjects.get(n)) || 'general',
      school_id,
      uid: teacherAccounts[i].user_id,
      created_at,
    }));

    // never reuse an existing student id across schools; keep parent links on the final id
    const existingStudents = await tx.list('students');
    const withIds = assignStudentIds(students, { prefix: 'STU', existing: existingStudents.map((s) => s.student_id) });
    const finalId = new Map(provisional.map((s, i) => [s.student_id, withIds[i].student_id]));
    parentAccounts.forEach((a, i) => { a.student_id = finalId.get(parents[i].student_id); });

    const teacherIdByName = new Map(teachers.map((t) => [t.name.toLowerCase(), t.teacher_id]));
    const classIds = [];
    for (const c of classes) classIds.push(await uniqueId('classes', c.class_id));
    const finalClassId = new Map(classes.map((c, i) => [c.class_id, classIds[i]]));
    const studentRecords = withIds.map((s, i) => ({
      student_id: s.student_id,
      name: s.name,
      grade_level: s.grade_level,
      class_id: finalClassId.get(s.class_id) || s.class_id,
      school_id,
      uid: studentAccounts[i].user_id,
      created_at,
    }));

    const classRecords = classes.map((c, i) => ({
      class_id: classIds[i],
      name: c.name,
      subject_id: 'general',
      teacher_id: teacherIdByName.get(c.homeroom_teacher.toLowerCase()) || '',
      grade_level: c.grade_level,
      room: '',
      school_id,
      student_ids: studentRecords.filter((s) => s.class_id === classIds[i]).map((s) => s.student_id),
      created_at,
    }));

    const parentIds = [];
    for (const p of parents) parentIds.push(await uniqueId('parents', slug(p.name)));
    const parentRecords = parents.map((p, i) => ({ parent_id: parentIds[i], name: p.name, student_id: finalId.get(p.student_id), school_id, uid: parentAccounts[i].user_id, created_at }));
    await tx.put('schools', school_id, { school_id, name, city, created_at });
    await tx.put('users', schoolUser.user_id, schoolUser);
    for (const account of provisioned.accounts) await tx.put('users', account.user_id, account);
    // one ecosystem identity per account: PASMS, Pedalion, Skorz, Class Glasses
    await syncIdentityLinks(tx, [schoolUser, ...provisioned.accounts], { now: () => created_at });
    for (const t of teachers) await tx.put('teachers', t.teacher_id, t);
    for (const c of classRecords) await tx.put('classes', c.class_id, c);
    for (const s of studentRecords) await tx.put('students', s.student_id, s);
    for (const p of parentRecords) await tx.put('parents', p.parent_id, p);

    const credentials = provisioned.credentials.map((c, i) => {
      let kind = 'parent';
      let personName = '';
      if (i < teacherNames.length) { kind = 'teacher'; personName = teacherNames[i]; }
      else if (i < teacherNames.length + students.length) { kind = 'student'; personName = students[i - teacherNames.length].name; }
      else { personName = parents[i - teacherNames.length - students.length].name; }
      return { kind, name: personName, user_id: c.user_id, username: c.username, password: c.password }; // password one-time; never stored
    });

    return {
      status: 'enrolled',
      school_id,
      school_username: username,
      school_user_id: schoolUser.user_id,
      counts: { teachers: teachers.length, classes: classRecords.length, students: studentRecords.length },
      credentials, // one-time person passwords; the school password is never returned
      records: { school: { school_id, name, city, created_at }, teachers, classes: classRecords, students: studentRecords, parents: parentRecords },
    };
  });
}
