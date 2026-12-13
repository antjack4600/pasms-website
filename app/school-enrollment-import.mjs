// Pacific Atlantic School Management System — school enrollment from spreadsheets.
//
// Reads Stardom-style per-student workbooks (Grading System + Progress Report)
// and teacher folder names, and infers a review model: school, classes,
// students, teachers, subjects. Pure parsing + inference: no writes anywhere.
// Callers show the review model for correction before any import.

// Workbook library is injected (`configureWorkbookLibrary`) so this module runs
// unchanged in Node (exceljs package) and in the browser (exceljs.min.js bundle).
let WorkbookImpl = null;

export function configureWorkbookLibrary(lib) {
  if (!lib || typeof lib.Workbook !== 'function') throw new Error('invalid-argument: an ExcelJS-compatible workbook library is required');
  WorkbookImpl = lib;
}

function createWorkbook() {
  if (!WorkbookImpl) throw new Error('workbook library not configured');
  return new WorkbookImpl.Workbook();
}

const text = (v) => {
  if (v == null) return '';
  if (typeof v !== 'object') return String(v).trim();
  if (Array.isArray(v)) return v.map(text).join('').trim();
  if (v.richText) return v.richText.map((r) => r.text || '').join('').trim();
  if (v.text != null) return String(v.text).trim();
  if (v.result != null) return String(v.result).trim();
  return '';
};

const number = (v) => {
  const t = text(v);
  if (t === '') return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : t;
};

const normName = (v) => String(v ?? '').toLowerCase().replace(/\s+/g, ' ').replace(/\s*@\s*/g, '@').trim();
const slug = (value) => String(value ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

const rowValues = (row) => row.values.slice(1).map(text);

/** Student identity from a workbook filename; `Name @ Nickname` splits the nickname. */
export function parseStudentNameFromFilename(filename) {
  const base = String(filename ?? '').replace(/\.(xlsx|xlsm|xls|csv|ods)$/i, '').replace(/\.gsheet$/i, '').trim();
  const [full, nick = ''] = base.split('@');
  return { full_name: full.trim().replace(/\s+/g, ' '), nickname: nick.trim() };
}

/** Grading System workbook -> school name + per-subject assessment rows. */
export async function parseGradebookWorkbook(buffer, { filename = '' } = {}) {
  const wb = createWorkbook();
  await wb.xlsx.load(buffer);
  let school_name = '';
  const subjects = {};
  for (const ws of wb.worksheets) {
    const subject = ws.name.trim();
    let term = null;
    const assessments = [];
    ws.eachRow({ includeEmpty: false }, (row) => {
      const vals = rowValues(row);
      if (!school_name) {
        const hit = vals.find((v) => /school/i.test(v) && v.length > 3 && !/^grading/i.test(v));
        if (hit) school_name = hit;
      }
      if (/grading\s*scales/i.test(subject)) return;
      const type = vals[1] ?? '';
      const title = vals[2] ?? '';
      const scored = vals[3] ?? '';
      const given = vals[4] ?? '';
      const termMatch = title.match(/^TERM\s*(\d+)/i);
      if (termMatch) { term = Number(termMatch[1]); return; }
      if (title && term != null && (scored !== '' || given !== '')) {
        assessments.push({ type, title, term, scored: number(scored), given: number(given) });
      }
    });
    if (!/grading\s*scales/i.test(subject)) subjects[subject] = { assessments };
  }
  const { full_name, nickname } = parseStudentNameFromFilename(filename);
  return { student_name: full_name, nickname, school_name, subjects };
}

/** Progress Report workbook -> identity, homeroom teacher, year and attendance summary. */
export async function parseProgressReportWorkbook(buffer) {
  const wb = createWorkbook();
  await wb.xlsx.load(buffer);
  const out = { student_name: '', grade: '', homeroom_teacher: '', school_year: '', attendance: {} };
  const labels = {
    'Student Name': (v) => { out.student_name = out.student_name || v; },
    Grade: (v) => { out.grade = out.grade || v; },
    'Homeroom Teacher': (v) => { out.homeroom_teacher = out.homeroom_teacher || v; },
    'School Year - Semester': (v) => { out.school_year = out.school_year || v; },
    'Total Days': (v) => { out.attendance.total_days ??= v; },
    'Days Absent': (v) => { out.attendance.days_absent ??= v; },
    'Days Tardy': (v) => { out.attendance.days_tardy ??= v; },
    'Days Leaves': (v) => { out.attendance.days_leaves ??= v; },
  };
  for (const ws of wb.worksheets) {
    ws.eachRow({ includeEmpty: false }, (row) => {
      const vals = rowValues(row);
      for (let i = 0; i < vals.length; i++) {
        const handler = labels[vals[i]];
        if (!handler) continue;
        const next = vals.slice(i + 1).find((v) => v !== '');
        if (next != null && next !== '') handler(next);
      }
    });
  }
  return out;
}

/** Teacher folder name -> { name, subject_hint, former } (or null when not a teacher folder). */
export function parseTeacherFolderName(folderName) {
  const raw = String(folderName ?? '').trim();
  const m = raw.match(/^(tr|teacher|sayar|saya)\.?\s*(.+)$/i);
  if (!m) return null;
  let rest = m[2].trim();
  const former = /former/i.test(rest);
  const parens = [...rest.matchAll(/\(([^)]+)\)/g)].map((x) => x[1].trim()).filter((x) => !/former/i.test(x));
  const dash = rest.match(/-\s*([^-()]+)$/);
  const cleanHint = (h) => {
    const s = String(h ?? '').replace(/^(grade\s*\d+|g\s*\d+|kg|k)\s*[-–:]?\s*/i, '').trim();
    return /^(ac)?\d{2}\s*[-–]\s*\d{2}$/i.test(s) || /^20\d{2}/.test(s) ? '' : s; // school-year markers are not subjects
  };
  const subject_hint = cleanHint(parens[0] || (dash ? dash[1] : ''));
  rest = rest.replace(/\([^)]*\)/g, ' ').replace(/-\s*[^-()]+$/, ' ').replace(/\bformer\b/gi, ' ').replace(/\btr\b\.?/gi, ' ');
  const name = rest.replace(/\s+/g, ' ').trim();
  if (!name) return null;
  return { name, subject_hint, former };
}

/**
 * Infer a whole-school enrollment review model from a downloaded Drive tree.
 * Inputs are buffers only; nothing is written or modified.
 */
export async function collectSchoolEnrollment({ gradebookFiles = [], progressFiles = [], teacherFolderNames = [] } = {}) {
  const students = [];
  const classMap = new Map();
  const issues = [];
  const subjects = new Map(); // lowercase -> display name (first seen)
  let school_name = '';

  const classFor = (grade, section) => {
    const name = [grade, section].filter(Boolean).join(' ') || 'Unassigned';
    const class_id = slug(name);
    if (!classMap.has(class_id)) classMap.set(class_id, { class_id, name, grade_level: grade, section, homeroom_teacher: '', student_ids: [] });
    return classMap.get(class_id);
  };
  const gradeFromPath = (p) => {
    const parts = String(p).split('/');
    if (parts.length < 2) return { grade: '', section: '' };
    const grade = parts[0] || '';
    const section = parts.length >= 4 ? parts[1] : '';
    return { grade, section };
  };

  const isTemplate = (path) => /template/i.test(String(path).split('/').pop() || '');

  for (const file of gradebookFiles) {
    if (isTemplate(file.path)) continue; // template workbooks are not students
    const parsed = await parseGradebookWorkbook(file.buffer, { filename: String(file.path).split('/').pop() });
    if (!school_name && parsed.school_name) school_name = parsed.school_name;
    for (const s of Object.keys(parsed.subjects)) {
      const key = s.trim();
      if (/^sheet\s*\d*$/i.test(key)) continue; // generic tab, not a subject
      if (!subjects.has(key.toLowerCase())) subjects.set(key.toLowerCase(), key);
    }
    const { grade, section } = gradeFromPath(file.path);
    if (!parsed.student_name) { issues.push({ type: 'student_without_name', path: file.path }); continue; }
    const cls = classFor(grade, section);
    if (students.some((s) => s.name === parsed.student_name && s.class_id === cls.class_id)) {
      issues.push({ type: 'duplicate_student', name: parsed.student_name, class_id: cls.class_id });
    }
    students.push({ name: parsed.student_name, nickname: parsed.nickname, grade, section, class_id: cls.class_id });
  }

  const teachers = new Map();
  const addTeacher = (parsed) => {
    if (!parsed) return;
    const key = parsed.name.toLowerCase();
    const cur = teachers.get(key) || { name: parsed.name, subject_hint: '', subject_hints: [], former: true };
    if (!cur.subject_hint && parsed.subject_hint) cur.subject_hint = parsed.subject_hint;
    if (parsed.subject_hint && !cur.subject_hints.includes(parsed.subject_hint)) cur.subject_hints.push(parsed.subject_hint);
    cur.former = cur.former && parsed.former;
    teachers.set(key, cur);
  };

  for (const folder of teacherFolderNames) addTeacher(parseTeacherFolderName(folder));

  for (const file of progressFiles) {
    if (isTemplate(file.path)) continue; // template workbooks are not students
    const parsed = await parseProgressReportWorkbook(file.buffer);
    if (!school_name && parsed.grade) { /* school name only comes from gradebooks */ }
    const { grade, section } = gradeFromPath(file.path);
    const cls = classFor(grade, section);
    if (parsed.homeroom_teacher) {
      const t = parseTeacherFolderName(parsed.homeroom_teacher);
      if (t) { addTeacher(t); cls.homeroom_teacher = cls.homeroom_teacher || t.name; }
    }
    const fileIdentity = parseStudentNameFromFilename(String(file.path).split('/').pop()).full_name;
    const identities = [fileIdentity, parsed.student_name].filter(Boolean).map(normName);
    if (identities.length) {
      const st = students.find((s) => identities.includes(normName(s.name)) && s.class_id === cls.class_id);
      if (st) {
        st.homeroom_teacher = parsed.homeroom_teacher;
        st.attendance = parsed.attendance;
      } else {
        issues.push({ type: 'progress_without_gradebook', name: identities[0], path: file.path });
      }
    }
  }

  const withIds = assignStudentIds(students, { prefix: 'STU' });
  students.length = 0;
  students.push(...withIds);
  for (const cls of classMap.values()) {
    cls.student_ids = students.filter((s) => s.class_id === cls.class_id).map((s) => s.student_id);
  }

  const teacherList = [...teachers.values()].sort((a, b) => a.name.localeCompare(b.name));
  for (const t of teacherList) {
    if (!t.subject_hint && !t.former) issues.push({ type: 'teacher_subject_unknown', name: t.name });
    if (t.subject_hints.length > 1) issues.push({ type: 'teacher_duplicate_name', name: t.name, subjects: t.subject_hints });
  }

  return {
    school: { name: school_name, city: /yangon/i.test(school_name) ? 'Yangon' : '' },
    classes: [...classMap.values()],
    students,
    teachers: teacherList,
    subjects: [...subjects.values()].sort(),
    issues,
    totals: { students: students.length, teachers: teacherList.length, classes: classMap.size },
  };
}

/** Assign stable ids only where missing (never renumber an existing id). */
export function assignStudentIds(students, { prefix = 'STU', existing = [] } = {}) {
  const used = new Set((Array.isArray(existing) ? existing : []).map(String));
  let counter = 0;
  return (Array.isArray(students) ? students : []).map((s) => {
    if (s.student_id) { used.add(String(s.student_id)); return { ...s }; }
    let id;
    do { counter += 1; id = `${prefix}-${String(counter).padStart(4, '0')}`; } while (used.has(id));
    used.add(id);
    return { ...s, student_id: id };
  });
}
