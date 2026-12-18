// A recipe someone shared with a link (/share/#TOKEN). No sign-in: the token is the key, and
// it never leaves the page except to ask this site's /api/public/share/TOKEN.
import { siteFor } from './sources.js';
import { h } from './ui.js';
import { showIngredient, fmtMinutes } from './ingredients.js';

const main = document.getElementById('main');
const tok = location.hash.slice(1);

async function load() {
  if (!/^[A-Za-z0-9_-]{8,}$/.test(tok)) { main.replaceChildren(h('h1', null, 'No recipe here'), h('p', { class: 'muted' }, 'This link is missing its code.')); return; }
  let d;
  try {
    const res = await fetch(`/api/public/share/${tok}`, { credentials: 'omit' });
    d = await res.json();
    if (!res.ok) throw new Error(d.error || 'This link has expired');
  } catch (e) { main.replaceChildren(h('h1', null, 'Recipe not found'), h('p', { class: 'muted' }, e.message)); return; }
  const r = d.recipe;
  const lib = { units: new Map(d.units.map((u) => [u.id, u])), foods: new Map(d.foods.map((f) => [f.id, f])) };
  const orgs = new Map(d.orgs.map((o) => [o.id, o.name]));
  document.title = `${r.name} · Satchel`;
  let scale = 1;
  const ings = h('ul', { class: 'ch-ings' });
  const servings = h('span');
  const draw = () => {
    servings.textContent = r.servings ? `${Math.round(r.servings * scale * 100) / 100} servings` : r.yieldText || '';
    ings.replaceChildren(...r.ingredients.map((i) => (i.title ? [h('li', { class: 'ch-ing-title' }, i.title)] : []).concat(i.recipe ? [] : [h('li', { class: 'ch-ing' }, showIngredient(i, lib, { scale }).text)])).flat());
  };
  const times = [['Prep', r.prepMin], ['Cook', r.cookMin], ['Total', r.totalMin]].filter(([, m]) => m);
  main.replaceChildren(h('article', { class: 'ch-recipe' },
    r.image ? h('img', { class: 'ch-hero', src: r.image, alt: '' }) : null,
    h('h1', null, r.name),
    r.description ? h('p', null, r.description) : null,
    h('div', { class: 'ch-times' }, times.map(([l, m]) => h('span', null, h('b', null, l), ` ${fmtMinutes(m)}`)), servings,
      r.servings ? h('span', { class: 'ch-scaler' }, h('button', { type: 'button', class: 'btn small', onclick: () => { scale = Math.max(0.25, scale / 2); draw(); } }, '½×'), h('button', { type: 'button', class: 'btn small', onclick: () => { scale = 1; draw(); } }, '1×'), h('button', { type: 'button', class: 'btn small', onclick: () => { scale *= 2; draw(); } }, '2×')) : null),
    h('div', { class: 'ch-chips' }, [...r.categories, ...r.tags].map((id) => orgs.get(id)).filter(Boolean).map((n) => h('span', { class: 'ch-chip' }, n))),
    h('div', { class: 'ch-cols' },
      h('section', null, h('h2', null, 'Ingredients'), ings),
      h('section', null, h('h2', null, 'Method'), h('ol', { class: 'ch-steps' }, r.steps.map((s) => h('li', { class: 'ch-step' }, s.title ? h('b', null, s.title) : null, h('p', null, s.text)))))),
    (r.notes || []).length ? h('section', null, h('h2', null, 'Notes'), r.notes.map((n) => h('div', null, n.title ? h('b', null, n.title) : null, h('p', null, n.text)))) : null,
    r.sourceUrl ? h('p', { class: 'muted small' }, 'From ', h('a', { href: r.sourceUrl, rel: 'noopener noreferrer', target: '_blank' }, (siteFor(r.sourceUrl) || {}).name || r.sourceUrl)) : null,
    r.book && r.book.name ? h('p', { class: 'muted small' }, `From ${r.book.name}${r.book.page ? `, page ${r.book.page}` : ''}`) : null,
    h('p', null, h('button', { type: 'button', class: 'btn', onclick: () => print() }, 'Print'))));
  draw();
}
load();
