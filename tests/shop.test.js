import { test } from 'node:test';
import assert from 'node:assert/strict';
import { freshEnv, client } from './helpers.js';
import { shopLists, shopList, shopRev, shopAdd, shopTick, shopRemove } from '../src/shop.js';

// Dogear's Shopping tab (ChowShop) reads and changes the same lists as Chow's web app.
test('ChowShop: lists, add words, tick, remove; Chow sees the same items', async () => {
  const env = freshEnv();
  const api = client(env);
  const l = (await api('POST', '/api/v1/lists', { name: 'Groceries' })).data.list;
  await api('POST', `/api/v1/lists/${l.id}/items`, { note: 'Dog food' });

  const all = await shopLists(env);
  assert.equal(all.lists.length, 1);
  assert.equal(all.lists[0].name, 'Groceries');
  assert.equal(all.lists[0].open, 1);
  assert.match(all.lists[0].url, /#\/lists\//);

  const rev0 = (await shopRev(env, l.id)).rev;
  const after = await shopAdd(env, l.id, '2 cups milk');
  assert.equal(after.items.length, 2);
  assert.ok(after.items.some((i) => /milk/.test(i.text)));
  assert.ok((await shopRev(env, l.id)).rev > rev0);

  const milk = after.items.find((i) => /milk/.test(i.text));
  await shopTick(env, milk.id, true);
  const web = (await api('GET', `/api/v1/lists/${l.id}`)).data.items;
  assert.equal(web.find((i) => i.id === milk.id).checked, true);
  assert.equal((await shopLists(env)).lists[0].open, 1);

  await shopRemove(env, milk.id);
  assert.equal((await shopList(env, l.id)).items.length, 1);
  assert.deepEqual((await shopRemove(env, 'gone')).gone, true);
  assert.equal((await shopAdd(env, l.id, '   ')).err[1], 'empty');
  assert.equal((await shopList(env, 'nope')).err[0], 404);
});
