import { test } from 'node:test';
import assert from 'node:assert/strict';
import { freshEnv, client } from './helpers.js';

test('meals pause on trip days: shopping skips them', async () => {
  const env = freshEnv();
  const api = client(env);
  const r = (await api('POST', '/api/v1/recipes', { name: 'Fish tacos', ingredients: [{ quantity: 500, unitText: 'g', foodText: 'white fish' }], steps: [{ text: 'Cook.' }] })).data.recipe;
  for (const day of ['2027-01-04', '2027-01-05', '2027-01-06', '2027-01-07']) await api('POST', '/api/v1/plans', { household: 'home', day, type: 'dinner', recipe: r.id });
  // Away the nights of the 5th and 6th; home for dinner on the 7th.
  await api('POST', '/api/v1/trips', { household: 'home', name: 'Sydney', start: '2027-01-05', end: '2027-01-07' });
  const l = (await api('POST', '/api/v1/lists', { household: 'home', name: 'Week' })).data.list;
  const res = (await api('POST', `/api/v1/lists/${l.id}/plan`, { from: '2027-01-04', to: '2027-01-10' })).data;
  assert.equal(res.added, 2);
  assert.equal(res.away, 2);
});

test('packing learns from past trips', async () => {
  const env = freshEnv();
  const api = client(env);
  const trip = async (name, start, end, items) => {
    const t = (await api('POST', '/api/v1/trips', { household: 'home', name, start, end, items: items.map(([n]) => ({ name: n, category: 'Other' })) })).data.trip;
    const got = (await api('GET', `/api/v1/trips/${t.id}`)).data;
    const list = got.items || [];
    const ops = list.filter((i) => items.find(([n, packed]) => n === i.name && packed)).map((i) => ({ op: 'put', id: i.id, item: { packed: true } }));
    if (ops.length) await api('POST', `/api/v1/trips/${t.id}/batch`, { ops });
    return t;
  };
  await trip('A', '2026-01-01', '2026-01-03', [['Socks', 1], ['Iron', 0], ['Snorkel', 1]]);
  await trip('B', '2026-03-01', '2026-03-03', [['Socks', 1], ['Iron', 0], ['Snorkel', 1]]);
  const now = await trip('C', '2027-02-01', '2027-02-03', [['Socks', 0], ['Iron', 0]]);
  const l = (await api('GET', `/api/v1/trips/${now.id}/learn`)).data;
  assert.equal(l.trips, 2);
  assert.deepEqual(l.drop.map((x) => x.name), ['Iron']);
  assert.deepEqual(l.add.map((x) => x.name), ['Snorkel']);
});
