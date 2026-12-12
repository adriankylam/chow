import { test } from 'node:test';
import assert from 'node:assert/strict';
import { siteFor, sourceGroups, matchesSource } from '../public/assets/sources.js';
import { freshEnv, client, PANCAKES } from './helpers.js';

test('siteFor names well-known sites and falls back to the host', () => {
  assert.deepEqual(siteFor('https://www.recipetineats.com/chicken/'), { key: 'recipetin-eats', name: 'RecipeTin Eats' });
  assert.equal(siteFor('https://www.allrecipes.com.au/x').name, 'Allrecipes');
  assert.equal(siteFor('https://allrecipes.com/x').key, siteFor('https://www.allrecipes.com.au/y').key);
  assert.equal(siteFor('https://www.hellofresh.com.au/recipes/a').name, 'HelloFresh');
  assert.equal(siteFor('https://cooking.nytimes.com/r/1').name, 'NYT Cooking');
  assert.deepEqual(siteFor('https://blog.example.org/a'), { key: 'blog.example.org', name: 'blog.example.org' });
  assert.equal(siteFor('not a url'), null);
});

test('sourceGroups and matchesSource', () => {
  const rs = [
    { id: 1, sourceUrl: 'https://www.recipetineats.com/a' },
    { id: 2, sourceUrl: 'https://recipetineats.com/b', book: 'Dinner' },
    { id: 3, book: 'dinner' },
    { id: 4 },
  ];
  const g = sourceGroups(rs);
  assert.deepEqual(g.sites.map((x) => [x.name, x.count]), [['RecipeTin Eats', 2]]);
  assert.deepEqual(g.books.map((x) => [x.name, x.count]), [['Dinner', 2]]);
  assert.equal(g.none, 1);
  assert.deepEqual(rs.filter((r) => matchesSource(r, 'book:DINNER')).map((r) => r.id), [2, 3]);
  assert.deepEqual(rs.filter((r) => matchesSource(r, 'site:recipetin-eats')).map((r) => r.id), [1, 2]);
  assert.deepEqual(rs.filter((r) => matchesSource(r, 'none')).map((r) => r.id), [4]);
});

test('recipe books: set on a recipe, assign in bulk, rename, delete; sync carries site and book', async () => {
  const api = client(freshEnv());
  const a = (await api('POST', '/api/v1/recipes', { ...PANCAKES, sourceUrl: 'https://www.recipetineats.com/pancakes/', book: { name: '  Sunday   Best ', page: '12' } })).data.recipe;
  assert.deepEqual(a.book, { name: 'Sunday Best', page: '12' });
  const b = (await api('POST', '/api/v1/recipes', { name: 'Toast', ingredients: [], steps: [{ text: 'Toast it.' }] })).data.recipe;
  let s = (await api('GET', '/api/v1/sync')).data.recipes;
  const sa = s.find((r) => r.id === a.id);
  assert.equal(sa.sourceUrl, 'https://www.recipetineats.com/pancakes/');
  assert.equal(sa.book, 'Sunday Best');
  const rev = (await api('GET', '/api/v1/sync')).data.rev;
  const as = await api('POST', '/api/v1/books/assign', { name: 'sunday best', recipes: [b.id, 'nope'] });
  assert.equal(as.data.changed, 1);
  s = (await api('GET', `/api/v1/sync?since=${rev}`)).data.recipes;
  assert.deepEqual(s.map((r) => [r.id, r.book]), [[b.id, 'sunday best']]);
  const rn = await api('POST', '/api/v1/books/rename', { from: 'Sunday best', to: 'Weekend' });
  assert.equal(rn.data.changed, 2);
  assert.equal((await api('GET', `/api/v1/recipes/${a.id}`)).data.recipe.book.page, '12', 'page kept on rename');
  await api('POST', '/api/v1/books/rename', { from: 'weekend', to: '' });
  assert.equal((await api('GET', `/api/v1/recipes/${a.id}`)).data.recipe.book, null);
  const viewer = client(freshEnv(), 'someone@else.test');
  assert.notEqual((await viewer('POST', '/api/v1/books/assign', { name: 'X', recipes: [a.id] })).data.changed, 1);
});
