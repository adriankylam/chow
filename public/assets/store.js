// The browser's copy of the library (recipes as summaries, organisers, foods, units, labels,
// cookbooks), kept in IndexedDB and brought up to date with "changed since rev N". Full
// recipes that were opened (or are on this week's plan) are kept too, so cook mode works
// offline. Shopping list changes made offline wait in an outbox.

import { matchesSource } from './sources.js';
import { api } from './ui.js';

const DB_NAME = 'chow';
let dbp = null;
function db() {
  if (!dbp) {
    dbp = new Promise((resolve, reject) => {
      const r = indexedDB.open(DB_NAME, 1);
      r.onupgradeneeded = () => { r.result.createObjectStore('kv'); };
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
  }
  return dbp;
}
export async function kvGet(key) {
  try {
    const d = await db();
    return await new Promise((resolve) => { const r = d.transaction('kv').objectStore('kv').get(key); r.onsuccess = () => resolve(r.result); r.onerror = () => resolve(undefined); });
  } catch { return undefined; }
}
export async function kvSet(key, value) {
  try {
    const d = await db();
    await new Promise((resolve) => { const t = d.transaction('kv', 'readwrite'); t.objectStore('kv').put(value, key); t.oncomplete = resolve; t.onerror = resolve; });
  } catch { /* private mode: keep going without a copy */ }
}
export async function kvDel(key) {
  try { const d = await db(); await new Promise((resolve) => { const t = d.transaction('kv', 'readwrite'); t.objectStore('kv').delete(key); t.oncomplete = resolve; t.onerror = resolve; }); } catch { /* ignore */ }
}
export async function kvClear() {
  try { const d = await db(); await new Promise((resolve) => { const t = d.transaction('kv', 'readwrite'); t.objectStore('kv').clear(); t.oncomplete = resolve; t.onerror = resolve; }); } catch { /* ignore */ }
}

// The library in memory: Maps by id.
export const lib = {
  rev: 0,
  recipes: new Map(), orgs: new Map(), foods: new Map(), units: new Map(), labels: new Map(), cookbooks: new Map(),
  mine: new Map(), // recipe id -> { favourite, rating }
  bySlug: new Map(),
};
const listeners = new Set();
export function onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); }
function changed() { for (const fn of listeners) { try { fn(); } catch (e) { console.warn(e); } } }

const KINDS = { recipe: 'recipes', org: 'orgs', food: 'foods', unit: 'units', label: 'labels', cookbook: 'cookbooks' };

function reindex() {
  lib.bySlug = new Map([...lib.recipes.values()].map((r) => [r.slug, r]));
}

export async function loadLocal() {
  kvDel('lib').catch(() => {});
  const saved = await kvGet('lib2');
  if (!saved) return false;
  lib.rev = saved.rev || 0;
  for (const k of Object.values(KINDS)) lib[k] = new Map((saved[k] || []).map((x) => [x.id, x]));
  lib.mine = new Map(saved.mine || []);
  reindex();
  changed();
  return true;
}

let saving = null;
function saveLocal() {
  clearTimeout(saving);
  saving = setTimeout(() => {
    const out = { rev: lib.rev, mine: [...lib.mine] };
    for (const k of Object.values(KINDS)) out[k] = [...lib[k].values()];
    kvSet('lib2', out);
  }, 300);
}

let syncing = null;
export function sync() {
  if (!syncing) {
    syncing = (async () => {
      try {
        const d = await api('GET', `/api/v1/sync?since=${lib.rev}`);
        if (d.full) for (const k of Object.values(KINDS)) lib[k] = new Map();
        for (const r of d.recipes) lib.recipes.set(r.id, r);
        for (const k of ['orgs', 'foods', 'units', 'labels', 'cookbooks']) for (const x of d[k]) lib[k].set(x.id, x);
        for (const g of d.gone) { const k = KINDS[g.kind]; if (k) lib[k].delete(g.id); if (g.kind === 'recipe') kvDel(`r:${g.id}`); }
        lib.mine = new Map(d.mine.map((m) => [m.recipe, m]));
        lib.rev = d.rev;
        reindex();
        saveLocal();
        changed();
        return true;
      } finally { syncing = null; }
    })();
  }
  return syncing;
}

// Update the local copy right after a change on this device (the next sync confirms it).
export function putRecipeSummary(r) {
  const old = lib.recipes.get(r.id);
  const foods = [...new Set((r.ingredients || []).map((i) => i.food).filter(Boolean))];
  lib.recipes.set(r.id, { ...(old || {}), id: r.id, slug: r.slug, name: r.name, household: r.household, description: (r.description || '').slice(0, 300), image: r.image, rating: r.rating, totalMin: r.totalMin != null ? r.totalMin : (r.prepMin || 0) + (r.cookMin || 0) || null, servings: r.servings, categories: r.categories || [], tags: r.tags || [], tools: r.tools || [], foods, lastMade: r.lastMade, updatedAt: r.updatedAt || Date.now(), createdAt: r.createdAt || (old && old.createdAt) || Date.now(), dateAdded: r.dateAdded, sourceUrl: r.sourceUrl || '', book: r.book ? r.book.name : '', text: old ? old.text : '' });
  reindex();
  changed();
}
export function dropRecipe(id) { lib.recipes.delete(id); reindex(); kvDel(`r:${id}`); changed(); }
export function setMine(id, m) { lib.mine.set(id, { ...(lib.mine.get(id) || {}), ...m, recipe: id }); saveLocal(); changed(); }

// A full recipe: from the network when online, else the kept copy.
export async function getRecipe(key) {
  const sum = lib.bySlug.get(key) || lib.recipes.get(key);
  const id = sum ? sum.id : key;
  try {
    const d = await api('GET', `/api/v1/recipes/${encodeURIComponent(key)}`);
    kvSet(`r:${d.recipe.id}`, d);
    return d;
  } catch (e) {
    if (e.status && e.status !== 0) throw e;
    const kept = await kvGet(`r:${id}`);
    if (kept) return { ...kept, offline: true };
    throw e;
  }
}
// Keep these recipes for offline use (this week's plan, favourites).
export async function keepOffline(ids) {
  for (const id of ids) {
    if (await kvGet(`r:${id}`)) continue;
    try { const d = await api('GET', `/api/v1/recipes/${id}`); kvSet(`r:${d.recipe.id}`, d); } catch { return; }
  }
}

// Lookups the ingredient helpers want.
export function libMaps() { return { units: lib.units, foods: lib.foods }; }
export const orgName = (id) => (lib.orgs.get(id) || {}).name || '';
export function orgsOf(kind) { return [...lib.orgs.values()].filter((o) => o.kind === kind).sort((a, b) => a.name.localeCompare(b.name)); }
export function unitList() { return [...lib.units.values()]; }
export function foodList() { return [...lib.foods.values()]; }

// ---------- Search ----------

export function searchText(r) {
  if (r._st && r._stRev === r.rev) return r._st;
  const foods = (r.foods || []).map((f) => (lib.foods.get(f) || {}).name).filter(Boolean).join(' ');
  const orgs = [...(r.categories || []), ...(r.tags || []), ...(r.tools || [])].map(orgName).join(' ');
  r._st = `${r.name} ${r.description || ''} ${foods} ${orgs} ${r.text || ''}`.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '');
  r._stRev = r.rev;
  return r._st;
}

// filters: { q, categories, tags, tools, foods, all, favourites, minRating, household, maxMin, sort }
export function findRecipes(f = {}) {
  const words = String(f.q || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').split(/\s+/).filter(Boolean);
  let out = [...lib.recipes.values()].filter((r) => {
    if (words.length) { const t = searchText(r); if (!words.every((w) => t.includes(w))) return false; }
    for (const k of ['categories', 'tags', 'tools', 'foods']) {
      const want = f[k] || [];
      if (!want.length) continue;
      const have = new Set(r[k] || []);
      if (f.all ? !want.every((x) => have.has(x)) : !want.some((x) => have.has(x))) return false;
    }
    if (f.favourites && !(lib.mine.get(r.id) || {}).favourite) return false;
    if (f.minRating && !((r.rating || 0) >= f.minRating)) return false;
    if (f.household && r.household !== f.household) return false;
    if (f.maxMin && !(r.totalMin && r.totalMin <= f.maxMin)) return false;
    if (f.source && !matchesSource(r, f.source)) return false;
    return true;
  });
  const sort = f.sort || (words.length ? 'relevance' : 'name');
  const by = {
    name: (a, b) => a.name.localeCompare(b.name),
    new: (a, b) => (b.createdAt || 0) - (a.createdAt || 0),
    updated: (a, b) => (b.updatedAt || 0) - (a.updatedAt || 0),
    rating: (a, b) => (b.rating || 0) - (a.rating || 0) || a.name.localeCompare(b.name),
    made: (a, b) => String(b.lastMade || '').localeCompare(String(a.lastMade || '')),
    time: (a, b) => (a.totalMin || 9999) - (b.totalMin || 9999),
    random: () => Math.random() - 0.5,
    relevance: (a, b) => {
      const s = (r) => (words.every((w) => r.name.toLowerCase().includes(w)) ? 0 : 1);
      return s(a) - s(b) || a.name.localeCompare(b.name);
    },
  };
  out.sort(by[sort] || by.name);
  return out;
}

// ---------- Shopping list outbox ----------

export async function queueListOp(listId, op) {
  const q = (await kvGet(`out:${listId}`)) || [];
  q.push({ ...op, at: Date.now() });
  await kvSet(`out:${listId}`, q);
}
export async function flushList(listId) {
  const q = (await kvGet(`out:${listId}`)) || [];
  if (!q.length) return null;
  const r = await api('POST', `/api/v1/lists/${listId}/batch`, { ops: q });
  await kvSet(`out:${listId}`, []);
  return r;
}
export async function pendingLists() {
  const out = [];
  try {
    const d = await db();
    const keys = await new Promise((resolve) => { const r = d.transaction('kv').objectStore('kv').getAllKeys(); r.onsuccess = () => resolve(r.result); r.onerror = () => resolve([]); });
    for (const k of keys) if (String(k).startsWith('out:')) { const q = await kvGet(k); if (q && q.length) out.push(String(k).slice(4)); }
  } catch { /* none */ }
  return out;
}
