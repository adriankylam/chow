// The Mealie-compatible API, called the way Home Assistant's Mealie integration (aiomealie)
// calls it: Bearer token, no Access cookie, Mealie paths and field names.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handle } from '../src/worker.js';
import { freshEnv, client, PANCAKES } from './helpers.js';

async function setup() {
  const env = freshEnv();
  const call = client(env);
  const me = (await call('GET', '/api/v1/me')).data;
  const household = me.households[0].id;
  const recipe = (await call('POST', '/api/v1/recipes', { ...PANCAKES, household })).data.recipe;
  const tok = (await call('POST', '/api/v1/tokens', { name: 'Home Assistant', household })).data.token;
  // Home Assistant: no Access, no x-chow header, not localhost.
  const ha = async (method, path, body) => {
    const init = { method, headers: { authorization: `Bearer ${tok}`, accept: 'application/json' } };
    if (body !== undefined) { init.body = JSON.stringify(body); init.headers['content-type'] = 'application/json'; }
    const waits = [];
    const res = await handle(new Request(`https://chow.example.com${path}`, init), env, { waitUntil: (p) => waits.push(p) });
    await Promise.all(waits);
    const text = await res.text();
    let data; try { data = JSON.parse(text); } catch { data = text; }
    return { status: res.status, data };
  };
  return { env, call, household, recipe, tok, ha };
}

test('Home Assistant can sign in with a token and read who it is', async () => {
  const { ha, household } = await setup();
  const about = await ha('GET', '/api/app/about');
  assert.equal(about.status, 200);
  assert.match(about.data.version, /^v3\./);
  const me = await ha('GET', '/api/users/self');
  assert.equal(me.status, 200);
  assert.equal(me.data.householdId, household);
  assert.ok(me.data.groupId);
  const stats = await ha('GET', '/api/households/statistics');
  assert.equal(stats.data.totalRecipes, 1);
});

test('a wrong or missing token is refused', async () => {
  const { env } = await setup();
  const res = await handle(new Request('https://chow.example.com/api/users/self', { headers: { authorization: 'Bearer chk_wrongwrongwrongwrongwrong' } }), env, { waitUntil() {} });
  assert.equal(res.status, 401);
  const res2 = await handle(new Request('https://chow.example.com/api/households/mealplans'), env, { waitUntil() {} });
  assert.equal(res2.status, 401);
});

test('meal plans: today, a range, add, random, change and delete (whole-number ids)', async () => {
  const { ha, recipe } = await setup();
  const add = await ha('POST', '/api/households/mealplans', { date: '2026-12-20', entryType: 'dinner', recipeId: recipe.id });
  assert.equal(add.status, 201);
  assert.equal(typeof add.data.id, 'number');
  assert.equal(add.data.recipe.slug, recipe.slug);
  const note = await ha('POST', '/api/households/mealplans', { date: '2026-12-21', entryType: 'lunch', title: 'Leftovers' });
  assert.equal(note.data.title, 'Leftovers');
  const range = await ha('GET', '/api/households/mealplans?start_date=2026-12-20&end_date=2026-12-21');
  assert.equal(range.data.items.length, 2);
  assert.equal(range.data.items[0].entryType, 'dinner');
  const rnd = await ha('POST', '/api/households/mealplans/random', { date: '2026-12-22', entryType: 'dinner' });
  assert.equal(rnd.status, 201);
  const put = await ha('PUT', `/api/households/mealplans/${note.data.id}`, { date: '2026-12-23', entryType: 'lunch', title: 'Takeaway' });
  assert.equal(put.data.date, '2026-12-23');
  assert.equal((await ha('DELETE', `/api/households/mealplans/${note.data.id}`)).status, 200);
  assert.equal((await ha('GET', '/api/households/mealplans?start_date=2026-12-20&end_date=2026-12-31')).data.items.length, 2);
  assert.ok(Array.isArray((await ha('GET', '/api/households/mealplans/today')).data));
});

test('shopping: lists, items by queryFilter, add, tick, delete, and a recipe onto the list', async () => {
  const { ha, recipe } = await setup();
  const list = await ha('POST', '/api/households/shopping/lists', { name: 'Groceries' });
  assert.equal(list.status, 201);
  const lists = await ha('GET', '/api/households/shopping/lists');
  assert.equal(lists.data.items.length, 1);
  const add = await ha('POST', '/api/households/shopping/items', { shoppingListId: list.data.id, note: 'Bananas', quantity: 6 });
  assert.equal(add.status, 201);
  const item = add.data.createdItems[0];
  assert.equal(item.note, 'Bananas');
  assert.equal(item.shoppingListId, list.data.id);
  const items = await ha('GET', `/api/households/shopping/items?queryFilter=shoppingListId=${list.data.id}&perPage=-1`);
  assert.equal(items.data.items.length, 1);
  const tick = await ha('PUT', `/api/households/shopping/items/${item.id}`, { ...item, checked: true });
  assert.equal(tick.data.updatedItems[0].checked, true);
  assert.equal((await ha('DELETE', `/api/households/shopping/items/${item.id}`)).status, 200);
  const withRecipe = await ha('POST', `/api/households/shopping/lists/${list.data.id}/recipe/${recipe.id}`, {});
  assert.equal(withRecipe.data.listItems.length, 4);
});

test('recipes: list, one by slug, and the parser', async () => {
  const { ha, recipe } = await setup();
  const all = await ha('GET', '/api/recipes?page=1&perPage=50');
  assert.equal(all.data.items[0].slug, recipe.slug);
  const one = await ha('GET', `/api/recipes/${recipe.slug}`);
  assert.equal(one.data.name, 'Pancakes');
  assert.equal(one.data.recipeIngredient.length, 4);
  assert.equal(one.data.recipeInstructions.length, 2);
  const parsed = await ha('POST', '/api/parser/ingredient', { ingredient: '2 cups plain flour, sifted' });
  assert.equal(parsed.data.ingredient.quantity, 2);
});

test('a viewer can\'t make a token, a cook\'s token can\'t delete recipes', async () => {
  const { env, call, household, recipe } = await setup();
  assert.equal((await call('POST', `/api/v1/households/${household}/members`, { email: 'viewer@example.com', role: 'viewer' })).status, 201);
  assert.equal((await call('POST', `/api/v1/households/${household}/members`, { email: 'cook@example.com', role: 'cook' })).status, 201);
  const v = client(env, 'viewer@example.com');
  assert.equal((await v('POST', '/api/v1/tokens', { household })).status, 403);
  const c = client(env, 'cook@example.com');
  const tok = (await c('POST', '/api/v1/tokens', { household })).data.token;
  const res = await handle(new Request(`https://chow.example.com/api/recipes/${recipe.slug}`, { method: 'DELETE', headers: { authorization: `Bearer ${tok}` } }), env, { waitUntil() {} });
  assert.equal(res.status, 403);
});
