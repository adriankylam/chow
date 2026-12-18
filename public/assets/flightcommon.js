// Shared by the Flights pages and the public flights page: numbers, units, times, statistics,
// great-circle arcs and the map. No imports from app.js, so the share page can use it too.

export const CLASSES = [['economy', 'Economy'], ['economy+', 'Premium economy'], ['business', 'Business'], ['first', 'First'], ['private', 'Private']];
export const SEATS = [['window', 'Window'], ['middle', 'Middle'], ['aisle', 'Aisle'], ['pilot', 'Pilot'], ['copilot', 'Co-pilot'], ['jumpseat', 'Jump seat'], ['other', 'Other']];
export const REASONS = [['leisure', 'Leisure'], ['business', 'Business'], ['crew', 'Crew'], ['other', 'Other']];
export const CONTINENTS = { AF: 'Africa', AN: 'Antarctica', AS: 'Asia', EU: 'Europe', NA: 'North America', OC: 'Oceania', SA: 'South America' };
export const label = (list, v) => (list.find((x) => x[0] === v) || [])[1] || '';
export const EARTH_KM = 40075;
export const MOON_KM = 384400;
const LIB = '/vendor/maplibre-6.22.0/';
export const MAP_STYLE = { light: 'https://tiles.openfreemap.org/styles/positron', dark: 'https://tiles.openfreemap.org/styles/dark' };

export const airportCode = (a) => (a && (a.iata || a.icao)) || '';
export const kmOf = (f) => f.km ?? f.manualKm ?? f.trackKm ?? f.distanceKm ?? null;

// Distance in the person's unit: km, mi or nm.
export function fmtDist(km, unit = 'km') {
  if (km == null) return '';
  const v = unit === 'mi' ? km * 0.621371 : unit === 'nm' ? km * 0.539957 : km;
  return `${Math.round(v).toLocaleString('en-AU')} ${unit}`;
}
export function estMinutes(f) {
  if (f.minutes) return f.minutes;
  const km = kmOf(f);
  return km ? Math.round((km / 805 + 0.5) * 60) : null;
}
export const fmtHours = (m) => (m == null ? '' : m < 60 ? `${m} min` : `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}`);

// Times: 'airport' (each airport's local time), 'utc' or 'device'. clock: auto, 24 or 12.
export function fmtTime(isoStr, tz, { times = 'airport', clock = 'auto' } = {}) {
  if (!isoStr) return '';
  const zone = times === 'utc' ? 'UTC' : times === 'device' ? undefined : tz || undefined;
  const opts = { hour: 'numeric', minute: '2-digit', timeZone: zone };
  if (clock === '24') opts.hourCycle = 'h23';
  if (clock === '12') opts.hour12 = true;
  try { return new Date(isoStr).toLocaleTimeString('en-AU', opts) + (times === 'utc' ? ' UTC' : ''); } catch { return isoStr.slice(11, 16); }
}
export function fmtDay(day, precision = 'day', opts = { day: 'numeric', month: 'short', year: 'numeric' }) {
  if (!day) return '';
  if (precision === 'year') return day.slice(0, 4);
  const d = new Date(`${day}T12:00:00`);
  if (precision === 'month') return d.toLocaleDateString('en-AU', { month: 'long', year: 'numeric' });
  return d.toLocaleDateString('en-AU', opts);
}

// Local day + time at an airport -> UTC ISO.
export function zonedIso(day, time, tz) {
  if (!day || !time) return null;
  const guess = new Date(`${day}T${time}:00Z`);
  if (!tz) return new Date(`${day}T${time}:00`).toISOString();
  try {
    const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(guess).map((p) => [p.type, p.value]));
    const shown = Date.parse(`${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:00Z`);
    const first = guess.getTime() - (shown - guess.getTime());
    // Check once more (daylight saving edges).
    const p2 = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(new Date(first)).map((p) => [p.type, p.value]));
    const shown2 = Date.parse(`${p2.year}-${p2.month}-${p2.day}T${p2.hour}:${p2.minute}:00Z`);
    return new Date(first - (shown2 - guess.getTime())).toISOString();
  } catch { return guess.toISOString(); }
}
// UTC ISO -> { day, time } at an airport (or UTC / device, as the person chose).
export function localAt(isoStr, tz, times = 'airport') {
  if (!isoStr) return { day: '', time: '' };
  const zone = times === 'utc' ? 'UTC' : times === 'device' ? undefined : tz || undefined;
  try {
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(new Date(isoStr)).map((x) => [x.type, x.value]));
    return { day: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
  } catch { return { day: isoStr.slice(0, 10), time: isoStr.slice(11, 16) }; }
}

// Whose flight: the first passenger, or the named one.
export const seatOf = (f, person) => (person ? (f.passengers || []).find((p) => p.name === person) : (f.passengers || [])[0]) || {};

// Late arrival: scheduled vs actual gate arrival (or landing), in minutes.
export function delayMinutes(f) {
  const sched = f.arrSched || f.landingSched; const actual = f.arrSched ? f.arrives : f.landingActual;
  if (!sched || !actual) return null;
  return Math.round((Date.parse(actual) - Date.parse(sched)) / 60000);
}

export function flightStats(list, { continents = {}, person } = {}) {
  const airports = new Map(); const countries = new Set(); const airlines = new Map(); const routes = new Map(); const aircraft = new Map();
  const years = new Map(); const months = new Array(12).fill(0); const weekdays = new Array(7).fill(0);
  const conts = new Map(); const classes = new Map(); const seats = new Map(); const reasons = new Map();
  let km = 0; let mins = 0; let longest = null; let shortest = null; let late = 0; let onTime = 0; let lost = 0;
  const bump = (m, k, v, f) => { if (!k) return; const c = m.get(k) || { n: 0, v, flights: [] }; c.n++; c.flights.push(f); m.set(k, c); };
  for (const f of list) {
    const d = kmOf(f);
    km += d || 0;
    mins += estMinutes(f) || 0;
    for (const a of [f.from, f.to]) { if (!a) continue; bump(airports, airportCode(a), a, f); if (a.country) countries.add(a.country); }
    if (f.to && f.to.country) bump(conts, continents[f.to.country] || '??', continents[f.to.country] || '??', f);
    bump(airlines, f.airline || f.airlineCode, f.airline || f.airlineCode, f);
    bump(aircraft, f.aircraft, f.aircraft, f);
    const pair = [airportCode(f.from), airportCode(f.to)].sort().join(' – ');
    bump(routes, pair, pair, f);
    bump(years, f.day.slice(0, 4), f.day.slice(0, 4), f);
    if (f.precision !== 'year') months[Number(f.day.slice(5, 7)) - 1]++;
    if (f.precision === 'day') weekdays[(new Date(`${f.day}T12:00:00Z`).getUTCDay() + 6) % 7]++;
    const me = seatOf(f, person);
    bump(classes, me.seatClass || 'unknown', me.seatClass || 'unknown', f);
    bump(seats, me.seat || 'unknown', me.seat || 'unknown', f);
    for (const p of person ? [me] : (f.passengers || []).length ? f.passengers : [{}]) bump(reasons, p.reason || 'unknown', p.reason || 'unknown', f);
    if (d && (!longest || d > kmOf(longest))) longest = f;
    if (d && (!shortest || d < kmOf(shortest))) shortest = f;
    const dl = delayMinutes(f);
    if (dl != null) { if (dl > 15) { late++; lost += dl; } else onTime++; }
  }
  const top = (m, n = 5) => [...m.values()].sort((a, b) => b.n - a.n).slice(0, n);
  return { flights: list.length, km, mins, airports, countries, airlines, routes, aircraft, years, months, weekdays, conts, classes, seats, reasons, longest, shortest, late, onTime, lost, top };
}

// Points along the great circle from a to b, longitudes unwrapped so lines cross the date line.
export function arc(a, b, n = 64) {
  const r = Math.PI / 180;
  const [la1, lo1, la2, lo2] = [a.lat * r, a.lng * r, b.lat * r, b.lng * r];
  const d = 2 * Math.asin(Math.sqrt(Math.sin((la2 - la1) / 2) ** 2 + Math.cos(la1) * Math.cos(la2) * Math.sin((lo2 - lo1) / 2) ** 2));
  if (!d) return [[a.lng, a.lat], [b.lng, b.lat]];
  const out = [];
  let prev = null;
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const A = Math.sin((1 - t) * d) / Math.sin(d); const B = Math.sin(t * d) / Math.sin(d);
    const x = A * Math.cos(la1) * Math.cos(lo1) + B * Math.cos(la2) * Math.cos(lo2);
    const y = A * Math.cos(la1) * Math.sin(lo1) + B * Math.cos(la2) * Math.sin(lo2);
    const z = A * Math.sin(la1) + B * Math.sin(la2);
    let lng = Math.atan2(y, x) / r;
    const lat = Math.atan2(z, Math.sqrt(x * x + y * y)) / r;
    if (prev != null) { while (lng - prev > 180) lng -= 360; while (lng - prev < -180) lng += 360; }
    prev = lng;
    out.push([lng, lat]);
  }
  return out;
}
// Track points [[lat, lng, ...]] -> map line coordinates, unwrapped across the date line.
export function trackLine(points, max = 5000) {
  const step = Math.max(1, Math.ceil(points.length / max));
  const out = []; let prev = null;
  for (let i = 0; i < points.length; i += step) {
    let lng = points[i][1];
    if (prev != null) { while (lng - prev > 180) lng -= 360; while (lng - prev < -180) lng += 360; }
    prev = lng; out.push([lng, points[i][0]]);
  }
  const last = points[points.length - 1];
  if (out.length && last && (points.length - 1) % step) { let lng = last[1]; while (lng - prev > 180) lng -= 360; while (lng - prev < -180) lng += 360; out.push([lng, last[0]]); }
  return out;
}

// The narrowest west..east span holding every longitude: leave out the widest gap between
// neighbours on the circle, so Melbourne + Los Angeles spans the Pacific, not Africa.
export function lngSpan(lngs) {
  const xs = [...new Set(lngs)].sort((a, b) => a - b);
  if (xs.length < 2) return [xs[0], xs[0]];
  let gap = xs[0] + 360 - xs[xs.length - 1]; let at = xs.length - 1;
  for (let i = 0; i < xs.length - 1; i++) if (xs[i + 1] - xs[i] > gap) { gap = xs[i + 1] - xs[i]; at = i; }
  if (at === xs.length - 1) return [xs[0], xs[xs.length - 1]];
  return [xs[at + 1], xs[at] + 360];
}

let lib = null;
export async function loadMapLib() {
  if (lib) return lib;
  if (!document.querySelector(`link[href="${LIB}maplibre-gl.css"]`)) {
    const l = document.createElement('link'); l.rel = 'stylesheet'; l.href = `${LIB}maplibre-gl.css`; document.head.append(l);
  }
  lib = await import(`${LIB}maplibre-gl.js`);
  return lib;
}
export const isDark = () => !!(window.MiniTheme && window.MiniTheme.resolved && window.MiniTheme.resolved() === 'dark');

// A MapLibre map on el, falling back to a plain background when tiles can't load.
export async function makeMap(el, { globe = false } = {}) {
  const maplibre = await loadMapLib();
  const dark = isDark();
  const m = new maplibre.Map({ container: el, style: dark ? MAP_STYLE.dark : MAP_STYLE.light, center: [145, -10], zoom: 1, attributionControl: { compact: true } });
  m.addControl(new maplibre.NavigationControl({ showCompass: false }), 'bottom-right');
  m.on('error', () => { if (!m.isStyleLoaded() && !m._chBlank) { m._chBlank = true; m.setStyle({ version: 8, sources: {}, layers: [{ id: 'bg', type: 'background', paint: { 'background-color': dark ? '#1b1d1f' : '#eef0ea' } }] }); } });
  m.on('style.load', () => { if (globe) { try { m.setProjection({ type: 'globe' }); } catch { /* older style */ } } });
  return { m, maplibre, dark };
}

export function fitPoints(m, coords, { padding = 50, maxZoom = 6 } = {}) {
  if (!coords.length) return;
  const [w, e] = lngSpan(coords.map((c) => c[0]));
  const lats = coords.map((c) => c[1]);
  if (e - w > 300) { m.jumpTo({ center: [(w + e) / 2, 15], zoom: 0.8 }); return; }
  m.fitBounds([[w, Math.max(-75, Math.min(...lats))], [e, Math.min(80, Math.max(...lats))]], { padding, maxZoom, duration: 0 });
}

// Route lines + airport dots for a list of flights. tracks: { flightId: [[lng, lat], ...] }.
export function routeLayers(m, list, { colour = '#0e7490', dark = false, tracks = {}, onPick } = {}) {
  const seen = new Map(); const lines = []; const pairs = new Map(); const trackFeatures = [];
  for (const f of list) {
    if (!f.from || !f.to || f.from.lat == null || f.to.lat == null) continue;
    for (const a of [f.from, f.to]) { const c = airportCode(a); seen.set(c, { a, n: ((seen.get(c) || {}).n || 0) + 1 }); }
    if (tracks[f.id]) { trackFeatures.push({ type: 'Feature', properties: { id: f.id }, geometry: { type: 'LineString', coordinates: tracks[f.id] } }); continue; }
    const k = [airportCode(f.from), airportCode(f.to)].sort().join('-');
    const c = pairs.get(k) || { n: 0, ids: [] };
    c.n++; c.ids.push(f.id); pairs.set(k, c);
    if (c.n === 1) lines.push({ type: 'Feature', properties: { k }, geometry: { type: 'LineString', coordinates: arc(f.from, f.to) } });
  }
  for (const l of lines) l.properties.n = pairs.get(l.properties.k).n;
  const points = [...seen.entries()].map(([c, { a, n }]) => ({ type: 'Feature', properties: { code: c, n, name: `${c} · ${a.city && !a.name.includes(a.city) ? `${a.city}, ` : ''}${a.name}` }, geometry: { type: 'Point', coordinates: [a.lng, a.lat] } }));
  const data = (features) => ({ type: 'FeatureCollection', features });
  const draw = () => {
    for (const id of ['fl-tracks', 'fl-routes', 'fl-airports', 'fl-codes']) if (m.getLayer(id)) m.removeLayer(id);
    for (const id of ['fl-tracks', 'fl-routes', 'fl-airports']) if (m.getSource(id)) m.removeSource(id);
    m.addSource('fl-routes', { type: 'geojson', data: data(lines) });
    m.addSource('fl-tracks', { type: 'geojson', data: data(trackFeatures) });
    m.addSource('fl-airports', { type: 'geojson', data: data(points) });
    m.addLayer({ id: 'fl-routes', type: 'line', source: 'fl-routes', layout: { 'line-cap': 'round' }, paint: { 'line-color': colour, 'line-opacity': 0.75, 'line-width': ['interpolate', ['linear'], ['get', 'n'], 1, 1.4, 10, 4] } });
    m.addLayer({ id: 'fl-tracks', type: 'line', source: 'fl-tracks', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': colour, 'line-width': 2 } });
    m.addLayer({ id: 'fl-airports', type: 'circle', source: 'fl-airports', paint: { 'circle-radius': ['interpolate', ['linear'], ['get', 'n'], 1, 3.5, 20, 7], 'circle-color': colour, 'circle-stroke-color': dark ? '#111' : '#fff', 'circle-stroke-width': 1.5 } });
    try { m.addLayer({ id: 'fl-codes', type: 'symbol', source: 'fl-airports', layout: { 'text-field': ['get', 'code'], 'text-size': 11, 'text-offset': [0, 1.1], 'text-anchor': 'top', 'text-font': ['Noto Sans Regular'] }, paint: { 'text-color': dark ? '#ddd' : '#333', 'text-halo-color': dark ? '#000' : '#fff', 'text-halo-width': 1.2 } }); } catch { /* no fonts */ }
  };
  if (m.isStyleLoaded()) draw(); else m.once('style.load', draw);
  m.on('style.load', () => { if (!m.getSource('fl-routes')) draw(); });
  if (onPick) {
    m.on('click', 'fl-routes', (e) => onPick({ route: e.features[0].properties.k, ids: pairs.get(e.features[0].properties.k).ids }));
    m.on('click', 'fl-tracks', (e) => onPick({ ids: [e.features[0].properties.id] }));
    m.on('click', 'fl-airports', (e) => onPick({ airport: e.features[0].properties.code }));
    for (const id of ['fl-routes', 'fl-tracks', 'fl-airports']) { m.on('mouseenter', id, () => { m.getCanvas().style.cursor = 'pointer'; }); m.on('mouseleave', id, () => { m.getCanvas().style.cursor = ''; }); }
  }
  return points.map((p) => p.geometry.coordinates).concat(trackFeatures.flatMap((t) => [t.geometry.coordinates[0]]));
}
