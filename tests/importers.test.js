// Imports: a Mealie backup zip (made here with the shape Mealie's Settings > Backups uses),
// read in "the browser" (importers.js runs in Node too) and sent to the Worker.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deflateRawSync, gzipSync } from 'node:zlib';
import { freshEnv, client } from './helpers.js';
import { readImport, runImport, mealieQuery, parseCsv, describe } from '../public/assets/importers.js';
import { openZip } from '../public/assets/zip.js';

// A small zip writer (deflate) for test files.
function makeZip(files) {
  const enc = new TextEncoder();
  const locals = [];
  const central = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const data = typeof content === 'string' ? enc.encode(content) : content;
    const comp = deflateRawSync(data);
    const nameB = enc.encode(name);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(8, 8);
    lh.writeUInt32LE(0, 14); lh.writeUInt32LE(comp.length, 18); lh.writeUInt32LE(data.length, 22); lh.writeUInt16LE(nameB.length, 26);
    locals.push(lh, nameB, comp);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(8, 10);
    ch.writeUInt32LE(comp.length, 20); ch.writeUInt32LE(data.length, 24); ch.writeUInt16LE(nameB.length, 28); ch.writeUInt32LE(offset, 42);
    central.push(ch, nameB);
    offset += 30 + nameB.length + comp.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(Object.keys(files).length, 8); end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

const R1 = '6b1f2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
const R2 = '7c2a3b4c-5d6e-4f70-8192-a3b4c5d6e7f8';
const FLOUR = 'aaaaaaaa-0000-4000-8000-000000000001';
const EGG = 'aaaaaaaa-0000-4000-8000-000000000002';
const CUP = 'bbbbbbbb-0000-4000-8000-000000000001';
const BAKING = 'cccccccc-0000-4000-8000-000000000001';
const DINNER = 'dddddddd-0000-4000-8000-000000000001';
const QUICK = 'eeeeeeee-0000-4000-8000-000000000001';
const WHISK = 'ffffffff-0000-4000-8000-000000000001';
const USER = '11111111-0000-4000-8000-000000000001';
const LIST = '22222222-0000-4000-8000-000000000001';

// Mealie stores ids as 32-hex in SQLite; some dumps keep the dashes. Mix both.
const hex = (u) => u.replace(/-/g, '');
const DB = {
  alembic_version: [{ version_num: 'abc' }],
  users: [{ id: hex(USER), email: 'Owner@Example.com', full_name: 'Adrian', username: 'adrian' }],
  multi_purpose_labels: [{ id: BAKING, name: 'Baking', color: '#ffaa00' }],
  ingredient_units: [{ id: hex(CUP), name: 'cup', plural_name: 'cups', abbreviation: 'c', use_abbreviation: false, fraction: true }],
  ingredient_units_aliases: [{ unit_id: hex(CUP), name: 'cupful' }],
  ingredient_foods: [{ id: hex(FLOUR), name: 'flour', label_id: hex(BAKING) }, { id: EGG, name: 'egg', plural_name: 'eggs' }],
  households_to_ingredient_foods: [{ household_id: 'h', food_id: hex(EGG) }],
  categories: [{ id: DINNER, name: 'Dinner', slug: 'dinner' }],
  tags: [{ id: QUICK, name: 'Quick', slug: 'quick' }],
  tools: [{ id: WHISK, name: 'Whisk', slug: 'whisk' }],
  recipes: [
    { id: hex(R1), slug: 'pancakes', name: 'Pancakes', description: 'Fluffy', recipe_yield: '8 pancakes', recipe_servings: 4, prep_time: '10 minutes', perform_time: '20 minutes', total_time: '30 minutes', org_url: 'https://example.com/pancakes', rating: 4, last_made: '2026-11-01T08:00:00', created_at: '2026-01-02T03:04:05', user_id: hex(USER) },
    { id: R2, slug: 'toast', name: 'Toast', description: '', recipe_yield: '', total_time: 'PT5M', user_id: hex(USER) },
  ],
  recipes_ingredients: [
    { id: 1, position: 0, recipe_id: hex(R1), title: 'Batter', note: 'sifted', unit_id: hex(CUP), food_id: hex(FLOUR), quantity: 1.5, original_text: '1 1/2 cups flour, sifted', reference_id: 'r-1' },
    { id: 2, position: 1, recipe_id: hex(R1), note: '', food_id: hex(EGG), quantity: 2, original_text: '2 eggs', reference_id: 'r-2' },
    { id: 3, position: 2, recipe_id: hex(R1), note: 'a pinch of salt', quantity: 0, disable_amount: true, reference_id: 'r-3' },
    { id: 4, position: 0, recipe_id: R2, note: '2 slices of bread', quantity: 0, disable_amount: true },
  ],
  recipe_instructions: [
    { id: 'i-1', recipe_id: hex(R1), position: 0, title: '', text: 'Whisk everything.' },
    { id: 'i-2', recipe_id: hex(R1), position: 1, title: 'Cook', text: 'Fry 2 minutes a side.' },
    { id: 'i-3', recipe_id: R2, position: 0, text: 'Toast it.' },
  ],
  recipe_ingredient_ref_link: [{ instruction_id: 'i-1', reference_id: 'r-1' }, { instruction_id: 'i-1', reference_id: 'r-2' }],
  recipe_nutrition: [{ recipe_id: hex(R1), calories: '250', protein_content: '8 g' }],
  recipe_settings: [{ recipe_id: hex(R1), public: false, show_nutrition: true, show_assets: false, landscape_view: false, disable_comments: false, locked: false }],
  notes: [{ recipe_id: hex(R1), title: 'Tip', text: 'Rest the batter.' }],
  recipes_to_categories: [{ recipe_id: hex(R1), category_id: hex(DINNER) }],
  recipes_to_tags: [{ recipe_id: hex(R1), tag_id: QUICK }],
  recipes_to_tools: [{ recipe_id: hex(R1), tool_id: hex(WHISK) }],
  users_to_recipes: [{ user_id: hex(USER), recipe_id: hex(R1), rating: 5, is_favorite: true }],
  recipe_comments: [{ id: '33333333-0000-4000-8000-000000000001', recipe_id: hex(R1), user_id: hex(USER), text: 'So good', created_at: '2026-02-01T00:00:00' }],
  recipe_timeline_events: [{ id: '44444444-0000-4000-8000-000000000001', recipe_id: hex(R1), user_id: hex(USER), subject: 'Made it', event_type: 'info', event_message: 'Sunday', timestamp: '2026-03-01T09:00:00' }],
  cookbooks: [{ id: '55555555-0000-4000-8000-000000000001', name: 'Quick dinners', slug: 'quick-dinners', position: 1, public: false, query_filter_string: `recipe_category.id IN ["${DINNER}"] AND tags.id CONTAINS ALL ["${QUICK}"]` }],
  group_meal_plans: [{ id: 7, date: '2026-12-14', entry_type: 'dinner', recipe_id: hex(R1), title: '', text: '' }, { id: 8, date: '2026-12-15', entry_type: 'lunch', title: 'Leftovers', text: '' }],
  group_meal_plan_rules: [{ id: '66666666-0000-4000-8000-000000000001', day: 'friday', entry_type: 'dinner', query_filter_string: `tags.id IN ["${QUICK}"]` }],
  shopping_lists: [{ id: hex(LIST), name: 'Weekly' }],
  shopping_list_items: [
    { id: '77777777-0000-4000-8000-000000000001', shopping_list_id: hex(LIST), position: 0, checked: false, quantity: 2, food_id: hex(EGG), note: '', label_id: null },
    { id: '77777777-0000-4000-8000-000000000002', shopping_list_id: hex(LIST), position: 1, checked: true, quantity: 1, note: 'Dish soap', disable_amount: true },
  ],
  shopping_lists_multi_purpose_labels: [{ shopping_list_id: hex(LIST), label_id: BAKING, position: 0 }],
};
const WEBP = Buffer.from('UklGRiQAAABXRUJQVlA4IBgAAAAwAQCdASoBAAEAAwA0JaQAA3AA/vuUAAA=', 'base64');

test('Mealie query filters become Chow queries', () => {
  const q = mealieQuery(`recipe_category.id IN ["${hex(DINNER)}"] AND tags.id CONTAINS ALL ["a", "b"] AND tools.id NOT IN ["x"]`);
  assert.deepEqual(q.categories, [DINNER]);
  assert.deepEqual(q.tags, ['a', 'b']);
  assert.deepEqual(q.tools, []);
  assert.equal(q.all, true);
});

test('the zip reader opens deflated files', async () => {
  const z = await openZip(new Blob([makeZip({ 'a.txt': 'hello', 'dir/b.json': '{"x":1}' })]));
  assert.deepEqual(z.names.sort(), ['a.txt', 'dir/b.json']);
  assert.equal(await z.text('a.txt'), 'hello');
  assert.deepEqual(await z.json('dir/b.json'), { x: 1 });
});

test('a Mealie backup imports everything, and a second run updates instead of doubling', async () => {
  const env = freshEnv();
  const call = client(env);
  const me = await call('GET', '/api/v1/me');
  const household = me.data.households[0].id;
  const zipBytes = makeZip({ 'database.json': JSON.stringify(DB), [`data/recipes/${R1}/images/original.webp`]: WEBP });
  const file = new File([zipBytes], 'mealie_2026.12.12.zip', { type: 'application/zip' });
  const b = await readImport(file);
  assert.equal(b.source, 'mealie');
  assert.equal(b.recipes.length, 2);
  assert.equal(b.images.length, 1);
  assert.match(describe(b), /2 recipes, 1 picture/);
  const pancakes = b.recipes.find((r) => r.name === 'Pancakes');
  assert.equal(pancakes.id, R1);
  assert.equal(pancakes.prepMin, 10);
  assert.equal(pancakes.totalMin, 30);
  assert.equal(pancakes.ingredients[0].food, FLOUR);
  assert.equal(pancakes.ingredients[0].unit, CUP);
  assert.equal(pancakes.ingredients[0].title, 'Batter');
  assert.equal(pancakes.ingredients[2].original, 'a pinch of salt');
  assert.deepEqual(pancakes.steps[0].ingredients, ['r-1', 'r-2']);
  assert.deepEqual(pancakes.categories, [DINNER]);

  // The test client stands in for the browser's api().
  const api = async (method, path, body, opts = {}) => {
    let payload = body;
    if (body instanceof Blob) payload = new Uint8Array(await body.arrayBuffer());
    const r = await call(method, path, payload, opts.type ? { 'content-type': opts.type } : {});
    if (r.status >= 400) { const e = new Error(r.data.error || r.status); e.status = r.status; e.code = r.data.code; throw e; }
    return r.data;
  };
  const res = await runImport(b, { household, api });
  assert.equal(res.totals.recipes, 2);
  assert.equal(res.totals.images, 1);
  assert.equal(res.totals.plans, 2);
  assert.deepEqual(res.warnings, []);

  const sync = (await call('GET', '/api/v1/sync')).data;
  assert.equal(sync.recipes.length, 2);
  const p = sync.recipes.find((r) => r.id === R1);
  assert.ok(p.image, 'picture uploaded');
  assert.equal(sync.foods.find((f) => f.id === EGG).on_hand, 1);
  assert.equal(sync.foods.find((f) => f.id === FLOUR).label, BAKING);
  assert.equal(sync.units[0].abbrev !== undefined, true);
  assert.equal(sync.mine.find((m) => m.recipe === R1).favourite, true);
  assert.equal(sync.cookbooks[0].query.all, true);

  const full = (await call('GET', `/api/v1/recipes/${R1}`)).data;
  assert.equal(full.recipe.nutrition.calories, '250');
  assert.equal(full.recipe.notes[0].text, 'Rest the batter.');
  assert.equal(full.comments.length, 1);
  assert.equal(full.comments[0].email, 'owner@example.com');

  const plans = (await call('GET', `/api/v1/plans?household=${household}&from=2026-12-14&to=2026-12-15`)).data.plans;
  assert.equal(plans.length, 2);
  assert.equal(plans.find((x) => x.type === 'lunch').title, 'Leftovers');
  const lists = (await call('GET', `/api/v1/lists?household=${household}`)).data.lists;
  assert.equal(lists.length, 1);
  const items = (await call('GET', `/api/v1/lists/${lists[0].id}`)).data.items;
  assert.equal(items.length, 2);
  assert.equal(items.find((i) => i.food === EGG).quantity, 2);

  // Again: nothing doubles, and the picture is not sent twice.
  const again = await runImport(await readImport(file), { household, api });
  assert.equal(again.totals.images, 0);
  const sync2 = (await call('GET', '/api/v1/sync')).data;
  assert.equal(sync2.recipes.length, 2);
  assert.equal((await call('GET', `/api/v1/plans?household=${household}&from=2026-12-14&to=2026-12-15`)).data.plans.length, 2);
  assert.equal((await call('GET', `/api/v1/recipes/${R1}`)).data.comments.length, 1);
});

test('Paprika and Plan to Eat files become recipes', async () => {
  const pap = gzipSync(JSON.stringify({ uid: 'P-1', name: 'Soup', ingredients: '2 cups stock\n1 onion', directions: 'Chop.\n\nSimmer 20 minutes.', servings: '4', categories: ['Dinner'], rating: 5, photo_data: WEBP.toString('base64') }));
  const b = await readImport(new File([makeZip({ 'Soup.paprikarecipe': pap })], 'export.paprikarecipes'));
  assert.equal(b.source, 'paprika');
  assert.equal(b.recipes[0].name, 'Soup');
  assert.equal(b.recipes[0].ingredients.length, 2);
  assert.equal(b.recipes[0].steps.length, 2);
  assert.deepEqual(b.recipes[0].categoriesNames, ['Dinner']);
  assert.equal(b.images.length, 1);

  const rows = parseCsv('Title,Ingredients,Directions,Tags\n"Salad","1 lettuce\n2 tomatoes","Toss, then serve.",quick\n');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].ingredients, '1 lettuce\n2 tomatoes');
  const c = await readImport(new File(['Title,Ingredients,Directions,Tags\n"Salad","1 lettuce\n2 tomatoes","Toss, then serve.",quick\n'], 'plantoeat.csv'));
  assert.equal(c.recipes[0].name, 'Salad');
  assert.deepEqual(c.recipes[0].tagsNames, ['quick']);
});

test('a zip of recipe web pages (Recipe Keeper style) and Nextcloud folders', async () => {
  const page = '<html><head><script type="application/ld+json">{"@context":"https://schema.org","@type":"Recipe","name":"Scones","recipeIngredient":["2 cups flour"],"recipeInstructions":"Mix. Bake."}</script></head><body></body></html>';
  const next = JSON.stringify({ '@type': 'Recipe', name: 'Pesto', recipeIngredient: ['1 bunch basil'], recipeInstructions: ['Blend.'] });
  const b = await readImport(new File([makeZip({ 'recipes/scones.html': page, 'Pesto/recipe.json': next, 'Pesto/full.jpg': WEBP })], 'cookbook.zip'));
  assert.deepEqual(b.recipes.map((r) => r.name).sort(), ['Pesto', 'Scones']);
  assert.equal(b.images.length, 1);
});

test('Mealie text-only ingredients are read into amounts, and times fall back to prep + cook', async () => {
  const id = '11111111-2222-3333-4444-555555555555';
  const db = {
    recipes: [{ id, name: 'Tikka', prep_time: '30 mins', perform_time: '50 mins', total_time: null, recipe_servings: 4 }],
    ingredient_units: [{ id: 'aaaaaaaa-0000-0000-0000-000000000001', name: 'cup', plural_name: null, use_abbreviation: false, fraction: true }],
    ingredient_foods: [{ id: 'bbbbbbbb-0000-0000-0000-000000000001', name: 'yogurt ' }],
    recipes_ingredients: [
      { id: 1, recipe_id: id, position: 0, note: '2 cups yogurt', food_id: null, unit_id: null, quantity: 0 },
      { id: 2, recipe_id: id, position: 1, note: '1 cup all-purpose flour', food_id: null, unit_id: null, quantity: 0 },
      { id: 3, recipe_id: id, position: 2, note: 'salt to taste', food_id: null, unit_id: null, quantity: 0 },
    ],
  };
  const b = await readImport(new File([makeZip({ 'database.json': JSON.stringify(db) })], 'mealie.zip'));
  const r = b.recipes[0];
  assert.equal(r.totalMin, 80);
  assert.equal(r.ingredients[0].quantity, 2);
  assert.equal(r.ingredients[0].food, 'bbbbbbbb-0000-0000-0000-000000000001');
  assert.equal(r.ingredients[0].original, '2 cups yogurt');
  assert.equal(r.ingredients[1].foodText, 'all-purpose flour', 'the whole phrase stays the food');
  assert.equal(r.ingredients[2].quantity, null, 'no amount: left as text');
  assert.equal(r.ingredients[2].note, 'salt to taste');
});
