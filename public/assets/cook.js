// Cook mode: one step at a time in big text, the step's ingredients beside it, timers found in
// the text ("simmer for 10 minutes"), the screen kept awake, works offline.
import { h, icon, toast } from './ui.js';
import { getRecipe } from './store.js';
import { page, prefs } from './app.js';
import { convertTemps } from './ingredients.js';
import { ingredientRows, stepIngredients } from './recipe.js';

const timers = [];
let tick = null;

function findTimes(text) {
  const out = [];
  const re = /(\d+(?:[.,]\d+)?)(?:\s*(?:-|–|to)\s*(\d+(?:[.,]\d+)?))?\s*(hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?)\b/gi;
  let m;
  while ((m = re.exec(text))) {
    const n = parseFloat((m[2] || m[1]).replace(',', '.'));
    const u = m[3].toLowerCase();
    const s = u.startsWith('h') ? n * 3600 : u.startsWith('s') ? n : n * 60;
    if (s >= 10 && s <= 24 * 3600) out.push({ label: m[0], seconds: Math.round(s) });
  }
  return out;
}

const fmt = (s) => { s = Math.max(0, Math.round(s)); const hh = Math.floor(s / 3600); const mm = Math.floor((s % 3600) / 60); const ss = s % 60; return hh ? `${hh}:${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}` : `${mm}:${String(ss).padStart(2, '0')}`; };

function beep() {
  try {
    const ctx = new AudioContext();
    for (let i = 0; i < 3; i++) {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.frequency.value = 880;
      o.connect(g); g.connect(ctx.destination);
      g.gain.setValueAtTime(0.2, ctx.currentTime + i * 0.4);
      o.start(ctx.currentTime + i * 0.4);
      o.stop(ctx.currentTime + i * 0.4 + 0.25);
    }
  } catch { /* no sound */ }
  if (navigator.vibrate) navigator.vibrate([300, 150, 300]);
}

export async function renderCook(main, { slug }) {
  const d = await getRecipe(slug);
  const r = d.recipe;
  let i = 0;
  const system = prefs().units || 'as-written';
  const checks = new Set();
  let lock = null;
  const keepAwake = async () => { try { if ('wakeLock' in navigator && document.visibilityState === 'visible') lock = await navigator.wakeLock.request('screen'); } catch { lock = null; } };
  keepAwake();
  const onVis = () => { if (document.visibilityState === 'visible' && main.contains(stepBox)) keepAwake(); };
  document.addEventListener('visibilitychange', onVis);

  const stepBox = h('div', { class: 'ch-cook-step' });
  const ingBox = h('ul', { class: 'ch-ings' });
  const timerBox = h('div', { class: 'ch-timers' });
  const progress = h('div', { class: 'ch-cook-progress' });

  const drawTimers = () => {
    timerBox.replaceChildren(...timers.map((t) => {
      const left = t.end ? (t.end - Date.now()) / 1000 : t.left;
      return h('div', { class: `ch-timer${left <= 0 ? ' done' : ''}` }, h('span', null, t.name), h('b', null, left <= 0 ? 'Done!' : fmt(left)),
        h('button', { type: 'button', class: 'btn small', onclick: () => { if (t.end) { t.left = (t.end - Date.now()) / 1000; t.end = null; } else if (t.left > 0) t.end = Date.now() + t.left * 1000; drawTimers(); } }, t.end ? 'Pause' : left <= 0 ? 'OK' : 'Go'),
        h('button', { type: 'button', class: 'icon-btn small', 'aria-label': 'Remove timer', onclick: () => { timers.splice(timers.indexOf(t), 1); drawTimers(); } }, icon('x')));
    }));
  };
  clearInterval(tick);
  tick = setInterval(() => {
    if (!main.contains(timerBox)) { clearInterval(tick); return; }
    for (const t of timers) if (t.end && t.end <= Date.now() && !t.rang) { t.rang = true; t.left = 0; t.end = null; beep(); toast(`${t.name}: time's up`); }
    if (timers.length) drawTimers();
  }, 500);

  const draw = () => {
    if (!r.steps.length) { stepBox.replaceChildren(h('p', null, 'This recipe has no steps.')); return; }
    const s = r.steps[i];
    const text = convertTemps(s.text, system);
    stepBox.replaceChildren(
      s.title ? h('h2', null, s.title) : null,
      h('div', { class: 'ch-step-n' }, `Step ${i + 1} of ${r.steps.length}`),
      h('p', { class: 'ch-cook-text' }, text),
      stepIngredients(r, s, { system }),
      h('div', { class: 'ch-row' }, findTimes(text).map((t) => h('button', { type: 'button', class: 'btn', onclick: () => { timers.push({ name: `Step ${i + 1}: ${t.label}`, end: Date.now() + t.seconds * 1000, left: t.seconds }); drawTimers(); } }, icon('timer'), `Start ${t.label} timer`))),
    );
    progress.replaceChildren(...r.steps.map((_, n) => h('button', { type: 'button', class: `ch-dot${n === i ? ' on' : n < i ? ' past' : ''}`, 'aria-label': `Step ${n + 1}`, onclick: () => { i = n; draw(); } })));
    prev.disabled = i === 0;
    next.textContent = i === r.steps.length - 1 ? 'Finished' : 'Next';
  };
  const drawIngs = () => ingBox.replaceChildren(...ingredientRows(r, { system, checks, onToggle: (n) => { if (checks.has(n)) checks.delete(n); else checks.add(n); drawIngs(); } }));
  const prev = h('button', { type: 'button', class: 'btn big', onclick: () => { if (i > 0) { i--; draw(); } } }, icon('left'), 'Back');
  const next = h('button', { type: 'button', class: 'btn primary big', onclick: () => { if (i < r.steps.length - 1) { i++; draw(); } else { history.back(); } } }, 'Next');
  const keys = (e) => {
    if (!main.contains(stepBox)) { document.removeEventListener('keydown', keys); document.removeEventListener('visibilitychange', onVis); if (lock) lock.release().catch(() => null); return; }
    if (e.target.closest('input, textarea')) return;
    if (e.key === 'ArrowRight' || e.key === ' ') { e.preventDefault(); next.click(); }
    if (e.key === 'ArrowLeft') { e.preventDefault(); prev.click(); }
    if (e.key === 'Escape') history.back();
  };
  document.addEventListener('keydown', keys);
  let x0 = null;
  stepBox.addEventListener('touchstart', (e) => { x0 = e.touches[0].clientX; }, { passive: true });
  stepBox.addEventListener('touchend', (e) => { if (x0 == null) return; const dx = e.changedTouches[0].clientX - x0; if (Math.abs(dx) > 60) (dx < 0 ? next : prev).click(); x0 = null; });

  main.replaceChildren(...page(`Cooking ${r.name}`, h('div', { class: 'ch-cook' },
    h('div', { class: 'ch-cook-head' }, h('a', { class: 'btn ghost', href: `#/r/${r.slug}` }, icon('x'), 'Close'), h('h1', null, r.name)),
    h('div', { class: 'ch-cook-body' },
      h('aside', { class: 'ch-cook-ings' }, h('h2', null, 'Ingredients'), ingBox),
      h('div', { class: 'ch-cook-main' }, stepBox, timerBox, progress, h('div', { class: 'ch-cook-nav' }, prev, next))))));
  draw();
  drawIngs();
}
