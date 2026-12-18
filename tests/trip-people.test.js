import { test } from 'node:test';
import assert from 'node:assert/strict';
import { freshEnv, client } from './helpers.js';
import { clearCollarCache } from '../src/lib/collar.js';

test('share one trip with a travel buddy (edit or look), and nothing else', async () => {
  const env = freshEnv();
  const api = client(env);
  const sam = client(env, 'sam@example.com');
  const trip = (await api('POST', '/api/v1/trips', { household: 'home', name: 'Tokyo', start: '2027-04-01', end: '2027-04-10' })).data.trip;
  const other = (await api('POST', '/api/v1/trips', { household: 'home', name: 'Private', start: '2027-05-01', end: '2027-05-02' })).data.trip;
  assert.equal((await sam('GET', `/api/v1/trips/${trip.id}`)).status, 403);
  assert.equal((await api('POST', `/api/v1/trips/${trip.id}/people`, { email: 'Sam@Example.com' })).status, 201);
  clearCollarCache();
  // Sam can see and edit this trip, sees it under shared trips, but not the other trip or the meal plan.
  assert.equal((await sam('GET', `/api/v1/trips/${trip.id}`)).status, 200);
  assert.equal((await sam('POST', `/api/v1/trips/${trip.id}/stops`, { kind: 'activity', title: 'Shibuya', day: '2027-04-02' })).status, 201);
  assert.equal((await sam('GET', `/api/v1/trips/${other.id}`)).status, 404);
  assert.equal((await sam('GET', '/api/v1/plans?household=home&from=2027-01-01&to=2027-01-07')).status >= 400, true);
  assert.deepEqual((await sam('GET', '/api/v1/trips-shared')).data.trips.map((t) => t.name), ['Tokyo']);
  // Sam can't add people; switching Sam to look-only stops edits.
  assert.equal((await sam('POST', `/api/v1/trips/${trip.id}/people`, { email: 'x@example.com' })).status, 403);
  const people = (await api('GET', `/api/v1/trips/${trip.id}/people`)).data.people;
  assert.equal(people[0].email, 'sam@example.com');
  await api('PUT', `/api/v1/trips/${trip.id}/people/${people[0].userId}`, { role: 'viewer' });
  clearCollarCache();
  assert.equal((await sam('POST', `/api/v1/trips/${trip.id}/stops`, { kind: 'activity', title: 'Asakusa' })).status, 403);
  // Sam leaves.
  assert.equal((await sam('DELETE', `/api/v1/trips/${trip.id}/people/${people[0].userId}`)).status, 200);
  clearCollarCache();
  assert.ok([403, 404].includes((await sam('GET', `/api/v1/trips/${trip.id}`)).status));
});
