import { test } from 'node:test';
import assert from 'node:assert/strict';
import { freshEnv, client } from './helpers.js';
import { outRoute } from '../src/travel.js';

test('maps: saved places in lists, one Home, notes, delete', async () => {
  const env = freshEnv();
  const api = client(env);
  const a = (await api('POST', '/api/v1/places', { household: 'home', name: 'Station Street Espresso', placeId: 'abc', lat: -37.779, lng: 145.0175, list: 'Coffee' })).data.place;
  assert.equal(a.list, 'Coffee');
  await api('POST', '/api/v1/places', { household: 'home', name: 'Old home', lat: -37.7, lng: 145, list: '_home' });
  await api('POST', '/api/v1/places', { household: 'home', name: 'New home', lat: -37.78, lng: 145.02, list: '_home' });
  let list = (await api('GET', '/api/v1/places?household=home')).data.places;
  assert.deepEqual(list.filter((p) => p.list === '_home').map((p) => p.name), ['New home']);
  const upd = (await api('PUT', `/api/v1/places/${a.id}`, { note: 'Card only' })).data.place;
  assert.equal(upd.note, 'Card only');
  assert.equal(upd.name, 'Station Street Espresso');
  assert.equal((await api('POST', '/api/v1/places', { household: 'home', lat: 1, lng: 1 })).status, 400);
  await api('DELETE', `/api/v1/places/${a.id}`);
  list = (await api('GET', '/api/v1/places?household=home')).data.places;
  assert.equal(list.some((p) => p.id === a.id), false);
});

test('routes keep the line drawing and turn-by-turn text', () => {
  const r = outRoute({ duration: '600s', distanceMeters: 800, polyline: { encodedPolyline: '_p~iF~ps|U' }, legs: [{ steps: [
    { travelMode: 'WALK', staticDuration: '120s', distanceMeters: 150, navigationInstruction: { instructions: 'Head north on Station St', maneuver: 'DEPART' } },
    { travelMode: 'WALK', staticDuration: '480s', distanceMeters: 650, navigationInstruction: { instructions: 'Turn right onto Wingrove St', maneuver: 'TURN_RIGHT' } },
  ] }] }, 'WALK');
  assert.equal(r.polyline, '_p~iF~ps|U');
  assert.deepEqual(r.turns.map((t) => t.maneuver), ['DEPART', 'TURN_RIGHT']);
  assert.equal(r.steps.length, 1);
  assert.equal(r.steps[0].minutes, 10);
});
