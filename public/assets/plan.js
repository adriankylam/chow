// Meal planner: a week (or month) per household, meals by type, notes, "pick for me" that
// follows the household's rules, and the week's ingredients onto a shopping list.
import { h, icon, api, toast, fail, dialog, menu, img, today, addDays, dayName, MEAL_LABELS } from './ui.js';
import { lib, findRecipes, keepOffline, orgsOf, foodList } from './store.js';
import { page, go, state, canIn, hh, prefs, savePrefs } from './app.js';
import { multiPick } from './recipes.js';
import { awayDays } from './away.js';

const TYPES = Object.keys(MEAL_LABELS);

function weekStart(day) {
  const first = (hh() && hh().settings && hh().settings.firstDay != null) ? hh().settings.firstDay : 1;
  const d = new Date(`${day}T12:00:00`);
  const back = (d.getDay() - first + 7) % 7;
  return addDays(day, -back);
}

// Search and pick a recipe. -> recipe summary or null
export async function pickRecipe(title = 'Pick a recipe') {
  const input = h('input', { class: 'ch-input', type: 'search', placeholder: 'Search recipes' });
  const list = h('div', { class: 'ch-pick-recipes' });
  let picked = null;
  let closeIt = null;
  const draw = () => list.replaceChildren(...findRecipes({ q: input.value }).slice(0, 60).map((r) => h('button', { type: 'button', class: 'ch-pick-recipe', onclick: () => { picked = r; closeIt(); } },
    r.image ? h('img', { src: img(r.image), alt: '', loading: 'lazy' }) : h('span', { class: 'ch-rrow-noimg' }, r.name[0]), h('span', null, r.name))));
  input.addEventListener('input', draw);
  draw();
  await dialog(title, h('div', null, input, list), [{ label: 'Cancel', value: null }], { wide: true, onOpen: (d) => { closeIt = () => d.close(); } });
  return picked;
}

async function addMeal(day, type, reload) {
  const kind = await dialog(`${MEAL_LABELS[type]}, ${dayName(day)}`, h('p', { class: 'muted' }, 'What goes here?'), [{ label: 'Cancel', value: null }, { label: 'A note', value: 'note' }, { label: 'Pick for me', value: 'random' }, { label: 'A recipe', value: 'recipe', primary: true }]);
  try {
    if (kind === 'recipe') {
      const r = await pickRecipe();
      if (r) await api('POST', '/api/v1/plans', { household: state.household, day, type, recipe: r.id });
    } else if (kind === 'random') {
      await api('POST', '/api/v1/plans', { household: state.household, day, type, random: true });
    } else if (kind === 'note') {
      const v = await dialog('Add a note', h('div', null, h('label', { class: 'field' }, 'Title', h('input', { class: 'ch-input', name: 't', placeholder: 'Leftovers, eat out…' })), h('label', { class: 'field' }, 'Details', h('textarea', { rows: 2, name: 'x' }))), [{ label: 'Cancel', value: null }, { label: 'Add', primary: true, value: (f) => ({ title: f.t.value.trim(), text: f.x.value }) }]);
      if (v && v.title) await api('POST', '/api/v1/plans', { household: state.household, day, type, ...v });
    }
    if (kind) reload();
  } catch (e) { fail(e); }
}

function mealCard(p, reload, cook) {
  const r = p.recipe && lib.recipes.get(p.recipe);
  const title = p.title || (r ? r.name : 'Recipe');
  const open = r ? `#/r/${r.slug}` : null;
  return h('div', { class: `ch-meal ${p.type}` },
    r && r.image ? h('img', { src: img(r.image), alt: '', loading: 'lazy' }) : null,
    h('div', { class: 'ch-meal-body' }, h('span', { class: 'ch-meal-type' }, MEAL_LABELS[p.type]), open ? h('a', { href: open }, title) : h('b', null, title), p.text ? h('span', { class: 'muted small' }, p.text) : null),
    cook ? h('button', { type: 'button', class: 'icon-btn tiny', title: 'More', onclick: (e) => menu(e.currentTarget, [
      r ? { label: 'Cook', icon: 'chef', onclick: () => go(`#/r/${r.slug}/cook`) } : null,
      { label: 'Move to another day', icon: 'calendar', onclick: async () => {
        const d = await dialog('Move to', h('div', null, h('label', { class: 'field' }, 'Day', h('input', { type: 'date', class: 'ch-input', name: 'd', value: p.day })), h('label', { class: 'field' }, 'Meal', h('select', { class: 'ch-select', name: 't' }, TYPES.map((t) => h('option', { value: t, selected: t === p.type }, MEAL_LABELS[t]))))), [{ label: 'Cancel', value: null }, { label: 'Move', primary: true, value: (f) => ({ day: f.d.value, type: f.t.value }) }]);
        if (d) { await api('PUT', `/api/v1/plans/${p.id}`, d).catch(fail); reload(); }
      } },
      { label: 'Swap for another pick', icon: 'dice', onclick: async () => { try { await api('POST', '/api/v1/plans', { household: state.household, day: p.day, type: p.type, random: true }); await api('DELETE', `/api/v1/plans/${p.id}`); reload(); } catch (er) { fail(er); } } },
      r ? { label: 'Add to shopping list', icon: 'cart', onclick: () => import('./recipe.js').then((m) => m.addToListDialog({ id: r.id, name: r.name })) } : null,
      state.me.user.admin && state.me.features.dogear && r ? { label: 'Prep task in Dogear', icon: 'task', onclick: () => import('./recipe.js').then((m) => m.prepTaskDialog({ name: r.name })) } : null,
      'sep',
      { label: 'Remove', icon: 'trash', danger: true, onclick: async () => { await api('DELETE', `/api/v1/plans/${p.id}`).catch(fail); reload(); } },
    ]) }, icon('more')) : null);
}

export async function renderPlan(main, { day }) {
  const mode = prefs().planMode || 'week';
  let start = mode === 'month' ? `${(day || today()).slice(0, 7)}-01` : weekStart(day || today());
  const cook = canIn(state.household, 'cook');
  const grid = h('div', { class: `ch-plan ${mode}` });
  const label = h('h1');
  const load = async () => {
    const days = mode === 'month' ? new Date(+start.slice(0, 4), +start.slice(5, 7), 0).getDate() : 7;
    const end = addDays(start, days - 1);
    label.textContent = mode === 'month' ? new Date(`${start}T12:00`).toLocaleDateString(undefined, { month: 'long', year: 'numeric' }) : `${dayName(start, { day: 'numeric', month: 'short' })} – ${dayName(end, { day: 'numeric', month: 'short' })}`;
    let plans = [];
    try { plans = (await api('GET', `/api/v1/plans?household=${state.household}&from=${start}&to=${end}`)).plans; } catch (e) { grid.replaceChildren(h('p', { class: 'muted' }, e.message)); return; }
    const away = await awayDays();
    const byDay = new Map();
    for (const p of plans) { if (!byDay.has(p.day)) byDay.set(p.day, []); byDay.get(p.day).push(p); }
    const t = today();
    const cells = [];
    if (mode === 'month') {
      const lead = (new Date(`${start}T12:00`).getDay() - ((hh().settings.firstDay ?? 1)) + 7) % 7;
      for (let i = 0; i < lead; i++) cells.push(h('div', { class: 'ch-day blank' }));
    }
    for (let i = 0; i < days; i++) {
      const d = addDays(start, i);
      const meals = (byDay.get(d) || []).sort((a, b) => TYPES.indexOf(a.type) - TYPES.indexOf(b.type) || a.position - b.position);
      const trip = away.get(d);
      cells.push(h('div', { class: `ch-day${d === t ? ' today' : ''}${d < t ? ' past' : ''}${trip ? ' away' : ''}` },
        h('div', { class: 'ch-day-head' }, h('b', null, mode === 'month' ? new Date(`${d}T12:00`).getDate() : dayName(d, { weekday: 'short' })), mode === 'week' ? h('span', { class: 'muted small' }, dayName(d, { day: 'numeric', month: 'short' })) : null,
          cook ? h('button', { type: 'button', class: 'icon-btn tiny', title: 'Add a meal', onclick: (e) => menu(e.currentTarget, TYPES.map((ty) => ({ label: MEAL_LABELS[ty], onclick: () => addMeal(d, ty, load) }))) }, icon('plus')) : null),
        trip ? h('a', { class: 'ch-day-away', href: `#/trips/${trip.id}`, title: 'Meals here stay off shopping lists' }, icon('plane'), h('span', null, mode === 'month' ? 'Away' : `Away · ${trip.name}`)) : null,
        meals.map((p) => mealCard(p, load, cook)),
        !meals.length && !trip && cook && mode === 'week' ? h('button', { type: 'button', class: 'ch-day-empty', onclick: () => addMeal(d, 'dinner', load) }, '+ Dinner') : null));
    }
    grid.replaceChildren(...cells);
  };
  const step = (n) => { start = mode === 'month' ? addDays(`${start.slice(0, 7)}-01`, n > 0 ? 32 : -1).slice(0, 7) + '-01' : addDays(start, 7 * n); load(); };
  const fillWeek = async () => {
    const type = 'dinner';
    try {
      const away = await awayDays();
      const have = (await api('GET', `/api/v1/plans?household=${state.household}&from=${start}&to=${addDays(start, 6)}`)).plans.filter((p) => p.type === type).map((p) => p.day);
      for (let i = 0; i < 7; i++) { const d = addDays(start, i); if (d >= today() && !have.includes(d) && !away.has(d)) await api('POST', '/api/v1/plans', { household: state.household, day: d, type, random: true }).catch(() => null); }
      load();
    } catch (e) { fail(e); }
  };
  const toList = async () => {
    let lists = [];
    try { lists = (await api('GET', `/api/v1/lists?household=${state.household}`)).lists; } catch (e) { return fail(e); }
    const sel = h('select', { class: 'ch-select', name: 'l' }, lists.map((l) => h('option', { value: l.id, selected: l.id === prefs().list }, l.name)), h('option', { value: '' }, 'New list…'));
    const end = mode === 'month' ? addDays(addDays(`${start.slice(0, 7)}-01`, 32).slice(0, 7) + '-01', -1) : addDays(start, 6);
    const from = h('input', { type: 'date', class: 'ch-input', name: 'f', value: start < today() ? today() : start });
    const to = h('input', { type: 'date', class: 'ch-input', name: 't', value: end });
    const v = await dialog('Shopping for the plan', h('div', null, h('label', { class: 'field' }, 'List', sel), h('div', { class: 'ch-grid2' }, h('label', { class: 'field' }, 'From', from), h('label', { class: 'field' }, 'To', to))), [{ label: 'Cancel', value: null }, { label: 'Add ingredients', primary: true, value: () => ({ list: sel.value, from: from.value, to: to.value }) }]);
    if (!v) return;
    try {
      let list = v.list;
      if (!list) list = (await api('POST', '/api/v1/lists', { household: state.household, name: `Week of ${dayName(v.from, { day: 'numeric', month: 'short' })}` })).list.id;
      const r = await api('POST', `/api/v1/lists/${list}/plan`, { from: v.from, to: v.to });
      toast(`Added ${r.added} recipe${r.added === 1 ? '' : 's'}${r.away ? `, skipped ${r.away} while you're away` : ''}. The list is in Dogear's Shopping tab.`);
    } catch (e) { fail(e); }
  };
  main.replaceChildren(...page('Meal planner', h('div', { class: 'ch-page wide' },
    h('div', { class: 'ch-head' }, label, h('span', { class: 'ch-grow' }),
      h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Earlier', onclick: () => step(-1) }, icon('left')),
      h('button', { type: 'button', class: 'btn small', onclick: () => { start = mode === 'month' ? `${today().slice(0, 7)}-01` : weekStart(today()); load(); } }, 'Today'),
      h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Later', onclick: () => step(1) }, icon('right')),
      h('select', { class: 'ch-select small', onchange: (e) => { savePrefs({ planMode: e.target.value }); renderPlan(main, { day: start }); } }, [['week', 'Week'], ['month', 'Month']].map(([v, l]) => h('option', { value: v, selected: v === mode }, l)))),
    h('div', { class: 'ch-row' },
      cook ? h('button', { type: 'button', class: 'btn', onclick: fillWeek }, icon('dice'), 'Fill empty dinners') : null,
      cook ? h('button', { type: 'button', class: 'btn', onclick: toList }, icon('cart'), 'Add to shopping list') : null,
      h('a', { class: 'btn ghost', href: '#/plan/rules' }, 'Meal rules')),
    grid)));
  await load();
  const off = (e) => { if (!main.contains(grid)) { document.removeEventListener('keydown', off); return; } if (e.target.closest('input, textarea, select')) return; if (e.key === 'ArrowLeft') step(-1); if (e.key === 'ArrowRight') step(1); };
  document.addEventListener('keydown', off);
}

export async function renderRules(main) {
  const editor = canIn(state.household, 'editor');
  const list = h('div');
  const load = async () => {
    let rules = [];
    try { rules = (await api('GET', `/api/v1/rules?household=${state.household}`)).rules; } catch (e) { return fail(e); }
    list.replaceChildren(...(rules.length ? rules.map((r) => ruleRow(r, load, editor)) : [h('p', { class: 'muted' }, 'No rules: "Pick for me" chooses from every recipe.')]));
  };
  main.replaceChildren(...page('Meal rules', h('div', { class: 'ch-page' },
    h('div', { class: 'ch-head' }, h('a', { class: 'btn ghost', href: '#/plan' }, icon('left'), 'Planner'), h('h1', null, 'Meal rules')),
    h('p', { class: 'muted' }, '"Pick for me" uses the rule that fits the day and meal best, and avoids recipes already planned in the week either side.'),
    list,
    editor ? h('button', { type: 'button', class: 'btn primary', onclick: async () => { await api('POST', '/api/v1/rules', { household: state.household, day: 'any', type: 'dinner', query: {} }).catch(fail); load(); } }, icon('plus'), 'Add a rule') : null)));
  load();
}

const DAYS = ['any', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];
function ruleRow(rule, reload, editor) {
  const q = rule.query || {};
  const save = async (patch) => { try { await api('PUT', `/api/v1/rules/${rule.id}`, patch); reload(); } catch (e) { fail(e); } };
  const chip = (label, key, options) => h('button', { type: 'button', class: `btn small${(q[key] || []).length ? ' on' : ''}`, disabled: !editor, onclick: (e) => multiPick(e.currentTarget, label, options, q[key] || [], (ids) => { q[key] = ids; clearTimeout(rule._t); rule._t = setTimeout(() => save({ query: q }), 600); }) }, `${label}${(q[key] || []).length ? ` · ${q[key].length}` : ''}`);
  return h('div', { class: 'ch-card ch-rule' },
    h('div', { class: 'ch-row' },
      h('select', { class: 'ch-select', disabled: !editor, onchange: (e) => save({ day: e.target.value }) }, DAYS.map((d) => h('option', { value: d, selected: d === rule.day }, d === 'any' ? 'Any day' : d[0].toUpperCase() + d.slice(1)))),
      h('select', { class: 'ch-select', disabled: !editor, onchange: (e) => save({ type: e.target.value }) }, ['any', ...TYPES].map((t) => h('option', { value: t, selected: t === rule.type }, t === 'any' ? 'Any meal' : MEAL_LABELS[t]))),
      h('span', { class: 'ch-grow' }),
      editor ? h('button', { type: 'button', class: 'icon-btn small', title: 'Delete', onclick: async () => { await api('DELETE', `/api/v1/rules/${rule.id}`).catch(fail); reload(); } }, icon('trash')) : null),
    h('div', { class: 'ch-row' }, h('span', { class: 'muted small' }, 'Choose from recipes with:'),
      chip('Categories', 'categories', orgsOf('category')), chip('Tags', 'tags', orgsOf('tag')), chip('Tools', 'tools', orgsOf('tool')), chip('Ingredients', 'foods', foodList()),
      h('label', { class: 'ch-inline' }, h('input', { type: 'checkbox', checked: !!q.all, disabled: !editor, onchange: (e) => { q.all = e.target.checked; save({ query: q }); } }), 'all of them'),
      h('select', { class: 'ch-select small', disabled: !editor, onchange: (e) => { q.minRating = Number(e.target.value); save({ query: q }); } }, [[0, 'Any rating'], [3, '3+ stars'], [4, '4+ stars']].map(([v, l]) => h('option', { value: v, selected: (q.minRating || 0) === v }, l)))));
}

// Keep this week's planned recipes on the device for cooking offline.
export async function keepWeekOffline() {
  if (!state.household) return;
  try {
    const t = today();
    const plans = (await api('GET', `/api/v1/plans?household=${state.household}&from=${t}&to=${addDays(t, 7)}`)).plans;
    const favs = [...lib.mine.values()].filter((m) => m.favourite).map((m) => m.recipe);
    await keepOffline([...new Set([...plans.map((p) => p.recipe).filter(Boolean), ...favs])].slice(0, 60));
  } catch { /* offline */ }
}
