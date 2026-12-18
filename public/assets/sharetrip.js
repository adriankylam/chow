// A trip plan someone shared with a link (/share/trip/#TOKEN). No sign-in: the token is the
// key, and it only goes to this site's /api/public/trip/TOKEN.
import { h, icon, dayName } from './ui.js';
import { flag } from './countries.js';

const main = document.getElementById('main');
const tok = location.hash.slice(1);
const ICONS = { flight: 'plane', train: 'train', transit: 'route', car: 'car', stay: 'bed', activity: 'pin', food: 'chef', note: 'note' };
const placeLink = (p) => (p && Number.isFinite(p.lat) ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(p.name || `${p.lat},${p.lng}`)}${p.id ? `&query_place_id=${encodeURIComponent(p.id)}` : ''}` : null);

async function load() {
  if (!/^[A-Za-z0-9]{10,60}$/.test(tok)) { main.replaceChildren(h('h1', null, 'No trip here'), h('p', { class: 'muted' }, 'This link is missing its code.')); return; }
  let d;
  try {
    const res = await fetch(`/api/public/trip/${tok}`, { credentials: 'omit' });
    d = await res.json();
    if (!res.ok) throw new Error(d.error || 'This link has expired');
  } catch (e) { main.replaceChildren(h('h1', null, 'Trip not found'), h('p', { class: 'muted' }, e.message)); return; }
  const t = d.trip;
  document.title = `${t.name} · Satchel`;
  const byDay = new Map();
  for (const s of d.stops) { const k = s.day || ''; if (!byDay.has(k)) byDay.set(k, []); byDay.get(k).push(s); }
  const days = [...byDay.keys()].sort((a, b) => (a || '9').localeCompare(b || '9'));
  main.replaceChildren(
    h('h1', null, t.name),
    h('p', { class: 'muted' }, [t.place.name ? `${flag(t.place.country)} ${t.place.name}` : null, t.start ? `${dayName(t.start)}${t.end && t.end !== t.start ? ` – ${dayName(t.end)}` : ''}` : null, t.travellers.join(', ') || null].filter(Boolean).join(' · ')),
    h('p', null, h('a', { class: 'btn', href: `webcal://${location.host}/api/public/trip/${tok}/calendar.ics` }, icon('calendar'), 'Add to my calendar')),
    t.notes ? h('section', { class: 'ch-card ch-set' }, h('p', { class: 'ch-pre' }, t.notes)) : null,
    days.length ? days.map((day) => h('section', { class: 'ch-tday' }, h('h3', null, day ? dayName(day) : 'No date yet'),
      byDay.get(day).map((s) => h('div', { class: `ch-stop kind-${s.kind}` },
        h('div', { class: 'ch-stop-time' }, s.time || '', s.endTime ? h('span', { class: 'muted small' }, `–${s.endTime}`) : null),
        h('div', { class: 'ch-stop-icon' }, icon(ICONS[s.kind] || 'pin')),
        h('div', { class: 'ch-grow' }, h('b', null, s.title),
          s.place.name ? h('div', { class: 'muted small' }, placeLink(s.place) ? h('a', { href: placeLink(s.place), target: '_blank', rel: 'noopener noreferrer' }, s.place.name) : s.place.name, s.dest.name ? ` → ${s.dest.name}` : null) : null,
          s.ref ? h('span', { class: 'ch-chip ch-ref' }, s.ref) : null,
          s.notes ? h('p', { class: 'ch-pre small' }, s.notes) : null,
          s.files.length ? h('div', { class: 'ch-chips' }, s.files.map((f) => h('a', { class: 'ch-chip', href: `/api/public/trip/${tok}/file/${f.id}`, target: '_blank', rel: 'noopener' }, f.name))) : null))))) : h('p', { class: 'muted' }, 'Nothing planned yet.'));
}
load();
