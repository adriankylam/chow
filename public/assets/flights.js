// Flights: a log of every flight, with a map of the routes, stats (distance, time in the air,
// airports, countries, airlines), a year filter, and import from / export to AirTrail.
// Airports come from /assets/airports.v1.json (loaded on this page only); the map uses the
// same MapLibre copy and OpenFreeMap tiles as Maps.
import { h, icon, api, toast, fail, dialog, confirm, menu, pickFile, download, dayName } from './ui.js';
import { kvGet, kvSet } from './store.js';
import { page, state, canIn } from './app.js';
import { flag } from './countries.js';
import { loadAirports, searchAirports, airportCode, airportLabel } from './airports.js';
import { parseAirTrail, toAirTrail } from './airtrail.js';

const LIB = '/vendor/maplibre-6.22.0/';
const STYLE = { light: 'https://tiles.openfreemap.org/styles/positron', dark: 'https://tiles.openfreemap.org/styles/dark' };
const CLASSES = [['economy', 'Economy'], ['economy+', 'Premium economy'], ['business', 'Business'], ['first', 'First'], ['private', 'Private']];
const SEATS = [['window', 'Window'], ['middle', 'Middle'], ['aisle', 'Aisle'], ['pilot', 'Pilot'], ['copilot', 'Co-pilot'], ['jumpseat', 'Jump seat'], ['other', 'Other']];
const REASONS = [['leisure', 'Holiday'], ['business', 'Work'], ['crew', 'Crew'], ['other', 'Other']];
const EARTH_KM = 40075;
const MOON_KM = 384400;

let mapObj = null;

// ---------- Numbers ----------

export function estMinutes(f) {
  if (f.minutes) return f.minutes;
  return f.distanceKm ? Math.round((f.distanceKm / 805 + 0.5) * 60) : null;
}
export const fmtHours = (m) => (m == null ? '' : m < 60 ? `${m} min` : `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}`);
const fmtKm = (km) => `${Math.round(km).toLocaleString('en-AU')} km`;

export function flightStats(list) {
  const airports = new Map(); const countries = new Set(); const airlines = new Map(); const routes = new Map(); const aircraft = new Map();
  let km = 0; let mins = 0; let longest = null;
  const bump = (m, k, v) => { if (!k) return; const c = m.get(k) || { n: 0, v }; c.n++; m.set(k, c); };
  for (const f of list) {
    km += f.distanceKm || 0;
    mins += estMinutes(f) || 0;
    for (const a of [f.from, f.to]) { if (!a) continue; bump(airports, airportCode(a), a); if (a.country) countries.add(a.country); }
    bump(airlines, f.airline || f.airlineCode, f.airline || f.airlineCode);
    bump(aircraft, f.aircraft, f.aircraft);
    const pair = [airportCode(f.from), airportCode(f.to)].sort().join(' – ');
    bump(routes, pair, pair);
    if (f.distanceKm && (!longest || f.distanceKm > longest.distanceKm)) longest = f;
  }
  const top = (m, n = 5) => [...m.values()].sort((a, b) => b.n - a.n).slice(0, n);
  return { flights: list.length, km, mins, airports, countries, airlines, routes, aircraft, longest, top };
}

// Local day + time at an airport -> UTC ISO.
export function zonedIso(day, time, tz) {
  if (!day || !time) return null;
  const guess = new Date(`${day}T${time}:00Z`);
  if (!tz) return new Date(`${day}T${time}:00`).toISOString();
  try {
    const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(guess).map((p) => [p.type, p.value]));
    const shown = Date.parse(`${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:00Z`);
    return new Date(guess.getTime() - (shown - guess.getTime())).toISOString();
  } catch { return guess.toISOString(); }
}
// UTC ISO -> { day, time } at an airport.
export function localAt(isoStr, tz) {
  if (!isoStr) return { day: '', time: '' };
  try {
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: tz || undefined, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(new Date(isoStr)).map((x) => [x.type, x.value]));
    return { day: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
  } catch { return { day: isoStr.slice(0, 10), time: isoStr.slice(11, 16) }; }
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

// ---------- Page ----------

export async function renderFlights(main) {
  const cook = canIn(state.household, 'cook');
  const q = new URLSearchParams(location.hash.split('?')[1] || '');
  let year = q.get('year') || 'all';
  let flights = [];
  let trips = [];
  const body = h('div');
  const yearSel = h('select', { class: 'ch-yr', 'aria-label': 'Year', onchange: (e) => { year = e.target.value; draw(); } });
  const moreBtn = h('button', { type: 'button', class: 'btn', title: 'Import and export', onclick: (e) => moreMenu(e.currentTarget) }, icon('more'), h('span', { class: 'hide-phone' }, 'Import'));
  main.replaceChildren(...page('Flights', h('div', { class: 'ch-page ch-flights' },
    h('div', { class: 'ch-head' }, h('h1', null, 'Flights'), h('span', { class: 'ch-grow' }), yearSel, moreBtn,
      cook ? h('button', { type: 'button', class: 'btn primary', onclick: () => edit(null) }, icon('plus'), 'Add flight') : null),
    body)));

  const key = `flights:${state.household}`;
  try {
    flights = (await api('GET', `/api/v1/flights?household=${state.household}`)).flights;
    kvSet(key, flights);
  } catch (e) {
    flights = await kvGet(key);
    if (!flights) { body.replaceChildren(h('p', { class: 'muted' }, e.message)); return; }
  }
  api('GET', `/api/v1/trips?household=${state.household}`).then((r) => { trips = r.trips || []; }).catch(() => null);
  draw();

  function moreMenu(anchor) {
    menu(anchor, [
      cook ? { label: 'Import from AirTrail', icon: 'upload', onclick: importFile } : null,
      { label: 'Export for AirTrail', icon: 'download', onclick: () => {
        if (!flights.length) { toast('No flights to export yet.'); return; }
        download(`satchel-flights-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(toAirTrail(flights), null, 2));
      } },
    ]);
  }

  function shown() { return year === 'all' ? flights : flights.filter((f) => f.day.slice(0, 4) === year); }

  function draw() {
    const years = [...new Set(flights.map((f) => f.day.slice(0, 4)))].sort().reverse();
    if (year !== 'all' && !years.includes(year)) year = 'all';
    yearSel.replaceChildren(h('option', { value: 'all' }, 'All years'), years.map((y) => h('option', { value: y, selected: y === year }, y)));
    yearSel.hidden = years.length < 2;
    const list = shown();
    if (!flights.length) {
      body.replaceChildren(h('div', { class: 'ch-empty' }, h('p', null, 'No flights logged yet.'),
        h('p', { class: 'muted small' }, 'Add the flights you take to see them on a map, with distance, time in the air, airports and countries. Coming from AirTrail? Export your flights there as JSON and import the file here.'),
        cook ? h('div', { class: 'ch-row', style: { justifyContent: 'center' } }, h('button', { type: 'button', class: 'btn', onclick: importFile }, icon('upload'), 'Import from AirTrail'), h('button', { type: 'button', class: 'btn primary', onclick: () => edit(null) }, icon('plus'), 'Add flight')) : null));
      return;
    }
    const s = flightStats(list);
    const now = new Date().toISOString().slice(0, 10);
    const upcoming = list.filter((f) => f.day > now).sort((a, b) => a.day.localeCompare(b.day));
    const past = list.filter((f) => f.day <= now);
    const tile = (n, label, sub) => h('div', { class: 'ch-fl-tile' }, h('b', null, n), h('span', null, label), sub ? h('span', { class: 'muted small' }, sub) : null);
    const mapEl = h('div', { class: 'ch-fl-map' });
    const topList = (title, items, fmt) => (items.length ? h('div', { class: 'ch-card ch-fl-top' }, h('h3', null, title), h('ol', null, items.map((x) => h('li', null, h('span', null, fmt(x)), h('span', { class: 'muted' }, `${x.n}×`))))) : null);
    const byYear = new Map();
    for (const f of past) { const y = f.day.slice(0, 4); if (!byYear.has(y)) byYear.set(y, []); byYear.get(y).push(f); }
    body.replaceChildren(
      h('div', { class: 'ch-fl-tiles' },
        tile(String(s.flights), s.flights === 1 ? 'flight' : 'flights', upcoming.length ? `${upcoming.length} coming up` : null),
        tile(fmtKm(s.km), 'flown', s.km >= EARTH_KM / 10 ? `${(s.km / EARTH_KM).toFixed(1)}× around the Earth` : null),
        tile(`${Math.round(s.mins / 60).toLocaleString('en-AU')} h`, 'in the air', s.mins >= 2880 ? `${(s.mins / 1440).toFixed(1)} days` : null),
        tile(String(s.airports.size), 'airports'),
        tile(String(s.countries.size), s.countries.size === 1 ? 'country' : 'countries', [...s.countries].slice(0, 12).map(flag).join(' ')),
        tile(String(s.airlines.size), s.airlines.size === 1 ? 'airline' : 'airlines', s.km >= MOON_KM / 20 ? `${Math.round((100 * s.km) / MOON_KM)}% of the way to the Moon` : null)),
      h('div', { class: 'ch-card ch-fl-mapcard' }, mapEl,
        h('div', { class: 'ch-fl-maptools' }, h('button', { type: 'button', class: 'ch-map-btn', title: 'Globe or flat map', onclick: () => toggleGlobe() }, icon('globe'), h('span', null, 'Globe')))),
      h('div', { class: 'ch-fl-tops' },
        topList('Routes', s.top(s.routes), (x) => x.v),
        topList('Airports', s.top(s.airports), (x) => `${flag(x.v.country)} ${airportCode(x.v)} ${x.v.city || x.v.name}`),
        topList('Airlines', s.top(s.airlines), (x) => x.v),
        s.longest ? h('div', { class: 'ch-card ch-fl-top' }, h('h3', null, 'Longest flight'), h('p', null, h('b', null, `${airportCode(s.longest.from)} → ${airportCode(s.longest.to)}`), ' ', fmtKm(s.longest.distanceKm)), h('p', { class: 'muted small' }, `${dayName(s.longest.day, { day: 'numeric', month: 'short', year: 'numeric' })}${s.longest.flightNo ? ` · ${s.longest.flightNo}` : ''}`)) : null),
      upcoming.length ? h('section', null, h('h3', { class: 'ch-pass-head' }, 'Coming up'), h('div', { class: 'ch-fl-list' }, upcoming.map(row))) : null,
      [...byYear.entries()].map(([y, fs]) => h('section', null, h('h3', { class: 'ch-pass-head' }, `${y}`, h('span', { class: 'muted small' }, ` · ${fs.length} flight${fs.length === 1 ? '' : 's'} · ${fmtKm(fs.reduce((n, f) => n + (f.distanceKm || 0), 0))}`)), h('div', { class: 'ch-fl-list' }, fs.map(row)))));
    drawMap(mapEl, list).catch((e) => mapEl.replaceChildren(h('p', { class: 'muted ch-map-err' }, `The map couldn't load: ${e.message}`)));
  }

  function row(f) {
    const when = localAt(f.departs, f.from && f.from.tz);
    const mins = estMinutes(f);
    const who = f.people && f.people.length ? f.people.join(', ') : '';
    return h('button', { type: 'button', class: 'ch-fl-row', onclick: () => (cook ? edit(f) : null) },
      h('span', { class: 'ch-fl-date' }, h('b', null, f.precision === 'year' ? f.day.slice(0, 4) : dayName(f.day, f.precision === 'month' ? { month: 'short' } : { day: 'numeric', month: 'short' })), when.time ? h('span', { class: 'muted small' }, when.time) : null),
      h('span', { class: 'ch-fl-route' },
        h('b', null, `${airportCode(f.from)} `, icon('plane'), ` ${airportCode(f.to)}`),
        h('span', { class: 'muted small' }, `${(f.from && (f.from.city || f.from.name)) || ''} to ${(f.to && (f.to.city || f.to.name)) || ''}`)),
      h('span', { class: 'ch-fl-meta' }, h('span', null, [f.flightNo, f.airline].filter(Boolean).join(' · ')), h('span', { class: 'muted small' }, [f.distanceKm ? fmtKm(f.distanceKm) : '', mins ? `${f.minutes ? '' : '~'}${fmtHours(mins)}` : '', who].filter(Boolean).join(' · '))),
      f.seatClass && f.seatClass !== 'economy' ? h('span', { class: 'ch-badge' }, (CLASSES.find((c) => c[0] === f.seatClass) || [])[1]) : null);
  }

  // ----- Map -----
  async function drawMap(el, list) {
    const lib = await loadLib();
    if (mapObj) { try { mapObj.remove(); } catch { /* gone */ } mapObj = null; }
    const dark = window.MiniTheme && window.MiniTheme.resolved && window.MiniTheme.resolved() === 'dark';
    const m = new lib.Map({ container: el, style: dark ? STYLE.dark : STYLE.light, center: [145, -25], zoom: 1.4, attributionControl: { compact: true }, renderWorldCopies: true });
    mapObj = m;
    m.addControl(new lib.NavigationControl({ showCompass: false }), 'bottom-right');
    const seen = new Map();
    const lines = [];
    const pairs = new Map();
    for (const f of list) {
      if (!f.from || !f.to || f.from.lat == null || f.to.lat == null) continue;
      const k = [airportCode(f.from), airportCode(f.to)].sort().join('-');
      pairs.set(k, (pairs.get(k) || 0) + 1);
      if (pairs.get(k) === 1) lines.push({ type: 'Feature', properties: { k }, geometry: { type: 'LineString', coordinates: arc(f.from, f.to) } });
      for (const a of [f.from, f.to]) { const c = airportCode(a); seen.set(c, { a, n: ((seen.get(c) || {}).n || 0) + 1 }); }
    }
    for (const l of lines) l.properties.n = pairs.get(l.properties.k);
    const points = [...seen.entries()].map(([c, { a, n }]) => ({ type: 'Feature', properties: { code: c, n, name: airportLabel(a) }, geometry: { type: 'Point', coordinates: [a.lng, a.lat] } }));
    const colour = getComputedStyle(document.documentElement).getPropertyValue('--sec-trips').trim() || '#0e7490';
    // No map tiles (offline, or the tile service is down): draw the routes on a plain background.
    m.on('error', () => { if (!m.isStyleLoaded() && !m._chBlank) { m._chBlank = true; m.setStyle({ version: 8, sources: {}, layers: [{ id: 'bg', type: 'background', paint: { 'background-color': dark ? '#1b1d1f' : '#eef0ea' } }] }); } });
    m.on('style.load', () => {
      m.addSource('fl-routes', { type: 'geojson', data: { type: 'FeatureCollection', features: lines } });
      m.addSource('fl-airports', { type: 'geojson', data: { type: 'FeatureCollection', features: points } });
      m.addLayer({ id: 'fl-routes', type: 'line', source: 'fl-routes', layout: { 'line-cap': 'round' }, paint: { 'line-color': colour, 'line-opacity': 0.75, 'line-width': ['interpolate', ['linear'], ['get', 'n'], 1, 1.4, 10, 4] } });
      m.addLayer({ id: 'fl-airports', type: 'circle', source: 'fl-airports', paint: { 'circle-radius': ['interpolate', ['linear'], ['get', 'n'], 1, 3.5, 20, 7], 'circle-color': colour, 'circle-stroke-color': dark ? '#111' : '#fff', 'circle-stroke-width': 1.5 } });
      try {
        m.addLayer({ id: 'fl-codes', type: 'symbol', source: 'fl-airports', layout: { 'text-field': ['get', 'code'], 'text-size': 11, 'text-offset': [0, 1.1], 'text-anchor': 'top', 'text-font': ['Noto Sans Regular'] }, paint: { 'text-color': dark ? '#ddd' : '#333', 'text-halo-color': dark ? '#000' : '#fff', 'text-halo-width': 1.2 } });
      } catch { /* the style has no fonts */ }
      if (prefsGlobe) m.setProjection({ type: 'globe' });
      fit(m, points);
    });
    const tip = new lib.Popup({ closeButton: false, closeOnClick: false, offset: 8 });
    m.on('mouseenter', 'fl-airports', (e) => { const p = e.features[0].properties; m.getCanvas().style.cursor = 'pointer'; tip.setLngLat(e.features[0].geometry.coordinates).setText(`${p.name} · ${p.n} visit${p.n === 1 ? '' : 's'}`).addTo(m); });
    m.on('mouseleave', 'fl-airports', () => { m.getCanvas().style.cursor = ''; tip.remove(); });
  }

  function fit(m, points) {
    if (!points.length) return;
    const lngs = points.map((p) => p.geometry.coordinates[0]); const lats = points.map((p) => p.geometry.coordinates[1]);
    const [w, e] = lngSpan(lngs);
    const [s, n] = [Math.min(...lats), Math.max(...lats)];
    if (e - w > 300) { m.jumpTo({ center: [(w + e) / 2, 15], zoom: 0.8 }); return; }
    m.fitBounds([[w, Math.max(-75, s)], [e, Math.min(80, n)]], { padding: 50, maxZoom: 6, duration: 0 });
  }

  async function toggleGlobe() {
    prefsGlobe = !prefsGlobe;
    kvSet('flights:globe', prefsGlobe);
    if (mapObj) mapObj.setProjection({ type: prefsGlobe ? 'globe' : 'mercator' });
  }

  // ----- Add / edit -----
  async function edit(f) {
    let idx;
    try { idx = await loadAirports(); } catch (e) { fail(e); return; }
    const cur = f || { day: new Date().toISOString().slice(0, 10), people: [], reason: 'leisure', seatClass: 'economy' };
    const from = airportField('From', cur.from, idx);
    const to = airportField('To', cur.to, idx);
    const dep = localAt(cur.departs, cur.from && cur.from.tz);
    const arr = localAt(cur.arrives, cur.to && cur.to.tz);
    const inp = (value, attrs = {}) => h('input', { value: value || '', ...attrs });
    const sel = (opts, value, blank = '—') => h('select', null, h('option', { value: '' }, blank), opts.map(([v, l]) => h('option', { value: v, selected: v === value }, l)));
    const day = inp(cur.day, { type: 'date', required: true });
    const depTime = inp(dep.time, { type: 'time' });
    const arrDay = inp(arr.day, { type: 'date' });
    const arrTime = inp(arr.time, { type: 'time' });
    const flightNo = inp(cur.flightNo, { placeholder: 'QF35', maxlength: 10 });
    const known = [...new Set(flights.map((x) => x.airline).filter(Boolean))].sort();
    const airline = inp(cur.airline, { placeholder: 'Qantas', list: 'ch-fl-airlines', maxlength: 80 });
    const aircraft = inp(cur.aircraft, { placeholder: 'Boeing 787-9', list: 'ch-fl-aircraft', maxlength: 80 });
    const reg = inp(cur.reg, { placeholder: 'VH-ZNA', maxlength: 10 });
    const seatClass = sel(CLASSES, cur.seatClass);
    const seat = sel(SEATS, cur.seat);
    const seatNo = inp(cur.seatNo, { placeholder: '42A', maxlength: 5 });
    const reason = sel(REASONS, cur.reason);
    const people = inp((cur.people || []).join(', '), { placeholder: 'Adrian, Sam' });
    const tripSel = h('select', null, h('option', { value: '' }, 'No trip'), trips.map((t) => h('option', { value: t.id, selected: t.id === cur.trip }, `${t.name}${t.start ? ` (${t.start.slice(0, 7)})` : ''}`)));
    const note = h('textarea', { rows: 2, maxlength: 2000 }, cur.note || '');
    const err = h('p', { class: 'ch-err small', hidden: true });
    const content = h('div', { class: 'ch-fl-form' },
      h('datalist', { id: 'ch-fl-airlines' }, known.map((x) => h('option', { value: x }))),
      h('datalist', { id: 'ch-fl-aircraft' }, [...new Set(flights.map((x) => x.aircraft).filter(Boolean))].sort().map((x) => h('option', { value: x }))),
      h('div', { class: 'ch-grid2' }, from.el, to.el),
      h('div', { class: 'ch-grid4' }, h('label', { class: 'field' }, 'Day', day), h('label', { class: 'field' }, 'Departs (local)', depTime), h('label', { class: 'field' }, 'Arrival day', arrDay), h('label', { class: 'field' }, 'Arrives (local)', arrTime)),
      h('div', { class: 'ch-grid3' }, h('label', { class: 'field' }, 'Flight number', flightNo), h('label', { class: 'field' }, 'Airline', airline), h('label', { class: 'field' }, 'Aircraft', aircraft)),
      h('div', { class: 'ch-grid4' }, h('label', { class: 'field' }, 'Class', seatClass), h('label', { class: 'field' }, 'Seat', seat), h('label', { class: 'field' }, 'Seat number', seatNo), h('label', { class: 'field' }, 'Registration', reg)),
      h('div', { class: 'ch-grid3' }, h('label', { class: 'field' }, 'Why', reason), h('label', { class: 'field' }, 'Who flew', people), h('label', { class: 'field' }, 'Trip', tripSel)),
      h('label', { class: 'field' }, 'Note', note), err);
    const buttons = [{ label: 'Cancel', value: null }];
    if (f) buttons.push({ label: 'Delete', value: 'delete', danger: true });
    buttons.push({ label: f ? 'Save' : 'Add', primary: true, value: 'save', check: () => {
      const bad = !from.get() || !to.get() ? 'Pick both airports' : !day.value ? 'Pick the day' : '';
      err.textContent = bad; err.hidden = !bad; return !bad;
    } });
    const res = await dialog(f ? 'Edit flight' : 'Add a flight', content, buttons, { wide: true });
    if (!res) return;
    try {
      if (res === 'delete') {
        if (!(await confirm('Delete this flight?', `${airportCode(f.from)} to ${airportCode(f.to)} on ${dayName(f.day)}.`, { ok: 'Delete', danger: true }))) return;
        await api('DELETE', `/api/v1/flights/${f.id}`);
        flights = flights.filter((x) => x.id !== f.id);
      } else {
        const a = from.get(); const b = to.get();
        const departs = zonedIso(day.value, depTime.value, a.tz);
        const arrives = zonedIso(arrDay.value || day.value, arrTime.value, b.tz);
        const data = {
          household: state.household, day: day.value, from: a, to: b, departs, arrives,
          flightNo: flightNo.value, airline: airline.value, aircraft: aircraft.value, reg: reg.value,
          seatClass: seatClass.value || null, seat: seat.value || null, seatNo: seatNo.value, reason: reason.value || null,
          people: people.value.split(',').map((x) => x.trim()).filter(Boolean), trip: tripSel.value || null, note: note.value,
          ...(f && (f.departs !== departs || f.arrives !== arrives) ? { minutes: null } : {}),
        };
        if (!departs || !arrives) delete data.minutes;
        const out = f ? await api('PUT', `/api/v1/flights/${f.id}`, data) : await api('POST', '/api/v1/flights', data);
        flights = f ? flights.map((x) => (x.id === f.id ? out.flight : x)) : [out.flight, ...flights];
        flights.sort((x, y) => y.day.localeCompare(x.day) || String(y.departs || '').localeCompare(String(x.departs || '')));
      }
      kvSet(key, flights);
      draw();
    } catch (e) { fail(e); }
  }

  // ----- Import -----
  async function importFile() {
    const file = await pickFile('.json,application/json');
    if (!file) return;
    let idx; let parsed;
    try {
      idx = await loadAirports();
      parsed = parseAirTrail(await file.text(), (c) => idx.byCode.get(c) || null);
    } catch (e) { fail(e); return; }
    if (!parsed.flights.length) { toast(`No flights could be read${parsed.unknown.length ? ` (unknown airports: ${parsed.unknown.slice(0, 5).join(', ')})` : ''}.`); return; }
    const yrs = parsed.flights.map((x) => x.day.slice(0, 4)).sort();
    const ok = await dialog('Import from AirTrail', h('div', null,
      h('p', null, `${parsed.flights.length} flight${parsed.flights.length === 1 ? '' : 's'} from ${yrs[0]}${yrs[0] !== yrs[yrs.length - 1] ? ` to ${yrs[yrs.length - 1]}` : ''}.`),
      parsed.people.length ? h('p', { class: 'muted small' }, `People on them: ${parsed.people.join(', ')}.`) : null,
      parsed.skipped ? h('p', { class: 'muted small' }, `${parsed.skipped} can't be read and will be left out${parsed.unknown.length ? ` (airports Satchel doesn't know: ${parsed.unknown.slice(0, 8).join(', ')})` : ''}.`) : null,
      h('p', { class: 'muted small' }, 'Flights already in your log are skipped, so importing the same file twice is safe.')),
    [{ label: 'Cancel', value: null }, { label: 'Import', primary: true, value: true }]);
    if (!ok) return;
    try {
      let added = 0; let skipped = 0;
      for (let i = 0; i < parsed.flights.length; i += 500) {
        const r = await api('POST', '/api/v1/flights/import', { household: state.household, source: 'airtrail', flights: parsed.flights.slice(i, i + 500) });
        added += r.added; skipped += r.skipped;
      }
      toast(`Imported ${added} flight${added === 1 ? '' : 's'}${skipped ? `, ${skipped} already there` : ''}.`);
      flights = (await api('GET', `/api/v1/flights?household=${state.household}`)).flights;
      kvSet(key, flights);
      draw();
    } catch (e) { fail(e); }
  }
}

let prefsGlobe = false;
kvGet('flights:globe').then((v) => { prefsGlobe = !!v; }).catch(() => null);

let lib = null;
async function loadLib() {
  if (lib) return lib;
  if (!document.querySelector(`link[href="${LIB}maplibre-gl.css"]`)) document.head.append(h('link', { rel: 'stylesheet', href: `${LIB}maplibre-gl.css` }));
  lib = await import(`${LIB}maplibre-gl.js`);
  return lib;
}

// An airport box: type a code, city or name, pick from the matches.
function airportField(label, value, idx) {
  let chosen = value || null;
  const input = h('input', { class: 'ch-input', placeholder: 'MEL, Melbourne, Heathrow', autocomplete: 'off', value: chosen ? airportLabel(chosen) : '' });
  const list = h('div', { class: 'ch-fl-matches' });
  const pickA = (a) => { chosen = a; input.value = airportLabel(a); list.replaceChildren(); };
  input.addEventListener('input', () => {
    chosen = null;
    const hits = searchAirports(idx, input.value);
    list.replaceChildren(...hits.map((a) => h('button', { type: 'button', class: 'ch-fl-match', onclick: () => pickA(a) }, h('b', null, airportCode(a)), ` ${flag(a.country)} ${a.city ? `${a.city} · ` : ''}${a.name}`)));
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); const first = list.querySelector('button'); if (first) first.click(); }
  });
  input.addEventListener('blur', () => setTimeout(() => {
    if (!chosen) { const hit = searchAirports(idx, input.value, 1)[0]; if (hit && input.value.trim().length >= 3 && airportCode(hit) === input.value.trim().toUpperCase()) pickA(hit); }
    list.replaceChildren();
  }, 200));
  return { el: h('div', { class: 'field ch-fl-ap' }, label, input, list), get: () => chosen };
}
