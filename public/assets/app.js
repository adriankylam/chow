// Satchel web app: start-up, side bar and routes. Each screen lives in its own module and
// exports render(main, params).
import { h, icon, api, toast, whenSignedOut, closeMenus, fail, menu } from './ui.js';
import { lib, loadLocal, sync, onChange, pendingLists, flushList } from './store.js';

export const state = { me: null, household: null, online: navigator.onLine };

const ROUTES = [
  [/^\/today$/, () => import('./today.js').then((m) => m.renderToday), () => ({})],
  [/^\/?$/, () => import('./recipes.js').then((m) => m.renderList), () => ({})],
  [/^\/favourites$/, () => import('./recipes.js').then((m) => m.renderList), () => ({ favourites: true })],
  [/^\/r\/([^/]+)$/, () => import('./recipe.js').then((m) => m.renderRecipe), (m) => ({ slug: decodeURIComponent(m[1]) })],
  [/^\/r\/([^/]+)\/edit$/, () => import('./editor.js').then((m) => m.renderEditor), (m) => ({ slug: decodeURIComponent(m[1]) })],
  [/^\/r\/([^/]+)\/cook$/, () => import('./cook.js').then((m) => m.renderCook), (m) => ({ slug: decodeURIComponent(m[1]) })],
  [/^\/new(?:\/(\w+))?$/, () => import('./create.js').then((m) => m.renderCreate), (m) => ({ tab: m[1] || 'url' })],
  [/^\/plan(?:\/(\d{4}-\d{2}-\d{2}))?$/, () => import('./plan.js').then((m) => m.renderPlan), (m) => ({ day: m[1] })],
  [/^\/plan\/rules$/, () => import('./plan.js').then((m) => m.renderRules), () => ({})],
  [/^\/cookbooks$/, () => import('./books.js').then((m) => m.renderCookbooks), () => ({})],
  [/^\/c\/([^/]+)$/, () => import('./books.js').then((m) => m.renderCookbook), (m) => ({ id: m[1] })],
  [/^\/sources$/, () => import('./sourcespage.js').then((m) => m.renderSources), () => ({})],
  [/^\/sources\/(.+)$/, () => import('./sourcespage.js').then((m) => m.renderSource), (m) => ({ src: decodeURIComponent(m[1]) })],
  [/^\/finder$/, () => import('./books.js').then((m) => m.renderFinder), () => ({})],
  [/^\/organise(?:\/(\w+))?$/, () => import('./organise.js').then((m) => m.renderOrganise), (m) => ({ tab: m[1] || 'categories' })],
  [/^\/timeline$/, () => import('./books.js').then((m) => m.renderTimeline), () => ({})],
  [/^\/cards$/, () => import('./cards.js').then((m) => m.renderCards), () => ({})],
  [/^\/cards\/([^/]+)$/, () => import('./cards.js').then((m) => m.renderCard), (m) => ({ id: m[1] })],
  [/^\/flights(?:\/(stats|countries|settings))?$/, () => import('./flights.js').then((m) => m.renderFlights), (m) => ({ tab: m[1] || '' })],
  [/^\/maps$/, () => import('./maps.js').then((m) => m.renderMaps), () => ({})],
  [/^\/trips$/, () => import('./trips.js').then((m) => m.renderTrips), () => ({})],
  [/^\/trips\/([^/]+)(?:\/(plan|packing|bookings|map|share|info))?$/, () => import('./trips.js').then((m) => m.renderTrip), (m) => ({ id: m[1], tab: m[2] || null })],
  [/^\/settings(?:\/(\w+))?$/, () => import('./settings.js').then((m) => m.renderSettings), (m) => ({ tab: m[1] || 'account' })],
];

// Cards are kept only in the iPhone app (its Keychain), so the website doesn't list them.
const IN_APP = !!(window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.cards);
// Sections, each with its own accent: Trips, Cards (iPhone app only) and Meals. Meals pages
// live under #/meals/...; the old addresses (#/, #/plan, #/r/...) still work.
const SECTIONS = [
  { id: 'trips', label: 'Trips', links: [['Trips', '#/trips', 'plane', '/trips'], ['Maps', '#/maps', 'pin', '/maps'], ['Flights', '#/flights', 'globe', '/flights']] },
  IN_APP ? { id: 'cards', label: 'Cards', links: [['Cards', '#/cards', 'wallet', '/cards']] } : null,
  { id: 'meals', label: 'Meals', links: [
    ['Recipes', '#/meals', 'book', '/'],
    ['Favourites', '#/meals/favourites', 'heart', '/favourites'],
    ['Meal planner', '#/meals/plan', 'calendar', '/plan'],
    ['Cookbooks', '#/meals/cookbooks', 'list', '/cookbooks'],
  ], more: [
    ['Sources', '#/meals/sources', 'globe', '/sources'],
    ['What can I make?', '#/meals/finder', 'fridge', '/finder'],
    ['Timeline', '#/meals/timeline', 'history', '/timeline'],
    ['Organise', '#/meals/organise', 'tag', '/organise'],
  ] },
].filter(Boolean);

// #/meals/plan -> /plan, #/meals -> /. Everything else is unchanged.
export function routePath(hash = location.hash) {
  const p = hash.slice(1).split('?')[0] || '/';
  if (p === '/meals' || p === '/meals/') return '/';
  return p.startsWith('/meals/') ? p.slice(6) : p;
}
export function landing() { return `#/${(state.me && state.me.user.prefs && state.me.user.prefs.landing) || 'today'}`; }
let moreOpen = null;

const main = document.getElementById('main');
const side = document.getElementById('side');
let current = null;

export function go(hash) { if (location.hash === hash) route(); else location.hash = hash; }
export function canIn(household, min) {
  const order = ['viewer', 'cook', 'editor', 'owner'];
  const hh = (state.me && state.me.households.find((x) => x.id === household)) || null;
  return !!hh && order.indexOf(hh.role) >= order.indexOf(min);
}
export function canAny(min) { return !!state.me && state.me.households.some((x) => canIn(x.id, min)); }
export const hh = () => state.me && state.me.households.find((x) => x.id === state.household);
export const prefs = () => (state.me && state.me.user.prefs) || {};

export async function savePrefs(p) {
  state.me.user.prefs = { ...state.me.user.prefs, ...p };
  try { await api('PUT', '/api/v1/me', { prefs: p }); } catch (e) { fail(e); }
}

function renderSide() {
  const body = side.querySelector('.ch-side-body');
  const path = routePath();
  const isOn = (p) => (p === '/' ? path === '/' || path.startsWith('/r/') : path === p || path.startsWith(`${p}/`) || (p === '/cookbooks' && path.startsWith('/c/')));
  const link = ([label, href, ic, p]) => h('a', { class: `ch-nav${isOn(p) ? ' on' : ''}`, href }, icon(ic), h('span', null, label));
  const hhs = state.me ? state.me.households : [];
  const pick = hhs.length > 1 ? h('label', { class: 'ch-hh' }, h('span', { class: 'muted small' }, 'Household'), h('select', { onchange: (e) => { state.household = e.target.value; savePrefs({ household: e.target.value }); route(); } }, hhs.map((x) => h('option', { value: x.id, selected: x.id === state.household }, x.name)))) : null;
  const books = [...lib.cookbooks.values()].filter((c) => !state.household || c.household === state.household).sort((a, b) => a.position - b.position || a.name.localeCompare(b.name));
  const groups = SECTIONS.map((sec) => {
    const more = sec.more || [];
    if (moreOpen === null) moreOpen = more.some((m) => isOn(m[3]));
    return h('div', { class: `ch-nav-group ch-sec-${sec.id}` },
      h('div', { class: 'ch-nav-head' }, sec.label),
      sec.links.map(link),
      sec.id === 'meals' && books.length ? h('div', { class: 'ch-nav-sub' }, books.map((c) => h('a', { class: `ch-nav${path === `/c/${c.id}` ? ' on' : ''}`, href: `#/meals/c/${c.id}` }, icon('book'), h('span', null, c.name)))) : null,
      more.length ? h('details', { class: 'ch-nav-more', open: moreOpen || more.some((m) => isOn(m[3])), ontoggle: (e) => { moreOpen = e.target.open; } },
        h('summary', { class: 'ch-nav' }, icon('more'), h('span', null, 'More')), more.map(link)) : null);
  });
  body.replaceChildren(
    pick,
    h('div', { class: 'ch-nav-group ch-sec-today' }, link(['Today', '#/today', 'sun', '/today'])),
    ...groups,
    h('div', { class: 'ch-nav-group ch-nav-foot' }, link(['Settings', '#/settings', 'gear', '/settings'])),
  );
}

// One "New" button: a menu of what to make.
function newMenu(anchor) {
  menu(anchor, [
    canIn(state.household, 'cook') ? { label: 'Trip', icon: 'plane', onclick: () => import('./trips.js').then(async (m) => { const t = await m.newTrip(); if (t) go(`#/trips/${t.id}`); }) } : null,
    canAny('editor') ? { label: 'Recipe', icon: 'book', onclick: () => go('#/new/type') } : null,
    canAny('editor') ? { label: 'Recipe from a link', icon: 'link', onclick: () => go('#/new/url') } : null,
    IN_APP ? { label: 'Card', icon: 'wallet', onclick: () => import('./cards.js').then(async (m) => { const c = await m.editCard(null); if (c) go(`#/cards/${c.id}`); }) } : null,
  ]);
}

// Someone a trip was shared with (no household): only their shared trips, nothing else.
function guest() {
  state.guest = true;
  const body = side.querySelector('.ch-side-body');
  if (body) body.replaceChildren(h('div', { class: 'ch-nav-group ch-sec-trips' }, h('a', { class: 'ch-nav on', href: '#/trips' }, icon('plane'), h('span', null, 'Shared trips'))));
  side.querySelectorAll('.ch-side-btn').forEach((el) => { el.hidden = true; });
  const show = async () => {
    const m = /^\/trips\/([^/]+)(?:\/(plan|packing|bookings|map|share))?$/.exec(routePath());
    const t = await import('./trips.js');
    if (m) t.renderTrip(main, { id: m[1], tab: m[2] || null });
    else t.renderShared(main);
  };
  window.addEventListener('hashchange', show);
  show();
}

async function route() {
  closeMenus();
  document.body.classList.remove('side-open');
  if (!location.hash || location.hash === '#') { history.replaceState(null, '', landing()); }
  const path = routePath();
  for (const [re, load, params] of ROUTES) {
    const m = re.exec(path);
    if (!m) continue;
    const token = {};
    current = token;
    renderSide();
    try {
      const render = await load();
      if (current !== token) return;
      main.scrollTop = 0;
      await render(main, params(m));
    } catch (e) {
      console.error(e);
      main.replaceChildren(h('div', { class: 'ch-page' }, h('h1', null, 'Something went wrong'), h('p', { class: 'muted' }, e.message || String(e)), h('a', { class: 'btn', href: landing() }, 'Back to start')));
    }
    return;
  }
  main.replaceChildren(h('div', { class: 'ch-page' }, h('h1', null, 'Not found'), h('a', { href: landing() }, 'Back to start')));
}

// A page frame: phone top bar (menu button + title), then the content.
// In the iPhone app the native tab bar does the navigating, so Today, Trips, Maps and Cards have
// no menu bar on top (Meals keeps it for recipes, the plan and the rest).
const NO_BAR = /^#\/(today|trips|maps|cards|flights)(\/|$)/;
export function page(title, ...content) {
  if (document.documentElement.dataset.shell === 'ios' && NO_BAR.test(location.hash || '')) return content;
  return [
    h('div', { class: 'ch-topbar' }, h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Menu', onclick: () => document.body.classList.add('side-open') }, icon('menu')), h('span', { class: 'ch-topbar-title' }, title)),
    ...content,
  ];
}

function setSync(stateName, busy) {
  const s = document.getElementById('sync');
  if (!s) return;
  s.dataset.state = stateName;
  s.dataset.busy = busy ? '1' : '0';
  s.title = stateName === 'offline' ? 'Offline: showing the copy on this device' : busy ? 'Syncing' : 'Up to date';
}

export async function refresh() {
  setSync(navigator.onLine ? 'ok' : 'offline', true);
  try { await sync(); setSync('ok', false); } catch (e) { setSync('offline', false); if (e.status && e.status !== 0) throw e; }
}

async function boot() {
  // Shared from another app (phone share sheet): open "New recipe" with the address.
  const q = new URLSearchParams(location.search);
  const sharedUrl = q.get('share_url') || ((q.get('share_text') || '').match(/https?:\/\/\S+/) || [])[0];
  if (sharedUrl) { sessionStorage.setItem('chow:shared-url', sharedUrl); history.replaceState(null, '', '/#/new/url'); }
  whenSignedOut(() => { document.getElementById('signin').hidden = false; });
  document.querySelector('#signin button').addEventListener('click', () => location.reload());
  document.getElementById('scrim').addEventListener('click', () => document.body.classList.remove('side-open'));
  document.querySelector('[data-act="new"]').addEventListener('click', (e) => newMenu(e.currentTarget));
  document.querySelector('[data-act="find"]').addEventListener('click', () => { if (routePath() !== '/') go('#/meals'); setTimeout(() => { const i = document.querySelector('.ch-search input'); if (i) i.focus(); }, 50); });
  // Listen before the first await: the iPhone app may set the route while Satchel starts.
  window.addEventListener('hashchange', () => { if (state.me && state.household) route(); });
  const had = await loadLocal();
  const cachedMe = await import('./store.js').then((m) => m.kvGet('me'));
  try {
    state.me = await api('GET', '/api/v1/me');
    import('./store.js').then((m) => m.kvSet('me', state.me));
  } catch (e) {
    if (e.code === 'not_invited' || e.code === 'not_set_up' || e.code === 'token_rejected' || e.code === 'collar_down') {
      main.replaceChildren(h('div', { class: 'ch-page' }, h('h1', null, e.code === 'not_invited' ? 'You\'re not in yet' : 'Satchel can\'t open'), h('p', null, e.message)));
      return;
    }
    if (!cachedMe) { main.replaceChildren(h('div', { class: 'ch-page' }, h('h1', null, 'Satchel is offline'), h('p', null, 'Connect once to download your recipes to this device.'))); return; }
    state.me = cachedMe;
  }
  const p = state.me.user.prefs || {};
  state.household = (state.me.households.find((x) => x.id === p.household) || state.me.households[0] || {}).id || null;
  if (!state.household && state.me.sharedTrips) { guest(); return; }
  if (!state.household) { main.replaceChildren(h('div', { class: 'ch-page' }, h('h1', null, 'No household yet'), h('p', null, 'Ask Adrian to add you to a household.'))); return; }
  const brand = document.querySelector('.mini-brand'); if (brand) brand.href = landing();
  if (had) route();
  try { await refresh(); } catch (e) { fail(e); }
  if (!had) route();
  onChange(() => renderSide());
  window.addEventListener('online', async () => { state.online = true; for (const id of await pendingLists()) await flushList(id).catch(() => null); refresh().catch(() => null); });
  window.addEventListener('offline', () => { state.online = false; setSync('offline', false); });
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') refresh().catch(() => null); });
  let gPressed = 0;
  document.addEventListener('keydown', (e) => {
    if (e.target.closest('input, textarea, select, [contenteditable]') || e.metaKey || e.altKey) return;
    if ((e.key === 'k' && e.ctrlKey) || (e.key === '/' && !e.ctrlKey)) { e.preventDefault(); document.querySelector('[data-act="find"]').click(); }
    else if (e.key === 'n' && !e.ctrlKey) { e.preventDefault(); newMenu(document.querySelector('[data-act="new"]')); }
    else if (e.key === 'g' && !e.ctrlKey) { e.preventDefault(); gPressed = Date.now(); return; }
    else if (e.key === 't' && !e.ctrlKey && Date.now() - gPressed < 1200) { e.preventDefault(); go('#/today'); }
    else if (e.key === 'p' && !e.ctrlKey) { e.preventDefault(); go('#/meals/plan'); }
    else if (e.key === 'm' && !e.ctrlKey) { e.preventDefault(); go('#/meals'); }
    else if (e.key === 't' && !e.ctrlKey) { e.preventDefault(); go('#/trips'); }
    else if (e.key === 'c' && !e.ctrlKey && IN_APP) { e.preventDefault(); go('#/cards'); }
  });
  for (const id of await pendingLists()) flushList(id).catch(() => null);
  // Keep this week's planned recipes for offline cooking.
  import('./plan.js').then((m) => m.keepWeekOffline && m.keepWeekOffline()).catch(() => null);
}

// iPhone app: while the keyboard is up, dialogs sit just above it (see .ch-dialog in app.css).
if (window.visualViewport) {
  const vv = window.visualViewport;
  // The app's web view shrinks to sit above the keyboard (so innerHeight drops), or the keyboard
  // covers the bottom of it (so visualViewport is shorter). Either way the tab bar is hidden.
  let tallest = window.innerHeight;
  const fit = () => {
    if (document.documentElement.dataset.shell !== 'ios') return;
    tallest = Math.max(tallest, window.innerHeight);
    const covered = Math.max(0, Math.round(window.innerHeight - vv.height - vv.offsetTop));
    const keyboard = covered > 150 || window.innerHeight < tallest - 150;
    document.documentElement.style.setProperty('--ch-kb-bottom', keyboard ? `${covered + 8}px` : '110px');
  };
  window.addEventListener('resize', fit);
  document.addEventListener('focusin', () => setTimeout(fit, 350));
  document.addEventListener('focusout', () => setTimeout(fit, 350));
  vv.addEventListener('resize', fit);
  vv.addEventListener('scroll', fit);
}

boot().catch((e) => { console.error(e); toast(e.message || 'Satchel could not start'); });
