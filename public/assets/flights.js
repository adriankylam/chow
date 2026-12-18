// Flights: a log of every flight (map, list, details, add / edit), with statistics, visited
// countries and settings (import / export, sharing, calendar feed, custom fields, tools) on
// their own tabs (flightstats.js, flightcountries.js, flightsettings.js).
// Airports come from /assets/airports.v1.json (loaded on these pages only); the map uses the
// same MapLibre copy and OpenFreeMap tiles as Maps.
import { h, icon, api, toast, fail, dialog, confirm, pickFile } from './ui.js';
import { kvGet, kvSet } from './store.js';
import { page, state, canIn, go, prefs } from './app.js';
import { flag } from './countries.js';
import { loadAirports, searchAirports, airportLabel } from './airports.js';
import {
  CLASSES, SEATS, REASONS, label, airportCode, kmOf, fmtDist, estMinutes, fmtHours, fmtTime, fmtDay, zonedIso, localAt, seatOf,
  delayMinutes, flightStats, makeMap, fitPoints, routeLayers, trackLine, EARTH_KM,
} from './flightcommon.js';
import { parseTrackFile, pickLeg, trackSummary, detectTimes } from './flighttrack.js';

export const TABS = [['', 'Flights', 'plane'], ['stats', 'Statistics', 'grid'], ['countries', 'Countries', 'globe'], ['settings', 'Import, share and more', 'gear']];

// Data shared by the Flights tabs (one load per visit).
export const fl = { household: null, flights: [], fields: [], lookup: {}, trips: [], view: { scope: 'all', year: 'all', person: '', q: '', pick: null } };
export const unitPrefs = () => { const p = prefs(); return { unit: p.distance || 'km', times: p.flightTimes || 'airport', clock: p.clock || 'auto' }; };

export async function loadFlights(force) {
  if (!force && fl.household === state.household && fl.flights.length) return fl;
  const key = `flights:${state.household}`;
  try {
    const r = await api('GET', `/api/v1/flights?household=${state.household}`);
    Object.assign(fl, { household: state.household, flights: r.flights, fields: r.fields || [], lookup: r.lookup || {} });
    kvSet(key, { flights: r.flights, fields: r.fields });
  } catch (e) {
    const c = await kvGet(key);
    if (!c) throw e;
    Object.assign(fl, { household: state.household, flights: c.flights || [], fields: c.fields || [] });
  }
  api('GET', `/api/v1/trips?household=${state.household}`).then((r) => { fl.trips = r.trips || []; }).catch(() => null);
  return fl;
}
export function sortFlights() { fl.flights.sort((x, y) => y.day.localeCompare(x.day) || String(y.departs || y.depSched || '').localeCompare(String(x.departs || x.depSched || ''))); }
export const people = () => [...new Set(fl.flights.flatMap((f) => f.people || []))].sort();

// Flights after the All / Upcoming / Past, year, person and search filters.
export function filtered(list = fl.flights, v = fl.view) {
  const now = new Date().toISOString().slice(0, 10);
  const q = v.q.trim().toLowerCase();
  return list.filter((f) => {
    if (v.scope === 'past' && f.day > now) return false;
    if (v.scope === 'upcoming' && f.day <= now) return false;
    if (v.year !== 'all' && f.day.slice(0, 4) !== v.year) return false;
    if (v.person && !(f.people || []).includes(v.person)) return false;
    if (q && ![airportCode(f.from), airportCode(f.to), f.from && f.from.city, f.to && f.to.city, f.airline, f.flightNo, f.aircraft, f.reg, f.note].some((x) => x && String(x).toLowerCase().includes(q))) return false;
    return true;
  });
}

// The tab strip shared by the Flights pages.
export function frame(main, tab, ...content) {
  const cook = canIn(state.household, 'cook');
  main.replaceChildren(...page('Flights', h('div', { class: 'ch-page ch-flights' },
    h('div', { class: 'ch-head' }, h('h1', null, 'Flights'), h('span', { class: 'ch-grow' }),
      cook ? h('button', { type: 'button', class: 'btn primary', onclick: () => editFlight(null) }, icon('plus'), 'Add flight') : null),
    h('nav', { class: 'ch-tabs ch-fl-tabs' }, TABS.map(([id, text, ic]) => h('a', { href: `#/flights${id ? `/${id}` : ''}`, class: tab === id ? 'on' : '' }, icon(ic), h('span', null, text)))),
    ...content)));
}
export function filterBar(onChange, { search = true } = {}) {
  const v = fl.view;
  const years = [...new Set(fl.flights.map((f) => f.day.slice(0, 4)))].sort().reverse();
  const ppl = people();
  const seg = h('div', { class: 'ch-seg' }, [['all', 'All'], ['upcoming', 'Upcoming'], ['past', 'Past']].map(([k, t]) => h('button', { type: 'button', class: v.scope === k ? 'on' : '', onclick: () => { v.scope = k; onChange(); } }, t)));
  return h('div', { class: 'ch-fl-filters' }, seg,
    years.length > 1 ? h('select', { class: 'ch-yr', 'aria-label': 'Year', onchange: (e) => { v.year = e.target.value; onChange(); } }, h('option', { value: 'all' }, 'All years'), years.map((y) => h('option', { value: y, selected: y === v.year }, y))) : null,
    ppl.length > 1 ? h('select', { class: 'ch-yr', 'aria-label': 'Who', onchange: (e) => { v.person = e.target.value; onChange(); } }, h('option', { value: '' }, 'Everyone'), ppl.map((p) => h('option', { value: p, selected: p === v.person }, p))) : null,
    search ? h('input', { class: 'ch-input ch-fl-search', type: 'search', placeholder: 'Search flights', value: v.q, oninput: (e) => { v.q = e.target.value; clearTimeout(filterBar.t); filterBar.t = setTimeout(onChange, 250); } }) : null);
}

// ---------- The log: map + list ----------

let mapState = null;
let onFlightsChanged = () => null;
const mapPrefs = { globe: false, tracks: true };
kvGet('flights:map').then((v) => { if (v) Object.assign(mapPrefs, v); }).catch(() => null);

export async function renderFlights(main, { tab = '', id = null } = {}) {
  if (tab === 'stats') return (await import('./flightstats.js')).renderFlightStats(main);
  if (tab === 'countries') return (await import('./flightcountries.js')).renderCountries(main);
  if (tab === 'settings') return (await import('./flightsettings.js')).renderFlightSettings(main);
  const body = h('div');
  frame(main, '', body);
  try { await loadFlights(true); } catch (e) { body.replaceChildren(h('p', { class: 'muted' }, e.message)); return; }
  const want = id || new URLSearchParams(location.hash.split('?')[1] || '').get('f');
  onFlightsChanged = () => draw();
  draw();
  if (want) { const f = fl.flights.find((x) => x.id === want); if (f) details(f); }

  function draw() {
    const cook = canIn(state.household, 'cook');
    const u = unitPrefs();
    if (!fl.flights.length) {
      body.replaceChildren(h('div', { class: 'ch-empty' }, h('p', null, 'No flights logged yet.'),
        h('p', { class: 'muted small' }, 'Add the flights you take to see them on a map, with distance, time in the air, airports and countries. Coming from AirTrail, Flightradar24, Flighty, App in the Air or another app? Import its export file.'),
        cook ? h('div', { class: 'ch-row', style: { justifyContent: 'center' } }, h('a', { class: 'btn', href: '#/flights/settings' }, icon('upload'), 'Import flights'), h('button', { type: 'button', class: 'btn primary', onclick: () => editFlight(null) }, icon('plus'), 'Add flight')) : null));
      return;
    }
    const list = filtered();
    const pick = fl.view.pick;
    const picked = pick ? list.filter((f) => (pick.ids ? pick.ids.includes(f.id) : [airportCode(f.from), airportCode(f.to)].includes(pick.airport))) : list;
    const s = flightStats(list);
    const tile = (n, text, sub) => h('div', { class: 'ch-fl-tile' }, h('b', null, n), h('span', null, text), sub ? h('span', { class: 'muted small' }, sub) : null);
    const mapEl = h('div', { class: 'ch-fl-map' });
    const now = new Date().toISOString().slice(0, 10);
    const upcoming = picked.filter((f) => f.day > now).sort((a, b) => a.day.localeCompare(b.day));
    const past = picked.filter((f) => f.day <= now);
    const byYear = new Map();
    for (const f of past) { const y = f.day.slice(0, 4); if (!byYear.has(y)) byYear.set(y, []); byYear.get(y).push(f); }
    const hasTracks = list.some((f) => f.hasTrack);
    body.replaceChildren(
      filterBar(draw),
      h('div', { class: 'ch-fl-tiles' },
        tile(String(s.flights), s.flights === 1 ? 'flight' : 'flights', upcoming.length && !pick ? `${upcoming.length} coming up` : null),
        tile(fmtDist(s.km, u.unit), 'flown', s.km >= EARTH_KM / 10 ? `${(s.km / EARTH_KM).toFixed(1)}× around the Earth` : null),
        tile(`${Math.round(s.mins / 60).toLocaleString('en-AU')} h`, 'in the air', s.mins >= 2880 ? `${(s.mins / 1440).toFixed(1)} days` : null),
        tile(String(s.airports.size), 'airports', `${s.countries.size} ${s.countries.size === 1 ? 'country' : 'countries'} ${[...s.countries].slice(0, 8).map(flag).join(' ')}`)),
      h('div', { class: 'ch-card ch-fl-mapcard' }, mapEl,
        h('div', { class: 'ch-fl-maptools' },
          h('button', { type: 'button', class: 'ch-map-btn', title: 'Globe or flat map', onclick: toggleGlobe }, icon('globe'), h('span', null, 'Globe')),
          hasTracks ? h('button', { type: 'button', class: 'ch-map-btn', title: 'Flight tracks or straight routes', onclick: toggleTracks }, icon('route'), h('span', null, mapPrefs.tracks ? 'Tracks' : 'Routes')) : null)),
      pick ? h('div', { class: 'ch-row' }, h('span', { class: 'ch-chip' }, `Showing ${pick.route || pick.airport || 'one flight'} (${picked.length})`, h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Show all', onclick: () => { fl.view.pick = null; draw(); } }, icon('x')))) : null,
      upcoming.length ? h('section', null, h('h3', { class: 'ch-pass-head' }, 'Coming up'), h('div', { class: 'ch-fl-list' }, upcoming.map(row))) : null,
      [...byYear.entries()].map(([y, fs]) => h('section', null, h('h3', { class: 'ch-pass-head' }, y, h('span', { class: 'muted small' }, ` · ${fs.length} flight${fs.length === 1 ? '' : 's'} · ${fmtDist(fs.reduce((n, f) => n + (kmOf(f) || 0), 0), u.unit)}`)), h('div', { class: 'ch-fl-list' }, fs.map(row)))),
      !picked.length ? h('p', { class: 'muted' }, 'No flights match.') : null);
    drawMap(mapEl, list).catch((e) => mapEl.replaceChildren(h('p', { class: 'muted ch-map-err' }, `The map couldn't load: ${e.message}`)));
  }

  function row(f) {
    const u = unitPrefs();
    const dep = f.departs || f.depSched;
    const mins = estMinutes(f);
    const me = seatOf(f, fl.view.person);
    const late = delayMinutes(f);
    return h('button', { type: 'button', class: 'ch-fl-row', onclick: () => details(f) },
      h('span', { class: 'ch-fl-date' }, h('b', null, f.precision === 'day' ? fmtDay(f.day, 'day', { day: 'numeric', month: 'short' }) : fmtDay(f.day, f.precision)), dep ? h('span', { class: 'muted small' }, fmtTime(dep, f.from && f.from.tz, u)) : null),
      h('span', { class: 'ch-fl-route' },
        h('b', null, `${airportCode(f.from)} `, icon('plane'), ` ${airportCode(f.to)}`),
        h('span', { class: 'muted small' }, `${(f.from && (f.from.city || f.from.name)) || ''} to ${(f.to && (f.to.city || f.to.name)) || ''}`)),
      h('span', { class: 'ch-fl-meta' }, h('span', null, [f.flightNo, f.airline].filter(Boolean).join(' · ')), h('span', { class: 'muted small' }, [kmOf(f) ? fmtDist(kmOf(f), u.unit) : '', mins ? `${f.minutes ? '' : '~'}${fmtHours(mins)}` : '', (f.people || []).join(', ')].filter(Boolean).join(' · '))),
      h('span', { class: 'ch-fl-badges' },
        late != null && late > 15 ? h('span', { class: 'ch-badge warn' }, `${late} min late`) : null,
        f.hasTrack ? h('span', { class: 'ch-badge', title: 'Has a flight track' }, icon('route')) : null,
        me.seatClass && me.seatClass !== 'economy' ? h('span', { class: 'ch-badge' }, label(CLASSES, me.seatClass)) : null));
  }

  async function drawMap(el, list) {
    if (mapState) { try { mapState.m.remove(); } catch { /* gone */ } mapState = null; }
    const { m, dark } = await makeMap(el, { globe: mapPrefs.globe });
    mapState = { m };
    const tracks = {};
    if (mapPrefs.tracks) {
      const withTrack = list.filter((x) => x.hasTrack).slice(0, 60);
      const got = await Promise.all(withTrack.map((f) => trackFor(f.id)));
      withTrack.forEach((f, i) => { if (got[i]) tracks[f.id] = trackLine(got[i].points, 2000); });
    }
    const colour = getComputedStyle(document.documentElement).getPropertyValue('--sec-trips').trim() || '#0e7490';
    const coords = routeLayers(m, list, { colour, dark, tracks, onPick: (p) => { fl.view.pick = p; draw(); } });
    if (m.loaded()) fitPoints(m, coords); else m.once('load', () => fitPoints(m, coords));
  }
  function toggleGlobe() {
    mapPrefs.globe = !mapPrefs.globe; kvSet('flights:map', mapPrefs);
    if (mapState) mapState.m.setProjection({ type: mapPrefs.globe ? 'globe' : 'mercator' });
  }
  function toggleTracks() { mapPrefs.tracks = !mapPrefs.tracks; kvSet('flights:map', mapPrefs); draw(); }
}

const trackCache = new Map();
async function trackFor(id) {
  if (trackCache.has(id)) return trackCache.get(id);
  const t = await api('GET', `/api/v1/flights/${id}/track`).catch(() => null);
  trackCache.set(id, t);
  return t;
}

// ---------- Details ----------

export async function details(f) {
  const u = unitPrefs();
  const cook = canIn(state.household, 'cook');
  const tz = (a) => a && a.tz;
  const t = (isoStr, a) => {
    if (!isoStr) return '';
    const d = localAt(isoStr, tz(a), u.times).day;
    return `${fmtTime(isoStr, tz(a), u)}${d !== f.day ? ` (${fmtDay(d, 'day', { day: 'numeric', month: 'short' })})` : ''}`;
  };
  const late = delayMinutes(f);
  const kmLine = f.manualKm ? `${fmtDist(f.manualKm, u.unit)} (entered)` : f.trackKm ? `${fmtDist(f.trackKm, u.unit)} flown` : f.distanceKm ? fmtDist(f.distanceKm, u.unit) : '';
  const mins = estMinutes(f);
  const timetable = [
    ['Gate departure', f.depSched, f.departs, f.from], ['Takeoff', f.takeoffSched, f.takeoffActual, f.from],
    ['Landing', f.landingSched, f.landingActual, f.to], ['Gate arrival', f.arrSched, f.arrives, f.to],
  ].filter((r) => r[1] || r[2]);
  const taxiOut = f.departs && f.takeoffActual ? Math.round((Date.parse(f.takeoffActual) - Date.parse(f.departs)) / 60000) : null;
  const taxiIn = f.landingActual && f.arrives ? Math.round((Date.parse(f.arrives) - Date.parse(f.landingActual)) / 60000) : null;
  const photo = h('div', { class: 'ch-fl-photo' });
  const weather = h('div', { class: 'ch-fl-weather' });
  const showCustom = (vals, scope) => fl.fields.filter((d) => d.scope === scope && vals[d.key] !== undefined && vals[d.key] !== '').map((d) => h('div', null, h('span', { class: 'muted small' }, d.label), h('span', null, Array.isArray(vals[d.key]) ? vals[d.key].join(', ') : typeof vals[d.key] === 'boolean' ? (vals[d.key] ? 'Yes' : 'No') : String(vals[d.key]))));
  const trip = f.trip && fl.trips.find((x) => x.id === f.trip);
  const kv = (k, v) => (v ? h('div', null, h('span', { class: 'muted small' }, k), h('span', null, v)) : null);
  const end = (a, when, term, gate, right) => h('div', { class: right ? 'ch-fl-dright' : null },
    h('b', { class: 'ch-fl-big' }, airportCode(a)), h('div', { class: 'muted small' }, `${flag(a && a.country)} ${a ? a.name : ''}`), h('div', null, when),
    term || gate ? h('div', { class: 'muted small' }, [term ? `Terminal ${term}` : '', gate ? `Gate ${gate}` : ''].filter(Boolean).join(' · ')) : null);
  const content = h('div', { class: 'ch-fl-details' },
    h('div', { class: 'ch-fl-dhead' },
      end(f.from, t(f.departs || f.depSched, f.from), f.depTerminal, f.depGate),
      h('div', { class: 'ch-fl-dmid' }, icon('plane'), h('span', { class: 'muted small' }, mins ? `${f.minutes ? '' : '~'}${fmtHours(mins)}` : ''), h('span', { class: 'muted small' }, kmLine)),
      end(f.to, t(f.arrives || f.arrSched, f.to), f.arrTerminal, f.arrGate, true)),
    late != null ? h('p', { class: late > 15 ? 'ch-err small' : 'muted small' }, late > 15 ? `Arrived ${late} min late` : late < 0 ? `Arrived ${-late} min early` : 'On time') : null,
    h('div', { class: 'ch-fl-kv' },
      kv('Date', fmtDay(f.day, f.precision, { weekday: 'short', day: 'numeric', month: 'long', year: 'numeric' })),
      kv('Flight', [f.flightNo, f.airline].filter(Boolean).join(' · ')),
      kv('Aircraft', [f.aircraft, f.reg].filter(Boolean).join(' · ')),
      kv('Booking', f.pnr), kv('Trip', trip ? trip.name : ''),
      ...showCustom(f.custom || {}, 'flight')),
    timetable.length ? h('table', { class: 'ch-fl-tt' }, h('tr', null, h('th', null, ''), h('th', null, 'Scheduled'), h('th', null, 'Actual')),
      timetable.map(([k, a, b, ap]) => h('tr', null, h('td', null, k), h('td', null, t(a, ap)), h('td', null, t(b, ap)))),
      taxiOut != null || taxiIn != null ? h('tr', null, h('td', { colspan: 3, class: 'muted small' }, [taxiOut != null ? `Taxi out ${taxiOut} min` : '', taxiIn != null ? `taxi in ${taxiIn} min` : ''].filter(Boolean).join(', '))) : null) : null,
    (f.passengers || []).length ? h('div', null, h('h3', null, 'Passengers'), h('div', { class: 'ch-fl-pax' }, f.passengers.map((p) => h('div', { class: 'ch-card' },
      h('b', null, p.name || 'Passenger'), h('div', { class: 'muted small' }, [p.seatNo ? `Seat ${p.seatNo}` : '', label(SEATS, p.seat), label(CLASSES, p.seatClass), label(REASONS, p.reason)].filter(Boolean).join(' · ')),
      h('div', { class: 'ch-fl-kv' }, showCustom(p.custom || {}, 'passenger')))))) : null,
    f.note ? h('p', { class: 'ch-fl-note' }, f.note) : null,
    photo, weather);
  if (f.reg) {
    api('GET', `/api/v1/flights/aircraft/${encodeURIComponent(f.reg)}`).then((r) => {
      if (r.photo) photo.replaceChildren(h('a', { href: r.photo.link, target: '_blank', rel: 'noopener' }, h('img', { src: r.photo.src, alt: `${f.reg} on Planespotters.net`, loading: 'lazy' })), h('p', { class: 'muted small' }, `Photo © ${r.photo.photographer} · Planespotters.net`));
    }).catch(() => photo.replaceChildren(h('p', { class: 'muted small' }, 'The aircraft photo didn\'t load. Open the flight again to retry.')));
  }
  weather.append(h('button', { type: 'button', class: 'btn small', onclick: () => showWeather(weather, f) }, icon('sun'), 'Airport weather now'));
  const buttons = [{ label: 'Close', value: null }];
  if (cook) buttons.unshift({ label: 'Delete', value: 'delete', danger: true }, { label: 'Track', value: 'track' });
  if (cook) buttons.push({ label: 'Edit', value: 'edit', primary: true });
  const res = await dialog(null, content, buttons, { wide: true });
  if (res === 'edit') editFlight(f);
  else if (res === 'track') editTrack(f);
  else if (res === 'delete') {
    if (!(await confirm('Delete this flight?', `${airportCode(f.from)} to ${airportCode(f.to)} on ${fmtDay(f.day, f.precision)}.`, { ok: 'Delete', danger: true }))) return;
    try { await api('DELETE', `/api/v1/flights/${f.id}`); fl.flights = fl.flights.filter((x) => x.id !== f.id); onFlightsChanged(); } catch (e) { fail(e); }
  }
}

async function showWeather(box, f) {
  const u = unitPrefs();
  box.replaceChildren(h('p', { class: 'muted small' }, 'Asking aviationweather.gov…'));
  const one = async (a) => {
    if (!a || !a.icao) return h('p', { class: 'muted small' }, `${airportCode(a)}: no ICAO code, so no weather.`);
    try {
      const { metar } = await api('GET', `/api/v1/flights/weather/${a.icao}`);
      if (!metar) return h('p', { class: 'muted small' }, `${airportCode(a)}: no report.`);
      const temp = metar.temp == null ? '' : u.unit === 'mi' ? `${Math.round((metar.temp * 9) / 5 + 32)}°F` : `${Math.round(metar.temp)}°C`;
      const wind = metar.windKt == null ? '' : `wind ${metar.windDir ?? ''}${typeof metar.windDir === 'number' ? '°' : ''} ${metar.windKt} kt${metar.gustKt ? ` gusting ${metar.gustKt}` : ''}`;
      return h('div', { class: 'ch-card' }, h('b', null, `${airportCode(a)} `, metar.category ? h('span', { class: 'ch-badge' }, metar.category) : null), h('div', null, [temp, wind, metar.wx].filter(Boolean).join(' · ')), h('code', { class: 'small' }, metar.raw));
    } catch (e) { return h('p', { class: 'muted small' }, `${airportCode(a)}: ${e.message}`); }
  };
  box.replaceChildren(h('h3', null, 'Weather now'), ...(await Promise.all([one(f.from), one(f.to)])));
}

// ---------- Add / edit ----------

export async function editFlight(f) {
  let idx;
  try { idx = await loadAirports(); } catch (e) { fail(e); return; }
  if (fl.household !== state.household) await loadFlights().catch(() => null);
  const u = unitPrefs();
  const cur = f ? JSON.parse(JSON.stringify(f)) : { day: new Date().toISOString().slice(0, 10), precision: 'day', passengers: [{ name: (state.me && state.me.user && state.me.user.name) || '', seatClass: 'economy', reason: 'leisure' }], custom: {} };
  const inp = (value, attrs = {}) => h('input', { value: value ?? '', ...attrs });
  const sel = (opts, value, blank = '—') => h('select', null, blank != null ? h('option', { value: '' }, blank) : null, opts.map(([v, l]) => h('option', { value: v, selected: v === value }, l)));
  const from = airportField('From', cur.from, idx);
  const to = airportField('To', cur.to, idx);
  const swap = h('button', { type: 'button', class: 'icon-btn ch-fl-swap', title: 'Swap airports', onclick: () => { const a = from.get(); from.set(to.get()); to.set(a); } }, '⇄');
  const manualKm = inp(cur.manualKm, { type: 'number', min: 1, max: 25000, placeholder: 'Great-circle' });
  // Date: full, month or year.
  const precision = sel([['day', 'Full date'], ['month', 'Month only'], ['year', 'Year only']], cur.precision, null);
  const day = inp(cur.day, { type: 'date' });
  const month = inp(cur.day.slice(0, 7), { type: 'month' });
  const year = inp(cur.day.slice(0, 4), { type: 'number', min: 1900, max: 2100 });
  const dayBox = h('div', { class: 'ch-fl-daybox' });
  const showDate = () => dayBox.replaceChildren(precision.value === 'year' ? h('label', { class: 'field' }, 'Year', year) : precision.value === 'month' ? h('label', { class: 'field' }, 'Month', month) : h('label', { class: 'field' }, 'Day', day));
  showDate();
  // Times are typed in each airport's local time (or UTC / device time, from settings).
  const at = (isoStr, a) => localAt(isoStr, a && a.tz, u.times);
  const toIso = (d, tm, a) => (d && tm ? (u.times === 'utc' ? new Date(`${d}T${tm}:00Z`).toISOString() : u.times === 'device' ? new Date(`${d}T${tm}:00`).toISOString() : zonedIso(d, tm, a && a.tz)) : null);
  const pair = (isoStr, a) => { const x = at(isoStr, a); return { d: inp(x.day === cur.day ? '' : x.day, { type: 'date' }), t: inp(x.time, { type: 'time' }) }; };
  const T = {
    dep: pair(cur.departs, cur.from), arr: pair(cur.arrives, cur.to), depSched: pair(cur.depSched, cur.from), arrSched: pair(cur.arrSched, cur.to),
    takeoffSched: pair(cur.takeoffSched, cur.from), takeoffActual: pair(cur.takeoffActual, cur.from), landingSched: pair(cur.landingSched, cur.to), landingActual: pair(cur.landingActual, cur.to),
  };
  const detailed = h('details', { class: 'ch-fl-more', open: !!(cur.depSched || cur.arrSched || cur.takeoffActual || cur.landingActual || cur.takeoffSched || cur.landingSched) },
    h('summary', null, 'Detailed timetable (scheduled and actual, takeoff and landing)'),
    h('table', { class: 'ch-fl-tt edit' }, h('tr', null, h('th', null, ''), h('th', null, 'Scheduled'), h('th', null, 'Actual')),
      [['Gate departure', T.depSched, T.dep], ['Takeoff', T.takeoffSched, T.takeoffActual], ['Landing', T.landingSched, T.landingActual], ['Gate arrival', T.arrSched, T.arr]].map(([k, a, b]) => h('tr', null, h('td', null, k), h('td', null, a.t, a.d), h('td', null, b.t, b.d)))),
    h('p', { class: 'muted small' }, 'The simple departure and arrival are the actual gate times (or as booked). Leave a day empty when it is the flight\'s day; an arrival earlier than the departure is taken as the next day.'));
  const zoneNote = u.times === 'airport' ? 'local time' : u.times === 'utc' ? 'UTC' : 'your time';
  const timesBox = h('div', null,
    h('div', { class: 'ch-grid3' }, h('label', { class: 'field' }, `Departs (${zoneNote})`, T.dep.t), h('label', { class: 'field' }, `Arrives (${zoneNote})`, T.arr.t), h('label', { class: 'field' }, 'Arrival day, if not the same', T.arr.d)),
    detailed);
  timesBox.hidden = cur.precision !== 'day';
  precision.addEventListener('change', () => { showDate(); timesBox.hidden = precision.value !== 'day'; });
  const flightNo = inp(cur.flightNo, { placeholder: 'QF35', maxlength: 10 });
  const lookupBtn = h('button', { type: 'button', class: 'btn', onclick: () => lookup() }, icon('search'), 'Search');
  const airline = inp(cur.airline, { placeholder: 'Qantas', list: 'ch-fl-airlines', maxlength: 80 });
  const airlineCode = inp(cur.airlineCode, { placeholder: 'QF', maxlength: 3 });
  const aircraft = inp(cur.aircraft, { placeholder: 'Boeing 787-9', list: 'ch-fl-aircraft', maxlength: 80 });
  const aircraftCode = inp(cur.aircraftCode, { placeholder: 'B789', maxlength: 4 });
  const reg = inp(cur.reg, { placeholder: 'VH-ZNA', maxlength: 10 });
  const regBtn = h('button', { type: 'button', class: 'btn', title: 'Find the aircraft type from the registration', onclick: () => lookupReg() }, icon('search'));
  const pnr = inp(cur.pnr, { placeholder: 'ABC123', maxlength: 12 });
  const depTerminal = inp(cur.depTerminal, { maxlength: 10 }); const depGate = inp(cur.depGate, { maxlength: 10 });
  const arrTerminal = inp(cur.arrTerminal, { maxlength: 10 }); const arrGate = inp(cur.arrGate, { maxlength: 10 });
  const tripSel = h('select', null, h('option', { value: '' }, 'No trip'), fl.trips.map((t) => h('option', { value: t.id, selected: t.id === cur.trip }, `${t.name}${t.start ? ` (${t.start.slice(0, 7)})` : ''}`)));
  const note = h('textarea', { rows: 2, maxlength: 2000 }, cur.note || '');
  const err = h('p', { class: 'ch-err small', hidden: true });
  const warn = h('p', { class: 'muted small', hidden: true });

  // Passengers
  const paxBox = h('div', { class: 'ch-fl-paxedit' });
  const paxRows = [];
  const passengerFields = fl.fields.filter((x) => x.scope === 'passenger');
  const addPax = (p = {}) => {
    const r = {
      name: inp(p.name, { placeholder: 'Name', list: 'ch-fl-people', maxlength: 50 }), seatClass: sel(CLASSES, p.seatClass, 'Class'), seat: sel(SEATS, p.seat, 'Seat'),
      seatNo: inp(p.seatNo, { placeholder: 'Seat no.', maxlength: 6, class: 'ch-fl-seatno' }), reason: sel(REASONS, p.reason, 'Reason'), custom: { ...(p.custom || {}) },
    };
    r.el = h('div', { class: 'ch-fl-paxrow' }, r.name, r.seatClass, r.seat, r.seatNo, r.reason,
      passengerFields.length ? h('button', { type: 'button', class: 'icon-btn', title: 'Passenger fields', onclick: async () => { const v = await customDialog(passengerFields, r.custom, `${r.name.value || 'Passenger'}: more`); if (v) r.custom = v; } }, icon('tag')) : null,
      h('button', { type: 'button', class: 'icon-btn', title: 'Remove', onclick: () => { paxRows.splice(paxRows.indexOf(r), 1); r.el.remove(); } }, icon('x')));
    paxRows.push(r); paxBox.append(r.el);
  };
  (cur.passengers && cur.passengers.length ? cur.passengers : [{}]).forEach(addPax);
  let customVals = { ...(cur.custom || {}) };
  const flightFields = fl.fields.filter((x) => x.scope === 'flight');

  const content = h('div', { class: 'ch-fl-form' },
    h('datalist', { id: 'ch-fl-airlines' }, [...new Set(fl.flights.map((x) => x.airline).filter(Boolean))].sort().map((x) => h('option', { value: x }))),
    h('datalist', { id: 'ch-fl-aircraft' }, [...new Set(fl.flights.map((x) => x.aircraft).filter(Boolean))].sort().map((x) => h('option', { value: x }))),
    h('datalist', { id: 'ch-fl-people' }, people().map((x) => h('option', { value: x }))),
    h('div', { class: 'field' }, `Flight number${fl.lookup.aerodatabox ? ' (search uses the date too)' : ''}`, h('div', { class: 'ch-row ch-nowrap' }, flightNo, lookupBtn)),
    h('div', { class: 'ch-fl-aprow' }, from.el, swap, to.el),
    h('details', { class: 'ch-fl-more', open: !!cur.manualKm }, h('summary', null, 'Set the distance yourself'), h('label', { class: 'field' }, `Distance flown (km)${cur.trackKm ? `. The track says ${cur.trackKm} km` : ''}`, manualKm)),
    h('div', { class: 'ch-grid3' }, h('label', { class: 'field' }, 'Date', precision), dayBox),
    timesBox, warn,
    h('div', { class: 'ch-grid3' }, h('label', { class: 'field' }, 'Airline', airline), h('label', { class: 'field' }, 'Airline code', airlineCode), h('label', { class: 'field' }, 'Booking reference', pnr)),
    h('div', { class: 'ch-grid3' }, h('label', { class: 'field' }, 'Aircraft', aircraft), h('label', { class: 'field' }, 'Type code', aircraftCode), h('div', { class: 'field' }, 'Registration', h('div', { class: 'ch-row ch-nowrap' }, reg, regBtn))),
    h('details', { class: 'ch-fl-more', open: !!(cur.depTerminal || cur.depGate || cur.arrTerminal || cur.arrGate) }, h('summary', null, 'Terminals and gates'),
      h('div', { class: 'ch-grid4' }, h('label', { class: 'field' }, 'Departure terminal', depTerminal), h('label', { class: 'field' }, 'Departure gate', depGate), h('label', { class: 'field' }, 'Arrival terminal', arrTerminal), h('label', { class: 'field' }, 'Arrival gate', arrGate))),
    h('div', { class: 'field' }, 'Passengers', paxBox, h('div', null, h('button', { type: 'button', class: 'btn small', onclick: () => addPax({ seatClass: paxRows[0] ? paxRows[0].seatClass.value : '', reason: paxRows[0] ? paxRows[0].reason.value : '' }) }, icon('plus'), 'Add passenger'))),
    h('div', { class: 'ch-grid2' }, h('label', { class: 'field' }, 'Trip', tripSel), flightFields.length ? h('div', { class: 'field' }, 'Custom fields', h('button', { type: 'button', class: 'btn', onclick: async () => { const v = await customDialog(flightFields, customVals, 'Custom fields'); if (v) customVals = v; } }, icon('tag'), `${flightFields.length} field${flightFields.length === 1 ? '' : 's'}`)) : null),
    h('label', { class: 'field' }, 'Note', note), err);

  const dayValue = () => (precision.value === 'year' ? (year.value ? `${year.value}-01-01` : '') : precision.value === 'month' ? (month.value ? `${month.value}-01` : '') : day.value);
  const iso = (p, a, d) => toIso(p.d.value || d, p.t.value, a);
  // An arrival typed without its day that lands before the departure is the next day.
  const fixArrival = (dep, arr) => { let x = arr; let n = 0; while (dep && x && x <= dep && n++ < 2) x = new Date(Date.parse(x) + 86400e3).toISOString(); return x; };
  function collect() {
    const a = from.get(); const b = to.get(); const d = dayValue();
    const timed = precision.value === 'day';
    const dep = timed ? iso(T.dep, a, d) : null; const depS = timed ? iso(T.depSched, a, d) : null;
    const offS = timed ? iso(T.takeoffSched, a, d) : null; const offA = timed ? iso(T.takeoffActual, a, d) : null;
    return {
      household: state.household, precision: precision.value, day: d, from: a, to: b,
      departs: dep, arrives: timed ? fixArrival(dep, iso(T.arr, b, d)) : null,
      depSched: depS, arrSched: timed ? fixArrival(depS, iso(T.arrSched, b, d)) : null,
      takeoffSched: offS, takeoffActual: offA,
      landingSched: timed ? fixArrival(offS, iso(T.landingSched, b, d)) : null, landingActual: timed ? fixArrival(offA, iso(T.landingActual, b, d)) : null,
      depTerminal: depTerminal.value, depGate: depGate.value, arrTerminal: arrTerminal.value, arrGate: arrGate.value,
      manualKm: manualKm.value ? Number(manualKm.value) : null,
      flightNo: flightNo.value, airline: airline.value, airlineCode: airlineCode.value, aircraft: aircraft.value, aircraftCode: aircraftCode.value, reg: reg.value, pnr: pnr.value,
      passengers: paxRows.map((r) => ({ name: r.name.value.trim(), seatClass: r.seatClass.value || null, seat: r.seat.value || null, seatNo: r.seatNo.value, reason: r.reason.value || null, custom: r.custom })),
      trip: tripSel.value || null, note: note.value, custom: customVals,
    };
  }
  const check = () => {
    const v = collect();
    let bad = !v.from || !v.to ? 'Pick both airports' : !v.day ? 'Pick the date' : '';
    if (!bad && v.departs && v.arrives && v.arrives <= v.departs) bad = 'The arrival must be after the departure';
    for (const fd of flightFields) if (fd.required && (customVals[fd.key] == null || customVals[fd.key] === '')) bad = bad || `Fill in ${fd.label} (Custom fields)`;
    for (const r of paxRows) for (const fd of passengerFields) if (fd.required && (r.custom[fd.key] == null || r.custom[fd.key] === '')) bad = bad || `Fill in ${fd.label} for ${r.name.value || 'each passenger'}`;
    const long = v.departs && v.arrives && Date.parse(v.arrives) - Date.parse(v.departs) > 24 * 3600e3;
    if (long && warn.hidden) { warn.textContent = 'This flight takes more than 24 hours. Check the times and days, then save again.'; warn.hidden = false; return false; }
    err.textContent = bad; err.hidden = !bad; return !bad;
  };

  async function lookup() {
    if (!flightNo.value.trim()) { toast('Type the flight number first'); return; }
    lookupBtn.disabled = true;
    try {
      const r = await api('GET', `/api/v1/flights/lookup?no=${encodeURIComponent(flightNo.value.trim())}&day=${encodeURIComponent(dayValue())}`);
      if (!r.matches.length) { toast(`${r.source} doesn't know this flight number.`); return; }
      let m = r.matches[0];
      if (r.matches.length > 1) {
        let chosen = 0;
        const ok = await dialog('Select your flight', h('div', { class: 'ch-choices' }, r.matches.map((x, i) => h('label', { class: 'ch-choice' }, h('input', { type: 'radio', name: 'fm', checked: i === 0, onchange: () => { chosen = i; } }), h('span', null, `${airportCode(x.from)} → ${airportCode(x.to)}`, x.depSched ? ` · ${fmtTime(x.depSched, x.from && x.from.tz, u)}` : '')))), [{ label: 'Cancel', value: null }, { label: 'Use', primary: true, value: true }]);
        if (!ok) return;
        m = r.matches[chosen];
      }
      const findAp = (a) => (a ? idx.byCode.get(a.iata || '') || idx.byCode.get(a.icao || '') || (a.lat != null ? { ...a } : null) : null);
      const fApt = findAp(m.from); const tApt = findAp(m.to);
      const fills = [
        ['From', () => airportLabel(from.get()), fApt, (v) => from.set(v), airportLabel],
        ['To', () => airportLabel(to.get()), tApt, (v) => to.set(v), airportLabel],
        ['Airline', () => airline.value, m.airline, (v) => { airline.value = v; }],
        ['Airline code', () => airlineCode.value, m.airlineCode, (v) => { airlineCode.value = v; }],
        ['Aircraft', () => aircraft.value, m.aircraft, (v) => { aircraft.value = v; }],
        ['Registration', () => reg.value, m.reg, (v) => { reg.value = v; }],
        ['Departure terminal', () => depTerminal.value, m.depTerminal, (v) => { depTerminal.value = v; }],
        ['Departure gate', () => depGate.value, m.depGate, (v) => { depGate.value = v; }],
        ['Arrival terminal', () => arrTerminal.value, m.arrTerminal, (v) => { arrTerminal.value = v; }],
        ['Arrival gate', () => arrGate.value, m.arrGate, (v) => { arrGate.value = v; }],
        ['Departs', () => T.dep.t.value, m.departs || m.depSched ? at(m.departs || m.depSched, fApt).time : null, (v) => { T.dep.t.value = v; }],
        ['Arrives', () => T.arr.t.value, m.arrives || m.arrSched ? at(m.arrives || m.arrSched, tApt).time : null, (v) => { T.arr.t.value = v; }],
        ['Scheduled departure', () => T.depSched.t.value, m.depSched && m.departs ? at(m.depSched, fApt).time : null, (v) => { T.depSched.t.value = v; detailed.open = true; }],
        ['Scheduled arrival', () => T.arrSched.t.value, m.arrSched && m.arrives ? at(m.arrSched, tApt).time : null, (v) => { T.arrSched.t.value = v; detailed.open = true; }],
      ].filter((x) => x[2]);
      const conflicts = [];
      for (const [name, get, val, set, show = (x) => x] of fills) { if (!get()) set(val); else if (get() !== show(val)) conflicts.push({ name, get, val, set, show, use: false }); }
      if (conflicts.length) {
        const ok = await dialog('Resolve data conflicts', h('div', null, h('p', { class: 'muted small' }, 'Tick the fetched values to use instead of what is in the form:'), conflicts.map((c) => h('label', { class: 'ch-switch' }, h('input', { type: 'checkbox', onchange: (e) => { c.use = e.target.checked; } }), h('span', null, h('b', null, c.name), `: ${c.get()} → ${c.show(c.val)}`)))), [{ label: 'Keep current', value: null }, { label: 'Use ticked', primary: true, value: true }]);
        if (ok) for (const c of conflicts) if (c.use) c.set(c.val);
      }
      toast(`Filled in from ${r.source}.`);
    } catch (e) { fail(e); } finally { lookupBtn.disabled = false; }
  }
  async function lookupReg() {
    if (!reg.value.trim()) return;
    try {
      const r = await api('GET', `/api/v1/flights/aircraft/${encodeURIComponent(reg.value.trim())}`);
      if (!r.aircraft) { toast('No aircraft found for that registration.'); return; }
      if (!aircraft.value) aircraft.value = r.aircraft.aircraft || '';
      if (!aircraftCode.value) aircraftCode.value = r.aircraft.aircraftCode || '';
      toast([r.aircraft.aircraft, r.aircraft.owner].filter(Boolean).join(' · '));
    } catch (e) { fail(e); }
  }

  const res = await dialog(f ? 'Edit flight' : 'Add a flight', content, [{ label: 'Cancel', value: null }, { label: f ? 'Save' : 'Add flight', primary: true, value: 'save', check }], { wide: true });
  if (!res) return;
  try {
    const data = collect();
    const out = f ? await api('PUT', `/api/v1/flights/${f.id}`, data) : await api('POST', '/api/v1/flights', data);
    fl.flights = f ? fl.flights.map((x) => (x.id === f.id ? out.flight : x)) : [out.flight, ...fl.flights];
    sortFlights();
    kvSet(`flights:${state.household}`, { flights: fl.flights, fields: fl.fields });
    if (/^#\/flights\/?(\?|$)/.test(location.hash)) onFlightsChanged(); else go('#/flights');
  } catch (e) { fail(e); }
}

// Custom field values in a dialog. -> the new values, or null.
export async function customDialog(defs, vals, title) {
  const inputs = defs.map((d) => {
    const v = vals[d.key] !== undefined ? vals[d.key] : d.def;
    let el;
    if (d.type === 'long') el = h('textarea', { rows: 3 }, v ?? '');
    else if (d.type === 'bool') el = h('input', { type: 'checkbox', checked: !!v });
    else if (d.type === 'select') el = h('select', null, h('option', { value: '' }, '—'), d.options.map((o) => h('option', { value: o, selected: o === v }, o)));
    else if (d.type === 'multi') el = h('select', { multiple: true, size: Math.min(6, d.options.length) }, d.options.map((o) => h('option', { value: o, selected: Array.isArray(v) && v.includes(o) }, o)));
    else el = h('input', { type: d.type === 'number' ? 'number' : d.type === 'date' ? 'date' : 'text', value: v ?? '', placeholder: d.type === 'airport' ? 'Airport code' : d.type === 'airline' ? 'Airline' : d.type === 'aircraft' ? 'Aircraft' : '' });
    return { d, el };
  });
  const read = () => Object.fromEntries(inputs.map(({ d, el }) => [d.key, d.type === 'bool' ? el.checked : d.type === 'multi' ? [...el.selectedOptions].map((o) => o.value) : d.type === 'number' ? (el.value === '' ? null : Number(el.value)) : el.value]));
  const err = h('p', { class: 'ch-err small', hidden: true });
  return dialog(title, h('div', null, inputs.map(({ d, el }) => (d.type === 'bool' ? h('label', { class: 'ch-switch' }, el, h('span', null, d.label)) : h('label', { class: 'field' }, `${d.label}${d.required ? ' *' : ''}`, el))), err),
    [{ label: 'Cancel', value: null }, { label: 'Done', primary: true, value: () => read(), check: () => { const v = read(); const miss = inputs.find(({ d }) => d.required && (v[d.key] == null || v[d.key] === '' || (Array.isArray(v[d.key]) && !v[d.key].length))); err.textContent = miss ? `Fill in ${miss.d.label}` : ''; err.hidden = !miss; return !miss; } }]);
}

// ---------- Tracks ----------

export async function editTrack(f) {
  const summary = h('div');
  const show = (pts, fmt, name) => {
    const s = trackSummary(pts);
    summary.replaceChildren(h('p', null, h('b', null, name || 'Track'), ` · ${fmt || ''} · ${s.points.toLocaleString('en-AU')} points${f.trackKm ? ` · ${f.trackKm} km flown` : ''}`),
      h('p', { class: 'muted small' }, `Has: ${['altitude', 'times', 'speed', 'ground', 'estimated'].filter((k) => s[k]).join(', ') || 'positions only'}`));
  };
  if (f.hasTrack) {
    const t = await api('GET', `/api/v1/flights/${f.id}/track`).catch(() => null);
    if (t) show(t.points, t.format, t.name);
  } else summary.replaceChildren(h('p', { class: 'muted' }, 'No track yet. Without one the map draws a great-circle line between the airports.'));
  const res = await dialog('Flight track', h('div', null, summary, h('p', { class: 'muted small' }, 'Upload the path the aircraft flew: GPX, KML, CSV (latitude and longitude columns) or a readsb / tar1090 trace (.json). Files are read on this device. Takeoff and landing times are filled in when the track has timestamps and the flight has none.')),
    [{ label: 'Close', value: null }, f.hasTrack ? { label: 'Remove track', value: 'remove', danger: true } : null, { label: f.hasTrack ? 'Replace' : 'Upload', value: 'upload', primary: true }].filter(Boolean));
  if (res === 'remove') {
    try { const r = await api('DELETE', `/api/v1/flights/${f.id}/track`); trackCache.delete(f.id); replaceFlight(r.flight); toast('Track removed'); } catch (e) { fail(e); }
    return;
  }
  if (res !== 'upload') return;
  const file = await pickFile('.gpx,.kml,.csv,.json');
  if (!file) return;
  try {
    const parsed = parseTrackFile(file.name, await file.text());
    let leg = pickLeg(parsed.legs, f.from, f.to);
    if (leg < 0) {
      let chosen = 0;
      const ok = await dialog('Pick the flight in this trace', h('div', { class: 'ch-choices' }, parsed.legs.map((l, i) => h('label', { class: 'ch-choice' }, h('input', { type: 'radio', name: 'leg', checked: i === 0, onchange: () => { chosen = i; } }),
        h('span', null, `Leg ${i + 1}: ${l.length} points${l[0][3] ? `, ${new Date(l[0][3] * 1000).toLocaleString('en-AU')}` : ''}`)))), [{ label: 'Cancel', value: null }, { label: 'Use', primary: true, value: true }]);
      if (!ok) return;
      leg = chosen;
    }
    const pts = parsed.legs[leg];
    if (!pts || pts.length < 2) throw new Error('The file has fewer than 2 points');
    const r = await api('PUT', `/api/v1/flights/${f.id}/track`, { points: pts, format: parsed.format, name: file.name });
    let flight = r.flight;
    const times = detectTimes(pts);
    const fill = {};
    if (times.takeoff && !flight.takeoffActual) fill.takeoffActual = new Date(times.takeoff * 1000).toISOString();
    if (times.landing && !flight.landingActual) fill.landingActual = new Date(times.landing * 1000).toISOString();
    if (Object.keys(fill).length) flight = (await api('PUT', `/api/v1/flights/${f.id}`, fill)).flight;
    trackCache.delete(f.id);
    replaceFlight(flight);
    toast(`Track saved: ${flight.trackKm} km flown${Object.keys(fill).length ? ', takeoff and landing times filled in' : ''}.`);
  } catch (e) { fail(e); }
}
function replaceFlight(nf) { fl.flights = fl.flights.map((x) => (x.id === nf.id ? nf : x)); onFlightsChanged(); }

// An airport box: type a code, city or name, pick from the matches.
function airportField(text, value, idx) {
  let chosen = value || null;
  const input = h('input', { class: 'ch-input', placeholder: 'MEL, Melbourne, Heathrow', autocomplete: 'off', value: chosen ? airportLabel(chosen) : '' });
  const list = h('div', { class: 'ch-fl-matches' });
  const set = (a) => { chosen = a || null; input.value = a ? airportLabel(a) : ''; list.replaceChildren(); };
  input.addEventListener('input', () => {
    chosen = null;
    const hits = searchAirports(idx, input.value);
    list.replaceChildren(...hits.map((a) => h('button', { type: 'button', class: 'ch-fl-match', onclick: () => set(a) }, h('b', null, airportCode(a)), ` ${flag(a.country)} ${a.city ? `${a.city} · ` : ''}${a.name}`)));
  });
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); const first = list.querySelector('button'); if (first) first.click(); } });
  input.addEventListener('blur', () => setTimeout(() => {
    if (!chosen) { const hit = searchAirports(idx, input.value, 1)[0]; if (hit && input.value.trim().length >= 3 && airportCode(hit) === input.value.trim().toUpperCase()) set(hit); }
    list.replaceChildren();
  }, 200));
  return { el: h('div', { class: 'field ch-fl-ap' }, text, input, list), get: () => chosen, set };
}
