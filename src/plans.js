// Meal planner: entries per household and day, rules for "pick something for me", and a
// recipe picker the Mealie-compatible API also uses.

import { json, error } from './lib/http.js';
import { newId, parseJSON } from './db.js';
import { body, clean, text, int, need, pickHousehold, DAY_RE } from './util.js';
import { cleanQuery } from './library.js';

export const MEAL_TYPES = ['breakfast', 'lunch', 'dinner', 'side', 'snack', 'drink', 'dessert'];
export const DAYS = ['any', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];

export function outPlan(p) {
  return { id: p.id, num: p.num, household: p.household, day: p.day, type: p.type, recipe: p.recipe, title: p.title, text: p.text, position: p.position, createdBy: p.created_by, updatedAt: p.updated_at };
}

export async function plansBetween(env, household, from, to) {
  const r = await env.DB.prepare('SELECT * FROM plans WHERE household = ? AND day >= ? AND day <= ? ORDER BY day, position LIMIT 2000').bind(household, from, to).all();
  return r.results.map(outPlan);
}

async function nextNum(env) {
  const r = await env.DB.prepare(`INSERT INTO meta (key, value) VALUES ('plan_num', '1') ON CONFLICT(key) DO UPDATE SET value = CAST(value AS INTEGER) + 1 RETURNING value`).first();
  return Number(r.value);
}

export async function addPlan(env, household, email, b) {
  if (!DAY_RE.test(String(b.day || ''))) return { fail: error(400, 'day', 'Pick a day (YYYY-MM-DD)') };
  const type = MEAL_TYPES.includes(b.type) ? b.type : 'dinner';
  const recipe = clean(b.recipe, 80) || null;
  if (recipe && !(await env.DB.prepare('SELECT id FROM recipes WHERE id = ?').bind(recipe).first())) return { fail: error(404, 'no_recipe', 'No such recipe') };
  const title = clean(b.title, 200);
  if (!recipe && !title) return { fail: error(400, 'title', 'Pick a recipe or write a note') };
  const t = Date.now();
  const p = { id: newId(), num: await nextNum(env), household, day: b.day, type, recipe, title, text: text(b.text, 2000), position: int(b.position) || 0, created_by: email, created_at: t, updated_at: t };
  await env.DB.prepare('INSERT INTO plans (id, num, household, day, type, recipe, title, text, position, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(p.id, p.num, p.household, p.day, p.type, p.recipe, p.title, p.text, p.position, p.created_by, p.created_at, p.updated_at).run();
  return { plan: outPlan(p) };
}

export async function editPlan(env, p, b) {
  const day = b.day !== undefined ? b.day : p.day;
  if (!DAY_RE.test(String(day))) return error(400, 'day', 'Pick a day (YYYY-MM-DD)');
  const type = b.type !== undefined ? (MEAL_TYPES.includes(b.type) ? b.type : p.type) : p.type;
  const recipe = b.recipe !== undefined ? clean(b.recipe, 80) || null : p.recipe;
  await env.DB.prepare('UPDATE plans SET day = ?, type = ?, recipe = ?, title = ?, text = ?, position = ?, updated_at = ? WHERE id = ?')
    .bind(day, type, recipe, b.title !== undefined ? clean(b.title, 200) : p.title, b.text !== undefined ? text(b.text, 2000) : p.text, b.position !== undefined ? int(b.position) || 0 : p.position, Date.now(), p.id).run();
  return null;
}

// Does a recipe summary match a saved query (cookbooks, meal rules)?
export function matches(sum, q, extra = {}) {
  if (!q) return true;
  const all = !!q.all;
  for (const k of ['categories', 'tags', 'tools', 'foods']) {
    const want = q[k] || [];
    if (!want.length) continue;
    const have = new Set(sum[k] || []);
    const ok = all ? want.every((x) => have.has(x)) : want.some((x) => have.has(x));
    if (!ok) return false;
  }
  if (q.households && q.households.length && !q.households.includes(sum.household)) return false;
  if (q.minRating && !((extra.rating != null ? extra.rating : sum.rating) >= q.minRating)) return false;
  if (q.search) {
    const s = q.search.toLowerCase();
    if (!`${sum.name} ${sum.description || ''} ${sum.text || ''}`.toLowerCase().includes(s)) return false;
  }
  return true;
}

const weekday = (day) => DAYS[((new Date(`${day}T12:00:00Z`).getUTCDay() + 6) % 7) + 1];

// Pick a recipe for a day and meal type, following the household's rules. Avoids recipes
// already planned in the 14 days around. -> recipe id or null.
export async function pickRandom(env, household, day, type) {
  const rules = (await env.DB.prepare('SELECT * FROM plan_rules WHERE household = ?').bind(household).all()).results;
  const wd = weekday(day);
  const fit = rules.filter((r) => (r.day === 'any' || r.day === wd) && (r.type === 'any' || r.type === type));
  const best = fit.sort((a, b) => (b.day !== 'any') + (b.type !== 'any') - ((a.day !== 'any') + (a.type !== 'any')))[0];
  const q = best ? parseJSON(best.query, {}) : {};
  const rows = (await env.DB.prepare('SELECT id, household, name, rating, summary FROM recipes').all()).results;
  const near = new Set((await env.DB.prepare('SELECT recipe FROM plans WHERE household = ? AND day >= ? AND day <= ? AND recipe IS NOT NULL').bind(household, shift(day, -7), shift(day, 7)).all()).results.map((r) => r.recipe));
  const pool = rows.filter((r) => matches({ ...parseJSON(r.summary, {}), household: r.household, name: r.name, rating: r.rating }, q));
  const fresh = pool.filter((r) => !near.has(r.id));
  const from = fresh.length ? fresh : pool;
  if (!from.length) return null;
  return from[Math.floor(Math.random() * from.length)].id;
}

export function shift(day, n) {
  const d = new Date(`${day}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export const planRoutes = {
  'GET /api/v1/plans': async (req, env, ctx, p, url) => {
    const household = await pickHousehold(env, ctx, url.searchParams.get('household'));
    if (!household) return error(404, 'no_household', 'No such household');
    const from = url.searchParams.get('from');
    const to = url.searchParams.get('to');
    if (!DAY_RE.test(from || '') || !DAY_RE.test(to || '')) return error(400, 'range', 'Give from and to as YYYY-MM-DD');
    return json({ household, plans: await plansBetween(env, household, from, to) });
  },
  'POST /api/v1/plans': async (req, env, ctx) => {
    const b = await body(req);
    const household = await pickHousehold(env, ctx, b.household, 'cook');
    if (!household) return error(403, 'not_allowed', 'You need to be a cook to plan meals');
    if (b.random) {
      const type = MEAL_TYPES.includes(b.type) ? b.type : 'dinner';
      const recipe = await pickRandom(env, household, b.day, type);
      if (!recipe) return error(404, 'no_match', 'No recipes match the rules for that day');
      b.recipe = recipe;
    }
    const r = await addPlan(env, household, ctx.user.email, b);
    return r.fail || json(r, { status: 201 });
  },
  'PUT /api/v1/plans/:id': async (req, env, ctx, { id }) => {
    const p = await env.DB.prepare('SELECT * FROM plans WHERE id = ?').bind(id).first();
    if (!p) return error(404, 'not_found', 'No such meal');
    const deny = need(ctx, p.household, 'cook');
    if (deny) return deny;
    return (await editPlan(env, p, await body(req))) || json({ ok: true });
  },
  'DELETE /api/v1/plans/:id': async (req, env, ctx, { id }) => {
    const p = await env.DB.prepare('SELECT household FROM plans WHERE id = ?').bind(id).first();
    if (!p) return error(404, 'not_found', 'No such meal');
    const deny = need(ctx, p.household, 'cook');
    if (deny) return deny;
    await env.DB.prepare('DELETE FROM plans WHERE id = ?').bind(id).run();
    return json({ ok: true });
  },

  'GET /api/v1/rules': async (req, env, ctx, p, url) => {
    const household = await pickHousehold(env, ctx, url.searchParams.get('household'));
    if (!household) return error(404, 'no_household', 'No such household');
    const r = await env.DB.prepare('SELECT * FROM plan_rules WHERE household = ? ORDER BY created_at').bind(household).all();
    return json({ rules: r.results.map((x) => ({ ...x, query: parseJSON(x.query, {}) })) });
  },
  'POST /api/v1/rules': async (req, env, ctx) => {
    const b = await body(req);
    const household = await pickHousehold(env, ctx, b.household, 'editor');
    if (!household) return error(403, 'not_allowed', 'You need to be an editor to change meal rules');
    const id = newId();
    await env.DB.prepare('INSERT INTO plan_rules (id, household, day, type, query, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .bind(id, household, DAYS.includes(b.day) ? b.day : 'any', b.type === 'any' || MEAL_TYPES.includes(b.type) ? b.type : 'any', JSON.stringify(cleanQuery(b.query)), Date.now()).run();
    return json({ id }, { status: 201 });
  },
  'PUT /api/v1/rules/:id': async (req, env, ctx, { id }) => {
    const r = await env.DB.prepare('SELECT * FROM plan_rules WHERE id = ?').bind(id).first();
    if (!r) return error(404, 'not_found', 'No such rule');
    const deny = need(ctx, r.household, 'editor');
    if (deny) return deny;
    const b = await body(req);
    await env.DB.prepare('UPDATE plan_rules SET day = ?, type = ?, query = ? WHERE id = ?')
      .bind(DAYS.includes(b.day) ? b.day : r.day, b.type === 'any' || MEAL_TYPES.includes(b.type) ? b.type : r.type, b.query ? JSON.stringify(cleanQuery(b.query)) : r.query, id).run();
    return json({ ok: true });
  },
  'DELETE /api/v1/rules/:id': async (req, env, ctx, { id }) => {
    const r = await env.DB.prepare('SELECT household FROM plan_rules WHERE id = ?').bind(id).first();
    if (!r) return error(404, 'not_found', 'No such rule');
    const deny = need(ctx, r.household, 'editor');
    if (deny) return deny;
    await env.DB.prepare('DELETE FROM plan_rules WHERE id = ?').bind(id).run();
    return json({ ok: true });
  },
};
