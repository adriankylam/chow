// AirTrail (github.com/johanohly/AirTrail) files <-> Satchel flights. Pure functions, no DOM.
// Reads every JSON export AirTrail has made: v3 (airports, airlines and aircraft as objects,
// "passengers"), v3.0 (the same with database ids), and older ones (airports as { code },
// airline and aircraft as ICAO codes, "seats" and one flightReason per flight).
// Writes a file AirTrail's "AirTrail" import takes back (airports by ICAO code).

const SEAT_CLASSES = ['economy', 'economy+', 'business', 'first', 'private'];
const SEATS = ['window', 'middle', 'aisle', 'pilot', 'copilot', 'jumpseat', 'other'];
const REASONS = ['leisure', 'business', 'crew', 'other'];
const one = (v, list) => (list.includes(v) ? v : null);
const str = (v) => (typeof v === 'string' ? v.trim() : '');

// lookup(code) -> a Satchel airport { icao, iata, name, city, country, lat, lng, tz } or null.
function airportFrom(ref, lookup) {
  if (!ref || typeof ref !== 'object') return null;
  const codeOf = str(ref.icao) || str(ref.code) || str(ref.iata);
  const known = codeOf ? lookup(codeOf.toUpperCase()) || (str(ref.iata) ? lookup(str(ref.iata).toUpperCase()) : null) : null;
  if (Number.isFinite(ref.lat) && Number.isFinite(ref.lon) && str(ref.name)) {
    return {
      icao: str(ref.icao).toUpperCase() || (known && known.icao) || '',
      iata: str(ref.iata).toUpperCase() || (known && known.iata) || '',
      name: str(ref.name), city: str(ref.municipality) || (known && known.city) || '',
      country: str(ref.country).toUpperCase() || (known && known.country) || '',
      lat: ref.lat, lng: ref.lon,
      tz: str(ref.tz) && ref.tz !== 'UTC' ? ref.tz : (known && known.tz) || str(ref.tz),
    };
  }
  return known ? { ...known } : null;
}

export function parseAirTrail(input, lookup = () => null) {
  let data;
  try { data = typeof input === 'string' ? JSON.parse(input) : input; } catch { throw new Error('This isn\'t a JSON file. In AirTrail, export with Settings > Import/Export > Export as JSON.'); }
  if (!data || !Array.isArray(data.flights)) throw new Error('This doesn\'t look like an AirTrail export (there\'s no list of flights).');
  if (typeof data.schemaVersion === 'number' && data.schemaVersion > 1) throw new Error(`This file comes from a newer AirTrail (format ${data.schemaVersion}). Satchel reads format 1.`);
  const users = new Map((Array.isArray(data.users) ? data.users : []).map((u) => [u.id, str(u.displayName) || str(u.username)]));
  const flights = [];
  const unknown = new Set();
  let skipped = 0;
  for (const f of data.flights) {
    if (!f || typeof f !== 'object') { skipped++; continue; }
    const from = airportFrom(f.from, lookup);
    const to = airportFrom(f.to, lookup);
    if (!from || !to || !/^\d{4}-\d{2}-\d{2}$/.test(f.date || '')) {
      if (!from && f.from) unknown.add(str(f.from.icao) || str(f.from.code) || '?');
      if (!to && f.to) unknown.add(str(f.to.icao) || str(f.to.code) || '?');
      skipped++;
      continue;
    }
    const pax = Array.isArray(f.passengers) ? f.passengers : Array.isArray(f.seats) ? f.seats : [];
    const people = [...new Set(pax.map((p) => (p && (users.get(p.userId) || str(p.guestName))) || '').filter(Boolean))];
    const me = pax.find((p) => p && p.userId) || pax[0] || {};
    const airline = f.airline && typeof f.airline === 'object' ? f.airline : null;
    const aircraft = f.aircraft && typeof f.aircraft === 'object' ? f.aircraft : null;
    const flightNo = str(f.flightNumber).toUpperCase().replace(/\s+/g, '');
    flights.push({
      day: f.date,
      precision: one(f.datePrecision, ['day', 'month', 'year']) || 'day',
      from, to,
      departs: f.departure || f.departureScheduled || null,
      arrives: f.arrival || f.arrivalScheduled || null,
      minutes: Number.isFinite(f.duration) && f.duration > 0 ? Math.round(f.duration / 60) : null,
      airline: airline ? str(airline.name) : '',
      airlineCode: airline ? str(airline.iata) || str(airline.icao) : (typeof f.airline === 'string' ? f.airline : '') || (/^[A-Z0-9]{2}\d/.test(flightNo) ? flightNo.slice(0, 2) : ''),
      flightNo,
      aircraft: aircraft ? str(aircraft.name) || str(aircraft.icao) : typeof f.aircraft === 'string' ? f.aircraft : '',
      reg: str(f.aircraftReg),
      seatClass: one(me.seatClass, SEAT_CLASSES),
      seat: one(me.seat, SEATS),
      seatNo: str(me.seatNumber),
      reason: one(me.flightReason ?? f.flightReason, REASONS),
      people,
      note: str(f.note),
    });
  }
  return { flights, unknown: [...unknown], skipped, people: [...new Set(flights.flatMap((f) => f.people))] };
}

// Satchel flights -> an AirTrail JSON file. Everyone on the log becomes an AirTrail user in
// the file; AirTrail's import maps them to its own users.
export function toAirTrail(flights) {
  const names = [...new Set(flights.flatMap((f) => (f.people && f.people.length ? f.people : ['Me'])))];
  const users = names.map((n, i) => ({ id: `satchel-${i + 1}`, username: `traveller${i + 1}`, displayName: n.length >= 3 ? n : `${n}  `.slice(0, 3) }));
  const idOf = new Map(names.map((n, i) => [n, users[i].id]));
  const ref = (a) => ({ code: (a && (a.icao || a.iata)) || '' });
  return {
    users,
    flights: [...flights].sort((a, b) => a.day.localeCompare(b.day) || String(a.departs || '').localeCompare(String(b.departs || ''))).map((f) => ({
      date: f.day,
      datePrecision: f.precision || 'day',
      from: ref(f.from), to: ref(f.to),
      departure: f.departs || null, arrival: f.arrives || null,
      duration: f.minutes ? f.minutes * 60 : null,
      airline: f.airline ? { name: f.airline, icao: null, iata: /^[A-Z0-9]{2}$/.test(f.airlineCode || '') ? f.airlineCode : null } : null,
      flightNumber: f.flightNo || null,
      aircraft: null,
      aircraftReg: f.reg || null,
      note: [f.note, f.aircraft ? `Aircraft: ${f.aircraft}` : ''].filter(Boolean).join('\n') || null,
      passengers: (f.people && f.people.length ? f.people : ['Me']).map((n, i) => ({
        userId: idOf.get(n), guestName: null,
        seat: i === 0 ? f.seat || null : null, seatNumber: i === 0 ? f.seatNo || null : null, seatClass: f.seatClass || null,
        flightReason: f.reason || null, customFields: {},
      })),
    })),
  };
}
