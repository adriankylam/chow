import { test } from 'node:test';
import assert from 'node:assert/strict';
import { freshEnv, client } from './helpers.js';
import { tripsFeed, zoned } from '../src/tripsfeed.js';
import { tripTasks } from '../src/triptasks.js';
import { tally, usage, skuOf } from '../src/travel.js';

test('trips feed: next trip, today\'s timed stops, days away', async () => {
  const env = freshEnv();
  const api = client(env);
  const now = Date.parse('2027-01-05T00:00:00Z'); // 11 am Melbourne
  const t = (await api('POST', '/api/v1/trips', { household: 'home', name: 'Sydney', start: '2027-01-05', end: '2027-01-07', place: { name: 'Sydney', country: 'AU' } })).data.trip;
  await api('POST', `/api/v1/trips/${t.id}/stops`, { day: '2027-01-05', time: '18:30', kind: 'food', title: 'Dinner', place: { name: 'Chin Chin', lat: -37.8, lng: 144.9 } });
  await api('POST', `/api/v1/trips/${t.id}/stops`, { day: '2027-01-06', kind: 'activity', title: 'No time' });
  const f = await tripsFeed(env, { now });
  assert.equal(f.trips[0].name, 'Sydney');
  assert.equal(f.trips[0].now, true);
  assert.deepEqual(f.soon.map((s) => s.title), ['Dinner']);
  assert.equal(f.soon[0].at, new Date(zoned('2027-01-05', '18:30')).toISOString());
  assert.equal(f.soon[0].at, '2027-01-05T07:30:00.000Z');
  assert.deepEqual(f.away, [{ id: t.id, name: 'Sydney', start: '2027-01-05', end: '2027-01-07' }]);
});

test('Dogear to-dos: check-in the day before a flight, passport for overseas, once each', async () => {
  const added = [];
  const env = freshEnv({ DOGEAR: { addTask: async (t) => { added.push(t); return { ok: true }; } } });
  const api = client(env);
  const t = (await api('POST', '/api/v1/trips', { household: 'home', name: 'Tokyo', start: '2027-04-01', end: '2027-04-10', place: { name: 'Tokyo', country: 'JP' } })).data.trip;
  await api('POST', `/api/v1/trips/${t.id}/stops`, { day: '2027-04-01', time: '09:15', kind: 'flight', title: 'QF79 MEL → HND', ref: 'XY12' });
  // Made as the trip and the flight were added (Adrian is the admin here).
  const user = { admin: true };
  const titles = added.map((x) => x.title).sort();
  assert.deepEqual(titles, ['Check in for QF79 MEL → HND', 'Check passport is valid until 10 Oct 2027 (Tokyo)']);
  assert.equal(added.find((x) => x.title.startsWith('Check in')).due, '2027-03-31');
  assert.equal(await tripTasks(env, user, t.id, { today: '2026-12-18' }), 0, 'once');
  assert.equal(await tripTasks(env, { admin: false }, t.id), 0, 'only for Adrian');
});

test('usage counts billed calls by month', async () => {
  const env = freshEnv();
  await env.DB.prepare('SELECT 1').first().catch(() => null);
  const api = client(env);
  await api('GET', '/api/v1/me');
  assert.equal(skuOf('https://places.googleapis.com/v1/places:searchText'), 'places_search');
  assert.equal(skuOf('https://places.googleapis.com/v1/places/abc?languageCode=en'), 'place_details');
  assert.equal(skuOf('https://tile.googleapis.com/v1/createSession?key=x'), null);
  await tally(env, 'https://routes.googleapis.com/directions/v2:computeRoutes');
  await tally(env, 'https://routes.googleapis.com/directions/v2:computeRoutes');
  const u = await usage(env);
  assert.equal(u.google.find((x) => x.sku === 'routes').used, 2);
});
