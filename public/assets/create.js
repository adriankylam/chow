// Add a recipe: from a web page, several pages at once, pasted page or JSON, a photo of a
// recipe, or typed in. Single imports open in the editor to check before saving.
import { h, icon, api, toast, fail, shrink, pickFile } from './ui.js';
import { lib, sync, putRecipeSummary } from './store.js';
import { page, go, state, canAny } from './app.js';
import { editDraft, editBlank, draftToRecipe } from './editor.js';
import { recipeFromHtml, findRecipe, fromSchema } from './schemaorg.js';

const TABS = [['url', 'Web page', 'link'], ['bulk', 'Several pages', 'list'], ['paste', 'Paste', 'copy'], ['photo', 'Photo', 'camera'], ['type', 'Type it in', 'edit']];

export async function renderCreate(main, { tab }) {
  if (!canAny('editor')) { main.replaceChildren(...page('New recipe', h('div', { class: 'ch-page' }, h('h1', null, 'Editors only'), h('p', null, 'Ask the household owner to make you an editor.')))); return; }
  const body = h('div', { class: 'ch-create' });
  const tabs = h('nav', { class: 'ch-tabs' }, TABS.map(([id, label, ic]) => h('a', { href: `#/new/${id}`, class: id === tab ? 'on' : '' }, icon(ic), ` ${label}`)));
  main.replaceChildren(...page('New recipe', h('div', { class: 'ch-page' }, h('h1', null, 'New recipe'), tabs, body,
    canAny('owner') ? h('p', { class: 'muted small' }, 'Moving from Mealie or another app? ', h('a', { href: '#/settings/import' }, 'Import everything at once'), '.') : null)));
  ({ url: urlTab, bulk: bulkTab, paste: pasteTab, photo: photoTab, type: () => { editBlank(); } }[tab] || urlTab)(body);
}

function urlTab(body) {
  const input = h('input', { class: 'ch-input big', type: 'url', placeholder: 'https://www.example.com/best-lasagne', required: true });
  const status = h('div');
  const btn = h('button', { class: 'btn primary', type: 'submit' }, 'Get recipe');
  body.replaceChildren(h('form', { class: 'ch-form', onsubmit: async (e) => {
    e.preventDefault();
    btn.disabled = true;
    status.replaceChildren(h('p', { class: 'muted' }, 'Reading the page…'));
    try {
      const r = await api('POST', '/api/v1/scrape', { url: input.value.trim() });
      if (r.existing) {
        status.replaceChildren(h('div', { class: 'ch-callout' }, 'You already have this one: ', h('a', { href: `#/r/${r.existing.slug}` }, r.existing.name), '. ', h('button', { type: 'button', class: 'btn small', onclick: () => editDraft(r.draft) }, 'Import it again anyway')));
        return;
      }
      editDraft(r.draft);
    } catch (er) {
      status.replaceChildren(h('div', { class: 'ch-callout warn' }, er.message, er.code === 'fetch_failed' || er.code === 'no_recipe' ? h('span', null, ' ', h('a', { href: '#/new/paste' }, 'Paste the page instead')) : null));
    } finally { btn.disabled = false; }
  } }, h('label', { class: 'field' }, 'Recipe web address', input), h('div', { class: 'ch-row' }, btn), status,
  h('p', { class: 'muted small' }, 'Satchel reads the recipe data most recipe sites publish. You can check and change everything before saving.')));
  input.focus();
  const shared = sessionStorage.getItem('chow:shared-url');
  if (shared) { sessionStorage.removeItem('chow:shared-url'); input.value = shared; btn.click(); }
}

function bulkTab(body) {
  const ta = h('textarea', { rows: 8, placeholder: 'One web address per line' });
  const tagIn = h('input', { class: 'ch-input', placeholder: 'Tag to add to all (optional)' });
  const log = h('ul', { class: 'ch-log' });
  const btn = h('button', { class: 'btn primary', type: 'submit' }, 'Import all');
  body.replaceChildren(h('form', { class: 'ch-form', onsubmit: async (e) => {
    e.preventDefault();
    const urls = [...new Set(ta.value.split(/\s+/).map((s) => s.trim()).filter((s) => /^https?:\/\//i.test(s)))];
    if (!urls.length) return;
    btn.disabled = true;
    log.replaceChildren();
    let ok = 0;
    for (const url of urls) {
      const li = h('li', null, url, ' … ');
      log.append(li);
      try {
        const r = await api('POST', '/api/v1/scrape', { url });
        if (r.existing) { li.replaceChildren('Already have ', h('a', { href: `#/r/${r.existing.slug}` }, r.existing.name)); continue; }
        const rec = draftToRecipe(r.draft);
        if (tagIn.value.trim()) rec.tagsNames.push(tagIn.value.trim());
        const saved = (await api('POST', '/api/v1/recipes', { ...rec, household: state.household })).recipe;
        putRecipeSummary(saved);
        li.replaceChildren(icon('check'), ' ', h('a', { href: `#/r/${saved.slug}` }, saved.name));
        ok++;
      } catch (er) { li.replaceChildren(icon('x'), ` ${url}: ${er.message}`); }
    }
    btn.disabled = false;
    sync().catch(() => null);
    toast(`Imported ${ok} of ${urls.length}`);
  } }, h('label', { class: 'field' }, 'Web addresses', ta), tagIn, h('div', { class: 'ch-row' }, btn), log));
}

function pasteTab(body) {
  const ta = h('textarea', { rows: 12, placeholder: 'Paste the page source (View source, select all, copy), recipe JSON, or plain text' });
  const url = h('input', { class: 'ch-input', type: 'url', placeholder: 'Page address (optional, kept as the source)' });
  const status = h('div');
  body.replaceChildren(h('form', { class: 'ch-form', onsubmit: (e) => {
    e.preventDefault();
    const t = ta.value.trim();
    if (!t) return;
    let draft = null;
    if (/^[[{]/.test(t)) { try { const r = findRecipe(JSON.parse(t)); if (r) draft = fromSchema(r, url.value); } catch { /* not JSON */ } }
    if (!draft && /<\w+[\s>]/.test(t)) draft = recipeFromHtml(t, url.value);
    if (!draft) draft = fromText(t);
    if (!draft) { status.replaceChildren(h('div', { class: 'ch-callout warn' }, 'No recipe found in that text.')); return; }
    if (url.value && !draft.sourceUrl) draft.sourceUrl = url.value;
    editDraft(draft);
  } }, h('label', { class: 'field' }, 'Page source, JSON or text', ta), url, h('div', { class: 'ch-row' }, h('button', { class: 'btn primary', type: 'submit' }, 'Read recipe')), status));
}

// Plain text: first line is the name; lines under "Ingredients" and "Method/Instructions/Steps".
export function fromText(t) {
  const lines = t.split('\n').map((s) => s.trim());
  const name = lines.find(Boolean) || 'Recipe';
  let mode = 'desc';
  const ing = [];
  const steps = [];
  const desc = [];
  for (const line of lines.slice(lines.indexOf(name) + 1)) {
    if (!line) continue;
    if (/^ingredients?:?$/i.test(line)) { mode = 'ing'; continue; }
    if (/^(method|instructions|directions|steps|preparation):?$/i.test(line)) { mode = 'steps'; continue; }
    if (mode === 'ing') ing.push(line);
    else if (mode === 'steps') steps.push({ title: '', text: line.replace(/^\d+[.)]\s*/, '') });
    else desc.push(line);
  }
  if (!ing.length && !steps.length) return null;
  return { name, description: desc.join(' '), ingredientLines: ing, steps, categories: [], tags: [], tools: [], nutrition: {} };
}

function photoTab(body) {
  const status = h('div');
  const go2 = async (file) => {
    if (!file) return;
    status.replaceChildren(h('p', { class: 'muted' }, 'Reading the photo… (this can take 20 seconds)'));
    try {
      const small = await shrink(file, 1600, 'image/jpeg', 0.85);
      const r = await api('POST', '/api/v1/ai/photo', small, { type: 'image/jpeg' });
      editDraft(r.draft);
    } catch (e) { status.replaceChildren(h('div', { class: 'ch-callout warn' }, e.message)); }
  };
  if (!state.me.features.ai) { body.replaceChildren(h('p', { class: 'muted' }, 'Photo reading isn\'t set up on this server yet (the Worker needs its AI binding).')); return; }
  body.replaceChildren(h('div', { class: 'ch-form' },
    h('p', null, 'Take a photo of a cookbook page, a recipe card or a screenshot. Satchel reads it into a draft you can check and fix before saving.'),
    h('div', { class: 'ch-row' },
      h('button', { type: 'button', class: 'btn primary', onclick: async () => go2(await pickFile('image/*')) }, icon('camera'), 'Choose a photo')),
    status,
    h('p', { class: 'muted small' }, 'Uses Cloudflare\'s free AI allowance; handwriting may need fixing up.')));
}
