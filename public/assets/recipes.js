// Recipe list: search, filters (categories, tags, tools, foods, rating, time), sort, cards
// or a compact list. Everything runs on the copy in the browser.
import { h, icon, img, stars, closeMenus } from './ui.js';
import { lib, findRecipes, onChange, orgsOf, foodList } from './store.js';
import { page, canAny, prefs, savePrefs } from './app.js';
import { fmtMinutes } from './ingredients.js';
import { sourceGroups } from './sources.js';

const filters = { q: '', categories: [], tags: [], tools: [], foods: [], all: false, minRating: 0, maxMin: 0, source: '', sort: '' };

// A checkbox pop-over for picking several things (organisers, foods).
export function multiPick(anchor, title, options, selected, onPick) {
  closeMenus();
  const chosen = new Set(selected);
  const search = h('input', { type: 'search', placeholder: `Find ${title.toLowerCase()}…`, class: 'ch-input' });
  const list = h('div', { class: 'ch-pick-list' });
  const draw = () => {
    const q = search.value.trim().toLowerCase();
    list.replaceChildren(...options.filter((o) => !q || o.name.toLowerCase().includes(q)).slice(0, 300).map((o) => h('label', { class: 'ch-pick-row' },
      h('input', { type: 'checkbox', checked: chosen.has(o.id), onchange: (e) => { if (e.target.checked) chosen.add(o.id); else chosen.delete(o.id); onPick([...chosen]); } }),
      h('span', null, o.name), o.count != null ? h('span', { class: 'muted small' }, o.count) : null)));
    if (!list.children.length) list.append(h('div', { class: 'ch-menu-empty' }, 'Nothing here yet'));
  };
  search.addEventListener('input', draw);
  const m = h('div', { class: 'ch-pop ch-menu ch-pick' }, h('div', { class: 'ch-menu-head' }, title), search, list, chosen.size ? h('button', { type: 'button', class: 'btn small ghost', onclick: () => { chosen.clear(); onPick([]); draw(); } }, 'Clear') : null);
  document.body.append(m);
  const r = anchor.getBoundingClientRect();
  m.style.position = 'fixed';
  m.style.top = `${Math.min(r.bottom + 4, innerHeight - 340)}px`;
  m.style.left = `${Math.max(8, Math.min(r.left, innerWidth - m.offsetWidth - 8))}px`;
  draw();
  search.focus();
  const outside = (e) => { if (!m.contains(e.target) && e.target !== anchor) { m.remove(); document.removeEventListener('pointerdown', outside, true); } };
  setTimeout(() => document.addEventListener('pointerdown', outside, true), 0);
  m._off = () => document.removeEventListener('pointerdown', outside, true);
  m.addEventListener('keydown', (e) => { if (e.key === 'Escape') { m.remove(); m._off(); anchor.focus(); } });
}

export function recipeCard(r) {
  const fav = (lib.mine.get(r.id) || {}).favourite;
  const pic = r.image ? h('img', { src: img(r.image), alt: '', loading: 'lazy', decoding: 'async' }) : h('div', { class: 'ch-card-noimg' }, r.name.slice(0, 1).toUpperCase());
  return h('a', { class: 'ch-rcard', href: `#/r/${encodeURIComponent(r.slug)}` },
    h('div', { class: 'ch-rcard-img' }, pic, fav ? h('span', { class: 'ch-fav', title: 'Favourite' }, icon('heart')) : null),
    h('div', { class: 'ch-rcard-body' },
      h('div', { class: 'ch-rcard-name' }, r.name),
      h('div', { class: 'ch-rcard-meta' }, r.rating ? stars(r.rating) : null, r.totalMin ? h('span', null, icon('clock'), fmtMinutes(r.totalMin)) : null)));
}

function recipeRow(r) {
  const fav = (lib.mine.get(r.id) || {}).favourite;
  return h('a', { class: 'ch-rrow', href: `#/r/${encodeURIComponent(r.slug)}` },
    r.image ? h('img', { src: img(r.image), alt: '', loading: 'lazy' }) : h('span', { class: 'ch-rrow-noimg' }, r.name.slice(0, 1).toUpperCase()),
    h('span', { class: 'ch-rrow-name' }, r.name, fav ? icon('heart', 'ch-fav-inline') : null),
    h('span', { class: 'ch-rrow-meta muted small' }, r.totalMin ? fmtMinutes(r.totalMin) : ''),
    r.rating ? stars(r.rating) : h('span'));
}

export function recipeGrid(list, view = 'cards') {
  if (!list.length) return h('div', { class: 'ch-empty' }, 'No recipes match.');
  if (view === 'list') return h('div', { class: 'ch-rlist' }, list.map(recipeRow));
  return h('div', { class: 'ch-rgrid' }, list.map(recipeCard));
}

export async function renderList(main, params) {
  const fav = !!params.favourites;
  const preset = sessionStorage.getItem('chow:filter');
  if (preset) { sessionStorage.removeItem('chow:filter'); Object.assign(filters, { q: '', categories: [], tags: [], tools: [], foods: [], all: false, minRating: 0, maxMin: 0, source: '' }, JSON.parse(preset)); }
  const view = () => prefs().view || 'cards';
  const results = h('div');
  const count = h('span', { class: 'muted small' });
  const chips = h('div', { class: 'ch-filters' });
  const LIMIT = 120;
  let shown = LIMIT;

  const draw = () => {
    const list = findRecipes({ ...filters, favourites: fav });
    count.textContent = `${list.length} recipe${list.length === 1 ? '' : 's'}`;
    results.replaceChildren(recipeGrid(list.slice(0, shown), view()), list.length > shown ? h('div', { class: 'ch-row', style: { justifyContent: 'center' } }, h('button', { class: 'btn', type: 'button', onclick: () => { shown += LIMIT * 2; draw(); } }, `Show more (${list.length - shown} left)`)) : null);
    drawChips();
  };

  const used = (key) => {
    const c = new Map();
    for (const r of lib.recipes.values()) for (const x of r[key] || []) c.set(x, (c.get(x) || 0) + 1);
    return c;
  };
  const chip = (label, key, options) => {
    const n = filters[key].length;
    return h('button', { type: 'button', class: `btn small${n ? ' on' : ''}`, onclick: (e) => multiPick(e.currentTarget, label, options(), filters[key], (ids) => { filters[key] = ids; shown = LIMIT; draw(); }) }, n ? `${label} · ${n}` : label);
  };
  const withCounts = (items, key) => { const c = used(key); return items.map((o) => ({ ...o, count: c.get(o.id) || 0 })).filter((o) => o.count); };
  function sourceSelect() {
    const g = sourceGroups(lib.recipes.values());
    const opts = [h('option', { value: '' }, 'Any source')];
    if (g.books.length) opts.push(h('optgroup', { label: 'Recipe books' }, g.books.map((b) => h('option', { value: `book:${b.name}`, selected: filters.source.toLowerCase() === `book:${b.name}`.toLowerCase() }, `${b.name} (${b.count})`))));
    if (g.sites.length) opts.push(h('optgroup', { label: 'Websites' }, g.sites.map((x) => h('option', { value: `site:${x.key}`, selected: filters.source === `site:${x.key}` }, `${x.name} (${x.count})`))));
    if (g.none) opts.push(h('option', { value: 'none', selected: filters.source === 'none' }, `No source (${g.none})`));
    if (!g.books.length && !g.sites.length) return null;
    return h('select', { class: `ch-select small${filters.source ? ' on' : ''}`, 'aria-label': 'Source', onchange: (e) => { filters.source = e.target.value; shown = LIMIT; draw(); } }, opts);
  }
  function drawChips() {
    chips.replaceChildren(
      chip('Categories', 'categories', () => withCounts(orgsOf('category'), 'categories')),
      chip('Tags', 'tags', () => withCounts(orgsOf('tag'), 'tags')),
      chip('Tools', 'tools', () => withCounts(orgsOf('tool'), 'tools')),
      chip('Ingredients', 'foods', () => withCounts(foodList().sort((a, b) => a.name.localeCompare(b.name)), 'foods')),
      h('label', { class: 'ch-inline' }, h('input', { type: 'checkbox', checked: filters.all, onchange: (e) => { filters.all = e.target.checked; draw(); } }), 'Match all'),
      sourceSelect(),
      h('select', { class: 'ch-select small', 'aria-label': 'Rating', onchange: (e) => { filters.minRating = Number(e.target.value); draw(); } },
        [[0, 'Any rating'], [3, '3+ stars'], [4, '4+ stars'], [4.5, '4.5+ stars']].map(([v, l]) => h('option', { value: v, selected: filters.minRating === v }, l))),
      h('select', { class: 'ch-select small', 'aria-label': 'Time', onchange: (e) => { filters.maxMin = Number(e.target.value); draw(); } },
        [[0, 'Any time'], [20, 'Under 20 min'], [30, 'Under 30 min'], [45, 'Under 45 min'], [60, 'Under 1 hour']].map(([v, l]) => h('option', { value: v, selected: filters.maxMin === v }, l))),
      h('select', { class: 'ch-select small', 'aria-label': 'Sort', onchange: (e) => { filters.sort = e.target.value; savePrefs({ sort: e.target.value }); draw(); } },
        [['', 'Best match / A–Z'], ['name', 'A–Z'], ['new', 'Newest'], ['updated', 'Recently changed'], ['rating', 'Top rated'], ['made', 'Recently made'], ['time', 'Quickest'], ['random', 'Shuffle']].map(([v, l]) => h('option', { value: v, selected: filters.sort === v }, l))),
      (filters.categories.length || filters.tags.length || filters.tools.length || filters.foods.length || filters.minRating || filters.maxMin || filters.source || filters.q) ? h('button', { type: 'button', class: 'btn small ghost', onclick: () => { Object.assign(filters, { q: '', categories: [], tags: [], tools: [], foods: [], all: false, minRating: 0, maxMin: 0, source: '' }); input.value = ''; draw(); } }, 'Clear all') : null,
    );
  }
  if (!filters.sort && prefs().sort) filters.sort = prefs().sort;

  const input = h('input', { type: 'search', value: filters.q, placeholder: 'Search recipes, ingredients, tags…', 'aria-label': 'Search recipes', oninput: (e) => { filters.q = e.target.value; shown = LIMIT; draw(); } });
  const viewBtn = h('button', { type: 'button', class: 'icon-btn', title: 'Cards or list', onclick: () => { savePrefs({ view: view() === 'cards' ? 'list' : 'cards' }); viewBtn.replaceChildren(icon(view() === 'cards' ? 'list' : 'grid')); draw(); } }, icon(view() === 'cards' ? 'list' : 'grid'));
  main.replaceChildren(...page(fav ? 'Favourites' : 'Recipes', h('div', { class: 'ch-page wide' },
    h('div', { class: 'ch-head' }, h('h1', null, fav ? 'Favourites' : 'Recipes'), count, h('span', { class: 'ch-grow' }), viewBtn,
      canAny('editor') ? h('a', { class: 'btn primary', href: '#/new' }, icon('plus'), 'New recipe') : null),
    h('div', { class: 'ch-search big' }, icon('search'), input),
    chips, results)));
  draw();
  const off = onChange(() => { if (main.contains(results)) draw(); else off(); });
  if (!lib.recipes.size) results.replaceChildren(h('div', { class: 'ch-empty' }, h('p', null, 'No recipes yet.'), canAny('owner') ? h('p', null, h('a', { href: '#/settings/import' }, 'Import from Mealie'), ' or ', h('a', { href: '#/new' }, 'add your first recipe'), '.') : null));
}
