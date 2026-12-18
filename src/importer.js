// Bulk import, used by the Mealie backup import and the other-app imports. The browser reads
// the export file, turns it into Satchel rows (public/assets/importers.js) and sends them here in
// batches. Ids from the source are kept (Mealie ids are UUIDs), so running an import again
// updates what came across before instead of doubling it.

import { json, error } from './lib/http.js';
import { nextRev, newId, slugify } from './db.js';
import { body, clean, text, num, int, need, DAY_RE } from './util.js';
import { saveRecipe, cleanQuery, ORG_KINDS } from './library.js';
import { MEAL_TYPES, DAYS } from './plans.js';
import { resetHouseholdCache } from './util.js';

const okId = (v) => /^[A-Za-z0-9_-]{1,80}$/.test(String(v || ''));
const aliases = (v) => JSON.stringify((Array.isArray(v) ? v : []).map((x) => clean(x, 60)).filter(Boolean).slice(0, 30));

async function upsert(env, table, cols, rows) {
  if (!rows.length) return 0;
  const rev = await nextRev(env.DB);
  const stmts = rows.map((r) => {
    const vals = cols.map((c) => (c === 'rev' ? rev : r[c] === undefined ? null : r[c]));
    return env.DB.prepare(`INSERT INTO ${table} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})
      ON CONFLICT(id) DO UPDATE SET ${cols.filter((c) => c !== 'id').map((c) => `${c} = excluded.${c}`).join(', ')}`).bind(...vals);
  });
  for (let i = 0; i < stmts.length; i += 50) await env.DB.batch(stmts.slice(i, i + 50));
  return rows.length;
}

export const importRoutes = {
  'POST /api/v1/import/batch': async (req, env, ctx) => {
    const b = await body(req);
    const household = clean(b.household, 80);
    const deny = need(ctx, household, 'owner');
    if (deny) return deny;
    const done = {};
    const src = clean(b.source, 40) || 'import';

    const labels = (b.labels || []).filter((x) => okId(x.id) && clean(x.name)).map((x) => ({ id: x.id, name: clean(x.name, 120), color: /^#[0-9a-f]{3,8}$/i.test(x.color) ? x.color : '#8a94a6', mealie_id: src === 'mealie' ? x.id : null }));
    done.labels = await upsert(env, 'labels', ['id', 'name', 'color', 'rev', 'mealie_id'], labels);

    const units = (b.units || []).filter((x) => okId(x.id) && clean(x.name)).map((x) => ({
      id: x.id, name: clean(x.name, 120), plural: clean(x.plural, 120), abbrev: clean(x.abbrev, 40), plural_abbrev: clean(x.plural_abbrev, 40),
      use_abbrev: x.use_abbrev ? 1 : 0, fraction: x.fraction === false || x.fraction === 0 ? 0 : 1, description: clean(x.description, 500), aliases: aliases(x.aliases), mealie_id: src === 'mealie' ? x.id : null,
    }));
    done.units = await upsert(env, 'units', ['id', 'name', 'plural', 'abbrev', 'plural_abbrev', 'use_abbrev', 'fraction', 'description', 'aliases', 'rev', 'mealie_id'], units);

    const foods = (b.foods || []).filter((x) => okId(x.id) && clean(x.name)).map((x) => ({
      id: x.id, name: clean(x.name, 120), plural: clean(x.plural, 120), description: clean(x.description, 500), label: okId(x.label) ? x.label : null,
      aliases: aliases(x.aliases), on_hand: x.on_hand ? 1 : 0, mealie_id: src === 'mealie' ? x.id : null,
    }));
    done.foods = await upsert(env, 'foods', ['id', 'name', 'plural', 'description', 'label', 'aliases', 'on_hand', 'rev', 'mealie_id'], foods);

    // Organisers: match an existing one by kind + slug so imports don't make duplicates.
    const orgMap = {};
    const orgs = [];
    for (const x of b.orgs || []) {
      if (!okId(x.id) || !clean(x.name) || !ORG_KINDS.includes(x.kind)) continue;
      const slug = slugify(x.name);
      const hit = await env.DB.prepare('SELECT id FROM orgs WHERE kind = ? AND slug = ?').bind(x.kind, slug).first();
      if (hit && hit.id !== x.id) { orgMap[x.id] = hit.id; continue; }
      orgs.push({ id: x.id, kind: x.kind, name: clean(x.name, 120), slug, on_hand: x.on_hand ? 1 : 0, mealie_id: src === 'mealie' ? x.id : null });
    }
    done.orgs = await upsert(env, 'orgs', ['id', 'kind', 'name', 'slug', 'on_hand', 'rev', 'mealie_id'], orgs);

    done.recipes = 0;
    const recipeIds = [];
    for (const r of (b.recipes || []).slice(0, 40)) {
      const id = okId(r.id) ? r.id : newId();
      for (const k of ['categories', 'tags', 'tools']) r[k] = (r[k] || []).map((x) => orgMap[x] || x);
      const row = await saveRecipe(env, r, {
        id, household: okId(r.household) && r.household === household ? r.household : household, email: clean(r.createdBy, 200) || ctx.user.email,
        mealieId: src === 'mealie' ? id : null, createdAt: Number(r.createdAt) || undefined,
      });
      const extra = [];
      if (r.lastMade) extra.push(env.DB.prepare('UPDATE recipes SET last_made = ? WHERE id = ?').bind(clean(r.lastMade, 40), row.id));
      if (r.rating != null) extra.push(env.DB.prepare('UPDATE recipes SET rating = COALESCE(rating, ?) WHERE id = ?').bind(num(r.rating), row.id));
      if (extra.length) await env.DB.batch(extra);
      recipeIds.push({ id: row.id, slug: row.slug, image: row.image });
      done.recipes++;
    }

    const cookbooks = (b.cookbooks || []).filter((x) => okId(x.id) && clean(x.name)).map((x) => ({
      id: x.id, household, name: clean(x.name, 120), slug: slugify(x.name), description: text(x.description, 1000), position: int(x.position) || 0,
      public: x.public ? 1 : 0, query: JSON.stringify(cleanQuery(remapQuery(x.query, orgMap))), mealie_id: src === 'mealie' ? x.id : null,
    }));
    done.cookbooks = await upsert(env, 'cookbooks', ['id', 'household', 'name', 'slug', 'description', 'position', 'public', 'query', 'rev', 'mealie_id'], cookbooks);

    // Per-person ratings and favourites (by email; people not invited yet keep theirs for later).
    const ur = (b.userRecipes || []).filter((x) => x.email && okId(x.recipe));
    if (ur.length) {
      const stmts = ur.map((x) => env.DB.prepare('INSERT INTO user_recipes (email, recipe, favourite, rating) VALUES (?, ?, ?, ?) ON CONFLICT(email, recipe) DO UPDATE SET favourite = MAX(user_recipes.favourite, excluded.favourite), rating = COALESCE(excluded.rating, user_recipes.rating)')
        .bind(String(x.email).toLowerCase().slice(0, 200), x.recipe, x.favourite ? 1 : 0, num(x.rating)));
      for (let i = 0; i < stmts.length; i += 50) await env.DB.batch(stmts.slice(i, i + 50));
      done.ratings = ur.length;
    }

    const comments = (b.comments || []).filter((x) => okId(x.id) && okId(x.recipe) && text(x.text));
    if (comments.length) {
      await env.DB.batch(comments.map((c) => env.DB.prepare('INSERT INTO comments (id, recipe, email, name, text, at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING')
        .bind(c.id, c.recipe, clean(c.email, 200) || 'imported', clean(c.name, 80), text(c.text, 4000), Number(c.at) || Date.now())));
      done.comments = comments.length;
    }

    const events = (b.timeline || []).filter((x) => okId(x.id) && okId(x.recipe));
    if (events.length) {
      for (let i = 0; i < events.length; i += 50) {
        await env.DB.batch(events.slice(i, i + 50).map((e) => env.DB.prepare('INSERT INTO timeline (id, recipe, kind, subject, body, at, email, household) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING')
          .bind(e.id, e.recipe, ['made', 'info', 'system', 'comment'].includes(e.kind) ? e.kind : 'info', clean(e.subject, 200) || 'Event', text(e.body, 2000), Number(e.at) || Date.now(), clean(e.email, 200) || null, household)));
      }
      done.timeline = events.length;
    }

    const plans = (b.plans || []).filter((p) => DAY_RE.test(String(p.day || '')) && (p.recipe || p.title));
    if (plans.length) {
      const t = Date.now();
      for (const p of plans) {
        const id = okId(p.id) ? `m-${p.id}` : newId();
        const n = await env.DB.prepare(`INSERT INTO meta (key, value) VALUES ('plan_num', '1') ON CONFLICT(key) DO UPDATE SET value = CAST(value AS INTEGER) + 1 RETURNING value`).first();
        await env.DB.prepare(`INSERT INTO plans (id, num, household, day, type, recipe, title, text, position, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET day = excluded.day, type = excluded.type, recipe = excluded.recipe, title = excluded.title, text = excluded.text`)
          .bind(id, Number(n.value), household, p.day, MEAL_TYPES.includes(p.type) ? p.type : 'dinner', okId(p.recipe) ? p.recipe : null, clean(p.title, 200), text(p.text, 2000), ctx.user.email, t, t).run();
      }
      done.plans = plans.length;
    }

    const rules = (b.rules || []).filter((x) => okId(x.id));
    if (rules.length) {
      await env.DB.batch(rules.map((r) => env.DB.prepare('INSERT INTO plan_rules (id, household, day, type, query, created_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET day = excluded.day, type = excluded.type, query = excluded.query')
        .bind(r.id, household, DAYS.includes(r.day) ? r.day : 'any', MEAL_TYPES.includes(r.type) ? r.type : 'any', JSON.stringify(cleanQuery(remapQuery(r.query, orgMap))), Date.now())));
      done.rules = rules.length;
    }

    for (const l of (b.lists || []).filter((x) => okId(x.id))) {
      const t = Date.now();
      await env.DB.prepare(`INSERT INTO lists (id, household, name, label_order, recipes, position, rev, created_at, updated_at, mealie_id) VALUES (?, ?, ?, ?, ?, 0, 1, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET name = excluded.name, label_order = excluded.label_order, recipes = excluded.recipes, rev = lists.rev + 1`)
        .bind(l.id, household, clean(l.name, 120) || 'Shopping list', JSON.stringify((l.labelOrder || []).filter(okId)), JSON.stringify((l.recipes || []).slice(0, 100)), t, t, src === 'mealie' ? l.id : null).run();
      const items = (l.items || []).filter((x) => okId(x.id));
      for (let i = 0; i < items.length; i += 50) {
        await env.DB.batch(items.slice(i, i + 50).map((x, j) => env.DB.prepare(`INSERT INTO items (id, list, position, checked, quantity, unit, food, note, label, refs, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET checked = excluded.checked, quantity = excluded.quantity, unit = excluded.unit, food = excluded.food, note = excluded.note, label = excluded.label`)
          .bind(x.id, l.id, num(x.position) != null ? num(x.position) : i + j, x.checked ? 1 : 0, num(x.quantity), okId(x.unit) ? x.unit : null, okId(x.food) ? x.food : null, clean(x.note, 300), okId(x.label) ? x.label : null, JSON.stringify(x.refs || []), t)));
      }
      done.lists = (done.lists || 0) + 1;
    }

    if (b.householdSettings && typeof b.householdSettings === 'object') resetHouseholdCache();
    return json({ done, recipes: recipeIds });
  },
};

function remapQuery(q = {}, map) {
  const out = { ...q };
  for (const k of ['categories', 'tags', 'tools']) if (Array.isArray(out[k])) out[k] = out[k].map((x) => map[x] || x);
  return out;
}

// Everything, for "Export all" (JSON, same shape the import takes).
export const exportRoutes = {
  'GET /api/v1/export': async (req, env, ctx) => {
    const all = async (sql) => (await env.DB.prepare(sql).all()).results;
    const [recipes, orgs, foods, units, labels, cookbooks] = await Promise.all([
      all('SELECT * FROM recipes'), all('SELECT * FROM orgs'), all('SELECT * FROM foods'), all('SELECT * FROM units'), all('SELECT * FROM labels'), all('SELECT * FROM cookbooks'),
    ]);
    const parse = (s, f) => { try { return JSON.parse(s); } catch { return f; } };
    return new Response(JSON.stringify({
      format: 'chow-export', version: 1, exportedAt: new Date().toISOString(),
      recipes: recipes.map((r) => ({ ...parse(r.data, {}), id: r.id, slug: r.slug, household: r.household, image: r.image, rating: r.rating, lastMade: r.last_made, createdAt: r.created_at })),
      orgs, foods: foods.map((f) => ({ ...f, aliases: parse(f.aliases, []) })), units: units.map((u) => ({ ...u, aliases: parse(u.aliases, []) })), labels,
      cookbooks: cookbooks.map((c) => ({ ...c, query: parse(c.query, {}) })),
    }), { headers: { 'content-type': 'application/json', 'content-disposition': `attachment; filename="chow-${new Date().toISOString().slice(0, 10)}.json"`, 'cache-control': 'no-store' } });
  },
};
