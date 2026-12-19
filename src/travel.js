// Outside data for trips and cards. Every call is made on demand (no cron) and cached at the
// edge, so a trip page costs a handful of requests at most.
//   Open-Meteo        place search for destinations, forecasts, last year's weather (free, no key)
//   Google Maps       place search, transit/drive/walk routes, static maps (GOOGLE_MAPS_KEY secret;
//                     free monthly allowance; the key never reaches the browser)
//   PTV Timetable API live departures in Victoria (PTV_DEVID + PTV_KEY secrets, the same
//                     values as on adrianlam-com)
//   Nager.Date        public holidays; Frankfurter exchange rates (free, no key)

import { json, error, cached } from './lib/http.js';
import { clean, num } from './util.js';
import { guardPaused } from './lib/guard.js';

const UA = 'Satchel trip planner (+https://satchel.adrianlam.com)';

// Usage: each billed Google call and each PTV call adds one to a monthly count in D1 (meta
// rows use:YYYY-MM:<sku>), for Kennel's usage card against Google's free monthly caps.
// Cached answers don't reach here, so they don't count.
let ENV = null;
export function skuOf(url) {
  const u = String(url);
  if (u.includes('places:searchText')) return 'places_search';
  if (u.includes('places:autocomplete')) return 'autocomplete';
  if (/places\.googleapis\.com\/v1\/places\/[^/?]+\/photos\//.test(u) || u.includes('/media?')) return 'place_photos';
  if (u.includes('places.googleapis.com/v1/places/')) return 'place_details';
  if (u.includes('routes.googleapis.com')) return 'routes';
  if (u.includes('tile.googleapis.com/v1/createSession')) return null; // free
  if (u.includes('tile.googleapis.com')) return 'tiles';
  if (u.includes('maps.googleapis.com/maps/api/staticmap')) return 'static_maps';
  if (u.includes('timetableapi.ptv.vic.gov.au')) return 'ptv';
  if (u.includes('aerodatabox.p.rapidapi.com')) return 'aerodatabox';
  return null;
}
export function tally(env, url, n = 1) {
  const sku = skuOf(url);
  if (!sku || !env || !env.DB) return Promise.resolve();
  const key = `use:${new Date().toISOString().slice(0, 7)}:${sku}`;
  return env.DB.prepare("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = CAST(value AS INTEGER) + ?").bind(key, String(n), n).run().catch(() => null);
}
async function tfetch(url, init) {
  const res = await fetch(url, init);
  tally(ENV, url);
  return res;
}

async function getJSON(url, init = {}) {
  const res = await tfetch(url, { ...init, headers: { accept: 'application/json', 'user-agent': UA, ...(init.headers || {}) } });
  const text = await res.text();
  let data = null;
  try { data = JSON.parse(text); } catch { data = null; }
  if (!res.ok) {
    const msg = (data && (data.error && (data.error.message || data.error) || data.message || data.reason)) || `HTTP ${res.status}`;
    throw Object.assign(new Error(String(msg).slice(0, 300)), { status: res.status });
  }
  return data;
}

const bad = (e, what) => error(502, 'upstream', `${what} didn't answer: ${e.message}`);
const noKey = () => error(503, 'no_maps_key', 'Google Maps isn\'t set up yet (the GOOGLE_MAPS_KEY secret is missing)');

async function mapsPaused(env) {
  const p = await guardPaused(env, 'chow:maps');
  return p ? error(503, 'paused', `Maps are paused: ${p.reason}`) : null;
}

// ---------- Open-Meteo ----------

export async function geocode(q) {
  const d = await getJSON(`https://geocoding-api.open-meteo.com/v1/search?count=8&language=en&format=json&name=${encodeURIComponent(q)}`);
  return (d && d.results || []).map((r) => ({
    name: r.name, region: [r.admin1, r.country].filter(Boolean).join(', '), country: r.country_code || '', lat: r.latitude, lng: r.longitude, tz: r.timezone || null,
  }));
}

const DAY = 86400e3;
const iso = (t) => new Date(t).toISOString().slice(0, 10);

// Weather for the trip's days: the forecast when the trip is within 16 days, otherwise the
// same days last year (a fair guess for packing).
export async function tripWeather({ lat, lng, start, end, now = Date.now() }) {
  const s = Date.parse(`${start}T00:00:00Z`);
  const e = Math.min(Date.parse(`${end || start}T00:00:00Z`), s + 30 * DAY);
  const daily = 'temperature_2m_max,temperature_2m_min,precipitation_sum,weather_code';
  let source = 'forecast';
  let url;
  if (s <= now + 15 * DAY && e >= now - DAY) {
    const from = iso(Math.max(s, now - DAY));
    const to = iso(Math.min(e, now + 15 * DAY));
    url = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lng}&daily=${daily},precipitation_probability_max&timezone=auto&start_date=${from}&end_date=${to}`;
  } else {
    source = 'last-year';
    const shift = (t) => { const d = new Date(t); d.setUTCFullYear(d.getUTCFullYear() - (t > now - 5 * DAY ? 1 : 0)); return iso(d.getTime()); };
    url = `https://archive-api.open-meteo.com/v1/archive?latitude=${lat}&longitude=${lng}&daily=${daily}&timezone=auto&start_date=${shift(s)}&end_date=${shift(e)}`;
  }
  const d = await getJSON(url);
  const t = d.daily || {};
  const days = (t.time || []).map((day, i) => ({
    day, max: t.temperature_2m_max[i], min: t.temperature_2m_min[i], rain: t.precipitation_sum[i], chance: t.precipitation_probability_max ? t.precipitation_probability_max[i] : null, code: t.weather_code[i],
  })).filter((x) => x.max != null);
  return { source, days, ...summarise(days) };
}

export function summarise(days) {
  if (!days.length) return { high: null, low: null, wetDays: 0, tags: [] };
  const high = Math.max(...days.map((d) => d.max));
  const low = Math.min(...days.map((d) => d.min));
  const wetDays = days.filter((d) => (d.rain || 0) >= 2 || (d.chance || 0) >= 60).length;
  const snow = days.some((d) => [71, 73, 75, 77, 85, 86].includes(d.code));
  const tags = [];
  if (high >= 26) tags.push('hot');
  if (low <= 10) tags.push('cold');
  if (low <= 2 || snow) tags.push('freezing');
  if (wetDays) tags.push('rain');
  return { high, low, wetDays, tags };
}

// ---------- Google Maps ----------

// opts: open (open now), minRating (1-5), price ([1-4]), area ({ s, w, n, e }: only inside the
// map's view), along (an encoded route: places along it), rich (rating, price and open now on
// each result; Google bills that as its Enterprise search, so only when a filter asks for it).
const PRICE_LEVELS = ['PRICE_LEVEL_INEXPENSIVE', 'PRICE_LEVEL_MODERATE', 'PRICE_LEVEL_EXPENSIVE', 'PRICE_LEVEL_VERY_EXPENSIVE'];
const PRICE_TEXT = { PRICE_LEVEL_FREE: 'Free', PRICE_LEVEL_INEXPENSIVE: '$', PRICE_LEVEL_MODERATE: '$$', PRICE_LEVEL_EXPENSIVE: '$$$', PRICE_LEVEL_VERY_EXPENSIVE: '$$$$' };
export function searchBody(q, near, opts = {}) {
  const b = { textQuery: q, pageSize: opts.along || opts.area ? 12 : 8, languageCode: 'en' };
  if (opts.area) b.locationRestriction = { rectangle: { low: { latitude: opts.area.s, longitude: opts.area.w }, high: { latitude: opts.area.n, longitude: opts.area.e } } };
  else if (near) b.locationBias = { circle: { center: { latitude: near.lat, longitude: near.lng }, radius: 30000 } };
  if (opts.along) b.searchAlongRouteParameters = { polyline: { encodedPolyline: opts.along } };
  if (opts.open) b.openNow = true;
  if (opts.minRating) b.minRating = Math.min(5, Math.max(1, Number(opts.minRating)));
  if (opts.price && opts.price.length) b.priceLevels = opts.price.map((n) => PRICE_LEVELS[n - 1]).filter(Boolean);
  return b;
}
export const richSearch = (opts = {}) => !!(opts.rich || opts.open || opts.minRating || (opts.price && opts.price.length));
export async function placeSearch(env, q, near, opts = {}) {
  const b = searchBody(q, near, opts);
  const extra = richSearch(opts) ? ',places.rating,places.userRatingCount,places.priceLevel,places.currentOpeningHours.openNow' : '';
  const d = await getJSON('https://places.googleapis.com/v1/places:searchText', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-goog-api-key': env.GOOGLE_MAPS_KEY, 'x-goog-fieldmask': 'places.id,places.displayName,places.formattedAddress,places.location,places.addressComponents,places.primaryTypeDisplayName' + extra },
    body: JSON.stringify(b),
  });
  return (d && d.places || []).map((p) => ({
    ...(p.rating ? { rating: p.rating, ratings: p.userRatingCount || 0 } : {}),
    ...(p.priceLevel ? { price: PRICE_TEXT[p.priceLevel] || '' } : {}),
    ...(p.currentOpeningHours ? { openNow: !!p.currentOpeningHours.openNow } : {}),
    id: p.id, name: (p.displayName && p.displayName.text) || '', address: p.formattedAddress || '',
    lat: p.location && p.location.latitude, lng: p.location && p.location.longitude,
    country: ((p.addressComponents || []).find((c) => (c.types || []).includes('country')) || {}).shortText || '',
    type: (p.primaryTypeDisplayName && p.primaryTypeDisplayName.text) || '',
  }));
}

// Suggestions while typing (Places API (New) Autocomplete). With a session token, the typing
// is free and only the place opened at the end is billed, as a Place Details call.
export async function placeSuggest(env, q, near, session) {
  const b = { input: q, languageCode: 'en' };
  if (session) b.sessionToken = session;
  if (near) b.locationBias = { circle: { center: { latitude: near.lat, longitude: near.lng }, radius: 30000 } };
  const d = await getJSON('https://places.googleapis.com/v1/places:autocomplete', {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-goog-api-key': env.GOOGLE_MAPS_KEY }, body: JSON.stringify(b),
  });
  return (d && d.suggestions || []).map((x) => x.placePrediction).filter(Boolean).slice(0, 6).map((p) => ({
    id: p.placeId, name: (p.structuredFormat && p.structuredFormat.mainText && p.structuredFormat.mainText.text) || (p.text && p.text.text) || '',
    address: (p.structuredFormat && p.structuredFormat.secondaryText && p.structuredFormat.secondaryText.text) || '',
  }));
}

// One place's card: rating, hours, phone, website and up to 4 photos (Google's Enterprise
// fields; asked only when a place is opened, cached for a day).
const DETAIL_FIELDS = 'id,displayName,formattedAddress,location,primaryTypeDisplayName,rating,userRatingCount,priceLevel,currentOpeningHours.openNow,regularOpeningHours.weekdayDescriptions,nationalPhoneNumber,internationalPhoneNumber,websiteUri,googleMapsUri,photos.name,photos.authorAttributions,reviews,editorialSummary,reservable,servesBreakfast,takeout,delivery,dineIn';
export async function placeDetails(env, id, session = '') {
  const p = await getJSON(`https://places.googleapis.com/v1/places/${encodeURIComponent(id)}?languageCode=en${session ? `&sessionToken=${encodeURIComponent(session)}` : ''}`, {
    headers: { 'x-goog-api-key': env.GOOGLE_MAPS_KEY, 'x-goog-fieldmask': DETAIL_FIELDS },
  });
  const price = { PRICE_LEVEL_FREE: 'Free', PRICE_LEVEL_INEXPENSIVE: '$', PRICE_LEVEL_MODERATE: '$$', PRICE_LEVEL_EXPENSIVE: '$$$', PRICE_LEVEL_VERY_EXPENSIVE: '$$$$' }[p.priceLevel] || '';
  return {
    id: p.id, name: (p.displayName && p.displayName.text) || '', address: p.formattedAddress || '',
    lat: p.location && p.location.latitude, lng: p.location && p.location.longitude,
    type: (p.primaryTypeDisplayName && p.primaryTypeDisplayName.text) || '', rating: p.rating || null, ratings: p.userRatingCount || 0, price,
    openNow: p.currentOpeningHours ? !!p.currentOpeningHours.openNow : null,
    hours: (p.regularOpeningHours && p.regularOpeningHours.weekdayDescriptions) || [],
    phone: p.nationalPhoneNumber || p.internationalPhoneNumber || '', website: p.websiteUri || '', google: p.googleMapsUri || '',
    photos: (p.photos || []).slice(0, 8).map((ph) => ({ name: ph.name, by: ((ph.authorAttributions || [])[0] || {}).displayName || '' })),
    summary: (p.editorialSummary && p.editorialSummary.text) || '',
    reviews: (p.reviews || []).slice(0, 5).map((x) => ({
      rating: x.rating || null, when: x.relativePublishTimeDescription || '', by: (x.authorAttribution && x.authorAttribution.displayName) || '',
      text: String((x.text && x.text.text) || (x.originalText && x.originalText.text) || '').slice(0, 600),
    })).filter((x) => x.text),
    // What Google knows about booking and ordering (Google doesn't give menu or booking links).
    offers: [p.reservable ? 'Takes bookings' : null, p.dineIn ? 'Dine in' : null, p.takeout ? 'Takeaway' : null, p.delivery ? 'Delivery' : null].filter(Boolean),
  };
}

// Satellite tiles (Google Map Tiles API). The session token lasts about two weeks; it is kept
// in the edge cache and renewed when Google says it has expired.
const TILE_SESSIONS = {
  satellite: { mapType: 'satellite', language: 'en-AU', region: 'AU' },
  traffic: { mapType: 'roadmap', language: 'en-AU', region: 'AU', layerTypes: ['layerTraffic'], overlay: true },
};
async function tileSession(env, req, ctx, fresh = false, kind = 'satellite') {
  const cache = globalThis.caches && globalThis.caches.default;
  const key = new Request(`${new URL(req.url).origin}/__tile-session/${kind}`);
  if (cache && !fresh) { const hit = await cache.match(key); if (hit) return (await hit.json()).session; }
  const d = await getJSON(`https://tile.googleapis.com/v1/createSession?key=${encodeURIComponent(env.GOOGLE_MAPS_KEY)}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(TILE_SESSIONS[kind]),
  });
  if (cache && d.session) {
    const put = cache.put(key, new Response(JSON.stringify({ session: d.session }), { headers: { 'cache-control': 'public, max-age=86400' } }));
    if (ctx && ctx.waitUntil) ctx.waitUntil(put); else await put;
  }
  return d.session;
}

const MODES = { transit: 'TRANSIT', drive: 'DRIVE', walk: 'WALK', bike: 'BICYCLE' };
const secs = (s) => Math.round(parseFloat(String(s || '0').replace('s', '')) || 0);

// Routes between two points. For transit: each leg with line, stops and times.
// opts: via ([{lat,lng}], stops on the way; not for transit), avoid (['tolls','highways',
// 'ferries'], driving), prefer ('less_walking' | 'fewer_transfers', transit), only (['train',
// 'tram','bus'], transit).
const TRANSIT_ONLY = { train: ['TRAIN', 'RAIL', 'SUBWAY'], tram: ['LIGHT_RAIL'], bus: ['BUS'] };
const pt = (p) => ({ location: { latLng: { latitude: p.lat, longitude: p.lng } } });
export function routeBody({ from, to, mode = 'transit', at, arrive = false, via = [], avoid = [], prefer = '', only = [] }, now = Date.now()) {
  const travelMode = MODES[mode] || 'TRANSIT';
  const b = { origin: pt(from), destination: pt(to), travelMode, languageCode: 'en-AU', units: 'METRIC', computeAlternativeRoutes: !(via && via.length) && travelMode !== 'BICYCLE' };
  if (via && via.length && travelMode !== 'TRANSIT') b.intermediates = via.slice(0, 8).map(pt);
  if (at && travelMode === 'TRANSIT') b[arrive ? 'arrivalTime' : 'departureTime'] = new Date(at).toISOString();
  if (travelMode === 'DRIVE') {
    b.routingPreference = 'TRAFFIC_AWARE';
    if (at && !arrive && Date.parse(at) > now) b.departureTime = new Date(at).toISOString();
    const a = new Set(avoid || []);
    if (a.size) b.routeModifiers = { avoidTolls: a.has('tolls'), avoidHighways: a.has('highways'), avoidFerries: a.has('ferries') };
  }
  if (travelMode === 'TRANSIT') {
    const tp = {};
    const modes = (only || []).flatMap((m) => TRANSIT_ONLY[m] || []);
    if (modes.length) tp.allowedTravelModes = [...new Set(modes)];
    if (prefer === 'less_walking') tp.routingPreference = 'LESS_WALKING';
    if (prefer === 'fewer_transfers') tp.routingPreference = 'FEWER_TRANSFERS';
    if (Object.keys(tp).length) b.transitPreferences = tp;
  }
  return b;
}
export async function routes(env, opts) {
  const travelMode = MODES[opts.mode] || 'TRANSIT';
  // Driving "arrive by": Google only takes a leaving time, so ask once for the time it takes,
  // then again leaving that long before (with the traffic expected then).
  if (travelMode === 'DRIVE' && opts.arrive && opts.at) {
    const first = await routes(env, { ...opts, arrive: false, at: null });
    const mins = first.length ? first[0].minutes : 0;
    const leave = new Date(Date.parse(opts.at) - (mins + 5) * 60000).toISOString();
    const out = Date.parse(leave) > Date.now() ? await routes(env, { ...opts, arrive: false, at: leave }) : first;
    return out.map((r) => ({ ...r, leaves: new Date(Date.parse(opts.at) - r.minutes * 60000).toISOString(), arrives: opts.at }));
  }
  const b = routeBody(opts);
  const d = await getJSON('https://routes.googleapis.com/directions/v2:computeRoutes', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-goog-api-key': env.GOOGLE_MAPS_KEY, 'x-goog-fieldmask': 'routes.duration,routes.distanceMeters,routes.polyline.encodedPolyline,routes.legs.steps.travelMode,routes.legs.steps.staticDuration,routes.legs.steps.distanceMeters,routes.legs.steps.transitDetails,routes.legs.steps.navigationInstruction,routes.routeLabels' },
    body: JSON.stringify(b),
  });
  return (d && d.routes || []).slice(0, 3).map((r) => ({ ...outRoute(r, travelMode), ...(r.routeLabels ? { labels: r.routeLabels } : {}) }));
}

export function outRoute(r, travelMode) {
  const steps = [];
  const turns = [];
  for (const leg of r.legs || []) {
    for (const s of leg.steps || []) {
      const ni = s.navigationInstruction;
      if (!s.transitDetails && ni && ni.instructions) turns.push({ text: String(ni.instructions).slice(0, 200), maneuver: ni.maneuver || '', meters: s.distanceMeters || 0 });
      const t = s.transitDetails;
      if (t) {
        const line = t.transitLine || {};
        const sd = t.stopDetails || {};
        steps.push({
          mode: 'transit', vehicle: (line.vehicle && line.vehicle.type) || 'TRANSIT', vehicleName: line.vehicle && line.vehicle.name && line.vehicle.name.text || '',
          line: line.nameShort || line.name || '', lineName: line.name || '', color: line.color || null, textColor: line.textColor || null,
          agency: ((line.agencies || [])[0] || {}).name || '', headsign: t.headsign || '', stops: t.stopCount || 0,
          from: sd.departureStop && sd.departureStop.name || '', to: sd.arrivalStop && sd.arrivalStop.name || '',
          fromAt: sd.departureTime || null, toAt: sd.arrivalTime || null,
          // Google's own local times and zone for the stop (the leg may be in another city).
          fromText: t.localizedValues && t.localizedValues.departureTime && t.localizedValues.departureTime.time && t.localizedValues.departureTime.time.text || null,
          toText: t.localizedValues && t.localizedValues.arrivalTime && t.localizedValues.arrivalTime.time && t.localizedValues.arrivalTime.time.text || null,
          tz: t.localizedValues && t.localizedValues.departureTime && t.localizedValues.departureTime.timeZone || null,
          fromLoc: sd.departureStop && sd.departureStop.location && sd.departureStop.location.latLng || null,
          minutes: Math.round(secs(s.staticDuration) / 60),
        });
        continue;
      }
      // Merge runs of walking (or driving) into one step.
      const mode = (s.travelMode || travelMode).toLowerCase();
      const last = steps[steps.length - 1];
      if (last && last.mode === mode) { last.seconds += secs(s.staticDuration); last.meters += s.distanceMeters || 0; }
      else steps.push({ mode, seconds: secs(s.staticDuration), meters: s.distanceMeters || 0 });
    }
  }
  for (const s of steps) if (s.seconds != null) { s.minutes = Math.max(1, Math.round(s.seconds / 60)); delete s.seconds; }
  const firstTransit = steps.find((s) => s.mode === 'transit');
  const lastTransit = [...steps].reverse().find((s) => s.mode === 'transit');
  return { minutes: Math.round(secs(r.duration) / 60), meters: r.distanceMeters || 0, steps, turns: turns.slice(0, 80), polyline: (r.polyline && r.polyline.encodedPolyline) || null, leaves: firstTransit ? firstTransit.fromAt : null, arrives: lastTransit ? lastTransit.toAt : null, tz: firstTransit ? firstTransit.tz : null };
}

// A static map with numbered pins (and a line through them), as an image from Satchel.
export function staticMapUrl(env, points, { w = 640, h = 360 } = {}) {
  const pts = points.filter((p) => Number.isFinite(p.lat) && Number.isFinite(p.lng)).slice(0, 30);
  if (!pts.length) return null;
  const q = new URLSearchParams({ size: `${Math.min(640, w)}x${Math.min(640, h)}`, scale: '2', maptype: 'roadmap', key: env.GOOGLE_MAPS_KEY });
  const label = (i) => (i < 9 ? String(i + 1) : String.fromCharCode(65 + ((i - 9) % 26)));
  const parts = pts.map((p, i) => `markers=${encodeURIComponent(`color:0x3b6fd8|label:${label(i)}|${p.lat.toFixed(5)},${p.lng.toFixed(5)}`)}`);
  if (pts.length > 1) parts.push(`path=${encodeURIComponent(`color:0x3b6fd8aa|weight:3|${pts.map((p) => `${p.lat.toFixed(5)},${p.lng.toFixed(5)}`).join('|')}`)}`);
  return `https://maps.googleapis.com/maps/api/staticmap?${q}&${parts.join('&')}`;
}

// ---------- PTV ----------

async function ptvUrl(env, path) {
  const withDev = `${path}${path.includes('?') ? '&' : '?'}devid=${encodeURIComponent(env.PTV_DEVID)}`;
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(env.PTV_KEY), { name: 'HMAC', hash: 'SHA-1' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(withDev)));
  return `https://timetableapi.ptv.vic.gov.au${withDev}&signature=${[...sig].map((b) => b.toString(16).padStart(2, '0')).join('').toUpperCase()}`;
}

const PTV_TYPES = { 0: 'Train', 1: 'Tram', 2: 'Bus', 3: 'V/Line', 4: 'Night bus' };

export async function ptvStops(env, q) {
  const d = await getJSON(await ptvUrl(env, `/v3/search/${encodeURIComponent(q)}?include_outlets=false&match_stop_by_suburb=false`));
  return (d.stops || []).slice(0, 10).map((s) => ({ id: s.stop_id, type: s.route_type, kind: PTV_TYPES[s.route_type] || 'Stop', name: s.stop_name, suburb: s.stop_suburb || '' }));
}

// Stops near a point, nearest first (distance in metres).
export async function ptvNear(env, at, { types = [], within = 800, max = 6 } = {}) {
  const t = types.length ? types.map((x) => `&route_types=${Number(x)}`).join('') : '';
  const d = await getJSON(await ptvUrl(env, `/v3/stops/location/${at.lat.toFixed(5)},${at.lng.toFixed(5)}?max_results=${max}&max_distance=${within}${t}`));
  return (d.stops || []).map((s) => ({ id: s.stop_id, type: s.route_type, kind: PTV_TYPES[s.route_type] || 'Stop', name: s.stop_name, suburb: s.stop_suburb || '', lat: s.stop_latitude, lng: s.stop_longitude, meters: Math.round(s.stop_distance || 0) }))
    .sort((a, b) => a.meters - b.meters);
}

export async function ptvDepartures(env, type, stop, now = Date.now()) {
  const d = await getJSON(await ptvUrl(env, `/v3/departures/route_type/${Number(type)}/stop/${Number(stop)}?max_results=4&expand=Route&expand=Direction&expand=Disruption`));
  const routesById = d.routes || {};
  const dirs = d.directions || {};
  return (d.departures || []).map((x) => {
    const at = x.estimated_departure_utc || x.scheduled_departure_utc;
    return {
      at, scheduled: x.scheduled_departure_utc, live: !!x.estimated_departure_utc, platform: x.platform_number || null,
      line: (routesById[x.route_id] || {}).route_name || '', towards: (dirs[x.direction_id] || {}).direction_name || '',
      minutes: Math.round((Date.parse(at) - now) / 60000),
    };
  }).filter((x) => x.minutes >= -1).sort((a, b) => Date.parse(a.at) - Date.parse(b.at)).slice(0, 12);
}

// ---------- Routes ----------

export function searchOpts(sp) {
  const area = String(sp.get('area') || '').split(',').map(Number);
  const price = String(sp.get('price') || '').split(',').map(Number).filter((n) => n >= 1 && n <= 4);
  return {
    open: sp.get('open') === '1', minRating: Number(sp.get('minRating')) || 0, price,
    area: area.length === 4 && area.every(Number.isFinite) && area[0] < area[2] ? { s: area[0], w: area[1], n: area[2], e: area[3] } : null,
    rich: sp.get('rich') === '1',
  };
}
export function aqiLabel(v) {
  if (v == null) return '';
  return v <= 50 ? 'Good' : v <= 100 ? 'Moderate' : v <= 150 ? 'Unhealthy for some' : v <= 200 ? 'Unhealthy' : 'Very unhealthy';
}
export async function reverse(at) {
  const d = await getJSON(`https://photon.komoot.io/reverse?lat=${at.lat.toFixed(6)}&lon=${at.lng.toFixed(6)}&lang=en&limit=1`);
  const f = (d && d.features || [])[0];
  if (!f) return { name: 'Dropped pin', address: '', lat: at.lat, lng: at.lng };
  const pr = f.properties || {};
  const street = [pr.housenumber, pr.street].filter(Boolean).join(' ');
  const name = pr.name && pr.name !== pr.street ? pr.name : street || pr.district || pr.city || 'Dropped pin';
  const address = [street !== name ? street : null, pr.district || pr.locality, pr.city, pr.state, pr.postcode].filter(Boolean).join(', ');
  return { name, address, lat: at.lat, lng: at.lng };
}

const latLng = (v) => {
  const m = /^(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)$/.exec(String(v || ''));
  return m ? { lat: Number(m[1]), lng: Number(m[2]) } : null;
};

const routesRaw = {
  'GET /api/v1/travel/places': async (req, env, ctx, p, url) => {
    const q = clean(url.searchParams.get('q'), 120);
    if (q.length < 2) return json({ places: [], source: 'none' });
    const near = latLng(url.searchParams.get('near'));
    const opts = searchOpts(url.searchParams);
    const google = env.GOOGLE_MAPS_KEY && url.searchParams.get('kind') !== 'city';
    if (google && !(await mapsPaused(env))) {
      // "Open now" changes through the day, so filtered answers are kept for 15 minutes only.
      const ttl = opts.open ? 900 : opts.area ? 86400 : 7 * 86400;
      try { return await cached(req, ctx, ttl, async () => json({ places: await placeSearch(env, q, near, opts), source: 'google' }), { key: url.toString() }); } catch (e) { return bad(e, 'Google Places'); }
    }
    try { return await cached(req, ctx, 30 * 86400, async () => json({ places: await geocode(q), source: 'open-meteo' }), { key: `${url.origin}${url.pathname}?city=${encodeURIComponent(q)}` }); } catch (e) { return bad(e, 'Open-Meteo'); }
  },
  // Places along a route (the encoded route is too long for a link, so it is posted).
  'POST /api/v1/travel/places/along': async (req, env) => {
    if (!env.GOOGLE_MAPS_KEY) return noKey();
    const paused = await mapsPaused(env);
    if (paused) return paused;
    let b = {};
    try { b = await req.json(); } catch { b = {}; }
    const q = clean(b.q, 120);
    const poly = String(b.polyline || '');
    if (q.length < 2 || !poly || poly.length > 20000 || !/^[\x3f-\x7e]+$/.test(poly)) return error(400, 'bad_request', 'Give q and the route');
    try { return json({ places: await placeSearch(env, q, null, { along: poly, open: !!b.open, minRating: num(b.minRating) || 0 }), source: 'google' }); } catch (e) { return bad(e, 'Google Places'); }
  },
  // A dropped pin's address (Photon, from OpenStreetMap: free, no key).
  'GET /api/v1/travel/reverse': async (req, env, ctx, p, url) => {
    const at = latLng(url.searchParams.get('at'));
    if (!at) return error(400, 'bad_request', 'Give at=lat,lng');
    const key = `${url.origin}${url.pathname}?at=${at.lat.toFixed(5)},${at.lng.toFixed(5)}`;
    try { return await cached(req, ctx, 30 * 86400, async () => json({ place: await reverse(at) }), { key }); } catch (e) { return bad(e, 'Photon'); }
  },
  // Air quality now at a place (Open-Meteo, free, no key).
  'GET /api/v1/travel/air': async (req, env, ctx, p, url) => {
    const at = latLng(url.searchParams.get('at'));
    if (!at) return error(400, 'bad_request', 'Give at=lat,lng');
    const key = `${url.origin}${url.pathname}?at=${at.lat.toFixed(2)},${at.lng.toFixed(2)}`;
    try {
      return await cached(req, ctx, 1800, async () => {
        const d = await getJSON(`https://air-quality-api.open-meteo.com/v1/air-quality?latitude=${at.lat.toFixed(3)}&longitude=${at.lng.toFixed(3)}&current=european_aqi,us_aqi,pm2_5,uv_index`);
        const c = d.current || {};
        return json({ aqi: c.us_aqi ?? null, euAqi: c.european_aqi ?? null, pm25: c.pm2_5 ?? null, uv: c.uv_index ?? null, label: aqiLabel(c.us_aqi) });
      }, { key });
    } catch (e) { return bad(e, 'Open-Meteo'); }
  },
  'GET /api/v1/travel/place': async (req, env, ctx, p, url) => {
    if (!env.GOOGLE_MAPS_KEY) return noKey();
    const paused = await mapsPaused(env);
    if (paused) return paused;
    const id = clean(url.searchParams.get('id'), 300);
    if (!/^[\w-]+$/.test(id)) return error(400, 'bad_request', 'Give a place id');
    const session = /^[\w-]{8,64}$/.test(url.searchParams.get('session') || '') ? url.searchParams.get('session') : '';
    try { return await cached(req, ctx, 86400, async () => json({ place: await placeDetails(env, id, session) }), { key: `${url.origin}${url.pathname}?id=${id}` }); } catch (e) { return bad(e, 'Google Places'); }
  },
  // Suggestions while typing in Maps search: Google with a session token, nothing without a key.
  'GET /api/v1/travel/suggest': async (req, env, ctx, p, url) => {
    const q = clean(url.searchParams.get('q'), 120);
    if (q.length < 3 || !env.GOOGLE_MAPS_KEY || (await mapsPaused(env))) return json({ places: [] });
    const session = /^[\w-]{8,64}$/.test(url.searchParams.get('session') || '') ? url.searchParams.get('session') : '';
    const near = latLng(url.searchParams.get('near'));
    try { return await cached(req, ctx, 86400, async () => json({ places: await placeSuggest(env, q, near, session) }), { key: `${url.origin}${url.pathname}?q=${encodeURIComponent(q.toLowerCase())}&near=${url.searchParams.get('near') || ''}` }); } catch (e) { return bad(e, 'Google Places'); }
  },
  // name=places/<id>/photos/<ref> -> the picture, through Satchel (the page only loads its own pictures).
  'GET /api/v1/travel/photo': async (req, env, ctx, p, url) => {
    if (!env.GOOGLE_MAPS_KEY) return noKey();
    const paused = await mapsPaused(env);
    if (paused) return paused;
    const name = String(url.searchParams.get('name') || '');
    if (!/^places\/[\w-]+\/photos\/[\w-]+$/.test(name)) return error(400, 'bad_request', 'Give a photo name');
    const w = Math.min(1200, Math.max(100, num(url.searchParams.get('w')) || 800));
    return cached(req, ctx, 86400, async () => {
      const m = await getJSON(`https://places.googleapis.com/v1/${name}/media?maxWidthPx=${w}&skipHttpRedirect=true&key=${encodeURIComponent(env.GOOGLE_MAPS_KEY)}`);
      const res = await fetch(m.photoUri, { headers: { 'user-agent': UA } });
      if (!res.ok) return error(502, 'upstream', `Google photo said ${res.status}`);
      return new Response(res.body, { headers: { 'content-type': res.headers.get('content-type') || 'image/jpeg', 'cache-control': 'private, max-age=86400', 'x-content-type-options': 'nosniff' } });
    }, { key: url.toString() });
  },
  'GET /api/v1/travel/tiles/satellite/:z/:x/:y': async (req, env, ctx, { z, x, y }) => {
    if (!env.GOOGLE_MAPS_KEY) return noKey();
    const paused = await mapsPaused(env);
    if (paused) return paused;
    if (![z, x, y].every((v) => /^\d{1,8}$/.test(v)) || Number(z) > 22) return error(400, 'bad_request', 'Bad tile');
    return cached(req, ctx, 7 * 86400, async () => {
      for (const fresh of [false, true]) {
        const session = await tileSession(env, req, ctx, fresh);
        const res = await tfetch(`https://tile.googleapis.com/v1/2dtiles/${z}/${x}/${y}?session=${encodeURIComponent(session)}&key=${encodeURIComponent(env.GOOGLE_MAPS_KEY)}`, { headers: { 'user-agent': UA } });
        if (res.ok) return new Response(res.body, { headers: { 'content-type': res.headers.get('content-type') || 'image/jpeg', 'cache-control': 'private, max-age=604800', 'x-content-type-options': 'nosniff' } });
        if (res.status !== 400 && res.status !== 401) return error(502, 'upstream', `Google tiles said ${res.status}`);
      }
      return error(502, 'upstream', 'Google tiles refused the session (is the Map Tiles API on for this key?)');
    }, { key: new URL(req.url).toString() });
  },
  // Live traffic, drawn over the map (Map Tiles API, transparent overlay tiles; 5 minutes).
  'GET /api/v1/travel/tiles/traffic/:z/:x/:y': async (req, env, ctx, { z, x, y }) => {
    if (!env.GOOGLE_MAPS_KEY) return noKey();
    const paused = await mapsPaused(env);
    if (paused) return paused;
    if (![z, x, y].every((v) => /^\d{1,8}$/.test(v)) || Number(z) > 22) return error(400, 'bad_request', 'Bad tile');
    const bucket = Math.floor(Date.now() / 300000);
    return cached(req, ctx, 300, async () => {
      for (const fresh of [false, true]) {
        const session = await tileSession(env, req, ctx, fresh, 'traffic');
        const res = await tfetch(`https://tile.googleapis.com/v1/2dtiles/${z}/${x}/${y}?session=${encodeURIComponent(session)}&key=${encodeURIComponent(env.GOOGLE_MAPS_KEY)}`, { headers: { 'user-agent': UA } });
        if (res.ok) return new Response(res.body, { headers: { 'content-type': res.headers.get('content-type') || 'image/png', 'cache-control': 'private, max-age=300', 'x-content-type-options': 'nosniff' } });
        if (res.status !== 400 && res.status !== 401) return error(502, 'upstream', `Google tiles said ${res.status}`);
      }
      return error(502, 'upstream', 'Google tiles refused the session (is the Map Tiles API on for this key?)');
    }, { key: `${new URL(req.url).origin}${new URL(req.url).pathname}?t=${bucket}` });
  },
  'GET /api/v1/travel/weather': async (req, env, ctx, p, url) => {
    const at = latLng(url.searchParams.get('at'));
    const start = url.searchParams.get('start');
    if (!at || !/^\d{4}-\d{2}-\d{2}$/.test(start || '')) return error(400, 'bad_request', 'Give at=lat,lng and start=YYYY-MM-DD');
    const end = /^\d{4}-\d{2}-\d{2}$/.test(url.searchParams.get('end') || '') ? url.searchParams.get('end') : start;
    try { return await cached(req, ctx, 3 * 3600, async () => json(await tripWeather({ lat: at.lat, lng: at.lng, start, end })), { key: url.toString() }); } catch (e) { return bad(e, 'Open-Meteo'); }
  },
  'GET /api/v1/travel/route': async (req, env, ctx, p, url) => {
    if (!env.GOOGLE_MAPS_KEY) return noKey();
    const paused = await mapsPaused(env);
    if (paused) return paused;
    const from = latLng(url.searchParams.get('from'));
    const to = latLng(url.searchParams.get('to'));
    if (!from || !to) return error(400, 'bad_request', 'Give from=lat,lng and to=lat,lng');
    const at = url.searchParams.get('at');
    const mode = clean(url.searchParams.get('mode'), 10) || 'transit';
    const via = String(url.searchParams.get('via') || '').split(';').map(latLng).filter(Boolean).slice(0, 8);
    const list = (k, ok) => String(url.searchParams.get(k) || '').split(',').filter((x) => ok.includes(x));
    const opts = { from, to, mode, via, at: at && !Number.isNaN(Date.parse(at)) ? at : null, arrive: url.searchParams.get('arrive') === '1',
      avoid: list('avoid', ['tolls', 'highways', 'ferries']), prefer: list('prefer', ['less_walking', 'fewer_transfers'])[0] || '', only: list('only', ['train', 'tram', 'bus']) };
    try { return await cached(req, ctx, 600, async () => json({ routes: await routes(env, opts) }), { key: url.toString() }); } catch (e) { return bad(e, 'Google Routes'); }
  },
  // Drive to a train station, then the train: the nearest stations to the start (PTV), the drive
  // there and the public transport from it, leaving the station 5 minutes after parking.
  'GET /api/v1/travel/parkride': async (req, env, ctx, p, url) => {
    if (!env.GOOGLE_MAPS_KEY) return noKey();
    if (!env.PTV_DEVID || !env.PTV_KEY) return error(503, 'no_ptv_key', 'PTV isn\'t set up yet (PTV_DEVID and PTV_KEY secrets)');
    const paused = await mapsPaused(env);
    if (paused) return paused;
    const from = latLng(url.searchParams.get('from'));
    const to = latLng(url.searchParams.get('to'));
    if (!from || !to) return error(400, 'bad_request', 'Give from=lat,lng and to=lat,lng');
    try {
      return await cached(req, ctx, 600, async () => {
        const stations = (await ptvNear(env, from, { types: [0, 3], within: 12000, max: 4 })).slice(0, 2);
        const out = [];
        for (const st of stations) {
          const drive = (await routes(env, { from, to: st, mode: 'drive' }))[0];
          if (!drive) continue;
          const leave = new Date(Date.now() + (drive.minutes + 5) * 60000).toISOString();
          const ride = (await routes(env, { from: st, to, mode: 'transit', at: leave }))[0];
          if (!ride || !ride.steps.some((s) => s.mode === 'transit')) continue;
          const total = Math.round((Date.parse(ride.arrives || leave) - Date.now()) / 60000) || drive.minutes + 5 + ride.minutes;
          out.push({ station: st, drive, ride, minutes: total });
        }
        return json({ options: out.sort((a, b) => a.minutes - b.minutes) });
      }, { key: url.toString() });
    } catch (e) { return bad(e, 'Google Routes'); }
  },
  // pts=lat,lng;lat,lng;... -> PNG (the page's CSP only loads pictures from Satchel).
  'GET /api/v1/travel/map': async (req, env, ctx, p, url) => {
    if (!env.GOOGLE_MAPS_KEY) return noKey();
    const paused = await mapsPaused(env);
    if (paused) return paused;
    const pts = String(url.searchParams.get('pts') || '').split(';').map(latLng).filter(Boolean);
    const src = staticMapUrl(env, pts, { w: num(url.searchParams.get('w')) || 640, h: num(url.searchParams.get('h')) || 360 });
    if (!src) return error(400, 'bad_request', 'No places to show');
    return cached(req, ctx, 30 * 86400, async () => {
      const res = await tfetch(src, { headers: { 'user-agent': UA } });
      if (!res.ok) return error(502, 'upstream', `Google Static Maps said ${res.status}`);
      return new Response(res.body, { headers: { 'content-type': res.headers.get('content-type') || 'image/png', 'cache-control': 'private, max-age=2592000', 'x-content-type-options': 'nosniff' } });
    }, { key: url.toString() });
  },
  'GET /api/v1/travel/ptv/stops': async (req, env, ctx, p, url) => {
    if (!env.PTV_DEVID || !env.PTV_KEY) return error(503, 'no_ptv_key', 'PTV isn\'t set up yet (PTV_DEVID and PTV_KEY secrets)');
    const q = clean(url.searchParams.get('q'), 80);
    if (q.length < 3) return json({ stops: [] });
    try { return await cached(req, ctx, 7 * 86400, async () => json({ stops: await ptvStops(env, q) }), { key: url.toString() }); } catch (e) { return bad(e, 'PTV'); }
  },
  'GET /api/v1/travel/ptv/near': async (req, env, ctx, p, url) => {
    if (!env.PTV_DEVID || !env.PTV_KEY) return error(503, 'no_ptv_key', 'PTV isn\'t set up yet (PTV_DEVID and PTV_KEY secrets)');
    const at = latLng(url.searchParams.get('at'));
    if (!at) return error(400, 'bad_request', 'Give at=lat,lng');
    const key = `${url.origin}${url.pathname}?at=${at.lat.toFixed(4)},${at.lng.toFixed(4)}`;
    try { return await cached(req, ctx, 7 * 86400, async () => json({ stops: await ptvNear(env, at) }), { key }); } catch (e) { return bad(e, 'PTV'); }
  },
  'GET /api/v1/travel/ptv/departures': async (req, env, ctx, p, url) => {
    if (!env.PTV_DEVID || !env.PTV_KEY) return error(503, 'no_ptv_key', 'PTV isn\'t set up yet (PTV_DEVID and PTV_KEY secrets)');
    const type = Number(url.searchParams.get('type'));
    const stop = Number(url.searchParams.get('stop'));
    if (!(type in PTV_TYPES) || !Number.isInteger(stop)) return error(400, 'bad_request', 'Give type and stop');
    try { return await cached(req, ctx, 30, async () => json({ departures: await ptvDepartures(env, type, stop), updated: new Date().toISOString() }), { key: url.toString() }); } catch (e) { return bad(e, 'PTV'); }
  },
  'GET /api/v1/travel/holidays': async (req, env, ctx, p, url) => {
    const cc = clean(url.searchParams.get('country'), 2).toUpperCase();
    const year = Number(url.searchParams.get('year'));
    if (!/^[A-Z]{2}$/.test(cc) || !(year > 2000 && year < 2100)) return error(400, 'bad_request', 'Give country=XX and year');
    try {
      return await cached(req, ctx, 7 * 86400, async () => {
        const d = await getJSON(`https://date.nager.at/api/v3/PublicHolidays/${year}/${cc}`).catch((e) => (e.status === 404 || e.status === 204 ? [] : Promise.reject(e)));
        return json({ holidays: (d || []).map((x) => ({ day: x.date, name: x.localName && x.localName !== x.name ? `${x.name} (${x.localName})` : x.name, global: x.global !== false, regions: x.counties || [] })) });
      }, { key: url.toString() });
    } catch (e) { return bad(e, 'Nager.Date'); }
  },
  'GET /api/v1/travel/rate': async (req, env, ctx, p, url) => {
    const from = clean(url.searchParams.get('from'), 3).toUpperCase() || 'AUD';
    const to = clean(url.searchParams.get('to'), 3).toUpperCase();
    if (!/^[A-Z]{3}$/.test(from) || !/^[A-Z]{3}$/.test(to)) return error(400, 'bad_request', 'Give from and to currency codes');
    if (from === to) return json({ from, to, rate: 1, day: null });
    try {
      return await cached(req, ctx, 6 * 3600, async () => {
        const d = await getJSON(`https://api.frankfurter.app/latest?from=${from}&to=${to}`);
        return json({ from, to, rate: d.rates && d.rates[to] || null, day: d.date || null });
      }, { key: url.toString() });
    } catch (e) { return bad(e, 'Frankfurter'); }
  },
};

// Every route remembers env so tfetch can count the call.
export const travelRoutes = Object.fromEntries(Object.entries(routesRaw).map(([k, f]) => [k, (req, env, ...rest) => { ENV = env; return f(req, env, ...rest); }]));
export function useEnv(env) { ENV = env; }

// Monthly usage, for Kennel (ChowHome.usage). Free monthly caps per Google SKU (Essentials
// and Pro tiers, March 2025 pricing): 10,000 each for search, routes, static maps and tiles,
// 5,000 for place details with ratings/hours (Pro/Enterprise), 1,000 for photos.
export const FREE_CAPS = { autocomplete: 10000, places_search: 5000, place_details: 1000, place_photos: 1000, routes: 10000, tiles: 100000, static_maps: 10000 };
export async function usage(env, month = new Date().toISOString().slice(0, 7)) {
  const rows = (await env.DB.prepare('SELECT key, value FROM meta WHERE key LIKE ?').bind(`use:${month}:%`).all()).results;
  const used = Object.fromEntries(rows.map((r) => [r.key.split(':')[2], Number(r.value) || 0]));
  const skus = Object.keys(FREE_CAPS).map((k) => ({ sku: k, used: used[k] || 0, free: FREE_CAPS[k], pct: Math.round((100 * (used[k] || 0)) / FREE_CAPS[k]) }));
  // AeroDataBox (flight times, through RapidAPI): our own count this month, plus the plan's
  // limit and what's left as RapidAPI last reported them (meta adb:quota).
  let quota = null;
  if (env.AERODATABOX_KEY) {
    const q = await env.DB.prepare("SELECT value FROM meta WHERE key = 'adb:quota'").first().catch(() => null);
    try { quota = q ? JSON.parse(q.value) : null; } catch { quota = null; }
  }
  const flights = env.AERODATABOX_KEY ? { used: used.aerodatabox || 0, limit: quota && quota.limit, remaining: quota && quota.remaining, at: quota && quota.at } : null;
  return { month, google: skus, ptv: used.ptv || 0, maps: !!env.GOOGLE_MAPS_KEY, flights };
}
