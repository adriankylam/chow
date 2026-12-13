// "Photo ideas": pictures of the same dish from other recipe sites and open photo libraries.
// Shown for the person to choose from; a picture is only saved to the recipe once they pick it.
import { h, api, toast, fail, dialog } from './ui.js';
import { lib } from './store.js';

const preview = (u) => `/api/v1/photo-preview?u=${encodeURIComponent(u)}`;

// Ask for ideas and show them. Resolves to 'saved', 'skip', 'stop' or null (closed).
// opts.walk: part of a run through several recipes (adds Skip and Stop).
export async function choosePhoto(r, { walk = '' } = {}) {
  let ideas;
  try { ideas = (await api('POST', `/api/v1/recipes/${r.id}/photo-ideas`, {})).ideas || []; } catch (e) { fail(e); return walk ? 'skip' : null; }
  let chosen = null;
  const grid = h('div', { class: 'ch-ideas' }, ideas.map((x, i) => {
    const b = h('button', { type: 'button', class: 'ch-idea', 'aria-pressed': 'false', onclick: () => {
      chosen = x;
      for (const el of grid.children) el.setAttribute('aria-pressed', String(el === b));
    } },
    h('img', { src: preview(x.thumb || x.url), alt: x.title || `Idea ${i + 1}`, loading: 'lazy', onerror: (e) => { e.target.closest('.ch-idea').hidden = true; } }),
    h('span', { class: 'ch-idea-cap small' }, h('b', null, x.site), x.title ? ` · ${x.title}` : '', x.credit ? h('span', { class: 'muted' }, ` · ${x.credit}`) : null));
    return b;
  }));
  const body = h('div', { class: 'ch-ideas-wrap' },
    walk ? h('p', { class: 'muted small' }, walk) : null,
    ideas.length
      ? h('p', { class: 'muted small' }, 'Pick the picture that looks like your dish. Nothing is saved until you press Use this photo. Photos from other sites are for your own use.')
      : h('p', { class: 'muted' }, 'No pictures of this dish were found on other sites.'),
    grid);
  const buttons = walk
    ? [{ label: 'Stop', value: 'stop' }, { label: 'Skip', value: 'skip' }]
    : [{ label: 'Cancel', value: null }];
  if (ideas.length) buttons.push({ label: 'Use this photo', primary: true, value: () => 'use', check: () => { if (!chosen) toast('Tap a picture first'); return !!chosen; } });
  const ans = await dialog(`Photo for ${r.name}`, body, buttons, { wide: true });
  if (ans !== 'use') return ans || (walk ? 'stop' : null);
  try {
    const out = await api('POST', `/api/v1/recipes/${r.id}/image-url`, { url: chosen.url });
    const x = lib.recipes.get(r.id);
    if (x) lib.recipes.set(r.id, { ...x, image: out.image });
    toast('Photo saved');
    return 'saved';
  } catch (e) { fail(e); return walk ? 'skip' : null; }
}

// Go through several recipes, one dialog each.
export async function reviewPhotos(list) {
  let saved = 0;
  for (const [n, r] of list.entries()) {
    const a = await choosePhoto(r, { walk: `${n + 1} of ${list.length}` });
    if (a === 'saved') saved++;
    if (a === 'stop') break;
  }
  return saved;
}

