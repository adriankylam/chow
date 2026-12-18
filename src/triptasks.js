// Dogear to-dos from trips (Adrian's own Dogear, so only for Satchel's admin):
//   "Check in for QF423 MEL → SYD" the day before a flight, at the flight's time (24 h before).
//   "Check passport is valid until <6 months after you're back>" 8 weeks before an overseas trip
//   (or today, if that's already past).
// Each is made once (meta row dg:<kind>:<id>); changing the booking later doesn't move it.
import { parseJSON } from './db.js';

const shift = (d, n) => { const t = new Date(`${d}T12:00:00Z`); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
const fmt = (d) => new Date(`${d}T12:00:00Z`).toLocaleDateString('en-AU', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

async function once(env, key, make) {
  const seen = await env.DB.prepare('SELECT 1 FROM meta WHERE key = ?').bind(key).first();
  if (seen) return null;
  const r = await make();
  if (r && r.ok) await env.DB.prepare('INSERT OR IGNORE INTO meta (key, value) VALUES (?, ?)').bind(key, String(Date.now())).run();
  return r;
}

export async function tripTasks(env, user, tripId, { today = new Date().toISOString().slice(0, 10) } = {}) {
  if (!env.DOGEAR || !user || !user.admin) return 0;
  const trip = await env.DB.prepare('SELECT * FROM trips WHERE id = ?').bind(tripId).first();
  if (!trip) return 0;
  let n = 0;
  const url = `https://satchel.adrianlam.com/#/trips/${trip.id}`;
  const flights = (await env.DB.prepare("SELECT id, title, day, time, ref FROM trip_stops WHERE trip = ? AND kind = 'flight' AND day IS NOT NULL").bind(trip.id).all()).results;
  for (const f of flights) {
    if (f.day <= today) continue;
    const r = await once(env, `dg:checkin:${f.id}`, () => env.DOGEAR.addTask({
      title: `Check in for ${f.title}`, due: shift(f.day, -1), time: f.time || null, labels: ['trip'],
      notes: [f.ref ? `Booking ${f.ref}` : null, `${trip.name}: ${url}`].filter(Boolean).join('\n'),
    }));
    if (r && r.ok) n++;
  }
  const place = parseJSON(trip.place, {});
  const overseas = parseJSON(trip.activities, []).includes('overseas') || (place.country && place.country !== 'AU');
  if (overseas && trip.start_day && trip.start_day > today) {
    const due = shift(trip.start_day, -56) > today ? shift(trip.start_day, -56) : today;
    const until = shift(trip.end_day || trip.start_day, 183);
    const r = await once(env, `dg:passport:${trip.id}`, () => env.DOGEAR.addTask({
      title: `Check passport is valid until ${fmt(until)} (${trip.name})`, due, labels: ['trip'],
      notes: `Many countries want 6 months left on it after you leave. Visa or ETA needed?\n${url}`,
    }));
    if (r && r.ok) n++;
  }
  return n;
}
