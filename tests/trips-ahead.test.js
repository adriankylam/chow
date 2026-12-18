import { test } from 'node:test';
import assert from 'node:assert/strict';
import { freshEnv, client } from './helpers.js';
import { tripsAhead, everythingAhead } from '../src/entry.js';

test('tripsAhead: trips under way or starting soon, with packing and first booking', async () => {
  const env = freshEnv();
  const api = client(env);
  const now = Date.parse('2027-04-01T00:00:00Z'); // 11 AM 1 Apr in Melbourne
  const soon = (await api('POST', '/api/v1/trips', { name: 'Tokyo', place: { name: 'Tokyo' }, start: '2027-04-03', end: '2027-04-10' })).data.trip;
  await api('POST', '/api/v1/trips', { name: 'Hobart', start: '2027-06-01', end: '2027-06-03' }); // too far
  await api('POST', '/api/v1/trips', { name: 'Old', start: '2027-03-01', end: '2027-03-05' }); // over
  await api('POST', '/api/v1/trips', { name: 'Now', start: '2027-03-30', end: '2027-04-02' }); // under way
  await api('POST', `/api/v1/trips/${soon.id}/items`, { items: [{ name: 'Passport' }, { name: 'Adaptor', buy: true }] });
  await api('POST', `/api/v1/trips/${soon.id}/stops`, { kind: 'stay', title: 'Hotel', day: '2027-04-03', time: '15:00' });
  await api('POST', `/api/v1/trips/${soon.id}/stops`, { kind: 'flight', title: 'QF79', day: '2027-04-03', time: '09:45' });
  await api('POST', `/api/v1/trips/${soon.id}/stops`, { kind: 'food', title: 'Ramen', day: '2027-04-04' });
  const r = await tripsAhead(env, { days: 14, now });
  assert.deepEqual(r.trips.map((t) => t.name), ['Now', 'Tokyo']);
  const t = r.trips[1];
  assert.equal(t.days, 2);
  assert.equal(t.nights, 7);
  assert.equal(t.place, 'Tokyo');
  assert.equal(t.items, 2);
  assert.equal(t.buy, 1);
  assert.equal(t.bookings, 2);
  assert.deepEqual(t.firstStop, { kind: 'flight', title: 'QF79', day: '2027-04-03', time: '09:45' });
  assert.match(t.url, /#\/trips\//);
  assert.equal(r.trips[0].days, -2);
});

test('everythingAhead: trips and, when asked, meals in one call', async () => {
  const env = freshEnv();
  const api = client(env);
  const now = Date.parse('2027-04-01T00:00:00Z');
  await api('POST', '/api/v1/trips', { name: 'Tokyo', start: '2027-04-03', end: '2027-04-10' });
  const a = await everythingAhead(env, { tripDays: 14, now });
  assert.equal(a.trips.length, 1);
  assert.equal(a.meals, undefined);
  const b = await everythingAhead(env, { tripDays: 14, mealDays: 7, now });
  assert.ok(Array.isArray(b.meals));
  assert.match(b.mealsUrl, /#\/plan/);
});
