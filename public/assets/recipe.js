// One recipe: scale, metric or imperial, tick ingredients, steps with their ingredients,
// notes, nutrition, files, comments, timeline; and actions (cook mode, add to a list or the
// plan, share, print, made it, duplicate, delete).
import { h, icon, api, toast, fail, dialog, confirm, menu, img, stars, ago, today, addDays, MEAL_LABELS, download, pickFile, shrink } from './ui.js';
import { lib, getRecipe, libMaps, orgName, setMine, dropRecipe, putRecipeSummary } from './store.js';
import { page, go, state, canIn, hh, prefs, savePrefs } from './app.js';
import { siteFor } from './sources.js';
import { showIngredient, fmtNum, fmtMinutes, convertTemps } from './ingredients.js';

const NUTRITION = [['calories', 'Calories'], ['fatContent', 'Fat'], ['saturatedFatContent', 'Saturated fat'], ['carbohydrateContent', 'Carbohydrate'], ['sugarContent', 'Sugar'], ['fiberContent', 'Fibre'], ['proteinContent', 'Protein'], ['sodiumContent', 'Sodium'], ['cholesterolContent', 'Cholesterol']];

// Shared by the recipe page, cook mode and the share page.
export function ingredientRows(r, { scale = 1, system = 'as-written', checks, onToggle, maps } = {}) {
  const m = maps || libMaps();
  const out = [];
  r.ingredients.forEach((ing, idx) => {
    if (ing.title) out.push(h('li', { class: 'ch-ing-title' }, ing.title));
    const sub = ing.recipe && lib.recipes.get(ing.recipe);
    const s = showIngredient(ing, m, { scale, system });
    const label = h('span', { class: 'ch-ing-text' }, s.amount ? h('b', null, s.amount, s.unit ? ` ${s.unit}` : '') : s.unit ? h('b', null, s.unit) : null, ' ',
      sub ? h('a', { href: `#/r/${sub.slug}` }, s.food || sub.name) : s.food, s.note ? h('span', { class: 'muted' }, `${s.food || s.amount ? ', ' : ''}${s.note}`) : null);
    if (!s.amount && !s.unit && !s.food) label.replaceChildren(s.text);
    out.push(h('li', { class: `ch-ing${checks && checks.has(idx) ? ' done' : ''}` }, checks ? h('label', null, h('input', { type: 'checkbox', checked: checks.has(idx), onchange: () => onToggle && onToggle(idx) }), label) : label));
  });
  return out;
}

export function stepIngredients(r, step, opts) {
  const ids = new Set(step.ingredients || []);
  if (!ids.size) return null;
  const m = opts.maps || libMaps();
  return h('div', { class: 'ch-step-ings' }, r.ingredients.filter((i) => ids.has(i.id)).map((i) => h('span', { class: 'ch-badge' }, showIngredient(i, m, opts).text)));
}

export function fillAction(url, r) {
  return url.replace(/\{(slug|name|id|url)\}/g, (_, k) => encodeURIComponent(k === 'url' ? `${location.origin}/#/r/${r.slug}` : r[k] || ''));
}

export async function addToListDialog(r, scale = 1) {
  const hhId = state.household;
  let lists = [];
  try { lists = (await api('GET', `/api/v1/lists?household=${hhId}`)).lists; } catch (e) { return fail(e); }
  const sel = h('select', { class: 'ch-select' }, lists.map((l) => h('option', { value: l.id, selected: l.id === prefs().list }, l.name)), h('option', { value: '' }, 'New list…'));
  const sc = h('input', { type: 'number', min: '0.25', step: '0.25', value: scale, class: 'ch-input', style: { width: '90px' } });
  const v = await dialog(`Add ${r.name} to a list`, h('div', null, h('label', { class: 'field' }, 'List', sel), h('label', { class: 'field' }, 'Times the recipe', sc)), [{ label: 'Cancel', value: null }, { label: 'Add', primary: true, value: () => ({ list: sel.value, scale: Number(sc.value) || 1 }) }]);
  if (!v) return;
  try {
    let list = v.list;
    if (!list) list = (await api('POST', '/api/v1/lists', { household: hhId, name: 'Shopping list' })).list.id;
    await api('POST', `/api/v1/lists/${list}/recipes`, { recipe: r.id, scale: v.scale });
    savePrefs({ list });
    toast('Added to the list', { action: 'Open', onAction: () => go(`#/lists/${list}`) });
  } catch (e) { fail(e); }
}

export async function addToPlanDialog(r, day = today()) {
  const d = h('input', { type: 'date', value: day, class: 'ch-input' });
  const t = h('select', { class: 'ch-select' }, Object.entries(MEAL_LABELS).map(([k, l]) => h('option', { value: k, selected: k === 'dinner' }, l)));
  const v = await dialog(`Plan ${r.name}`, h('div', null, h('label', { class: 'field' }, 'Day', d), h('label', { class: 'field' }, 'Meal', t)), [{ label: 'Cancel', value: null }, { label: 'Add to plan', primary: true, value: () => ({ day: d.value, type: t.value }) }]);
  if (!v || !v.day) return;
  try {
    await api('POST', '/api/v1/plans', { household: state.household, day: v.day, type: v.type, recipe: r.id });
    toast(`Planned for ${new Date(`${v.day}T12:00`).toLocaleDateString(undefined, { weekday: 'long' })}`, { action: 'Open plan', onAction: () => go(`#/plan/${v.day}`) });
  } catch (e) { fail(e); }
}

async function madeItDialog(r) {
  const note = h('textarea', { rows: 3, placeholder: 'How did it go? (optional)' });
  const when = h('input', { type: 'date', value: today(), class: 'ch-input' });
  const photo = h('input', { type: 'file', accept: 'image/*' });
  const v = await dialog('I made this', h('div', null, h('label', { class: 'field' }, 'When', when), h('label', { class: 'field' }, 'Notes', note), h('label', { class: 'field' }, 'Photo (optional)', photo)), [{ label: 'Cancel', value: null }, { label: 'Save', primary: true, value: () => ({ body: note.value, at: when.value, file: photo.files[0] }) }]);
  if (!v) return false;
  try {
    const ev = (await api('POST', `/api/v1/recipes/${r.id}/timeline`, { kind: 'made', body: v.body, at: `${v.at}T18:00:00`, household: state.household })).event;
    if (v.file) await api('PUT', `/api/v1/timeline/${ev.id}/image`, await shrink(v.file, 1400));
    toast('Added to the timeline');
    return true;
  } catch (e) { fail(e); return false; }
}

async function shareDialog(r, shares) {
  const list = h('div');
  const draw = (items) => list.replaceChildren(...(items.length ? items.map((s) => {
    const url = `${location.origin}/share/#${s.token}`;
    return h('div', { class: 'ch-row' }, h('input', { class: 'ch-input ch-grow', readOnly: true, value: url, onfocus: (e) => e.target.select() }),
      h('button', { type: 'button', class: 'btn small', onclick: () => navigator.clipboard.writeText(url).then(() => toast('Link copied')) }, icon('copy'), 'Copy'),
      h('button', { type: 'button', class: 'icon-btn small', title: 'Stop this link', onclick: async () => { await api('DELETE', `/api/v1/shares/${s.token}`).catch(fail); draw(items.filter((x) => x !== s)); } }, icon('trash')),
      s.expires_at ? h('span', { class: 'muted small' }, `until ${new Date(s.expires_at).toLocaleDateString()}`) : null);
  }) : [h('p', { class: 'muted' }, 'No links yet.')]));
  draw(shares);
  const days = h('select', { class: 'ch-select' }, [[0, 'Never expires'], [7, 'Expires in a week'], [30, 'Expires in a month']].map(([v, l]) => h('option', { value: v }, l)));
  const make = h('button', { type: 'button', class: 'btn primary', onclick: async () => {
    try { const s = await api('POST', `/api/v1/recipes/${r.id}/share`, { days: Number(days.value) }); shares.push({ token: s.token, expires_at: s.expires_at }); draw(shares); navigator.clipboard.writeText(s.url).then(() => toast('Link made and copied')).catch(() => null); } catch (e) { fail(e); }
  } }, icon('link'), 'Make a link');
  await dialog('Share this recipe', h('div', null, h('p', { class: 'muted small' }, 'Anyone with a link can see this recipe (not the rest of Satchel), without signing in.'), h('div', { class: 'ch-row' }, days, make), list), [{ label: 'Done', value: true, primary: true }], { wide: true });
}

export async function renderRecipe(main, { slug }) {
  main.replaceChildren(h('div', { class: 'ch-loading muted' }, 'Loading…'));
  let d;
  try { d = await getRecipe(slug); } catch (e) {
    main.replaceChildren(...page('Recipe', h('div', { class: 'ch-page' }, h('h1', null, e.status === 404 ? 'No such recipe' : 'Couldn\'t open this recipe'), h('p', { class: 'muted' }, e.message), h('a', { class: 'btn', href: '#/' }, 'All recipes'))));
    return;
  }
  const r = d.recipe;
  if (r.slug !== slug && lib.recipes.has(r.id)) history.replaceState(null, '', `#/r/${r.slug}`);
  const canEdit = d.canEdit && !d.offline;
  const cook = Object.keys(state.me ? state.me.households : {}).length && state.me.households.some((x) => canIn(x.id, 'cook'));
  let scale = 1;
  let servings = r.servings || null;
  let system = prefs().units || 'as-written';
  const checks = new Set();
  const ingBox = h('ul', { class: 'ch-ings' });
  const stepBox = h('ol', { class: 'ch-steps' });
  const servingsLabel = h('span');

  const drawIngredients = () => {
    ingBox.replaceChildren(...ingredientRows(r, { scale, system, checks, onToggle: (i) => { if (checks.has(i)) checks.delete(i); else checks.add(i); drawIngredients(); } }));
    servingsLabel.textContent = servings ? `${fmtNum(servings * scale)} serving${servings * scale === 1 ? '' : 's'}` : `× ${fmtNum(scale)}`;
    stepBox.replaceChildren(...r.steps.map((s, i) => h('li', { class: 'ch-step' }, s.title ? h('h3', null, s.title) : null, h('div', { class: 'ch-step-n' }, `Step ${i + 1}`), h('p', null, convertTemps(s.text, system)), stepIngredients(r, s, { scale, system }))));
  };
  const setScale = (x) => { scale = Math.max(0.125, Math.round(x * 1000) / 1000); drawIngredients(); };
  const scaler = h('div', { class: 'ch-scaler' },
    h('button', { type: 'button', class: 'icon-btn small', 'aria-label': 'Fewer', onclick: () => setScale(servings ? (servings * scale - 1) / servings : scale / 2) }, '−'),
    servingsLabel,
    h('button', { type: 'button', class: 'icon-btn small', 'aria-label': 'More', onclick: () => setScale(servings ? (servings * scale + 1) / servings : scale * 2) }, '+'),
    h('button', { type: 'button', class: 'btn small ghost', onclick: (e) => menu(e.currentTarget, [0.5, 1, 1.5, 2, 3].map((x) => ({ label: `× ${fmtNum(x)}`, onclick: () => setScale(x) }))) }, 'Scale'),
  );
  const units = h('select', { class: 'ch-select small', 'aria-label': 'Units', onchange: (e) => { system = e.target.value; savePrefs({ units: system }); drawIngredients(); } },
    [['as-written', 'As written'], ['metric', 'Metric'], ['imperial', 'Imperial']].map(([v, l]) => h('option', { value: v, selected: v === system }, l)));

  let myRating = d.myRating;
  let fav = d.favourite;
  const favBtn = h('button', { type: 'button', class: `icon-btn${fav ? ' fav-on' : ''}`, title: fav ? 'Remove from favourites' : 'Add to favourites', onclick: async () => {
    fav = !fav; favBtn.classList.toggle('fav-on', fav);
    try { await api('PUT', `/api/v1/recipes/${r.id}/mine`, { favourite: fav }); setMine(r.id, { favourite: fav }); } catch (e) { fail(e); }
  } }, icon('heart'));
  const rateBox = h('span');
  const drawRate = () => rateBox.replaceChildren(stars(myRating || 0, async (v) => {
    myRating = v; drawRate();
    try { await api('PUT', `/api/v1/recipes/${r.id}/mine`, { rating: v }); setMine(r.id, { rating: v }); } catch (e) { fail(e); }
  }), r.ratings > 1 ? h('span', { class: 'muted small' }, ` avg ${r.rating} (${r.ratings})`) : null);
  drawRate();

  const orgChips = ['categories', 'tags', 'tools'].flatMap((k) => (r[k] || []).map((id) => h('span', { class: `ch-badge ${k}` }, orgName(id) || '…')));
  const times = [['Prep', r.prepMin], ['Cook', r.cookMin], ['Other', r.performMin], ['Total', r.totalMin]].filter(([, v]) => v);
  const actions = ((hh() && hh().settings && hh().settings.recipeActions) || []);

  const pickIdea = async () => {
    const { choosePhoto } = await import('./photoideas.js');
    if ((await choosePhoto(r)) === 'saved') { const x = lib.recipes.get(r.id); if (x) putRecipeSummary({ ...r, image: x.image }); go(location.hash); }
  };
  const more = (e) => menu(e.currentTarget, [
    { label: 'I made this', icon: 'check', onclick: async () => { if (await madeItDialog(r)) renderRecipe(main, { slug: r.slug }); } },
    { label: 'Add to meal plan', icon: 'calendar', onclick: () => addToPlanDialog(r) },
    { label: 'Share a link', icon: 'share', onclick: () => shareDialog(r, d.shares || []) },
    { label: 'Print', icon: 'print', onclick: () => print() },
    state.me.user.admin && state.me.features.dogear ? { label: 'Add a prep task to Dogear', icon: 'task', onclick: () => prepTaskDialog(r) } : null,
    { label: 'Duplicate', icon: 'copy', onclick: async () => { try { const c = await api('POST', `/api/v1/recipes/${r.id}/duplicate`); putRecipeSummary(c.recipe); go(`#/r/${c.recipe.slug}/edit`); } catch (er) { fail(er); } } },
    { label: 'Download (JSON)', icon: 'download', onclick: () => download(`${r.slug}.json`, JSON.stringify(r, null, 2)) },
    ...actions.map((a) => ({ label: a.title, icon: 'link', onclick: () => (a.kind === 'post' ? fetch(fillAction(a.url, r), { method: 'POST', mode: 'no-cors', body: JSON.stringify({ id: r.id, slug: r.slug, name: r.name }) }).then(() => toast('Sent')).catch(fail) : window.open(fillAction(a.url, r), '_blank', 'noopener')) })),
    canEdit ? { label: r.image ? 'Find a different photo' : 'Find a photo', icon: 'camera', onclick: () => pickIdea() } : null,
    canEdit ? 'sep' : null,
    canEdit ? { label: 'Delete', icon: 'trash', danger: true, onclick: async () => { if (await confirm('Delete this recipe?', `${r.name} goes for everyone, with its comments and timeline.`, { ok: 'Delete', danger: true })) { try { await api('DELETE', `/api/v1/recipes/${r.id}`); dropRecipe(r.id); go('#/'); } catch (er) { fail(er); } } } } : null,
  ]);

  const comments = h('div', { class: 'ch-comments' });
  const drawComments = (list) => comments.replaceChildren(...list.map((c) => h('div', { class: 'ch-comment' },
    h('div', { class: 'ch-comment-head' }, h('b', null, c.name || c.email.split('@')[0]), h('span', { class: 'muted small' }, ago(c.at), c.edited_at ? ' (edited)' : ''),
      c.mine || canIn(r.household, 'owner') ? h('button', { type: 'button', class: 'icon-btn tiny', title: 'Delete', onclick: async () => { try { await api('DELETE', `/api/v1/comments/${c.id}`); drawComments(list.filter((x) => x !== c)); } catch (e) { fail(e); } } }, icon('trash')) : null),
    h('p', null, c.text))));
  drawComments(d.comments || []);
  const cBox = h('textarea', { rows: 2, placeholder: 'Add a comment', class: 'ch-input' });
  const commentForm = !r.settings.disableComments && cook && !d.offline ? h('form', { class: 'ch-row', onsubmit: async (e) => {
    e.preventDefault();
    if (!cBox.value.trim()) return;
    try { const c = await api('POST', `/api/v1/recipes/${r.id}/comments`, { text: cBox.value }); d.comments.push(c.comment); cBox.value = ''; drawComments(d.comments); } catch (er) { fail(er); }
  } }, cBox, h('button', { class: 'btn', type: 'submit' }, 'Post')) : null;

  const timeline = h('div', { class: 'ch-timeline' });
  const loadTimeline = async () => {
    try {
      const t = await api('GET', `/api/v1/recipes/${r.id}/timeline`);
      timeline.replaceChildren(...(t.events.length ? t.events.map((ev) => h('div', { class: `ch-ev ${ev.kind}` }, h('div', { class: 'ch-ev-dot' }, icon(ev.kind === 'made' ? 'chef' : 'clock')),
        h('div', null, h('div', null, h('b', null, ev.subject), ' ', h('span', { class: 'muted small' }, new Date(ev.at).toLocaleDateString())), ev.body ? h('p', null, ev.body) : null, ev.image ? h('img', { class: 'ch-ev-img', src: img(ev.image), alt: '', loading: 'lazy' }) : null))) : [h('p', { class: 'muted' }, 'Nothing yet.')]));
    } catch { timeline.replaceChildren(h('p', { class: 'muted' }, 'Timeline needs a connection.')); }
  };

  const assets = (r.assets || []).length && (r.settings.showAssets || canEdit) ? h('section', { class: 'ch-sec' }, h('h2', null, 'Files'), h('ul', { class: 'ch-list' }, r.assets.map((a) => h('li', null, h('a', { href: img(a.key), download: a.name }, icon('download'), ' ', a.name), h('span', { class: 'muted small' }, ` ${Math.ceil(a.size / 1024)} KB`))))) : null;
  const nutrition = r.settings.showNutrition && Object.keys(r.nutrition || {}).length ? h('section', { class: 'ch-sec' }, h('h2', null, 'Nutrition'), h('dl', { class: 'ch-kv' }, NUTRITION.filter(([k]) => r.nutrition[k]).flatMap(([k, l]) => [h('dt', null, l), h('dd', null, r.nutrition[k])]))) : null;

  main.replaceChildren(...page(r.name, h('article', { class: `ch-page ch-recipe${r.settings.landscape ? ' landscape' : ''}` },
    d.offline ? h('div', { class: 'ch-callout' }, 'Offline: this is the copy saved on this device.') : null,
    h('div', { class: 'ch-recipe-top' },
      r.image ? h('img', { class: 'ch-hero', src: img(r.image), alt: '' })
        : canEdit ? h('button', { type: 'button', class: 'ch-hero ch-hero-find', onclick: async (e) => {
          const b = e.currentTarget;
          b.disabled = true;
          if (r.sourceUrl) {
            b.textContent = 'Looking on the recipe\'s page…';
            try { const out = await api('POST', `/api/v1/recipes/${r.id}/find-photo`, {}); putRecipeSummary({ ...r, image: out.image }); toast('Photo added'); go(location.hash); return; }
            catch (err) { if (err.status === 503) { b.disabled = false; b.replaceChildren(icon('camera'), 'Find a photo'); fail(err); return; } }
          }
          b.textContent = 'Looking on other sites…';
          await pickIdea();
          b.disabled = false; b.replaceChildren(icon('camera'), 'Find a photo');
        } }, icon('camera'), 'Find a photo') : null,
      h('div', { class: 'ch-recipe-head' },
        h('h1', null, r.name),
        h('div', { class: 'ch-row' }, rateBox, favBtn, r.lastMade ? h('span', { class: 'muted small' }, `Last made ${new Date(r.lastMade).toLocaleDateString()}`) : null),
        r.description ? h('p', { class: 'ch-desc' }, r.description) : null,
        times.length || r.yieldText ? h('div', { class: 'ch-times' }, times.map(([l, v]) => h('span', null, h('small', null, l), fmtMinutes(v))), r.yieldText ? h('span', null, h('small', null, 'Makes'), r.yieldText) : null) : null,
        orgChips.length ? h('div', { class: 'ch-chips' }, orgChips) : null,
        h('div', { class: 'ch-row ch-actions' },
          h('a', { class: 'btn primary', href: `#/r/${r.slug}/cook` }, icon('chef'), 'Cook'),
          cook ? h('button', { type: 'button', class: 'btn', onclick: () => addToListDialog(r, scale) }, icon('cart'), 'Add to list') : null,
          cook ? h('button', { type: 'button', class: 'btn', onclick: () => addToPlanDialog(r) }, icon('calendar'), 'Plan') : null,
          canEdit ? h('a', { class: 'btn', href: `#/r/${r.slug}/edit` }, icon('edit'), 'Edit') : null,
          h('button', { type: 'button', class: 'icon-btn', title: 'More', onclick: more }, icon('more'))),
      )),
    h('div', { class: 'ch-recipe-body' },
      h('section', { class: 'ch-sec ch-ing-col' }, h('div', { class: 'ch-sec-head' }, h('h2', null, 'Ingredients'), units), scaler, ingBox,
        h('p', { class: 'muted small' }, 'Tick what you have as you go.')),
      h('section', { class: 'ch-sec ch-step-col' }, h('h2', null, 'Method'), stepBox,
        r.notes && r.notes.length ? h('div', { class: 'ch-notes' }, r.notes.map((n) => h('div', { class: 'ch-note' }, n.title ? h('h3', null, n.title) : null, h('p', null, n.text)))) : null)),
    nutrition, assets,
    sourceLine(r),
    h('section', { class: 'ch-sec no-print' }, h('h2', null, 'Comments'), comments, commentForm),
    h('section', { class: 'ch-sec no-print' }, h('h2', null, 'Timeline'), timeline),
  )));
  drawIngredients();
  if (!d.offline) loadTimeline();
}

async function prepTaskDialog(r) {
  const title = h('input', { class: 'ch-input', value: `Prep for ${r.name}` });
  const day = h('input', { type: 'date', class: 'ch-input', value: addDays(today(), 0) });
  const time = h('input', { type: 'time', class: 'ch-input' });
  const v = await dialog('Add a prep task to Dogear', h('div', null, h('label', { class: 'field' }, 'Task', title), h('div', { class: 'ch-grid2' }, h('label', { class: 'field' }, 'Day', day), h('label', { class: 'field' }, 'Time (optional)', time))),
    [{ label: 'Cancel', value: null }, { label: 'Add task', primary: true, value: () => ({ title: title.value, due: day.value, time: time.value }) }]);
  if (!v) return;
  try { await api('POST', '/api/v1/prep', v); toast('Task added to Dogear'); } catch (e) { fail(e); }
}

export { prepTaskDialog, pickFile };

// "From RecipeTin Eats · More from RecipeTin Eats" and/or "From <book>, page 12 · More from this book".
function sourceLine(r) {
  const more = (src, label) => h('a', { href: '#/', onclick: (e) => { e.preventDefault(); sessionStorage.setItem('chow:filter', JSON.stringify({ source: src })); go('#/'); } }, label);
  const site = r.sourceUrl ? siteFor(r.sourceUrl) : null;
  const bits = [];
  if (r.book && r.book.name) bits.push(h('p', { class: 'muted small' }, 'From ', h('strong', null, r.book.name), r.book.page ? `, page ${r.book.page}` : '', ' · ', more(`book:${r.book.name}`, 'More from this book')));
  if (site) bits.push(h('p', { class: 'muted small' }, 'From ', h('a', { href: r.sourceUrl, target: '_blank', rel: 'noopener noreferrer' }, site.name), ' · ', more(`site:${site.key}`, `More from ${site.name}`)));
  return bits.length ? h('div', null, bits) : null;
}
