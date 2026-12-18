// Cookbooks (saved recipe filters), "What can I make?" and the household timeline.
import { h, icon, api, toast, fail, dialog, confirm, menu, img, ago } from './ui.js';
import { lib, findRecipes, orgsOf, foodList, onChange, sync } from './store.js';
import { page, go, state, canIn } from './app.js';
import { multiPick, recipeGrid } from './recipes.js';

const books = () => [...lib.cookbooks.values()].filter((c) => c.household === state.household).sort((a, b) => a.position - b.position || a.name.localeCompare(b.name));
const toFilter = (q) => ({ q: q.search || '', categories: q.categories || [], tags: q.tags || [], tools: q.tools || [], foods: q.foods || [], all: !!q.all, minRating: q.minRating || 0 });

async function editBook(cb) {
  const q = { categories: [], tags: [], tools: [], foods: [], all: false, minRating: 0, search: '', ...(cb ? cb.query : {}) };
  const name = h('input', { class: 'ch-input', name: 'n', value: cb ? cb.name : '', required: true, placeholder: 'Weeknight dinners' });
  const desc = h('textarea', { rows: 2, name: 'd' }, cb ? cb.description || '' : '');
  const search = h('input', { class: 'ch-input', value: q.search, placeholder: 'Words to match (optional)' });
  const count = h('span', { class: 'muted small' });
  const chips = h('div', { class: 'ch-row' });
  const update = () => {
    q.search = search.value.trim();
    count.textContent = `${findRecipes(toFilter(q)).length} recipes match`;
    chips.replaceChildren(...[['Categories', 'categories', orgsOf('category')], ['Tags', 'tags', orgsOf('tag')], ['Tools', 'tools', orgsOf('tool')], ['Ingredients', 'foods', foodList()]].map(([l, k, opts]) => h('button', { type: 'button', class: `btn small${q[k].length ? ' on' : ''}`, onclick: (e) => multiPick(e.currentTarget, l, opts, q[k], (ids) => { q[k] = ids; update(); }) }, `${l}${q[k].length ? ` · ${q[k].length}` : ''}`)),
      h('label', { class: 'ch-inline' }, h('input', { type: 'checkbox', checked: q.all, onchange: (e) => { q.all = e.target.checked; update(); } }), 'must have all'),
      h('select', { class: 'ch-select small', onchange: (e) => { q.minRating = Number(e.target.value); update(); } }, [[0, 'Any rating'], [3, '3+ stars'], [4, '4+ stars'], [5, '5 stars']].map(([v, l]) => h('option', { value: v, selected: q.minRating === v }, l))));
  };
  search.addEventListener('input', update);
  update();
  const v = await dialog(cb ? 'Edit cookbook' : 'New cookbook', h('div', null,
    h('label', { class: 'field' }, 'Name', name), h('label', { class: 'field' }, 'Description', desc),
    h('p', { class: 'muted small' }, 'A cookbook is a saved search: new recipes that match join it by themselves.'),
    h('label', { class: 'field' }, 'Search', search), chips, count), [{ label: 'Cancel', value: null }, { label: 'Save', primary: true, value: () => ({ name: name.value.trim(), description: desc.value, query: q }) }], { wide: true });
  if (!v || !v.name) return null;
  try {
    const r = cb ? await api('PUT', `/api/v1/cookbooks/${cb.id}`, v) : await api('POST', '/api/v1/cookbooks', { ...v, household: state.household, position: books().length });
    await sync();
    return cb ? cb.id : r.id;
  } catch (e) { fail(e); return null; }
}

export async function renderCookbooks(main) {
  const editor = canIn(state.household, 'editor');
  const grid = h('div', { class: 'ch-books' });
  const draw = () => {
    const bs = books();
    grid.replaceChildren(...(bs.length ? bs.map((c) => {
      const rs = findRecipes(toFilter(c.query));
      const pics = rs.filter((r) => r.image).slice(0, 3);
      return h('a', { class: 'ch-card ch-book', href: `#/c/${c.id}` },
        h('div', { class: 'ch-book-pics' }, pics.length ? pics.map((r) => h('img', { src: img(r.image), alt: '', loading: 'lazy' })) : h('div', { class: 'ch-card-noimg' }, icon('book'))),
        h('b', null, c.name), h('span', { class: 'muted small' }, `${rs.length} recipe${rs.length === 1 ? '' : 's'}`));
    }) : [h('p', { class: 'muted' }, 'No cookbooks yet. A cookbook gathers recipes by category, tag, tool or ingredient.')]));
  };
  main.replaceChildren(...page('Cookbooks', h('div', { class: 'ch-page wide' },
    h('div', { class: 'ch-head' }, h('h1', null, 'Cookbooks'), h('span', { class: 'ch-grow' }),
      editor ? h('button', { type: 'button', class: 'btn primary', onclick: async () => { const id = await editBook(null); if (id) go(`#/c/${id}`); } }, icon('plus'), 'New cookbook') : null),
    grid)));
  draw();
  const off = onChange(() => { if (!main.contains(grid)) return off(); draw(); });
}

export async function renderCookbook(main, { id }) {
  const cb = lib.cookbooks.get(id);
  if (!cb) { main.replaceChildren(...page('Cookbook', h('div', { class: 'ch-page' }, h('h1', null, 'No such cookbook'), h('a', { href: '#/cookbooks' }, 'All cookbooks')))); return; }
  const editor = canIn(cb.household, 'editor');
  const list = h('div');
  const draw = () => list.replaceChildren(recipeGrid(findRecipes(toFilter(cb.query)), 'cards'));
  main.replaceChildren(...page(cb.name, h('div', { class: 'ch-page wide' },
    h('div', { class: 'ch-head' }, h('a', { class: 'icon-btn', href: '#/cookbooks', 'aria-label': 'All cookbooks' }, icon('left')), h('h1', null, cb.name), h('span', { class: 'ch-grow' }),
      editor ? h('button', { type: 'button', class: 'icon-btn', title: 'More', onclick: (e) => menu(e.currentTarget, [
        { label: 'Edit', icon: 'edit', onclick: async () => { if (await editBook(cb)) renderCookbook(main, { id }); } },
        { label: 'Delete', icon: 'trash', danger: true, onclick: async () => { if (await confirm('Delete this cookbook?', 'The recipes stay; only the cookbook goes.', { ok: 'Delete', danger: true })) { await api('DELETE', `/api/v1/cookbooks/${id}`).catch(fail); await sync().catch(() => null); go('#/cookbooks'); } } },
      ]) }, icon('more')) : null),
    cb.description ? h('p', { class: 'muted' }, cb.description) : null,
    list)));
  draw();
}

// "What can I make?": recipes whose ingredients you have, or nearly have.
export async function renderFinder(main) {
  const editor = canIn(state.household, 'editor');
  const have = new Set(foodList().filter((f) => f.on_hand).map((f) => f.id));
  const tools = new Set(orgsOf('tool').filter((t) => t.on_hand).map((t) => t.id));
  let missing = 1;
  const out = h('div');
  const chips = h('div', { class: 'ch-chips' });
  const markOnHand = (table, id, on) => { if (editor) api('PUT', `/api/v1/${table}/${id}`, { on_hand: on }).catch(() => null); };
  const draw = () => {
    chips.replaceChildren(...[...have].map((f) => h('span', { class: 'ch-chip' }, (lib.foods.get(f) || {}).name || '?', h('button', { type: 'button', title: 'Remove', onclick: () => { have.delete(f); markOnHand('foods', f, false); draw(); } }, icon('x')))),
      ...[...tools].map((t) => h('span', { class: 'ch-chip tool' }, icon('chef'), (lib.orgs.get(t) || {}).name || '?', h('button', { type: 'button', title: 'Remove', onclick: () => { tools.delete(t); markOnHand('orgs', t, false); draw(); } }, icon('x')))));
    if (!have.size) { out.replaceChildren(h('p', { class: 'muted' }, 'Add what you have in the fridge and pantry. Satchel remembers it for next time.')); return; }
    const scored = [];
    for (const r of lib.recipes.values()) {
      const foods = r.foods || [];
      if (!foods.length) continue;
      if ((r.tools || []).some((t) => !tools.has(t)) && tools.size) continue;
      const lack = foods.filter((f) => !have.has(f) && !(lib.foods.get(f) || {}).on_hand);
      if (lack.length <= missing) scored.push({ r, lack, used: foods.length - lack.length });
    }
    scored.sort((a, b) => a.lack.length - b.lack.length || b.used - a.used || a.r.name.localeCompare(b.r.name));
    const ready = scored.filter((s) => !s.lack.length);
    const close = scored.filter((s) => s.lack.length);
    out.replaceChildren(
      h('h2', null, `Ready to cook (${ready.length})`), ready.length ? recipeGrid(ready.map((s) => s.r), 'cards') : h('p', { class: 'muted' }, 'Nothing uses only what you have yet.'),
      missing ? h('h2', null, `Missing a little (${close.length})`) : null,
      missing ? h('div', { class: 'ch-rlist' }, close.slice(0, 60).map((s) => h('a', { class: 'ch-rrow', href: `#/r/${s.r.slug}` }, s.r.image ? h('img', { src: img(s.r.image), alt: '', loading: 'lazy' }) : h('span', { class: 'ch-rrow-noimg' }, s.r.name[0]),
        h('span', { class: 'ch-grow' }, h('b', null, s.r.name), h('span', { class: 'muted small' }, ` needs ${s.lack.map((f) => (lib.foods.get(f) || {}).name).join(', ')}`))))) : null);
  };
  main.replaceChildren(...page('What can I make?', h('div', { class: 'ch-page wide' },
    h('div', { class: 'ch-head' }, h('h1', null, 'What can I make?')),
    h('div', { class: 'ch-row' },
      h('button', { type: 'button', class: 'btn', onclick: (e) => multiPick(e.currentTarget, 'Ingredients', foodList().sort((a, b) => a.name.localeCompare(b.name)), [...have], (ids) => { const was = new Set(have); have.clear(); ids.forEach((x) => have.add(x)); for (const x of ids) if (!was.has(x)) markOnHand('foods', x, true); for (const x of was) if (!have.has(x)) markOnHand('foods', x, false); draw(); }) }, icon('fridge'), 'What I have'),
      h('button', { type: 'button', class: 'btn', onclick: (e) => multiPick(e.currentTarget, 'Tools', orgsOf('tool'), [...tools], (ids) => { const was = new Set(tools); tools.clear(); ids.forEach((x) => tools.add(x)); for (const x of ids) if (!was.has(x)) markOnHand('orgs', x, true); for (const x of was) if (!tools.has(x)) markOnHand('orgs', x, false); draw(); }) }, icon('chef'), 'Tools I have'),
      h('label', { class: 'ch-inline' }, 'Missing up to', h('select', { class: 'ch-select small', onchange: (e) => { missing = Number(e.target.value); draw(); } }, [0, 1, 2, 3].map((n) => h('option', { value: n, selected: n === missing }, n))), 'ingredients'),
      have.size ? h('button', { type: 'button', class: 'btn ghost small', onclick: () => { for (const f of have) markOnHand('foods', f, false); have.clear(); draw(); toast('Cleared'); } }, 'Clear') : null),
    chips, out)));
  draw();
}

const EVENT_LABEL = { made: 'Made it', info: 'Note', comment: 'Comment', system: 'Change' };
export async function renderTimeline(main) {
  const box = h('div', { class: 'ch-timeline' }, h('p', { class: 'muted' }, 'Loading…'));
  main.replaceChildren(...page('Timeline', h('div', { class: 'ch-page' }, h('div', { class: 'ch-head' }, h('h1', null, 'Timeline')), box)));
  try {
    const { events } = await api('GET', `/api/v1/timeline?household=${state.household}`);
    box.replaceChildren(...(events.length ? events.map((e) => h('div', { class: `ch-ev ${e.kind}` },
      e.image ? h('img', { src: img(e.image), alt: '', loading: 'lazy' }) : h('span', { class: 'ch-ev-dot' }, icon(e.kind === 'made' ? 'chef' : 'history')),
      h('div', { class: 'ch-grow' }, h('div', null, h('a', { href: `#/r/${e.slug}` }, e.recipe_name), h('span', { class: 'muted small' }, ` · ${EVENT_LABEL[e.kind] || e.kind} · ${ago(e.at)}`)),
        e.subject ? h('div', null, e.subject) : null, e.body ? h('div', { class: 'muted small' }, e.body) : null))) : [h('p', { class: 'muted' }, 'Nothing yet. "I made this" on a recipe adds to the timeline.')]));
  } catch (e) { box.replaceChildren(h('p', { class: 'muted' }, e.message)); }
}
