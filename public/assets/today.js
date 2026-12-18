// Today: the landing page. The next trip (countdown, packing), this week's meals and what's
// coming up (bookings and trip starts). Cards stay out of it: they live only in the iPhone app.
import { h, icon, api, today, addDays, dayName, img, MEAL_LABELS } from './ui.js';
import { kvGet, kvSet, lib } from './store.js';
import { page, state, canIn, go } from './app.js';
import { fmtRange, countdown, newTrip, KINDS } from './trips.js';
import { flag } from './countries.js';
import { nightsBetween } from './packing.js';
import { awayDays } from './away.js';

const KIND = Object.fromEntries(KINDS.map(([k, l, i]) => [k, { label: l, icon: i }]));
const BOOKED = new Set(['flight', 'train', 'transit', 'car', 'stay']);
const MEAL_ORDER = Object.keys(MEAL_LABELS);

const greeting = () => { const hr = new Date().getHours(); return hr < 12 ? 'Good morning' : hr < 18 ? 'Good afternoon' : 'Good evening'; };

export async function renderToday(main) {
  const cook = canIn(state.household, 'cook');
  const tripBox = h('div', { class: 'ch-today-trip' }, h('div', { class: 'ch-card ch-skel' }));
  const mealsBox = h('div', null, h('p', { class: 'muted small' }, 'Loading…'));
  const upBox = h('div', null, h('p', { class: 'muted small' }, 'Loading…'));
  const goBox = h('div', { class: 'ch-today-go', hidden: true });
  const soon = []; // stops with a place in the next day, for "leave by"

  const sec = (ic, title, href, el, cls) => h('section', { class: `ch-card ch-today-sec ${cls || ''}` },
    h('div', { class: 'ch-today-sec-head' }, h('h2', null, icon(ic), title), href ? h('a', { class: 'small', href }, 'Open') : null), el);
  main.replaceChildren(...page('Today', h('div', { class: 'ch-page ch-today' },
    h('div', { class: 'ch-head' }, h('div', null, h('h1', null, greeting()), h('div', { class: 'muted' }, dayName(today(), { weekday: 'long', day: 'numeric', month: 'long' })))),
    tripBox,
    goBox,
    h('div', { class: 'ch-today-grid' },
      sec('calendar', 'This week\'s meals', '#/plan', mealsBox, 'meals'),
      sec('clock', 'Coming up', '#/trips', upBox, 'trips')))));

  // Trips: cached first, then fresh.
  const key = `trips:${state.household}`;
  const drawTrips = async (trips) => {
    const now = today();
    const upcoming = (trips || []).filter((t) => t.start && (t.end || t.start) >= now).sort((a, b) => a.start.localeCompare(b.start));
    const next = upcoming[0];
    if (!next) {
      tripBox.replaceChildren(h('div', { class: 'ch-card ch-today-empty' }, h('div', { class: 'ch-trip-flag' }, icon('plane')),
        h('div', { class: 'ch-grow' }, h('b', null, 'No trips planned'), h('div', { class: 'muted small' }, 'Plan one to get a packing list, a day-by-day plan and train times.')),
        cook ? h('button', { type: 'button', class: 'btn primary', onclick: async () => { const t = await newTrip(); if (t) go(`#/trips/${t.id}`); } }, icon('plus'), 'Plan a trip') : null));
    } else {
      const n = nightsBetween(next.start, next.end || next.start);
      tripBox.replaceChildren(h('a', { class: 'ch-card ch-trip-hero', href: `#/trips/${next.id}` },
        h('div', { class: 'ch-trip-hero-top' },
          h('div', { class: 'ch-trip-flag big' }, flag(next.place.country) || icon('plane')),
          h('div', { class: 'ch-grow' }, h('span', { class: 'ch-eyebrow' }, 'Next trip'), h('h2', null, next.name), h('div', { class: 'muted' }, fmtRange(next))),
          countdown(next) ? h('div', { class: 'ch-trip-count' }, countdown(next)) : null),
        next.items ? h('div', { class: 'ch-meter', title: `${next.packed} of ${next.items} packed` }, h('span', { style: { width: `${Math.round((100 * next.packed) / next.items)}%` } })) : null,
        h('div', { class: 'ch-chips-row' },
          next.items ? h('span', { class: 'ch-chip' }, icon('bag'), `${next.packed}/${next.items} packed`) : null,
          h('span', { class: 'ch-chip' }, icon('moon'), n ? `${n} night${n === 1 ? '' : 's'}` : 'Day trip'),
          next.stops ? h('span', { class: 'ch-chip' }, icon('pin'), `${next.stops} in the plan`) : null)));
    }
    // Coming up: bookings in the next three weeks from upcoming trips, plus later trips starting.
    const horizon = addDays(now, 21);
    const rows = [];
    for (const t of upcoming.slice(1, 4)) rows.push({ day: t.start, time: '', icon: 'plane', title: `${t.name} starts`, href: `#/trips/${t.id}` });
    for (const t of upcoming.slice(0, 2)) {
      let detail = await kvGet(`trip:${t.id}`);
      if (!detail) { try { detail = await api('GET', `/api/v1/trips/${t.id}`); } catch { detail = null; } }
      for (const s of (detail && detail.stops) || []) {
        if (s.day && s.time && s.day <= addDays(now, 1) && s.day >= now && s.place && Number.isFinite(s.place.lat) && !soon.some((x) => x.id === s.id)) soon.push({ ...s, trip: t });
        if (!BOOKED.has(s.kind) || !s.day || s.day < now || s.day > horizon) continue;
        rows.push({ day: s.day, time: s.time || '', icon: (KIND[s.kind] || {}).icon || 'pin', title: s.title, sub: t.name, href: `#/trips/${t.id}/bookings` });
      }
    }
    rows.sort((a, b) => (a.day + a.time).localeCompare(b.day + b.time));
    upBox.replaceChildren(rows.length
      ? h('ul', { class: 'ch-today-list' }, rows.slice(0, 7).map((r) => h('li', null, h('a', { href: r.href },
        h('span', { class: 'ch-today-when' }, h('b', null, dayName(r.day, { day: 'numeric' })), h('span', null, dayName(r.day, { month: 'short' }))),
        icon(r.icon), h('span', { class: 'ch-grow' }, h('span', null, r.title), r.sub || r.time ? h('span', { class: 'muted small' }, [r.time, r.sub].filter(Boolean).join(' · ')) : null)))))
      : h('p', { class: 'muted small' }, 'Nothing booked in the next three weeks.'));
  };
  const cached = await kvGet(key);
  if (cached) drawTrips(cached);
  api('GET', `/api/v1/trips?household=${state.household}`).then(async (r) => { kvSet(key, r.trips); await drawTrips(r.trips); drawGo(); }).catch(() => { if (!cached) drawTrips([]); });

  // Getting there: the usual commute (Home -> Work on weekdays) and "leave by" for the next
  // day's plans, from Home. Routes come from Google through Satchel (cached 10 minutes).
  async function drawGo() {
    const features = (state.me && state.me.features) || {};
    if (!features.maps) return;
    let places = await kvGet(`places:${state.household}`);
    try { places = (await api('GET', `/api/v1/places?household=${state.household}`)).places; kvSet(`places:${state.household}`, places); } catch { /* cached */ }
    const home = (places || []).find((p) => p.list === '_home');
    const work = (places || []).find((p) => p.list === '_work');
    if (!home) return;
    const ll = (p) => `${p.lat},${p.lng}`;
    const hhmm = (iso) => new Date(iso).toLocaleTimeString('en-AU', { hour: 'numeric', minute: '2-digit' });
    const cards = [];
    const wd = new Date().getDay();
    if (work && wd >= 1 && wd <= 5 && new Date().getHours() < 11) {
      try {
        const [rt] = (await api('GET', `/api/v1/travel/route?from=${ll(home)}&to=${ll(work)}&mode=transit`)).routes;
        if (rt) {
          const leg = rt.steps.find((x) => x.mode === 'transit');
          const mins = rt.leaves ? Math.round((Date.parse(rt.leaves) - Date.now()) / 60000) : null;
          cards.push(h('a', { class: 'ch-card ch-go', href: `#/maps?to=${ll(work)}&name=Work` }, icon('briefcase'),
            h('div', { class: 'ch-grow' }, h('b', null, `To work: ${rt.minutes} min`), h('div', { class: 'muted small' }, [leg ? `${leg.line || leg.vehicleName} from ${leg.from}` : null, rt.leaves ? `leaves ${hhmm(rt.leaves)}` : null].filter(Boolean).join(' · '))),
            mins != null && mins >= 0 && mins <= 60 ? h('span', { class: `ch-go-when${mins <= 10 ? ' now' : ''}` }, mins <= 1 ? 'Leave now' : `Leave in ${mins} min`) : null));
        }
      } catch { /* no route */ }
    }
    for (const s of soon.sort((a, b) => (a.day + a.time).localeCompare(b.day + b.time)).slice(0, 2)) {
      const at = new Date(`${s.day}T${s.time}`);
      if (at - Date.now() < 15 * 60000) continue;
      try {
        const [rt] = (await api('GET', `/api/v1/travel/route?from=${ll(home)}&to=${ll(s.place)}&mode=transit&arrive=1&at=${encodeURIComponent(at.toISOString())}`)).routes;
        if (!rt) continue;
        const leave = rt.leaves ? new Date(rt.leaves) : new Date(at - rt.minutes * 60000);
        const mins = Math.round((leave - Date.now()) / 60000);
        cards.push(h('a', { class: 'ch-card ch-go', href: `#/maps?to=${ll(s.place)}&name=${encodeURIComponent(s.title)}` }, icon((KIND[s.kind] || {}).icon || 'pin'),
          h('div', { class: 'ch-grow' }, h('b', null, `${s.title} at ${hhmm(at)}`), h('div', { class: 'muted small' }, `${rt.minutes} min from Home by transit · ${s.trip.name}`)),
          h('span', { class: `ch-go-when${mins <= 15 ? ' now' : ''}` }, mins <= 1 ? 'Leave now' : mins < 120 ? `Leave in ${mins} min` : `Leave by ${hhmm(leave)}`)));
      } catch { /* no route */ }
    }
    if (cards.length) { goBox.replaceChildren(...cards); goBox.hidden = false; }
  }

  // This week's meals.
  const t0 = today();
  try {
    const plans = (await api('GET', `/api/v1/plans?household=${state.household}&from=${t0}&to=${addDays(t0, 6)}`)).plans;
    const days = [...Array(7)].map((_, i) => addDays(t0, i));
    const away = await awayDays();
    const rows = days.map((d) => {
      const trip = away.get(d);
      const meals = plans.filter((p) => p.day === d).sort((a, b) => MEAL_ORDER.indexOf(a.type) - MEAL_ORDER.indexOf(b.type));
      return h('div', { class: `ch-today-day${d === t0 ? ' now' : ''}` },
        h('span', { class: 'ch-today-dname' }, d === t0 ? 'Today' : dayName(d, { weekday: 'short' })),
        trip && !plans.some((p) => p.day === d) ? h('span', { class: 'muted small' }, icon('plane'), ` Away · ${trip.name}`) : meals.length ? h('div', { class: 'ch-today-meals' }, meals.map((p) => {
          const r = p.recipe && lib.recipes.get(p.recipe);
          const title = p.title || (r ? r.name : 'Recipe');
          return h(r ? 'a' : 'span', { class: 'ch-today-meal', href: r ? `#/r/${encodeURIComponent(r.slug)}` : undefined },
            r && r.image ? h('img', { src: img(r.image), alt: '', loading: 'lazy' }) : null, h('span', null, title));
        })) : h('span', { class: 'muted small' }, '–'));
    });
    mealsBox.replaceChildren(plans.length ? h('div', { class: 'ch-today-week' }, rows) : h('p', { class: 'muted small' }, 'Nothing planned this week. ', h('a', { href: '#/plan' }, 'Open the meal planner')));
  } catch (e) { mealsBox.replaceChildren(h('p', { class: 'muted small' }, e.message)); }
}
