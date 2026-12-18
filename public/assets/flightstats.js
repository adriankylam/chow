// Flights › Statistics: totals, then flights by year, month, weekday, continent, class, seat
// and reason, top airports / airlines / aircraft / routes, punctuality and records.
import { h, icon } from './ui.js';
import { flag } from './countries.js';
import { loadAirports } from './airports.js';
import { fl, frame, filterBar, filtered, loadFlights, unitPrefs, details } from './flights.js';
import { CLASSES, SEATS, REASONS, CONTINENTS, label, airportCode, kmOf, fmtDist, fmtHours, flightStats, EARTH_KM, MOON_KM } from './flightcommon.js';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

export async function renderFlightStats(main) {
  const body = h('div');
  frame(main, 'stats', body);
  let idx = { continents: {} };
  try { [idx] = await Promise.all([loadAirports().catch(() => idx), loadFlights()]); } catch (e) { body.replaceChildren(h('p', { class: 'muted' }, e.message)); return; }
  draw();

  function draw() {
    const u = unitPrefs();
    const list = filtered();
    if (!fl.flights.length) { body.replaceChildren(h('p', { class: 'muted' }, 'Add or import flights to see statistics.')); return; }
    const s = flightStats(list, { continents: idx.continents, person: fl.view.person || undefined });
    const tile = (n, t, sub) => h('div', { class: 'ch-fl-tile' }, h('b', null, n), h('span', null, t), sub ? h('span', { class: 'muted small' }, sub) : null);
    const bars = (title, rows, { total } = {}) => {
      const max = Math.max(1, ...rows.map((r) => r[1]));
      const sum = total || rows.reduce((n, r) => n + r[1], 0) || 1;
      return h('div', { class: 'ch-card ch-fl-chart' }, h('h3', null, title),
        rows.length ? rows.map(([k, n, onclick]) => h(onclick ? 'button' : 'div', { type: onclick ? 'button' : undefined, class: 'ch-fl-bar', onclick },
          h('span', { class: 'ch-fl-bar-k' }, k), h('span', { class: 'ch-fl-bar-track' }, h('span', { style: { width: `${(n / max) * 100}%` } })),
          h('span', { class: 'ch-fl-bar-n' }, `${n}`, h('span', { class: 'muted small' }, ` ${Math.round((n / sum) * 100)}%`)))) : h('p', { class: 'muted small' }, 'Nothing yet.'));
    };
    const cols = (title, rows) => {
      const max = Math.max(1, ...rows.map((r) => r[1]));
      return h('div', { class: 'ch-card ch-fl-chart' }, h('h3', null, title), h('div', { class: 'ch-fl-cols' }, rows.map(([k, n]) => h('div', { class: 'ch-fl-col', title: `${k}: ${n}` },
        h('span', { class: 'ch-fl-col-n small' }, n || ''), h('span', { class: 'ch-fl-col-bar', style: { height: `${(n / max) * 100}%` } }), h('span', { class: 'ch-fl-col-k small' }, k)))));
    };
    const fromMap = (m, name = (k) => k, n = 8) => s.top(m, n).map((c) => [name(c.v), c.n, () => pickList(name(c.v), c.flights)]);
    const years = [...s.years.values()].sort((a, b) => a.v.localeCompare(b.v)).map((c) => [c.v, c.n]);
    const punctual = s.late + s.onTime;
    const pct = (n, d) => (d ? `${Math.round((n / d) * 100)}%` : '');
    const flightLine = (f) => (f ? h('button', { type: 'button', class: 'ch-link', onclick: () => details(f) }, `${airportCode(f.from)} → ${airportCode(f.to)}, ${fmtDist(kmOf(f), u.unit)}${f.day ? ` (${f.day.slice(0, 4)})` : ''}`) : '');
    body.replaceChildren(
      filterBar(draw, { search: false }),
      h('div', { class: 'ch-fl-tiles' },
        tile(String(s.flights), s.flights === 1 ? 'flight' : 'flights'),
        tile(fmtDist(s.km, u.unit), 'flown', s.km ? `${(s.km / EARTH_KM).toFixed(2)}× around the Earth · ${((s.km / MOON_KM) * 100).toFixed(1)}% to the Moon` : null),
        tile(`${Math.round(s.mins / 60).toLocaleString('en-AU')} h`, 'in the air', s.mins ? `${(s.mins / 1440).toFixed(1)} days` : null),
        tile(String(s.airports.size), 'airports'),
        tile(String(s.countries.size), s.countries.size === 1 ? 'country' : 'countries', [...s.countries].map(flag).join(' ')),
        tile(String(s.airlines.size), s.airlines.size === 1 ? 'airline' : 'airlines', s.aircraft.size ? `${s.aircraft.size} aircraft types` : null)),
      h('div', { class: 'ch-fl-charts' },
        years.length > 1 ? cols('Flights per year', years) : null,
        cols('Month', MONTHS.map((m, i) => [m, s.months[i]])),
        cols('Day of the week', DAYS.map((d, i) => [d, s.weekdays[i]])),
        bars('Top airports', fromMap(s.airports, (a) => `${flag(a.country)} ${airportCode(a)}${a.city ? ` · ${a.city}` : ''}`)),
        bars('Top routes', fromMap(s.routes)),
        bars('Airlines', fromMap(s.airlines)),
        bars('Aircraft', fromMap(s.aircraft)),
        bars('Arrivals by continent', fromMap(s.conts, (k) => CONTINENTS[k] || 'Unknown')),
        bars('Class', fromMap(s.classes, (k) => label(CLASSES, k) || 'Not set')),
        bars('Seat', fromMap(s.seats, (k) => label(SEATS, k) || 'Not set')),
        bars('Reason', fromMap(s.reasons, (k) => label(REASONS, k) || 'Not set')),
        h('div', { class: 'ch-card ch-fl-chart' }, h('h3', null, 'Records and punctuality'),
          h('div', { class: 'ch-fl-kv' },
            h('div', null, h('span', { class: 'muted small' }, 'Longest flight'), flightLine(s.longest)),
            h('div', null, h('span', { class: 'muted small' }, 'Shortest flight'), flightLine(s.shortest)),
            h('div', null, h('span', { class: 'muted small' }, 'Average flight'), h('span', null, s.flights ? `${fmtDist(s.km / s.flights, u.unit)} · ${fmtHours(Math.round(s.mins / s.flights))}` : '')),
            h('div', null, h('span', { class: 'muted small' }, 'On time (within 15 min)'), h('span', null, punctual ? `${s.onTime} of ${punctual} (${pct(s.onTime, punctual)})` : 'Add scheduled and actual times to see this')),
            s.late ? h('div', null, h('span', { class: 'muted small' }, 'Lost to delays'), h('span', null, `${fmtHours(s.lost)} over ${s.late} late flight${s.late === 1 ? '' : 's'}`)) : null))));
  }
}

function pickList(title, flights) {
  import('./ui.js').then(({ dialog }) => dialog(title, h('div', { class: 'ch-fl-list' }, flights.map((f) => h('button', { type: 'button', class: 'ch-fl-row', onclick: (e) => { e.target.closest('dialog').close(); details(f); } },
    h('span', { class: 'ch-fl-date' }, h('b', null, f.day)), h('span', { class: 'ch-fl-route' }, h('b', null, `${airportCode(f.from)} `, icon('plane'), ` ${airportCode(f.to)}`)), h('span', { class: 'ch-fl-meta' }, [f.flightNo, f.airline].filter(Boolean).join(' · '))))), [{ label: 'Close', value: null }], { wide: true }));
}
