// Flights, the AirTrail feature set: other apps' imports, tracks, custom fields, public pages,
// the calendar feed, visited countries and lookups.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { freshEnv, client } from './helpers.js';
import { detectPlatform, parseFlightFile, toCsv } from '../public/assets/flightimport.js';
import { parseGpx, parseKml, parseTrackCsv, parseReadsb, pickLeg, detectTimes, parseTrackFile } from '../public/assets/flighttrack.js';
import { zonedIso, flightStats, delayMinutes } from '../public/assets/flightcommon.js';
import { indexAirports } from '../public/assets/airports.js';
import { fieldValue, redact, sharedFlights, cleanShare, trackKm, cleanTrack } from '../src/flights.js';

const idx = indexAirports(JSON.parse(readFileSync(new URL('../public/assets/airports.v1.json', import.meta.url))));
const lookup = (c) => idx.byCode.get(c) || null;
const MEL = idx.byCode.get('MEL');
const SYD = idx.byCode.get('SYD');
const parse = (name, text, opts) => { const p = detectPlatform(name, text); return { p, ...parseFlightFile(p, text, lookup, opts) }; };

test('airports know their continent', () => {
  assert.equal(idx.continents.AU, 'OC');
  assert.equal(idx.continents.JP, 'AS');
});

test('times: local airport time to UTC, across daylight saving', () => {
  assert.equal(zonedIso('2026-01-15', '07:00', 'Australia/Melbourne'), '2026-01-14T20:00:00.000Z');
  assert.equal(zonedIso('2026-07-15', '07:00', 'Australia/Melbourne'), '2026-07-14T21:00:00.000Z');
  assert.equal(zonedIso('2026-07-15', '07:00', 'Europe/London'), '2026-07-15T06:00:00.000Z');
});

test('import: MyFlightradar24 CSV', () => {
  const csv = 'Date,Flight number,From,To,Dep time,Arr time,Duration,Airline,Aircraft,Registration,Seat number,Seat type,Flight class,Flight reason,Note,Dep_id,Arr_id,Airline_id,Aircraft_id\n'
    + '2024-06-14,QF79,Melbourne / Tullamarine (MEL/YMML),Tokyo / Haneda (HND/RJTT),10:00:00,19:30:00,09:30:00,Qantas (QF/QFA),Airbus A330-300 (A333),VH-QPA,30C,3,1,1,,1,2,3,4\n'
    + '2019,,Sydney (SYD/YSSY),Melbourne (MEL/YMML),,,,,,,,,,,,,,,\n';
  const r = parse('flights.csv', csv);
  assert.equal(r.p, 'fr24');
  assert.equal(r.flights.length, 2);
  const [f, g] = r.flights;
  assert.equal(f.departs, '2024-06-14T00:00:00.000Z');
  assert.equal(f.arrives, '2024-06-14T10:30:00.000Z');
  assert.equal(f.minutes, 630);
  assert.equal(f.airlineCode, 'QF');
  assert.equal(f.aircraftCode, 'A333');
  assert.deepEqual([f.passengers[0].seat, f.passengers[0].seatClass, f.passengers[0].reason, f.passengers[0].seatNo], ['aisle', 'economy', 'leisure', '30C']);
  assert.equal(g.precision, 'year');
  assert.equal(g.day, '2019-01-01');
});

test('import: Flighty CSV skips cancelled flights and keeps the timetable', () => {
  const csv = 'Date,Airline,Flight,From,To,Dep Terminal,Dep Gate,Arr Terminal,Arr Gate,Canceled,Diverted To,Gate Departure (Scheduled),Gate Departure (Actual),Take off (Scheduled),Take off (Actual),Landing (Scheduled),Landing (Actual),Gate Arrival (Scheduled),Gate Arrival (Actual),Aircraft Type Name,Tail Number,PNR,Seat,Seat Type,Cabin Class,Flight Reason,Notes\n'
    + '2026-03-02,QFA,402,MEL,SYD,1,5,3,12,false,,2026-03-02T07:00,2026-03-02T07:10,2026-03-02T07:15,2026-03-02T07:25,2026-03-02T08:10,2026-03-02T08:30,2026-03-02T08:25,2026-03-02T08:45,Boeing 737-800,VH-VZA,ABC123,2A,WINDOW,Business,Personal,\n'
    + '2026-03-05,QFA,409,SYD,MEL,,,,,true,,2026-03-05T18:00,,,,,,2026-03-05T19:35,,,,,,,,,\n';
  const r = parse('FlightyExport.csv', csv);
  assert.equal(r.p, 'flighty');
  assert.equal(r.flights.length, 1);
  assert.equal(r.skipped, 1);
  const f = r.flights[0];
  assert.equal(f.flightNo, 'QFA402');
  assert.equal(f.depTerminal, '1');
  assert.equal(f.arrGate, '12');
  assert.equal(f.pnr, 'ABC123');
  assert.equal(delayMinutes(f), 20);
  assert.equal(f.passengers[0].seatClass, 'business');
  assert.equal(f.passengers[0].reason, 'leisure');
});

test('import: OpenFlights, JetLog, JetLovers, byAir, LogMyTrip, Miles & More', () => {
  let r = parse('openflights.csv', 'Date,From,To,Flight_Number,Airline,Distance,Duration,Seat,Seat_Type,Class,Reason,Plane,Registration,Trip,Note,From_OID,To_OID,Airline_OID,Plane_OID\n2019-05-01 08:30,MEL,SYD,QF404,Qantas,439,01:25,12A,W,Y,B,Boeing 737,,Work,,1,2,3,4\n');
  assert.equal(r.p, 'openflights');
  assert.equal(r.flights[0].minutes, 85);
  assert.equal(r.flights[0].manualKm, 707);
  assert.equal(r.flights[0].passengers[0].reason, 'business');

  r = parse('jetlog.csv', 'date,origin,destination,departure_time,arrival_time,arrival_date,seat,ticket_class,purpose,duration,distance,airplane,airline,tail_number,flight_number,notes\n2023-01-05,YMML,NZAA,09:00,14:05,,window,economy,leisure,,,A320,QF,,QF143,\n');
  assert.equal(r.p, 'jetlog');
  assert.equal(r.flights[0].to.iata, 'AKL');
  assert.equal(r.flights[0].minutes, 185);

  r = parse('jetlovers.csv', 'date,flightnum,from,to,airline,aircraft,aircraft_reg,seat,seat_type,class,reason,miles\n2021-11-02,VA820,MEL,SYD,Virgin Australia,B738,VH-YIA,3C,A,C,L,439\n');
  assert.equal(r.p, 'jetlovers');
  assert.equal(r.flights[0].airlineCode, 'VA');
  assert.equal(r.flights[0].passengers[0].seatClass, 'business');

  const byair = 'flight_date,flight_code,departure_airport_code,arrival_airport_code,departure_time,arrival_time,booking_code,seat_number,seat_type,seat_class,ownership\n2022-07-01,VA820,MEL,SYD,06:00,07:25,XYZ123,3C,aisle,business,mine\n2022-07-02,VA821,SYD,MEL,06:00,07:35,,,,,friend\n';
  r = parse('byair.csv', byair, { mineOnly: true });
  assert.equal(r.p, 'byair');
  assert.equal(r.flights.length, 1);
  assert.equal(r.flights[0].pnr, 'XYZ123');
  assert.equal(parse('byair.csv', byair, { mineOnly: false }).flights.length, 2);

  r = parse('logmytrip.csv', 'departure_airport,arrival_airport,departure_time,arrival_time,operated_as,marketed_as,airline,aircraft,tail_number,booking_number,seat_number,seat_type,flight_class,flight_reason,duration,general_review,companions\nMelbourne (MEL/YMML),Perth (PER/YPPH),2024-08-01 09:00,2024-08-01 11:05,QF775,,Qantas (QF/QFA),Boeing 737-800 (B738),VH-VXA,,,,Business,Leisure,245,,Sam\n');
  assert.equal(r.p, 'logmytrip');
  assert.equal(r.flights[0].minutes, 245);
  assert.equal(r.flights[0].aircraftCode, 'B738');
  assert.match(r.flights[0].note, /With: Sam/);

  r = parse('segments.json', JSON.stringify({ SegmentListResponses: [{ DepartureDate: '2023-05-02', DepartureTime: '10:15', ArrivalDate: '2023-05-02', ArrivalTime: '11:20', OriginAirportCode: 'FRA', DestinationAirportCode: 'MUC', AirlineDesignatorCode: 'LH', FlightNumber: '100', AircraftCode: 'A321' }] }));
  assert.equal(r.p, 'milesandmore');
  assert.equal(r.flights[0].flightNo, 'LH100');
  assert.equal(r.flights[0].minutes, 65);
});

test('import: TripIt calendar and App in the Air', () => {
  const ics = 'BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nSUMMARY:QF1 SYD to LHR\r\nDTSTART;TZID=Australia/Sydney:20250110T153000\r\nDTEND:20250111T055000Z\r\nEND:VEVENT\r\nBEGIN:VEVENT\r\nSUMMARY:Hotel in London\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n';
  let r = parse('tripit.ics', ics);
  assert.equal(r.p, 'tripit');
  assert.equal(r.flights.length, 1);
  assert.equal(r.flights[0].departs, '2025-01-10T04:30:00.000Z');
  assert.equal(r.flights[0].to.iata, 'LHR');

  const aita = 'Ownership.MINE;Trip to Singapore\nflights:\nECONOMY;14A;x;QF;35;z;MEL;SIN;2024-02-01T11:00:00;2024-02-01T19:00:00;2024-02-01T22:00:00;2024-02-02T03:00:00;\nhotels:\nOwnership.FOLLOWED;Friend\nflights:\nECONOMY;;x;SQ;218;z;SIN;MEL;2024-02-03T11:00:00;2024-02-03T18:00:00;2024-02-03T19:00:00;2024-02-04T06:00:00;\nhotels:\n';
  r = parse('data.txt', aita, { mineOnly: true });
  assert.equal(r.p, 'aita');
  assert.equal(r.flights.length, 1);
  assert.equal(r.flights[0].flightNo, 'QF35');
  assert.equal(r.flights[0].minutes, 480);
});

test('export: CSV has a row per flight', () => {
  const csv = toCsv([{ day: '2026-03-02', precision: 'day', from: MEL, to: SYD, flightNo: 'QF402', note: 'Says "hi", twice', passengers: [{ name: 'Adrian' }] }]);
  const lines = csv.trim().split(/\r?\n/);
  assert.equal(lines.length, 2);
  assert.match(lines[1], /"Says ""hi"", twice"/);
});

test('tracks: GPX, KML, CSV and readsb traces', () => {
  const gpx = '<gpx><trk><trkseg><trkpt lat="-37.67" lon="144.84"><ele>100</ele><time>2026-03-01T20:10:00Z</time></trkpt><trkpt lat="-35" lon="148"><ele>11000</ele><time>2026-03-01T20:40:00Z</time></trkpt></trkseg></trk></gpx>';
  const g = parseGpx(gpx);
  assert.equal(g.length, 2);
  assert.equal(g[1][2], 36089);
  assert.equal(g[0][3], Date.parse('2026-03-01T20:10:00Z') / 1000);
  const kml = '<kml><gx:Track><when>2026-03-01T20:10:00Z</when><when>2026-03-01T20:40:00Z</when><gx:coord>144.84 -37.67 30</gx:coord><gx:coord>148 -35 10000</gx:coord></gx:Track></kml>';
  assert.equal(parseKml(kml).length, 2);
  const csv = 'Timestamp,UTC,Callsign,Position,Altitude,Speed,Direction\n1772395800,2026-03-01T20:10:00Z,QFA402,"-37.67,144.84",0,20,90\n1772397600,2026-03-01T20:40:00Z,QFA402,"-35,148",36000,450,60\n1772399400,2026-03-01T21:10:00Z,QFA402,"-33.94,151.18",0,15,10\n';
  const c = parseTrackCsv(csv);
  assert.equal(c.length, 3);
  assert.deepEqual(c[1].slice(0, 3), [-35, 148, 36000]);
  const trace = { timestamp: 1772395800, trace: [[0, -37.67, 144.84, 'ground', 10, 0, 0], [600, -37.5, 145, 3000, 200, 0, 0], [3000, -33.9, 151.1, 'ground', 20, 0, 0], [7000, -33.9, 151.1, 'ground', 5, 0, 2], [7600, -33.5, 151.5, 5000, 250, 0, 1]] };
  const legs = parseReadsb(trace);
  assert.equal(legs.length, 2);
  assert.equal(pickLeg(legs, MEL, SYD), 0);
  assert.equal(legs[1][1][6], 1);
  const t = detectTimes(legs[0]);
  assert.equal(t.takeoff, 1772395800 + 600);
  assert.equal(t.landing, 1772395800 + 3000);
  assert.equal(parseTrackFile('a.json', JSON.stringify(trace)).format, 'readsb');
  assert.throws(() => parseTrackFile('a.txt', ''), /gpx/);
});

test('tracks: length leaves out impossible jumps', () => {
  const pts = cleanTrack([[0, 0, null, 0], [0, 1, null, 300], [10, 1, null, 301], [0, 2, null, 600], ['x', 1]]);
  assert.equal(pts.length, 4);
  assert.ok(Math.abs(trackKm(pts) - 222) < 3, `${trackKm(pts)}`);
});

test('custom fields: types and rules', () => {
  const num = { label: 'Price', type: 'number', rules: { min: 0, max: 5000 } };
  assert.equal(fieldValue(num, '120'), 120);
  assert.throws(() => fieldValue(num, '-1'), /0 or more/);
  assert.throws(() => fieldValue({ label: 'Code', type: 'text', rules: { pattern: '^[A-Z]{2}$' } }, 'abc'), /right format/);
  assert.equal(fieldValue({ label: 'Meal', type: 'select', options: ['Veg', 'Fish'], rules: {} }, 'Fish'), 'Fish');
  assert.throws(() => fieldValue({ label: 'Meal', type: 'select', options: ['Veg'], rules: {} }, 'Beef'), /options/);
  assert.deepEqual(fieldValue({ label: 'Perks', type: 'multi', options: ['Lounge', 'Wifi'], rules: {} }, ['Wifi', 'Spa']), ['Wifi']);
  assert.equal(fieldValue({ label: 'X', type: 'text', rules: {} }, ''), undefined);
});

test('flights API: custom fields are checked, kept and editable', async () => {
  const env = freshEnv();
  const api = client(env);
  let r = await api('POST', '/api/v1/flight-fields', { household: 'home', label: 'Ticket price', key: 'Ticket Price', type: 'number', required: true, rules: { min: 0 } });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  assert.equal(r.data.field.key, 'ticket_price');
  r = await api('POST', '/api/v1/flight-fields', { household: 'home', label: 'Meal', key: 'meal', scope: 'passenger', type: 'select', options: ['Veg', 'Fish'] });
  assert.equal(r.status, 201);
  assert.equal((await api('POST', '/api/v1/flight-fields', { household: 'home', label: 'Again', key: 'meal', scope: 'passenger' })).status, 409);
  const base = { household: 'home', day: '2026-03-02', from: MEL, to: SYD };
  assert.equal((await api('POST', '/api/v1/flights', base)).status, 400);
  assert.equal((await api('POST', '/api/v1/flights', { ...base, custom: { ticket_price: -5 } })).status, 400);
  assert.equal((await api('POST', '/api/v1/flights', { ...base, custom: { ticket_price: 199 }, passengers: [{ name: 'Sam', custom: { meal: 'Beef' } }] })).status, 400);
  r = await api('POST', '/api/v1/flights', { ...base, custom: { ticket_price: 199 }, passengers: [{ name: 'Sam', custom: { meal: 'Fish' } }] });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  assert.deepEqual(r.data.flight.custom, { ticket_price: 199 });
  assert.deepEqual(r.data.flight.passengers[0].custom, { meal: 'Fish' });
  const list = (await api('GET', '/api/v1/flights?household=home')).data;
  assert.equal(list.fields.length, 2);
  assert.equal(list.lookup.aerodatabox, false);
});

test('flights API: tracks are stored in R2 and set the distance flown', async () => {
  const env = freshEnv();
  const api = client(env);
  const f = (await api('POST', '/api/v1/flights', { household: 'home', day: '2026-03-02', from: MEL, to: SYD })).data.flight;
  assert.equal((await api('PUT', `/api/v1/flights/${f.id}/track`, { points: [[1, 2]] })).status, 400);
  const pts = [[-37.67, 144.84, 0, 100], [-35, 148, 36000, 1900], [-33.94, 151.18, 0, 3700]];
  const r = await api('PUT', `/api/v1/flights/${f.id}/track`, { points: pts, format: 'gpx', name: 'qf402.gpx' });
  assert.equal(r.status, 200);
  assert.ok(r.data.flight.hasTrack);
  assert.ok(r.data.flight.trackKm > 700 && r.data.flight.km === r.data.flight.trackKm);
  const t = (await api('GET', `/api/v1/flights/${f.id}/track`)).data;
  assert.equal(t.points.length, 3);
  assert.equal(t.format, 'gpx');
  const gone = (await api('DELETE', `/api/v1/flights/${f.id}/track`)).data.flight;
  assert.equal(gone.hasTrack, false);
  assert.equal(gone.km, gone.distanceKm);
  assert.equal(env.FILES.store.size, 0);
});

test('public pages show only what is switched on, and expire', async () => {
  const env = freshEnv();
  const api = client(env);
  const add = (day, extra = {}) => api('POST', '/api/v1/flights', { household: 'home', day, from: MEL, to: SYD, flightNo: 'QF402', pnr: 'SECRET', note: 'Private note', depGate: '5', passengers: [{ name: 'Adrian', seatNo: '2A', seatClass: 'business' }, { name: 'Sam' }], ...extra });
  await add('2020-03-02');
  await add('2099-03-02');
  let r = await api('POST', '/api/v1/flight-shares', { household: 'home', name: 'Where I have been', slug: 'my-flights', settings: { flights: 'past', seat: true } });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  assert.equal(r.data.share.token, 'my-flights');
  assert.equal((await api('POST', '/api/v1/flight-shares', { household: 'home', slug: 'my-flights' })).status, 409);
  assert.equal((await api('POST', '/api/v1/flight-shares', { household: 'home', slug: 'no' })).status, 400);
  const pub = (await api('GET', '/api/public/flights/my-flights')).data;
  assert.equal(pub.flights.length, 1);
  const f = pub.flights[0];
  assert.equal(f.flightNo, 'QF402');
  assert.equal(f.seatNo, '2A');
  assert.equal(f.day, '2020-03-02');
  for (const k of ['pnr', 'note', 'depGate', 'passengers', 'people', 'custom', 'departs']) assert.equal(f[k], undefined, k);
  assert.equal(f.id.length, 8);
  await api('PUT', '/api/v1/flight-shares/my-flights', { days: -1, until: '2000-01-01' });
  assert.equal((await api('GET', '/api/public/flights/my-flights')).status, 404);
  const list = (await api('GET', '/api/v1/flight-shares?household=home')).data.shares;
  assert.equal(list.length, 0);
});

test('calendar feed: one event per flight with a reminder', async () => {
  const env = freshEnv();
  const api = client(env);
  await api('POST', '/api/v1/flights', { household: 'home', day: '2026-03-02', from: MEL, to: SYD, departs: '2026-03-01T20:00:00Z', arrives: '2026-03-01T21:25:00Z', flightNo: 'QF402', passengers: [{ name: 'Adrian' }] });
  await api('POST', '/api/v1/flights', { household: 'home', day: '2019-01-01', precision: 'year', from: SYD, to: MEL });
  const s = (await api('POST', '/api/v1/flight-shares', { household: 'home', kind: 'ics', settings: { reminder: 60, emoji: true } })).data.share;
  assert.ok(s.token.length >= 32);
  const r = await api('GET', `/api/public/flights/${s.token}/calendar.ics`);
  assert.equal(r.status, 200);
  assert.equal((r.data.match(/BEGIN:VEVENT/g) || []).length, 1);
  assert.match(r.data, /DTSTART:20260301T200000Z/);
  assert.match(r.data, /SUMMARY:✈️ QF402 MEL → SYD/);
  assert.match(r.data, /TRIGGER:-PT60M/);
  assert.equal((await api('GET', `/api/public/flights/${s.token}`)).status, 404);
  const mine = await api('GET', '/api/v1/flights/calendar?household=home');
  assert.match(mine.data, /BEGIN:VCALENDAR/);
});

test('share settings and redaction rules', () => {
  const s = cleanShare({ map: false, tracks: true, dates: false, times: true, flights: 'range', from: '2020-01-01', to: 'nope' }, 'page');
  assert.equal(s.tracks, false);
  assert.equal(s.times, false);
  assert.equal(s.to, undefined);
  const f = { id: 'abcdefgh1234', day: '2021-05-01', from: MEL, to: SYD, people: ['Sam'], passengers: [{ name: 'Sam', reason: 'business' }], hasTrack: true };
  assert.equal(redact(f, s).day, undefined);
  assert.equal(sharedFlights([f], s).length, 1);
  assert.equal(sharedFlights([f], { ...s, person: 'Adrian' }).length, 0);
  assert.equal(cleanShare({ reminder: 7 }, 'ics').reminder, 120);
});

test('visited countries: per person, fill without overwriting', async () => {
  const env = freshEnv();
  const api = client(env);
  assert.equal((await api('PUT', '/api/v1/visited-countries', { code: 'JP', status: 'lived', note: 'Two years' })).status, 200);
  assert.equal((await api('PUT', '/api/v1/visited-countries', { code: 'JP', status: 'nope' })).status, 400);
  await api('PUT', '/api/v1/visited-countries', { countries: [{ code: 'JP', status: 'visited' }, { code: 'NZ', status: 'visited' }], keep: true });
  let list = (await api('GET', '/api/v1/visited-countries')).data.countries;
  assert.deepEqual(list.map((c) => [c.code, c.status]), [['JP', 'lived'], ['NZ', 'visited']]);
  await api('POST', '/api/v1/households/home/members', { email: 'sam@example.com', role: 'cook', name: 'Sam' });
  const other = client(env, 'sam@example.com');
  assert.equal((await other('GET', '/api/v1/visited-countries')).data.countries.length, 0);
  await api('DELETE', '/api/v1/visited-countries/nz');
  list = (await api('GET', '/api/v1/visited-countries')).data.countries;
  assert.equal(list.length, 1);
});

test('lookups: flight number and aircraft through adsbdb', async () => {
  const env = freshEnv();
  const api = client(env);
  const real = globalThis.fetch;
  const seen = [];
  globalThis.fetch = async (url) => {
    seen.push(String(url));
    if (/callsign\/QF35$/.test(url)) return Response.json({ response: { flightroute: { airline: { name: 'Qantas', iata: 'QF' }, origin: { icao_code: 'YMML', iata_code: 'MEL', name: 'Melbourne', latitude: -37.67, longitude: 144.84 }, destination: { icao_code: 'WSSS', iata_code: 'SIN', name: 'Changi', latitude: 1.35, longitude: 103.99 } } } });
    if (/aircraft\/VH-ZNA$/.test(url)) return Response.json({ response: { aircraft: { registration: 'VH-ZNA', manufacturer: 'Boeing', type: '787-9', icao_type: 'B789', registered_owner: 'Qantas' } } });
    if (/planespotters/.test(url)) return Response.json({ photos: [] });
    return new Response('nope', { status: 404 });
  };
  try {
    let r = await api('GET', '/api/v1/flights/lookup?no=qf35&day=2026-03-02');
    assert.equal(r.status, 200);
    assert.equal(r.data.source, 'adsbdb');
    assert.equal(r.data.matches[0].to.iata, 'SIN');
    assert.equal((await api('GET', '/api/v1/flights/lookup?no=hello')).status, 400);
    r = await api('GET', '/api/v1/flights/aircraft/vh-zna');
    assert.equal(r.data.aircraft.aircraftCode, 'B789');
    assert.equal(r.data.photo, null);
  } finally { globalThis.fetch = real; }
  assert.ok(seen.every((u) => u.startsWith('https://api.adsbdb.com/') || u.startsWith('https://api.planespotters.net/')));
});

test('statistics: totals, continents, classes and punctuality', () => {
  const list = [
    { day: '2024-06-14', precision: 'day', from: MEL, to: idx.byCode.get('HND'), km: 8000, minutes: 630, airline: 'Qantas', passengers: [{ name: 'Adrian', seatClass: 'business', reason: 'leisure' }], arrSched: '2024-06-14T10:00:00Z', arrives: '2024-06-14T10:30:00Z' },
    { day: '2024-06-20', precision: 'day', from: idx.byCode.get('HND'), to: MEL, km: 8000, minutes: 600, airline: 'Qantas', passengers: [{ name: 'Adrian', seatClass: 'economy' }], arrSched: '2024-06-20T10:00:00Z', arrives: '2024-06-20T10:05:00Z' },
  ];
  const s = flightStats(list, { continents: idx.continents });
  assert.equal(s.flights, 2);
  assert.equal(s.km, 16000);
  assert.equal(s.countries.size, 2);
  assert.deepEqual([...s.conts.keys()].sort(), ['AS', 'OC']);
  assert.equal(s.late, 1);
  assert.equal(s.onTime, 1);
  assert.equal(s.lost, 30);
  assert.equal(s.top(s.routes)[0].n, 2);
  assert.equal(s.classes.get('business').n, 1);
});
