// Recipe editor (also used to check an imported draft before saving it).
import { h, icon, api, toast, fail, confirm, dialog, img, shrink, pickFile } from './ui.js';
import { lib, getRecipe, unitList, foodList, orgsOf, putRecipeSummary, sync } from './store.js';
import { page, go, state, canIn } from './app.js';
import { parseIngredient, showIngredient, fmtNum } from './ingredients.js';
import { multiPick } from './recipes.js';
import { draftToRecipe } from './drafts.js';

let pending = null; // a draft waiting for #/r/new/edit

export { draftToRecipe };

export function editDraft(draft) { pending = draftToRecipe(draft); go('#/r/new/edit'); }
export function editBlank() { pending = draftToRecipe({ name: '', ingredientLines: [''], steps: [{ text: '' }] }); go('#/r/new/edit'); }

const field = (label, input, hint) => h('label', { class: 'field' }, label, input, hint ? h('span', { class: 'small muted' }, hint) : null);

export async function renderEditor(main, { slug }) {
  let r;
  let isNew = slug === 'new';
  if (isNew) {
    if (!pending) { go('#/new'); return; }
    r = structuredClone(pending);
  } else {
    const d = await getRecipe(slug);
    if (!d.canEdit) { main.replaceChildren(...page('Edit', h('div', { class: 'ch-page' }, h('h1', null, 'You can\'t edit this recipe'), h('p', null, 'Ask an editor in its household.')))); return; }
    r = structuredClone(d.recipe);
  }
  r.categoriesNames = r.categoriesNames || [];
  r.tagsNames = r.tagsNames || [];
  r.toolsNames = r.toolsNames || [];
  let dirty = false;
  const mark = () => { dirty = true; };
  const units = unitList().sort((a, b) => a.name.localeCompare(b.name));
  const foods = foodList().sort((a, b) => a.name.localeCompare(b.name));
  const unitById = new Map(units.map((u) => [u.id, u]));
  const foodById = new Map(foods.map((f) => [f.id, f]));
  const unitByName = new Map();
  for (const u of units) for (const n of [u.name, u.plural, u.abbrev, ...(u.aliases || [])]) if (n) unitByName.set(n.toLowerCase(), u.id);
  const foodByName = new Map();
  for (const f of foods) for (const n of [f.name, f.plural, ...(f.aliases || [])]) if (n) foodByName.set(n.toLowerCase(), f.id);
  const unitDl = h('datalist', { id: 'ch-units' }, units.map((u) => h('option', { value: u.name })));
  const foodDl = h('datalist', { id: 'ch-foods' }, foods.map((f) => h('option', { value: f.name })));

  const name = h('input', { class: 'ch-input big', value: r.name || '', placeholder: 'Recipe name', required: true, oninput: mark });
  const desc = h('textarea', { rows: 3, oninput: mark }, r.description || '');
  const num = (v, ph) => h('input', { class: 'ch-input', type: 'number', min: '0', step: 'any', value: v ?? '', placeholder: ph, oninput: mark });
  const servings = num(r.servings, '4');
  const yieldText = h('input', { class: 'ch-input', value: r.yieldText || '', placeholder: '12 muffins', oninput: mark });
  const prep = num(r.prepMin, 'min');
  const cookT = num(r.cookMin, 'min');
  const other = num(r.performMin, 'min');
  const total = num(r.totalMin, 'min');
  const source = h('input', { class: 'ch-input', type: 'url', value: r.sourceUrl || '', placeholder: 'https://', oninput: mark });
  const bookNames = [...new Set([...lib.recipes.values()].map((x) => x.book).filter(Boolean))].sort((a, b) => a.localeCompare(b));
  const bookIn = h('input', { class: 'ch-input', value: (r.book && r.book.name) || '', placeholder: 'e.g. Jamie\'s 30-Minute Meals', list: 'ch-book-names', oninput: mark, maxlength: 120 });
  const pageIn = h('input', { class: 'ch-input', value: (r.book && r.book.page) || '', placeholder: 'Page', inputmode: 'numeric', oninput: mark, maxlength: 20, style: { maxWidth: '7rem' } });
  const bookList = h('datalist', { id: 'ch-book-names' }, bookNames.map((n) => h('option', { value: n })));
  const editorHouseholds = state.me.households.filter((x) => canIn(x.id, 'editor'));
  const household = editorHouseholds.length > 1 ? h('select', { class: 'ch-select' }, editorHouseholds.map((x) => h('option', { value: x.id, selected: x.id === (r.household || state.household) }, x.name))) : null;

  // Image
  const imgBox = h('div', { class: 'ch-img-edit' });
  let newImage = null;
  const drawImg = () => {
    const src = newImage ? URL.createObjectURL(newImage) : r.image ? img(r.image) : r.imageUrl || null;
    imgBox.replaceChildren(src ? h('img', { src, alt: '' }) : h('div', { class: 'ch-card-noimg' }, icon('camera')),
      h('div', { class: 'ch-row' },
        h('button', { type: 'button', class: 'btn small', onclick: async () => { const f = await pickFile('image/*'); if (f) { newImage = await shrink(f); mark(); drawImg(); } } }, icon('upload'), src ? 'Replace' : 'Add picture'),
        !isNew ? h('button', { type: 'button', class: 'btn small', onclick: async () => {
          const u = await dialog('Picture from a web address', h('label', { class: 'field' }, 'Address', h('input', { class: 'ch-input', type: 'url', name: 'u' })), [{ label: 'Cancel', value: null }, { label: 'Use it', primary: true, value: (f) => f.u.value }]);
          if (!u) return;
          try { const x = await api('POST', `/api/v1/recipes/${r.id}/image-url`, { url: u }); r.image = x.image; drawImg(); toast('Picture saved'); } catch (e) { fail(e); }
        } }, icon('link'), 'From a link') : null,
        src ? h('button', { type: 'button', class: 'btn small ghost', onclick: async () => { if (newImage) { newImage = null; } else if (r.image && !isNew) { await api('DELETE', `/api/v1/recipes/${r.id}/image`).catch(fail); r.image = null; } else r.imageUrl = ''; drawImg(); } }, 'Remove') : null));
  };
  drawImg();

  // Organisers
  const orgBox = h('div', { class: 'ch-row' });
  const drawOrgs = () => {
    orgBox.replaceChildren(...[['categories', 'category', 'Categories'], ['tags', 'tag', 'Tags'], ['tools', 'tool', 'Tools']].map(([key, kind, label]) => {
      const names = [...(r[key] || []).map((id) => (lib.orgs.get(id) || {}).name).filter(Boolean), ...r[`${key}Names`]];
      return h('div', { class: 'ch-org-edit' }, h('span', { class: 'muted small' }, label),
        h('div', { class: 'ch-chips' }, names.map((n) => h('span', { class: `ch-badge ${key}` }, n)),
          h('button', { type: 'button', class: 'btn small', onclick: (e) => multiPick(e.currentTarget, label, orgsOf(kind), r[key] || [], (ids) => { r[key] = ids; mark(); drawOrgs(); }) }, 'Choose'),
          h('button', { type: 'button', class: 'btn small ghost', onclick: async () => {
            const v = await dialog(`New ${kind}`, h('label', { class: 'field' }, 'Name', h('input', { class: 'ch-input', name: 'n' })), [{ label: 'Cancel', value: null }, { label: 'Add', primary: true, value: (f) => f.n.value.trim() }]);
            if (v && !r[`${key}Names`].includes(v)) { r[`${key}Names`].push(v); mark(); drawOrgs(); }
          } }, icon('plus'), 'New')));
    }));
  };
  drawOrgs();

  // Ingredients
  const ingBox = h('div', { class: 'ch-ing-edit' });
  const ingRow = (ing, idx) => {
    const unitName = ing.unit ? (unitById.get(ing.unit) || {}).name || '' : ing.unitText || '';
    const foodName = ing.food ? (foodById.get(ing.food) || {}).name || '' : ing.foodText || '';
    const q = h('input', { class: 'ch-input q', value: ing.quantity != null ? fmtNum(ing.quantity, { fraction: false }) + (ing.quantityMax != null ? `-${fmtNum(ing.quantityMax, { fraction: false })}` : '') : '', placeholder: 'Amount', 'aria-label': 'Amount', oninput: (e) => {
      const m = /^\s*([\d.,/ ]+)?(?:\s*-\s*([\d.,/ ]+))?\s*$/.exec(e.target.value);
      const p = (s) => { if (!s) return null; s = s.trim(); const f = /^(\d+)\s+(\d+)\/(\d+)$/.exec(s) || /^()(\d+)\/(\d+)$/.exec(s); if (f) return (+f[1] || 0) + +f[2] / +f[3]; const n = parseFloat(s.replace(',', '.')); return Number.isFinite(n) ? n : null; };
      ing.quantity = m ? p(m[1]) : null; ing.quantityMax = m ? p(m[2]) : null; mark();
    } });
    const u = h('input', { class: 'ch-input u', value: unitName, list: 'ch-units', placeholder: 'Unit', 'aria-label': 'Unit', oninput: (e) => { const v = e.target.value.trim(); const id = unitByName.get(v.toLowerCase()); ing.unit = id || null; ing.unitText = id ? '' : v; mark(); } });
    const f = h('input', { class: 'ch-input f', value: foodName, list: 'ch-foods', placeholder: 'Ingredient', 'aria-label': 'Ingredient', oninput: (e) => { const v = e.target.value.trim(); const id = foodByName.get(v.toLowerCase()); ing.food = id || null; ing.foodText = id ? '' : v; mark(); } });
    const n = h('input', { class: 'ch-input n', value: ing.note || '', placeholder: 'Note', 'aria-label': 'Note', oninput: (e) => { ing.note = e.target.value; mark(); } });
    const move = (d) => { const j = idx + d; if (j < 0 || j >= r.ingredients.length) return; [r.ingredients[idx], r.ingredients[j]] = [r.ingredients[j], r.ingredients[idx]]; mark(); drawIngs(); };
    const plain = ing.disableAmount;
    return h('div', { class: 'ch-ing-row-wrap' },
      ing.title != null && ing.title !== undefined && ing.titleOn !== false && ing.title !== '' ? h('input', { class: 'ch-input ch-sec-title', value: ing.title, placeholder: 'Section title (e.g. For the sauce)', oninput: (e) => { ing.title = e.target.value; mark(); } }) : null,
      h('div', { class: `ch-ing-row${plain ? ' plain' : ''}` },
        plain ? h('input', { class: 'ch-input grow', value: ing.original || showIngredient(ing, { units: unitById, foods: foodById }).text, oninput: (e) => { ing.original = e.target.value; ing.note = e.target.value; mark(); } }) : [q, u, f, n],
        h('button', { type: 'button', class: 'icon-btn small', title: 'More', onclick: (e) => import('./ui.js').then(({ menu }) => menu(e.currentTarget, [
          { label: 'Move up', onclick: () => move(-1) }, { label: 'Move down', onclick: () => move(1) },
          { label: ing.title ? 'Remove section title' : 'Start a section here', onclick: () => { ing.title = ing.title ? '' : 'Section'; mark(); drawIngs(); } },
          { label: plain ? 'Use amount, unit and ingredient' : 'Plain text (no amount)', onclick: () => { ing.disableAmount = !plain; if (!plain) ing.original = showIngredient(ing, { units: unitById, foods: foodById }).text; mark(); drawIngs(); } },
          { label: 'Link another recipe', onclick: async () => {
            const sel = h('select', { class: 'ch-select' }, h('option', { value: '' }, 'None'), [...lib.recipes.values()].filter((x) => x.id !== r.id).sort((a, b) => a.name.localeCompare(b.name)).map((x) => h('option', { value: x.id, selected: x.id === ing.recipe }, x.name)));
            const v = await dialog('Use a recipe as an ingredient', field('Recipe', sel), [{ label: 'Cancel', value: null }, { label: 'Link', primary: true, value: () => sel.value }]);
            if (v !== null) { ing.recipe = v || null; if (v && !ing.foodText && !ing.food) ing.foodText = lib.recipes.get(v).name; mark(); drawIngs(); }
          } },
          'sep', { label: 'Delete', danger: true, onclick: () => { r.ingredients.splice(idx, 1); for (const s of r.steps) s.ingredients = (s.ingredients || []).filter((x) => x !== ing.id); mark(); drawIngs(); } },
        ])) }, icon('more'))),
      ing.recipe ? h('div', { class: 'small muted' }, 'Recipe: ', (lib.recipes.get(ing.recipe) || {}).name || '?') : null);
  };
  const drawIngs = () => ingBox.replaceChildren(...r.ingredients.map(ingRow));
  drawIngs();
  const pasteIngredients = async () => {
    const v = await dialog('Paste ingredients', h('label', { class: 'field' }, 'One per line', h('textarea', { rows: 10, name: 't', placeholder: '2 cups plain flour\n1 tsp salt\n3 eggs, beaten' })), [{ label: 'Cancel', value: null }, { label: 'Add', primary: true, value: (f) => f.t.value }]);
    if (!v) return;
    const lines = v.split('\n').map((s) => s.trim()).filter(Boolean);
    let title = null;
    for (const line of lines) {
      if (/:$/.test(line) && line.length < 60) { title = line.slice(0, -1); continue; }
      const x = { id: crypto.randomUUID(), ...parseIngredient(line, { units, foods }) };
      if (title) { x.title = title; title = null; }
      r.ingredients.push(x);
    }
    r.ingredients = r.ingredients.filter((i) => i.food || i.foodText || i.original || i.quantity != null || i.title);
    mark(); drawIngs();
  };

  // Steps
  const stepBox = h('div', { class: 'ch-step-edit' });
  const drawSteps = () => stepBox.replaceChildren(...r.steps.map((s, idx) => {
    const t = h('textarea', { rows: 3, placeholder: `Step ${idx + 1}`, oninput: (e) => { s.text = e.target.value; mark(); } }, s.text || '');
    const linked = (s.ingredients || []).map((id) => r.ingredients.find((i) => i.id === id)).filter(Boolean);
    return h('div', { class: 'ch-step-row' },
      s.title !== undefined && s.title !== '' ? h('input', { class: 'ch-input ch-sec-title', value: s.title, placeholder: 'Section title', oninput: (e) => { s.title = e.target.value; mark(); } }) : null,
      h('div', { class: 'ch-row top' }, h('span', { class: 'ch-step-num' }, idx + 1), t,
        h('button', { type: 'button', class: 'icon-btn small', title: 'More', onclick: (e) => import('./ui.js').then(({ menu }) => menu(e.currentTarget, [
          { label: 'Move up', onclick: () => { if (idx > 0) { [r.steps[idx - 1], r.steps[idx]] = [r.steps[idx], r.steps[idx - 1]]; mark(); drawSteps(); } } },
          { label: 'Move down', onclick: () => { if (idx < r.steps.length - 1) { [r.steps[idx + 1], r.steps[idx]] = [r.steps[idx], r.steps[idx + 1]]; mark(); drawSteps(); } } },
          { label: s.title ? 'Remove section title' : 'Start a section here', onclick: () => { s.title = s.title ? '' : 'Section'; mark(); drawSteps(); } },
          { label: 'Link ingredients', onclick: (ev) => multiPick(t, 'Ingredients in this step', r.ingredients.filter((i) => i.food || i.foodText || i.original).map((i) => ({ id: i.id, name: showIngredient(i, { units: unitById, foods: foodById }).text })), s.ingredients || [], (ids) => { s.ingredients = ids; mark(); drawSteps(); }) },
          'sep', { label: 'Delete step', danger: true, onclick: () => { r.steps.splice(idx, 1); mark(); drawSteps(); } },
        ])) }, icon('more'))),
      linked.length ? h('div', { class: 'ch-step-ings' }, linked.map((i) => h('span', { class: 'ch-badge' }, showIngredient(i, { units: unitById, foods: foodById }).text))) : null);
  }));
  drawSteps();
  const pasteSteps = async () => {
    const v = await dialog('Paste steps', h('label', { class: 'field' }, 'One step per paragraph or line', h('textarea', { rows: 10, name: 't' })), [{ label: 'Cancel', value: null }, { label: 'Add', primary: true, value: (f) => f.t.value }]);
    if (!v) return;
    for (const p of v.split(/\n+/).map((s) => s.replace(/^\s*(\d+[.)]|step \d+:?)\s*/i, '').trim()).filter(Boolean)) r.steps.push({ id: crypto.randomUUID(), title: '', text: p, ingredients: [] });
    r.steps = r.steps.filter((s) => s.text || s.title);
    mark(); drawSteps();
  };

  // Notes, nutrition, settings, extras
  const notesBox = h('div');
  r.notes = r.notes || [];
  const drawNotes = () => notesBox.replaceChildren(...r.notes.map((n, idx) => h('div', { class: 'ch-note-edit' },
    h('div', { class: 'ch-row' }, h('input', { class: 'ch-input ch-grow', value: n.title || '', placeholder: 'Title', oninput: (e) => { n.title = e.target.value; mark(); } }), h('button', { type: 'button', class: 'icon-btn small', onclick: () => { r.notes.splice(idx, 1); mark(); drawNotes(); } }, icon('trash'))),
    h('textarea', { rows: 2, oninput: (e) => { n.text = e.target.value; mark(); } }, n.text || ''))));
  drawNotes();
  r.nutrition = r.nutrition || {};
  const NUT = [['calories', 'Calories'], ['fatContent', 'Fat'], ['saturatedFatContent', 'Saturated fat'], ['carbohydrateContent', 'Carbohydrate'], ['sugarContent', 'Sugar'], ['fiberContent', 'Fibre'], ['proteinContent', 'Protein'], ['sodiumContent', 'Sodium'], ['cholesterolContent', 'Cholesterol'], ['transFatContent', 'Trans fat'], ['unsaturatedFatContent', 'Unsaturated fat']];
  const nutBox = h('div', { class: 'ch-grid3' }, NUT.map(([k, l]) => field(l, h('input', { class: 'ch-input', value: r.nutrition[k] || '', oninput: (e) => { r.nutrition[k] = e.target.value; mark(); } }))));
  r.settings = r.settings || {};
  const sw = (key, label) => h('label', { class: 'ch-switch' }, h('input', { type: 'checkbox', checked: !!r.settings[key], onchange: (e) => { r.settings[key] = e.target.checked; mark(); } }), label);
  r.extras = r.extras || {};
  const extrasBox = h('div');
  const drawExtras = () => extrasBox.replaceChildren(...Object.entries(r.extras).map(([k, v]) => h('div', { class: 'ch-row' }, h('code', null, k), h('span', { class: 'ch-grow' }, v), h('button', { type: 'button', class: 'icon-btn small', onclick: () => { delete r.extras[k]; mark(); drawExtras(); } }, icon('trash')))),
    h('button', { type: 'button', class: 'btn small', onclick: async () => {
      const v = await dialog('Add an extra', h('div', null, field('Key', h('input', { class: 'ch-input', name: 'k' })), field('Value', h('input', { class: 'ch-input', name: 'v' }))), [{ label: 'Cancel', value: null }, { label: 'Add', primary: true, value: (f) => [f.k.value.trim(), f.v.value] }]);
      if (v && v[0]) { r.extras[v[0]] = v[1]; mark(); drawExtras(); }
    } }, icon('plus'), 'Add'));
  drawExtras();
  const assetsBox = h('div');
  const drawAssets = () => assetsBox.replaceChildren(...(r.assets || []).map((a) => h('div', { class: 'ch-row' }, h('a', { href: img(a.key), download: a.name }, a.name), h('span', { class: 'muted small' }, `${Math.ceil(a.size / 1024)} KB`),
    h('button', { type: 'button', class: 'icon-btn small', onclick: async () => { try { r.assets = (await api('DELETE', `/api/v1/recipes/${r.id}/assets/${a.key.split('/').pop()}`)).assets; drawAssets(); } catch (e) { fail(e); } } }, icon('trash')))),
  isNew ? h('p', { class: 'muted small' }, 'Save the recipe first to attach files.') : h('button', { type: 'button', class: 'btn small', onclick: async () => {
    const f = await pickFile('*/*');
    if (!f) return;
    try { r.assets = (await api('POST', `/api/v1/recipes/${r.id}/assets?name=${encodeURIComponent(f.name)}`, f, { type: f.type || 'application/octet-stream' })).assets; drawAssets(); } catch (e) { fail(e); }
  } }, icon('upload'), 'Attach a file'));
  drawAssets();

  const save = async () => {
    if (!name.value.trim()) { name.focus(); toast('Give the recipe a name'); return; }
    const n = (el) => (el.value === '' ? null : Number(el.value));
    const out = {
      ...r, name: name.value.trim(), description: desc.value, servings: n(servings), yieldText: yieldText.value, prepMin: n(prep), cookMin: n(cookT), performMin: n(other), totalMin: n(total),
      sourceUrl: source.value.trim(), book: bookIn.value.trim() ? { name: bookIn.value.trim(), page: pageIn.value.trim() } : null, household: household ? household.value : r.household || state.household,
      ingredients: r.ingredients.filter((i) => i.food || i.foodText || i.original || i.quantity != null || i.title),
      steps: r.steps.filter((s) => (s.text || '').trim() || s.title),
    };
    saveBtn.disabled = true;
    try {
      let saved;
      if (isNew) saved = (await api('POST', '/api/v1/recipes', out)).recipe;
      else saved = (await api('PUT', `/api/v1/recipes/${r.id}`, out)).recipe;
      if (newImage) { await api('PUT', `/api/v1/recipes/${saved.id}/image`, newImage).catch(fail); }
      dirty = false;
      pending = null;
      putRecipeSummary(saved);
      sync().catch(() => null);
      toast('Saved');
      go(`#/r/${saved.slug}`);
    } catch (e) {
      if (e.code === 'changed') {
        if (await confirm('Someone else changed this recipe', 'Save yours over theirs, or cancel and reload to see their version?', { ok: 'Save mine' })) { r.rev = e.data.rev; saveBtn.disabled = false; save(); return; }
      } else fail(e);
    } finally { saveBtn.disabled = false; }
  };
  const saveBtn = h('button', { type: 'button', class: 'btn primary', onclick: save }, 'Save');
  const leave = (e) => { if (dirty) { e.preventDefault(); e.returnValue = ''; } };
  window.addEventListener('beforeunload', leave);
  const unhook = () => { if (!main.contains(saveBtn)) { window.removeEventListener('beforeunload', leave); window.removeEventListener('hashchange', unhook); } };
  window.addEventListener('hashchange', unhook);
  main.addEventListener('keydown', (e) => { if ((e.ctrlKey || e.metaKey) && e.key === 's') { e.preventDefault(); save(); } });

  main.replaceChildren(...page(isNew ? 'New recipe' : `Edit ${r.name}`, h('div', { class: 'ch-page ch-editor' }, unitDl, foodDl,
    h('div', { class: 'ch-head' }, h('h1', null, isNew ? 'New recipe' : 'Edit recipe'), h('span', { class: 'ch-grow' }),
      h('a', { class: 'btn ghost', href: isNew ? '#/new' : `#/r/${r.slug}` }, 'Cancel'), saveBtn),
    h('div', { class: 'ch-edit-top' }, imgBox, h('div', { class: 'ch-grow' }, field('Name', name), field('Description', desc), household ? field('Household', household) : null)),
    h('div', { class: 'ch-grid4' }, field('Servings', servings), field('Makes', yieldText), field('Prep (min)', prep), field('Cook (min)', cookT), field('Other (min)', other), field('Total (min)', total, 'Left empty: prep + cook')),
    orgBox,
    h('section', { class: 'ch-sec' }, h('div', { class: 'ch-sec-head' }, h('h2', null, 'Ingredients'),
      h('button', { type: 'button', class: 'btn small', onclick: pasteIngredients }, 'Paste a list'),
      h('button', { type: 'button', class: 'btn small', onclick: () => { r.ingredients.push({ id: crypto.randomUUID(), quantity: null, unit: null, food: null, note: '' }); mark(); drawIngs(); ingBox.lastElementChild.querySelector('input').focus(); } }, icon('plus'), 'Add')), ingBox),
    h('section', { class: 'ch-sec' }, h('div', { class: 'ch-sec-head' }, h('h2', null, 'Method'),
      h('button', { type: 'button', class: 'btn small', onclick: pasteSteps }, 'Paste steps'),
      h('button', { type: 'button', class: 'btn small', onclick: () => { r.steps.push({ id: crypto.randomUUID(), title: '', text: '', ingredients: [] }); mark(); drawSteps(); stepBox.lastElementChild.querySelector('textarea').focus(); } }, icon('plus'), 'Add step')), stepBox),
    h('section', { class: 'ch-sec' }, h('div', { class: 'ch-sec-head' }, h('h2', null, 'Notes'), h('button', { type: 'button', class: 'btn small', onclick: () => { r.notes.push({ title: '', text: '' }); mark(); drawNotes(); } }, icon('plus'), 'Add note')), notesBox),
    h('details', { class: 'ch-sec' }, h('summary', null, h('h2', null, 'Nutrition (per serving)')), nutBox),
    h('details', { class: 'ch-sec' }, h('summary', null, h('h2', null, 'Files')), assetsBox),
    h('details', { class: 'ch-sec' }, h('summary', null, h('h2', null, 'Source, book and settings')),
      field('Source address', source),
      field('Recipe book', h('div', { class: 'ch-row' }, bookIn, pageIn, bookList)),
      h('p', { class: 'muted small' }, 'For recipes from a printed book. Recipes are grouped by website and book under Sources.'),
      sw('showNutrition', 'Show nutrition'), sw('showAssets', 'Show files to everyone'), sw('disableComments', 'Turn comments off'), sw('landscape', 'Wide layout (ingredients beside the method)'), sw('locked', 'Lock (only the household owner can change it)'),
      h('h3', null, 'Extras'), h('p', { class: 'muted small' }, 'Your own key and value pairs (Mealie "extras").'), extrasBox),
    h('div', { class: 'ch-row', style: { justifyContent: 'flex-end' } }, saveBtn.cloneNode(true)),
  )));
  main.querySelector('.ch-editor > .ch-row:last-child button').addEventListener('click', save);
  if (isNew && !r.name) name.focus();
}
