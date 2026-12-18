// Satchel web app: start-up, side bar and routes. Each screen lives in its own module and
// exports render(main, params).
import { h, icon, api, toast, whenSignedOut, closeMenus, fail } from './ui.js';
import { lib, loadLocal, sync, onChange, pendingLists, flushList } from './store.js';

export const state = { me: null, household: null, online: navigator.onLine };

const ROUTES = [
  [/^\/?$/, () => import('./recipes.js').then((m) => m.renderList), () => ({})],
  [/^\/favourites$/, () => import('./recipes.js').then((m) => m.renderList), () => ({ favourites: true })],
  [/^\/r\/([^/]+)$/, () => import('./recipe.js').then((m) => m.renderRecipe), (m) => ({ slug: decodeURIComponent(m[1]) })],
  [/^\/r\/([^/]+)\/edit$/, () => import('./editor.js').then((m) => m.renderEditor), (m) => ({ slug: decodeURIComponent(m[1]) })],
  [/^\/r\/([^/]+)\/cook$/, () => import('./cook.js').then((m) => m.renderCook), (m) => ({ slug: decodeURIComponent(m[1]) })],
  [/^\/new(?:\/(\w+))?$/, () => import('./create.js').then((m) => m.renderCreate), (m) => ({ tab: m[1] || 'url' })],
  [/^\/plan(?:\/(\d{4}-\d{2}-\d{2}))?$/, () => import('./plan.js').then((m) => m.renderPlan), (m) => ({ day: m[1] })],
  [/^\/plan\/rules$/, () => import('./plan.js').then((m) => m.renderRules), () => ({})],
  [/^\/lists$/, () => import('./lists.js').then((m) => m.renderLists), () => ({})],
  [/^\/lists\/([^/]+)$/, () => import('./lists.js').then((m) => m.renderList), (m) => ({ id: m[1] })],
  [/^\/cookbooks$/, () => import('./books.js').then((m) => m.renderCookbooks), () => ({})],
  [/^\/c\/([^/]+)$/, () => import('./books.js').then((m) => m.renderCookbook), (m) => ({ id: m[1] })],
  [/^\/sources$/, () => import('./sourcespage.js').then((m) => m.renderSources), () => ({})],
  [/^\/sources\/(.+)$/, () => import('./sourcespage.js').then((m) => m.renderSource), (m) => ({ src: decodeURIComponent(m[1]) })],
  [/^\/finder$/, () => import('./books.js').then((m) => m.renderFinder), () => ({})],
  [/^\/organise(?:\/(\w+))?$/, () => import('./organise.js').then((m) => m.renderOrganise), (m) => ({ tab: m[1] || 'categories' })],
  [/^\/timeline$/, () => import('./books.js').then((m) => m.renderTimeline), () => ({})],
  [/^\/cards$/, () => import('./cards.js').then((m) => m.renderCards), () => ({})],
  [/^\/cards\/([^/]+)$/, () => import('./cards.js').then((m) => m.renderCard), (m) => ({ id: m[1] })],
  [/^\/trips$/, () => import('./trips.js').then((m) => m.renderTrips), () => ({})],
  [/^\/trips\/([^/]+)(?:\/(plan|packing|info))?$/, () => import('./trips.js').then((m) => m.renderTrip), (m) => ({ id: m[1], tab: m[2] || null })],
  [/^\/settings(?:\/(\w+))?$/, () => import('./settings.js').then((m) => m.renderSettings), (m) => ({ tab: m[1] || 'account' })],
];

// Cards are kept only in the iPhone app (its Keychain), so the website doesn't list them.
const IN_APP = !!(window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.cards);
const NAV = [
  ['Trips', '#/trips', 'plane'],
  IN_APP ? ['Cards', '#/cards', 'wallet'] : null,
  'sep',
  ['Recipes', '#/', 'book'],
  ['Favourites', '#/favourites', 'heart'],
  ['Meal planner', '#/plan', 'calendar'],
  ['Shopping lists', '#/lists', 'cart'],
  ['Cookbooks', '#/cookbooks', 'list'],
  ['Sources', '#/sources', 'globe'],
  ['What can I make?', '#/finder', 'fridge'],
  ['Timeline', '#/timeline', 'history'],
  ['Organise', '#/organise', 'tag'],
  ['Settings', '#/settings', 'gear'],
];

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
  const path = location.hash.slice(1) || '/';
  const links = NAV.filter(Boolean).map((n) => {
    if (n === 'sep') return h('div', { class: 'ch-nav-sep' });
    const [label, href, ic] = n;
    const p = href.slice(1);
    const on = p === '/' ? path === '/' || path.startsWith('/r/') : path.startsWith(p);
    return h('a', { class: `ch-nav${on ? ' on' : ''}`, href }, icon(ic), h('span', null, label));
  });
  const hhs = state.me ? state.me.households : [];
  const pick = hhs.length > 1 ? h('label', { class: 'ch-hh' }, h('span', { class: 'muted small' }, 'Household'), h('select', { onchange: (e) => { state.household = e.target.value; savePrefs({ household: e.target.value }); route(); } }, hhs.map((x) => h('option', { value: x.id, selected: x.id === state.household }, x.name)))) : null;
  const books = [...lib.cookbooks.values()].filter((c) => !state.household || c.household === state.household).sort((a, b) => a.position - b.position || a.name.localeCompare(b.name));
  body.replaceChildren(
    pick,
    h('div', { class: 'ch-nav-group' }, links),
    books.length ? h('div', { class: 'ch-nav-group' }, h('div', { class: 'ch-nav-head' }, 'Cookbooks'), books.map((c) => h('a', { class: `ch-nav${path === `/c/${c.id}` ? ' on' : ''}`, href: `#/c/${c.id}` }, icon('book'), h('span', null, c.name)))) : null,
  );
}

async function route() {
  closeMenus();
  document.body.classList.remove('side-open');
  const path = location.hash.slice(1).split('?')[0] || '/';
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
      main.replaceChildren(h('div', { class: 'ch-page' }, h('h1', null, 'Something went wrong'), h('p', { class: 'muted' }, e.message || String(e)), h('a', { class: 'btn', href: '#/' }, 'Back to recipes')));
    }
    return;
  }
  main.replaceChildren(h('div', { class: 'ch-page' }, h('h1', null, 'Not found'), h('a', { href: '#/' }, 'Back to recipes')));
}

// A page frame: phone top bar (menu button + title), then the content.
export function page(title, ...content) {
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
  document.querySelector('[data-act="new"]').addEventListener('click', () => go('#/new'));
  document.querySelector('[data-act="find"]').addEventListener('click', () => { go('#/'); setTimeout(() => { const i = document.querySelector('.ch-search input'); if (i) i.focus(); }, 50); });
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
  if (!state.household) { main.replaceChildren(h('div', { class: 'ch-page' }, h('h1', null, 'No household yet'), h('p', null, 'Ask Adrian to add you to a household.'))); return; }
  if (had) route();
  try { await refresh(); } catch (e) { fail(e); }
  if (!had) route();
  onChange(() => renderSide());
  window.addEventListener('hashchange', route);
  window.addEventListener('online', async () => { state.online = true; for (const id of await pendingLists()) await flushList(id).catch(() => null); refresh().catch(() => null); });
  window.addEventListener('offline', () => { state.online = false; setSync('offline', false); });
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') refresh().catch(() => null); });
  document.addEventListener('keydown', (e) => {
    if (e.target.closest('input, textarea, select, [contenteditable]') || e.metaKey || e.altKey) return;
    if ((e.key === 'k' && e.ctrlKey) || (e.key === '/' && !e.ctrlKey)) { e.preventDefault(); document.querySelector('[data-act="find"]').click(); }
    else if (e.key === 'n' && !e.ctrlKey && canAny('editor')) { e.preventDefault(); go('#/new'); }
    else if (e.key === 'p' && !e.ctrlKey) { e.preventDefault(); go('#/plan'); }
    else if (e.key === 'l' && !e.ctrlKey) { e.preventDefault(); go('#/lists'); }
    else if (e.key === 't' && !e.ctrlKey) { e.preventDefault(); go('#/trips'); }
    else if (e.key === 'c' && !e.ctrlKey && IN_APP) { e.preventDefault(); go('#/cards'); }
  });
  for (const id of await pendingLists()) flushList(id).catch(() => null);
  // Keep this week's planned recipes for offline cooking.
  import('./plan.js').then((m) => m.keepWeekOffline && m.keepWeekOffline()).catch(() => null);
}

boot().catch((e) => { console.error(e); toast(e.message || 'Satchel could not start'); });
