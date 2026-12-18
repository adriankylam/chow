// Flight files from other apps -> Satchel flights. Pure functions (no DOM), run in the
// browser. Written from each app's export format; every parser returns
// { flights, unknown: [codes], skipped } with flights shaped like POST /api/v1/flights.
// lookup(code) -> an airport from airports.v1.json by IATA or ICAO code (or null).

import { zonedIso } from './flightcommon.js';
import { csvRows, headerKey } from './flighttrack.js';

const SEAT_CLASSES = ['economy', 'economy+', 'business', 'first', 'private'];
const SEATS = ['window', 'middle', 'aisle', 'pilot', 'copilot', 'jumpseat', 'other'];
const REASONS = ['leisure', 'business', 'crew', 'other'];
const one = (v, list) => (list.includes(v) ? v : null);
const str = (v) => (v == null ? '' : String(v).trim());
const nul = (v) => { const s = str(v); return !s || s === '\\N' || s === 'N/A' ? '' : s; };
const DAY = /^\d{4}-\d{2}-\d{2}$/;

export const PLATFORMS = [
  ['airtrail', 'AirTrail (.json)', '.json'],
  ['fr24', 'MyFlightradar24 (.csv)', '.csv'],
  ['aita', 'App in the Air (.txt)', '.txt'],
  ['jetlog', 'JetLog (.csv)', '.csv'],
  ['tripit', 'TripIt (.ics)', '.ics'],
  ['flighty', 'Flighty (.csv)', '.csv'],
  ['byair', 'byAir (.csv)', '.csv'],
  ['jetlovers', 'JetLovers (.csv)', '.csv'],
  ['openflights', 'OpenFlights (.csv)', '.csv'],
  ['logmytrip', 'LogMyTrip (.csv)', '.csv'],
  ['milesandmore', 'Miles & More / Lufthansa (.json)', '.json'],
];

// Guess the app from the file name and the first bytes.
export function detectPlatform(name, textIn) {
  const head = textIn.slice(0, 4000);
  const firstLine = headerKeys(head.split(/\r?\n/)[0] || '');
  if (/BEGIN:VCALENDAR/.test(head)) return 'tripit';
  if (/^\s*[{[]/.test(head)) {
    if (/SegmentListResponses|"content"\s*:\s*\[\s*{\s*"departure"/.test(head)) return 'milesandmore';
    return 'airtrail';
  }
  if (/Ownership\.\w+;/.test(head)) return 'aita';
  const has = (...k) => k.every((x) => firstLine.includes(x));
  if (has('flight_number', 'dep_time', 'flight_class')) return 'fr24';
  if (has('origin', 'destination', 'ticket_class')) return 'jetlog';
  if (has('take_off_scheduled') || has('gate_departure_scheduled')) return 'flighty';
  if (has('departure_airport_code', 'arrival_airport_code')) return 'byair';
  if (has('flightnum', 'aircraft_reg')) return 'jetlovers';
  if (has('from_oid') || has('plane', 'trip', 'seat_type')) return 'openflights';
  if (has('departure_airport', 'arrival_airport', 'operated_as') || has('departure_airport', 'companions')) return 'logmytrip';
  return null;
}
const headerKeys = (line) => csvRows(line)[0] ? csvRows(line)[0].map(headerKey) : [];

function csvObjects(textIn) {
  const rows = csvRows(textIn);
  if (!rows.length) return [];
  const head = rows[0].map(headerKey);
  return rows.slice(1).map((r) => Object.fromEntries(head.map((h, i) => [h, r[i] == null ? '' : r[i]])));
}

// A flight with what every parser shares.
function make(o) {
  return {
    day: o.day, precision: o.precision || 'day', from: o.from, to: o.to,
    departs: o.departs || null, arrives: o.arrives || null,
    depSched: o.depSched || null, arrSched: o.arrSched || null, takeoffSched: o.takeoffSched || null, takeoffActual: o.takeoffActual || null, landingSched: o.landingSched || null, landingActual: o.landingActual || null,
    depTerminal: o.depTerminal || '', depGate: o.depGate || '', arrTerminal: o.arrTerminal || '', arrGate: o.arrGate || '',
    minutes: o.minutes || null, manualKm: o.manualKm || null,
    airline: o.airline || '', airlineCode: o.airlineCode || '', flightNo: str(o.flightNo).toUpperCase().replace(/\s+/g, ''),
    aircraft: o.aircraft || '', aircraftCode: o.aircraftCode || '', reg: o.reg || '', pnr: o.pnr || '',
    passengers: o.passengers || [{ name: o.person || '', seat: one(o.seat, SEATS), seatNo: str(o.seatNo).toUpperCase(), seatClass: one(o.seatClass, SEAT_CLASSES), reason: one(o.reason, REASONS) }],
    note: str(o.note).slice(0, 2000), custom: o.custom || {}, track: o.track || null,
  };
}
// Collects results; codes that aren't known go in unknown.
function collector(lookup) {
  const flights = []; const unknown = new Set(); let skipped = 0;
  const ap = (c) => { const k = str(c).toUpperCase(); if (!k) return null; const a = lookup(k); if (!a) unknown.add(k); return a; };
  return {
    ap, skip: () => { skipped++; },
    add: (o) => { if (!o.from || !o.to || !DAY.test(o.day || '')) { skipped++; return; } flights.push(make(o)); },
    done: () => ({ flights, unknown: [...unknown], skipped }),
  };
}
const local = (day, time, a) => (day && time ? zonedIso(day, time.slice(0, 5), a && a.tz) : null);
const isoLocal = (v, a) => { const m = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})/.exec(str(v)); return m ? zonedIso(m[1], m[2], a && a.tz) : null; };
const hms = (v) => { const m = /^(\d{1,3}):(\d{2})(?::(\d{2}))?$/.exec(str(v)); return m ? Number(m[1]) * 60 + Number(m[2]) + Math.round(Number(m[3] || 0) / 60) : null; };
const span = (a, b) => (a && b && b > a ? Math.round((Date.parse(b) - Date.parse(a)) / 60000) : null);
// Arrival before departure: the next day.
const after = (dep, arr) => { let x = arr; let n = 0; while (dep && x && x <= dep && n++ < 3) x = new Date(Date.parse(x) + 86400e3).toISOString(); return x; };
const fromFlightNo = (no) => { const m = /^([A-Z0-9]{2})(\d{1,5}[A-Z]?)$/.exec(str(no).toUpperCase()); return m && !/^\d\d$/.test(m[1]) ? m[1] : ''; };
const seatWord = (v) => { const s = str(v).toLowerCase(); if (!s) return null; if (s === 'captain') return 'pilot'; if (s === 'pilot') return 'copilot'; if (s === 'jump seat') return 'jumpseat'; return one(s, SEATS) || 'other'; };
const classWord = (v) => { const s = str(v).toLowerCase(); if (!s) return null; if (/premium|economy\s*\+|economy plus|^plus$/.test(s)) return 'economy+'; if (/first/.test(s)) return 'first'; if (/business/.test(s)) return 'business'; if (/private/.test(s)) return 'private'; return 'economy'; };
const reasonWord = (v) => { const s = str(v).toLowerCase(); if (!s) return null; if (/leisure|personal|vacation|holiday/.test(s)) return 'leisure'; if (/business|work/.test(s)) return 'business'; if (/crew/.test(s)) return 'crew'; return 'other'; };

// ---------- AirTrail ----------

function airtrailAirport(ref, lookup) {
  if (!ref || typeof ref !== 'object') return null;
  const codeOf = str(ref.icao) || str(ref.code) || str(ref.iata);
  const known = codeOf ? lookup(codeOf.toUpperCase()) || (str(ref.iata) ? lookup(str(ref.iata).toUpperCase()) : null) : null;
  if (Number.isFinite(ref.lat) && Number.isFinite(ref.lon) && str(ref.name)) {
    return {
      icao: str(ref.icao).toUpperCase() || (known && known.icao) || '', iata: str(ref.iata).toUpperCase() || (known && known.iata) || '',
      name: str(ref.name), city: str(ref.municipality) || (known && known.city) || '', country: str(ref.country).toUpperCase() || (known && known.country) || '',
      lat: ref.lat, lng: ref.lon, tz: str(ref.tz) && ref.tz !== 'UTC' ? ref.tz : (known && known.tz) || str(ref.tz),
    };
  }
  return known ? { ...known } : null;
}

export function parseAirTrail(input, lookup = () => null) {
  let data;
  try { data = typeof input === 'string' ? JSON.parse(input) : input; } catch { throw new Error('This isn\'t a JSON file. In AirTrail, export with Settings > Export > .json.'); }
  if (!data || !Array.isArray(data.flights)) throw new Error('This doesn\'t look like an AirTrail export (there\'s no list of flights).');
  if (typeof data.schemaVersion === 'number' && data.schemaVersion > 1) throw new Error(`This file comes from a newer AirTrail (format ${data.schemaVersion}). Satchel reads format 1.`);
  const users = new Map((Array.isArray(data.users) ? data.users : []).map((u) => [u.id, str(u.displayName) || str(u.username)]));
  const flights = []; const unknown = new Set(); let skipped = 0;
  for (const f of data.flights) {
    if (!f || typeof f !== 'object') { skipped++; continue; }
    const from = airtrailAirport(f.from, lookup); const to = airtrailAirport(f.to, lookup);
    if (!from || !to || !DAY.test(f.date || '')) {
      if (!from && f.from) unknown.add(str(f.from.icao) || str(f.from.code) || '?');
      if (!to && f.to) unknown.add(str(f.to.icao) || str(f.to.code) || '?');
      skipped++; continue;
    }
    const pax = Array.isArray(f.passengers) ? f.passengers : Array.isArray(f.seats) ? f.seats : [];
    const airline = f.airline && typeof f.airline === 'object' ? f.airline : null;
    const aircraft = f.aircraft && typeof f.aircraft === 'object' ? f.aircraft : null;
    const flightNo = str(f.flightNumber).toUpperCase().replace(/\s+/g, '');
    const track = f.track && Array.isArray(f.track.points) ? f.track : null;
    flights.push(make({
      day: f.date, precision: one(f.datePrecision, ['day', 'month', 'year']) || 'day', from, to,
      departs: f.departure, arrives: f.arrival, depSched: f.departureScheduled, arrSched: f.arrivalScheduled,
      takeoffSched: f.takeoffScheduled, takeoffActual: f.takeoffActual, landingSched: f.landingScheduled, landingActual: f.landingActual,
      depTerminal: str(f.departureTerminal), depGate: str(f.departureGate), arrTerminal: str(f.arrivalTerminal), arrGate: str(f.arrivalGate),
      minutes: Number.isFinite(f.duration) && f.duration > 0 ? Math.round(f.duration / 60) : null,
      manualKm: Number.isFinite(f.manualDistance) ? Math.round(f.manualDistance) : null,
      airline: airline ? str(airline.name) : '', airlineCode: airline ? str(airline.iata) || str(airline.icao) : str(typeof f.airline === 'string' ? f.airline : '') || fromFlightNo(flightNo),
      flightNo, aircraft: aircraft ? str(aircraft.name) || str(aircraft.icao) : str(typeof f.aircraft === 'string' ? f.aircraft : ''), aircraftCode: aircraft ? str(aircraft.icao) : '',
      reg: str(f.aircraftReg), note: str(f.note),
      custom: f.customFields && typeof f.customFields === 'object' ? f.customFields : {},
      passengers: (pax.length ? pax : [{}]).map((p) => ({
        name: (p && (users.get(p.userId) || str(p.guestName))) || '', seat: one(p && p.seat, SEATS), seatNo: str(p && p.seatNumber), seatClass: one(p && p.seatClass, SEAT_CLASSES),
        reason: one(p && (p.flightReason ?? f.flightReason), REASONS), custom: p && p.customFields && typeof p.customFields === 'object' ? p.customFields : {},
      })),
      track: track ? { points: track.points.map((pt) => (Array.isArray(pt) ? pt : [pt.lat, pt.lon ?? pt.lng, pt.alt ?? pt.altitude ?? null, pt.t ?? pt.time ?? null, pt.gs ?? null, pt.ground == null ? null : pt.ground ? 1 : 0, 0])), format: str(track.sourceFormat), name: str(track.sourceName) } : null,
    }));
  }
  return { flights, unknown: [...unknown], skipped, people: [...new Set(flights.flatMap((x) => x.passengers.map((p) => p.name)).filter(Boolean))] };
}

// Satchel flights -> an AirTrail JSON file. Everyone on the log becomes an AirTrail user in
// the file; AirTrail's import maps them to its own users.
export function toAirTrail(flights) {
  const names = [...new Set(flights.flatMap((f) => ((f.passengers || []).length ? f.passengers.map((p) => p.name || 'Me') : ['Me'])))];
  const users = names.map((n, i) => ({ id: `satchel-${i + 1}`, username: `traveller${i + 1}`, displayName: n.length >= 3 ? n : `${n}...`.slice(0, 3) }));
  const idOf = new Map(names.map((n, i) => [n, users[i].id]));
  const ref = (a) => ({ code: (a && (a.icao || a.iata)) || '' });
  return {
    users,
    flights: [...flights].sort((a, b) => a.day.localeCompare(b.day) || String(a.departs || '').localeCompare(String(b.departs || ''))).map((f) => ({
      date: f.day, datePrecision: f.precision || 'day', from: ref(f.from), to: ref(f.to),
      departure: f.departs || null, arrival: f.arrives || null,
      departureScheduled: f.depSched || null, arrivalScheduled: f.arrSched || null, takeoffScheduled: f.takeoffSched || null, takeoffActual: f.takeoffActual || null, landingScheduled: f.landingSched || null, landingActual: f.landingActual || null,
      departureTerminal: f.depTerminal || null, departureGate: f.depGate || null, arrivalTerminal: f.arrTerminal || null, arrivalGate: f.arrGate || null,
      duration: f.minutes ? f.minutes * 60 : null,
      manualDistance: f.manualKm || null,
      airline: f.airline ? { name: f.airline, icao: null, iata: /^[A-Z0-9]{2}$/.test(f.airlineCode || '') ? f.airlineCode : null } : null,
      flightNumber: f.flightNo || null,
      aircraft: f.aircraft && /^[A-Z0-9]{2,4}$/.test(f.aircraftCode || '') ? { name: f.aircraft, icao: f.aircraftCode } : null,
      aircraftReg: f.reg || null,
      note: [f.note, f.aircraft && !/^[A-Z0-9]{2,4}$/.test(f.aircraftCode || '') ? `Aircraft: ${f.aircraft}` : '', f.pnr ? `Booking: ${f.pnr}` : ''].filter(Boolean).join('\n') || null,
      passengers: ((f.passengers || []).length ? f.passengers : [{ name: 'Me' }]).map((p) => ({
        userId: idOf.get(p.name || 'Me'), guestName: null, seat: p.seat || null, seatNumber: p.seatNo || null, seatClass: p.seatClass || null, flightReason: p.reason || null, customFields: {},
      })),
    })),
  };
}

// ---------- MyFlightradar24 ----------

export function parseFr24(textIn, lookup) {
  const c = collector(lookup);
  const SEAT = { 1: 'window', 2: 'middle', 3: 'aisle' }; const CLASS = { 1: 'economy', 2: 'business', 3: 'first', 4: 'economy+', 5: 'private' }; const REASON = { 1: 'leisure', 2: 'business', 3: 'crew', 4: 'other' };
  const codeIn = (s) => { const m = /\(([A-Z0-9]{3})?\/([A-Z]{4})\)/i.exec(s); return m ? m[2] || m[1] : str(s); };
  for (const r of csvObjects(textIn)) {
    const m = /^(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?$/.exec(str(r.date));
    if (!m) { c.skip(); continue; }
    const from = c.ap(codeIn(r.from)); const to = c.ap(codeIn(r.to));
    const day = `${m[1]}-${m[2] || '01'}-${m[3] || '01'}`; const precision = m[3] ? 'day' : m[2] ? 'month' : 'year';
    const al = /(.*) \(([0-9A-Z]{0,2})\/([A-Z]{3})\)/i.exec(str(r.airline));
    const ac = /(.*) \(([A-Z0-9-]{1,4})\)/.exec(str(r.aircraft));
    const departs = precision === 'day' ? local(day, nul(r.dep_time), from) : null;
    const arrives = precision === 'day' ? after(departs, local(day, nul(r.arr_time), to)) : null;
    c.add({
      day, precision, from, to, departs, arrives, minutes: span(departs, arrives) || hms(r.duration),
      airline: al ? str(al[1]) : '', airlineCode: al ? al[2] || al[3] : '', flightNo: nul(r.flight_number),
      aircraft: ac ? str(ac[1]) : '', aircraftCode: ac ? ac[2] : '', reg: nul(r.registration), note: nul(r.note),
      seat: SEAT[str(r.seat_type)] || null, seatNo: nul(r.seat_number), seatClass: CLASS[str(r.flight_class)] || null, reason: REASON[str(r.flight_reason)] || null,
    });
  }
  return c.done();
}

// ---------- App in the Air ----------

export function parseAita(textIn, lookup, { mineOnly = true } = {}) {
  const c = collector(lookup);
  const CLASS = { FIRST: 'first', BUSINESS: 'business', PLUS: 'economy+', ECONOMY: 'economy', ECOLIGHT: 'economy' };
  const trips = /^Ownership\.(\w+);[^\r\n]*\sflights:\s([\s\S]+?)\shotels:/gm;
  const flightRe = /^([^;\n\r]*);(\w*);.*?;(\w{2,4});(\d{2,4});(\w*);(\w{3});(\w{3});([\d\-T:]+);([\d\-T:]+);([\d\-T:]+);([\d\-T:]+);(.*)/gm;
  for (const t of textIn.matchAll(trips)) {
    if (mineOnly && t[1] !== 'MINE') continue;
    for (const m of t[2].matchAll(flightRe)) {
      const [, cls, seat, al, no, , fromC, toC, dep, arr] = m;
      const from = c.ap(fromC); const to = c.ap(toC);
      const departs = /T/.test(dep) ? new Date(`${dep.slice(0, 19)}Z`).toISOString() : null;
      const arrives = /T/.test(arr) ? new Date(`${arr.slice(0, 19)}Z`).toISOString() : null;
      c.add({ day: dep.slice(0, 10), from, to, departs, arrives, minutes: span(departs, arrives), flightNo: `${al}${no}`, airlineCode: al.length === 2 ? al : '', seatNo: seat && seat !== 'None' ? seat : '', seatClass: CLASS[str(cls).replace(/\s/g, '').split('(')[0]] || null });
    }
  }
  return c.done();
}

// ---------- JetLog ----------

export function parseJetlog(textIn, lookup) {
  const c = collector(lookup);
  for (const r of csvObjects(textIn)) {
    if (!DAY.test(str(r.date))) { c.skip(); continue; }
    const from = c.ap(r.origin); const to = c.ap(r.destination);
    const departs = local(r.date, nul(r.departure_time), from);
    const arrives = after(departs, local(nul(r.arrival_date) || r.date, nul(r.arrival_time), to));
    const no = nul(r.flight_number);
    c.add({
      day: r.date, from, to, departs, arrives, minutes: span(departs, arrives) || (Number(r.duration) > 0 ? Math.round(Number(r.duration)) : null),
      airline: nul(r.airline), airlineCode: /^[A-Z0-9]{2,3}$/.test(nul(r.airline)) ? nul(r.airline) : fromFlightNo(no), flightNo: no,
      aircraft: nul(r.airplane), reg: nul(r.tail_number), note: nul(r.notes),
      seat: one(nul(r.seat), SEATS), seatClass: one(nul(r.ticket_class), SEAT_CLASSES), reason: one(nul(r.purpose), REASONS),
    });
  }
  return c.done();
}

// ---------- TripIt (calendar feed) ----------

function icsEvents(textIn) {
  const lines = textIn.replace(/\r?\n[ \t]/g, '').split(/\r?\n/);
  const events = []; let cur = null;
  for (const line of lines) {
    if (line === 'BEGIN:VEVENT') { cur = {}; continue; }
    if (line === 'END:VEVENT') { if (cur) events.push(cur); cur = null; continue; }
    if (!cur) continue;
    const m = /^([A-Z-]+)((?:;[^:]*)?):(.*)$/.exec(line);
    if (!m) continue;
    const params = Object.fromEntries(m[2].split(';').filter(Boolean).map((p) => p.split('=')));
    cur[m[1]] = { value: m[3].replace(/\\n/g, '\n').replace(/\\([,;\\])/g, '$1'), params };
  }
  return events;
}
function icsTime(p, airport) {
  if (!p) return null;
  const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?$/.exec(p.value);
  if (!m || !m[4]) return null;
  if (m[7]) return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5])).toISOString();
  return zonedIso(`${m[1]}-${m[2]}-${m[3]}`, `${m[4]}:${m[5]}`, p.params.TZID || (airport && airport.tz));
}
export function parseTripit(textIn, lookup) {
  const c = collector(lookup);
  for (const ev of icsEvents(textIn)) {
    const s = ev.SUMMARY && /^([A-Z0-9]{1,3}\d{1,4})\s+([A-Z]{3})\s+to\s+([A-Z]{3})/.exec(ev.SUMMARY.value);
    if (!s) continue;
    const from = c.ap(s[2]); const to = c.ap(s[3]);
    const departs = icsTime(ev.DTSTART, from); const arrives = icsTime(ev.DTEND, to);
    const dm = ev.DTSTART && /^(\d{4})(\d{2})(\d{2})/.exec(ev.DTSTART.value);
    const day = departs && from && from.tz ? new Intl.DateTimeFormat('en-CA', { timeZone: from.tz }).format(new Date(departs)) : dm ? `${dm[1]}-${dm[2]}-${dm[3]}` : '';
    c.add({ day, from, to, departs, arrives, minutes: span(departs, arrives), flightNo: s[1], airlineCode: fromFlightNo(s[1]) });
  }
  return c.done();
}

// ---------- Flighty ----------

export function parseFlighty(textIn, lookup) {
  const c = collector(lookup);
  for (const r of csvObjects(textIn)) {
    if (/^(true|yes|1)$/i.test(str(r.canceled))) { c.skip(); continue; }
    const from = c.ap(r.from); const to = c.ap(nul(r.diverted_to) || r.to);
    const t = (v, a) => isoLocal(v, a);
    const depSched = t(r.gate_departure_scheduled, from); const depActual = t(r.gate_departure_actual, from);
    const arrSched = after(depSched, t(r.gate_arrival_scheduled, to)); const arrActual = after(depActual || depSched, t(r.gate_arrival_actual, to));
    const departs = depActual || depSched; const arrives = arrActual || arrSched;
    const day = (str(r.gate_departure_scheduled) || str(r.gate_departure_actual) || str(r.date)).slice(0, 10);
    const al = nul(r.airline).toUpperCase();
    c.add({
      day, from, to, departs, arrives, depSched: depActual ? depSched : null, arrSched: arrActual ? arrSched : null,
      takeoffSched: t(r.take_off_scheduled, from), takeoffActual: t(r.take_off_actual, from), landingSched: t(r.landing_scheduled, to), landingActual: t(r.landing_actual, to),
      depTerminal: nul(r.dep_terminal), depGate: nul(r.dep_gate), arrTerminal: nul(r.arr_terminal), arrGate: nul(r.arr_gate),
      minutes: span(departs, arrives), airlineCode: al.length === 2 ? al : '', airline: al.length === 3 ? al : '',
      flightNo: al && nul(r.flight) ? `${al}${nul(r.flight)}`.slice(0, 10) : nul(r.flight), aircraft: nul(r.aircraft_type_name), reg: nul(r.tail_number), pnr: nul(r.pnr),
      seat: seatWord(r.seat_type), seatNo: nul(r.seat), seatClass: classWord(r.cabin_class), reason: reasonWord(r.flight_reason), note: nul(r.notes),
    });
  }
  return c.done();
}

// ---------- byAir ----------

export function parseByair(textIn, lookup, { mineOnly = false } = {}) {
  const c = collector(lookup);
  for (const r of csvObjects(textIn)) {
    if (mineOnly && r.ownership && r.ownership !== 'mine') continue;
    const from = c.ap(r.departure_airport_code); const to = c.ap(r.arrival_airport_code);
    let day; let departs; let arrives; let depSched = null; let arrSched = null;
    if (str(r.scheduled_departure)) {
      day = str(r.scheduled_departure).slice(0, 10);
      depSched = isoLocal(r.scheduled_departure, from); arrSched = after(depSched, isoLocal(r.scheduled_arrival, to));
      const da = isoLocal(r.actual_departure, from); const aa = after(da || depSched, isoLocal(r.actual_arrival, to));
      departs = da || depSched; arrives = aa || arrSched;
      if (!da) depSched = null;
      if (!aa) arrSched = null;
    } else {
      day = str(r.flight_date).slice(0, 10);
      departs = local(day, nul(r.departure_time), from); arrives = after(departs, local(day, nul(r.arrival_time), to));
    }
    const no = nul(r.flight_code);
    c.add({ day, from, to, departs, arrives, depSched, arrSched, minutes: span(departs, arrives), flightNo: no, airlineCode: fromFlightNo(no), pnr: nul(r.booking_code), seat: seatWord(r.seat_type), seatNo: nul(r.seat_number), seatClass: classWord(r.seat_class), reason: reasonWord(r.purpose), note: nul(r.notes) });
  }
  return c.done();
}

// ---------- JetLovers ----------

export function parseJetlovers(textIn, lookup) {
  const c = collector(lookup);
  const SEAT = { W: 'window', A: 'aisle', M: 'middle' }; const CLASS = { F: 'first', C: 'business', B: 'business', P: 'economy+', Y: 'economy' }; const REASON = { B: 'business', L: 'leisure', C: 'crew', O: 'other' };
  for (const r of csvObjects(textIn)) {
    if (!DAY.test(str(r.date))) { c.skip(); continue; }
    const no = nul(r.flightnum);
    c.add({ day: r.date, from: c.ap(r.from), to: c.ap(r.to), airline: nul(r.airline), airlineCode: fromFlightNo(no), flightNo: no, aircraft: nul(r.aircraft), reg: nul(r.aircraft_reg),
      seat: SEAT[str(r.seat_type).toUpperCase()] || null, seatNo: nul(r.seat), seatClass: CLASS[str(r.class).toUpperCase()] || null, reason: REASON[str(r.reason).toUpperCase()] || null,
      manualKm: Number(r.miles) > 0 ? Math.round(Number(r.miles) * 1.609344) : null });
  }
  return c.done();
}

// ---------- OpenFlights ----------

export function parseOpenflights(textIn, lookup) {
  const c = collector(lookup);
  const SEAT = { W: 'window', A: 'aisle', M: 'middle' }; const CLASS = { F: 'first', C: 'business', B: 'business', P: 'economy+', Y: 'economy' }; const REASON = { B: 'business', L: 'leisure', P: 'leisure', C: 'crew', O: 'other' };
  for (const r of csvObjects(textIn)) {
    const [rawDate, rawTime] = str(r.date).replace(/^\uFEFF/, '').split(/\s+/);
    let day = null; let precision = 'day';
    if (/^\d{4}$/.test(rawDate || '')) { day = `${rawDate}-01-01`; precision = 'year'; }
    else if (/^\d{4}-\d{1,2}-\d{1,2}$/.test(rawDate || '')) { const [y, mo, d] = rawDate.split('-'); day = `${y}-${mo.padStart(2, '0')}-${d.padStart(2, '0')}`; }
    else if (/^\d{1,2}[/.]\d{1,2}[/.]\d{4}$/.test(rawDate || '')) { const [d, mo, y] = rawDate.split(/[/.]/); day = `${y}-${mo.padStart(2, '0')}-${d.padStart(2, '0')}`; }
    if (!day) { c.skip(); continue; }
    const from = c.ap(nul(r.from)); const to = c.ap(nul(r.to));
    const departs = precision === 'day' && rawTime ? local(day, rawTime.padStart(5, '0'), from) : null;
    const mins = hms(r.duration);
    const no = nul(r.flight_number);
    const al = nul(r.airline);
    c.add({
      day, precision, from, to, departs, arrives: departs && mins ? new Date(Date.parse(departs) + mins * 60000).toISOString() : null, minutes: mins,
      airline: al.length > 3 ? al : '', airlineCode: al.length <= 3 ? al : fromFlightNo(no), flightNo: no, aircraft: nul(r.plane), reg: nul(r.registration),
      note: [nul(r.note), nul(r.trip) ? `Trip: ${nul(r.trip)}` : ''].filter(Boolean).join('\n'),
      seat: SEAT[nul(r.seat_type).toUpperCase()] || null, seatNo: nul(r.seat), seatClass: CLASS[nul(r.class).toUpperCase()] || null, reason: REASON[nul(r.reason).toUpperCase()] || null,
      manualKm: Number(nul(r.distance)) > 0 ? Math.round(Number(nul(r.distance)) * 1.609344) : null,
    });
  }
  return c.done();
}

// ---------- LogMyTrip ----------

export function parseLogmytrip(textIn, lookup) {
  const c = collector(lookup);
  const coded = (s) => /^(.*?)\s*\(([A-Za-z0-9]{0,3})\/([A-Za-z0-9]{0,4})\)\s*$/.exec(str(s));
  const apOf = (s) => { const m = coded(s); if (!m) return c.ap(s); return lookup((m[3] || '').toUpperCase()) || lookup((m[2] || '').toUpperCase()) || c.ap(m[3] || m[2]); };
  for (const r of csvObjects(textIn)) {
    const m = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})/.exec(str(r.departure_time));
    if (!m) { c.skip(); continue; }
    const from = apOf(r.departure_airport); const to = apOf(r.arrival_airport);
    // Midnight means "no time given".
    const departs = m[2] === '00:00' ? null : zonedIso(m[1], m[2], from && from.tz);
    const arrives = after(departs, /[ T]00:00/.test(str(r.arrival_time)) ? null : isoLocal(r.arrival_time, to));
    const al = coded(r.airline); const ac = /^(.*?)\s*\(([A-Z0-9]{2,4})\)\s*$/.exec(str(r.aircraft));
    const no = nul(r.operated_as) || nul(r.marketed_as);
    const mins = Number(r.duration) > 0 ? Math.round(Number(r.duration)) : null;
    c.add({
      day: m[1], from, to, departs, arrives, depSched: isoLocal(r.departure_scheduled_time, from), arrSched: isoLocal(r.arrival_scheduled_time, to),
      depTerminal: nul(r.departure_terminal), depGate: nul(r.departure_gate), arrTerminal: nul(r.arrival_terminal), arrGate: nul(r.arrival_gate),
      minutes: span(departs, arrives) || mins, airline: al ? str(al[1]) : nul(r.airline), airlineCode: al ? al[2] || al[3] : fromFlightNo(no), flightNo: no,
      aircraft: ac ? str(ac[1]) : nul(r.aircraft), aircraftCode: ac ? ac[2] : '', reg: nul(r.tail_number), pnr: nul(r.booking_number),
      seat: seatWord(r.seat_type), seatNo: nul(r.seat_number), seatClass: classWord(r.flight_class), reason: reasonWord(r.flight_reason),
      note: [nul(r.general_review), nul(r.companions) ? `With: ${nul(r.companions)}` : '', nul(r.aircraft_nickname) ? `Aircraft name: ${nul(r.aircraft_nickname)}` : ''].filter(Boolean).join('\n'),
    });
  }
  return c.done();
}

// ---------- Miles & More / Lufthansa ----------

const MM_CLASS = { F: 'first', A: 'first', C: 'business', J: 'business', D: 'business', Z: 'business', P: 'business', W: 'economy+', E: 'economy+', G: 'economy+', N: 'economy+', M: 'economy', Y: 'economy', B: 'economy', H: 'economy', K: 'economy', L: 'economy', Q: 'economy', T: 'economy', V: 'economy', S: 'economy', O: 'economy' };
export function parseMilesAndMore(textIn, lookup) {
  const c = collector(lookup);
  let data;
  try { data = JSON.parse(textIn); } catch { throw new Error('This isn\'t a JSON file'); }
  const time = (v) => { const m = /(\d{2}):(\d{2})/.exec(str(v)); return m ? `${m[1]}:${m[2]}` : null; };
  if (data && Array.isArray(data.SegmentListResponses)) {
    for (const s of data.SegmentListResponses) {
      if (!s || !DAY.test(str(s.DepartureDate).slice(0, 10))) { c.skip(); continue; }
      const day = str(s.DepartureDate).slice(0, 10);
      const from = c.ap(s.OriginAirportCode); const to = c.ap(s.DestinationAirportCode);
      const departs = local(day, time(s.DepartureTime), from);
      const arrives = after(departs, local(str(s.ArrivalDate).slice(0, 10) || day, time(s.ArrivalTime), to));
      const al = str(s.AirlineDesignatorCode).toUpperCase();
      c.add({ day, from, to, departs, arrives, minutes: span(departs, arrives) || (s.TimeOnPlane > 0 ? s.TimeOnPlane : null), airlineCode: al, flightNo: s.FlightNumber ? `${al}${s.FlightNumber}` : '', aircraftCode: str(s.AircraftCode).toUpperCase().slice(0, 4), aircraft: str(s.AircraftCode), pnr: str(s.PnrrecordLocator), seatClass: MM_CLASS[str(s.CompartmentClass).toUpperCase()] || null });
    }
    return c.done();
  }
  if (data && Array.isArray(data.content)) {
    const dmy = (v) => { const m = /^(\d{2})\.(\d{2})\.(\d{4})$/.exec(str(v)); return m ? `${m[3]}-${m[2]}-${m[1]}` : null; };
    for (const t of data.content) {
      const d = t && t.departure; const a = t && t.arrival; const meta = (t && t.meta) || {};
      const day = d && dmy(d.localDate);
      if (!day) { c.skip(); continue; }
      const from = c.ap(d.airportCode); const to = c.ap(a && a.airportCode);
      const departs = local(day, d.localTime, from); const arrives = after(departs, local(a && dmy(a.localDate) || day, a && a.localTime, to));
      const no = str(meta.flightNumber).replace(/\s+/g, '');
      c.add({ day, from, to, departs, arrives, minutes: span(departs, arrives) || meta.tripDurationInMin || null, flightNo: no, airlineCode: fromFlightNo(no), pnr: str(meta.bookingCode), seatClass: classWord(meta.classLabel) || MM_CLASS[str(meta.marketingBookingClass).toUpperCase()] || null });
    }
    return c.done();
  }
  throw new Error('This isn\'t a Miles & More segment list or a Lufthansa trip history');
}

export function parseFlightFile(platform, textIn, lookup, opts = {}) {
  switch (platform) {
    case 'airtrail': return parseAirTrail(textIn, lookup);
    case 'fr24': return parseFr24(textIn, lookup);
    case 'aita': return parseAita(textIn, lookup, opts);
    case 'jetlog': return parseJetlog(textIn, lookup);
    case 'tripit': return parseTripit(textIn, lookup);
    case 'flighty': return parseFlighty(textIn, lookup);
    case 'byair': return parseByair(textIn, lookup, opts);
    case 'jetlovers': return parseJetlovers(textIn, lookup);
    case 'openflights': return parseOpenflights(textIn, lookup);
    case 'logmytrip': return parseLogmytrip(textIn, lookup);
    case 'milesandmore': return parseMilesAndMore(textIn, lookup);
    default: throw new Error('Pick which app the file comes from');
  }
}

// ---------- CSV export ----------

const csvCell = (v) => { const s = v == null ? '' : String(v); return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
export function toCsv(flights) {
  const head = ['date', 'date_precision', 'from', 'from_icao', 'to', 'to_icao', 'departure_utc', 'arrival_utc', 'duration_min', 'distance_km', 'airline', 'airline_code', 'flight_number', 'aircraft', 'aircraft_code', 'registration', 'booking', 'passengers', 'seat', 'seat_number', 'class', 'reason', 'departure_terminal', 'departure_gate', 'arrival_terminal', 'arrival_gate', 'note'];
  const rows = flights.map((f) => {
    const p = (f.passengers || [])[0] || {};
    return [f.day, f.precision, f.from && f.from.iata, f.from && f.from.icao, f.to && f.to.iata, f.to && f.to.icao, f.departs, f.arrives, f.minutes, f.km ?? f.distanceKm, f.airline, f.airlineCode, f.flightNo, f.aircraft, f.aircraftCode, f.reg, f.pnr,
      (f.passengers || []).map((x) => x.name).filter(Boolean).join('; '), p.seat, p.seatNo, p.seatClass, p.reason, f.depTerminal, f.depGate, f.arrTerminal, f.arrGate, f.note];
  });
  return [head, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
}
