// Shopping lists for Dogear's Shopping tab (ChowShop in src/entry.js), over a service
// binding. Dogear only lets its owner reach this, so it acts as Satchel's owner and sees
// every household's lists. Items change through the same functions as the web app,
// so lists.rev goes up and open Satchel pages pick the change up.

import { households } from './util.js';
import { outList, itemsOf, addItems, editItem, addWords, bump } from './lists.js';
import { parseIngredient } from '../public/assets/ingredients.js';
import { clean } from './util.js';

import { ORIGIN } from './origin.js';

export async function shopLists(env) {
  const hh = await households(env);
  const names = new Map(hh.map((h) => [h.id, h.name]));
  const r = await env.DB.prepare(`SELECT l.*, (SELECT COUNT(*) FROM items i WHERE i.list = l.id AND i.checked = 0) AS open
    FROM lists l ORDER BY l.position, l.created_at LIMIT 200`).all();
  return {
    lists: r.results.filter((l) => names.has(l.household)).map((l) => ({
      id: l.id, name: l.name, household: names.get(l.household), open: Number(l.open) || 0, rev: l.rev, url: `${ORIGIN}/#/lists/${l.id}`,
    })),
  };
}

export async function shopList(env, id) {
  const l = await env.DB.prepare('SELECT * FROM lists WHERE id = ?').bind(String(id || '')).first();
  if (!l) return { err: [404, 'not_found', 'No such list'] };
  const items = await itemsOf(env, l.id);
  const list = outList(l);
  const aisles = await addWords(env, items, list);
  return {
    list: { id: list.id, name: list.name, rev: list.rev, url: `${ORIGIN}/#/lists/${list.id}`, recipes: list.recipes.map((r) => r.name).filter(Boolean) },
    aisles,
    items: items.map((i) => ({ id: i.id, text: i.text || i.note || '', note: i.food ? i.note || '' : '', checked: i.checked, aisle: i.aisle, aisleColor: i.aisleColor })),
  };
}

export async function shopRev(env, id) {
  const l = await env.DB.prepare('SELECT rev FROM lists WHERE id = ?').bind(String(id || '')).first();
  return l ? { rev: l.rev } : { err: [404, 'not_found', 'No such list'] };
}

// "2 kg potatoes" -> an item, the way Satchel's own add box reads it.
export async function shopAdd(env, id, text) {
  const words = clean(text, 300);
  if (!words) return { err: [400, 'empty', 'Type something to add'] };
  const l = await env.DB.prepare('SELECT id FROM lists WHERE id = ?').bind(String(id || '')).first();
  if (!l) return { err: [404, 'not_found', 'No such list'] };
  const units = (await env.DB.prepare('SELECT id, name, plural, abbrev, plural_abbrev, aliases FROM units').all()).results;
  const foods = (await env.DB.prepare('SELECT id, name, plural, aliases FROM foods').all()).results;
  const p = parseIngredient(words, { units, foods });
  const item = p.food && (!p.unitText || p.unit) ? { quantity: p.quantity, unit: p.unit || null, food: p.food, note: p.note || '' } : { note: p.original };
  await addItems(env, l.id, [item]);
  return shopList(env, l.id);
}

export async function shopTick(env, itemId, checked) {
  const item = await env.DB.prepare('SELECT * FROM items WHERE id = ?').bind(String(itemId || '')).first();
  if (!item) return { err: [404, 'not_found', 'No such item'] };
  await editItem(env, item, { checked: !!checked });
  return { id: item.id, checked: !!checked };
}

export async function shopRemove(env, itemId) {
  const item = await env.DB.prepare('SELECT id, list FROM items WHERE id = ?').bind(String(itemId || '')).first();
  if (!item) return { id: String(itemId || ''), gone: true };
  await env.DB.prepare('DELETE FROM items WHERE id = ?').bind(item.id).run();
  await bump(env, item.list);
  return { id: item.id, gone: true };
}
