import { test } from 'node:test';
import assert from 'node:assert/strict';
import { freshEnv, client } from './helpers.js';
import { searchBody, richSearch, searchOpts, routeBody, aqiLabel } from '../src/travel.js';
import { tilesFor, tooBig } from '../public/assets/mapoffline.js';

test('search: filters, this area and along a route', () => {
  const sp = new URLSearchParams('open=1&minRating=4&price=1,2,9&area=-37.8,144.9,-37.7,145.1');
  const o = searchOpts(sp);
  assert.deepEqual(o.price, [1, 2]);
  assert.deepEqual(o.area, { s: -37.8, w: 144.9, n: -37.7, e: 145.1 });
  const b = searchBody('coffee', { lat: 1, lng: 2 }, o);
  assert.equal(b.openNow, true);
  assert.equal(b.minRating, 4);
  assert.deepEqual(b.priceLevels, ['PRICE_LEVEL_INEXPENSIVE', 'PRICE_LEVEL_MODERATE']);
  assert.ok(b.locationRestriction.rectangle, 'the view, not a bias');
  assert.equal(b.locationBias, undefined);
  assert.equal(richSearch(o), true);
  assert.equal(richSearch({}), false);
  const along = searchBody('petrol', null, { along: 'abc' });
  assert.deepEqual(along.searchAlongRouteParameters, { polyline: { encodedPolyline: 'abc' } });
  assert.equal(searchOpts(new URLSearchParams('area=1,2,3')).area, null);
});

test('routes: stops on the way, avoid, transit preferences', () => {
  const from = { lat: -37.78, lng: 145.01 }; const to = { lat: -37.81, lng: 144.96 };
  const d = routeBody({ from, to, mode: 'drive', via: [{ lat: -37.79, lng: 145 }], avoid: ['tolls', 'ferries'] });
  assert.equal(d.intermediates.length, 1);
  assert.equal(d.computeAlternativeRoutes, false, 'Google gives no alternatives with stops');
  assert.deepEqual(d.routeModifiers, { avoidTolls: true, avoidHighways: false, avoidFerries: true });
  assert.equal(d.routingPreference, 'TRAFFIC_AWARE');
  const t = routeBody({ from, to, mode: 'transit', via: [{ lat: 1, lng: 1 }], prefer: 'less_walking', only: ['tram', 'train'] });
  assert.equal(t.intermediates, undefined, 'transit takes no stops');
  assert.equal(t.transitPreferences.routingPreference, 'LESS_WALKING');
  assert.deepEqual(t.transitPreferences.allowedTravelModes.sort(), ['LIGHT_RAIL', 'RAIL', 'SUBWAY', 'TRAIN']);
  assert.equal(routeBody({ from, to, mode: 'walk' }).computeAlternativeRoutes, true);
});

test('air quality words', () => {
  assert.equal(aqiLabel(20), 'Good');
  assert.equal(aqiLabel(120), 'Unhealthy for some');
  assert.equal(aqiLabel(null), '');
});

test('offline areas: tiles in a box, and a cap', () => {
  const box = { s: -37.82, w: 144.95, n: -37.80, e: 144.98 };
  const list = tilesFor(box);
  assert.ok(list.length > 7 && list.length < 200);
  assert.ok(list.every(([z]) => z >= 8 && z <= 14));
  assert.equal(tooBig(box), false);
  assert.equal(tooBig({ s: -39, w: 140, n: -34, e: 150 }), true);
});

test('live location links: start, move, public view, stop', async () => {
  const env = freshEnv();
  const api = client(env);
  const r = (await api('POST', '/api/v1/live', { kind: 'eta', minutes: 30, dest: { name: 'Home', lat: -37.78, lng: 145.02 }, lat: -37.8, lng: 144.96, eta: '2026-12-19T08:00:00Z' })).data;
  assert.match(r.url, /\/share\/live\/#lv/);
  const tok = r.share.token;
  await api('PUT', `/api/v1/live/${tok}`, { lat: -37.79, lng: 144.99, heading: 90 });
  const pub = (await api('GET', `/api/public/live/${tok}`)).data.share;
  assert.equal(pub.live, true);
  assert.equal(pub.at.lng, 144.99);
  assert.equal(pub.dest.name, 'Home');
  assert.equal(pub.token, undefined, 'the public view leaves out the token and owner');
  assert.equal(pub.owner, undefined);
  assert.equal((await api('GET', '/api/v1/live')).data.shares.length, 1);
  // Someone else can't move or stop it.
  const other = client(env, 'other@example.com');
  assert.notEqual((await other('PUT', `/api/v1/live/${tok}`, { lat: 0, lng: 0 })).status, 200);
  await api('DELETE', `/api/v1/live/${tok}`);
  const after = (await api('GET', `/api/public/live/${tok}`)).data.share;
  assert.equal(after.live, false);
  assert.equal(after.at, null);
  assert.equal((await api('GET', '/api/public/live/lvnope12345')).status, 404);
});

test('labels: Gym and School hold one place each', async () => {
  const env = freshEnv();
  const api = client(env);
  await api('POST', '/api/v1/places', { household: 'home', name: 'Old gym', lat: 1, lng: 1, list: '_gym' });
  await api('POST', '/api/v1/places', { household: 'home', name: 'New gym', lat: 2, lng: 2, list: '_gym' });
  const list = (await api('GET', '/api/v1/places?household=home')).data.places;
  assert.deepEqual(list.filter((p) => p.list === '_gym').map((p) => p.name), ['New gym']);
});
