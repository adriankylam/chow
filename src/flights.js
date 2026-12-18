// Flight log: every flight taken (or booked), per household, for the Flights page (map,
// stats, list). The web app looks airports up in public/assets/airports.v1.json and sends a
// small copy of each airport with the flight, so the log keeps showing even if the airport
// list changes. Imports (AirTrail exports, see public/assets/airtrail.js) are parsed in the
// browser and arrive here as plain flights; `key` stops the same flight coming in twice.

import { json, error } from './lib/http.js';
import { newId, parseJSON } from './db.js';
import { body, clean, text, num, int, need, pickHousehold, DAY_RE, sha256 } from './util.js';

export const SEAT_CLASSES = ['economy', 'economy+', 'business', 'first', 'private'];
export const SEATS = ['window', 'middle', 'aisle', 'pilot', 'copilot', 'jumpseat', 'other'];
export const REASONS = ['leisure', 'business', 'crew', 'other'];
const PRECISIONS = ['day', 'month', 'year'];
const MAX_IMPORT = 2000;

const iso = (v) => {
  if (!v) return null;
  const t = Date.parse(v);
  return Number.isFinite(t) && /^\d{4}-\d{2}-\d{2}T/.test(String(v)) ? new Date(t).toISOString() : null;
};

export function airportOf(v) {
  if (!v || typeof v !== 'object') return null;
  const a = {
    icao: clean(v.icao, 4).toUpperCase(), iata: clean(v.iata, 3).toUpperCase(), name: clean(v.name, 120), city: clean(v.city, 80),
    country: clean(v.country, 2).toUpperCase(), tz: clean(v.tz, 60),
  };
  if (!/^[A-Z0-9]{3,4}$/.test(a.icao)) a.icao = '';
  if (!/^[A-Z]{3}$/.test(a.iata)) a.iata = '';
  if (a.tz && !/^[A-Za-z_]+(\/[A-Za-z0-9_+-]+){0,2}$/.test(a.tz)) a.tz = '';
  const lat = num(v.lat); const lng = num(v.lng ?? v.lon);
  if (lat != null && lng != null && Math.abs(lat) <= 90 && Math.abs(lng) <= 180) { a.lat = lat; a.lng = lng; }
  if (!a.icao && !a.iata) return null;
  if (!a.name) a.name = a.iata || a.icao;
  for (const k of Object.keys(a)) if (a[k] === '') delete a[k];
  return a;
}
export const code = (a) => (a && (a.iata || a.icao)) || '';

// Great-circle distance in km.
export function distanceKm(a, b) {
  if (!a || !b || a.lat == null || b.lat == null) return null;
  const r = Math.PI / 180;
  const s = Math.sin(((b.lat - a.lat) * r) / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(((b.lng - a.lng) * r) / 2) ** 2;
  return Math.round(2 * 6371 * Math.asin(Math.min(1, Math.sqrt(s))));
}

const pickOne = (v, list) => (list.includes(v) ? v : null);

// Body -> columns. cur: the stored row when editing.
export function cleanFlight(b, cur = {}) {
  const pick = (k, f, col = k) => (b[k] !== undefined ? f(b[k]) : cur[col]);
  const from = b.from !== undefined ? airportOf(b.from) : parseJSON(cur.from_airport, null);
  const to = b.to !== undefined ? airportOf(b.to) : parseJSON(cur.to_airport, null);
  const out = {
    day: pick('day', (v) => (DAY_RE.test(v || '') ? v : null)),
    precision: pick('precision', (v) => pickOne(v, PRECISIONS) || 'day') || 'day',
    from_airport: from ? JSON.stringify(from) : null,
    to_airport: to ? JSON.stringify(to) : null,
    from_code: code(from),
    to_code: code(to),
    departs: pick('departs', iso),
    arrives: pick('arrives', iso),
    airline: pick('airline', (v) => clean(v, 80)) ?? '',
    airline_code: pick('airlineCode', (v) => clean(v, 3).toUpperCase().replace(/[^A-Z0-9]/g, ''), 'airline_code') ?? '',
    flight_no: pick('flightNo', (v) => clean(v, 10).toUpperCase().replace(/\s+/g, ''), 'flight_no') ?? '',
    aircraft: pick('aircraft', (v) => clean(v, 80)) ?? '',
    reg: pick('reg', (v) => clean(v, 10).toUpperCase()) ?? '',
    seat_class: pick('seatClass', (v) => pickOne(v, SEAT_CLASSES), 'seat_class') ?? null,
    seat: pick('seat', (v) => pickOne(v, SEATS)) ?? null,
    seat_no: pick('seatNo', (v) => clean(v, 5).toUpperCase(), 'seat_no') ?? '',
    reason: pick('reason', (v) => pickOne(v, REASONS)) ?? null,
    people: b.people !== undefined ? JSON.stringify((Array.isArray(b.people) ? b.people : []).map((x) => clean(x, 40)).filter(Boolean).slice(0, 12)) : cur.people || '[]',
    trip: pick('trip', (v) => clean(v, 60) || null) ?? null,
    note: pick('note', (v) => text(v, 2000)) ?? '',
  };
  let mins = pick('minutes', (v) => { const n = int(v); return n && n > 0 && n < 48 * 60 ? n : null; });
  if (out.departs && out.arrives && (b.departs !== undefined || b.arrives !== undefined)) {
    const m = Math.round((Date.parse(out.arrives) - Date.parse(out.departs)) / 60000);
    if (m > 0 && m < 48 * 60) mins = m;
  }
  out.minutes = mins ?? null;
  out.distance_km = distanceKm(from, to);
  if (!out.day && out.departs) out.day = out.departs.slice(0, 10);
  return out;
}

export function outFlight(f) {
  return {
    id: f.id, household: f.household, day: f.day, precision: f.precision,
    from: parseJSON(f.from_airport, null), to: parseJSON(f.to_airport, null),
    departs: f.departs, arrives: f.arrives, minutes: f.minutes, distanceKm: f.distance_km,
    airline: f.airline, airlineCode: f.airline_code, flightNo: f.flight_no, aircraft: f.aircraft, reg: f.reg,
    seatClass: f.seat_class, seat: f.seat, seatNo: f.seat_no, reason: f.reason, people: parseJSON(f.people, []),
    trip: f.trip, note: f.note, source: f.source, createdAt: f.created_at, updatedAt: f.updated_at,
  };
}

// The same flight from two imports: day, route, flight number and the people on it.
export async function flightKey(f) {
  return (await sha256([f.day, f.from_code, f.to_code, f.flight_no, f.departs || '', f.people].join('|'))).slice(0, 32);
}

const COLS = ['day', 'precision', 'from_airport', 'to_airport', 'from_code', 'to_code', 'departs', 'arrives', 'minutes', 'distance_km', 'airline', 'airline_code', 'flight_no', 'aircraft', 'reg', 'seat_class', 'seat', 'seat_no', 'reason', 'people', 'trip', 'note'];

function invalid(f) {
  if (!f.day) return ['day', 'Pick the day of the flight'];
  if (!f.from_code || !f.to_code) return ['airport', 'Pick both airports'];
  return null;
}

async function flightFor(env, ctx, id, min) {
  const row = await env.DB.prepare('SELECT * FROM flights WHERE id = ?').bind(id).first();
  if (!row) return { fail: error(404, 'not_found', 'No such flight') };
  const deny = need(ctx, row.household, min);
  return deny ? { fail: deny } : { row };
}

async function insert(env, household, user, f, source, key) {
  const id = newId();
  const t = Date.now();
  const r = await env.DB.prepare(`INSERT INTO flights (id, household, ${COLS.join(', ')}, source, source_key, created_by, created_at, updated_at)
    VALUES (?, ?, ${COLS.map(() => '?').join(', ')}, ?, ?, ?, ?, ?) ON CONFLICT(household, source_key) DO NOTHING`)
    .bind(id, household, ...COLS.map((c) => f[c] ?? null), source, key, user, t, t).run();
  return r.meta && r.meta.changes === 0 ? null : id;
}

export const flightRoutes = {
  'GET /api/v1/flights': async (req, env, ctx, p, url) => {
    const household = await pickHousehold(env, ctx, url.searchParams.get('household'));
    if (!household) return error(404, 'no_household', 'No such household');
    const rows = (await env.DB.prepare('SELECT * FROM flights WHERE household = ? ORDER BY day DESC, departs DESC, created_at DESC LIMIT 5000').bind(household).all()).results;
    return json({ household, flights: rows.map(outFlight) }, { cache: 'private, no-store' });
  },
  'POST /api/v1/flights': async (req, env, ctx) => {
    const b = await body(req);
    const household = await pickHousehold(env, ctx, b.household, 'cook');
    if (!household) return error(403, 'not_allowed', 'You need to be a cook in this household to log flights');
    const f = cleanFlight(b);
    const bad = invalid(f);
    if (bad) return error(400, ...bad);
    const id = await insert(env, household, ctx.user.email, f, 'satchel', `m:${newId()}`);
    return json({ flight: outFlight(await env.DB.prepare('SELECT * FROM flights WHERE id = ?').bind(id).first()) }, { status: 201 });
  },
  // Many flights at once (an import). -> { added, skipped }. skipped: already in the log.
  'POST /api/v1/flights/import': async (req, env, ctx) => {
    const b = await body(req);
    const household = await pickHousehold(env, ctx, b.household, 'cook');
    if (!household) return error(403, 'not_allowed', 'You need to be a cook in this household to import flights');
    const list = Array.isArray(b.flights) ? b.flights : [];
    if (!list.length) return error(400, 'empty', 'No flights to import');
    if (list.length > MAX_IMPORT) return error(400, 'too_many', `Import at most ${MAX_IMPORT} flights at a time`);
    const source = clean(b.source, 20).toLowerCase().replace(/[^a-z0-9-]/g, '') || 'import';
    let added = 0; let skipped = 0; let bad = 0;
    for (const raw of list) {
      const f = cleanFlight(raw || {});
      if (invalid(f)) { bad++; continue; }
      if (await insert(env, household, ctx.user.email, f, source, `i:${await flightKey(f)}`)) added++; else skipped++;
    }
    return json({ added, skipped, invalid: bad });
  },
  'PUT /api/v1/flights/:id': async (req, env, ctx, { id }) => {
    const { row, fail } = await flightFor(env, ctx, id, 'cook');
    if (fail) return fail;
    const f = cleanFlight(await body(req), row);
    const bad = invalid(f);
    if (bad) return error(400, ...bad);
    await env.DB.prepare(`UPDATE flights SET ${COLS.map((c) => `${c} = ?`).join(', ')}, updated_at = ? WHERE id = ?`).bind(...COLS.map((c) => f[c] ?? null), Date.now(), id).run();
    return json({ flight: outFlight(await env.DB.prepare('SELECT * FROM flights WHERE id = ?').bind(id).first()) });
  },
  'DELETE /api/v1/flights/:id': async (req, env, ctx, { id }) => {
    const { fail } = await flightFor(env, ctx, id, 'cook');
    if (fail) return fail;
    await env.DB.prepare('DELETE FROM flights WHERE id = ?').bind(id).run();
    return json({ ok: true });
  },
};
