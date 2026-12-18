// Imports, done in the browser: read the file, turn it into Satchel rows, send them in batches to
// POST /api/v1/import/batch, then upload pictures one by one.
//
// Mealie: the backup zip from Mealie's Settings > Backups (database.json + data/recipes/<id>/...).
// The converter is tolerant: it looks for each table under the names Mealie has used, and
// for columns by several names, so backups from Mealie 1.x, 2.x and 3.x all work.
// Others: Paprika (.paprikarecipes), Tandoor (export zip), Nextcloud Cookbook (zip of
// folders with recipe.json), Plan to Eat (CSV), a Satchel export (JSON), and any recipe web
// pages or schema.org JSON files (Recipe Keeper, Copy Me That and many more save these).
import { openZip, gunzip, isZip, isGzip } from './zip.js';
import { fromSchema, findRecipe, recipeFromHtml } from './schemaorg.js';
import { draftToRecipe } from './drafts.js';
import { minutes, readYield, parseIngredient, unitInfo } from './ingredients.js';

const td = new TextDecoder();

// ---------- Mealie ----------

const dash = (s) => {
  const x = String(s == null ? '' : s).trim();
  return /^[0-9a-f]{32}$/i.test(x) ? `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20)}`.toLowerCase() : x.toLowerCase();
};
const key = (s) => String(s == null ? '' : s).replace(/-/g, '').toLowerCase();
const pick = (row, ...names) => { for (const n of names) if (row && row[n] !== undefined && row[n] !== null) return row[n]; return undefined; };
const bool = (v) => v === true || v === 1 || v === '1' || v === 'true' || v === 't';
const when = (v) => { if (v == null) return null; const t = typeof v === 'number' ? (v < 1e11 ? v * 1000 : v) : Date.parse(String(v).replace(' ', 'T')); return Number.isFinite(t) ? t : null; };
const day = (v) => (v ? String(v).slice(0, 10) : null);

function table(db, ...names) {
  for (const n of names) if (Array.isArray(db[n])) return db[n];
  return [];
}
function groupBy(rows, col) {
  const m = new Map();
  for (const r of rows) { const k = key(r[col]); if (!m.has(k)) m.set(k, []); m.get(k).push(r); }
  return m;
}

// "recipe_category.id IN ["a","b"] AND tags.id CONTAINS ALL ["c"]" -> { categories, tags, tools, foods, all }
export function mealieQuery(s) {
  const q = { categories: [], tags: [], tools: [], foods: [], all: false };
  if (!s) return q;
  const re = /(recipe_category|categories|tags|tools|recipe_ingredient\.food|foods?)(?:\.id)?\s+(IN|CONTAINS ALL|CONTAINS ANY|NOT IN)\s*\[([^\]]*)\]/gi;
  let m;
  while ((m = re.exec(s))) {
    if (/NOT/i.test(m[2])) continue;
    const ids = [...m[3].matchAll(/"([^"]+)"|'([^']+)'/g)].map((x) => dash(x[1] || x[2]));
    const k = /categor/i.test(m[1]) ? 'categories' : /tag/i.test(m[1]) ? 'tags' : /tool/i.test(m[1]) ? 'tools' : 'foods';
    q[k].push(...ids);
    if (/ALL/i.test(m[2])) q.all = true;
  }
  return q;
}

export function fromMealie(db, zip) {
  const out = { source: 'mealie', labels: [], units: [], foods: [], orgs: [], cookbooks: [], recipes: [], userRecipes: [], comments: [], timeline: [], plans: [], rules: [], lists: [], images: [], assets: [], warnings: [] };
  const users = new Map(table(db, 'users').map((u) => [key(u.id), { email: String(pick(u, 'email') || '').toLowerCase(), name: pick(u, 'full_name', 'fullName', 'username') || '' }]));
  const email = (id) => (users.get(key(id)) || {}).email || null;

  out.labels = table(db, 'multi_purpose_labels', 'labels').map((l) => ({ id: dash(l.id), name: l.name, color: l.color }));
  const unitAliases = groupBy(table(db, 'ingredient_units_aliases', 'unit_aliases'), 'unit_id');
  out.units = table(db, 'ingredient_units', 'units').map((u) => ({
    id: dash(u.id), name: u.name, plural: pick(u, 'plural_name') || '', abbrev: pick(u, 'abbreviation') || '', plural_abbrev: pick(u, 'plural_abbreviation') || '',
    use_abbrev: bool(pick(u, 'use_abbreviation')), fraction: pick(u, 'fraction') == null ? true : bool(u.fraction), description: u.description || '',
    aliases: (unitAliases.get(key(u.id)) || []).map((a) => a.name),
  }));
  const foodAliases = groupBy(table(db, 'ingredient_foods_aliases', 'food_aliases'), 'food_id');
  const foodsOnHand = new Set(table(db, 'households_to_ingredient_foods').map((r) => key(r.food_id)));
  out.foods = table(db, 'ingredient_foods', 'foods').map((f) => ({
    id: dash(f.id), name: String(f.name || '').trim(), plural: pick(f, 'plural_name') || '', description: f.description || '', label: f.label_id ? dash(f.label_id) : null,
    on_hand: bool(f.on_hand) || foodsOnHand.has(key(f.id)), aliases: (foodAliases.get(key(f.id)) || []).map((a) => a.name),
  }));
  const toolsOnHand = new Set(table(db, 'households_to_tools').map((r) => key(r.tool_id)));
  for (const [t, kind] of [['categories', 'category'], ['tags', 'tag'], ['tools', 'tool']]) {
    for (const o of table(db, t)) out.orgs.push({ id: dash(o.id), kind, name: o.name, on_hand: kind === 'tool' && (bool(o.on_hand) || toolsOnHand.has(key(o.id))) });
  }

  const ings = groupBy(table(db, 'recipes_ingredients', 'recipe_ingredients', 'ingredients'), 'recipe_id');
  const steps = groupBy(table(db, 'recipe_instructions', 'instructions'), 'recipe_id');
  const stepRefs = groupBy(table(db, 'recipe_ingredient_ref_link', 'ingredient_references'), 'instruction_id');
  const nutrition = new Map(table(db, 'recipe_nutrition', 'nutrition').map((n) => [key(n.recipe_id), n]));
  const settings = new Map(table(db, 'recipe_settings', 'recipes_settings').map((s) => [key(s.recipe_id), s]));
  const notes = groupBy(table(db, 'notes', 'recipe_notes'), 'recipe_id');
  const extras = groupBy(table(db, 'api_extras', 'recipe_extras'), 'recipee_id');
  const extras2 = groupBy(table(db, 'api_extras', 'recipe_extras'), 'recipe_id');
  const links = {
    categories: groupBy(table(db, 'recipes_to_categories'), 'recipe_id'),
    tags: groupBy(table(db, 'recipes_to_tags'), 'recipe_id'),
    tools: groupBy(table(db, 'recipes_to_tools'), 'recipe_id'),
  };
  const linkCol = { categories: 'category_id', tags: 'tag_id', tools: 'tool_id' };
  const assets = groupBy(table(db, 'recipe_assets', 'assets'), 'recipe_id');
  const NUT = { calories: 'calories', carbohydrate_content: 'carbohydrateContent', cholesterol_content: 'cholesterolContent', fat_content: 'fatContent', fiber_content: 'fiberContent', protein_content: 'proteinContent', saturated_fat_content: 'saturatedFatContent', sodium_content: 'sodiumContent', sugar_content: 'sugarContent', trans_fat_content: 'transFatContent', unsaturated_fat_content: 'unsaturatedFatContent' };

  for (const r of table(db, 'recipes')) {
    const k = key(r.id);
    const id = dash(r.id);
    const ingRows = (ings.get(k) || []).sort((a, b) => (a.position ?? 0) - (b.position ?? 0));
    const refToId = new Map();
    const ingredients = ingRows.map((i) => {
      const iid = dash(pick(i, 'reference_id') || i.id);
      if (i.reference_id) refToId.set(key(i.reference_id), iid);
      const food = i.food_id ? dash(i.food_id) : null;
      const unit = i.unit_id ? dash(i.unit_id) : null;
      const q = pick(i, 'quantity');
      const plain = !food && !unit;
      const base = {
        id: iid, title: i.title || '', quantity: plain && !q ? null : q, unit, food,
        note: i.note || '', original: pick(i, 'original_text', 'originalText') || (plain ? i.note || '' : ''),
        disableAmount: bool(pick(i, 'disable_amount')) && plain,
        recipe: pick(i, 'referenced_recipe_id') ? dash(i.referenced_recipe_id) : null,
      };
      // Mealie keeps unparsed ingredients as plain text ("1 cup yogurt"). Read the amount, unit and
      // food from it, so scaling and shopping lists work; the text is kept as the original.
      const text = String(i.note || '').trim();
      if (plain && !q && text && !base.recipe) {
        const p = parseIngredient(text, { units: out.units, foods: out.foods, tail: false });
        if (p.quantity != null && (p.food || p.foodText)) return { ...base, ...p, disableAmount: false, original: base.original || text };
      }
      return base;
    });
    const st = (steps.get(k) || []).sort((a, b) => (a.position ?? 0) - (b.position ?? 0)).map((s) => ({
      id: dash(s.id), title: s.title || '', text: s.text || '',
      ingredients: (stepRefs.get(key(s.id)) || []).map((x) => refToId.get(key(x.reference_id))).filter(Boolean),
    }));
    const n = nutrition.get(k) || {};
    const nut = {};
    for (const [a, b] of Object.entries(NUT)) if (n[a] != null && String(n[a]).trim()) nut[b] = String(n[a]);
    const s = settings.get(k) || {};
    const ex = {};
    for (const e of [...(extras.get(k) || []), ...(extras2.get(k) || [])]) if (e.key_name) ex[e.key_name] = e.value;
    // Newer Mealie keeps times in seconds too ("prep_time_seconds"); the text ("30 mins") is the fallback.
    const secs = (name) => { const v = Number(r[`${name}_seconds`]); return v > 0 ? Math.round(v / 60) : null; };
    const prepMin = secs('prep_time') ?? minutes(r.prep_time);
    const cookMin = secs('perform_time') ?? minutes(pick(r, 'perform_time', 'cook_time'));
    const totalMin = secs('total_time') ?? minutes(r.total_time);
    const servings = Number(pick(r, 'recipe_servings', 'recipe_yield_quantity')) || null;
    const yieldText = String(pick(r, 'recipe_yield') || '');
    out.recipes.push({
      id, household: null, name: r.name || 'Untitled recipe', description: r.description || '',
      servings: servings || readYield(yieldText).servings || null, yieldText,
      prepMin, cookMin, totalMin: totalMin ?? (prepMin != null || cookMin != null ? (prepMin || 0) + (cookMin || 0) : null),
      ingredients, steps: st,
      notes: (notes.get(k) || []).map((x) => ({ title: x.title || '', text: x.text || '' })),
      nutrition: nut,
      categories: (links.categories.get(k) || []).map((x) => dash(x[linkCol.categories] || x.category_id)),
      tags: (links.tags.get(k) || []).map((x) => dash(x[linkCol.tags] || x.tag_id)),
      tools: (links.tools.get(k) || []).map((x) => dash(x[linkCol.tools] || x.tool_id)),
      sourceUrl: pick(r, 'org_url', 'orgURL') || '',
      settings: { public: bool(s.public), showNutrition: s.show_nutrition == null ? true : bool(s.show_nutrition), showAssets: bool(s.show_assets), landscape: bool(s.landscape_view), disableComments: bool(s.disable_comments), locked: bool(s.locked) },
      extras: ex,
      rating: pick(r, 'rating') != null ? Number(r.rating) : null,
      lastMade: pick(r, 'last_made') ? String(r.last_made) : null,
      createdAt: when(pick(r, 'created_at', 'date_added')),
      createdBy: email(pick(r, 'user_id')),
    });
    if (zip) {
      const img = [`data/recipes/${id}/images/original.webp`, `data/recipes/${k}/images/original.webp`, `recipes/${id}/images/original.webp`].find((p) => zip.has(p));
      if (img) out.images.push({ recipe: id, path: img });
      for (const a of assets.get(k) || []) {
        const p = [`data/recipes/${id}/assets/${a.file_name}`, `data/recipes/${k}/assets/${a.file_name}`].find((x) => zip.has(x));
        if (p) out.assets.push({ recipe: id, path: p, name: a.name || a.file_name });
      }
    }
  }

  // Ratings and favourites per person.
  for (const u of table(db, 'users_to_recipes', 'user_to_recipe')) {
    const e = email(u.user_id);
    if (e) out.userRecipes.push({ email: e, recipe: dash(u.recipe_id), favourite: bool(pick(u, 'is_favorite')), rating: u.rating != null ? Number(u.rating) : null });
  }
  for (const f of table(db, 'users_to_favorites')) { const e = email(f.user_id); if (e) out.userRecipes.push({ email: e, recipe: dash(f.recipe_id), favourite: true, rating: null }); }

  for (const c of table(db, 'recipe_comments', 'comments')) {
    const u = users.get(key(c.user_id)) || {};
    out.comments.push({ id: dash(c.id), recipe: dash(c.recipe_id), email: u.email || 'imported', name: u.name || '', text: c.text || '', at: when(pick(c, 'created_at', 'update_at')) });
  }
  for (const e of table(db, 'recipe_timeline_events', 'timeline_events')) {
    const t = String(pick(e, 'event_type') || 'info').toLowerCase();
    const subject = e.subject || '';
    out.timeline.push({ id: dash(e.id), recipe: dash(e.recipe_id), kind: /made/i.test(subject) && t === 'info' ? 'made' : ['info', 'system', 'comment'].includes(t) ? t : 'info', subject, body: pick(e, 'event_message', 'message') || '', at: when(e.timestamp), email: email(e.user_id) });
  }

  const cbCats = groupBy(table(db, 'cookbooks_to_categories'), 'cookbook_id');
  const cbTags = groupBy(table(db, 'cookbooks_to_tags'), 'cookbook_id');
  const cbTools = groupBy(table(db, 'cookbooks_to_tools'), 'cookbook_id');
  for (const c of table(db, 'cookbooks')) {
    const q = mealieQuery(pick(c, 'query_filter_string'));
    q.categories.push(...(cbCats.get(key(c.id)) || []).map((x) => dash(x.category_id)));
    q.tags.push(...(cbTags.get(key(c.id)) || []).map((x) => dash(x.tag_id)));
    q.tools.push(...(cbTools.get(key(c.id)) || []).map((x) => dash(x.tool_id)));
    if (bool(c.require_all_categories) || bool(c.require_all_tags) || bool(c.require_all_tools)) q.all = true;
    out.cookbooks.push({ id: dash(c.id), name: c.name, description: c.description || '', position: Number(c.position) || 0, public: bool(c.public), query: q });
  }

  for (const p of table(db, 'group_meal_plans', 'meal_plans')) {
    out.plans.push({ id: String(p.id), day: day(p.date), type: String(pick(p, 'entry_type') || 'dinner').toLowerCase(), recipe: p.recipe_id ? dash(p.recipe_id) : null, title: p.title || '', text: p.text || '' });
  }
  const ruleCats = groupBy(table(db, 'plan_rules_to_categories'), 'group_plan_rule_id');
  const ruleTags = groupBy(table(db, 'plan_rules_to_tags'), 'group_plan_rule_id');
  for (const r of table(db, 'group_meal_plan_rules', 'meal_plan_rules')) {
    const q = mealieQuery(pick(r, 'query_filter_string'));
    q.categories.push(...(ruleCats.get(key(r.id)) || []).map((x) => dash(x.category_id)));
    q.tags.push(...(ruleTags.get(key(r.id)) || []).map((x) => dash(x.tag_id)));
    const d = String(r.day || 'unset').toLowerCase();
    const t = String(pick(r, 'entry_type') || 'unset').toLowerCase();
    out.rules.push({ id: dash(r.id), day: d === 'unset' ? 'any' : d, type: t === 'unset' ? 'any' : t, query: q });
  }

  const listItems = groupBy(table(db, 'shopping_list_items'), 'shopping_list_id');
  const listRecipes = groupBy(table(db, 'shopping_list_recipe_reference'), 'shopping_list_id');
  const itemRefs = groupBy(table(db, 'shopping_list_item_recipe_reference'), 'shopping_list_item_id');
  const listLabels = groupBy(table(db, 'shopping_lists_multi_purpose_labels'), 'shopping_list_id');
  const recipeName = new Map(out.recipes.map((r) => [key(r.id), r.name]));
  for (const l of table(db, 'shopping_lists')) {
    const k = key(l.id);
    out.lists.push({
      id: dash(l.id), name: l.name || 'Shopping list',
      labelOrder: (listLabels.get(k) || []).sort((a, b) => (a.position ?? 0) - (b.position ?? 0)).map((x) => dash(x.label_id)),
      recipes: (listRecipes.get(k) || []).map((x) => ({ recipe: dash(x.recipe_id), name: recipeName.get(key(x.recipe_id)) || 'Recipe', scale: Number(x.recipe_quantity) || 1 })),
      items: (listItems.get(k) || []).map((i) => ({
        id: dash(i.id), position: i.position, checked: bool(i.checked), quantity: i.quantity != null && !(bool(i.disable_amount) && !i.food_id) ? Number(i.quantity) : null,
        unit: i.unit_id ? dash(i.unit_id) : null, food: i.food_id ? dash(i.food_id) : null, note: i.note || '', label: i.label_id ? dash(i.label_id) : null,
        refs: (itemRefs.get(key(i.id)) || []).map((x) => ({ recipe: dash(x.recipe_id), name: recipeName.get(key(x.recipe_id)) || 'Recipe', scale: Number(x.recipe_scale || x.recipe_quantity) || 1 })),
      })),
    });
  }
  if (!out.recipes.length) out.warnings.push('No recipes were found in this backup.');
  return out;
}

// ---------- Other apps ----------

function emptyBundle(source) {
  return { source, labels: [], units: [], foods: [], orgs: [], cookbooks: [], recipes: [], userRecipes: [], comments: [], timeline: [], plans: [], rules: [], lists: [], images: [], assets: [], warnings: [] };
}
const lines = (s) => String(s || '').split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
let seq = 0;
const fileId = (prefix, n) => `${prefix}-${String(n).toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || ++seq}`;

// A draft (schemaorg.js shape) -> import recipe. Names become ids on the server.
function draftRecipe(draft, id, extra = {}) {
  const r = draftToRecipe(draft);
  return { ...r, id, ...extra };
}

function fromPaprikaRecipe(p) {
  const steps = String(p.directions || '').split(/\r?\n\s*\r?\n|\r?\n/).map((t) => t.trim()).filter(Boolean).map((text) => ({ text }));
  const draft = {
    name: p.name, description: p.description || '', yieldText: p.servings || '', servings: readYield(p.servings).servings,
    prepMin: minutes(p.prep_time), cookMin: minutes(p.cook_time), totalMin: minutes(p.total_time),
    ingredientLines: lines(p.ingredients), steps, categories: p.categories || [], tags: [], tools: [],
    notes: p.notes ? [{ title: 'Notes', text: p.notes }] : [], sourceUrl: p.source_url || '', book: !p.source_url && p.source ? { name: p.source } : null,
    nutrition: p.nutritional_info ? { calories: String(p.nutritional_info).slice(0, 40) } : {},
  };
  return draftRecipe(draft, fileId('paprika', p.uid || p.hash || p.name), { rating: p.rating || null });
}

function fromTandoor(t) {
  const ingredientLines = [];
  const steps = [];
  for (const s of t.steps || []) {
    for (const i of s.ingredients || []) {
      if (i.is_header) continue;
      ingredientLines.push([i.no_amount ? '' : i.amount || '', i.unit ? i.unit.name : '', i.food ? i.food.name : '', i.note ? `, ${i.note}` : ''].join(' ').replace(/\s+,/, ',').trim());
    }
    if (s.instruction || s.name) steps.push({ title: s.name || '', text: s.instruction || '' });
  }
  const draft = {
    name: t.name, description: t.description || '', servings: t.servings || null, yieldText: t.servings_text || '',
    prepMin: minutes(t.working_time), cookMin: minutes(t.waiting_time), totalMin: (Number(t.working_time) || 0) + (Number(t.waiting_time) || 0) || null,
    ingredientLines, steps, tags: (t.keywords || []).map((k) => k.name || k), categories: [], tools: [], sourceUrl: t.source_url || '',
    nutrition: t.nutrition ? { calories: t.nutrition.calories != null ? String(t.nutrition.calories) : undefined, proteinContent: t.nutrition.proteins != null ? `${t.nutrition.proteins} g` : undefined, fatContent: t.nutrition.fats != null ? `${t.nutrition.fats} g` : undefined, carbohydrateContent: t.nutrition.carbohydrates != null ? `${t.nutrition.carbohydrates} g` : undefined } : {},
  };
  return draftRecipe(draft, fileId('tandoor', t.id || t.name));
}

// CSV (RFC 4180) -> rows of objects.
export function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = '';
  let q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') q = false; else cell += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  const head = (rows.shift() || []).map((h) => h.trim().toLowerCase());
  return rows.filter((r) => r.some((x) => x.trim())).map((r) => Object.fromEntries(head.map((h, i) => [h, (r[i] || '').trim()])));
}

function fromPlanToEat(row, n) {
  const get = (...k) => { for (const x of k) if (row[x]) return row[x]; return ''; };
  const tags = [get('tags'), get('main ingredient')].join(',').split(',').map((x) => x.trim()).filter(Boolean);
  const draft = {
    name: get('title', 'name'), description: get('description'), yieldText: get('servings', 'yield'), servings: readYield(get('servings', 'yield')).servings,
    prepMin: minutes(get('prep time')), cookMin: minutes(get('cook time')), totalMin: minutes(get('total time')),
    ingredientLines: lines(get('ingredients')), steps: lines(get('directions', 'instructions')).map((text) => ({ text })),
    categories: [get('course'), get('cuisine')].filter(Boolean), tags, tools: [], sourceUrl: get('url', 'source url'),
    notes: get('notes') ? [{ title: 'Notes', text: get('notes') }] : [],
  };
  const r = draftRecipe(draft, fileId('pte', `${n}-${draft.name}`), { rating: Number(get('rating')) || null });
  return { recipe: r, imageUrl: get('photo url', 'image url', 'image') };
}

// ---------- Detection ----------

// file -> bundle (same shape as fromMealie's output). progress(text)
export async function readImport(file, progress = () => {}) {
  const head = new Uint8Array(await file.slice(0, 4).arrayBuffer());
  const name = file.name.toLowerCase();
  if (isZip(head)) {
    progress('Opening the zip…');
    const zip = await openZip(file);
    const dbName = zip.names.find((n) => /(^|\/)database\.json$/.test(n));
    if (dbName) {
      progress('Reading the Mealie backup…');
      const db = await zip.json(dbName);
      const prefix = dbName.slice(0, -'database.json'.length);
      const scoped = prefix ? { has: (p) => zip.has(prefix + p), blob: (p, t) => zip.blob(prefix + p, t) } : zip;
      const b = fromMealie(db, scoped);
      b.zip = scoped;
      return b;
    }
    if (name.endsWith('.paprikarecipes') || zip.names.some((n) => n.endsWith('.paprikarecipe'))) {
      const b = emptyBundle('paprika');
      const files = zip.names.filter((n) => n.endsWith('.paprikarecipe'));
      for (const [i, n] of files.entries()) {
        progress(`Reading Paprika recipe ${i + 1} of ${files.length}…`);
        try {
          let bytes = await zip.bytes(n);
          if (isGzip(bytes)) bytes = await gunzip(bytes);
          const p = JSON.parse(td.decode(bytes));
          const r = fromPaprikaRecipe(p);
          b.recipes.push(r);
          if (p.photo_data) b.images.push({ recipe: r.id, data: p.photo_data, type: 'image/jpeg' });
          else if (p.image_url) b.images.push({ recipe: r.id, url: p.image_url });
        } catch (e) { b.warnings.push(`${n}: ${e.message}`); }
      }
      return b;
    }
    const inner = zip.names.filter((n) => n.endsWith('.zip'));
    if (inner.length) {
      // Tandoor: a zip of zips, each with recipe.json and image.*
      const b = emptyBundle('tandoor');
      for (const [i, n] of inner.entries()) {
        progress(`Reading Tandoor recipe ${i + 1} of ${inner.length}…`);
        try {
          const z = await openZip(await zip.blob(n));
          const j = z.names.find((x) => x.endsWith('recipe.json'));
          if (!j) continue;
          const r = fromTandoor(await z.json(j));
          b.recipes.push(r);
          const img = z.names.find((x) => /image\.(jpe?g|png|webp)$/i.test(x));
          if (img) b.images.push({ recipe: r.id, blob: await z.blob(img, `image/${img.split('.').pop().replace('jpg', 'jpeg')}`) });
        } catch (e) { b.warnings.push(`${n}: ${e.message}`); }
      }
      return b;
    }
    // Nextcloud Cookbook (folders with recipe.json + full.jpg), or any zip of JSON/HTML recipes.
    const b = emptyBundle('files');
    const files = zip.names.filter((n) => /\.(json|html?)$/i.test(n) && !/(^|\/)__MACOSX\//.test(n));
    for (const [i, n] of files.entries()) {
      progress(`Reading ${i + 1} of ${files.length}…`);
      try {
        const text = await zip.text(n);
        const id = fileId('file', n.replace(/\/recipe\.json$/i, ''));
        let got = null;
        if (/\.json$/i.test(n)) got = jsonRecipe(JSON.parse(text), id);
        else { const d = recipeFromHtml(text); if (d && d.name) got = { recipe: draftRecipe(d, id), imageUrl: d.imageUrl }; }
        if (!got) continue;
        const r = got.recipe;
        b.recipes.push(r);
        const dir = n.includes('/') ? n.slice(0, n.lastIndexOf('/') + 1) : '';
        const img = zip.names.find((x) => x.startsWith(dir) && /(full|image|photo|cover)[^/]*\.(jpe?g|png|webp)$/i.test(x.slice(dir.length)));
        if (img && dir) b.images.push({ recipe: r.id, blob: await zip.blob(img, `image/${img.split('.').pop().replace('jpg', 'jpeg')}`) });
        else if (got.imageUrl) b.images.push({ recipe: r.id, url: got.imageUrl });
      } catch (e) { b.warnings.push(`${n}: ${e.message}`); }
    }
    if (!b.recipes.length) throw new Error('No recipes found in that zip. For Mealie, use a backup made in Mealie\'s Settings > Backups.');
    return b;
  }
  const text = await file.text();
  if (name.endsWith('.csv')) {
    const b = emptyBundle('csv');
    parseCsv(text).forEach((row, n) => {
      const { recipe, imageUrl } = fromPlanToEat(row, n);
      if (!recipe.name || recipe.name === 'Untitled recipe') return;
      b.recipes.push(recipe);
      if (imageUrl) b.images.push({ recipe: recipe.id, url: imageUrl });
    });
    if (!b.recipes.length) throw new Error('No recipes found in that CSV (it needs a Title column).');
    return b;
  }
  if (/^\s*[[{]/.test(text)) {
    const j = JSON.parse(text);
    if (j.format === 'chow-export') return fromChowExport(j);
    if (j.recipes && j.recipes.length && j.recipes[0].ingredients && typeof j.recipes[0].ingredients[0] === 'object') return fromChowExport(j);
    const b = emptyBundle('json');
    for (const [n, item] of (Array.isArray(j) ? j : [j]).entries()) {
      const got = jsonRecipe(item, fileId('json', `${n}-${(item && item.name) || ''}`));
      if (!got) continue;
      b.recipes.push(got.recipe);
      if (got.imageUrl) b.images.push({ recipe: got.recipe.id, url: got.imageUrl });
    }
    if (!b.recipes.length) throw new Error('No recipes found in that file');
    return b;
  }
  if (/<html|<body|itemtype|application\/ld\+json/i.test(text)) {
    const draft = recipeFromHtml(text);
    if (!draft) throw new Error('No recipe found in that page');
    const b = emptyBundle('html');
    const r = draftRecipe(draft, fileId('html', draft.name));
    b.recipes.push(r);
    if (draft.imageUrl) b.images.push({ recipe: r.id, url: draft.imageUrl });
    return b;
  }
  throw new Error('Satchel doesn\'t know that kind of file yet');
}

// One JSON recipe (schema.org, or a Tandoor recipe.json) -> { recipe, imageUrl } or null.
function jsonRecipe(j, id) {
  if (!j || typeof j !== 'object') return null;
  if (j.name && Array.isArray(j.steps) && j.steps[0] && 'instruction' in j.steps[0]) return { recipe: { ...fromTandoor(j), id } };
  const rec = findRecipe(j) || (j.recipeIngredient ? j : null);
  if (!rec) return null;
  const draft = fromSchema(rec);
  if (!draft || !draft.name) return null;
  return { recipe: draftRecipe(draft, id), imageUrl: draft.imageUrl };
}

function fromChowExport(j) {
  const b = emptyBundle('chow');
  b.labels = j.labels || []; b.units = j.units || []; b.foods = j.foods || []; b.orgs = j.orgs || []; b.cookbooks = j.cookbooks || [];
  b.recipes = (j.recipes || []).map((r) => ({ ...r }));
  return b;
}

// ---------- Sending ----------

const RECIPES_PER_BATCH = 25;

// bundle -> server. opts: { household, api, progress, skipImages, scrape }
// Units the library already has (the starter teaspoon, cup, gram…) are used instead of making a
// second unit of the same name: the bundle's references are pointed at the existing ones.
async function sameUnits(bundle, api) {
  if (!bundle.units || !bundle.units.length) return bundle.units || [];
  let have = [];
  try { have = (await api('GET', '/api/v1/sync')).units || []; } catch { return bundle.units; }
  const byName = new Map();
  for (const u of have) {
    const info = unitInfo(u);
    for (const n of [u.name, u.plural, u.abbrev]) if (n) byName.set(String(n).trim().toLowerCase(), u.id);
    if (info) byName.set(`base:${info.key}`, u.id);
  }
  const ids = new Set(have.map((u) => u.id));
  const swap = new Map();
  const keep = [];
  for (const u of bundle.units) {
    if (ids.has(u.id)) { keep.push(u); continue; }
    const info = unitInfo(u);
    const hit = byName.get(String(u.name || '').trim().toLowerCase()) || (info && byName.get(`base:${info.key}`));
    if (hit) swap.set(u.id, hit); else keep.push(u);
  }
  if (!swap.size) return bundle.units;
  const fix = (x) => { if (x && x.unit && swap.has(x.unit)) x.unit = swap.get(x.unit); };
  for (const r of bundle.recipes) for (const i of r.ingredients || []) fix(i);
  for (const l of bundle.lists || []) for (const i of l.items || []) fix(i);
  return keep;
}

export async function runImport(bundle, { household, api, progress = () => {}, shrink }) {
  const totals = {};
  const add = (done) => { for (const [k, v] of Object.entries(done || {})) totals[k] = (totals[k] || 0) + v; };
  const send = (part) => api('POST', '/api/v1/import/batch', { household, source: bundle.source, ...part });

  progress('Sending ingredients, units and organisers…');
  const units = await sameUnits(bundle, api);
  const base = { labels: bundle.labels, units, foods: bundle.foods, orgs: bundle.orgs };
  // Big libraries: foods in slices so one request stays small.
  for (let i = 0; i < Math.max(1, base.foods.length); i += 400) {
    const r = await send({ ...(i === 0 ? base : {}), foods: base.foods.slice(i, i + 400) });
    add(r.done);
  }
  const fresh = new Set();
  const recipes = bundle.recipes.map((r) => ({ ...r, household }));
  for (let i = 0; i < recipes.length; i += RECIPES_PER_BATCH) {
    progress(`Sending recipes ${i + 1}–${Math.min(i + RECIPES_PER_BATCH, recipes.length)} of ${recipes.length}…`);
    const r = await send({ recipes: recipes.slice(i, i + RECIPES_PER_BATCH) });
    add(r.done);
    for (const x of r.recipes || []) if (!x.image) fresh.add(x.id);
  }
  progress('Sending cookbooks, ratings, comments and the timeline…');
  const chunks = (arr, n) => { const out = []; for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n)); return out; };
  add((await send({ cookbooks: bundle.cookbooks, rules: bundle.rules })).done);
  for (const c of chunks(bundle.userRecipes, 300)) add((await send({ userRecipes: c })).done);
  for (const c of chunks(bundle.comments, 200)) add((await send({ comments: c })).done);
  for (const c of chunks(bundle.timeline, 200)) add((await send({ timeline: c })).done);
  for (const c of chunks(bundle.plans, 100)) add((await send({ plans: c })).done);
  for (const l of bundle.lists) add((await send({ lists: [l] })).done);

  // Pictures: only for recipes that have none yet (so a second run doesn't upload again).
  const imgs = bundle.images.filter((x) => fresh.has(x.recipe));
  let n = 0;
  totals.images = 0;
  for (const im of imgs) {
    progress(`Uploading pictures ${++n} of ${imgs.length}…`);
    try {
      if (im.url) { await api('POST', `/api/v1/recipes/${encodeURIComponent(im.recipe)}/image-url`, { url: im.url }); totals.images++; continue; }
      let blob = im.blob || null;
      if (im.path) blob = await bundle.zip.blob(im.path, 'image/webp');
      if (im.data) blob = new Blob([Uint8Array.from(atob(im.data), (c) => c.charCodeAt(0))], { type: im.type || 'image/jpeg' });
      if (!blob) continue;
      if (blob.size > 1.5e6 && shrink) blob = await shrink(blob);
      await api('PUT', `/api/v1/recipes/${encodeURIComponent(im.recipe)}/image`, blob, { type: blob.type || 'image/webp' });
      totals.images++;
    } catch (e) {
      if (e.code === 'paused') { bundle.warnings.push(`Pictures stopped: ${e.message}`); break; }
      bundle.warnings.push(`Picture for ${im.recipe}: ${e.message}`);
    }
  }
  const assets = (bundle.assets || []).filter((x) => fresh.has(x.recipe));
  n = 0;
  for (const a of assets) {
    progress(`Uploading recipe files ${++n} of ${assets.length}…`);
    try {
      const blob = await bundle.zip.blob(a.path);
      if (blob && blob.size < 15e6) { await api('POST', `/api/v1/recipes/${encodeURIComponent(a.recipe)}/assets?name=${encodeURIComponent(a.name)}`, blob, { type: guessType(a.path) }); totals.files = (totals.files || 0) + 1; }
    } catch (e) { bundle.warnings.push(`File ${a.name}: ${e.message}`); }
  }
  return { totals, warnings: bundle.warnings };
}

function guessType(p) {
  const ext = p.split('.').pop().toLowerCase();
  return { pdf: 'application/pdf', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', txt: 'text/plain', md: 'text/markdown' }[ext] || 'application/octet-stream';
}

// Counts to show before importing.
export function describe(b) {
  const parts = [[b.recipes.length, 'recipe'], [b.images.length, 'picture'], [b.foods.length, 'ingredient'], [b.units.length, 'unit'], [b.orgs.length, 'category, tag and tool', true], [b.cookbooks.length, 'cookbook'], [b.plans.length, 'meal plan entry', false, 'meal plan entries'], [b.lists.length, 'shopping list'], [b.comments.length, 'comment'], [b.timeline.length, 'timeline event'], [b.userRecipes.length, 'rating and favourite', true]];
  return parts.filter(([n]) => n).map(([n, w, fixed, plural]) => `${n} ${n === 1 || fixed ? w : plural || `${w}s`}`).join(', ');
}
