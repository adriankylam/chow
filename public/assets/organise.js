// Organise the library: categories, tags, tools, ingredients (foods), units, aisles (labels),
// with add, edit, merge and a clean-up of things no recipe uses.
import { h, icon, api, toast, fail, dialog, confirm, menu } from './ui.js';
import { lib, onChange, sync } from './store.js';
import { page, go, canAny } from './app.js';

const TABS = [
  ['categories', 'Categories', 'orgs', 'category'],
  ['tags', 'Tags', 'orgs', 'tag'],
  ['tools', 'Tools', 'orgs', 'tool'],
  ['foods', 'Ingredients', 'foods'],
  ['units', 'Units', 'units'],
  ['aisles', 'Aisles', 'labels'],
  ['tidy', 'Tidy up'],
];

function rowsFor(tab) {
  const [, , table, kind] = TABS.find((t) => t[0] === tab);
  const counts = new Map();
  const field = table === 'orgs' ? (kind === 'category' ? 'categories' : kind === 'tag' ? 'tags' : 'tools') : table === 'foods' ? 'foods' : null;
  if (field) for (const r of lib.recipes.values()) for (const x of r[field] || []) counts.set(x, (counts.get(x) || 0) + 1);
  if (table === 'labels') for (const f of lib.foods.values()) if (f.label) counts.set(f.label, (counts.get(f.label) || 0) + 1);
  const src = table === 'orgs' ? [...lib.orgs.values()].filter((o) => o.kind === kind) : [...lib[table].values()];
  return src.map((x) => ({ ...x, count: counts.get(x.id) || 0 })).sort((a, b) => a.name.localeCompare(b.name));
}

async function editRow(table, kind, row) {
  const f = {};
  const field = (label, el) => h('label', { class: 'field' }, label, el);
  const content = h('div');
  f.name = h('input', { class: 'ch-input', value: row ? row.name : '', required: true });
  content.append(field('Name', f.name));
  if (table === 'foods') {
    f.plural = h('input', { class: 'ch-input', value: row ? row.plural || '' : '', placeholder: 'Optional' });
    f.aliases = h('input', { class: 'ch-input', value: row ? (row.aliases || []).join(', ') : '', placeholder: 'Other names, comma separated' });
    f.label = h('select', { class: 'ch-select' }, h('option', { value: '' }, 'No aisle'), [...lib.labels.values()].sort((a, b) => a.name.localeCompare(b.name)).map((l) => h('option', { value: l.id, selected: row && row.label === l.id }, l.name)));
    f.on_hand = h('input', { type: 'checkbox', checked: !!(row && row.on_hand) });
    content.append(field('Plural', f.plural), field('Also called', f.aliases), field('Aisle', f.label), h('label', { class: 'ch-inline' }, f.on_hand, 'I usually have this'));
  }
  if (table === 'units') {
    f.plural = h('input', { class: 'ch-input', value: row ? row.plural || '' : '' });
    f.abbrev = h('input', { class: 'ch-input', value: row ? row.abbrev || '' : '' });
    f.aliases = h('input', { class: 'ch-input', value: row ? (row.aliases || []).join(', ') : '', placeholder: 'Other spellings, comma separated' });
    f.use_abbrev = h('input', { type: 'checkbox', checked: !!(row && row.use_abbrev) });
    f.fraction = h('input', { type: 'checkbox', checked: row ? row.fraction !== 0 : true });
    content.append(h('div', { class: 'ch-grid2' }, field('Plural', f.plural), field('Short form', f.abbrev)), field('Also written', f.aliases),
      h('label', { class: 'ch-inline' }, f.use_abbrev, 'Show the short form'), h('label', { class: 'ch-inline' }, f.fraction, 'Show amounts as fractions (½ not 0.5)'));
  }
  if (table === 'labels') {
    f.color = h('input', { type: 'color', value: row ? row.color || '#8a94a6' : '#8a94a6' });
    content.append(field('Colour', f.color));
  }
  if (table === 'orgs' && kind === 'tool') {
    f.on_hand = h('input', { type: 'checkbox', checked: !!(row && row.on_hand) });
    content.append(h('label', { class: 'ch-inline' }, f.on_hand, 'I have this'));
  }
  const v = await dialog(row ? `Edit ${row.name}` : 'Add', content, [{ label: 'Cancel', value: null }, { label: 'Save', primary: true, value: () => {
    const out = {};
    for (const [k, el] of Object.entries(f)) out[k] = el.type === 'checkbox' ? el.checked : el.value.trim();
    if (out.aliases !== undefined) out.aliases = out.aliases.split(',').map((x) => x.trim()).filter(Boolean);
    if (kind) out.kind = kind;
    return out;
  } }]);
  if (!v || !v.name) return;
  try {
    if (row) await api('PUT', `/api/v1/${table}/${row.id}`, v);
    else await api('POST', `/api/v1/${table}`, v);
    await sync();
  } catch (e) { fail(e); }
}

async function mergeRow(table, rows, row) {
  const sel = h('select', { class: 'ch-select' }, rows.filter((r) => r.id !== row.id).map((r) => h('option', { value: r.id }, r.name)));
  const into = await dialog(`Merge ${row.name} into…`, h('div', null, h('p', { class: 'muted' }, `Every recipe that uses "${row.name}" will use the one you pick, then "${row.name}" goes.`), h('label', { class: 'field' }, 'Merge into', sel)), [{ label: 'Cancel', value: null }, { label: 'Merge', primary: true, value: () => sel.value }]);
  if (!into) return;
  try { const r = await api('POST', `/api/v1/${table}/${row.id}/merge`, { into }); await sync(); toast(`Merged${r.recipes ? `; ${r.recipes} recipe${r.recipes === 1 ? '' : 's'} updated` : ''}`); } catch (e) { fail(e); }
}

export async function renderOrganise(main, { tab }) {
  if (!TABS.some((t) => t[0] === tab)) tab = 'categories';
  const editor = canAny('editor');
  const body = h('div');
  const search = h('input', { type: 'search', class: 'ch-input', placeholder: 'Find…' });
  const draw = () => {
    if (tab === 'tidy') return drawTidy(body, editor);
    const [, label, table, kind] = TABS.find((t) => t[0] === tab);
    const all = rowsFor(tab);
    const q = search.value.trim().toLowerCase();
    const rows = all.filter((r) => !q || r.name.toLowerCase().includes(q) || (r.aliases || []).some((a) => a.toLowerCase().includes(q)));
    body.replaceChildren(
      h('div', { class: 'ch-row' }, search, h('span', { class: 'ch-grow' }), h('span', { class: 'muted small' }, `${all.length} ${label.toLowerCase()}`),
        editor ? h('button', { type: 'button', class: 'btn primary', onclick: () => editRow(table, kind, null) }, icon('plus'), 'Add') : null),
      h('div', { class: 'ch-table' }, rows.slice(0, 500).map((r) => h('div', { class: 'ch-trow' },
        table === 'labels' ? h('span', { class: 'ch-dot', style: { background: r.color } }) : null,
        h('span', { class: 'ch-grow' }, tab === 'categories' || tab === 'tags' || tab === 'tools' ? h('a', { href: '#/', onclick: (e) => { e.preventDefault(); sessionStorage.setItem('chow:filter', JSON.stringify({ [tab]: [r.id] })); go('#/'); } }, r.name) : r.name,
          r.abbrev ? h('span', { class: 'muted small' }, ` (${r.abbrev})`) : null,
          table === 'foods' && r.label && lib.labels.get(r.label) ? h('span', { class: 'ch-badge' }, lib.labels.get(r.label).name) : null,
          r.on_hand ? h('span', { class: 'ch-badge' }, 'on hand') : null),
        table !== 'units' ? h('span', { class: 'muted small' }, r.count ? `${r.count}` : '') : null,
        editor ? h('button', { type: 'button', class: 'icon-btn tiny', title: 'More', onclick: (e) => menu(e.currentTarget, [
          { label: 'Edit', icon: 'edit', onclick: () => editRow(table, kind, r) },
          { label: 'Merge into…', icon: 'copy', onclick: () => mergeRow(table, all, r) },
          { label: 'Delete', icon: 'trash', danger: true, onclick: async () => { if (await confirm(`Delete ${r.name}?`, r.count ? `It comes off ${r.count} recipe${r.count === 1 ? '' : 's'}.` : 'Nothing uses it.', { ok: 'Delete', danger: true })) { await api('DELETE', `/api/v1/${table}/${r.id}`).catch(fail); sync().catch(() => null); } } },
        ]) }, icon('more')) : null))),
      rows.length > 500 ? h('p', { class: 'muted small' }, 'Showing the first 500. Search to narrow down.') : null);
  };
  search.addEventListener('input', draw);
  main.replaceChildren(...page('Organise', h('div', { class: 'ch-page' },
    h('div', { class: 'ch-head' }, h('h1', null, 'Organise')),
    h('nav', { class: 'ch-tabs' }, TABS.map(([id, label]) => h('a', { href: `#/organise/${id}`, class: id === tab ? 'on' : '' }, label))),
    body)));
  draw();
  const off = onChange(() => { if (!main.contains(body)) return off(); if (tab !== 'tidy') draw(); });
}

async function drawTidy(body, editor) {
  body.replaceChildren(h('p', { class: 'muted' }, 'Looking for things no recipe uses…'));
  let u;
  try { u = await api('GET', '/api/v1/unused'); } catch (e) { body.replaceChildren(h('p', { class: 'muted' }, e.message)); return; }
  const groups = [['Categories, tags and tools', 'orgs', u.orgs], ['Ingredients', 'foods', u.foods], ['Units', 'units', u.units]];
  const picked = new Set();
  body.replaceChildren(
    h('p', { class: 'muted' }, 'These aren\'t used by any recipe. Tick the ones to delete.'),
    ...groups.map(([label, table, rows]) => h('section', null, h('h3', null, `${label} (${rows.length})`),
      rows.length ? h('div', { class: 'ch-chips' }, rows.map((r) => h('label', { class: 'ch-chip' }, h('input', { type: 'checkbox', disabled: !editor, onchange: (e) => { const k = `${table}/${r.id}`; if (e.target.checked) picked.add(k); else picked.delete(k); } }), r.name))) : h('p', { class: 'muted small' }, 'All used.'))),
    editor ? h('button', { type: 'button', class: 'btn danger', onclick: async () => {
      if (!picked.size) return toast('Tick something first');
      if (!(await confirm(`Delete ${picked.size} unused item${picked.size === 1 ? '' : 's'}?`, 'No recipe uses them.', { ok: 'Delete', danger: true }))) return;
      for (const k of picked) await api('DELETE', `/api/v1/${k}`).catch(() => null);
      await sync().catch(() => null);
      drawTidy(body, editor);
    } }, icon('trash'), 'Delete ticked') : null);
}
