// Flights someone shared with a public link (/share/flights/#TOKEN). No sign-in: the token is
// the key, and the server only sends the details the owner switched on.
import { h, icon } from './ui.js';
import { flag } from './countries.js';
import { airportCode, fmtDist, fmtHours, fmtDay, fmtTime, estMinutes, kmOf, flightStats, makeMap, fitPoints, routeLayers, trackLine, EARTH_KM, CLASSES, label } from './flightcommon.js';

const main = document.getElementById('main');
const tok = location.hash.slice(1);

async function load() {
  if (!/^[A-Za-z0-9_-]{6,60}$/.test(tok)) { main.replaceChildren(h('h1', null, 'No flights here'), h('p', { class: 'muted' }, 'This link is missing its code.')); return; }
  let d;
  try {
    const res = await fetch(`/api/public/flights/${tok}`, { credentials: 'omit' });
    d = await res.json();
    if (!res.ok) throw new Error(d.error || 'This link has expired');
  } catch (e) { main.replaceChildren(h('h1', null, 'Flights not found'), h('p', { class: 'muted' }, e.message)); return; }
  const set = d.settings || {};
  const flights = d.flights.map((f) => ({ ...f, day: f.day || '', passengers: [], people: [] }));
  const title = d.name || 'Flights';
  document.title = `${title} · Satchel`;
  const s = flightStats(flights);
  const mapEl = set.map ? h('div', { class: 'ch-fl-map' }) : null;
  const tile = (n, t, sub) => h('div', { class: 'ch-fl-tile' }, h('b', null, n), h('span', null, t), sub ? h('span', { class: 'muted small' }, sub) : null);
  const byYear = new Map();
  for (const f of [...flights].sort((a, b) => b.day.localeCompare(a.day))) { const y = f.day.slice(0, 4) || 'Flights'; if (!byYear.has(y)) byYear.set(y, []); byYear.get(y).push(f); }
  main.replaceChildren(
    h('h1', null, title),
    h('div', { class: 'ch-fl-tiles' },
      tile(String(s.flights), s.flights === 1 ? 'flight' : 'flights'),
      tile(fmtDist(s.km), 'flown', s.km >= EARTH_KM / 10 ? `${(s.km / EARTH_KM).toFixed(1)}× around the Earth` : null),
      set.stats ? tile(`${Math.round(s.mins / 60).toLocaleString('en-AU')} h`, 'in the air') : null,
      tile(String(s.airports.size), 'airports', `${s.countries.size} countries ${[...s.countries].slice(0, 10).map(flag).join(' ')}`)),
    mapEl ? h('div', { class: 'ch-card ch-fl-mapcard' }, mapEl) : null,
    set.stats ? h('div', { class: 'ch-fl-charts' },
      topCard('Top airports', s.top(s.airports, 6).map((c) => [`${flag(c.v.country)} ${airportCode(c.v)}${c.v.city ? ` · ${c.v.city}` : ''}`, c.n])),
      topCard('Top routes', s.top(s.routes, 6).map((c) => [c.v, c.n])),
      set.airline ? topCard('Airlines', s.top(s.airlines, 6).map((c) => [c.v, c.n])) : null,
      set.aircraft ? topCard('Aircraft', s.top(s.aircraft, 6).map((c) => [c.v, c.n])) : null) : null,
    set.list ? [...byYear.entries()].map(([y, fs]) => h('section', null, h('h3', { class: 'ch-pass-head' }, y), h('div', { class: 'ch-fl-list' }, fs.map(row)))) : null,
    h('p', { class: 'muted small' }, 'Shared from Satchel.'));
  if (mapEl) drawMap(mapEl, flights, set).catch((e) => mapEl.replaceChildren(h('p', { class: 'muted' }, `The map couldn't load: ${e.message}`)));
}

function topCard(title, rows) {
  const max = Math.max(1, ...rows.map((r) => r[1]));
  return h('div', { class: 'ch-card ch-fl-chart' }, h('h3', null, title), rows.map(([k, n]) => h('div', { class: 'ch-fl-bar' }, h('span', { class: 'ch-fl-bar-k' }, k), h('span', { class: 'ch-fl-bar-track' }, h('span', { style: { width: `${(n / max) * 100}%` } })), h('span', { class: 'ch-fl-bar-n' }, String(n)))));
}

function row(f) {
  const dep = f.departs || f.depSched;
  const mins = estMinutes(f);
  return h('div', { class: 'ch-fl-row' },
    h('span', { class: 'ch-fl-date' }, f.day ? h('b', null, fmtDay(f.day, f.precision, f.precision === 'day' ? { day: 'numeric', month: 'short' } : undefined)) : null, dep ? h('span', { class: 'muted small' }, fmtTime(dep, f.from && f.from.tz)) : null),
    h('span', { class: 'ch-fl-route' }, h('b', null, `${airportCode(f.from)} `, icon('plane'), ` ${airportCode(f.to)}`), h('span', { class: 'muted small' }, `${(f.from && (f.from.city || f.from.name)) || ''} to ${(f.to && (f.to.city || f.to.name)) || ''}`)),
    h('span', { class: 'ch-fl-meta' }, h('span', null, [f.flightNo, f.airline].filter(Boolean).join(' · ')),
      h('span', { class: 'muted small' }, [kmOf(f) ? fmtDist(kmOf(f)) : '', mins ? fmtHours(mins) : '', f.aircraft, f.seatNo ? `Seat ${f.seatNo}` : '', f.seatClass ? label(CLASSES, f.seatClass) : ''].filter(Boolean).join(' · '))));
}

async function drawMap(el, flights, set) {
  const { m, dark } = await makeMap(el, {});
  const tracks = {};
  if (set.tracks) {
    const withTrack = flights.filter((f) => f.hasTrack).slice(0, 60);
    const got = await Promise.all(withTrack.map((f) => fetch(`/api/public/flights/${tok}/track/${f.id}`, { credentials: 'omit' }).then((r) => (r.ok ? r.json() : null)).catch(() => null)));
    withTrack.forEach((f, i) => { if (got[i]) tracks[f.id] = trackLine(got[i].points, 2000); });
  }
  const colour = getComputedStyle(document.documentElement).getPropertyValue('--sec-trips').trim() || '#0e7490';
  const coords = routeLayers(m, flights, { colour, dark, tracks });
  const fit = () => { m.resize(); fitPoints(m, coords); };
  if (m.loaded()) fit(); else m.once('load', fit);
  setTimeout(fit, 400);
}
load();
