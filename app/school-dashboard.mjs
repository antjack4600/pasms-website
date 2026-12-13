// Pacific Atlantic School Management System — school dashboard + account management.
//
// Server-side reads/writes for the signed-in school account:
//  - getSchoolSummary: role-scoped view of the school (school account + teacher see
//    the school; student/parent see only their own record).
//  - changeAccountCredentials: the school account changes a username/password for
//    itself or one of its linked people (never another school's), keeping the Auth
//    login (synthetic email) in sync through an injected auth adapter.

import { EnrollmentError } from './school-enrollment-service.mjs';
import { canManageUsers, hashPassword, validatePassword, validateSchoolUsername } from './school-accounts.mjs';
import { schoolLoginEmail } from './school-auth.mjs';

const isStaffView = (actor) => actor?.account_kind === 'school' || actor?.role === 'teacher' || actor?.role === 'admin';

export async function getSchoolSummary(store, { actor } = {}) {
  if (!actor || typeof actor.school_id !== 'string' || !actor.school_id) throw new EnrollmentError('permission-denied', 'school account required');
  const school_id = actor.school_id;
  const [users, teachers, classes, students] = await Promise.all(['users', 'teachers', 'classes', 'students'].map((c) => store.list(c)));
  const usernameById = new Map(users.map((u) => [u.user_id, u.username]));
  const schoolTeachers = teachers.filter((t) => t.school_id === school_id);
  const schoolClasses = classes.filter((c) => c.school_id === school_id);
  const schoolStudents = students.filter((s) => s.school_id === school_id);

  if (!isStaffView(actor)) {
    // student/parent: only their own linked record, and only its class link.
    const own = schoolStudents.filter((s) => s.user_id === actor.user_id || s.uid === actor.user_id || s.student_id === actor.student_id);
    return {
      school_id,
      school_account_id: actor.user_id || '',
      counts: { teachers: 0, classes: 0, students: own.length },
      teachers: [],
      classes: [...new Set(own.map((s) => s.class_id))].map((class_id) => ({ class_id })),
      students: own.map((s) => ({ student_id: s.student_id, name: s.name, class_id: s.class_id, user_id: s.uid || s.user_id || '', username: usernameById.get(s.uid || s.user_id) || '' })),
    };
  }

  return {
    school_id,
    school_account_id: actor.user_id || '',
    counts: { teachers: schoolTeachers.length, classes: schoolClasses.length, students: schoolStudents.length },
    teachers: schoolTeachers.map((t) => ({ teacher_id: t.teacher_id, name: t.name, subject_id: t.subject_id, user_id: t.uid || '', username: usernameById.get(t.uid) || '' })),
    classes: schoolClasses.map((c) => ({ class_id: c.class_id, name: c.name, grade_level: c.grade_level, teacher_id: c.teacher_id, student_count: Array.isArray(c.student_ids) ? c.student_ids.length : 0 })),
    students: schoolStudents.map((s) => ({ student_id: s.student_id, name: s.name, class_id: s.class_id, user_id: s.uid || s.user_id || '', username: usernameById.get(s.uid || s.user_id) || '' })),
  };
}

export async function changeAccountCredentials({ actor, store, auth, target_user_id, new_username, new_password } = {}) {
  if (!canManageUsers(actor)) throw new EnrollmentError('permission-denied', 'school account required');
  if (!target_user_id) throw new EnrollmentError('invalid-argument', 'target_user_id required');
  const usernameCheck = validateSchoolUsername(new_username);
  if (!new_username || !usernameCheck.ok) throw new EnrollmentError('invalid-argument', usernameCheck.errors.join('; ') || 'username required');
  const passwordCheck = validatePassword(new_password);
  if (!passwordCheck.ok) throw new EnrollmentError('invalid-argument', passwordCheck.errors.join('; '));

  await store.runTransaction(async (tx) => {
    const target = await tx.get('users', target_user_id);
    if (!target) throw new EnrollmentError('not-found', 'user not found');
    const mine = target.user_id === actor.user_id || (target.linked_school_account && target.linked_school_account === actor.user_id);
    if (!mine || (target.school_id && target.school_id !== actor.school_id)) throw new EnrollmentError('permission-denied', 'user is not in your school');
    const users = await tx.list('users');
    if (users.some((u) => u.username === new_username && u.user_id !== target_user_id)) throw new EnrollmentError('conflict', `username ${new_username} already exists`);
    const { password_hash, password_salt } = hashPassword(new_password);
    await tx.update('users', target_user_id, { username: new_username, password_hash, password_salt });
  });

  if (auth && typeof auth.updateUser === 'function') {
    await auth.updateUser(target_user_id, { email: schoolLoginEmail(new_username), password: new_password });
  }
  return { status: 'updated', user_id: target_user_id, username: new_username };
}
