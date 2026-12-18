// A live location someone shared from Satchel Maps (/share/live/#TOKEN): where they are now,
// and for "on my way" links, where they're going and when they'll get there. No sign-in: the
// token is the key. The page asks for the latest position every 15 seconds.
import { h, icon } from './ui.js';
import { makeMap } from './flightcommon.js';

const main = document.getElementById('main');
const tok = location.hash.slice(1);
const hhmm = (iso) => (iso ? new Date(iso).toLocaleTimeString('en-AU', { hour: 'numeric', minute: '2-digit' }) : '');
const ago = (t) => { const s = Math.max(0, Math.round((Date.now() - t) / 1000)); return s < 60 ? 'just now' : s < 3600 ? `${Math.round(s / 60)} min ago` : `${Math.round(s / 3600)} h ago`; };

let map = null; let lib = null; let me = null; let dest = null; let framed = false;
const info = h('div', { class: 'ch-live-info' }, h('p', { class: 'muted' }, 'Loading…'));
const mapEl = h('div', { class: 'ch-live-map' });

async function tick() {
  let d;
  try {
    const res = await fetch(`/api/public/live/${tok}`, { credentials: 'omit', cache: 'no-store' });
    d = await res.json();
    if (!res.ok) throw new Error(d.error || 'This link has ended');
  } catch (e) { info.replaceChildren(h('h1', null, 'Location not available'), h('p', { class: 'muted' }, e.message)); return false; }
  const s = d.share;
  document.title = `${s.name} · Satchel`;
  const where = s.dest ? `on the way to ${s.dest.name || 'their destination'}` : 'sharing where they are';
  info.replaceChildren(
    h('h1', null, s.live ? `${s.name} is ${where}` : `${s.name} has stopped sharing`),
    s.live && s.eta ? h('p', { class: 'ch-live-eta' }, icon('clock'), `Arriving about ${hhmm(s.eta)}`) : null,
    s.live && s.at ? h('p', { class: 'muted small' }, `Updated ${ago(s.updatedAt)} · sharing until ${hhmm(new Date(s.expiresAt).toISOString())}`) : null,
    s.live && !s.at ? h('p', { class: 'muted' }, 'Waiting for their first location…') : null);
  if (!map) {
    try { ({ m: map, maplibre: lib } = await makeMap(mapEl)); } catch { mapEl.replaceChildren(h('p', { class: 'muted' }, 'The map could not load.')); }
  }
  if (map && lib) {
    if (s.dest && !dest) dest = new lib.Marker({ color: '#0e7490' }).setLngLat([s.dest.lng, s.dest.lat]).addTo(map);
    if (s.at) {
      if (!me) me = new lib.Marker({ element: h('div', { class: 'ch-here' }) }).setLngLat([s.at.lng, s.at.lat]).addTo(map);
      else me.setLngLat([s.at.lng, s.at.lat]);
      if (!framed) {
        framed = true;
        if (s.dest) map.fitBounds([[Math.min(s.at.lng, s.dest.lng), Math.min(s.at.lat, s.dest.lat)], [Math.max(s.at.lng, s.dest.lng), Math.max(s.at.lat, s.dest.lat)]], { padding: 60, maxZoom: 15, duration: 0 });
        else map.jumpTo({ center: [s.at.lng, s.at.lat], zoom: 15 });
      }
    } else if (me) { me.remove(); me = null; }
  }
  return s.live;
}

async function start() {
  if (!/^lv[\w-]{8,64}$/.test(tok)) { main.replaceChildren(h('h1', null, 'Nothing here'), h('p', { class: 'muted' }, 'This link is missing its code.')); return; }
  main.replaceChildren(info, h('div', { class: 'ch-card ch-live-card' }, mapEl));
  const loop = async () => { if (await tick()) setTimeout(loop, 15000); };
  loop();
}
start();
