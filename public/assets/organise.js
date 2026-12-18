// Organise the library: categories, tags, tools, ingredients (foods), units, aisles (labels),
// with add, edit, merge and a clean-up of things no recipe uses.
import { h, icon, api, toast, fail, dialog, confirm, menu } from './ui.js';
import { lib, onChange, sync } from './store.js';
import { page, go, canAny } from './app.js';
import { foodGroups, orgGroups, titleCase } from './tidyrules.js';
import { unitInfo } from './ingredients.js';

const TABS = [
  ['categories', 'Categories', 'orgs', 'category'],
  ['tags', 'Tags', 'orgs', 'tag'],
  ['tools', 'Tools', 'orgs', 'tool'],
  ['foods', 'Ingredients', 'foods'],
  ['units', 'Units', 'units'],
  ['aisles', 'Aisles', 'labels'],
  ['clean', 'Clean up'],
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
    if (tab === 'clean') return drawClean(body, editor);
    const [, label, table, kind] = TABS.find((t) => t[0] === tab);
    const all = rowsFor(tab);
    const q = search.value.trim().toLowerCase();
    const rows = all.filter((r) => !q || r.name.toLowerCase().includes(q) || (r.aliases || []).some((a) => a.toLowerCase().includes(q)));
    body.replaceChildren(
      h('div', { class: 'ch-row' }, search, h('span', { class: 'ch-grow' }), h('span', { class: 'muted small' }, `${all.length} ${label.toLowerCase()}`),
        editor ? h('button', { type: 'button', class: 'btn primary', onclick: () => editRow(table, kind, null) }, icon('plus'), 'Add') : null),
      h('div', { class: 'ch-table' }, rows.slice(0, 500).map((r) => h('div', { class: 'ch-trow' },
        table === 'labels' ? h('span', { class: 'ch-dot', style: { background: r.color } }) : null,
        h('span', { class: 'ch-grow' }, tab === 'categories' || tab === 'tags' || tab === 'tools' ? h('a', { href: '#/meals', onclick: (e) => { e.preventDefault(); sessionStorage.setItem('chow:filter', JSON.stringify({ [tab]: [r.id] })); go('#/meals'); } }, r.name) : r.name,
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
  const off = onChange(() => { if (!main.contains(body)) return off(); if (tab !== 'tidy' && tab !== 'clean') draw(); });
}

// Tick boxes for a list, all unticked to start, with "All" and "None". keys: what each row
// stands for; row(key, box) draws one row around its box. -> { el, picked, set(keys, on) }
function ticks(keys, row, { chips = false, scroll = false, disabled = false, onChange = () => {} } = {}) {
  const picked = new Set();
  const boxes = new Map();
  const set = (list, on) => { for (const k of list) { if (on) picked.add(k); else picked.delete(k); const b = boxes.get(k); if (b) b.checked = on; } onChange(picked); };
  const items = keys.map((k) => {
    const box = h('input', { type: 'checkbox', disabled, onchange: (e) => set([k], e.target.checked) });
    boxes.set(k, box);
    return row(k, box);
  });
  const el = h('div', null,
    keys.length > 1 && !disabled ? allNone(() => set(keys, true), () => set(keys, false)) : null,
    h('div', { class: `${chips ? 'ch-chips' : 'ch-table'}${scroll ? ' ch-scrollbox' : ''}` }, items));
  return { el, picked, set };
}

function allNone(all, none) {
  return h('div', { class: 'ch-allnone small' }, 'Select ',
    h('button', { type: 'button', class: 'linkish', onclick: all }, 'all'), ' · ',
    h('button', { type: 'button', class: 'linkish', onclick: none }, 'none'));
}

async function drawTidy(body, editor) {
  body.replaceChildren(h('p', { class: 'muted' }, 'Looking for things no recipe uses…'));
  let u;
  try { u = await api('GET', '/api/v1/unused'); } catch (e) { body.replaceChildren(h('p', { class: 'muted' }, e.message)); return; }
  const groups = [['Categories, tags and tools', 'orgs', u.orgs], ['Ingredients', 'foods', u.foods], ['Units', 'units', u.units]];
  const lists = [];
  body.replaceChildren(
    photoFinder(editor),
    h('h3', null, 'Unused'),
    h('p', { class: 'muted' }, 'These aren\'t used by any recipe. Tick the ones to delete.'),
    ...groups.map(([label, table, rows]) => {
      const t = ticks(rows.map((r) => `${table}/${r.id}`), (k, box) => h('label', { class: 'ch-chip' }, box, rows.find((r) => `${table}/${r.id}` === k).name), { chips: true, disabled: !editor });
      lists.push(t);
      return h('section', null, h('h3', null, `${label} (${rows.length})`), rows.length ? t.el : h('p', { class: 'muted small' }, 'All used.'));
    }),
    editor ? h('button', { type: 'button', class: 'btn danger', onclick: async () => {
      const picked = lists.flatMap((t) => [...t.picked]);
      if (!picked.length) return toast('Tick something first');
      if (!(await confirm(`Delete ${picked.length} unused item${picked.length === 1 ? '' : 's'}?`, 'No recipe uses them.', { ok: 'Delete', danger: true }))) return;
      for (const k of picked) await api('DELETE', `/api/v1/${k}`).catch(() => null);
      await sync().catch(() => null);
      drawTidy(body, editor);
    } }, icon('trash'), 'Delete ticked') : null);
}

// Recipes with no photo: look on each ticked one's source page, one recipe at a time.
function photoFinder(editor) {
  const missing = () => [...lib.recipes.values()].filter((r) => !r.image).sort((a, b) => a.name.localeCompare(b.name));
  const box = h('section', { class: 'ch-photofind' });
  let running = false;
  let stop = false;
  let picked = new Set();
  const draw = (note, misses = []) => {
    const list = missing();
    const go = h('button', { type: 'button', class: 'btn primary', disabled: true, onclick: () => run() }, icon('camera'), 'Find photos');
    const label = (n) => { go.disabled = !n; go.replaceChildren(icon('camera'), n ? `Find photos for ${n}` : 'Tick recipes first'); };
    const t = ticks(list.map((r) => r.id), (id, b) => { const r = lib.recipes.get(id); return h('label', { class: 'ch-trow' }, b, h('span', { class: 'ch-grow' }, r.name)); },
      { scroll: true, disabled: !editor || running, onChange: (p) => { picked = p; label(p.size); } });
    if (!running) picked = t.picked;
    label(picked.size);
    box.replaceChildren(
      h('h3', null, `Recipes without a photo (${list.length})`),
      list.length ? h('p', { class: 'muted' }, 'Satchel can fetch the photo from each recipe\'s web page, if it has one. Tick the ones to look for.') : h('p', { class: 'muted small' }, 'Every recipe has a photo.'),
      note ? h('p', { class: 'small', role: 'status' }, note) : null,
      list.length && !running ? t.el : null,
      editor && list.length ? h('div', { class: 'ch-row' }, running ? h('button', { type: 'button', class: 'btn', onclick: () => { stop = true; } }, 'Stop') : go) : null,
      editor && misses.length && !running ? h('div', { class: 'ch-row' }, h('button', { type: 'button', class: 'btn', onclick: () => review(misses.map(([r]) => r)) }, icon('search'), `Choose photos from other sites for ${misses.length}`),
        h('span', { class: 'muted small' }, 'You pick each one; nothing is saved until you do.')) : null,
      editor && list.length && !running && !misses.length ? h('p', { class: 'small' }, h('button', { type: 'button', class: 'linkish', onclick: () => { const l = missing().filter((r) => picked.has(r.id)); if (!l.length) return toast('Tick recipes first'); review(l); } }, 'Or choose photos from other sites for the ticked recipes')) : null,
      misses.length ? h('details', null, h('summary', { class: 'small' }, `${misses.length} not found`),
        h('ul', { class: 'ch-list small' }, misses.map(([r, why]) => h('li', null, h('a', { href: `#/r/${r.slug}` }, r.name), h('span', { class: 'muted' }, ` · ${why}`))))) : null);
  };
  const review = async (list) => {
    const { reviewPhotos } = await import('./photoideas.js');
    const saved = await reviewPhotos(list);
    await sync().catch(() => null);
    draw(`Saved ${saved} photo${saved === 1 ? '' : 's'} from other sites.`);
    drawShared();
  };
  const run = async () => {
    const list = missing().filter((r) => picked.has(r.id));
    running = true; stop = false;
    let found = 0;
    const misses = [];
    for (const [n, r] of list.entries()) {
      if (stop || !box.isConnected) break;
      draw(`Looking for ${n + 1} of ${list.length}: ${r.name}… (${found} found)`, misses);
      try {
        const out = await api('POST', `/api/v1/recipes/${r.id}/find-photo`, {});
        if (out.image) { found++; lib.recipes.set(r.id, { ...lib.recipes.get(r.id), image: out.image }); }
      } catch (e) {
        misses.push([r, e.message]);
        if (e.code === 'paused') break;
      }
    }
    running = false;
    picked = new Set();
    await sync().catch(() => null);
    draw(`${stop ? 'Stopped. ' : ''}Found ${found} photo${found === 1 ? '' : 's'}.`, misses);
    drawShared();
  };
  draw();
  const shared = h('div');
  const wrap = h('div', null, box, shared);
  // Photos that are the same picture on several recipes (a site's logo, not the dish).
  const drawShared = async () => {
    let groups = [];
    try { groups = (await api('GET', '/api/v1/photos/shared')).groups || []; } catch { return; }
    const recipes = groups.flatMap((g) => g.recipes);
    if (!recipes.length) return shared.replaceChildren();
    const btn = h('button', { type: 'button', class: 'btn danger', disabled: true }, icon('trash'), 'Tick pictures first');
    const t = ticks(recipes.map((r) => r.id), (id, b) => { const r = recipes.find((x) => x.id === id); return h('label', { class: 'ch-trow' }, b, h('span', { class: 'ch-grow' }, h('a', { href: `#/r/${r.slug}`, onclick: (e) => e.stopPropagation() }, r.name))); },
      { scroll: true, disabled: !editor, onChange: (p) => { btn.disabled = !p.size; btn.replaceChildren(icon('trash'), p.size ? `Remove ${p.size} picture${p.size === 1 ? '' : 's'}` : 'Tick pictures first'); } });
    btn.onclick = async () => {
      btn.disabled = true;
      const ids = [...t.picked];
      for (const id of ids) {
        await api('DELETE', `/api/v1/recipes/${id}/image`).catch(() => null);
        const x = lib.recipes.get(id);
        if (x) lib.recipes.set(id, { ...x, image: null });
      }
      await sync().catch(() => null);
      toast(`Removed ${ids.length} picture${ids.length === 1 ? '' : 's'}`);
      draw();
      drawShared();
    };
    shared.replaceChildren(h('section', { class: 'ch-photofind' },
      h('h3', null, `Same picture on several recipes (${recipes.length})`),
      h('p', { class: 'muted' }, 'These recipes all have the very same picture, usually a website\'s logo rather than the dish. Tick the ones to remove.'),
      t.el,
      editor ? h('div', { class: 'ch-row' }, btn) : null));
  };
  drawShared();
  return wrap;
}

// Clean up: ingredient names, tags and units that are the same thing written differently, and
// names with no capital. Each suggestion can be unticked; nothing changes until "Apply".
function cleanSuggestions() {
  const uses = new Map();
  for (const r of lib.recipes.values()) for (const k of ['foods', 'categories', 'tags', 'tools']) for (const x of r[k] || []) uses.set(x, (uses.get(x) || 0) + 1);
  const out = [];
  for (const g of foodGroups([...lib.foods.values()].map((f) => ({ ...f, uses: uses.get(f.id) || 0 })))) {
    const n = g.members.reduce((a, m) => a + (m.food.uses || 0), 0) + (g.target ? g.target.uses || 0 : 0);
    out.push({ kind: 'food', g, n, text: [h('b', null, g.target ? g.target.name : g.newName), g.target ? null : h('span', { class: 'ch-badge' }, 'new'), ' ← ',
      g.members.map((m, i) => [i ? ', ' : '', m.food.name, m.prep ? h('span', { class: 'muted' }, ` (note: ${m.prep})`) : g.target && m.food.name.toLowerCase() === g.target.name.toLowerCase() ? h('span', { class: 'muted' }, ' (a second copy)') : null])] });
  }
  for (const g of orgGroups([...lib.orgs.values()].map((o) => ({ ...o, uses: uses.get(o.id) || 0 })))) {
    out.push({ kind: 'org', g, n: g.members.length, text: [h('b', null, g.target.name), h('span', { class: 'muted' }, ` ${g.target.kind}`), ' ← ', g.members.map((m) => m.name).join(', ')] });
  }
  const units = [...lib.units.values()];
  const byBase = new Map();
  for (const u of units) { const b = unitInfo(u); if (!b) continue; if (!byBase.has(b.key)) byBase.set(b.key, []); byBase.get(b.key).push(u); }
  for (const list of byBase.values()) if (list.length > 1) out.push({ kind: 'unit', g: { target: list[0], members: list.slice(1) }, n: list.length - 1, text: [h('b', null, list[0].name), ' ← ', list.slice(1).map((u) => u.name).join(', ')] });
  for (const o of lib.orgs.values()) if (titleCase(o.name) !== o.name) out.push({ kind: 'caps', o, n: 1, text: [o.name, ' → ', h('b', null, titleCase(o.name)), h('span', { class: 'muted' }, ` ${o.kind}`)] });
  return out;
}

function drawClean(body, editor) {
  const all = cleanSuggestions();
  const on = new Set();
  const boxes = new Map();
  const sections = [
    ['food', 'Ingredients that are the same thing', 'Plurals, capitals and words like "chopped" or "large" are merged into one ingredient. The extra words move to each recipe\'s ingredient note, so nothing is lost.'],
    ['org', 'Tags, categories and tools written two ways', ''],
    ['unit', 'Units that are the same measure', ''],
    ['caps', 'Names without a capital letter', ''],
  ];
  const status = h('p', { class: 'small', role: 'status' });
  const apply = h('button', { type: 'button', class: 'btn primary', disabled: true }, icon('check'), 'Tick changes first');
  const count = () => { const n = on.size; apply.replaceChildren(icon('check'), n ? `Apply ${n} change${n === 1 ? '' : 's'}` : 'Tick changes first'); apply.disabled = !editor || !n; };
  const set = (idx, v) => { for (const i of idx) { if (v) on.add(i); else on.delete(i); const b = boxes.get(i); if (b) b.checked = v; } count(); };
  const everything = all.map((x, i) => i);
  apply.onclick = async () => {
    const todo = all.filter((x, i) => on.has(i));
    apply.disabled = true;
    let done = 0;
    const errors = [];
    for (const x of todo) {
      status.textContent = `Working… ${done} of ${todo.length}`;
      try { await applyOne(x); } catch (e) { errors.push(`${e.message}`); }
      done++;
    }
    await sync().catch(() => null);
    toast(errors.length ? `Done, with ${errors.length} problem${errors.length === 1 ? '' : 's'}` : 'Done');
    drawClean(body, editor);
    if (errors.length) body.prepend(h('p', { class: 'ch-callout' }, errors.slice(0, 5).join(' · ')));
  };
  body.replaceChildren(
    all.length ? h('p', { class: 'muted' }, 'Satchel found these. Tick the changes you want, then apply.') : h('p', { class: 'muted' }, 'Nothing to clean up. Every ingredient, tag and unit has one name.'),
    all.length > 1 && editor ? allNone(() => set(everything, true), () => set(everything, false)) : null,
    ...sections.map(([kind, title, note]) => {
      const rows = all.map((x, i) => [x, i]).filter(([x]) => x.kind === kind);
      if (!rows.length) return null;
      const idx = rows.map(([, i]) => i);
      return h('section', { class: 'ch-clean' }, h('h3', null, `${title} (${rows.length})`), note ? h('p', { class: 'muted small' }, note) : null,
        rows.length > 1 && editor ? allNone(() => set(idx, true), () => set(idx, false)) : null,
        h('div', { class: 'ch-table' }, rows.map(([x, i]) => {
          const b = h('input', { type: 'checkbox', disabled: !editor, onchange: (e) => set([i], e.target.checked) });
          boxes.set(i, b);
          return h('label', { class: 'ch-trow' }, b, h('span', { class: 'ch-grow' }, x.text),
            x.kind === 'food' && x.n ? h('span', { class: 'muted small' }, `${x.n} use${x.n === 1 ? '' : 's'}`) : null);
        })));
    }),
    all.length && editor ? h('div', { class: 'ch-row ch-sticky-foot' }, apply, status) : null);
}

async function applyOne(x) {
  if (x.kind === 'caps') return api('PUT', `/api/v1/orgs/${x.o.id}`, { name: titleCase(x.o.name) });
  const table = x.kind === 'food' ? 'foods' : x.kind === 'org' ? 'orgs' : 'units';
  let into = x.g.target && x.g.target.id;
  if (x.kind === 'food') {
    if (!into) into = (await api('POST', '/api/v1/foods', { name: x.g.newName, plural: x.g.plural || undefined })).id;
    else if (x.g.plural && !x.g.target.plural && x.g.plural !== x.g.target.name.toLowerCase()) await api('PUT', `/api/v1/foods/${into}`, { plural: x.g.plural });
  }
  for (const m of x.g.members) {
    const id = (m.food || m).id;
    await api('POST', `/api/v1/${table}/${id}/merge`, { into, note: m.prep || undefined });
  }
}
