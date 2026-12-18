// People and roles. Recipes are shared by everyone in Satchel; meal plans and shopping lists
// belong to a household. Roles per household (Collar scope = household id, '*' = all):
//   viewer   reads recipes, the household's meal plan and lists
//   cook     also ticks off and adds to lists, plans meals, rates, comments, "made it"
//   editor   also adds and edits recipes, organisers, foods, units, cookbooks
//   owner    also the household's members, settings, API tokens, webhooks and imports
// Collar admins and the owner (ALLOWED_EMAIL) are owners everywhere.

import { verifyAccess, signinReason, reasonCode } from './lib/access.js';
import { collarUser, collarRole, CollarUnavailable } from './lib/collar.js';

export { CollarUnavailable };

export const ROLES = ['viewer', 'cook', 'editor', 'owner'];
export const rank = (role) => ROLES.indexOf(role);
export const ROLE_LABELS = { viewer: 'Viewer', cook: 'Cook', editor: 'Editor', owner: 'Owner' };

const SEEN_EVERY = 3600e3;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const cleanEmail = (e) => String(e || '').trim().toLowerCase();
export const validEmail = (e) => EMAIL_RE.test(e) && e.length <= 200;

function claimedEmail(request) {
  const token = request.headers.get('Cf-Access-Jwt-Assertion') || '';
  const part = token.split('.')[1];
  if (!part) return '';
  try {
    const b64 = part.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(part.length / 4) * 4, '=');
    const claims = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))));
    return cleanEmail(claims.email);
  } catch { return ''; }
}

// -> { email } | { service: true } | { fail: code, message }
export async function signedIn(request, env, opts) {
  if (!env.ACCESS_TEAM || !env.ACCESS_AUD || !env.ALLOWED_EMAIL) return { fail: 'not_set_up', message: 'The satchel Worker is missing ACCESS_TEAM, ACCESS_AUD or ALLOWED_EMAIL' };
  const claimed = claimedEmail(request);
  const e2 = claimed ? { ...env, ALLOWED_EMAIL: claimed } : env;
  const who = await verifyAccess(request, e2, opts);
  if (who === 'service') return { service: true };
  if (who) return { email: cleanEmail(who) };
  const code = reasonCode(signinReason(request, e2));
  if (code === 'no_token') return { fail: 'signin', message: 'Sign in through Cloudflare Access first' };
  return { fail: 'token_rejected', message: `Access signed you in, but the token was refused (${code})` };
}

export const ownerEmail = (env) => cleanEmail(env.ALLOWED_EMAIL || (!env.ACCESS_AUD ? env.DEV_EMAIL : ''));
export const isOwner = (env, email) => !!email && ownerEmail(env) === email;

// { userId, email, name, admin, scopes, prefs } or null (not invited, or paused).
export async function loadUser(env, email, ctx, now = Date.now()) {
  const c = await collarUser(env, email);
  if (!c) return null;
  let row = await env.DB.prepare('SELECT name, prefs, last_seen FROM users WHERE email = ?').bind(email).first();
  if (!row) {
    row = { name: '', prefs: '{}', last_seen: now };
    await env.DB.prepare('INSERT OR IGNORE INTO users (email, name, created_at, last_seen) VALUES (?, ?, ?, ?)').bind(email, '', now, now).run();
  } else if (!row.last_seen || now - row.last_seen > SEEN_EVERY) {
    const seen = env.DB.prepare('UPDATE users SET last_seen = ? WHERE email = ?').bind(now, email).run();
    if (ctx && ctx.waitUntil) ctx.waitUntil(seen); else await seen;
  }
  let prefs = {};
  try { prefs = JSON.parse(row.prefs || '{}'); } catch { prefs = {}; }
  const admin = !!c.admin || !!c.owner || isOwner(env, email);
  return { userId: c.userId, email, name: row.name || c.name || '', admin, scopes: c.scopes || {}, prefs };
}

// The role on one trip: the household role, or a role given on just this trip (Collar scope
// trip:<id>, from Share > People). Trip people are 'viewer' (see) or 'cook' (can edit).
export function tripRole(user, trip) {
  const a = roleIn(user, trip.household);
  if (!user || user.admin) return a;
  const b = (user.scopes || {})[`trip:${trip.id}`];
  const t = b === 'cook' || b === 'viewer' ? b : null;
  return rank(a) >= rank(t) ? a : t;
}

// The role in one household, or null.
export function roleIn(user, household) {
  if (!user) return null;
  if (user.admin) return 'owner';
  const r = collarRole(user, household, ROLES);
  if (r === 'admin') return 'owner';
  return ROLES.includes(r) ? r : null;
}

export const can = (user, household, min) => rank(roleIn(user, household)) >= rank(min);

// Households this person belongs to (ids), from a list of every household id.
export function myHouseholds(user, all) {
  return all.filter((h) => roleIn(user, h));
}

// The best role anywhere (for library-wide actions such as editing foods).
export function bestRole(user, all) {
  let best = null;
  for (const h of all) { const r = roleIn(user, h); if (rank(r) > rank(best)) best = r; }
  return best;
}
