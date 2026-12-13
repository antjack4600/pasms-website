// Pacific Atlantic School Management System — cross-app identity registry.
//
// One PASMS account works across the ecosystem (PASMS, Pedalion, Skorz,
// Class Glasses). Each account gets an `identity_links` doc per app; the other
// apps resolve a person by username/email and never touch the PASMS password.
// PASMS is the system of record; links are create-only (never overwritten).

import { schoolLoginEmail } from './school-auth.mjs';

export const IDENTITY_APPS = ['pasms', 'pedalion', 'skorz', 'class-glasses'];
export const IDENTITY_LINKS = 'identity_links';

const slug = (v) => String(v ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

/** Normalized ecosystem identity for one account (no secrets). */
export function buildIdentity(account = {}) {
  const username = String(account.username ?? '');
  return {
    identity_id: slug(username),
    user_id: String(account.user_id ?? ''),
    username,
    email: username ? schoolLoginEmail(username) : '',
    role: String(account.role ?? ''),
    account_kind: String(account.account_kind ?? 'person'),
    school_id: String(account.school_id ?? ''),
    apps: IDENTITY_APPS.map((app) => ({ app, username, linked: true, source_app: 'pasms' })),
  };
}

/**
 * Create the per-app identity links for accounts inside a store transaction.
 * Create-only: an existing link is reported, never overwritten.
 */
export async function syncIdentityLinks(tx, accounts = [], { now = () => new Date().toISOString() } = {}) {
  const created = [];
  const existing = [];
  for (const account of accounts) {
    const identity = buildIdentity(account);
    if (!identity.username) continue;
    for (const app of IDENTITY_APPS) {
      const id = `${app}-${identity.identity_id}`;
      const current = await tx.get(IDENTITY_LINKS, id);
      if (current) { existing.push(id); continue; }
      await tx.put(IDENTITY_LINKS, id, {
        link_id: id,
        app,
        identity_id: identity.identity_id,
        user_id: identity.user_id,
        username: identity.username,
        email: identity.email,
        role: identity.role,
        account_kind: identity.account_kind,
        school_id: identity.school_id,
        source_app: 'pasms',
        linked_at: now(),
      });
      created.push(id);
    }
  }
  return { created, existing };
}

/** All app links for a username (or identity id). */
export async function getIdentityLinks(store, usernameOrIdentity) {
  const identityId = slug(usernameOrIdentity);
  const rows = await store.list(IDENTITY_LINKS);
  return rows.filter((r) => r.identity_id === identityId || r.username === usernameOrIdentity).sort((a, b) => a.app.localeCompare(b.app));
}
