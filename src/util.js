// Small helpers shared by the API modules.
import { error } from './lib/http.js';
import { roleIn, rank } from './roles.js';

export async function body(req) { try { return await req.json(); } catch { return {}; } }
export const clean = (s, n = 200) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
export const text = (s, n = 20000) => String(s ?? '').replace(/\r\n?/g, '\n').trim().slice(0, n);
export const num = (v) => (v === '' || v == null || !Number.isFinite(Number(v)) ? null : Number(v));
export const int = (v) => { const n = num(v); return n == null ? null : Math.round(n); };

export function token(prefix, n = 32) {
  const abc = 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  return prefix + [...crypto.getRandomValues(new Uint8Array(n))].map((b) => abc[b % abc.length]).join('');
}

export async function sha256(s) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// Households are few; keep the list for a minute per isolate.
let hhCache = { at: 0, list: null };
export function resetHouseholdCache() { hhCache = { at: 0, list: null }; }
export async function households(env, now = Date.now()) {
  if (hhCache.list && now - hhCache.at < 60e3) return hhCache.list;
  let rows = (await env.DB.prepare('SELECT id, name, settings FROM households ORDER BY created_at').all()).results;
  if (!rows.length) {
    await env.DB.prepare(`INSERT OR IGNORE INTO households (id, name, settings, created_at, updated_at) VALUES ('home', 'Home', '{}', ?, ?)`).bind(now, now).run();
    rows = [{ id: 'home', name: 'Home', settings: '{}' }];
  }
  hhCache = { at: now, list: rows.map((r) => ({ id: r.id, name: r.name, settings: safe(r.settings) })) };
  return hhCache.list;
}
function safe(s) { try { return JSON.parse(s || '{}'); } catch { return {}; } }

export async function householdIds(env) { return (await households(env)).map((h) => h.id); }

// Check a role in a household. -> null (ok) or an error Response.
export function need(ctx, household, min) {
  const r = roleIn(ctx.user, household);
  if (!r) return error(404, 'no_household', 'No such household');
  if (rank(r) < rank(min)) return error(403, 'not_allowed', min === 'owner' ? 'Only the household owner can do that' : `You need to be ${min === 'cook' ? 'a cook' : `an ${min}`} in this household`);
  return null;
}

// The best role in any household (library-wide permissions).
export async function needAny(env, ctx, min) {
  const ids = await householdIds(env);
  for (const h of ids) if (rank(roleIn(ctx.user, h)) >= rank(min)) return null;
  return error(403, 'not_allowed', `You need to be ${min === 'cook' ? 'a cook' : `an ${min}`} in a household`);
}

// The household to use when none is given: the person's default, else their first.
export async function pickHousehold(env, ctx, wanted, min = 'viewer') {
  const ids = await householdIds(env);
  const ok = (h) => h && ids.includes(h) && rank(roleIn(ctx.user, h)) >= rank(min);
  if (ok(wanted)) return wanted;
  if (wanted) return null;
  if (ok(ctx.user.prefs && ctx.user.prefs.household)) return ctx.user.prefs.household;
  return ids.find(ok) || null;
}

// Local date (YYYY-MM-DD) in a time zone.
export function localDay(tz = 'Australia/Melbourne', at = Date.now(), plusDays = 0) {
  const d = new Date(at + plusDays * 86400e3);
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
  } catch { return d.toISOString().slice(0, 10); }
}

export const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
