// Pacific Atlantic School Management System — school login helpers.
//
// School accounts sign in with a username (e.g. `StardomYangon`), not an email.
// Firebase Auth needs an email, so the username maps deterministically to a
// synthetic address on a reserved domain. Pure helpers; no I/O, no secrets.

import { validateSchoolUsername, validatePassword } from './school-accounts.mjs';

export const SCHOOL_LOGIN_DOMAIN = 'schools.pasms.local';

/** `StardomYangon` -> `stardomyangon@schools.pasms.local`. */
export function schoolLoginEmail(username) {
  const u = typeof username === 'string' ? username.trim() : '';
  const check = validateSchoolUsername(u);
  if (!u || !check.ok) throw new Error(`invalid-argument: valid username required (${check.errors.join('; ') || 'missing'})`);
  return `${u.toLowerCase()}@${SCHOOL_LOGIN_DOMAIN}`;
}

export function validateSchoolLogin({ username, password } = {}) {
  const errors = [];
  const u = typeof username === 'string' ? username.trim() : '';
  const uCheck = validateSchoolUsername(u);
  if (!u) errors.push('username required');
  else if (!uCheck.ok) errors.push(...uCheck.errors);
  const pCheck = validatePassword(password);
  if (!pCheck.ok) errors.push(...pCheck.errors);
  return { ok: errors.length === 0, errors };
}
