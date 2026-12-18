import { test } from 'node:test';
import assert from 'node:assert/strict';
import { freshEnv, client, PANCAKES } from './helpers.js';

async function setup() {
  const env = freshEnv();
  const api = client(env);
  return { env, api };
}

test('me: the owner gets the default household and starter units', async () => {
  const { api } = await setup();
  const me = await api('GET', '/api/v1/me');
  assert.equal(me.status, 200);
  assert.equal(me.data.user.admin, true);
  assert.equal(me.data.households[0].id, 'home');
  assert.equal(me.data.households[0].role, 'owner');
  const s = await api('GET', '/api/v1/sync');
  assert.ok(s.data.units.length > 20);
  assert.ok(s.data.units.some((u) => u.name === 'cup'));
});

test('recipes: create with typed names, sync, update, rate, delete', async () => {
  const { api } = await setup();
  const c = await api('POST', '/api/v1/recipes', PANCAKES);
  assert.equal(c.status, 201, JSON.stringify(c.data));
  const r = c.data.recipe;
  assert.equal(r.slug, 'pancakes');
  assert.equal(r.ingredients.length, 4);
  assert.ok(r.ingredients.every((i) => i.food), 'foods were made');
  assert.ok(r.ingredients[0].unit, 'cup unit found');
  assert.equal(r.categories.length, 1);
  assert.equal(r.tags.length, 2);

  const s1 = await api('GET', '/api/v1/sync');
  assert.equal(s1.data.recipes.length, 1);
  assert.ok(s1.data.foods.some((f) => f.name === 'plain flour'));
  assert.equal(s1.data.recipes[0].foods.length, 4);
  const since = s1.data.rev;

  const u = await api('PUT', `/api/v1/recipes/${r.id}`, { ...r, name: 'Weekend pancakes', rev: r.rev });
  assert.equal(u.status, 200);
  assert.equal(u.data.recipe.slug, 'weekend-pancakes');
  const stale = await api('PUT', `/api/v1/recipes/${r.id}`, { ...r, rev: r.rev });
  assert.equal(stale.status, 409);

  const s2 = await api('GET', `/api/v1/sync?since=${since}`);
  assert.equal(s2.data.recipes.length, 1);
  assert.equal(s2.data.recipes[0].name, 'Weekend pancakes');
  assert.equal(s2.data.foods.length, 0);

  const m = await api('PUT', `/api/v1/recipes/${r.id}/mine`, { rating: 4.5, favourite: true });
  assert.deepEqual(m.data, { favourite: true, rating: 4.5 });
  const g = await api('GET', '/api/v1/recipes/weekend-pancakes');
  assert.equal(g.data.recipe.rating, 4.5);
  assert.equal(g.data.favourite, true);

  const d = await api('DELETE', `/api/v1/recipes/${r.id}`);
  assert.equal(d.status, 200);
  const s3 = await api('GET', `/api/v1/sync?since=${since}`);
  assert.deepEqual(s3.data.gone, [{ kind: 'recipe', id: r.id }]);
});

test('roles: a cook can plan and shop but not edit recipes; strangers are refused', async () => {
  const { env, api } = await setup();
  const r = (await api('POST', '/api/v1/recipes', PANCAKES)).data.recipe;
  const inv = await api('POST', '/api/v1/households/home/members', { email: 'sam@example.com', role: 'cook', name: 'Sam' });
  assert.equal(inv.status, 201);
  assert.match(inv.data.message, /Satchel/);
  const sam = client(env, 'sam@example.com');
  assert.equal((await sam('PUT', `/api/v1/recipes/${r.id}`, { ...r, name: 'x' })).status, 403);
  const p = await sam('POST', '/api/v1/plans', { day: '2026-12-14', type: 'dinner', recipe: r.id });
  assert.equal(p.status, 201);
  assert.equal(p.data.plan.num, 1);
  const stranger = client(env, 'nobody@example.com');
  assert.equal((await stranger('GET', '/api/v1/sync')).status, 403);
  const members = await api('GET', '/api/v1/households/home/members');
  assert.ok(members.data.members.some((m) => m.email === 'sam@example.com' && m.role === 'cook'));
});

test('writes need the page header (no cross-site posts)', async () => {
  const { env } = await setup();
  const { handle } = await import('../src/worker.js');
  const res = await handle(new Request('http://localhost/api/v1/recipes', { method: 'POST', headers: { origin: 'https://evil.example', 'content-type': 'application/json' }, body: '{}' }), env, { waitUntil() {} });
  assert.equal(res.status, 403);
});

test('shopping: add a recipe twice merges amounts; remove takes them back off', async () => {
  const { api } = await setup();
  const r = (await api('POST', '/api/v1/recipes', PANCAKES)).data.recipe;
  const l = (await api('POST', '/api/v1/lists', { name: 'Groceries' })).data.list;
  await api('POST', `/api/v1/lists/${l.id}/recipes`, { recipe: r.id, scale: 1 });
  let items = (await api('POST', `/api/v1/lists/${l.id}/recipes`, { recipe: r.id, scale: 0.5 })).data.items;
  const flour = items.find((i) => i.food === r.ingredients[0].food);
  assert.equal(flour.quantity, 2.25);
  assert.equal(items.length, 4);
  const one = await api('POST', `/api/v1/lists/${l.id}/items`, { note: 'Paper towels' });
  assert.equal(one.status, 201);
  // ?words=1 (the iPhone list): each item in words, with an aisle when it has one.
  const words = (await api('GET', `/api/v1/lists/${l.id}?words=1`)).data;
  assert.ok(Array.isArray(words.list.aisles));
  assert.ok(words.items.some((i) => i.text === 'Paper towels'));
  assert.ok(words.items.some((i) => /^4½ cups? plain flour|plain flour/.test(i.text)), JSON.stringify(words.items.map((i) => i.text)));
  const rev1 = (await api('GET', `/api/v1/lists/${l.id}/rev`)).data.rev;
  await api('PUT', `/api/v1/items/${one.data.items[0].id}`, { checked: true });
  assert.ok((await api('GET', `/api/v1/lists/${l.id}/rev`)).data.rev > rev1);
  items = (await api('DELETE', `/api/v1/lists/${l.id}/recipes/${r.id}`)).data.items;
  assert.equal(items.length, 1);
  items = (await api('POST', `/api/v1/lists/${l.id}/clear`, {})).data.items;
  assert.equal(items.length, 0);
});

test('meal plan: week view, random pick follows rules, list from the plan', async () => {
  const { api } = await setup();
  const a = (await api('POST', '/api/v1/recipes', PANCAKES)).data.recipe;
  const b = (await api('POST', '/api/v1/recipes', { name: 'Fish tacos', ingredients: [{ quantity: 500, unitText: 'g', foodText: 'white fish' }], steps: [{ text: 'Cook.' }], tagsNames: ['Dinner'] })).data.recipe;
  await api('POST', '/api/v1/rules', { day: 'any', type: 'dinner', query: { tags: b.tags } });
  const p = await api('POST', '/api/v1/plans', { day: '2026-12-15', type: 'dinner', random: true });
  assert.equal(p.status, 201);
  assert.equal(p.data.plan.recipe, b.id);
  await api('POST', '/api/v1/plans', { day: '2026-12-16', type: 'breakfast', recipe: a.id });
  await api('POST', '/api/v1/plans', { day: '2026-12-16', type: 'dinner', title: 'Eat out' });
  const w = await api('GET', '/api/v1/plans?from=2026-12-14&to=2026-12-20');
  assert.equal(w.data.plans.length, 3);
  const l = (await api('POST', '/api/v1/lists', { name: 'Week' })).data.list;
  const fromPlan = await api('POST', `/api/v1/lists/${l.id}/plan`, { from: '2026-12-14', to: '2026-12-20' });
  assert.equal(fromPlan.data.added, 2);
  assert.equal(fromPlan.data.items.length, 5);
});

test('organisers: merge a food into another rewrites recipes', async () => {
  const { api } = await setup();
  const r = (await api('POST', '/api/v1/recipes', PANCAKES)).data.recipe;
  const flour = r.ingredients[0].food;
  const other = await api('POST', '/api/v1/foods', { name: 'flour', label: null });
  assert.equal(other.status, 201);
  const m = await api('POST', `/api/v1/foods/${flour}/merge`, { into: other.data.id });
  assert.equal(m.data.recipes, 1);
  const g = await api('GET', `/api/v1/recipes/${r.id}`);
  assert.equal(g.data.recipe.ingredients[0].food, other.data.id);
  const tag = await api('POST', '/api/v1/orgs', { kind: 'tag', name: 'Quick' });
  assert.equal(tag.data.existed, true);
});

test('share links open one recipe without sign-in, and stop when removed', async () => {
  const { env, api } = await setup();
  const r = (await api('POST', '/api/v1/recipes', PANCAKES)).data.recipe;
  const s = await api('POST', `/api/v1/recipes/${r.id}/share`, {});
  assert.equal(s.status, 201);
  const anon = client({ ...env, DEV_EMAIL: undefined });
  const pub = await anon('GET', `/api/public/share/${s.data.token}`);
  assert.equal(pub.status, 200);
  assert.equal(pub.data.recipe.name, 'Pancakes');
  assert.equal(pub.data.foods.length, 4);
  assert.equal(pub.data.recipe.createdBy, undefined);
  await api('DELETE', `/api/v1/shares/${s.data.token}`);
  assert.equal((await anon('GET', `/api/public/share/${s.data.token}`)).status, 404);
});

test('images: upload, serve, replace', async () => {
  const { env, api } = await setup();
  const r = (await api('POST', '/api/v1/recipes', PANCAKES)).data.recipe;
  const png = new Uint8Array([137, 80, 78, 71, 1, 2, 3]);
  const up = await api('PUT', `/api/v1/recipes/${r.id}/image`, png, { 'content-type': 'image/png' });
  assert.equal(up.status, 200, JSON.stringify(up.data));
  const got = await api('GET', `/api/v1/files/${up.data.image}`);
  assert.equal(got.status, 200);
  const up2 = await api('PUT', `/api/v1/recipes/${r.id}/image`, png, { 'content-type': 'image/png' });
  assert.ok(!env.FILES.store.has(up.data.image), 'old picture removed');
  assert.ok(env.FILES.store.has(up2.data.image));
  const bad = await api('PUT', `/api/v1/recipes/${r.id}/image`, png, { 'content-type': 'text/html' });
  assert.equal(bad.status, 415);
});

test('timeline: made it sets last made; comments', async () => {
  const { api } = await setup();
  const r = (await api('POST', '/api/v1/recipes', PANCAKES)).data.recipe;
  const ev = await api('POST', `/api/v1/recipes/${r.id}/timeline`, { kind: 'made', body: 'Kids loved it' });
  assert.equal(ev.status, 201);
  const g = await api('GET', `/api/v1/recipes/${r.id}`);
  assert.ok(g.data.recipe.lastMade);
  const c = await api('POST', `/api/v1/recipes/${r.id}/comments`, { text: 'Add vanilla next time' });
  assert.equal(c.status, 201);
  const t = await api('GET', `/api/v1/recipes/${r.id}/timeline`);
  assert.equal(t.data.events.length, 2);
});

test('import batch keeps source ids and updates on a second run', async () => {
  const { api } = await setup();
  const batch = {
    household: 'home', source: 'mealie',
    labels: [{ id: 'lab-1', name: 'Dairy', color: '#ffeeaa' }],
    foods: [{ id: 'food-1', name: 'milk', label: 'lab-1' }],
    orgs: [{ id: 'cat-1', kind: 'category', name: 'Dinner' }, { id: 'tag-1', kind: 'tag', name: 'Quick' }],
    recipes: [{ id: 'rec-1', name: 'Milkshake', ingredients: [{ id: 'i1', quantity: 1, food: 'food-1' }], steps: [{ text: 'Blend.' }], categories: ['cat-1'], tags: ['tag-1'], lastMade: '2026-01-02T00:00:00' }],
    userRecipes: [{ email: 'owner@example.com', recipe: 'rec-1', favourite: true, rating: 5 }],
    plans: [{ id: 7, day: '2026-12-20', type: 'lunch', recipe: 'rec-1' }],
    lists: [{ id: 'list-1', name: 'Mealie list', items: [{ id: 'it-1', quantity: 2, food: 'food-1', label: 'lab-1' }] }],
    cookbooks: [{ id: 'cb-1', name: 'Quick dinners', query: { tags: ['tag-1'] } }],
  };
  const a = await api('POST', '/api/v1/import/batch', batch);
  assert.equal(a.status, 200, JSON.stringify(a.data));
  assert.equal(a.data.done.recipes, 1);
  const b = await api('POST', '/api/v1/import/batch', { ...batch, recipes: [{ ...batch.recipes[0], name: 'Chocolate milkshake' }] });
  assert.equal(b.status, 200);
  const s = await api('GET', '/api/v1/sync');
  assert.equal(s.data.recipes.length, 1);
  assert.equal(s.data.recipes[0].name, 'Chocolate milkshake');
  assert.equal(s.data.mine[0].favourite, true);
  const lists = await api('GET', '/api/v1/lists');
  assert.equal(lists.data.lists[0].open, 1);
  const plans = await api('GET', '/api/v1/plans?from=2026-12-20&to=2026-12-20');
  assert.equal(plans.data.plans.length, 1);
});

test('find a photo: reads the source page\'s recipe image and keeps it', async () => {
  const { env, api } = await setup();
  const r = (await api('POST', '/api/v1/recipes', { ...PANCAKES, sourceUrl: 'https://recipes.example.com/pancakes' })).data.recipe;
  const realFetch = globalThis.fetch;
  const seen = [];
  globalThis.fetch = async (url) => {
    const u = String(url.url || url);
    seen.push(u);
    if (u === 'https://recipes.example.com/pancakes') return new Response('<html><head><meta property="og:image" content="/og.jpg"><script type="application/ld+json">{"@type":"Recipe","name":"Pancakes","image":["https://cdn.example.com/p.jpg"],"recipeIngredient":["1 cup flour"]}</script></head></html>', { headers: { 'content-type': 'text/html' } });
    if (u === 'https://cdn.example.com/p.jpg') return new Response(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]), { headers: { 'content-type': 'image/jpeg' } });
    return new Response('nope', { status: 404 });
  };
  try {
    const out = await api('POST', `/api/v1/recipes/${r.id}/find-photo`, {});
    assert.equal(out.status, 200, JSON.stringify(out.data));
    assert.match(out.data.image, /^img\/.+\.jpg$/);
    assert.deepEqual(seen, ['https://recipes.example.com/pancakes', 'https://cdn.example.com/p.jpg']);
    // Already has one: nothing is fetched again.
    const again = await api('POST', `/api/v1/recipes/${r.id}/find-photo`, {});
    assert.equal(again.data.kept, true);
    assert.equal(seen.length, 2);
    // No web page: a clear answer.
    const plain = (await api('POST', '/api/v1/recipes', { ...PANCAKES, name: 'Toast' })).data.recipe;
    const none = await api('POST', `/api/v1/recipes/${plain.id}/find-photo`, {});
    assert.equal(none.status, 422);
    assert.equal(none.data.code, 'no_source');
  } finally { globalThis.fetch = realFetch; }
  assert.ok(env);
});

test('find a photo: a page without the recipe (a block page) gives no logo; shared pictures are found', async () => {
  const { env, api } = await setup();
  const a = (await api('POST', '/api/v1/recipes', { ...PANCAKES, name: 'A', sourceUrl: 'https://blocked.example.com/a' })).data.recipe;
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const u = String(url.url || url);
    if (u.includes('blocked.example.com')) return new Response('<html><head><meta property="og:image" content="https://blocked.example.com/logo.png"></head><body>Access denied</body></html>', { headers: { 'content-type': 'text/html' } });
    return new Response('nope', { status: 404 });
  };
  try {
    const r = await api('POST', `/api/v1/recipes/${a.id}/find-photo`, {});
    assert.equal(r.status, 422);
    assert.equal(r.data.code, 'blocked');
  } finally { globalThis.fetch = realFetch; }
  // Two recipes with the very same picture, one with its own.
  const b = (await api('POST', '/api/v1/recipes', { ...PANCAKES, name: 'B' })).data.recipe;
  const c = (await api('POST', '/api/v1/recipes', { ...PANCAKES, name: 'C' })).data.recipe;
  const logo = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 9, 9, 9]);
  await api('PUT', `/api/v1/recipes/${a.id}/image`, logo, { 'content-type': 'image/jpeg' });
  await api('PUT', `/api/v1/recipes/${b.id}/image`, logo, { 'content-type': 'image/jpeg' });
  await api('PUT', `/api/v1/recipes/${c.id}/image`, new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1]), { 'content-type': 'image/jpeg' });
  const s = await api('GET', '/api/v1/photos/shared');
  assert.equal(s.status, 200, JSON.stringify(s.data));
  assert.equal(s.data.groups.length, 1);
  assert.deepEqual(s.data.groups[0].recipes.map((x) => x.name).sort(), ['A', 'B']);
  assert.ok(env);
});

test('photo ideas: other recipe sites and open photos, closest first; preview passes pictures only', async () => {
  const { api } = await setup();
  const r = (await api('POST', '/api/v1/recipes', { name: 'Easy Butter Chicken (best ever)', ingredients: [], steps: [{ text: 'Cook.' }], sourceUrl: 'https://www.allrecipes.com/recipe/1/' })).data.recipe;
  const real = globalThis.fetch;
  const asked = [];
  globalThis.fetch = async (u) => {
    u = String(u); asked.push(u);
    if (u.includes('recipetineats.com/wp-json')) return Response.json([{ title: { rendered: 'Butter Chicken' }, link: 'https://www.recipetineats.com/butter-chicken/', yoast_head_json: { og_image: [{ url: 'https://www.recipetineats.com/wp-content/uploads/butter-chicken.jpg' }] } }, { title: { rendered: 'Chocolate cake' }, link: 'https://www.recipetineats.com/cake/', yoast_head_json: { og_image: [{ url: 'https://www.recipetineats.com/cake.jpg' }] } }]);
    if (u.includes('api.openverse.org')) return Response.json({ results: [{ url: 'https://live.staticflickr.com/1/bc.jpg', thumbnail: 'https://api.openverse.org/v1/images/x/thumb/', title: 'Butter chicken at home', creator: 'Sam', license: 'by', license_version: '2.0', foreign_landing_url: 'https://flickr.com/x' }] });
    if (u.endsWith('.jpg') || u.includes('/thumb/')) return new Response(new Uint8Array([0xff, 0xd8, 0xff]), { headers: { 'content-type': 'image/jpeg' } });
    if (u.includes('example.org/page')) return new Response('<html>', { headers: { 'content-type': 'text/html' } });
    return new Response('nope', { status: 404 });
  };
  try {
    const out = await api('POST', `/api/v1/recipes/${r.id}/photo-ideas`, {});
    assert.equal(out.status, 200, JSON.stringify(out.data));
    assert.equal(out.data.query, 'Butter Chicken');
    assert.deepEqual(out.data.ideas.map((x) => x.site), ['RecipeTin Eats', 'Openverse'], 'cake left out: not the dish');
    assert.match(out.data.ideas[1].credit, /Sam · BY 2\.0/);
    assert.ok(!asked.some((u) => u.includes('allrecipes')), 'the blocked source site is not asked again');
    assert.equal((await api('GET', '/api/v1/recipes/' + r.id)).data.recipe.image, null, 'nothing saved yet');
    const pv = await api('GET', `/api/v1/photo-preview?u=${encodeURIComponent(out.data.ideas[0].url)}`);
    assert.equal(pv.status, 200);
    assert.equal(pv.headers.get('content-type'), 'image/jpeg');
    assert.equal((await api('GET', `/api/v1/photo-preview?u=${encodeURIComponent('https://example.org/page')}`)).status, 422, 'web pages are not passed through');
    assert.equal((await api('GET', `/api/v1/photo-preview?u=${encodeURIComponent('http://127.0.0.1/x.jpg')}`)).status, 400);
    const saved = await api('POST', `/api/v1/recipes/${r.id}/image-url`, { url: out.data.ideas[0].url });
    assert.equal(saved.status, 200);
  } finally { globalThis.fetch = real; }
});
