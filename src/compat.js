// A Mealie-compatible API (the parts Home Assistant's Mealie integration and the aiomealie
// library use), so Home Assistant keeps working after the move: meal plan calendar, shopping
// lists as to-do lists, recipe lookups, statistics. Paths match Mealie's (/api/app/about,
// /api/households/..., /api/recipes/...). Sign-in is "Authorization: Bearer chk_..." (an API
// token made in Satchel's Settings), so these paths need an Access Bypass.

import { router, json, error } from './lib/http.js';
import { parseJSON } from './db.js';
import { sha256, households, localDay, DAY_RE, clean, num } from './util.js';
import { loadUser, can } from './roles.js';
import { getRecipeRow, saveRecipe, outRecipe } from './library.js';
import { plansBetween, addPlan, editPlan, pickRandom, MEAL_TYPES } from './plans.js';
import { itemsOf, addItems, editItem, bump, createList, addRecipeToList, removeRecipeFromList } from './lists.js';
import { scrape } from './scrape.js';
import { parseIngredient, showIngredient, fmtMinutes } from '../public/assets/ingredients.js';
import { tz } from './households.js';
import { CollarUnavailable } from './lib/collar.js';

export const MEALIE_VERSION = 'v3.33.0';
const GROUP_ID = '00000000-0000-4000-8000-00000000c40e';
const PATHS = /^\/api\/(app\/about|users\/|groups\/self|households\/|recipes|organizers\/|foods|units|parser\/)/;
export const isCompatPath = (p) => PATHS.test(p) && !p.startsWith('/api/app/v1/');

const page = (items, url) => {
  const per = Number(url.searchParams.get('perPage') || url.searchParams.get('per_page') || 50);
  const p = Math.max(1, Number(url.searchParams.get('page') || 1));
  const size = per < 0 ? items.length || 1 : Math.max(1, Math.min(per, 1000));
  return { page: p, per_page: size, total: items.length, total_pages: Math.max(1, Math.ceil(items.length / size)), items: items.slice((p - 1) * size, p * size), next: null, previous: null };
};
async function body(req) { try { return await req.json(); } catch { return {}; } }

export async function libMaps(env, unitIds, foodIds, orgIds = []) {
  const pick = async (table, ids) => {
    const list = [...new Set(ids.filter(Boolean))];
    if (!list.length) return new Map();
    const rows = [];
    for (let i = 0; i < list.length; i += 90) rows.push(...(await env.DB.prepare(`SELECT * FROM ${table} WHERE id IN (${list.slice(i, i + 90).map(() => '?').join(',')})`).bind(...list.slice(i, i + 90)).all()).results);
    return new Map(rows.map((r) => [r.id, { ...r, aliases: parseJSON(r.aliases, []) }]));
  };
  return { units: await pick('units', unitIds), foods: await pick('foods', foodIds), orgs: await pick('orgs', orgIds) };
}

const mUnit = (u) => u && { id: u.id, name: u.name, pluralName: u.plural || null, description: u.description || '', abbreviation: u.abbrev || '', pluralAbbreviation: u.plural_abbrev || '', useAbbreviation: !!u.use_abbrev, fraction: !!u.fraction, aliases: (u.aliases || []).map((name) => ({ name })) };
const mFood = (f) => f && { id: f.id, name: f.name, pluralName: f.plural || null, description: f.description || '', aliases: (f.aliases || []).map((name) => ({ name })), labelId: f.label || null };
const mOrg = (o) => ({ id: o.id, name: o.name, slug: o.slug });
const iso = (min) => (min == null ? null : fmtMinutes(min));

function baseRecipe(r, maps, householdId) {
  const s = r.summary ? parseJSON(r.summary, {}) : r;
  const d = r.data ? parseJSON(r.data, {}) : r;
  const orgs = (k) => (d[k] || s[k] || []).map((id) => maps.orgs.get(id)).filter(Boolean).map(mOrg);
  return {
    id: r.id, userId: r.created_by || '', groupId: GROUP_ID, householdId: r.household || householdId, name: r.name, slug: r.slug,
    description: d.description || s.description || '', image: r.image ? r.id : null,
    recipeServings: d.servings || s.servings || 0, recipeYieldQuantity: 0, recipeYield: d.yieldText || '',
    totalTime: iso(d.totalMin != null ? d.totalMin : s.totalMin), prepTime: iso(d.prepMin), cookTime: iso(d.cookMin), performTime: iso(d.performMin),
    recipeCategory: orgs('categories'), tags: orgs('tags'), tools: orgs('tools'),
    rating: r.rating, orgURL: d.sourceUrl || null, dateAdded: d.dateAdded || null,
    dateUpdated: r.updated_at ? new Date(r.updated_at).toISOString() : null, createdAt: r.created_at ? new Date(r.created_at).toISOString() : null,
    lastMade: r.last_made || null,
  };
}

async function fullRecipe(env, row) {
  const d = parseJSON(row.data, {});
  const maps = await libMaps(env, d.ingredients.map((i) => i.unit), d.ingredients.map((i) => i.food), [...d.categories, ...d.tags, ...d.tools]);
  const lib = { units: maps.units, foods: maps.foods };
  return {
    ...baseRecipe(row, maps),
    recipeIngredient: d.ingredients.map((i) => ({
      quantity: i.quantity || 0, unit: mUnit(maps.units.get(i.unit)) || null, food: mFood(maps.foods.get(i.food)) || null, note: i.note || '',
      isFood: !!i.food, disableAmount: !!i.disableAmount, display: showIngredient(i, lib).text, title: i.title || null, originalText: i.original || null, referenceId: i.id,
    })),
    recipeInstructions: d.steps.map((s) => ({ id: s.id, title: s.title || '', summary: '', text: s.text, ingredientReferences: s.ingredients.map((referenceId) => ({ referenceId })) })),
    nutrition: d.nutrition || {},
    notes: d.notes || [],
    settings: { public: !!d.settings.public, showNutrition: !!d.settings.showNutrition, showAssets: !!d.settings.showAssets, landscapeView: !!d.settings.landscape, disableComments: !!d.settings.disableComments, locked: !!d.settings.locked },
    assets: [], extras: d.extras || {}, comments: [],
  };
}

async function mPlan(env, p, cache) {
  let recipe = null;
  if (p.recipe) {
    if (!cache.has(p.recipe)) cache.set(p.recipe, await env.DB.prepare('SELECT id, slug, name, summary, image, rating, household, created_by, updated_at, created_at, last_made FROM recipes WHERE id = ?').bind(p.recipe).first());
    const r = cache.get(p.recipe);
    if (r) recipe = baseRecipe(r, { orgs: new Map() });
  }
  return { id: p.num, date: p.day, entryType: p.type, title: p.title || '', text: p.text || '', recipeId: p.recipe, recipe, userId: p.createdBy || '', groupId: GROUP_ID, householdId: p.household };
}

async function mItems(env, items) {
  const maps = await libMaps(env, items.map((i) => i.unit), items.map((i) => i.food));
  const labels = new Map();
  for (const id of new Set(items.map((i) => i.label).filter(Boolean))) {
    const l = await env.DB.prepare('SELECT id, name, color FROM labels WHERE id = ?').bind(id).first();
    if (l) labels.set(id, l);
  }
  return items.map((i) => ({
    id: i.id, shoppingListId: i.list, checked: i.checked, position: Math.round(i.position), quantity: i.quantity || 0,
    note: i.food ? i.note : i.note, display: showIngredient({ quantity: i.quantity, unit: i.unit, food: i.food, note: i.note, foodText: i.food ? '' : i.note && '' }, { units: maps.units, foods: maps.foods }).text || i.note,
    isFood: !!i.food, disableAmount: i.quantity == null,
    unitId: i.unit, unit: mUnit(maps.units.get(i.unit)) || null, foodId: i.food, food: mFood(maps.foods.get(i.food)) || null,
    labelId: i.label, label: labels.get(i.label) || null, recipeReferences: (i.refs || []).map((r) => ({ recipeId: r.recipe, recipeQuantity: r.scale || 1 })),
  }));
}

const mList = (l) => ({ id: l.id, name: l.name, groupId: GROUP_ID, householdId: l.household, createdAt: new Date(l.created_at).toISOString(), updatedAt: new Date(l.updated_at).toISOString() });

async function recipeBy(env, key) { return getRecipeRow(env, key); }

const routes = router({
  'GET /api/app/about': () => json({ production: true, version: MEALIE_VERSION, demoStatus: false, allowSignup: false, defaultGroupSlug: 'chow', defaultHouseholdSlug: 'home', enableOidc: false, oidcRedirect: false, oidcProviderName: '', enableOpenai: false, enableOpenaiImageServices: false }),
  'GET /api/app/about/startup-info': () => json({ isFirstLogin: false, isDemo: false }),
  'GET /api/app/about/theme': () => json({ lightPrimary: '#3b6fd8', lightAccent: '#3b6fd8', lightSecondary: '#5b6b84', lightSuccess: '#1a7f37', lightInfo: '#3b6fd8', lightWarning: '#9a6700', lightError: '#cf222e', darkPrimary: '#6f9bf0', darkAccent: '#6f9bf0', darkSecondary: '#8a94a6', darkSuccess: '#3fb950', darkInfo: '#6f9bf0', darkWarning: '#d29922', darkError: '#f85149' }),
  'GET /api/users/self': (req, env, ctx) => json({ id: ctx.user.userId || ctx.user.email, username: ctx.user.email.split('@')[0], email: ctx.user.email, fullName: ctx.user.name || ctx.user.email.split('@')[0], admin: !!ctx.user.admin, group: 'Satchel', groupId: GROUP_ID, groupSlug: 'chow', household: ctx.hh.name, householdId: ctx.hh.id, householdSlug: ctx.hh.id }),
  'GET /api/groups/self': () => json({ id: GROUP_ID, name: 'Satchel', slug: 'chow', preferences: { id: GROUP_ID, groupId: GROUP_ID, privateGroup: true, showAnnouncements: false }, aiProviderSettings: { defaultProviderId: null, audioProviderId: null, imageProviderId: null, providers: [], aiEnabled: false, audioProviderEnabled: false, imageProviderEnabled: false } }),
  'GET /api/households/self': (req, env, ctx) => json({ id: ctx.hh.id, groupId: GROUP_ID, name: ctx.hh.name, slug: ctx.hh.id, group: 'Satchel', preferences: { id: ctx.hh.id, privateHousehold: true, showAnnouncements: false, lockRecipeEditsFromOtherHouseholds: true, firstDayOfWeek: ctx.hh.settings.firstDay ?? 1, recipePublic: false, recipeShowNutrition: true, recipeShowAssets: false, recipeLandscapeView: false, recipeDisableComments: false }, users: [], webhooks: [] }),
  'GET /api/households/statistics': async (req, env) => {
    const c = async (sql) => (await env.DB.prepare(sql).first()).n;
    return json({ totalRecipes: await c('SELECT COUNT(*) AS n FROM recipes'), totalUsers: await c('SELECT COUNT(*) AS n FROM users'), totalCategories: await c(`SELECT COUNT(*) AS n FROM orgs WHERE kind = 'category'`), totalTags: await c(`SELECT COUNT(*) AS n FROM orgs WHERE kind = 'tag'`), totalTools: await c(`SELECT COUNT(*) AS n FROM orgs WHERE kind = 'tool'`) });
  },

  'GET /api/recipes': async (req, env, ctx, p, url) => {
    const search = String(url.searchParams.get('search') || '').trim();
    const rows = (search
      ? await env.DB.prepare('SELECT id, slug, name, summary, image, rating, household, created_by, created_at, updated_at, last_made FROM recipes WHERE name LIKE ? OR summary LIKE ? ORDER BY name LIMIT 500').bind(`%${search}%`, `%${search}%`).all()
      : await env.DB.prepare('SELECT id, slug, name, summary, image, rating, household, created_by, created_at, updated_at, last_made FROM recipes ORDER BY updated_at DESC LIMIT 1000').all()).results;
    const orgIds = rows.flatMap((r) => { const s = parseJSON(r.summary, {}); return [...(s.categories || []), ...(s.tags || []), ...(s.tools || [])]; });
    const maps = await libMaps(env, [], [], orgIds);
    return json(page(rows.map((r) => baseRecipe(r, maps)), url));
  },
  'GET /api/recipes/:slug': async (req, env, ctx, { slug }) => {
    const row = await recipeBy(env, slug);
    return row ? json(await fullRecipe(env, row)) : error(404, 'not_found', 'Recipe not found');
  },
  'POST /api/recipes/create/url': async (req, env, ctx) => {
    if (!can(ctx.user, ctx.hh.id, 'editor')) return error(403, 'not_allowed', 'Editors only');
    const b = await body(req);
    const r = await scrape(env, b.url);
    if (r.fail) return r.fail;
    const d = r.draft;
    const units = (await env.DB.prepare('SELECT id, name, plural, abbrev, plural_abbrev, aliases FROM units').all()).results;
    const ingredients = d.ingredientLines.map((line) => { const x = parseIngredient(line, { units }); return { ...x, food: null }; });
    const saved = await saveRecipe(env, { ...d, ingredients, steps: d.steps, categoriesNames: d.categories, tagsNames: b.includeTags === false ? [] : d.tags }, { household: ctx.hh.id, email: ctx.user.email });
    return json(saved.slug, { status: 201 });
  },
  'POST /api/recipes': async (req, env, ctx) => {
    if (!can(ctx.user, ctx.hh.id, 'editor')) return error(403, 'not_allowed', 'Editors only');
    const b = await body(req);
    const saved = await saveRecipe(env, { name: clean(b.name, 200) || 'Untitled recipe' }, { household: ctx.hh.id, email: ctx.user.email });
    return json(saved.slug, { status: 201 });
  },
  'PATCH /api/recipes/:slug': async (req, env, ctx, { slug }) => {
    const row = await recipeBy(env, slug);
    if (!row) return error(404, 'not_found', 'Recipe not found');
    if (!can(ctx.user, row.household, 'editor')) return error(403, 'not_allowed', 'Editors only');
    const b = await body(req);
    const d = outRecipe(row);
    if (b.name !== undefined) d.name = b.name;
    if (b.description !== undefined) d.description = b.description;
    if (b.recipeServings !== undefined) d.servings = b.recipeServings;
    if (b.recipeYield !== undefined) d.yieldText = b.recipeYield;
    if (b.orgURL !== undefined) d.sourceUrl = b.orgURL;
    for (const [k, m] of [['totalTime', 'totalMin'], ['prepTime', 'prepMin'], ['performTime', 'performMin']]) if (b[k] !== undefined) d[m] = b[k];
    const saved = await saveRecipe(env, d, { id: row.id, household: row.household });
    return json(await fullRecipe(env, saved));
  },
  'DELETE /api/recipes/:slug': async (req, env, ctx, { slug }) => {
    const row = await recipeBy(env, slug);
    if (!row) return error(404, 'not_found', 'Recipe not found');
    if (!can(ctx.user, row.household, 'editor')) return error(403, 'not_allowed', 'Editors only');
    const { libraryRoutes } = await import('./library.js');
    return libraryRoutes['DELETE /api/v1/recipes/:id'](req, env, ctx, { id: row.id });
  },
  'GET /api/organizers/categories': async (req, env, ctx, p, url) => json(page((await env.DB.prepare(`SELECT id, name, slug FROM orgs WHERE kind = 'category' ORDER BY name`).all()).results, url)),
  'GET /api/organizers/tags': async (req, env, ctx, p, url) => json(page((await env.DB.prepare(`SELECT id, name, slug FROM orgs WHERE kind = 'tag' ORDER BY name`).all()).results, url)),
  'GET /api/organizers/tools': async (req, env, ctx, p, url) => json(page((await env.DB.prepare(`SELECT id, name, slug, on_hand AS onHand FROM orgs WHERE kind = 'tool' ORDER BY name`).all()).results, url)),
  'GET /api/foods': async (req, env, ctx, p, url) => json(page((await env.DB.prepare('SELECT * FROM foods ORDER BY name').all()).results.map((f) => mFood({ ...f, aliases: parseJSON(f.aliases, []) })), url)),
  'GET /api/units': async (req, env, ctx, p, url) => json(page((await env.DB.prepare('SELECT * FROM units ORDER BY name').all()).results.map((u) => mUnit({ ...u, aliases: parseJSON(u.aliases, []) })), url)),
  'POST /api/parser/ingredient': async (req, env) => {
    const b = await body(req);
    const [units, foods] = [(await env.DB.prepare('SELECT id, name, plural, abbrev, plural_abbrev, aliases FROM units').all()).results, []];
    const x = parseIngredient(b.ingredient || '', { units, foods });
    const maps = await libMaps(env, [x.unit], []);
    return json({ input: b.ingredient || '', confidence: { average: 0.8 }, ingredient: { quantity: x.quantity || 0, unit: mUnit(maps.units.get(x.unit)) || (x.unitText ? { name: x.unitText } : null), food: x.foodText ? { name: x.foodText } : null, note: x.note, isFood: !!x.foodText, disableAmount: x.quantity == null, display: x.original, originalText: x.original, referenceId: crypto.randomUUID() } });
  },

  // Favourites and ratings
  'GET /api/users/self/favorites': async (req, env, ctx) => json({ ratings: (await env.DB.prepare('SELECT recipe, rating, favourite FROM user_recipes WHERE email = ? AND favourite = 1').bind(ctx.user.email).all()).results.map((r) => ({ recipeId: r.recipe, rating: r.rating, isFavorite: true })) }),
  'GET /api/users/self/ratings': async (req, env, ctx) => json({ ratings: (await env.DB.prepare('SELECT recipe, rating, favourite FROM user_recipes WHERE email = ?').bind(ctx.user.email).all()).results.map((r) => ({ recipeId: r.recipe, rating: r.rating, isFavorite: !!r.favourite })) }),
  'POST /api/users/:user/favorites/:slug': async (req, env, ctx, { slug }) => setMine(env, ctx, slug, { favourite: true }),
  'DELETE /api/users/:user/favorites/:slug': async (req, env, ctx, { slug }) => setMine(env, ctx, slug, { favourite: false }),
  'POST /api/users/:user/ratings/:slug': async (req, env, ctx, { slug }) => { const b = await body(req); return setMine(env, ctx, slug, { rating: b.rating, ...(b.isFavorite !== undefined ? { favourite: b.isFavorite } : {}) }); },

  // Meal plans (ids are whole numbers here, as in Mealie)
  'GET /api/households/mealplans/today': async (req, env, ctx) => {
    const day = localDay(tz(ctx.hh));
    const cache = new Map();
    return json(await Promise.all((await plansBetween(env, ctx.hh.id, day, day)).map((p) => mPlan(env, p, cache))));
  },
  'GET /api/households/mealplans': async (req, env, ctx, p, url) => {
    const today = localDay(tz(ctx.hh));
    const from = DAY_RE.test(url.searchParams.get('start_date') || '') ? url.searchParams.get('start_date') : today;
    const to = DAY_RE.test(url.searchParams.get('end_date') || '') ? url.searchParams.get('end_date') : '9999-12-31';
    const cache = new Map();
    const plans = await Promise.all((await plansBetween(env, ctx.hh.id, from, to)).map((x) => mPlan(env, x, cache)));
    return json(page(plans, url));
  },
  'GET /api/households/mealplans/:num': async (req, env, ctx, { num: n }) => {
    const p = await env.DB.prepare('SELECT * FROM plans WHERE num = ? AND household = ?').bind(Number(n), ctx.hh.id).first();
    return p ? json(await mPlan(env, { ...p, createdBy: p.created_by }, new Map())) : error(404, 'not_found', 'Meal not found');
  },
  'POST /api/households/mealplans': async (req, env, ctx) => {
    if (!can(ctx.user, ctx.hh.id, 'cook')) return error(403, 'not_allowed', 'Cooks only');
    const b = await body(req);
    const r = await addPlan(env, ctx.hh.id, ctx.user.email, { day: b.date, type: b.entryType, recipe: b.recipeId, title: b.title, text: b.text });
    return r.fail || json(await mPlan(env, r.plan, new Map()), { status: 201 });
  },
  'POST /api/households/mealplans/random': async (req, env, ctx) => {
    if (!can(ctx.user, ctx.hh.id, 'cook')) return error(403, 'not_allowed', 'Cooks only');
    const b = await body(req);
    const type = MEAL_TYPES.includes(b.entryType) ? b.entryType : 'dinner';
    const day = DAY_RE.test(b.date || '') ? b.date : localDay(tz(ctx.hh));
    const recipe = await pickRandom(env, ctx.hh.id, day, type);
    if (!recipe) return error(404, 'no_match', 'No recipes match');
    const r = await addPlan(env, ctx.hh.id, ctx.user.email, { day, type, recipe });
    return r.fail || json(await mPlan(env, r.plan, new Map()), { status: 201 });
  },
  'PUT /api/households/mealplans/:num': async (req, env, ctx, { num: n }) => {
    if (!can(ctx.user, ctx.hh.id, 'cook')) return error(403, 'not_allowed', 'Cooks only');
    const p = await env.DB.prepare('SELECT * FROM plans WHERE num = ? AND household = ?').bind(Number(n), ctx.hh.id).first();
    if (!p) return error(404, 'not_found', 'Meal not found');
    const b = await body(req);
    const fail = await editPlan(env, p, { day: b.date, type: b.entryType, recipe: b.recipeId, title: b.title, text: b.text });
    if (fail) return fail;
    return json(await mPlan(env, await env.DB.prepare('SELECT * FROM plans WHERE id = ?').bind(p.id).first(), new Map()));
  },
  'DELETE /api/households/mealplans/:num': async (req, env, ctx, { num: n }) => {
    if (!can(ctx.user, ctx.hh.id, 'cook')) return error(403, 'not_allowed', 'Cooks only');
    const r = await env.DB.prepare('DELETE FROM plans WHERE num = ? AND household = ?').bind(Number(n), ctx.hh.id).run();
    return r.meta.changes ? json({ message: 'deleted' }) : error(404, 'not_found', 'Meal not found');
  },

  // Shopping lists and items
  'GET /api/households/shopping/lists': async (req, env, ctx, p, url) => json(page((await env.DB.prepare('SELECT * FROM lists WHERE household = ? ORDER BY position, created_at').bind(ctx.hh.id).all()).results.map(mList), url)),
  'GET /api/households/shopping/lists/:id': async (req, env, ctx, { id }) => {
    const l = await env.DB.prepare('SELECT * FROM lists WHERE id = ? AND household = ?').bind(id, ctx.hh.id).first();
    return l ? json({ ...mList(l), listItems: await mItems(env, await itemsOf(env, id)) }) : error(404, 'not_found', 'List not found');
  },
  'POST /api/households/shopping/lists': async (req, env, ctx) => {
    if (!can(ctx.user, ctx.hh.id, 'cook')) return error(403, 'not_allowed', 'Cooks only');
    return json(mList(await createList(env, ctx.hh.id, (await body(req)).name)), { status: 201 });
  },
  'PUT /api/households/shopping/lists/:id': async (req, env, ctx, { id }) => {
    if (!can(ctx.user, ctx.hh.id, 'cook')) return error(403, 'not_allowed', 'Cooks only');
    const b = await body(req);
    const r = await env.DB.prepare('UPDATE lists SET name = COALESCE(?, name), rev = rev + 1, updated_at = ? WHERE id = ? AND household = ?').bind(b.name ? clean(b.name, 120) : null, Date.now(), id, ctx.hh.id).run();
    return r.meta.changes ? json(mList(await env.DB.prepare('SELECT * FROM lists WHERE id = ?').bind(id).first())) : error(404, 'not_found', 'List not found');
  },
  'DELETE /api/households/shopping/lists/:id': async (req, env, ctx, { id }) => {
    if (!can(ctx.user, ctx.hh.id, 'cook')) return error(403, 'not_allowed', 'Cooks only');
    await env.DB.batch([env.DB.prepare('DELETE FROM items WHERE list = ? AND list IN (SELECT id FROM lists WHERE household = ?)').bind(id, ctx.hh.id), env.DB.prepare('DELETE FROM lists WHERE id = ? AND household = ?').bind(id, ctx.hh.id)]);
    return json({ message: 'deleted' });
  },
  'POST /api/households/shopping/lists/:id/recipe/:recipe': async (req, env, ctx, { id, recipe }) => {
    if (!can(ctx.user, ctx.hh.id, 'cook')) return error(403, 'not_allowed', 'Cooks only');
    const l = await env.DB.prepare('SELECT * FROM lists WHERE id = ? AND household = ?').bind(id, ctx.hh.id).first();
    if (!l) return error(404, 'not_found', 'List not found');
    const b = await body(req);
    const row = await recipeBy(env, recipe);
    if (!row || !(await addRecipeToList(env, l, row.id, num(b.recipeIncrementQuantity) > 0 ? num(b.recipeIncrementQuantity) : 1))) return error(404, 'not_found', 'Recipe not found');
    return json({ ...mList(l), listItems: await mItems(env, await itemsOf(env, id)) });
  },
  'POST /api/households/shopping/lists/:id/recipe/:recipe/delete': async (req, env, ctx, { id, recipe }) => {
    if (!can(ctx.user, ctx.hh.id, 'cook')) return error(403, 'not_allowed', 'Cooks only');
    const l = await env.DB.prepare('SELECT * FROM lists WHERE id = ? AND household = ?').bind(id, ctx.hh.id).first();
    if (!l) return error(404, 'not_found', 'List not found');
    const row = await recipeBy(env, recipe);
    if (row) await removeRecipeFromList(env, l, row.id);
    return json({ ...mList(l), listItems: await mItems(env, await itemsOf(env, id)) });
  },
  'GET /api/households/shopping/items': async (req, env, ctx, p, url) => {
    const m = /shoppingListId\s*=\s*"?([A-Za-z0-9_-]+)"?/.exec(url.searchParams.get('queryFilter') || '');
    const lists = m ? [m[1]] : (await env.DB.prepare('SELECT id FROM lists WHERE household = ?').bind(ctx.hh.id).all()).results.map((x) => x.id);
    const items = [];
    for (const id of lists) {
      const l = await env.DB.prepare('SELECT id FROM lists WHERE id = ? AND household = ?').bind(id, ctx.hh.id).first();
      if (l) items.push(...(await itemsOf(env, id)));
    }
    items.sort((a, b) => a.position - b.position);
    return json(page(await mItems(env, items), url));
  },
  'POST /api/households/shopping/items': async (req, env, ctx) => {
    if (!can(ctx.user, ctx.hh.id, 'cook')) return error(403, 'not_allowed', 'Cooks only');
    const b = await body(req);
    const l = await env.DB.prepare('SELECT id FROM lists WHERE id = ? AND household = ?').bind(b.shoppingListId, ctx.hh.id).first();
    if (!l) return error(404, 'not_found', 'List not found');
    const [item] = await addItems(env, l.id, [{ quantity: b.disableAmount ? null : b.quantity || null, unit: b.unitId, food: b.foodId, note: b.note || b.display || '', label: b.labelId, checked: b.checked }]);
    if (!item) return error(400, 'empty', 'Give the item a name');
    return json({ createdItems: await mItems(env, [item]), updatedItems: [], deletedItems: [] }, { status: 201 });
  },
  'PUT /api/households/shopping/items/:id': async (req, env, ctx, { id }) => {
    if (!can(ctx.user, ctx.hh.id, 'cook')) return error(403, 'not_allowed', 'Cooks only');
    const item = await env.DB.prepare('SELECT i.* FROM items i JOIN lists l ON l.id = i.list WHERE i.id = ? AND l.household = ?').bind(id, ctx.hh.id).first();
    if (!item) return error(404, 'not_found', 'Item not found');
    const b = await body(req);
    const next = await editItem(env, item, {
      ...(b.checked !== undefined ? { checked: b.checked } : {}), ...(b.note !== undefined ? { note: b.note } : {}), ...(b.quantity !== undefined ? { quantity: b.disableAmount ? null : b.quantity } : {}),
      ...(b.position !== undefined ? { position: b.position } : {}), ...(b.unitId !== undefined ? { unit: b.unitId } : {}), ...(b.foodId !== undefined ? { food: b.foodId } : {}), ...(b.labelId !== undefined ? { label: b.labelId } : {}),
    });
    return json({ createdItems: [], updatedItems: await mItems(env, [{ ...next, list: item.list }]), deletedItems: [] });
  },
  'DELETE /api/households/shopping/items/:id': async (req, env, ctx, { id }) => {
    if (!can(ctx.user, ctx.hh.id, 'cook')) return error(403, 'not_allowed', 'Cooks only');
    const item = await env.DB.prepare('SELECT i.list FROM items i JOIN lists l ON l.id = i.list WHERE i.id = ? AND l.household = ?').bind(id, ctx.hh.id).first();
    if (!item) return error(404, 'not_found', 'Item not found');
    await env.DB.prepare('DELETE FROM items WHERE id = ?').bind(id).run();
    await bump(env, item.list);
    return json({ message: 'deleted' });
  },
});

async function setMine(env, ctx, slug, b) {
  const row = await recipeBy(env, slug);
  if (!row) return error(404, 'not_found', 'Recipe not found');
  const { libraryRoutes } = await import('./library.js');
  const req = new Request('http://x/', { method: 'PUT', body: JSON.stringify(b), headers: { 'content-type': 'application/json' } });
  const res = await libraryRoutes['PUT /api/v1/recipes/:id/mine'](req, env, ctx, { id: row.id });
  return res.ok ? json({ message: 'ok' }) : res;
}

const BEARER = /^Bearer\s+(chk_[A-Za-z0-9]{20,80})$/;

// Entry from the Worker for a compat path. -> Response
export async function handleCompat(request, env, ctx) {
  const url = new URL(request.url);
  if (url.pathname === '/api/app/about' || url.pathname === '/api/app/about/startup-info' || url.pathname === '/api/app/about/theme') return routes(request, env, ctx);
  const m = BEARER.exec(request.headers.get('authorization') || '');
  if (!m) return error(401, 'not_authenticated', 'Send an API token: Authorization: Bearer chk_... (make one in Satchel, Settings, API tokens)');
  const t = await env.DB.prepare('SELECT * FROM tokens WHERE hash = ?').bind(await sha256(m[1])).first();
  if (!t) return error(401, 'bad_token', 'That API token is not valid (it may have been removed)');
  let user;
  try { user = await loadUser(env, t.email, ctx); } catch (e) { if (e instanceof CollarUnavailable) return error(503, 'collar_down', 'Try again in a minute'); throw e; }
  if (!user) return error(403, 'not_invited', 'The token\'s owner no longer has access');
  const hh = (await households(env)).find((h) => h.id === t.household);
  if (!hh || !can(user, hh.id, 'viewer')) return error(403, 'no_household', 'The token\'s household is gone or no longer yours');
  if (!t.used_at || Date.now() - t.used_at > 3600e3) ctx.waitUntil(env.DB.prepare('UPDATE tokens SET used_at = ? WHERE id = ?').bind(Date.now(), t.id).run());
  const res = await routes(request, env, { ...ctx, user, hh });
  return res || error(404, 'not_found', 'Not found');
}
