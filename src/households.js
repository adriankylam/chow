// Me, households, members (roles kept in Collar), API tokens, phones and webhooks.

import { json, error } from './lib/http.js';
import { newId, parseJSON } from './db.js';
import { body, clean, token, sha256, households, resetHouseholdCache, need, localDay } from './util.js';
import { ROLES, ROLE_LABELS, roleIn, cleanEmail, validEmail, ownerEmail } from './roles.js';
import { CollarUnavailable } from './lib/collar.js';

const MAX_TOKENS = 20;
const MAX_DEVICES = 10;

export function cleanSettings(s = {}, cur = {}) {
  const out = { ...cur };
  if (s.timezone !== undefined) { try { new Intl.DateTimeFormat('en', { timeZone: String(s.timezone) }); out.timezone = String(s.timezone); } catch { /* keep */ } }
  if (s.firstDay !== undefined) out.firstDay = [0, 1, 6].includes(Number(s.firstDay)) ? Number(s.firstDay) : 1;
  if (s.lockEdits !== undefined) out.lockEdits = !!s.lockEdits;
  if (s.recipePublic !== undefined) out.recipePublic = !!s.recipePublic;
  if (s.dinnerTime !== undefined) out.dinnerTime = /^\d{2}:\d{2}$/.test(s.dinnerTime) ? s.dinnerTime : '18:00';
  if (Array.isArray(s.recipeActions)) {
    out.recipeActions = s.recipeActions.slice(0, 20).map((a) => ({ title: clean(a.title, 60), url: clean(a.url, 500), kind: a.kind === 'post' ? 'post' : 'link' }))
      .filter((a) => a.title && /^https?:\/\//i.test(a.url));
  }
  return out;
}

export const tz = (h) => (h && h.settings && h.settings.timezone) || 'Australia/Melbourne';

function inviteText(origin, name, household, role) {
  return `Hi${name ? ` ${name}` : ''}! I've added you to our ${household} household on Satchel, our recipe and meal planning app, as ${ROLE_LABELS[role].toLowerCase()}.\n\nOpen ${origin}/ and sign in with this email address (you'll get a one-time code by email).`;
}

const collarFail = (r) => error(r.status && r.status < 500 ? r.status : 502, r.code || 'collar', r.error || 'The people service didn\'t answer');

export const householdRoutes = {
  'GET /api/v1/me': async (req, env, ctx) => {
    const all = await households(env);
    const mine = all.map((h) => ({ ...h, role: roleIn(ctx.user, h.id) })).filter((h) => h.role);
    return json({
      user: { email: ctx.user.email, name: ctx.user.name, admin: ctx.user.admin, prefs: ctx.user.prefs, owner: ownerEmail(env) === ctx.user.email },
      households: mine, sharedTrips: Object.keys(ctx.user.scopes || {}).filter((k) => k.startsWith('trip:')).length, roles: ROLES, roleLabels: ROLE_LABELS, device: !!ctx.device,
      features: { ai: !!env.AI, webhooks: !!env.CLOCK, dogear: !!env.DOGEAR, maps: !!env.GOOGLE_MAPS_KEY, ptv: !!(env.PTV_DEVID && env.PTV_KEY), howl: !!env.HOWL && !!ctx.user.admin },
    });
  },
  'PUT /api/v1/me': async (req, env, ctx) => {
    const b = await body(req);
    const prefs = { ...ctx.user.prefs };
    if (b.prefs && typeof b.prefs === 'object') {
      const p = b.prefs;
      if (p.household !== undefined) prefs.household = clean(p.household, 80);
      if (p.units !== undefined) prefs.units = ['as-written', 'metric', 'imperial'].includes(p.units) ? p.units : 'as-written';
      if (p.list !== undefined) prefs.list = clean(p.list, 80);
      if (p.view !== undefined) prefs.view = ['cards', 'list'].includes(p.view) ? p.view : 'cards';
      if (p.sort !== undefined) prefs.sort = clean(p.sort, 20);
      if (p.wake !== undefined) prefs.wake = !!p.wake;
      if (p.planMode !== undefined) prefs.planMode = p.planMode === 'month' ? 'month' : 'week';
      if (p.distance !== undefined) prefs.distance = ['km', 'mi', 'nm'].includes(p.distance) ? p.distance : 'km';
      if (p.flightTimes !== undefined) prefs.flightTimes = ['airport', 'utc', 'device'].includes(p.flightTimes) ? p.flightTimes : 'airport';
      if (p.clock !== undefined) prefs.clock = ['auto', '24', '12'].includes(p.clock) ? p.clock : 'auto';
      if (p.listMode !== undefined) prefs.listMode = p.listMode === 'recipe' ? 'recipe' : 'aisle';
    }
    const name = b.name !== undefined ? clean(b.name, 80) : ctx.user.name;
    await env.DB.prepare('UPDATE users SET name = ?, prefs = ? WHERE email = ?').bind(name, JSON.stringify(prefs), ctx.user.email).run();
    return json({ name, prefs });
  },

  'POST /api/v1/households': async (req, env, ctx) => {
    if (!ctx.user.admin) return error(403, 'not_allowed', 'Only Satchel\'s admin can add households');
    const b = await body(req);
    const name = clean(b.name, 80);
    if (!name) return error(400, 'name', 'Give it a name');
    const id = newId().slice(0, 12);
    const t = Date.now();
    await env.DB.prepare('INSERT INTO households (id, name, settings, created_at, updated_at) VALUES (?, ?, ?, ?, ?)').bind(id, name, JSON.stringify(cleanSettings(b.settings || {})), t, t).run();
    resetHouseholdCache();
    return json({ id, name }, { status: 201 });
  },
  'PUT /api/v1/households/:id': async (req, env, ctx, { id }) => {
    const deny = need(ctx, id, 'owner');
    if (deny) return deny;
    const h = (await households(env)).find((x) => x.id === id);
    if (!h) return error(404, 'not_found', 'No such household');
    const b = await body(req);
    const name = b.name !== undefined ? clean(b.name, 80) || h.name : h.name;
    const settings = cleanSettings(b.settings || {}, h.settings);
    await env.DB.prepare('UPDATE households SET name = ?, settings = ?, updated_at = ? WHERE id = ?').bind(name, JSON.stringify(settings), Date.now(), id).run();
    resetHouseholdCache();
    if (env.CLOCK) await reschedule(env);
    return json({ id, name, settings });
  },
  'DELETE /api/v1/households/:id': async (req, env, ctx, { id }) => {
    if (!ctx.user.admin) return error(403, 'not_allowed', 'Only Satchel\'s admin can remove households');
    const all = await households(env);
    if (all.length < 2) return error(409, 'last', 'Satchel needs at least one household');
    const other = all.find((h) => h.id !== id);
    await env.DB.batch([
      env.DB.prepare('UPDATE recipes SET household = ? WHERE household = ?').bind(other.id, id),
      env.DB.prepare('UPDATE cookbooks SET household = ? WHERE household = ?').bind(other.id, id),
      env.DB.prepare('DELETE FROM plans WHERE household = ?').bind(id),
      env.DB.prepare('DELETE FROM plan_rules WHERE household = ?').bind(id),
      env.DB.prepare('DELETE FROM items WHERE list IN (SELECT id FROM lists WHERE household = ?)').bind(id),
      env.DB.prepare('DELETE FROM lists WHERE household = ?').bind(id),
      env.DB.prepare('DELETE FROM tokens WHERE household = ?').bind(id),
      env.DB.prepare('DELETE FROM webhooks WHERE household = ?').bind(id),
      env.DB.prepare('DELETE FROM households WHERE id = ?').bind(id),
    ]);
    resetHouseholdCache();
    return json({ ok: true, recipesMovedTo: other.id });
  },

  // Members: the household's own roles plus everyone with a role in every household.
  'GET /api/v1/households/:id/members': async (req, env, ctx, { id }) => {
    const deny = need(ctx, id, 'viewer');
    if (deny) return deny;
    const [a, b] = [await env.COLLAR.listMembers(id), await env.COLLAR.listMembers('*')];
    if (!a.ok || !b.ok) return collarFail(a.ok ? b : a);
    const out = new Map();
    for (const m of [...a.members, ...b.members]) {
      const role = m.role === 'admin' ? 'owner' : m.role;
      if (!ROLES.includes(role)) continue;
      const cur = out.get(m.email);
      if (!cur || ROLES.indexOf(role) > ROLES.indexOf(cur.role)) out.set(m.email, { userId: m.userId, email: m.email, name: m.name, status: m.status, role, everyHousehold: m.scope === '*' });
    }
    const owner = ownerEmail(env);
    if (owner && !out.has(owner)) out.set(owner, { userId: null, email: owner, name: '', status: 'active', role: 'owner', everyHousehold: true });
    return json({ members: [...out.values()], canManage: roleIn(ctx.user, id) === 'owner' });
  },
  'POST /api/v1/households/:id/members': async (req, env, ctx, { id }) => {
    const deny = need(ctx, id, 'owner');
    if (deny) return deny;
    const b = await body(req);
    const email = cleanEmail(b.email);
    if (!validEmail(email)) return error(400, 'email', 'That email address doesn\'t look right');
    const role = ROLES.includes(b.role) ? b.role : 'cook';
    const r = await env.COLLAR.invite({ email, name: clean(b.name, 80), scope: id, role });
    if (!r.ok) return collarFail(r);
    const h = (await households(env)).find((x) => x.id === id);
    const accessNote = r.access && r.access.ok === false ? 'Adrian adds them to the collar-members group in Cloudflare Access before they can sign in.' : '';
    return json({ member: { ...r.user, role }, message: inviteText(new URL(req.url).origin, clean(b.name, 80), h ? h.name : 'our', role), accessNote }, { status: 201 });
  },
  'PUT /api/v1/households/:id/members/:userId': async (req, env, ctx, { id, userId }) => {
    const deny = need(ctx, id, 'owner');
    if (deny) return deny;
    const role = (await body(req)).role;
    if (!ROLES.includes(role)) return error(400, 'role', 'Unknown role');
    const r = await env.COLLAR.setRole({ userId, scope: id, role });
    return r.ok ? json({ ok: true }) : collarFail(r);
  },
  'DELETE /api/v1/households/:id/members/:userId': async (req, env, ctx, { id, userId }) => {
    const deny = need(ctx, id, 'owner');
    if (deny) return deny;
    if (userId === ctx.user.userId) return error(409, 'self', 'You can\'t remove yourself');
    const r = await env.COLLAR.removeRole({ userId, scope: id });
    return r.ok ? json({ ok: true }) : collarFail(r);
  },

  // API tokens for Home Assistant and scripts (Mealie-compatible API at /api/...).
  'GET /api/v1/tokens': async (req, env, ctx) => {
    const r = await env.DB.prepare('SELECT id, household, name, created_at, used_at FROM tokens WHERE email = ? ORDER BY created_at').bind(ctx.user.email).all();
    return json({ tokens: r.results });
  },
  'POST /api/v1/tokens': async (req, env, ctx) => {
    if (ctx.device) return error(403, 'web_only', 'Make API tokens on the website');
    const b = await body(req);
    const household = clean(b.household, 80);
    const deny = need(ctx, household, 'cook');
    if (deny) return deny;
    const n = await env.DB.prepare('SELECT COUNT(*) AS n FROM tokens WHERE email = ?').bind(ctx.user.email).first();
    if (n.n >= MAX_TOKENS) return error(409, 'too_many', `You can have up to ${MAX_TOKENS} tokens. Remove one first.`);
    const secret = token('chk_', 40);
    const id = newId();
    await env.DB.prepare('INSERT INTO tokens (id, hash, email, household, name, created_at) VALUES (?, ?, ?, ?, ?, ?)').bind(id, await sha256(secret), ctx.user.email, household, clean(b.name, 60) || 'Home Assistant', Date.now()).run();
    return json({ id, token: secret }, { status: 201 });
  },
  'DELETE /api/v1/tokens/:id': async (req, env, ctx, { id }) => {
    const r = await env.DB.prepare('DELETE FROM tokens WHERE id = ? AND email = ?').bind(id, ctx.user.email).run();
    return r.meta.changes ? json({ ok: true }) : error(404, 'not_found', 'No such token');
  },

  // Phones (iPhone app): Collar device tokens shown once as a QR code.
  'GET /api/v1/devices': async (req, env, ctx) => {
    const r = await env.COLLAR.listDevices(ctx.user.userId);
    if (!r.ok) return collarFail(r);
    return json({ devices: r.devices.map((d) => ({ id: d.id, name: d.label || 'Phone', createdAt: d.createdAt, usedAt: d.usedAt || null })) });
  },
  'POST /api/v1/devices': async (req, env, ctx) => {
    if (ctx.device) return error(403, 'web_only', 'Link new devices from the website');
    const name = clean((await body(req)).name, 60) || 'iPhone';
    const list = await env.COLLAR.listDevices(ctx.user.userId);
    if (list.ok && list.devices.length >= MAX_DEVICES) return error(409, 'too_many_devices', `You can link up to ${MAX_DEVICES} devices. Remove one first.`);
    const r = await env.COLLAR.issueDeviceToken({ userId: ctx.user.userId, label: name });
    if (!r.ok) return collarFail(r);
    const server = new URL(req.url).origin;
    return json({ device: { id: r.device.id, name }, token: r.device.token, pair: `chow://pair?server=${encodeURIComponent(server)}&token=${encodeURIComponent(r.device.token)}&name=${encodeURIComponent(name)}` }, { status: 201 });
  },
  'DELETE /api/v1/devices/:id': async (req, env, ctx, { id }) => {
    const r = await env.COLLAR.revokeDevice({ id, userId: ctx.user.userId });
    return r.ok ? json({ ok: true }) : collarFail(r);
  },

  // Webhooks: each day at a set time, POST that day's meal plan as JSON to a URL.
  'GET /api/v1/webhooks': async (req, env, ctx, p, url) => {
    const household = clean(url.searchParams.get('household'), 80);
    const deny = need(ctx, household, 'owner');
    if (deny) return deny;
    const r = await env.DB.prepare('SELECT * FROM webhooks WHERE household = ? ORDER BY created_at').bind(household).all();
    return json({ webhooks: r.results });
  },
  'POST /api/v1/webhooks': async (req, env, ctx) => {
    const b = await body(req);
    const household = clean(b.household, 80);
    const deny = need(ctx, household, 'owner');
    if (deny) return deny;
    if (!/^https:\/\//i.test(String(b.url || ''))) return error(400, 'url', 'Webhooks need an https:// address');
    const id = newId();
    await env.DB.prepare('INSERT INTO webhooks (id, household, name, url, time, enabled, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .bind(id, household, clean(b.name, 60) || 'Webhook', clean(b.url, 1000), /^\d{2}:\d{2}$/.test(b.time) ? b.time : '08:00', b.enabled === false ? 0 : 1, Date.now()).run();
    await reschedule(env);
    return json({ id }, { status: 201 });
  },
  'PUT /api/v1/webhooks/:id': async (req, env, ctx, { id }) => {
    const w = await env.DB.prepare('SELECT * FROM webhooks WHERE id = ?').bind(id).first();
    if (!w) return error(404, 'not_found', 'No such webhook');
    const deny = need(ctx, w.household, 'owner');
    if (deny) return deny;
    const b = await body(req);
    if (b.url !== undefined && !/^https:\/\//i.test(String(b.url))) return error(400, 'url', 'Webhooks need an https:// address');
    await env.DB.prepare('UPDATE webhooks SET name = ?, url = ?, time = ?, enabled = ? WHERE id = ?')
      .bind(b.name !== undefined ? clean(b.name, 60) : w.name, b.url !== undefined ? clean(b.url, 1000) : w.url, /^\d{2}:\d{2}$/.test(b.time) ? b.time : w.time, b.enabled !== undefined ? (b.enabled ? 1 : 0) : w.enabled, id).run();
    await reschedule(env);
    return json({ ok: true });
  },
  'DELETE /api/v1/webhooks/:id': async (req, env, ctx, { id }) => {
    const w = await env.DB.prepare('SELECT household FROM webhooks WHERE id = ?').bind(id).first();
    if (!w) return error(404, 'not_found', 'No such webhook');
    const deny = need(ctx, w.household, 'owner');
    if (deny) return deny;
    await env.DB.prepare('DELETE FROM webhooks WHERE id = ?').bind(id).run();
    await reschedule(env);
    return json({ ok: true });
  },
  'POST /api/v1/webhooks/:id/test': async (req, env, ctx, { id }) => {
    const w = await env.DB.prepare('SELECT * FROM webhooks WHERE id = ?').bind(id).first();
    if (!w) return error(404, 'not_found', 'No such webhook');
    const deny = need(ctx, w.household, 'owner');
    if (deny) return deny;
    const status = await sendWebhook(env, w);
    return json({ status });
  },
};

// ---------- Webhook sending ----------

export async function webhookPayload(env, household, day) {
  const rows = (await env.DB.prepare('SELECT p.*, r.slug, r.name AS recipe_name, r.summary FROM plans p LEFT JOIN recipes r ON r.id = p.recipe WHERE p.household = ? AND p.day = ? ORDER BY p.position').bind(household, day).all()).results;
  return {
    date: day, household,
    meals: rows.map((p) => {
      const s = parseJSON(p.summary, {});
      return { id: p.id, type: p.type, title: p.title || p.recipe_name || '', text: p.text, recipe: p.recipe ? { id: p.recipe, slug: p.slug, name: p.recipe_name, totalMin: s.totalMin || null, servings: s.servings || null } : null };
    }),
  };
}

export async function sendWebhook(env, w, now = Date.now()) {
  const h = (await households(env)).find((x) => x.id === w.household);
  const day = localDay(tz(h), now);
  try {
    const res = await fetch(w.url, { method: 'POST', headers: { 'content-type': 'application/json', 'user-agent': 'Satchel webhook' }, body: JSON.stringify(await webhookPayload(env, w.household, day)) });
    return res.status;
  } catch { return 0; }
}

// The next time any webhook is due (ms), for the Durable Object alarm.
export async function nextDue(env, now = Date.now()) {
  const hooks = (await env.DB.prepare('SELECT * FROM webhooks WHERE enabled = 1').all()).results;
  const hh = await households(env);
  let best = null;
  for (const w of hooks) {
    const t = dueAt(w, tz(hh.find((x) => x.id === w.household)), now);
    if (best == null || t < best) best = t;
  }
  return best;
}

// When this webhook next fires: today at its time if not sent today and still ahead, else tomorrow.
export function dueAt(w, zone, now = Date.now()) {
  const [hh, mm] = w.time.split(':').map(Number);
  for (let add = 0; add < 3; add++) {
    const day = localDay(zone, now, add);
    if (w.last_sent === day) continue;
    const t = zonedTime(day, hh, mm, zone);
    if (t >= now) return t;
    if (add === 0 && now - t < 2 * 3600e3) return now; // missed by a little (clock woke late): send now
  }
  return now + 86400e3;
}

// The UTC time for a local day/hour/minute in a time zone.
function zonedTime(day, hh, mm, zone) {
  const guess = Date.parse(`${day}T${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}:00Z`);
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(new Date(guess));
  const get = (t) => Number(parts.find((p) => p.type === t).value);
  const asLocal = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'));
  return guess - (asLocal - guess);
}

export async function reschedule(env) {
  if (!env.CLOCK) return;
  try { await env.CLOCK.get(env.CLOCK.idFromName('clock')).schedule(); } catch (e) { console.warn('clock', e && e.message); }
}

// Send every webhook due now and mark it sent for today.
export async function runDue(env, now = Date.now()) {
  const hooks = (await env.DB.prepare('SELECT * FROM webhooks WHERE enabled = 1').all()).results;
  const hh = await households(env);
  let sent = 0;
  for (const w of hooks) {
    const zone = tz(hh.find((x) => x.id === w.household));
    const day = localDay(zone, now);
    if (w.last_sent === day) continue;
    const [h, m] = w.time.split(':').map(Number);
    const t = zonedTime(day, h, m, zone);
    if (t > now + 30e3 || now - t > 2 * 3600e3) continue;
    await sendWebhook(env, w, now);
    await env.DB.prepare('UPDATE webhooks SET last_sent = ? WHERE id = ?').bind(day, w.id).run();
    sent++;
  }
  return sent;
}

export { CollarUnavailable };
