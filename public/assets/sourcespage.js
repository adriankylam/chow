// Sources: recipes grouped by the website they came from (automatic, from the source
// address) and by recipe book (typed in by hand, on a recipe or in bulk here).
import { h, icon, api, toast, fail, dialog, confirm, menu, img } from './ui.js';
import { lib, findRecipes, onChange, sync } from './store.js';
import { page, go, canAny } from './app.js';
import { recipeGrid } from './recipes.js';
import { sourceGroups, siteFor, bookName } from './sources.js';

const plural = (n) => `${n} recipe${n === 1 ? '' : 's'}`;
const href = (src) => `#/sources/${encodeURIComponent(src)}`;

function tile(src, name, count, ic) {
  const pic = findRecipes({ source: src }).find((r) => r.image);
  return h('a', { class: 'ch-src', href: href(src) },
    pic ? h('img', { src: img(pic.image), alt: '', loading: 'lazy' }) : h('span', { class: 'ch-src-ic' }, icon(ic)),
    h('span', { class: 'ch-src-name' }, name), h('span', { class: 'muted small' }, count));
}

export async function renderSources(main) {
  const editor = canAny('editor');
  const body = h('div');
  const draw = () => {
    const g = sourceGroups(lib.recipes.values());
    body.replaceChildren(
      h('div', { class: 'ch-sec-head' }, h('h2', { style: { whiteSpace: 'nowrap' } }, 'Recipe books'), h('span', { class: 'ch-grow' }),
        editor ? h('button', { type: 'button', class: 'btn small', onclick: () => newBook() }, icon('plus'), 'New recipe book') : null),
      g.books.length ? h('div', { class: 'ch-src-grid' }, g.books.map((b) => tile(`book:${b.name}`, b.name, b.count, 'book')))
        : h('p', { class: 'muted' }, 'No recipe books yet. Make one here and pick its recipes, or set "Recipe book" when you edit a recipe.'),
      h('h2', null, 'Websites'),
      g.sites.length ? h('div', { class: 'ch-src-grid' }, g.sites.map((x) => tile(`site:${x.key}`, x.name, x.count, 'globe')))
        : h('p', { class: 'muted' }, 'Recipes saved from a web page show up here, grouped by site.'),
      g.none ? h('p', { class: 'muted small' }, h('a', { href: href('none') }, `${plural(g.none)} with no source`)) : null,
    );
  };
  main.replaceChildren(...page('Sources', h('div', { class: 'ch-page wide' },
    h('div', { class: 'ch-head' }, h('h1', null, 'Sources')),
    h('p', { class: 'muted' }, 'Where your recipes came from: the recipe books you cook from, and the websites they were saved from.'),
    body)));
  draw();
  const off = onChange(() => { if (!main.contains(body)) return off(); draw(); });
}

export async function renderSource(main, { src }) {
  const isBook = src.startsWith('book:');
  const name = isBook ? bookName(src.slice(5))
    : src === 'none' ? 'No source'
    : ((findRecipes({ source: src })[0] || {}).sourceUrl ? siteFor(findRecipes({ source: src })[0].sourceUrl).name : src.slice(5));
  const editor = canAny('editor');
  const count = h('span', { class: 'muted small' });
  const list = h('div');
  const draw = () => {
    const rs = findRecipes({ source: src });
    count.textContent = plural(rs.length);
    list.replaceChildren(rs.length ? recipeGrid(rs, 'cards') : h('p', { class: 'muted' }, 'No recipes here.'));
  };
  const actions = isBook && editor ? h('button', { type: 'button', class: 'icon-btn', title: 'More', onclick: (e) => menu(e.currentTarget, [
    { label: 'Add recipes', icon: 'plus', onclick: () => addTo(name) },
    { label: 'Take recipes out', icon: 'minus', onclick: () => takeOut(name) },
    { label: 'Rename', icon: 'edit', onclick: () => rename(name) },
    { label: 'Delete book', icon: 'trash', danger: true, onclick: async () => {
      if (!(await confirm(`Delete "${name}"?`, 'The recipes stay; they just stop being listed under this book.', { ok: 'Delete', danger: true }))) return;
      await api('POST', '/api/v1/books/rename', { from: name, to: '' }).catch(fail);
      await sync().catch(() => null); go('#/sources');
    } },
  ]) }, icon('more')) : null;
  main.replaceChildren(...page(name, h('div', { class: 'ch-page wide' },
    h('div', { class: 'ch-head' }, h('a', { class: 'icon-btn', href: '#/sources', 'aria-label': 'All sources' }, icon('left')), h('h1', null, name), count, h('span', { class: 'ch-grow' }),
      isBook && editor ? h('button', { type: 'button', class: 'btn', onclick: () => addTo(name) }, icon('plus'), 'Add recipes') : null, actions),
    list)));
  draw();
  const off = onChange(() => { if (!main.contains(list)) return off(); draw(); });
}

// Pick recipes from a searchable list with tick boxes. Resolves to ids, or null.
function pickRecipes(title, candidates, extra) {
  const chosen = new Set();
  const search = h('input', { type: 'search', class: 'ch-input', placeholder: 'Find recipes…' });
  const box = h('div', { class: 'ch-pick-list ch-src-pick' });
  const n = h('span', { class: 'muted small' });
  const draw = () => {
    const q = search.value.trim().toLowerCase();
    box.replaceChildren(...candidates.filter((r) => !q || r.name.toLowerCase().includes(q)).slice(0, 400).map((r) => h('label', { class: 'ch-pick-row' },
      h('input', { type: 'checkbox', checked: chosen.has(r.id), onchange: (e) => { if (e.target.checked) chosen.add(r.id); else chosen.delete(r.id); n.textContent = `${chosen.size} ticked`; } }),
      h('span', null, r.name), r.book ? h('span', { class: 'muted small' }, r.book) : null)));
    if (!box.children.length) box.append(h('p', { class: 'muted small' }, 'No recipes match.'));
  };
  search.addEventListener('input', draw);
  n.textContent = '0 ticked';
  draw();
  return dialog(title, h('div', { class: 'ch-src-dialog' }, extra, search, box, n), [
    { label: 'Cancel', value: null },
    { label: 'Done', primary: true, value: () => [...chosen] },
  ], { wide: true, onOpen: () => search.focus() });
}

const byName = (a, b) => a.name.localeCompare(b.name);

async function assign(name, ids, page = '') {
  if (!ids || !ids.length) return;
  try {
    const r = await api('POST', '/api/v1/books/assign', { name, page, recipes: ids });
    await sync().catch(() => null);
    toast(name ? `${plural(r.changed)} in ${name}` : `${plural(r.changed)} taken out`);
  } catch (e) { fail(e); }
}

async function newBook() {
  const nameIn = h('input', { class: 'ch-input', placeholder: 'Book name, e.g. Ottolenghi Simple', maxlength: 120, required: true });
  const ids = await pickRecipes('New recipe book', [...lib.recipes.values()].sort(byName), h('label', { class: 'field' }, 'Name', nameIn));
  const name = bookName(nameIn.value);
  if (!ids || !name) return;
  if (!ids.length) { toast('Tick at least one recipe for the book'); return; }
  await assign(name, ids);
  go(href(`book:${name}`));
}

async function addTo(name) {
  const key = name.toLowerCase();
  const ids = await pickRecipes(`Add to ${name}`, [...lib.recipes.values()].filter((r) => bookName(r.book).toLowerCase() !== key).sort(byName));
  await assign(name, ids);
}

async function takeOut(name) {
  const ids = await pickRecipes(`Take out of ${name}`, findRecipes({ source: `book:${name}` }).sort(byName));
  await assign('', ids);
}

async function rename(name) {
  const input = h('input', { class: 'ch-input', value: name, maxlength: 120 });
  const to = await dialog('Rename recipe book', h('label', { class: 'field' }, 'Name', input), [
    { label: 'Cancel', value: null }, { label: 'Rename', primary: true, value: () => bookName(input.value) },
  ], { onOpen: () => input.select() });
  if (!to || to === name) return;
  await api('POST', '/api/v1/books/rename', { from: name, to }).catch(fail);
  await sync().catch(() => null);
  go(href(`book:${to}`));
}
