// Settings › Trips › Flights: import from AirTrail and other apps, export, public share
// pages, calendar feeds, custom fields, units and times, and tools (duplicates, track times).
import { h, icon, api, toast, fail, dialog, confirm, pickFile, download } from './ui.js';
import { kvSet } from './store.js';
import { state, canIn, prefs, savePrefs } from './app.js';
import { loadAirports } from './airports.js';
import { fl, frame, loadFlights, people, sortFlights } from './flights.js';
import { airportCode, fmtDay } from './flightcommon.js';
import { PLATFORMS, detectPlatform, parseFlightFile, toAirTrail, toCsv } from './flightimport.js';
import { detectTimes } from './flighttrack.js';

const FIELD_TYPES = [['text', 'Text'], ['long', 'Long text'], ['number', 'Number'], ['bool', 'Yes / no'], ['date', 'Date'], ['select', 'Pick one'], ['multi', 'Pick several'], ['airport', 'Airport'], ['airline', 'Airline'], ['aircraft', 'Aircraft']];
const SHARE_BITS = [['map', 'Map'], ['tracks', 'Flight tracks on the map'], ['stats', 'Statistics'], ['list', 'List of flights'], ['dates', 'Dates'], ['times', 'Times'], ['flightNo', 'Flight numbers'], ['airline', 'Airlines'], ['aircraft', 'Aircraft'], ['seat', 'Seat and class']];
const REMINDERS = [[0, 'No reminder'], [30, '30 minutes before'], [60, '1 hour before'], [120, '2 hours before'], [180, '3 hours before'], [1440, '1 day before']];

export async function renderFlightSettings(main) {
  location.replace('#/settings/flights');
}

// Settings > Trips > Flights: rendered inside the Settings page.
export async function flightSettings(outer) {
  const body = h('div', { class: 'ch-fl-settings' });
  outer.replaceChildren(body);
  try { await loadFlights(); } catch (e) { body.replaceChildren(h('p', { class: 'muted' }, e.message)); return; }
  const cook = canIn(state.household, 'cook');
  const editor = canIn(state.household, 'editor');
  let shares = [];
  try { shares = (await api('GET', `/api/v1/flight-shares?household=${state.household}`)).shares; } catch { /* offline */ }
  draw();

  function section(title, intro, ...kids) { return h('section', { class: 'ch-card ch-fl-set' }, h('h2', null, title), intro ? h('p', { class: 'muted small' }, intro) : null, ...kids); }
  function draw() {
    const p = prefs();
    const unit = h('select', null, [['km', 'Kilometres'], ['mi', 'Miles'], ['nm', 'Nautical miles']].map(([v, t]) => h('option', { value: v, selected: (p.distance || 'km') === v }, t)));
    const times = h('select', null, [['airport', 'Each airport\'s local time'], ['utc', 'UTC'], ['device', 'This device\'s time zone']].map(([v, t]) => h('option', { value: v, selected: (p.flightTimes || 'airport') === v }, t)));
    const clock = h('select', null, [['auto', 'Like this device'], ['24', '24-hour'], ['12', '12-hour']].map(([v, t]) => h('option', { value: v, selected: (p.clock || 'auto') === v }, t)));
    const pages = shares.filter((s) => s.kind === 'page');
    const feeds = shares.filter((s) => s.kind === 'ics');
    body.replaceChildren(
      cook ? section('Import flights', 'Bring in flights from AirTrail or another app. The file is read on this device; flights already in your log are skipped, so importing the same file again is safe.',
        h('div', { class: 'ch-row' }, h('button', { type: 'button', class: 'btn primary', onclick: importFile }, icon('upload'), 'Choose a file')),
        h('p', { class: 'muted small' }, `Works with ${PLATFORMS.map((x) => x[1].replace(/ \(.*\)$/, '')).join(', ')}.`)) : null,
      section('Export', 'Download every flight in this household. The JSON file is in AirTrail\'s format, so AirTrail (or Satchel) can import it.',
        h('div', { class: 'ch-row' },
          h('button', { type: 'button', class: 'btn', onclick: () => exportAs('json') }, icon('download'), 'JSON (AirTrail)'),
          h('button', { type: 'button', class: 'btn', onclick: () => exportAs('csv') }, icon('download'), 'CSV (spreadsheet)'),
          h('a', { class: 'btn', href: `/api/v1/flights/calendar?household=${state.household}`, download: 'flights.ics' }, icon('calendar'), 'Calendar file (.ics)'))),
      section('Public pages', 'A link anyone can open without signing in, showing a map of your flights and only the details you switch on. Notes, booking references, terminals, custom fields and other passengers are never shown.',
        pages.length ? h('div', { class: 'ch-fl-shares' }, pages.map(shareRow)) : h('p', { class: 'muted small' }, 'No public pages yet.'),
        cook ? h('button', { type: 'button', class: 'btn', onclick: () => editShare(null, 'page') }, icon('plus'), 'New public page') : null),
      section('Calendar feed', 'Subscribe in Apple Calendar, Google Calendar or Outlook to see every flight as an event, with a reminder. The feed link works without signing in, so keep it to yourself.',
        feeds.length ? h('div', { class: 'ch-fl-shares' }, feeds.map(shareRow)) : null,
        cook ? h('button', { type: 'button', class: 'btn', onclick: () => editShare(null, 'ics') }, icon('plus'), 'New calendar feed') : null),
      section('Custom fields', 'Extra details to keep for each flight or passenger, such as a ticket price, a lounge or a meal. Editors can change them.',
        fieldsList(editor)),
      section('Units and times', 'Your own setting, on every device.',
        h('div', { class: 'ch-grid3' }, h('label', { class: 'field' }, 'Distances', unit), h('label', { class: 'field' }, 'Show and type times in', times), h('label', { class: 'field' }, 'Clock', clock)),
        h('button', { type: 'button', class: 'btn', onclick: async () => { await savePrefs({ distance: unit.value, flightTimes: times.value, clock: clock.value }); toast('Saved'); } }, 'Save')),
      cook ? section('Tools', null,
        h('div', { class: 'ch-row' },
          h('button', { type: 'button', class: 'btn', onclick: findDuplicates }, icon('copy'), 'Find duplicate flights'),
          h('button', { type: 'button', class: 'btn', onclick: fillTrackTimes }, icon('route'), 'Fill takeoff and landing times from tracks'))) : null,
      section('Flight lookups', null, h('p', { class: 'muted small' }, fl.lookup.aerodatabox
        ? 'Searching a flight number uses AeroDataBox with the flight\'s date (times, terminals, gates and aircraft), then adsbdb.'
        : 'Searching a flight number uses adsbdb, which knows the route but not the times. For times, terminals, gates and the aircraft on a given day, add an AeroDataBox key from RapidAPI (free plan) as the AERODATABOX_KEY secret on the satchel Worker.')));
  }

  // ---------- Import ----------
  async function importFile() {
    const file = await pickFile('.json,.csv,.txt,.ics');
    if (!file) return;
    let textIn;
    try { textIn = await file.text(); } catch (e) { fail(e); return; }
    const plat = h('select', null, PLATFORMS.map(([v, t]) => h('option', { value: v, selected: v === detectPlatform(file.name, textIn) }, t)));
    const mine = h('input', { type: 'checkbox', checked: true });
    const mineRow = h('label', { class: 'ch-switch' }, mine, h('span', null, 'Only flights I took (leave out flights I only followed)'));
    const showMine = () => { mineRow.hidden = !['aita', 'byair'].includes(plat.value); };
    plat.addEventListener('change', showMine); showMine();
    const pick = await dialog('Import flights', h('div', null, h('p', { class: 'muted small' }, file.name), h('label', { class: 'field' }, 'The file comes from', plat), mineRow),
      [{ label: 'Cancel', value: null }, { label: 'Next', primary: true, value: () => plat.value }]);
    if (!pick) return;
    let parsed;
    try {
      const idx = await loadAirports();
      parsed = parseFlightFile(pick, textIn, (c) => idx.byCode.get(String(c || '').toUpperCase()) || null, { mineOnly: mine.checked });
    } catch (e) { fail(e); return; }
    const { flights, unknown = [], skipped = 0 } = parsed;
    if (!flights.length) { toast(`No flights found in the file${unknown.length ? `. Unknown airports: ${unknown.slice(0, 8).join(', ')}` : ''}.`); return; }
    const years = flights.map((f) => f.day).sort();
    const ok = await dialog('Ready to import', h('div', null,
      h('p', null, `${flights.length} flight${flights.length === 1 ? '' : 's'} from ${fmtDay(years[0], 'year')} to ${fmtDay(years[years.length - 1], 'year')}.`),
      h('ul', { class: 'small' }, flights.slice(0, 5).map((f) => h('li', null, `${f.day} · ${airportCode(f.from)} → ${airportCode(f.to)}${f.flightNo ? ` · ${f.flightNo}` : ''}`)), flights.length > 5 ? h('li', { class: 'muted' }, `and ${flights.length - 5} more`) : null),
      unknown.length ? h('p', { class: 'ch-err small' }, `Left out ${unknown.length} flight${unknown.length === 1 ? '' : 's'} with airports Satchel doesn't know: ${[...new Set(unknown)].slice(0, 10).join(', ')}.`) : null,
      skipped ? h('p', { class: 'muted small' }, `Also left out ${skipped} row${skipped === 1 ? '' : 's'} that weren't flights you took (cancelled or only followed).`) : null),
    [{ label: 'Cancel', value: null }, { label: 'Import', primary: true, value: true }]);
    if (!ok) return;
    let added = 0; let dup = 0; let bad = 0;
    try {
      for (let i = 0; i < flights.length; i += 200) {
        const r = await api('POST', '/api/v1/flights/import', { household: state.household, source: pick, flights: flights.slice(i, i + 200) });
        added += r.added; dup += r.skipped; bad += r.invalid;
        if (flights.length > 200) toast(`Imported ${Math.min(i + 200, flights.length)} of ${flights.length}…`);
      }
    } catch (e) { fail(e); }
    await loadFlights(true).catch(() => null);
    toast(`Added ${added} flight${added === 1 ? '' : 's'}${dup ? `, ${dup} already in the log` : ''}${bad ? `, ${bad} couldn't be read` : ''}.`, { ms: 6000 });
  }

  // ---------- Export ----------
  async function exportAs(kind) {
    await loadFlights(true).catch(() => null);
    const stamp = new Date().toISOString().slice(0, 10);
    if (kind === 'csv') { download(`flights-${stamp}.csv`, toCsv(fl.flights), 'text/csv'); return; }
    const withTracks = [];
    for (const f of fl.flights) {
      let track = null;
      if (f.hasTrack) track = await api('GET', `/api/v1/flights/${f.id}/track`).catch(() => null);
      withTracks.push(track ? { ...f, track } : f);
    }
    download(`flights-${stamp}.json`, JSON.stringify(toAirTrail(withTracks), null, 2));
  }

  // ---------- Sharing ----------
  function linkOf(s) {
    return s.kind === 'ics' ? `${location.origin}/api/public/flights/${s.token}/calendar.ics` : `${location.origin}/share/flights/#${s.token}`;
  }
  function shareRow(s) {
    const url = linkOf(s);
    const exp = s.expiresAt ? `until ${new Date(s.expiresAt).toLocaleDateString('en-AU', { day: 'numeric', month: 'short', year: 'numeric' })}` : 'no end date';
    return h('div', { class: 'ch-fl-share' },
      h('div', null, h('b', null, s.name || (s.kind === 'ics' ? 'Calendar feed' : 'Public page')), h('div', { class: 'muted small' }, `${exp}${s.settings.person ? ` · ${s.settings.person}'s flights` : ''}`), h('code', { class: 'small ch-fl-url' }, url)),
      h('div', { class: 'ch-row ch-nowrap' },
        h('button', { type: 'button', class: 'btn small', onclick: () => navigator.clipboard.writeText(url).then(() => toast('Link copied')) }, icon('copy'), 'Copy'),
        s.kind === 'ics' ? h('a', { class: 'btn small', href: url.replace(/^https?:/, 'webcal:') }, icon('calendar'), 'Subscribe') : h('a', { class: 'btn small', href: url, target: '_blank', rel: 'noopener' }, icon('eye'), 'Open'),
        cook ? h('button', { type: 'button', class: 'icon-btn', title: 'Edit', onclick: () => editShare(s, s.kind) }, icon('edit')) : null,
        cook ? h('button', { type: 'button', class: 'icon-btn', title: 'Delete', onclick: () => dropShare(s) }, icon('trash')) : null));
  }
  async function editShare(s, kind) {
    const set = s ? s.settings : kind === 'ics' ? { reminder: 120, emoji: true } : { flights: 'all', map: true, dates: true, flightNo: true, airline: true };
    const name = h('input', { value: s ? s.name : '', placeholder: kind === 'ics' ? 'My flights' : 'Where I\'ve flown', maxlength: 80 });
    const slug = h('input', { placeholder: 'Leave empty for a random link', maxlength: 50, pattern: '[A-Za-z0-9_-]{6,50}' });
    const days = h('select', null, [['', s ? 'Keep as it is' : 'Never'], ['0', 'Never'], ['1', '1 day'], ['7', '1 week'], ['30', '1 month'], ['90', '3 months'], ['custom', 'Until a date']].filter((x, i) => s || i !== 1).map(([v, t]) => h('option', { value: v }, t)));
    const until = h('input', { type: 'date', hidden: true });
    days.addEventListener('change', () => { until.hidden = days.value !== 'custom'; });
    const ppl = people();
    const person = h('select', null, h('option', { value: '' }, 'Everyone'), ppl.map((p) => h('option', { value: p, selected: set.person === p }, p)));
    const content = [h('label', { class: 'field' }, 'Name', name)];
    if (!s) content.push(h('label', { class: 'field' }, 'Link name (optional)', slug));
    content.push(h('div', { class: 'ch-grid2' }, h('label', { class: 'field' }, 'Expires', days, until), h('label', { class: 'field' }, 'Whose flights', person)));
    const read = {};
    if (kind === 'ics') {
      const rem = h('select', null, REMINDERS.map(([v, t]) => h('option', { value: v, selected: set.reminder === v }, t)));
      const emoji = h('input', { type: 'checkbox', checked: set.emoji !== false });
      content.push(h('label', { class: 'field' }, 'Reminder', rem), h('label', { class: 'ch-switch' }, emoji, h('span', null, 'Put ✈️ in event titles')));
      Object.assign(read, { reminder: () => Number(rem.value), emoji: () => emoji.checked });
    } else {
      const which = h('select', null, [['all', 'All flights'], ['past', 'Past flights'], ['upcoming', 'Upcoming flights'], ['range', 'Between two dates']].map(([v, t]) => h('option', { value: v, selected: set.flights === v }, t)));
      const from = h('input', { type: 'date', value: set.from || '' }); const to = h('input', { type: 'date', value: set.to || '' });
      const range = h('div', { class: 'ch-grid2', hidden: set.flights !== 'range' }, h('label', { class: 'field' }, 'From', from), h('label', { class: 'field' }, 'To', to));
      which.addEventListener('change', () => { range.hidden = which.value !== 'range'; });
      const boxes = SHARE_BITS.map(([k, t]) => { const b = h('input', { type: 'checkbox', checked: !!set[k] }); read[k] = () => b.checked; return h('label', { class: 'ch-switch' }, b, h('span', null, t)); });
      content.push(h('label', { class: 'field' }, 'Show', which), range, h('div', { class: 'ch-fl-checks' }, boxes));
      Object.assign(read, { flights: () => which.value, from: () => from.value, to: () => to.value });
    }
    const ok = await dialog(s ? 'Edit link' : kind === 'ics' ? 'New calendar feed' : 'New public page', h('div', null, content), [{ label: 'Cancel', value: null }, { label: s ? 'Save' : 'Create', primary: true, value: true }]);
    if (!ok) return;
    const settings = { person: person.value || undefined };
    for (const [k, f] of Object.entries(read)) settings[k] = f();
    const b = { household: state.household, kind, name: name.value, settings };
    if (days.value === 'custom') b.until = until.value || null;
    else if (days.value === '0') b.until = null;
    else if (days.value) b.days = Number(days.value);
    if (!s && slug.value) b.slug = slug.value;
    try {
      const r = s ? await api('PUT', `/api/v1/flight-shares/${s.token}`, b) : await api('POST', '/api/v1/flight-shares', b);
      shares = s ? shares.map((x) => (x.token === s.token ? r.share : x)) : [r.share, ...shares];
      draw();
      if (!s) navigator.clipboard.writeText(linkOf(r.share)).then(() => toast('Created, and the link is copied')).catch(() => toast('Created'));
    } catch (e) { fail(e); }
  }
  async function dropShare(s) {
    if (!(await confirm('Delete this link?', 'Anyone with it, or subscribed to it, loses access.', { ok: 'Delete', danger: true }))) return;
    try { await api('DELETE', `/api/v1/flight-shares/${s.token}`); shares = shares.filter((x) => x.token !== s.token); draw(); } catch (e) { fail(e); }
  }

  // ---------- Custom fields ----------
  function fieldsList(can) {
    const groups = [['flight', 'For each flight'], ['passenger', 'For each passenger']].map(([scope, t]) => {
      const list = fl.fields.filter((f) => f.scope === scope);
      return h('div', null, h('h3', null, t), list.length ? h('div', { class: 'ch-fl-fields' }, list.map((f, i) => h('div', { class: 'ch-fl-field' },
        h('span', null, h('b', null, f.label), h('span', { class: 'muted small' }, ` · ${(FIELD_TYPES.find((x) => x[0] === f.type) || [])[1]}${f.required ? ' · required' : ''}`)),
        can ? h('span', { class: 'ch-row ch-nowrap' },
          h('button', { type: 'button', class: 'icon-btn', title: 'Move up', disabled: i === 0, onclick: () => move(list, i, -1) }, icon('left')),
          h('button', { type: 'button', class: 'icon-btn', title: 'Move down', disabled: i === list.length - 1, onclick: () => move(list, i, 1) }, icon('right')),
          h('button', { type: 'button', class: 'icon-btn', title: 'Edit', onclick: () => editField(f) }, icon('edit')),
          h('button', { type: 'button', class: 'icon-btn', title: 'Delete', onclick: () => dropField(f) }, icon('trash'))) : null))) : h('p', { class: 'muted small' }, 'None.'));
    });
    return h('div', null, groups, can ? h('button', { type: 'button', class: 'btn', onclick: () => editField(null) }, icon('plus'), 'Add a field') : null);
  }
  async function move(list, i, d) {
    const a = list[i]; const b = list[i + d];
    try {
      await Promise.all([api('PUT', `/api/v1/flight-fields/${a.id}`, { position: i + d }), api('PUT', `/api/v1/flight-fields/${b.id}`, { position: i })]);
      a.position = i + d; b.position = i;
      fl.fields.sort((x, y) => x.scope.localeCompare(y.scope) || x.position - y.position);
      draw();
    } catch (e) { fail(e); }
  }
  async function editField(f) {
    const cur = f || { scope: 'flight', type: 'text', options: [], rules: {} };
    const label = h('input', { value: cur.label || '', maxlength: 60, placeholder: 'Ticket price' });
    const key = h('input', { value: cur.key || '', maxlength: 40, placeholder: 'ticket_price' });
    label.addEventListener('input', () => { if (!f && !key.dataset.typed) key.value = label.value.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, ''); });
    key.addEventListener('input', () => { key.dataset.typed = '1'; });
    const scope = h('select', null, [['flight', 'Each flight'], ['passenger', 'Each passenger']].map(([v, t]) => h('option', { value: v, selected: cur.scope === v }, t)));
    const type = h('select', null, FIELD_TYPES.map(([v, t]) => h('option', { value: v, selected: cur.type === v }, t)));
    const required = h('input', { type: 'checkbox', checked: !!cur.required });
    const options = h('textarea', { rows: 3, placeholder: 'One option per line' }, (cur.options || []).join('\n'));
    const def = h('input', { value: cur.def == null ? '' : Array.isArray(cur.def) ? cur.def.join(', ') : String(cur.def), placeholder: 'Optional' });
    const min = h('input', { type: 'number', value: cur.rules.min ?? '' }); const max = h('input', { type: 'number', value: cur.rules.max ?? '' });
    const pattern = h('input', { value: cur.rules.pattern || '', placeholder: 'A regular expression, e.g. ^[A-Z]{2}$' });
    const optBox = h('label', { class: 'field' }, 'Options', options);
    const numBox = h('div', { class: 'ch-grid2' }, h('label', { class: 'field' }, 'Lowest', min), h('label', { class: 'field' }, 'Highest', max));
    const patBox = h('label', { class: 'field' }, 'Must match', pattern);
    const show = () => { optBox.hidden = !['select', 'multi'].includes(type.value); numBox.hidden = type.value !== 'number'; patBox.hidden = !['text', 'long'].includes(type.value); };
    type.addEventListener('change', show); show();
    const err = h('p', { class: 'ch-err small', hidden: true });
    const ok = await dialog(f ? 'Edit field' : 'Add a field', h('div', null,
      h('div', { class: 'ch-grid2' }, h('label', { class: 'field' }, 'Label', label), h('label', { class: 'field' }, 'Key (for exports)', key)),
      h('div', { class: 'ch-grid2' }, h('label', { class: 'field' }, 'For', scope), h('label', { class: 'field' }, 'Type', type)),
      optBox, numBox, patBox, h('label', { class: 'field' }, 'Default value', def), h('label', { class: 'ch-switch' }, required, h('span', null, 'Required')), err),
    [{ label: 'Cancel', value: null }, { label: 'Save', primary: true, value: true, check: () => { const bad = !label.value.trim() ? 'Give it a label' : !key.value.trim() ? 'Give it a key' : ''; err.textContent = bad; err.hidden = !bad; return !bad; } }]);
    if (!ok) return;
    const opts = options.value.split('\n').map((x) => x.trim()).filter(Boolean);
    const dv = def.value.trim();
    const b = {
      household: state.household, label: label.value, key: key.value, scope: scope.value, type: type.value, required: required.checked, options: opts,
      def: !dv ? null : type.value === 'number' ? Number(dv) : type.value === 'bool' ? /^(y|yes|true|1)$/i.test(dv) : type.value === 'multi' ? dv.split(',').map((x) => x.trim()) : dv,
      rules: { min: min.value === '' ? undefined : Number(min.value), max: max.value === '' ? undefined : Number(max.value), pattern: pattern.value || undefined },
    };
    if (!f) b.position = fl.fields.filter((x) => x.scope === scope.value).length;
    try {
      const r = f ? await api('PUT', `/api/v1/flight-fields/${f.id}`, b) : await api('POST', '/api/v1/flight-fields', b);
      fl.fields = f ? fl.fields.map((x) => (x.id === f.id ? r.field : x)) : [...fl.fields, r.field];
      draw();
    } catch (e) { fail(e); }
  }
  async function dropField(f) {
    if (!(await confirm(`Delete ${f.label}?`, 'Values already saved on flights stay in exports but are no longer shown.', { ok: 'Delete', danger: true }))) return;
    try { await api('DELETE', `/api/v1/flight-fields/${f.id}`); fl.fields = fl.fields.filter((x) => x.id !== f.id); draw(); } catch (e) { fail(e); }
  }

  // ---------- Tools ----------
  async function findDuplicates() {
    await loadFlights(true).catch(() => null);
    const groups = new Map();
    for (const f of fl.flights) {
      const k = `${f.day}|${airportCode(f.from)}|${airportCode(f.to)}`;
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(f);
    }
    const dups = [...groups.values()].filter((g) => g.length > 1);
    if (!dups.length) { toast('No duplicates: no two flights share a date and route.'); return; }
    const drop = new Set();
    const ok = await dialog('Possible duplicates', h('div', null,
      h('p', { class: 'muted small' }, 'Flights on the same day between the same airports. Tick the ones to delete (the first of each group is kept unless you tick it).'),
      dups.map((g) => h('div', { class: 'ch-card' }, h('b', null, `${g[0].day} · ${airportCode(g[0].from)} → ${airportCode(g[0].to)}`),
        g.map((f, i) => { if (i > 0) drop.add(f.id); return h('label', { class: 'ch-switch' }, h('input', { type: 'checkbox', checked: i > 0, onchange: (e) => (e.target.checked ? drop.add(f.id) : drop.delete(f.id)) }), h('span', null, [f.flightNo, f.airline, (f.people || []).join(', '), f.source ? `from ${f.source}` : ''].filter(Boolean).join(' · ') || 'No details')); })))),
    [{ label: 'Cancel', value: null }, { label: 'Delete ticked', primary: true, danger: true, value: true }], { wide: true });
    if (!ok || !drop.size) return;
    let n = 0;
    for (const id of drop) { try { await api('DELETE', `/api/v1/flights/${id}`); n++; } catch (e) { fail(e); break; } }
    fl.flights = fl.flights.filter((f) => !drop.has(f.id));
    kvSet(`flights:${state.household}`, { flights: fl.flights, fields: fl.fields });
    toast(`Deleted ${n} flight${n === 1 ? '' : 's'}.`);
  }
  async function fillTrackTimes() {
    await loadFlights(true).catch(() => null);
    const todo = fl.flights.filter((f) => f.hasTrack && (!f.takeoffActual || !f.landingActual));
    if (!todo.length) { toast('No flights with a track are missing takeoff or landing times.'); return; }
    let n = 0;
    for (const f of todo) {
      try {
        const t = await api('GET', `/api/v1/flights/${f.id}/track`);
        const got = detectTimes(t.points);
        const b = {};
        if (got.takeoff && !f.takeoffActual) b.takeoffActual = new Date(got.takeoff * 1000).toISOString();
        if (got.landing && !f.landingActual) b.landingActual = new Date(got.landing * 1000).toISOString();
        if (!Object.keys(b).length) continue;
        const r = await api('PUT', `/api/v1/flights/${f.id}`, b);
        fl.flights = fl.flights.map((x) => (x.id === f.id ? r.flight : x));
        n++;
      } catch { /* skip this one */ }
    }
    sortFlights();
    toast(n ? `Filled in times on ${n} of ${todo.length} flights.` : 'The tracks have no timestamps to fill in from.');
  }
}
