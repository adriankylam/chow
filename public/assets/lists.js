// Shopping lists: lists per household, items grouped by aisle (label) or by recipe, quick add
// that understands "2 cups flour", ticks that work offline (outbox), and live updates by
// asking for the list's revision every few seconds while the page is open.
import { h, icon, api, toast, fail, dialog, confirm, prompt, menu } from './ui.js';
import { lib, kvGet, kvSet, queueListOp, flushList, unitList, foodList } from './store.js';
import { page, go, state, canIn, prefs, savePrefs } from './app.js';
import { parseIngredient, showIngredient } from './ingredients.js';

export async function renderLists(main) {
  const cook = canIn(state.household, 'cook');
  const box = h('div', { class: 'ch-lists' });
  const load = async () => {
    let lists;
    try { lists = (await api('GET', `/api/v1/lists?household=${state.household}`)).lists; kvSet(`lists:${state.household}`, lists); } catch (e) { lists = await kvGet(`lists:${state.household}`); if (!lists) { box.replaceChildren(h('p', { class: 'muted' }, e.message)); return; } }
    box.replaceChildren(...(lists.length ? lists.map((l) => h('a', { class: 'ch-card ch-list-card', href: `#/lists/${l.id}` },
      icon('cart'), h('div', { class: 'ch-grow' }, h('b', null, l.name), h('div', { class: 'muted small' }, l.open ? `${l.open} to get` : 'All done', l.recipes.length ? ` · ${l.recipes.length} recipe${l.recipes.length === 1 ? '' : 's'}` : '')),
      cook ? h('button', { type: 'button', class: 'icon-btn small', title: 'More', onclick: (e) => { e.preventDefault(); menu(e.currentTarget, [
        { label: 'Rename', icon: 'edit', onclick: async () => { const n = await prompt('Rename list', { value: l.name }); if (n) { await api('PUT', `/api/v1/lists/${l.id}`, { name: n }).catch(fail); load(); } } },
        { label: 'Delete', icon: 'trash', danger: true, onclick: async () => { if (await confirm('Delete this list?', `"${l.name}" and everything on it goes.`, { ok: 'Delete', danger: true })) { await api('DELETE', `/api/v1/lists/${l.id}`).catch(fail); load(); } } },
      ]); } }, icon('more')) : null)) : [h('p', { class: 'muted' }, 'No shopping lists yet.')]));
  };
  main.replaceChildren(...page('Shopping lists', h('div', { class: 'ch-page' },
    h('div', { class: 'ch-head' }, h('h1', null, 'Shopping lists'), h('span', { class: 'ch-grow' }),
      cook ? h('button', { type: 'button', class: 'btn primary', onclick: async () => {
        const n = await prompt('New shopping list', { value: 'Shopping list' });
        if (!n) return;
        try { const r = await api('POST', '/api/v1/lists', { household: state.household, name: n }); go(`#/lists/${r.list.id}`); } catch (e) { fail(e); }
      } }, icon('plus'), 'New list') : null),
    box)));
  load();
}

// Item -> words. Items use the same food/unit ids as recipes.
function itemText(i) {
  if (!i.food && !i.unit && i.quantity == null) return { main: i.note, note: '' };
  const s = showIngredient({ quantity: i.quantity, unit: i.unit, food: i.food }, lib);
  return { main: s.text || i.note, note: i.food ? i.note : '' };
}

// Words typed in the add box -> an item.
export function itemFromText(text) {
  const p = parseIngredient(text, { units: unitList(), foods: foodList() });
  if (p.food && (!p.unitText || p.unit)) return { quantity: p.quantity, unit: p.unit || null, food: p.food, note: p.note || '' };
  return { note: p.original };
}

const newId = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`);

export async function renderList(main, { id }) {
  const cook = canIn(state.household, 'cook');
  let list = null;
  let items = [];
  let rev = 0;
  let mode = prefs().listMode || 'aisle';
  let showDone = false;
  const body = h('div', { class: 'ch-list' });
  const title = h('h1');
  const recipesRow = h('div', { class: 'ch-chips' });

  const save = () => kvSet(`list:${id}`, { list, items, rev });
  const draw = () => {
    title.textContent = list.name;
    recipesRow.replaceChildren(...list.recipes.map((r) => h('span', { class: 'ch-chip' }, h('a', { href: `#/r/${(lib.recipes.get(r.recipe) || {}).slug || r.recipe}` }, r.scale && r.scale !== 1 ? `${r.name} ×${r.scale}` : r.name),
      cook ? h('button', { type: 'button', title: 'Take this recipe off the list', onclick: async () => { try { items = (await api('DELETE', `/api/v1/lists/${id}/recipes/${r.recipe}`)).items; list.recipes = list.recipes.filter((x) => x.recipe !== r.recipe); save(); draw(); } catch (e) { fail(e); } } }, icon('x')) : null)));
    const open = items.filter((i) => !i.checked);
    const done = items.filter((i) => i.checked);
    const groups = new Map();
    for (const i of open) {
      let keys;
      if (mode === 'recipe') keys = i.refs.length ? [...new Set(i.refs.map((r) => r.name))] : ['Other'];
      else keys = [i.label && lib.labels.get(i.label) ? lib.labels.get(i.label).name : 'Other'];
      const k = keys[0];
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(i);
    }
    const order = mode === 'aisle' ? list.labelOrder.map((l) => (lib.labels.get(l) || {}).name).filter(Boolean) : [];
    const names = [...groups.keys()].sort((a, b) => {
      if (a === 'Other') return 1; if (b === 'Other') return -1;
      const ia = order.indexOf(a); const ib = order.indexOf(b);
      return (ia < 0 ? 999 : ia) - (ib < 0 ? 999 : ib) || a.localeCompare(b);
    });
    const colour = (name) => { const l = [...lib.labels.values()].find((x) => x.name === name); return l ? l.color : null; };
    body.replaceChildren(
      ...(open.length ? names.map((n) => h('section', { class: 'ch-aisle' },
        names.length === 1 && n === 'Other' ? null : h('h3', null, mode === 'aisle' && colour(n) ? h('span', { class: 'ch-dot', style: { background: colour(n) } }) : null, n, h('span', { class: 'muted small' }, ` ${groups.get(n).length}`)),
        groups.get(n).map(row))) : [h('p', { class: 'ch-empty' }, items.length ? 'Everything is in the trolley.' : 'Nothing on the list yet.')]),
      done.length ? h('section', { class: 'ch-aisle done' },
        h('div', { class: 'ch-row' }, h('button', { type: 'button', class: 'btn ghost small', onclick: () => { showDone = !showDone; draw(); } }, icon(showDone ? 'left' : 'right'), `In the trolley (${done.length})`),
          h('span', { class: 'ch-grow' }), cook ? h('button', { type: 'button', class: 'btn ghost small', onclick: async () => { try { items = (await api('POST', `/api/v1/lists/${id}/clear`, {})).items; save(); draw(); } catch (e) { fail(e); } } }, 'Clear ticked') : null),
        showDone ? done.map(row) : null) : null);
  };

  const apply = async (op) => {
    // Change the copy at once, then send (queued if offline).
    if (op.op === 'put') Object.assign(items.find((i) => i.id === op.id) || {}, op.item, { updatedAt: Date.now() });
    if (op.op === 'delete') items = items.filter((i) => i.id !== op.id);
    if (op.op === 'add') items.push({ refs: [], checked: false, ...op.item });
    draw();
    save();
    await queueListOp(id, op);
    try {
      const r = await flushList(id);
      if (r) { items = r.items; rev = r.rev; save(); draw(); }
    } catch (e) { if (e.status && e.status < 500 && e.status !== 0) fail(e); }
  };

  const row = (i) => {
    const t = itemText(i);
    const lab = i.label && lib.labels.get(i.label);
    return h('div', { class: `ch-item${i.checked ? ' checked' : ''}` },
      h('label', { class: 'ch-tick' }, h('input', { type: 'checkbox', checked: i.checked, disabled: !cook, onchange: (e) => apply({ op: 'put', id: i.id, item: { checked: e.target.checked } }) }),
        h('span', { class: 'ch-item-text' }, h('span', null, t.main), t.note ? h('span', { class: 'muted small' }, ` ${t.note}`) : null),
        i.refs.length && mode === 'aisle' ? h('span', { class: 'ch-item-refs muted small', title: i.refs.map((r) => r.name).join(', ') }, [...new Set(i.refs.map((r) => r.name))].join(', ')) : null),
      cook ? h('button', { type: 'button', class: 'icon-btn tiny', title: 'Edit', onclick: (e) => menu(e.currentTarget, [
        { label: 'Edit', icon: 'edit', onclick: () => editItem(i) },
        { label: lab ? `Aisle: ${lab.name}` : 'Set aisle', icon: 'tag', onclick: () => pickLabel(i) },
        { label: 'Remove', icon: 'trash', danger: true, onclick: () => apply({ op: 'delete', id: i.id }) },
      ]) }, icon('more')) : null);
  };

  const editItem = async (i) => {
    const t = itemText(i);
    const v = await prompt('Edit item', { value: [t.main, t.note].filter(Boolean).join(', ') });
    if (v == null || !v) return;
    const next = itemFromText(v);
    apply({ op: 'put', id: i.id, item: { quantity: null, unit: null, food: null, note: '', ...next } });
  };
  const pickLabel = async (i) => {
    const labels = [...lib.labels.values()].sort((a, b) => a.name.localeCompare(b.name));
    const sel = h('select', { class: 'ch-select', name: 'l' }, h('option', { value: '' }, 'No aisle'), labels.map((l) => h('option', { value: l.id, selected: l.id === i.label }, l.name)));
    const remember = h('input', { type: 'checkbox', checked: !!i.food });
    const v = await dialog('Aisle', h('div', null, h('label', { class: 'field' }, 'Aisle', sel), i.food ? h('label', { class: 'ch-inline' }, remember, 'Always use this aisle for this food') : null,
      labels.length ? null : h('p', { class: 'muted small' }, 'Add aisles in Organise > Aisles.')), [{ label: 'Cancel', value: null }, { label: 'Save', primary: true, value: () => ({ label: sel.value }) }]);
    if (!v) return;
    apply({ op: 'put', id: i.id, item: { label: v.label || null } });
    if (i.food && remember.checked) api('PUT', `/api/v1/foods/${i.food}`, { label: v.label || null }).catch(() => null);
  };

  const add = h('form', { class: 'ch-add', onsubmit: (e) => {
    e.preventDefault();
    const input = e.target.elements.t;
    const lines = input.value.split(/\n|;/).map((x) => x.trim()).filter(Boolean);
    input.value = '';
    for (const line of lines) {
      const it = { id: newId(), ...itemFromText(line) };
      if (it.food && lib.foods.get(it.food)) it.label = lib.foods.get(it.food).label || null;
      apply({ op: 'add', item: it });
    }
  } }, h('input', { name: 't', class: 'ch-input', placeholder: 'Add an item, like "2 lemons"', autocomplete: 'off', enterkeyhint: 'done' }), h('button', { class: 'btn primary', type: 'submit' }, icon('plus'), h('span', { class: 'hide-phone' }, 'Add')));

  const fromRecipe = async () => {
    const { pickRecipe } = await import('./plan.js');
    const r = await pickRecipe('Add a recipe\'s ingredients');
    if (!r) return;
    try { items = (await api('POST', `/api/v1/lists/${id}/recipes`, { recipe: r.id, scale: 1 })).items; list.recipes = [...list.recipes.filter((x) => x.recipe !== r.id), { recipe: r.id, name: r.name, scale: 1 }]; save(); draw(); } catch (e) { fail(e); }
  };
  const aisleOrder = async () => {
    const labels = [...lib.labels.values()];
    const order = [...list.labelOrder.filter((x) => lib.labels.has(x)), ...labels.map((l) => l.id).filter((x) => !list.labelOrder.includes(x))];
    const ol = h('ol', { class: 'ch-order' });
    const drawOrder = () => ol.replaceChildren(...order.map((lid, n) => h('li', null, h('span', { class: 'ch-grow' }, lib.labels.get(lid).name),
      h('button', { type: 'button', class: 'icon-btn tiny', disabled: n === 0, onclick: () => { order.splice(n - 1, 0, order.splice(n, 1)[0]); drawOrder(); } }, '↑'),
      h('button', { type: 'button', class: 'icon-btn tiny', disabled: n === order.length - 1, onclick: () => { order.splice(n + 1, 0, order.splice(n, 1)[0]); drawOrder(); } }, '↓'))));
    drawOrder();
    const ok = await dialog('Aisle order for this list', labels.length ? ol : h('p', { class: 'muted' }, 'No aisles yet. Add them in Organise > Aisles.'), [{ label: 'Cancel', value: null }, { label: 'Save', primary: true, value: true }]);
    if (!ok) return;
    list.labelOrder = order;
    await api('PUT', `/api/v1/lists/${id}`, { labelOrder: order }).catch(fail);
    save(); draw();
  };

  main.replaceChildren(...page('Shopping list', h('div', { class: 'ch-page' },
    h('div', { class: 'ch-head' }, h('a', { class: 'icon-btn', href: '#/lists', 'aria-label': 'All lists' }, icon('left')), title, h('span', { class: 'ch-grow' }),
      h('select', { class: 'ch-select small', 'aria-label': 'Group by', onchange: (e) => { mode = e.target.value; savePrefs({ listMode: mode }); draw(); } }, [['aisle', 'By aisle'], ['recipe', 'By recipe']].map(([v, l]) => h('option', { value: v, selected: v === mode }, l))),
      h('button', { type: 'button', class: 'icon-btn', title: 'More', onclick: (e) => menu(e.currentTarget, [
        cook ? { label: 'Add a recipe', icon: 'book', onclick: fromRecipe } : null,
        cook ? { label: 'Aisle order', icon: 'list', onclick: aisleOrder } : null,
        { label: 'Copy as text', icon: 'copy', onclick: () => { navigator.clipboard.writeText(items.filter((i) => !i.checked).map((i) => `- ${itemText(i).main}`).join('\n')).then(() => toast('Copied')); } },
        cook ? 'sep' : null,
        cook ? { label: 'Clear everything', icon: 'trash', danger: true, onclick: async () => { if (await confirm('Clear the whole list?', 'Every item and recipe comes off.', { ok: 'Clear', danger: true })) { try { items = (await api('POST', `/api/v1/lists/${id}/clear`, { all: true })).items; list.recipes = []; save(); draw(); } catch (er) { fail(er); } } } } : null,
      ]) }, icon('more'))),
    recipesRow,
    cook ? add : null,
    body)));

  const cached = await kvGet(`list:${id}`);
  if (cached) { ({ list, items, rev } = cached); draw(); }
  const pull = async () => {
    try {
      const r = await api('GET', `/api/v1/lists/${id}`);
      list = r.list; items = r.items; rev = list.rev; save(); draw();
    } catch (e) { if (!cached) body.replaceChildren(h('p', { class: 'muted' }, e.message)); }
  };
  await flushList(id).catch(() => null);
  await pull();
  if (prefs().list !== id) savePrefs({ list: id });
  // Live updates while open: one tiny read every 6 s, only when the tab is visible.
  const timer = setInterval(async () => {
    if (!main.contains(body)) { clearInterval(timer); return; }
    if (document.visibilityState !== 'visible' || !navigator.onLine || document.activeElement === add.elements.t && add.elements.t.value) return;
    try { const r = await api('GET', `/api/v1/lists/${id}/rev`); if (r.rev !== rev) pull(); } catch { /* offline */ }
  }, 6000);
}
