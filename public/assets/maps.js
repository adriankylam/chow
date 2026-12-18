// Maps: a full map with place search, place cards, saved lists (plus Home and Work), directions
// by transit (with live PTV departures), car, walking and bike, and layers.
// The map library (MapLibre) is served from /vendor/; map tiles come from OpenFreeMap (free, no
// key); place search, place cards, routes and satellite tiles go through Satchel's Worker, so the
// Google key never reaches the page.
import { h, icon, api, toast, fail, dialog, menu, prompt, today } from './ui.js';
import { kvGet, kvSet } from './store.js';
import { page, go, state, canIn } from './app.js';

const LIB = '/vendor/maplibre-6.22.0/';
const STYLES = {
  standard: { label: 'Standard', url: 'https://tiles.openfreemap.org/styles/liberty' },
  light: { label: 'Light', url: 'https://tiles.openfreemap.org/styles/positron' },
  dark: { label: 'Dark', url: 'https://tiles.openfreemap.org/styles/dark' },
  satellite: { label: 'Satellite', satellite: true },
};
const HOME_AT = { lat: -37.7783, lng: 145.0167 }; // Fairfield, until Home is set.
const CHIPS = [['Coffee', 'coffee', 'glass'], ['Food', 'restaurants', 'chef'], ['Stations', 'train station', 'train'], ['Supermarket', 'supermarket', 'cart'], ['Pharmacy', 'pharmacy', 'plus']];
const MODES = [['drive', 'Car', 'car'], ['transit', 'Public transport', 'train'], ['walk', 'Walk', 'users'], ['bike', 'Cycle', 'route']];
const PTV_TYPE = { HEAVY_RAIL: 0, RAIL: 0, COMMUTER_TRAIN: 0, SUBWAY: 0, TRAM: 1, LIGHT_RAIL: 1, BUS: 2, INTERCITY_BUS: 2 };

let lib = null;
let map = null;

async function loadLib() {
  if (lib) return lib;
  if (!document.querySelector(`link[href="${LIB}maplibre-gl.css"]`)) document.head.append(h('link', { rel: 'stylesheet', href: `${LIB}maplibre-gl.css` }));
  lib = await import(`${LIB}maplibre-gl.js`);
  return lib;
}

// Google's encoded polyline -> [[lng, lat], ...]
export function decodePolyline(str) {
  const out = [];
  let i = 0; let lat = 0; let lng = 0;
  while (i < str.length) {
    for (const which of [0, 1]) {
      let shift = 0; let result = 0; let b;
      do { b = str.charCodeAt(i++) - 63; result |= (b & 0x1f) << shift; shift += 5; } while (b >= 0x20 && i < str.length);
      const d = result & 1 ? ~(result >> 1) : result >> 1;
      if (which === 0) lat += d; else lng += d;
    }
    out.push([lng / 1e5, lat / 1e5]);
  }
  return out;
}

const fmtDist = (m) => (m >= 1000 ? `${(m / 1000).toFixed(m >= 10000 ? 0 : 1)} km` : `${Math.round(m / 10) * 10} m`);
const fmtMin = (n) => (n >= 60 ? `${Math.floor(n / 60)} h ${n % 60 ? `${n % 60} min` : ''}`.trim() : `${n} min`);
const hhmm = (iso) => (iso ? new Date(iso).toLocaleTimeString('en-AU', { hour: 'numeric', minute: '2-digit' }) : '');
const ll = (p) => (p && Number.isFinite(p.lat) && Number.isFinite(p.lng) ? `${p.lat},${p.lng}` : '');
const query = () => new URLSearchParams((location.hash.split('?')[1]) || '');

function satelliteStyle() {
  return {
    version: 8,
    sources: { sat: { type: 'raster', tiles: [`${location.origin}/api/v1/travel/tiles/satellite/{z}/{x}/{y}`], tileSize: 256, maxzoom: 20, attribution: 'Imagery © Google' } },
    layers: [{ id: 'sat', type: 'raster', source: 'sat' }],
  };
}

export async function renderMaps(main) {
  const q0 = query();
  const cook = canIn(state.household, 'cook');
  const features = (state.me && state.me.features) || {};
  const prefs = (await kvGet('maps:prefs')) || { style: 'standard', transit: true };
  let saved = [];
  let markers = [];
  let recent = (await kvGet('maps:recent')) || [];

  const mapEl = h('div', { class: 'ch-map' });
  const panel = h('div', { class: 'ch-map-panel' });
  const layersBtn = h('button', { type: 'button', class: 'ch-map-btn', title: 'Layers', onclick: (e) => layersMenu(e.currentTarget) }, icon('grid'), h('span', null, 'Layers'));
  const locate = h('button', { type: 'button', class: 'ch-map-btn round', title: 'Where am I', onclick: () => whereAmI(true) }, icon('pin'));
  main.replaceChildren(...page('Maps', h('div', { class: 'ch-map-page' }, mapEl, panel, h('div', { class: 'ch-map-tools' }, layersBtn), h('div', { class: 'ch-map-tools bottom' }, locate))));

  // ----- Map -----
  let maplibre;
  try { maplibre = await loadLib(); } catch (e) { mapEl.replaceChildren(h('p', { class: 'muted ch-map-err' }, `The map couldn't load: ${e.message}`)); }
  if (map) { try { map.remove(); } catch { /* gone */ } map = null; }
  const home = () => saved.find((p) => p.list === '_home');
  const work = () => saved.find((p) => p.list === '_work');
  if (maplibre) {
    map = new maplibre.Map({ container: mapEl, style: styleFor(prefs.style), center: [HOME_AT.lng, HOME_AT.lat], zoom: 13, attributionControl: { compact: true } });
    map.addControl(new maplibre.NavigationControl({ showCompass: true }), 'bottom-right');
    map.on('style.load', () => { transitLayer(prefs.transit); drawRoute(currentRoute); });
  }
  function styleFor(name) { const s = STYLES[name] || STYLES.standard; return s.satellite ? satelliteStyle() : s.url; }
  const center = () => (map ? map.getCenter() : { lat: HOME_AT.lat, lng: HOME_AT.lng });

  function transitLayer(on) {
    if (!map || !map.getStyle()) return;
    for (const l of map.getStyle().layers || []) {
      if (l.type !== 'line' || !/rail|transit/i.test(l.id)) continue;
      try { map.setPaintProperty(l.id, 'line-color', on ? '#0e7490' : null); map.setPaintProperty(l.id, 'line-width', on ? 2.6 : null); } catch { /* not a styled line */ }
    }
  }

  function layersMenu(anchor) {
    menu(anchor, [
      ...Object.entries(STYLES).map(([k, s]) => ({ label: s.label, icon: prefs.style === k ? 'check' : null, onclick: () => setStyle(k) })),
      'sep',
      { label: 'Train and tram lines', icon: prefs.transit ? 'check' : null, onclick: () => { prefs.transit = !prefs.transit; kvSet('maps:prefs', prefs); transitLayer(prefs.transit); } },
      { label: 'Traffic (iPhone app)', icon: 'car', onclick: () => toast('Live traffic shows in the iPhone app\'s Maps tab.') },
    ]);
  }
  function setStyle(k) {
    if (k === 'satellite' && !features.maps) { toast('Satellite needs Google Maps set up (Settings › Maps and trains).'); return; }
    prefs.style = k; kvSet('maps:prefs', prefs);
    if (map) map.setStyle(styleFor(k));
  }

  function clearMarkers() { for (const m of markers) m.remove(); markers = []; }
  function pin(p, cls, onclick) {
    if (!maplibre || !map || !Number.isFinite(p.lat)) return null;
    const el = h('button', { type: 'button', class: `ch-pin ${cls || ''}`, title: p.name, onclick: (e) => { e.stopPropagation(); onclick && onclick(); } }, icon('pin'));
    const m = new maplibre.Marker({ element: el, anchor: 'bottom' }).setLngLat([p.lng, p.lat]).addTo(map);
    markers.push(m);
    return m;
  }
  function fit(points, pad = 80) {
    if (!map || !maplibre) return;
    const pts = points.filter((p) => Number.isFinite(p.lat));
    if (!pts.length) return;
    if (pts.length === 1) { map.flyTo({ center: [pts[0].lng, pts[0].lat], zoom: Math.max(map.getZoom(), 15) }); return; }
    const b = new maplibre.LngLatBounds();
    for (const p of pts) b.extend([p.lng, p.lat]);
    map.fitBounds(b, { padding: { top: pad, bottom: pad, right: pad, left: innerWidth > 760 ? 440 : pad }, maxZoom: 16 });
  }
  let currentRoute = null;
  function drawRoute(route) {
    currentRoute = route;
    if (!map || !map.isStyleLoaded()) return;
    if (map.getLayer('route')) map.removeLayer('route');
    if (map.getLayer('route-case')) map.removeLayer('route-case');
    if (map.getSource('route')) map.removeSource('route');
    if (!route || !route.polyline) return;
    const coords = decodePolyline(route.polyline);
    map.addSource('route', { type: 'geojson', data: { type: 'Feature', geometry: { type: 'LineString', coordinates: coords } } });
    map.addLayer({ id: 'route-case', type: 'line', source: 'route', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#ffffff', 'line-width': 9 } });
    map.addLayer({ id: 'route', type: 'line', source: 'route', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#0e7490', 'line-width': 5 } });
    fit(coords.filter((_, i) => i % Math.ceil(coords.length / 40) === 0 || i === coords.length - 1).map(([lng, lat]) => ({ lat, lng })));
  }

  let here = null;
  let hereMarker = null;
  function whereAmI(fly) {
    if (!navigator.geolocation) { toast('This browser can\'t share its location.'); return Promise.resolve(null); }
    return new Promise((resolve) => navigator.geolocation.getCurrentPosition((pos) => {
      here = { lat: pos.coords.latitude, lng: pos.coords.longitude, name: 'Your location' };
      if (maplibre && map) {
        if (hereMarker) hereMarker.remove();
        hereMarker = new maplibre.Marker({ element: h('div', { class: 'ch-here' }) }).setLngLat([here.lng, here.lat]).addTo(map);
        if (fly) map.flyTo({ center: [here.lng, here.lat], zoom: 15 });
      }
      resolve(here);
    }, () => { if (fly) toast('Location is off for this site.'); resolve(null); }, { enableHighAccuracy: true, timeout: 8000, maximumAge: 60000 }));
  }

  // ----- Saved places -----
  async function loadSaved() {
    const key = `places:${state.household}`;
    const cached = await kvGet(key);
    if (cached) saved = cached;
    try { saved = (await api('GET', `/api/v1/places?household=${state.household}`)).places; kvSet(key, saved); } catch { /* offline: cached copy */ }
  }
  const lists = () => [...new Set(saved.filter((p) => !p.list.startsWith('_')).map((p) => p.list))].sort((a, b) => (a === 'Favourites' ? -1 : b === 'Favourites' ? 1 : a.localeCompare(b)));
  async function savePlace(p, list) {
    try {
      const r = await api('POST', '/api/v1/places', { household: state.household, list, placeId: p.id || p.placeId || '', name: p.name, address: p.address || '', lat: p.lat, lng: p.lng });
      saved = saved.filter((x) => !(list.startsWith('_') && x.list === list)).concat(r.place);
      kvSet(`places:${state.household}`, saved);
      toast(list === '_home' ? 'Set as Home' : list === '_work' ? 'Set as Work' : `Saved to ${list}`);
    } catch (e) { fail(e); }
  }
  function saveMenu(anchor, p) {
    menu(anchor, [
      ...(lists().length ? lists() : ['Favourites']).map((l) => ({ label: l, icon: l === 'Favourites' ? 'heart' : 'list', onclick: () => savePlace(p, l) })),
      { label: 'New list…', icon: 'plus', onclick: async () => { const n = await prompt('New list', { label: 'Name', placeholder: 'Coffee, Hikes…', ok: 'Save here' }); if (n && n.trim()) savePlace(p, n.trim()); } },
      'sep',
      { label: 'Set as Home', icon: 'pin', onclick: () => savePlace(p, '_home') },
      { label: 'Set as Work', icon: 'briefcase', onclick: () => savePlace(p, '_work') },
    ]);
  }
  function remember(p) {
    recent = [{ id: p.id || p.placeId || '', name: p.name, address: p.address || '', lat: p.lat, lng: p.lng }, ...recent.filter((r) => r.name !== p.name)].slice(0, 8);
    kvSet('maps:recent', recent);
  }

  // ----- Panels -----
  const searchBox = h('input', { class: 'ch-input', type: 'search', placeholder: 'Search places', 'aria-label': 'Search places', autocomplete: 'off' });
  // Suggestions while typing: your saved and recent places first, then Google's (one session
  // token per search, so only the place you open is billed).
  const suggestBox = h('div', { class: 'ch-map-suggest', role: 'listbox', hidden: true });
  let session = '';
  let typing = 0;
  let pick = -1;
  const newSession = () => { session = (crypto.randomUUID ? crypto.randomUUID() : String(Math.random()).slice(2)).replace(/[^\w-]/g, ''); };
  const hideSuggest = () => { suggestBox.hidden = true; suggestBox.replaceChildren(); pick = -1; };
  function showSuggest(items) {
    pick = -1;
    if (!items.length) { hideSuggest(); return; }
    suggestBox.replaceChildren(...items.map((p) => h('button', { type: 'button', class: 'ch-msug', role: 'option',
      onmousedown: (e) => e.preventDefault(),
      onclick: () => { hideSuggest(); searchBox.value = p.name; searchBox.blur(); openPlace(p, { session: p.local ? '' : session }); newSession(); } },
    icon(p.local ? (p.list ? 'heart' : 'clock') : 'pin'), h('span', null, h('b', null, p.name), p.address ? h('small', { class: 'muted' }, p.address) : null))));
    suggestBox.hidden = false;
  }
  searchBox.addEventListener('input', () => {
    const q = searchBox.value.trim();
    clearTimeout(typing);
    if (q.length < 2) { hideSuggest(); return; }
    const low = q.toLowerCase();
    const seen = new Set();
    const local = [...saved.map((p) => ({ ...p, local: true })), ...recent.map((p) => ({ ...p, local: true }))]
      .filter((p) => `${p.name} ${p.address || ''}`.toLowerCase().includes(low) && !seen.has(p.name) && seen.add(p.name)).slice(0, 3);
    showSuggest(local);
    if (q.length < 3 || !features.maps) return;
    if (!session) newSession();
    typing = setTimeout(async () => {
      try {
        const c = center();
        const r = await api('GET', `/api/v1/travel/suggest?q=${encodeURIComponent(q)}&near=${c.lat.toFixed(3)},${c.lng.toFixed(3)}&session=${session}`);
        if (searchBox.value.trim() !== q) return;
        const ids = new Set(local.map((p) => p.placeId || p.id).filter(Boolean));
        showSuggest([...local, ...r.places.filter((p) => !ids.has(p.id))]);
      } catch { /* keep what is shown */ }
    }, 250);
  });
  searchBox.addEventListener('blur', () => setTimeout(hideSuggest, 150));
  searchBox.addEventListener('keydown', (e) => {
    const opts = [...suggestBox.children];
    if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && opts.length && !suggestBox.hidden) {
      e.preventDefault();
      pick = (pick + (e.key === 'ArrowDown' ? 1 : -1) + opts.length) % opts.length;
      opts.forEach((o, i) => o.classList.toggle('on', i === pick));
      return;
    }
    if (e.key === 'Escape') { hideSuggest(); return; }
    if (e.key === 'Enter') { e.preventDefault(); if (pick >= 0 && opts[pick]) { opts[pick].click(); return; } hideSuggest(); search(searchBox.value); }
  });
  const searchRow = h('div', { class: 'ch-map-search' }, icon('search'), searchBox, suggestBox);

  function showHome() {
    drawRoute(null);
    clearMarkers();
    for (const p of saved) pin(p, p.list.startsWith('_') ? 'home' : 'saved', () => openPlace(p));
    const hm = home(); const wk = work();
    const chips = h('div', { class: 'ch-map-chips' },
      h('button', { type: 'button', class: 'ch-mchip', onclick: () => (hm ? directions(null, hm) : toast('Open a place and choose Save › Set as Home')) }, icon('pin'), 'Home'),
      h('button', { type: 'button', class: 'ch-mchip', onclick: () => (wk ? directions(null, wk) : toast('Open a place and choose Save › Set as Work')) }, icon('briefcase'), 'Work'),
      CHIPS.map(([label, term, ic]) => h('button', { type: 'button', class: 'ch-mchip', onclick: () => search(term, label) }, icon(ic), label)));
    const listCards = lists().map((l) => h('button', { type: 'button', class: 'ch-mlist', onclick: () => showList(l) },
      icon(l === 'Favourites' ? 'heart' : 'list'), h('b', null, l), h('span', { class: 'muted small' }, `${saved.filter((p) => p.list === l).length} places`)));
    panel.replaceChildren(searchRow, chips,
      h('div', { class: 'ch-map-body' },
        h('button', { type: 'button', class: 'btn ch-map-dir', onclick: () => directions(null, null) }, icon('route'), 'Directions'),
        listCards.length ? h('section', null, h('h3', { class: 'ch-map-h' }, 'Saved'), h('div', { class: 'ch-mlists' }, listCards)) : h('p', { class: 'muted small' }, 'Save places to lists (Favourites, Coffee, Hikes…) from a place\'s card.'),
        tripLists(),
        h('button', { type: 'button', class: 'ch-mrow', onclick: showVisited }, h('span', { class: 'ch-mrow-ic' }, icon('history')), h('span', { class: 'ch-grow' }, h('b', null, 'Places you\'ve been'), h('span', { class: 'muted small' }, 'From your past trips'))),
        recent.length ? h('section', null, h('h3', { class: 'ch-map-h' }, 'Recent'), recent.map((p) => row(p, 'history', () => openPlace(p)))) : null));
  }
  function row(p, ic, onclick, extra) {
    return h('button', { type: 'button', class: 'ch-mrow', onclick }, h('span', { class: 'ch-mrow-ic' }, icon(ic)), h('span', { class: 'ch-grow' }, h('b', null, p.name), p.address || p.type ? h('span', { class: 'muted small' }, [p.type, p.address].filter(Boolean).join(' · ')) : null), extra || null);
  }
  const back = (fn) => h('button', { type: 'button', class: 'icon-btn', title: 'Back', onclick: fn }, icon('left'));

  // Each upcoming trip is a list of its own: the places in its plan.
  function tripLists() {
    const box = h('section');
    (async () => {
      let trips = await kvGet(`trips:${state.household}`);
      if (!trips) { try { trips = (await api('GET', `/api/v1/trips?household=${state.household}`)).trips; } catch { trips = []; } }
      const now = today();
      const up = trips.filter((t) => t.start && (t.end || t.start) >= now).sort((a, b) => a.start.localeCompare(b.start)).slice(0, 4);
      if (!up.length) return;
      box.replaceChildren(h('h3', { class: 'ch-map-h' }, 'Trips'), h('div', { class: 'ch-mlists' }, up.map((t) => h('button', { type: 'button', class: 'ch-mlist trip', onclick: () => showTrip(t) }, icon('plane'), h('b', null, t.name), h('span', { class: 'muted small' }, `${t.stops || 0} in the plan`)))));
    })();
    return box;
  }
  async function showTrip(t) {
    let d = await kvGet(`trip:${t.id}`);
    try { d = await api('GET', `/api/v1/trips/${t.id}`); } catch { /* cached */ }
    const pts = ((d && d.stops) || []).filter((s) => s.place && Number.isFinite(s.place.lat)).map((s) => ({ ...s.place, name: s.title || s.place.name, day: s.day, time: s.time }));
    clearMarkers();
    pts.forEach((p) => pin(p, 'trip', () => openPlace(p)));
    fit(pts);
    panel.replaceChildren(h('div', { class: 'ch-map-head' }, back(showHome), h('h2', null, t.name), h('a', { class: 'small', href: `#/trips/${t.id}/map` }, 'Open trip')),
      h('div', { class: 'ch-map-body' }, pts.length ? pts.map((p) => row(p, 'pin', () => openPlace(p), p.day ? h('span', { class: 'muted small' }, p.day.slice(5)) : null)) : h('p', { class: 'muted small' }, 'No places in this trip\'s plan yet.')));
  }
  // Visited: the places in past trips' plans, as one personal map.
  async function showVisited() {
    panel.replaceChildren(h('div', { class: 'ch-map-head' }, back(showHome), h('h2', null, 'Places you\'ve been')), h('div', { class: 'ch-map-body' }, h('p', { class: 'muted small' }, 'Loading…')));
    let trips = await kvGet(`trips:${state.household}`);
    try { trips = (await api('GET', `/api/v1/trips?household=${state.household}`)).trips; } catch { /* cached */ }
    const now = today();
    const past = (trips || []).filter((t) => t.start && (t.end || t.start) < now).sort((a, b) => b.start.localeCompare(a.start)).slice(0, 12);
    const groups = [];
    for (const t of past) {
      let d = await kvGet(`trip:${t.id}`);
      if (!d) { try { d = await api('GET', `/api/v1/trips/${t.id}`); } catch { d = null; } }
      const pts = ((d && d.stops) || []).filter((x) => x.place && Number.isFinite(x.place.lat)).map((x) => ({ ...x.place, name: x.title || x.place.name }));
      if (!pts.length && t.place && Number.isFinite(t.place.lat)) pts.push({ ...t.place, name: t.place.name || t.name });
      if (pts.length) groups.push([t, pts]);
    }
    clearMarkers();
    const all = groups.flatMap(([, pts]) => pts);
    all.forEach((p) => pin(p, 'trip', () => openPlace(p)));
    fit(all);
    panel.lastChild.replaceChildren(...(groups.length ? groups.map(([t, pts]) => h('section', null, h('h3', { class: 'ch-map-h' }, `${t.name} · ${t.start.slice(0, 4)}`), pts.map((p) => row(p, 'pin', () => openPlace(p))))) : [h('p', { class: 'muted small' }, 'Past trips with places in their plan show here.')]));
  }

  function showList(l) {
    const pts = saved.filter((p) => p.list === l);
    clearMarkers();
    pts.forEach((p) => pin(p, 'saved', () => openPlace(p)));
    fit(pts);
    panel.replaceChildren(h('div', { class: 'ch-map-head' }, back(showHome), h('h2', null, l)),
      h('div', { class: 'ch-map-body' }, pts.map((p) => row(p, l === 'Favourites' ? 'heart' : 'pin', () => openPlace(p)))));
  }

  async function search(term, label) {
    term = String(term || '').trim();
    if (term.length < 2) return;
    searchBox.value = label ? `${label} nearby` : term;
    panel.replaceChildren(searchRow, h('div', { class: 'ch-map-body' }, h('p', { class: 'muted small' }, 'Searching…')));
    try {
      const c = center();
      const r = await api('GET', `/api/v1/travel/places?q=${encodeURIComponent(term)}&near=${c.lat},${c.lng}`);
      clearMarkers();
      r.places.forEach((p) => pin(p, 'result', () => openPlace(p)));
      fit(r.places);
      panel.replaceChildren(searchRow, h('div', { class: 'ch-map-head' }, back(showHome), h('h2', null, label || term)),
        h('div', { class: 'ch-map-body' }, r.places.length ? r.places.map((p) => row(p, 'pin', () => openPlace(p))) : h('p', { class: 'muted small' }, 'Nothing found.'),
          r.source !== 'google' ? h('p', { class: 'muted small' }, 'Only towns and cities can be found until Google Maps is set up.') : null));
    } catch (e) { panel.replaceChildren(searchRow, h('div', { class: 'ch-map-body' }, h('p', { class: 'muted' }, e.message))); }
  }

  async function openPlace(p, { session: sess = '' } = {}) {
    remember(p);
    clearMarkers();
    pin(p, 'open', null);
    if (map && Number.isFinite(p.lat)) map.flyTo({ center: [p.lng, p.lat], zoom: Math.max(map.getZoom(), 15), offset: [innerWidth > 760 ? 200 : 0, innerWidth > 760 ? 0 : -120] });
    const mine = saved.filter((s) => (p.id || p.placeId) && (s.placeId === (p.id || p.placeId)));
    const note = mine.find((s) => s.note);
    const card = h('div', { class: 'ch-map-body' }, h('p', { class: 'muted small' }, 'Loading…'));
    const base = (d) => {
      const photo = d.photos && d.photos[0];
      return [
        photo ? h('figure', { class: 'ch-mphoto' }, h('img', { src: `/api/v1/travel/photo?name=${encodeURIComponent(photo.name)}&w=800`, alt: '' }), photo.by ? h('figcaption', null, `Photo: ${photo.by}`) : null) : null,
        h('div', { class: 'ch-mtitle' }, h('h2', null, d.name),
          h('div', { class: 'muted small' }, [d.rating ? `★ ${d.rating.toFixed(1)} (${d.ratings})` : null, d.type, d.price].filter(Boolean).join(' · ')),
          d.openNow != null ? h('div', null, h('span', { class: `ch-open ${d.openNow ? 'yes' : 'no'}` }, d.openNow ? 'Open now' : 'Closed now')) : null),
        h('div', { class: 'ch-mbtns' },
          h('button', { type: 'button', class: 'btn primary', onclick: () => directions(null, d) }, icon('route'), 'Directions'),
          cook ? h('button', { type: 'button', class: 'btn', onclick: (e) => saveMenu(e.currentTarget, d) }, icon(mine.length ? 'heart' : 'heart'), mine.length ? `Saved (${mine.map((m) => m.list.replace(/^_/, '')).join(', ')})` : 'Save') : null,
          cook ? h('button', { type: 'button', class: 'btn', onclick: (e) => addToTrip(e.currentTarget, d) }, icon('plane'), 'Add to trip') : null,
          h('button', { type: 'button', class: 'btn', onclick: () => sendToPhone(d) }, icon('share'), 'Send to iPhone')),
        h('div', { class: 'ch-mfacts' },
          d.address ? h('div', null, icon('pin'), h('span', null, d.address)) : null,
          d.hours && d.hours.length ? h('details', null, h('summary', null, icon('clock'), h('span', null, 'Opening hours')), h('ul', null, d.hours.map((x) => h('li', null, x)))) : null,
          d.phone ? h('div', null, icon('note'), h('a', { href: `tel:${d.phone.replace(/\s/g, '')}` }, d.phone)) : null,
          d.website ? h('div', null, icon('link'), h('a', { href: d.website, target: '_blank', rel: 'noopener' }, d.website.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, ''))) : null,
          d.google ? h('div', null, icon('globe'), h('a', { href: d.google, target: '_blank', rel: 'noopener' }, 'Open in Google Maps')) : null),
        note || mine.length ? h('section', { class: 'ch-mnote' }, h('h3', { class: 'ch-map-h' }, 'Your note'),
          h('textarea', { class: 'ch-input', rows: 2, placeholder: 'Add a note (kept in Satchel)', value: (note && note.note) || '', onchange: async (e) => { const m = note || mine[0]; try { const r = await api('PUT', `/api/v1/places/${m.id}`, { note: e.target.value }); saved = saved.map((x) => (x.id === m.id ? r.place : x)); kvSet(`places:${state.household}`, saved); toast('Note saved'); } catch (er) { fail(er); } } })) : null,
      ];
    };
    panel.replaceChildren(h('div', { class: 'ch-map-head' }, back(showHome)), card);
    card.replaceChildren(...base({ ...p, photos: [] }));
    const pid = p.id || p.placeId;
    if (pid && features.maps) {
      try {
        const r = await api('GET', `/api/v1/travel/place?id=${encodeURIComponent(pid)}${sess ? `&session=${sess}` : ''}`);
        card.replaceChildren(...base(r.place));
        if (!Number.isFinite(p.lat) && Number.isFinite(r.place.lat)) { // picked from suggestions: no position until now
          clearMarkers(); pin(r.place, 'open', null);
          if (map) map.flyTo({ center: [r.place.lng, r.place.lat], zoom: Math.max(map.getZoom(), 15), offset: [innerWidth > 760 ? 200 : 0, innerWidth > 760 ? 0 : -120] });
          remember(r.place);
        }
      } catch { /* keep the basic card */ }
    }
  }

  async function addToTrip(anchor, p) {
    let trips = await kvGet(`trips:${state.household}`);
    if (!trips) { try { trips = (await api('GET', `/api/v1/trips?household=${state.household}`)).trips; } catch (e) { fail(e); return; } }
    const now = today();
    const up = trips.filter((t) => !t.start || (t.end || t.start) >= now).slice(0, 8);
    if (!up.length) { toast('No upcoming trips. Plan one in Trips first.'); return; }
    menu(anchor, up.map((t) => ({ label: t.name, icon: 'plane', onclick: async () => {
      try { await api('POST', `/api/v1/trips/${t.id}/stops`, { kind: 'activity', title: p.name, day: t.start || null, place: { name: p.name, address: p.address || '', lat: p.lat, lng: p.lng, id: p.id || p.placeId || '' } }); toast(`Added to ${t.name}`); } catch (e) { fail(e); }
    } })));
  }

  async function sendToPhone(p) {
    const link = `${location.origin}/#/maps?place=${encodeURIComponent(p.id || p.placeId || '')}&name=${encodeURIComponent(p.name)}&at=${ll(p)}`;
    if (features.howl) {
      try { await api('POST', '/api/v1/maps/send', { name: p.name, address: p.address || '', link }); toast('Sent to your iPhone'); return; } catch (e) { fail(e); return; }
    }
    try { await navigator.clipboard.writeText(link); toast('Link copied'); } catch { toast(link); }
  }

  // ----- Directions -----
  async function directions(from, to) {
    let mode = prefs.mode || 'drive';
    let when = 'now';
    from = from || home() || null;
    const fromBtn = h('button', { type: 'button', class: 'ch-mfield' });
    const toBtn = h('button', { type: 'button', class: 'ch-mfield' });
    const setF = () => fromBtn.replaceChildren(icon('pin'), h('span', null, from ? from.name : 'Choose start'));
    const setT = () => toBtn.replaceChildren(icon('pin'), h('span', null, to ? to.name : 'Choose destination'));
    setF(); setT();
    const pickPlace = async (title) => {
      const input = h('input', { class: 'ch-input', type: 'search', placeholder: 'Search, or pick a saved place' });
      const list = h('div', { class: 'ch-mpick' });
      let chosen = null;
      const show = (places) => list.replaceChildren(...places.map((p) => h('button', { type: 'button', class: 'ch-mrow', onclick: () => { chosen = p; closeDlg(); } }, h('span', { class: 'ch-mrow-ic' }, icon('pin')), h('span', { class: 'ch-grow' }, h('b', null, p.name), h('span', { class: 'muted small' }, p.address || '')))));
      const quick = [here || { name: 'Your location', locate: true }, ...saved.filter((s) => s.list.startsWith('_')).map((s) => ({ ...s, name: s.list === '_home' ? `Home · ${s.name}` : `Work · ${s.name}` })), ...saved.filter((s) => !s.list.startsWith('_')).slice(0, 8), ...recent.slice(0, 4)];
      show(quick);
      input.addEventListener('keydown', async (e) => { if (e.key !== 'Enter') return; e.preventDefault(); const c = center(); try { show((await api('GET', `/api/v1/travel/places?q=${encodeURIComponent(input.value)}&near=${c.lat},${c.lng}`)).places); } catch (er) { fail(er); } });
      let closeDlg = () => {};
      await dialog(title, h('div', null, input, list), [{ label: 'Cancel', value: null }], { onOpen: (d) => { closeDlg = () => d.close(); } });
      if (chosen && chosen.locate) chosen = await whereAmI(false);
      return chosen;
    };
    fromBtn.onclick = async () => { const p = await pickPlace('From'); if (p) { from = p; setF(); run(); } };
    toBtn.onclick = async () => { const p = await pickPlace('To'); if (p) { to = p; setT(); run(); } };
    const swap = h('button', { type: 'button', class: 'icon-btn', title: 'Swap', onclick: () => { [from, to] = [to, from]; setF(); setT(); run(); } }, '⇅');
    const modes = h('div', { class: 'ch-map-chips' });
    const drawModes = () => modes.replaceChildren(...MODES.map(([k, l, ic]) => h('button', { type: 'button', class: `ch-mchip${k === mode ? ' on' : ''}`, onclick: () => { mode = k; prefs.mode = k; kvSet('maps:prefs', prefs); drawModes(); run(); } }, icon(ic), l)));
    drawModes();
    const whenSel = h('select', { class: 'ch-select small', onchange: () => { when = whenSel.value; at.hidden = when === 'now'; run(); } }, [['now', 'Leave now'], ['leave', 'Leave at'], ['arrive', 'Arrive by']].map(([v, l]) => h('option', { value: v }, l)));
    const at = h('input', { class: 'ch-input small', type: 'datetime-local', hidden: true, onchange: () => run() });
    const out = h('div', { class: 'ch-map-body' });
    panel.replaceChildren(h('div', { class: 'ch-map-head' }, back(showHome), h('h2', null, 'Directions')),
      h('div', { class: 'ch-mdir' }, h('div', { class: 'ch-mdir-fields' }, fromBtn, toBtn), swap), modes, h('div', { class: 'ch-mwhen' }, whenSel, at), out);

    async function run() {
      if (!from && !here) from = await whereAmI(false);
      setF();
      if (!from || !to) { out.replaceChildren(h('p', { class: 'muted small' }, 'Choose where from and where to.')); return; }
      if (!features.maps) { out.replaceChildren(h('p', { class: 'muted small' }, 'Directions need Google Maps set up (Settings › Maps and trains).')); return; }
      clearMarkers(); pin(from, 'home', null); pin(to, 'open', null);
      out.replaceChildren(h('p', { class: 'muted small' }, 'Finding routes…'));
      const qs = new URLSearchParams({ from: ll(from), to: ll(to), mode });
      if (when !== 'now' && at.value) { qs.set('at', new Date(at.value).toISOString()); if (when === 'arrive') qs.set('arrive', '1'); }
      let routes;
      try { routes = (await api('GET', `/api/v1/travel/route?${qs}`)).routes; } catch (e) { out.replaceChildren(h('p', { class: 'muted' }, e.message)); return; }
      if (!routes.length) { out.replaceChildren(h('p', { class: 'muted small' }, 'No route found.')); drawRoute(null); return; }
      let pick = 0;
      const draw = () => {
        const r = routes[pick];
        drawRoute(r);
        out.replaceChildren(
          ...routes.map((x, i) => h('button', { type: 'button', class: `ch-mroute${i === pick ? ' on' : ''}`, onclick: () => { pick = i; draw(); } },
            h('div', { class: 'ch-mroute-top' }, h('b', null, fmtMin(x.minutes)), h('span', { class: 'muted small' }, x.leaves ? `${hhmm(x.leaves)} – ${hhmm(x.arrives)}` : fmtDist(x.meters))),
            h('div', { class: 'ch-mlegs' }, x.steps.map((s, j) => [j ? h('span', { class: 'muted' }, '›') : null, s.mode === 'transit'
              ? h('span', { class: 'ch-line', style: { background: s.color || '#475569', color: s.textColor || '#fff' } }, s.line || s.vehicleName)
              : h('span', { class: 'muted small' }, `${s.mode === 'walk' ? '🚶' : s.mode === 'bicycle' ? '🚲' : '🚗'} ${s.minutes} min`)])))),
          h('h3', { class: 'ch-map-h' }, 'Steps'),
          ...stepsOf(r),
          h('div', { class: 'ch-mbtns' },
            cook ? h('button', { type: 'button', class: 'btn', onclick: (e) => addToTrip(e.currentTarget, to) }, icon('plane'), 'Add to trip') : null,
            h('button', { type: 'button', class: 'btn', onclick: () => sendToPhone(to) }, icon('share'), 'Send to iPhone')));
      };
      draw();
    }
    function stepsOf(r) {
      if (r.steps.every((s) => s.mode !== 'transit') && r.turns && r.turns.length) {
        return r.turns.map((t) => h('div', { class: 'ch-mstep' }, h('span', { class: 'ch-mrow-ic' }, icon('route')), h('div', { class: 'ch-grow' }, t.text, t.meters ? h('div', { class: 'muted small' }, fmtDist(t.meters)) : null)));
      }
      return r.steps.map((s) => {
        if (s.mode !== 'transit') return h('div', { class: 'ch-mstep' }, h('span', { class: 'ch-mrow-ic' }, icon(s.mode === 'drive' ? 'car' : 'users')), h('div', { class: 'ch-grow' }, `${s.mode === 'walk' ? 'Walk' : s.mode === 'bicycle' ? 'Cycle' : 'Drive'} ${s.meters ? fmtDist(s.meters) : ''}`, h('div', { class: 'muted small' }, fmtMin(s.minutes))));
        const live = h('div', { class: 'muted small' });
        if (features.ptv && PTV_TYPE[s.vehicle] != null && /victoria|metro|ptv|v\/line|yarra/i.test(`${s.agency} ${s.lineName}`)) livePtv(s, live);
        return h('div', { class: 'ch-mstep' }, h('span', { class: 'ch-line', style: { background: s.color || '#475569', color: s.textColor || '#fff' } }, s.line || s.vehicleName),
          h('div', { class: 'ch-grow' }, h('b', null, `${s.from} → ${s.to}`), h('div', { class: 'muted small' }, [s.fromText || hhmm(s.fromAt), s.headsign ? `towards ${s.headsign}` : null, `${s.stops} stops`, fmtMin(s.minutes)].filter(Boolean).join(' · ')), live));
      });
    }
    async function livePtv(s, el) {
      try {
        const type = PTV_TYPE[s.vehicle];
        const stops = (await api('GET', `/api/v1/travel/ptv/stops?q=${encodeURIComponent(s.from.replace(/ (Railway )?Station.*$/i, ''))}`)).stops.filter((x) => x.type === type);
        if (!stops.length) return;
        const all = (await api('GET', `/api/v1/travel/ptv/departures?type=${type}&stop=${stops[0].id}`)).departures;
        const head = String(s.headsign || '').toLowerCase();
        const same = all.filter((d) => d.towards && head && (head.includes(d.towards.toLowerCase()) || d.towards.toLowerCase().includes(head.split(' ')[0])));
        const deps = (same.length ? same : all).slice(0, 3);
        if (deps.length) el.replaceChildren(h('span', { class: `ch-live${deps[0].live ? '' : ' sched'}` }, deps[0].live ? 'PTV live' : 'PTV'), ` next ${deps.map((d) => `${hhmm(d.at)}${d.platform ? ` (plat ${d.platform})` : ''}`).join(', ')}`);
      } catch { /* no live times */ }
    }
    run();
  }

  // ----- Start -----
  await loadSaved();
  const hm = home();
  if (map && hm) map.jumpTo({ center: [hm.lng, hm.lat] });
  const placeId = q0.get('place');
  const at0 = (q0.get('at') || '').split(',').map(Number);
  const near = (q0.get('near') || '').split(',').map(Number);
  if (map && near.length === 2 && near.every(Number.isFinite)) map.jumpTo({ center: [near[1], near[0]], zoom: 15 });
  if (q0.get('q')) search(q0.get('q'), q0.get('label') || null);
  else if (placeId || at0.length === 2) openPlace({ id: placeId || '', name: q0.get('name') || 'Place', lat: at0[0], lng: at0[1] });
  else if (q0.get('to')) { const [lat, lng] = q0.get('to').split(',').map(Number); directions(null, { name: q0.get('name') || 'Destination', lat, lng }); }
  else showHome();
}
