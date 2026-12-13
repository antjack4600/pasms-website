// Pacific Atlantic School Management System — school account + generated account provisioning.
//
// Pure helpers (no Firebase, no I/O). The school account is the only school-side
// account allowed to enroll or remove users. Generated credentials are returned
// once to the caller and only a salted hash is stored on the account record.
// No secrets in records, no plaintext passwords.

// Crypto is injected (`configureCrypto`) so this module runs unchanged in Node
// (node:crypto) and in the browser (Web Crypto adapter). No bare node imports.
let CryptoImpl = null;

export function configureCrypto(impl) {
  const ok = impl && typeof impl.randomBytes === 'function' && typeof impl.randomUUID === 'function'
    && typeof impl.scryptSync === 'function' && typeof impl.timingSafeEqual === 'function';
  if (!ok) throw new Error('invalid-argument: a node:crypto-compatible implementation is required');
  CryptoImpl = impl;
}

function cryptoImpl() {
  if (!CryptoImpl) throw new Error('crypto not configured');
  return CryptoImpl;
}

export const ECOSYSTEM_APPS = ['pasms', 'pedalion', 'skorz', 'class-glasses'];
export const SCHOOL_ACCOUNT_KIND = 'school';
export const PERSON_ACCOUNT_KIND = 'person';

const clean = (value) => String(value ?? '').normalize('NFKD').replace(/[^A-Za-z0-9]+/g, '');

/** School account username = school name + city, e.g. Stardom + Yangon -> StardomYangon. */
export function makeSchoolUsername(schoolName, city) {
  return clean(schoolName) + clean(city);
}

export function validateSchoolUsername(username) {
  const u = typeof username === 'string' ? username : '';
  const errors = [];
  if (!/^[A-Za-z0-9]{3,}$/.test(u)) errors.push('username must be letters/digits only (no spaces or separators), at least 3 characters');
  return { ok: errors.length === 0, errors };
}

function ddmmyyyy(value) {
  const d = value instanceof Date ? value : new Date(String(value));
  if (Number.isNaN(d.getTime())) throw new Error('invalid enrollment date');
  const dd = String(d.getUTCDate()).padStart(2, '0');
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  return dd + mm + String(d.getUTCFullYear());
}

/** Generated username = first name + enrollment date DDMMYYYY; collisions get random digits appended. */
export function makeGeneratedUsername(firstName, enrolledAt, existing = [], rng = Math.random) {
  const name = clean(firstName);
  if (!name) throw new Error('first name required');
  const taken = new Set((Array.isArray(existing) ? existing : []).map(String));
  const base = name + ddmmyyyy(enrolledAt);
  if (!taken.has(base)) return base;
  for (let attempt = 0; attempt < 1000; attempt++) {
    const suffix = String(100 + ((Math.floor(rng() * 900) + attempt) % 900));
    const candidate = base + suffix;
    if (!taken.has(candidate)) return candidate;
  }
  throw new Error('could not generate a unique username');
}

const UPPER = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
const LOWER = 'abcdefghijkmnopqrstuvwxyz';
const DIGITS = '23456789';
const SYMBOLS = '!@#$%^&*';
const ALL = UPPER + LOWER + DIGITS + SYMBOLS;

/** Generated one-time password: 14 chars with upper/lower/digit (and a symbol). */
export function makeGeneratedPassword(rng = Math.random) {
  const pick = (chars) => chars[Math.floor(rng() * chars.length) % chars.length];
  const chars = [pick(UPPER), pick(LOWER), pick(DIGITS), pick(SYMBOLS)];
  while (chars.length < 14) chars.push(pick(ALL));
  for (let i = chars.length - 1; i > 0; i--) { // deterministic shuffle with the injected rng
    const j = Math.floor(rng() * (i + 1)) % (i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join('');
}

export function validatePassword(password) {
  const p = typeof password === 'string' ? password : '';
  const errors = [];
  if (p.length < 10) errors.push('password must be at least 10 characters');
  if (!/[A-Z]/.test(p)) errors.push('password must include an uppercase letter');
  if (!/[a-z]/.test(p)) errors.push('password must include a lowercase letter');
  if (!/[0-9]/.test(p)) errors.push('password must include a number');
  return { ok: errors.length === 0, errors };
}

/** Salted scrypt hash. Returns only hash + salt; the plain password is never stored. */
export function hashPassword(password, salt = cryptoImpl().randomBytes(16).toString('hex')) {
  const password_salt = String(salt);
  const password_hash = cryptoImpl().scryptSync(String(password), password_salt, 32).toString('hex');
  return { password_hash, password_salt };
}

export function verifyPassword(record, password) {
  const hash = record?.password_hash;
  const salt = record?.password_salt;
  if (typeof hash !== 'string' || typeof salt !== 'string') return false;
  const candidate = cryptoImpl().scryptSync(String(password), salt, 32);
  const expected = Buffer.from(hash, 'hex');
  return candidate.length === expected.length && cryptoImpl().timingSafeEqual(candidate, expected);
}

/** School account record: identity only, never a password. */
export function makeSchoolAccount({ school_id, school_name, short_name, city, user_id, username, created_at } = {}) {
  if (!school_id) throw new Error('invalid-argument: school_id required');
  if (!school_name) throw new Error('invalid-argument: school_name required');
  const finalUsername = username || makeSchoolUsername(short_name || school_name, city);
  const v = validateSchoolUsername(finalUsername);
  if (!v.ok) throw new Error(`invalid-argument: ${v.errors.join('; ')}`);
  return {
    user_id: String(user_id ?? ''),
    account_kind: SCHOOL_ACCOUNT_KIND,
    role: 'admin',
    username: finalUsername,
    school_id: String(school_id),
    school_name: String(school_name),
    city: String(city ?? ''),
    apps: [...ECOSYSTEM_APPS],
    created_at: created_at || new Date().toISOString(),
  };
}

/** Only a school account may enroll or remove users (platform admin handled separately). */
export function canManageUsers(actor) {
  return Boolean(actor)
    && actor.role === 'admin'
    && actor.account_kind === SCHOOL_ACCOUNT_KIND
    && typeof actor.school_id === 'string'
    && actor.school_id.length > 0;
}

export const SCHOOL_PEOPLE_ROLES = ['teacher', 'student', 'parent'];

/**
 * Provision school-linked accounts for teachers/students/parents.
 * Only the school account may call this. Generated usernames/passwords are
 * returned ONCE in `credentials`; only salted hashes are stored in `accounts`.
 * Every account is linked to the school account and covers the whole ecosystem.
 */
export function provisionPersonAccounts({ actor, people = [], existingUsernames = [], rng = Math.random, makeUid = null, now = () => new Date() } = {}) {
  if (!canManageUsers(actor)) throw new Error('permission-denied: school account required');
  const rows = Array.isArray(people) ? people : [];
  for (const person of rows) {
    if (!SCHOOL_PEOPLE_ROLES.includes(person?.role)) throw new Error(`invalid-argument: role must be one of ${SCHOOL_PEOPLE_ROLES.join('|')}`);
  }
  const taken = new Set((Array.isArray(existingUsernames) ? existingUsernames : []).map(String));
  const accounts = [];
  const credentials = [];
  const errors = [];
  rows.forEach((person, index) => {
    try {
      if (!person.first_name) throw new Error('first name required');
      const enrolled_at = person.enrolled_at || now().toISOString();
      const username = makeGeneratedUsername(person.first_name, enrolled_at, [...taken], rng);
      taken.add(username);
      const password = makeGeneratedPassword(rng);
      const { password_hash, password_salt } = hashPassword(password);
      const user_id = makeUid ? makeUid() : cryptoImpl().randomUUID();
      accounts.push({
        user_id,
        account_kind: PERSON_ACCOUNT_KIND,
        role: person.role,
        username,
        first_name: String(person.first_name),
        last_name: String(person.last_name ?? ''),
        school_id: actor.school_id,
        linked_school_account: actor.user_id ?? '',
        apps: [...ECOSYSTEM_APPS],
        must_change_password: true,
        password_hash,
        password_salt,
        created_at: enrolled_at,
      });
      credentials.push({ user_id, username, password });
    } catch (e) {
      errors.push({ index, error: String(e?.message || e) });
    }
  });
  return { accounts, credentials, errors };
}
