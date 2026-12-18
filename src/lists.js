// Shopping lists. Each list belongs to a household; items have an amount, unit, food, note
// and label (aisle). Adding a recipe merges its ingredients into unticked items with the same
// food and unit. lists.rev goes up on every change, so an open list polls one row.

import { awayDays } from './away.js';
import { json, error } from './lib/http.js';
import { newId, parseJSON } from './db.js';
import { body, clean, num, need, pickHousehold } from './util.js';
import { scaled, showIngredient, mergeItems } from '../public/assets/ingredients.js';
import { libMaps } from './compat.js';

export function outItem(i) {
  return { id: i.id, list: i.list, position: i.position, checked: !!i.checked, quantity: i.quantity, unit: i.unit, food: i.food, note: i.note, label: i.label, refs: parseJSON(i.refs, []), updatedAt: i.updated_at, checkedAt: i.checked_at };
}
export function outList(l) {
  return { id: l.id, household: l.household, name: l.name, labelOrder: parseJSON(l.label_order, []), recipes: parseJSON(l.recipes, []), position: l.position, rev: l.rev, updatedAt: l.updated_at };
}

export async function bump(env, list) {
  await env.DB.prepare('UPDATE lists SET rev = rev + 1, updated_at = ? WHERE id = ?').bind(Date.now(), list).run();
}

export async function listFor(env, ctx, id, min) {
  const l = await env.DB.prepare('SELECT * FROM lists WHERE id = ?').bind(id).first();
  if (!l) return { fail: error(404, 'not_found', 'No such list') };
  const deny = need(ctx, l.household, min);
  return deny ? { fail: deny } : { list: l };
}

export async function addWords(env, items, list) {
  const maps = await libMaps(env, items.map((i) => i.unit), items.map((i) => i.food));
  const labels = new Map((await env.DB.prepare('SELECT id, name, color FROM labels').all()).results.map((l) => [l.id, l]));
  const order = (list.labelOrder || []).map((id) => (labels.get(id) || {}).name).filter(Boolean);
  for (const i of items) {
    const food = i.food && maps.foods.get(i.food);
    const label = labels.get(i.label || (food && food.label) || '');
    i.text = showIngredient({ quantity: i.quantity, unit: i.unit, food: i.food, note: i.note }, { units: maps.units, foods: maps.foods }).text || i.note || '';
    i.aisle = label ? label.name : null;
    i.aisleColor = label ? label.color : null;
  }
  return order;
}

export async function itemsOf(env, list) {
  return (await env.DB.prepare('SELECT * FROM items WHERE list = ? ORDER BY checked, position LIMIT 2000').bind(list).all()).results.map(outItem);
}

function cleanItem(b) {
  return {
    quantity: num(b.quantity),
    unit: clean(b.unit, 80) || null,
    food: clean(b.food, 80) || null,
    note: clean(b.note, 300),
    label: clean(b.label, 80) || null,
    checked: b.checked ? 1 : 0,
  };
}

export async function addItems(env, listId, items) {
  const t = Date.now();
  const last = await env.DB.prepare('SELECT MAX(position) AS p FROM items WHERE list = ?').bind(listId).first();
  let pos = (last && last.p) || 0;
  const out = [];
  const stmts = [];
  for (const raw of items.slice(0, 300)) {
    const it = cleanItem(raw);
    if (!it.food && !it.note) continue;
    if (!it.label && it.food) {
      const f = await env.DB.prepare('SELECT label FROM foods WHERE id = ?').bind(it.food).first();
      if (f && f.label) it.label = f.label;
    }
    const row = { id: clean(raw.id, 60) || newId(), list: listId, position: ++pos, ...it, refs: JSON.stringify(Array.isArray(raw.refs) ? raw.refs.slice(0, 20) : []), updated_at: t, checked_at: it.checked ? t : null };
    stmts.push(env.DB.prepare('INSERT INTO items (id, list, position, checked, quantity, unit, food, note, label, refs, updated_at, checked_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING')
      .bind(row.id, row.list, row.position, row.checked, row.quantity, row.unit, row.food, row.note, row.label, row.refs, row.updated_at, row.checked_at));
    out.push(outItem(row));
  }
  if (stmts.length) await env.DB.batch(stmts);
  await bump(env, listId);
  return out;
}

export async function editItem(env, item, b) {
  const t = Date.now();
  const cur = outItem(item);
  const next = { ...cur };
  for (const k of ['quantity', 'unit', 'food', 'note', 'label']) if (b[k] !== undefined) next[k] = cleanItem({ ...cur, [k]: b[k] })[k];
  if (b.checked !== undefined) next.checked = !!b.checked;
  if (b.position !== undefined && num(b.position) != null) next.position = num(b.position);
  await env.DB.prepare('UPDATE items SET quantity = ?, unit = ?, food = ?, note = ?, label = ?, checked = ?, position = ?, updated_at = ?, checked_at = ? WHERE id = ?')
    .bind(next.quantity, next.unit, next.food, next.note, next.label, next.checked ? 1 : 0, next.position, t, next.checked ? (cur.checked ? item.checked_at : t) : null, item.id).run();
  await bump(env, item.list);
  return { ...next, updatedAt: t };
}

// Ingredients of a recipe, scaled, as list items. Sub-recipes are followed one level.
export async function recipeItems(env, recipeId, scale = 1, depth = 0) {
  const row = await env.DB.prepare('SELECT id, name, data FROM recipes WHERE id = ?').bind(recipeId).first();
  if (!row) return null;
  const d = parseJSON(row.data, {});
  const out = [];
  for (const ing of d.ingredients || []) {
    if (ing.recipe && depth < 2) {
      const sub = await recipeItems(env, ing.recipe, scale * (ing.quantity || 1), depth + 1);
      if (sub) out.push(...sub.items);
      continue;
    }
    if (!ing.food && !ing.foodText && !ing.original && !ing.note) continue;
    const s = scaled(ing, scale);
    const note = ing.food ? ing.note : showIngredient({ ...s, quantity: null, quantityMax: null }).text || ing.original;
    out.push({ quantity: ing.disableAmount ? null : s.quantity, unit: ing.unit, food: ing.food, note: note || '', refs: [{ recipe: row.id, name: row.name, scale }] });
  }
  return { name: row.name, items: out };
}

// Merge new items into the list's unticked ones (same food and unit), add the rest.
export async function mergeInto(env, listId, items) {
  const existing = (await itemsOf(env, listId)).filter((i) => !i.checked);
  const byKey = new Map(existing.map((i) => [i.food ? `f:${i.food}|${i.unit || ''}` : `t:${(i.note || '').toLowerCase()}|${i.unit || ''}`, i]));
  const fresh = [];
  const stmts = [];
  for (const it of mergeItems(items)) {
    const key = it.food ? `f:${it.food}|${it.unit || ''}` : `t:${(it.note || '').toLowerCase()}|${it.unit || ''}`;
    const cur = byKey.get(key);
    if (cur && (cur.quantity != null || it.quantity == null) && (it.food || !it.unit || cur.unit === it.unit)) {
      const q = it.quantity != null ? (cur.quantity || 0) + it.quantity : cur.quantity;
      const refs = [...cur.refs, ...(it.refs || [])].slice(-20);
      stmts.push(env.DB.prepare('UPDATE items SET quantity = ?, refs = ?, updated_at = ? WHERE id = ?').bind(q, JSON.stringify(refs), Date.now(), cur.id));
      cur.quantity = q; cur.refs = refs;
    } else fresh.push(it);
  }
  if (stmts.length) await env.DB.batch(stmts);
  if (fresh.length) await addItems(env, listId, fresh);
  else await bump(env, listId);
}

async function setListRecipes(env, list, fn) {
  const recipes = fn(parseJSON(list.recipes, []));
  await env.DB.prepare('UPDATE lists SET recipes = ? WHERE id = ?').bind(JSON.stringify(recipes.slice(-100)), list.id).run();
}

export async function addRecipeToList(env, list, recipeId, scale = 1) {
  const r = await recipeItems(env, recipeId, scale);
  if (!r) return false;
  await mergeInto(env, list.id, r.items);
  await setListRecipes(env, list, (rs) => {
    const cur = rs.find((x) => x.recipe === recipeId);
    if (cur) { cur.scale = (cur.scale || 1) + scale; return rs; }
    return [...rs, { recipe: recipeId, name: r.name, scale }];
  });
  return true;
}

// Take a recipe back off: lower merged amounts, drop items that only came from it.
export async function removeRecipeFromList(env, list, recipeId) {
  const items = await itemsOf(env, list.id);
  const stmts = [];
  for (const i of items) {
    const mine = i.refs.filter((r) => r.recipe === recipeId);
    if (!mine.length) continue;
    const rest = i.refs.filter((r) => r.recipe !== recipeId);
    if (!rest.length) { stmts.push(env.DB.prepare('DELETE FROM items WHERE id = ?').bind(i.id)); continue; }
    const r = await recipeItems(env, recipeId, mine.reduce((a, b) => a + (b.scale || 1), 0));
    const match = r && mergeItems(r.items).find((x) => x.food === i.food && (x.unit || null) === (i.unit || null));
    const q = i.quantity != null && match && match.quantity != null ? Math.max(0, i.quantity - match.quantity) || null : i.quantity;
    stmts.push(env.DB.prepare('UPDATE items SET quantity = ?, refs = ?, updated_at = ? WHERE id = ?').bind(q, JSON.stringify(rest), Date.now(), i.id));
  }
  if (stmts.length) await env.DB.batch(stmts);
  await setListRecipes(env, list, (rs) => rs.filter((x) => x.recipe !== recipeId));
  await bump(env, list.id);
}

export async function createList(env, household, name) {
  const t = Date.now();
  const l = { id: newId(), household, name: clean(name, 120) || 'Shopping list', label_order: '[]', recipes: '[]', position: 0, rev: 1, created_at: t, updated_at: t };
  await env.DB.prepare('INSERT INTO lists (id, household, name, label_order, recipes, position, rev, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(l.id, l.household, l.name, l.label_order, l.recipes, l.position, l.rev, l.created_at, l.updated_at).run();
  return l;
}

export const listRoutes = {
  'GET /api/v1/lists': async (req, env, ctx, p, url) => {
    const household = await pickHousehold(env, ctx, url.searchParams.get('household'));
    if (!household) return error(404, 'no_household', 'No such household');
    const r = await env.DB.prepare('SELECT l.*, (SELECT COUNT(*) FROM items i WHERE i.list = l.id AND i.checked = 0) AS open FROM lists l WHERE l.household = ? ORDER BY l.position, l.created_at').bind(household).all();
    return json({ household, lists: r.results.map((l) => ({ ...outList(l), open: l.open })) });
  },
  'POST /api/v1/lists': async (req, env, ctx) => {
    const b = await body(req);
    const household = await pickHousehold(env, ctx, b.household, 'cook');
    if (!household) return error(403, 'not_allowed', 'You need to be a cook to make lists');
    return json({ list: outList(await createList(env, household, b.name)) }, { status: 201 });
  },
  'GET /api/v1/lists/:id': async (req, env, ctx, { id }, url) => {
    const { list, fail } = await listFor(env, ctx, id, 'viewer');
    if (fail) return fail;
    const items = await itemsOf(env, id);
    // ?words=1: each item also says itself in words, with its aisle name (the iPhone's native list).
    const out = outList(list);
    if (url && url.searchParams.get('words')) out.aisles = await addWords(env, items, out);
    return json({ list: out, items });
  },
  // Cheap check for changes: one row.
  'GET /api/v1/lists/:id/rev': async (req, env, ctx, { id }) => {
    const l = await env.DB.prepare('SELECT household, rev FROM lists WHERE id = ?').bind(id).first();
    if (!l || need(ctx, l.household, 'viewer')) return error(404, 'not_found', 'No such list');
    return json({ rev: l.rev });
  },
  'PUT /api/v1/lists/:id': async (req, env, ctx, { id }) => {
    const { list, fail } = await listFor(env, ctx, id, 'cook');
    if (fail) return fail;
    const b = await body(req);
    await env.DB.prepare('UPDATE lists SET name = ?, label_order = ?, position = ?, rev = rev + 1, updated_at = ? WHERE id = ?')
      .bind(b.name !== undefined ? clean(b.name, 120) || list.name : list.name, Array.isArray(b.labelOrder) ? JSON.stringify(b.labelOrder.map((x) => clean(x, 80)).slice(0, 100)) : list.label_order,
        b.position !== undefined ? Number(b.position) || 0 : list.position, Date.now(), id).run();
    return json({ ok: true });
  },
  'DELETE /api/v1/lists/:id': async (req, env, ctx, { id }) => {
    const { fail } = await listFor(env, ctx, id, 'cook');
    if (fail) return fail;
    await env.DB.batch([env.DB.prepare('DELETE FROM items WHERE list = ?').bind(id), env.DB.prepare('DELETE FROM lists WHERE id = ?').bind(id)]);
    return json({ ok: true });
  },
  'POST /api/v1/lists/:id/items': async (req, env, ctx, { id }) => {
    const { fail } = await listFor(env, ctx, id, 'cook');
    if (fail) return fail;
    const b = await body(req);
    const items = Array.isArray(b.items) ? b.items : [b];
    if (b.merge) { await mergeInto(env, id, items.map((i) => ({ ...cleanItem(i), refs: i.refs || [] }))); return json({ items: await itemsOf(env, id) }); }
    return json({ items: await addItems(env, id, items) }, { status: 201 });
  },
  'PUT /api/v1/items/:id': async (req, env, ctx, { id }) => {
    const item = await env.DB.prepare('SELECT i.*, l.household FROM items i JOIN lists l ON l.id = i.list WHERE i.id = ?').bind(id).first();
    if (!item) return error(404, 'not_found', 'No such item');
    const deny = need(ctx, item.household, 'cook');
    if (deny) return deny;
    return json({ item: await editItem(env, item, await body(req)) });
  },
  'DELETE /api/v1/items/:id': async (req, env, ctx, { id }) => {
    const item = await env.DB.prepare('SELECT i.list, l.household FROM items i JOIN lists l ON l.id = i.list WHERE i.id = ?').bind(id).first();
    if (!item) return json({ ok: true }); // already gone (offline replays)
    const deny = need(ctx, item.household, 'cook');
    if (deny) return deny;
    await env.DB.prepare('DELETE FROM items WHERE id = ?').bind(id).run();
    await bump(env, item.list);
    return json({ ok: true });
  },
  // Several changes at once (offline queue, reorder): [{ op: 'put'|'delete'|'add', id, ... }]
  'POST /api/v1/lists/:id/batch': async (req, env, ctx, { id }) => {
    const { fail } = await listFor(env, ctx, id, 'cook');
    if (fail) return fail;
    const ops = (await body(req)).ops;
    if (!Array.isArray(ops)) return error(400, 'ops', 'Send ops');
    const adds = [];
    for (const op of ops.slice(0, 300)) {
      if (op.op === 'add') { adds.push(op.item || {}); continue; }
      const item = await env.DB.prepare('SELECT * FROM items WHERE id = ? AND list = ?').bind(op.id, id).first();
      if (!item) continue;
      if (op.op === 'delete') await env.DB.prepare('DELETE FROM items WHERE id = ?').bind(op.id).run();
      else if (op.op === 'put' && !(op.at && item.updated_at > op.at)) await editItem(env, item, op.item || {});
    }
    if (adds.length) await addItems(env, id, adds);
    await bump(env, id);
    return json({ items: await itemsOf(env, id), rev: (await env.DB.prepare('SELECT rev FROM lists WHERE id = ?').bind(id).first()).rev });
  },
  'POST /api/v1/lists/:id/recipes': async (req, env, ctx, { id }) => {
    const { list, fail } = await listFor(env, ctx, id, 'cook');
    if (fail) return fail;
    const b = await body(req);
    const scale = num(b.scale) > 0 ? num(b.scale) : 1;
    if (!(await addRecipeToList(env, list, clean(b.recipe, 80), scale))) return error(404, 'no_recipe', 'No such recipe');
    return json({ items: await itemsOf(env, id) });
  },
  'DELETE /api/v1/lists/:id/recipes/:recipe': async (req, env, ctx, { id, recipe }) => {
    const { list, fail } = await listFor(env, ctx, id, 'cook');
    if (fail) return fail;
    await removeRecipeFromList(env, list, recipe);
    return json({ items: await itemsOf(env, id) });
  },
  // Everything on the meal plan between two days.
  'POST /api/v1/lists/:id/plan': async (req, env, ctx, { id }) => {
    const { list, fail } = await listFor(env, ctx, id, 'cook');
    if (fail) return fail;
    const b = await body(req);
    const from = String(b.from || ''), to = String(b.to || '');
    const all = (await env.DB.prepare('SELECT recipe, day FROM plans WHERE household = ? AND day >= ? AND day <= ? AND recipe IS NOT NULL').bind(list.household, from, to).all()).results;
    // Meals on days you're away on a trip are left off (they stay in the plan).
    const away = await awayDays(env, list.household, from, to);
    const plans = all.filter((p) => !away.has(p.day));
    for (const p of plans) await addRecipeToList(env, list, p.recipe, 1);
    return json({ added: plans.length, away: all.length - plans.length, items: await itemsOf(env, id) });
  },
  'POST /api/v1/lists/:id/clear': async (req, env, ctx, { id }) => {
    const { fail } = await listFor(env, ctx, id, 'cook');
    if (fail) return fail;
    const all = (await body(req)).all;
    await env.DB.prepare(`DELETE FROM items WHERE list = ?${all ? '' : ' AND checked = 1'}`).bind(id).run();
    if (all) await env.DB.prepare('UPDATE lists SET recipes = \'[]\' WHERE id = ?').bind(id).run();
    await bump(env, id);
    return json({ items: await itemsOf(env, id) });
  },
};
