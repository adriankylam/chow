import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { freshEnv, client } from './helpers.js';
import { parseAirTrail, toAirTrail, detectPlatform, parseFlightFile, toCsv } from '../public/assets/flightimport.js';
import { parseGpx, parseKml, parseTrackCsv, parseReadsb, pickLeg, detectTimes } from '../public/assets/flighttrack.js';
import { zonedIso, flightStats, delayMinutes } from '../public/assets/flightcommon.js';
import { indexAirports, searchAirports } from '../public/assets/airports.js';
import { distanceKm, fieldValue, redact, sharedFlights, flightsIcs, cleanShare, trackKm, cleanTrack } from '../src/flights.js';

const idx = indexAirports(JSON.parse(readFileSync(new URL('../public/assets/airports.v1.json', import.meta.url))));
const lookup = (c) => idx.byCode.get(c) || null;
const MEL = idx.byCode.get('MEL');
const SYD = idx.byCode.get('SYD');

test('airports: codes, cities and names', () => {
  assert.equal(MEL.icao, 'YMML');
  assert.equal(MEL.tz, 'Australia/Melbourne');
  assert.equal(idx.byCode.get('YSSY'), SYD);
  assert.equal(searchAirports(idx, 'mel')[0].iata, 'MEL');
  assert.ok(searchAirports(idx, 'heathrow').some((a) => a.iata === 'LHR'));
  assert.ok(searchAirports(idx, 'tokyo').some((a) => a.iata === 'HND'));
  const km = distanceKm(MEL, SYD);
  assert.ok(km > 690 && km < 720, `MEL-SYD ${km} km`);
});

test('flights: add, edit, list, delete; distance and minutes are worked out', async () => {
  const env = freshEnv();
  const api = client(env);
  const r = await api('POST', '/api/v1/flights', { household: 'home', day: '2026-03-02', from: MEL, to: SYD, departs: '2026-03-02T07:00:00+11:00', arrives: '2026-03-02T08:25:00+11:00', flightNo: 'qf 402', airline: 'Qantas', passengers: [{ name: 'Adrian', seatClass: 'business', seat: 'window' }] });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  const f = r.data.flight;
  assert.equal(f.flightNo, 'QF402');
  assert.equal(f.minutes, 85);
  assert.ok(f.distanceKm > 690);
  assert.equal(f.from.iata, 'MEL');
  assert.equal(f.departs, '2026-03-01T20:00:00.000Z');
  const up = (await api('PUT', `/api/v1/flights/${f.id}`, { passengers: [{ name: 'Adrian', seatClass: 'business', seat: 'window', seatNo: '2a' }], note: 'Lounge first' })).data.flight;
  assert.equal(up.passengers[0].seatNo, '2A');
  assert.deepEqual(up.people, ['Adrian']);
  assert.equal(up.minutes, 85);
  assert.equal(up.airline, 'Qantas');
  assert.equal((await api('POST', '/api/v1/flights', { household: 'home', day: '2026-03-02', from: MEL })).status, 400);
  assert.equal((await api('POST', '/api/v1/flights', { household: 'home', from: MEL, to: SYD })).status, 400);
  let list = (await api('GET', '/api/v1/flights?household=home')).data.flights;
  assert.equal(list.length, 1);
  await api('DELETE', `/api/v1/flights/${f.id}`);
  list = (await api('GET', '/api/v1/flights?household=home')).data.flights;
  assert.equal(list.length, 0);
});


const USERS = [{ id: 'u1', username: 'adrian', displayName: 'Adrian' }, { id: 'u2', username: 'sam', displayName: 'Sam Lee' }];
const ap = (icao, iata, lat, lon, tz, country) => ({ id: 7, type: 'large_airport', name: `${iata} Airport`, municipality: null, lat, lon, continent: 'OC', country, icao, iata, tz, custom: false });

test('AirTrail import: v3 export with airport objects, passengers and airline objects', () => {
  const file = JSON.stringify({ schemaVersion: 1, users: USERS, flights: [{
    date: '2024-06-14', datePrecision: 'day',
    from: ap('YMML', 'MEL', -37.67, 144.84, 'Australia/Melbourne', 'AU'), to: ap('RJTT', 'HND', 35.55, 139.78, 'Asia/Tokyo', 'JP'),
    departure: '2024-06-14T00:00:00.000Z', arrival: '2024-06-14T10:30:00.000Z', duration: 37800,
    airline: { name: 'Qantas', icao: 'QFA', iata: 'QF' }, aircraft: { name: 'Airbus A330-300', icao: 'A333' }, flightNumber: 'QF79', aircraftReg: 'VH-QPA', note: null,
    passengers: [{ userId: 'u1', guestName: null, seat: 'aisle', seatNumber: '30C', seatClass: 'economy', flightReason: 'leisure', customFields: {} }, { userId: 'u2', guestName: null, seat: 'middle', seatNumber: '30B', seatClass: 'economy', flightReason: 'leisure', customFields: {} }],
  }] });
  const r = parseAirTrail(file, lookup);
  assert.equal(r.flights.length, 1);
  const f = r.flights[0];
  assert.equal(f.from.iata, 'MEL');
  assert.equal(f.to.tz, 'Asia/Tokyo');
  assert.equal(f.minutes, 630);
  assert.equal(f.airline, 'Qantas');
  assert.equal(f.airlineCode, 'QF');
  assert.equal(f.aircraft, 'Airbus A330-300');
  assert.equal(f.passengers[0].seatNo, '30C');
  assert.equal(f.passengers[0].seat, 'aisle');
  assert.equal(f.passengers[0].reason, 'leisure');
  assert.deepEqual(f.passengers.map((p) => p.name), ['Adrian', 'Sam Lee']);
});

test('AirTrail import: old exports with codes, seats and a flight reason', () => {
  const file = JSON.stringify({ users: USERS, flights: [
    { date: '2019-01-02', from: { code: 'YMML' }, to: { code: 'YSSY' }, departure: null, arrival: null, duration: null, airline: 'QFA', flightNumber: 'QF400', aircraft: 'B738', aircraftReg: null, flightReason: 'business', note: 'Old one', seats: [{ userId: 'u1', guestName: null, seat: 'window', seatNumber: '5A', seatClass: 'economy' }] },
    { date: '2019-01-03', from: { code: 'ZZZZ' }, to: { code: 'YMML' }, departure: null, arrival: null, duration: null, airline: null, flightNumber: null, aircraft: null, aircraftReg: null, flightReason: null, note: null, seats: [] },
  ] });
  const r = parseAirTrail(file, lookup);
  assert.equal(r.flights.length, 1);
  assert.equal(r.skipped, 1);
  assert.deepEqual(r.unknown, ['ZZZZ']);
  const f = r.flights[0];
  assert.equal(f.from.city, 'Melbourne');
  assert.equal(f.to.iata, 'SYD');
  assert.equal(f.passengers[0].reason, 'business');
  assert.equal(f.passengers[0].seatNo, '5A');
  assert.equal(f.aircraft, 'B738');
});

test('AirTrail import: errors for files that are not exports', () => {
  assert.throws(() => parseAirTrail('not json', lookup), /JSON/);
  assert.throws(() => parseAirTrail('{"hello":1}', lookup), /AirTrail export/);
  assert.throws(() => parseAirTrail('{"schemaVersion":9,"flights":[]}', lookup), /newer AirTrail/);
});

test('AirTrail import through the API skips flights already in the log', async () => {
  const env = freshEnv();
  const api = client(env);
  const file = JSON.stringify({ users: USERS, flights: [
    { date: '2019-01-02', from: { code: 'MEL' }, to: { code: 'SYD' }, departure: null, arrival: null, duration: null, airline: null, flightNumber: 'QF400', aircraft: null, aircraftReg: null, flightReason: null, note: null, seats: [{ userId: 'u1', guestName: null, seat: null, seatNumber: null, seatClass: null }] },
    { date: '2019-01-09', from: { code: 'SYD' }, to: { code: 'MEL' }, departure: null, arrival: null, duration: null, airline: null, flightNumber: 'QF401', aircraft: null, aircraftReg: null, flightReason: null, note: null, seats: [{ userId: 'u1', guestName: null, seat: null, seatNumber: null, seatClass: null }] },
  ] });
  const { flights } = parseAirTrail(file, lookup);
  let r = (await api('POST', '/api/v1/flights/import', { household: 'home', source: 'airtrail', flights })).data;
  assert.deepEqual({ ...r, ids: r.ids.length }, { added: 2, skipped: 0, invalid: 0, ids: 2 });
  r = (await api('POST', '/api/v1/flights/import', { household: 'home', source: 'airtrail', flights })).data;
  assert.deepEqual({ ...r, ids: r.ids.length }, { added: 0, skipped: 2, invalid: 0, ids: 0 });
  const list = (await api('GET', '/api/v1/flights?household=home')).data.flights;
  assert.equal(list.length, 2);
  assert.equal(list[0].source, 'airtrail');
  assert.equal(list[0].day, '2019-01-09');
  assert.ok(list[0].minutes == null && list[0].distanceKm > 690);
});

test('Export for AirTrail reads back the same flights', () => {
  const flights = [{ day: '2026-03-02', precision: 'day', from: MEL, to: SYD, departs: '2026-03-01T20:00:00.000Z', arrives: '2026-03-01T21:25:00.000Z', minutes: 85, airline: 'Qantas', airlineCode: 'QF', flightNo: 'QF402', aircraft: 'Boeing 737-800', reg: 'VH-VZA', passengers: [{ name: 'Adrian', seatClass: 'business', seat: 'window', seatNo: '2A', reason: 'leisure' }, { name: 'Sam' }], note: '' }];
  const out = toAirTrail(flights);
  assert.equal(out.users.length, 2);
  assert.ok(out.users.every((u) => /^[A-Za-z0-9._-]{3,20}$/.test(u.username) && u.displayName.length >= 3));
  assert.equal(out.flights[0].from.code, 'YMML');
  assert.equal(out.flights[0].duration, 5100);
  assert.equal(out.flights[0].passengers.length, 2);
  const back = parseAirTrail(JSON.stringify(out), lookup).flights[0];
  assert.equal(back.flightNo, 'QF402');
  assert.equal(back.passengers[0].seatNo, '2A');
  assert.equal(back.passengers[1].name, 'Sam');
  assert.equal(back.minutes, 85);
  assert.equal(back.to.iata, 'SYD');
});
