// Trips for Adrian's other apps (ChowHome.trips over RPC): the next trip, what's on today and
// tomorrow (with a leave-by time from Home when Google Maps is on), and the days away.
// Used by Kennel's summary (adrianlam.com dashboard and Dogear Home), Paws (parcels while
// away) and Howl (leave-now alerts).
import { parseJSON } from './db.js';
import { households, localDay } from './util.js';
import { tz } from './households.js';
import { routes, useEnv } from './travel.js';
import { ORIGIN } from './origin.js';

const day = (d, n) => { const t = new Date(`${d}T12:00:00Z`); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
const nights = (a, b) => (a && b ? Math.max(0, Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / 86400e3)) : 0);

// "YYYY-MM-DD" + "HH:MM" in a time zone -> epoch ms.
export function zoned(d, hm, zone = 'Australia/Melbourne') {
  const guess = Date.parse(`${d}T${hm}:00Z`);
  const f = new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
  const p = Object.fromEntries(f.formatToParts(new Date(guess)).map((x) => [x.type, x.value]));
  const asLocal = Date.parse(`${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:00Z`);
  return guess - (asLocal - guess);
}

export async function tripsFeed(env, { household, now = Date.now(), leave = true } = {}) {
  const all = await households(env);
  const hh = all.find((h) => h.id === household) || all[0];
  if (!hh) return { trips: [], soon: [], away: [] };
  const zone = tz(hh);
  const today = localDay(zone, now);
  const rows = (await env.DB.prepare(`SELECT t.*, (SELECT COUNT(*) FROM trip_items i WHERE i.trip = t.id) AS items, (SELECT COUNT(*) FROM trip_items i WHERE i.trip = t.id AND i.packed = 1) AS packed
    FROM trips t WHERE t.household = ? AND t.start_day IS NOT NULL AND COALESCE(t.end_day, t.start_day) >= ? ORDER BY t.start_day LIMIT 10`).bind(hh.id, today).all()).results;
  const trip = (t) => {
    const place = parseJSON(t.place, {});
    const days = nights(today, t.start_day);
    return {
      id: t.id, name: t.name, start: t.start_day, end: t.end_day, place: place.name || '', country: place.country || '',
      now: t.start_day <= today, inDays: t.start_day > today ? days : 0, nights: nights(t.start_day, t.end_day),
      items: t.items || 0, packed: t.packed || 0, url: `${ORIGIN}/#/trips/${t.id}`,
    };
  };
  const trips = rows.map(trip);
  // Stops today and tomorrow with a time (bookings, things to do), from trips under way or starting.
  const ids = rows.filter((t) => t.start_day <= day(today, 1)).map((t) => t.id);
  let soon = [];
  if (ids.length) {
    const stops = (await env.DB.prepare(`SELECT s.*, t.name AS trip_name FROM trip_stops s JOIN trips t ON t.id = s.trip WHERE s.trip IN (${ids.map(() => '?').join(',')}) AND s.day IN (?, ?) AND s.time IS NOT NULL ORDER BY s.day, s.time LIMIT 12`)
      .bind(...ids, today, day(today, 1)).all()).results;
    soon = stops.map((s) => {
      const place = parseJSON(s.place, {});
      const at = zoned(s.day, s.time, place.tz || zone);
      return { id: s.id, trip: s.trip, tripName: s.trip_name, kind: s.kind, title: s.title, day: s.day, time: s.time, at: new Date(at).toISOString(), place: place.name || '', lat: place.lat, lng: place.lng, url: `${ORIGIN}/#/trips/${s.trip}/plan` };
    }).filter((s) => Date.parse(s.at) > now - 15 * 60e3);
  }
  // Leave-by from Home for the next two stops with a place (Google, transit; driving for flights).
  if (leave && env.GOOGLE_MAPS_KEY) {
    useEnv(env);
    const home = await env.DB.prepare("SELECT lat, lng FROM saved_places WHERE household = ? AND list = '_home' AND lat IS NOT NULL LIMIT 1").bind(hh.id).first().catch(() => null);
    if (home) {
      for (const s of soon.filter((x) => x.lat != null && Date.parse(x.at) - now < 18 * 3600e3).slice(0, 2)) {
        try {
          const mode = s.kind === 'flight' ? 'drive' : 'transit';
          const arrive = new Date(Date.parse(s.at) - (s.kind === 'flight' ? 90 : 5) * 60e3).toISOString();
          const r = (await routes(env, { from: { lat: home.lat, lng: home.lng }, to: { lat: s.lat, lng: s.lng }, mode, at: arrive, arrive: true }))[0];
          if (r) { s.leaveBy = new Date(Date.parse(arrive) - r.minutes * 60e3).toISOString(); s.minutes = r.minutes; s.by = mode; }
        } catch { /* no route: no leave-by */ }
      }
    }
  }
  const away = trips.filter((t) => t.end && t.end > t.start).map((t) => ({ id: t.id, name: t.name, start: t.start, end: t.end }));
  return { household: { id: hh.id, name: hh.name }, today, trips, soon, away, url: `${ORIGIN}/#/trips` };
}
