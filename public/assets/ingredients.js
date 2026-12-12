// Ingredients: parse "1 1/2 cups plain flour, sifted" into amount, unit, food and note; show
// them scaled and in metric or imperial; merge them for the shopping list.
// Shared by the browser and the Worker (src/ imports this file), so it has no DOM code.

export const FRACTIONS = { '½': 0.5, '⅓': 1 / 3, '⅔': 2 / 3, '¼': 0.25, '¾': 0.75, '⅕': 0.2, '⅖': 0.4, '⅗': 0.6, '⅘': 0.8, '⅙': 1 / 6, '⅚': 5 / 6, '⅛': 0.125, '⅜': 0.375, '⅝': 0.625, '⅞': 0.875 };
const WORDS = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, dozen: 12, half: 0.5, quarter: 0.25 };

// Units every new library starts with (Australian measures: cup 250 ml, tablespoon 20 ml).
// kind/base/factor drive conversion: factor = how many base units (g or ml) in one.
export const BASE_UNITS = [
  { key: 'tsp', name: 'teaspoon', plural: 'teaspoons', abbrev: 'tsp', aliases: ['t', 'tsps', 'tsp.', 'teasp'], kind: 'volume', factor: 5 },
  { key: 'tbsp', name: 'tablespoon', plural: 'tablespoons', abbrev: 'tbsp', aliases: ['T', 'tbs', 'tbsp.', 'tbl', 'tbls', 'tablesp'], kind: 'volume', factor: 20 },
  { key: 'cup', name: 'cup', plural: 'cups', abbrev: 'cup', aliases: ['c', 'c.'], kind: 'volume', factor: 250 },
  { key: 'ml', name: 'millilitre', plural: 'millilitres', abbrev: 'ml', aliases: ['milliliter', 'milliliters', 'mL', 'mls'], kind: 'volume', factor: 1, metric: true },
  { key: 'l', name: 'litre', plural: 'litres', abbrev: 'L', aliases: ['liter', 'liters', 'l', 'ltr'], kind: 'volume', factor: 1000, metric: true },
  { key: 'floz', name: 'fluid ounce', plural: 'fluid ounces', abbrev: 'fl oz', aliases: ['fl. oz', 'fl.oz', 'floz'], kind: 'volume', factor: 29.5735, imperial: true },
  { key: 'pint', name: 'pint', plural: 'pints', abbrev: 'pt', aliases: ['pts'], kind: 'volume', factor: 473.176, imperial: true },
  { key: 'quart', name: 'quart', plural: 'quarts', abbrev: 'qt', aliases: ['qts'], kind: 'volume', factor: 946.353, imperial: true },
  { key: 'gallon', name: 'gallon', plural: 'gallons', abbrev: 'gal', aliases: [], kind: 'volume', factor: 3785.41, imperial: true },
  { key: 'g', name: 'gram', plural: 'grams', abbrev: 'g', aliases: ['gr', 'grs', 'gm', 'gms', 'gramme', 'grammes'], kind: 'weight', factor: 1, metric: true },
  { key: 'kg', name: 'kilogram', plural: 'kilograms', abbrev: 'kg', aliases: ['kgs', 'kilo', 'kilos'], kind: 'weight', factor: 1000, metric: true },
  { key: 'mg', name: 'milligram', plural: 'milligrams', abbrev: 'mg', aliases: [], kind: 'weight', factor: 0.001, metric: true },
  { key: 'oz', name: 'ounce', plural: 'ounces', abbrev: 'oz', aliases: ['oz.'], kind: 'weight', factor: 28.3495, imperial: true },
  { key: 'lb', name: 'pound', plural: 'pounds', abbrev: 'lb', aliases: ['lbs', 'lb.', 'lbs.'], kind: 'weight', factor: 453.592, imperial: true },
  { key: 'pinch', name: 'pinch', plural: 'pinches', abbrev: '', aliases: [] },
  { key: 'dash', name: 'dash', plural: 'dashes', abbrev: '', aliases: [] },
  { key: 'clove', name: 'clove', plural: 'cloves', abbrev: '', aliases: [] },
  { key: 'can', name: 'can', plural: 'cans', abbrev: '', aliases: ['tin', 'tins'] },
  { key: 'packet', name: 'packet', plural: 'packets', abbrev: 'pkt', aliases: ['pack', 'packs', 'package', 'packages'] },
  { key: 'bunch', name: 'bunch', plural: 'bunches', abbrev: '', aliases: [] },
  { key: 'slice', name: 'slice', plural: 'slices', abbrev: '', aliases: [] },
  { key: 'piece', name: 'piece', plural: 'pieces', abbrev: 'pc', aliases: ['pcs'] },
  { key: 'handful', name: 'handful', plural: 'handfuls', abbrev: '', aliases: [] },
  { key: 'sprig', name: 'sprig', plural: 'sprigs', abbrev: '', aliases: [] },
  { key: 'stick', name: 'stick', plural: 'sticks', abbrev: '', aliases: [] },
  { key: 'sheet', name: 'sheet', plural: 'sheets', abbrev: '', aliases: [] },
  { key: 'jar', name: 'jar', plural: 'jars', abbrev: '', aliases: [] },
  { key: 'bottle', name: 'bottle', plural: 'bottles', abbrev: '', aliases: [] },
];

const BY_KEY = Object.fromEntries(BASE_UNITS.map((u) => [u.key, u]));
const norm = (s) => String(s || '').trim().toLowerCase().replace(/\.$/, '');

// How a unit from the library converts: matched to a base unit by its names.
export function unitInfo(unit) {
  if (!unit) return null;
  if (unit.key && BY_KEY[unit.key]) return BY_KEY[unit.key];
  // One-letter names keep their case: "T" is a tablespoon, "t" a teaspoon. Full names are
  // matched first, so a unit's own name wins over an alias another unit shares.
  const key = (n) => { const t = String(n || '').trim(); return t.length === 1 ? t : norm(t); };
  const own = [unit.name, unit.plural, unit.abbrev].map(key).filter(Boolean);
  for (const b of BASE_UNITS) if ([b.name, b.plural, b.abbrev].map(key).some((n) => own.includes(n))) return b;
  const names = [...own, ...(unit.aliases || []).map(key)].filter(Boolean);
  for (const b of BASE_UNITS) {
    const bn = [b.name, b.plural, b.abbrev, ...b.aliases].map(key);
    if (names.some((n) => bn.includes(n))) return b;
  }
  return null;
}

// A lookup of every name a unit or food goes by -> its id. list: [{ id, name, plural, abbrev, aliases }]
export function nameIndex(list, fields = ['name', 'plural', 'abbrev', 'plural_abbrev']) {
  const map = new Map();
  for (const x of list || []) {
    for (const f of fields) if (x[f]) map.set(norm(x[f]), x.id);
    let aliases = x.aliases;
    if (typeof aliases === 'string') { try { aliases = JSON.parse(aliases); } catch { aliases = []; } }
    for (const a of aliases || []) if (a) map.set(norm(a), x.id);
  }
  return map;
}

// "1 1/2", "1½", "1.5", "3/4", "one", "1-2", "1 to 2" at the start of text.
// -> { qty, max, rest } or { qty: null, rest }.
export function readAmount(text) {
  let s = String(text || '').trim().replace(/(\d)([½⅓⅔¼¾⅕⅖⅗⅘⅙⅚⅛⅜⅝⅞])/g, '$1 $2').replace(/⁄/g, '/');
  const num = /^(?:(\d+)\s+(\d+)\s*\/\s*(\d+)|(\d+)\s*\/\s*(\d+)|(\d+(?:[.,]\d+)?)(?:\s*([½⅓⅔¼¾⅕⅖⅗⅘⅙⅚⅛⅜⅝⅞]))?|([½⅓⅔¼¾⅕⅖⅗⅘⅙⅚⅛⅜⅝⅞]))/;
  const one = (str) => {
    const m = num.exec(str);
    if (m) {
      let v;
      if (m[1]) v = +m[1] + +m[2] / +m[3];
      else if (m[4]) v = +m[4] / +m[5];
      else if (m[6]) v = parseFloat(m[6].replace(',', '.')) + (m[7] ? FRACTIONS[m[7]] : 0);
      else v = FRACTIONS[m[8]];
      if (!Number.isFinite(v)) return null;
      return { v, len: m[0].length };
    }
    const w = /^([a-z]+)\b/i.exec(str);
    if (w && WORDS[w[1].toLowerCase()] != null) {
      // "a pinch", "half a cup": only words that start an amount.
      return { v: WORDS[w[1].toLowerCase()], len: w[0].length, word: true };
    }
    return null;
  };
  const a = one(s);
  if (!a) return { qty: null, max: null, rest: s };
  s = s.slice(a.len).trim();
  if (a.word && /^a\b/i.test(s) && a.v === 0.5) s = s.slice(1).trim(); // "half a cup"
  let max = null;
  const range = /^(?:-|–|—|to|or)\s*/i.exec(s);
  if (range) {
    const b = one(s.slice(range[0].length));
    if (b && !b.word) { max = b.v; s = s.slice(range[0].length + b.len).trim(); }
  }
  return { qty: a.v, max, rest: s };
}

// Parse one ingredient line. units/foods: library lists (id, name, plural, abbrev, aliases).
// -> { quantity, quantityMax, unit, unitText, food, foodText, note, original }
// unit/food are ids from the library or null (unitText/foodText say what was written).
// tail: false keeps the whole food phrase ("all-purpose flour") instead of matching a shorter known
// food and moving the other words into the note (imports use this, so the words read as written).
export function parseIngredient(line, { units = [], foods = [], tail = true } = {}) {
  const original = String(line || '').replace(/\s+/g, ' ').trim();
  let s = original.replace(/^[-*•·▢□☐]\s*/, '');
  const notes = [];
  s = s.replace(/\(([^)]*)\)/g, (_, n) => { if (n.trim()) notes.push(n.trim()); return ' '; }).replace(/\s+/g, ' ').trim();
  const amt = readAmount(s);
  s = amt.rest;
  // "2 x 400 g cans": a pack count then a size.
  let count = null;
  const mult = /^[x×]\s*(\d+(?:\.\d+)?)\s*/i.exec(s);
  if (amt.qty != null && mult) { count = amt.qty; amt.qty = +mult[1]; s = s.slice(mult[0].length); }
  const unitIdx = nameIndex(units);
  const baseIdx = new Map();
  for (const b of BASE_UNITS) for (const n of [b.name, b.plural, b.abbrev, ...b.aliases]) if (n) baseIdx.set(n === 'T' ? 'T' : norm(n), b.key);
  let unit = null;
  let unitText = '';
  const m = /^([A-Za-z.]+)(?:\s+([A-Za-z.]+))?/.exec(s);
  if (m) {
    const two = m[2] ? `${m[1]} ${m[2]}` : null;
    const tryName = (n, raw) => {
      if (unitIdx.has(norm(n))) return { id: unitIdx.get(norm(n)), len: raw.length };
      const key = n === 'T' ? 'T' : norm(n);
      if (baseIdx.has(key)) return { base: baseIdx.get(key), len: raw.length };
      return null;
    };
    const hit = (two && tryName(two, two)) || tryName(m[1], m[1]);
    // A unit only counts after an amount, or when it is clearly a measure ("pinch of salt").
    if (hit && (amt.qty != null || /^(pinch|dash|handful|sprig|bunch)/i.test(m[1]))) {
      unitText = s.slice(0, hit.len);
      s = s.slice(hit.len).trim();
      unit = hit.id || null;
      if (!unit && hit.base) {
        const b = BY_KEY[hit.base];
        // the library may know this unit under another of its names
        for (const n of [b.name, b.plural, b.abbrev, ...b.aliases]) if (unitIdx.has(norm(n))) { unit = unitIdx.get(norm(n)); break; }
        if (!unit) unitText = b.name;
      }
    }
  }
  s = s.replace(/^of\s+/i, '');
  let foodText = s;
  const comma = s.indexOf(',');
  if (comma >= 0) { notes.unshift(s.slice(comma + 1).trim()); foodText = s.slice(0, comma).trim(); }
  foodText = foodText.replace(/\s+/g, ' ').trim();
  if (count != null) notes.unshift(`${fmtNum(count)} ×`);
  const foodIdx = nameIndex(foods, ['name', 'plural']);
  let food = foodIdx.get(norm(foodText)) || null;
  if (!food && foodText && tail) {
    // "large brown onions" -> "brown onions" -> "onions": drop leading words until a known food.
    const words = foodText.split(' ');
    for (let i = 1; i < words.length && !food; i++) {
      const tail = words.slice(i).join(' ');
      if (foodIdx.has(norm(tail))) { food = foodIdx.get(norm(tail)); notes.unshift(words.slice(0, i).join(' ')); foodText = tail; }
    }
  }
  return {
    quantity: amt.qty, quantityMax: amt.max, unit, unitText: unit ? '' : unitText, food, foodText,
    note: notes.filter(Boolean).join(', '), original,
  };
}

// 1.5 -> "1 ½" (fractions) or "1.5".
const NICE = [[0, ''], [0.125, '⅛'], [0.25, '¼'], [1 / 3, '⅓'], [0.375, '⅜'], [0.5, '½'], [0.625, '⅝'], [2 / 3, '⅔'], [0.75, '¾'], [0.875, '⅞'], [1, '']];
export function fmtNum(n, { fraction = true } = {}) {
  if (n == null || !Number.isFinite(n)) return '';
  if (!fraction || n >= 100) return String(Math.round(n * 100) / 100);
  const whole = Math.floor(n);
  const part = n - whole;
  let best = NICE[0];
  for (const f of NICE) if (Math.abs(part - f[0]) < Math.abs(part - best[0])) best = f;
  if (Math.abs(part - best[0]) > 0.015) return String(Math.round(n * 100) / 100);
  const w = best[0] === 1 ? whole + 1 : whole;
  if (!best[1]) return String(w);
  return w ? `${w} ${best[1]}` : best[1];
}

// Convert an amount to the other system where it makes sense. -> { qty, max, unitKey } or null.
// metric: oz/lb -> g/kg, fl oz/pint/quart/gallon -> ml/L (cups and spoons stay).
// imperial: g/kg -> oz/lb, ml/L -> fl oz/cups.
export function convert(qty, max, info, system) {
  if (!info || !info.kind || qty == null) return null;
  const base = qty * info.factor;
  const baseMax = max != null ? max * info.factor : null;
  const to = (key) => ({ qty: round(base / BY_KEY[key].factor), max: baseMax != null ? round(baseMax / BY_KEY[key].factor) : null, unitKey: key });
  if (system === 'metric' && info.imperial) {
    if (info.kind === 'weight') return base >= 1000 ? to('kg') : to('g');
    return base >= 1000 ? to('l') : to('ml');
  }
  if (system === 'imperial' && info.metric) {
    if (info.kind === 'weight') return base >= 453 ? to('lb') : to('oz');
    return base >= 60 ? to('cup') : to('floz');
  }
  return null;
}
function round(n) {
  if (n >= 100) return Math.round(n / 5) * 5;
  if (n >= 10) return Math.round(n);
  return Math.round(n * 100) / 100;
}

// The words for one ingredient. lib: { units: Map(id -> unit), foods: Map(id -> food) }.
// opts: { scale, system: 'as-written' | 'metric' | 'imperial' }
// -> { amount, unit, food, note, text }
export function showIngredient(ing, lib = {}, { scale = 1, system = 'as-written' } = {}) {
  const units = lib.units || new Map();
  const foods = lib.foods || new Map();
  const unit = ing.unit ? units.get(ing.unit) : null;
  const food = ing.food ? foods.get(ing.food) : null;
  let qty = ing.quantity != null && !ing.disableAmount ? ing.quantity * scale : null;
  let max = ing.quantityMax != null && !ing.disableAmount ? ing.quantityMax * scale : null;
  let unitName = unit ? unit.name : ing.unitText || '';
  let unitPlural = unit ? unit.plural || '' : '';
  let unitAbbrev = unit && unit.use_abbrev ? unit.abbrev : '';
  const info = unit ? unitInfo(unit) : ing.unitText ? unitInfo({ name: ing.unitText }) : null;
  // Metric amounts read as decimals (1.7 kg, not 1 ⅔ kg), whatever the unit's fraction flag says.
  let fraction = info && info.metric ? false : unit ? unit.fraction !== 0 && unit.fraction !== false : true;
  // Units brought in without a plural (Mealie often has none): borrow it from the matching measure.
  if (unit && !unitPlural && info) unitPlural = norm(unit.name) === norm(info.name) ? info.plural : `${unit.name}${/(ch|sh|s|x)$/i.test(unit.name) ? 'es' : 's'}`;
  const conv = system !== 'as-written' ? convert(qty, max, info, system) : null;
  if (conv) {
    const b = BY_KEY[conv.unitKey];
    qty = conv.qty; max = conv.max; unitName = b.name; unitPlural = b.plural; unitAbbrev = b.abbrev; fraction = !b.metric;
  }
  const many = (max != null ? max : qty) > 1;
  const amount = qty == null ? '' : max != null ? `${fmtNum(qty, { fraction })}–${fmtNum(max, { fraction })}` : fmtNum(qty, { fraction });
  const u = unitAbbrev || (many && unitPlural ? unitPlural : unitName);
  const foodName = food ? (many && !unitName && food.plural ? food.plural : food.name) : ing.foodText || '';
  const plain = !ing.food && !ing.unit && ing.quantity == null;
  const text = plain && ing.original && !ing.foodText ? ing.original : [amount, u, foodName].filter(Boolean).join(' ') + (ing.note ? `${foodName || u || amount ? ', ' : ''}${ing.note}` : '');
  return { amount, unit: u, food: foodName, note: ing.note || '', text: text.trim() };
}

// Scale an ingredient (for the shopping list: quantities become numbers at the new size).
export function scaled(ing, factor) {
  return { ...ing, quantity: ing.quantity != null ? ing.quantity * factor : null, quantityMax: ing.quantityMax != null ? ing.quantityMax * factor : null };
}

// Merge shopping items that share food and unit (or the same plain text).
// items: [{ quantity, unit, food, note, label, refs }] -> merged list (same shape).
export function mergeItems(items) {
  const out = [];
  const byKey = new Map();
  for (const it of items) {
    const key = it.food ? `f:${it.food}|${it.unit || ''}` : `t:${String(it.note || '').trim().toLowerCase()}|${it.unit || ''}`;
    const cur = byKey.get(key);
    if (cur && (cur.quantity != null || it.quantity == null)) {
      if (it.quantity != null) cur.quantity = (cur.quantity || 0) + it.quantity;
      if (it.food && it.note && cur.note !== it.note && !String(cur.note || '').includes(it.note)) cur.note = [cur.note, it.note].filter(Boolean).join('; ');
      cur.refs = [...(cur.refs || []), ...(it.refs || [])];
    } else {
      const c = { ...it, refs: [...(it.refs || [])] };
      byKey.set(key, c);
      out.push(c);
    }
  }
  return out;
}

// "PT1H30M", "1 hour 30 minutes", "90 min", "1:30", 90 -> minutes (or null).
export function minutes(v) {
  if (v == null || v === '') return null;
  if (typeof v === 'number') return Number.isFinite(v) && v >= 0 ? Math.round(v) : null;
  const s = String(v).trim();
  const iso = /^P(?:(\d+(?:\.\d+)?)D)?(?:T(?:(\d+(?:\.\d+)?)H)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)S)?)?$/i.exec(s);
  if (iso && s.length > 1) return Math.round((+iso[1] || 0) * 1440 + (+iso[2] || 0) * 60 + (+iso[3] || 0) + (+iso[4] || 0) / 60);
  const clock = /^(\d+):(\d{2})$/.exec(s);
  if (clock) return +clock[1] * 60 + +clock[2];
  let total = 0;
  let hit = false;
  const re = /(\d+(?:[.,]\d+)?)\s*(d|days?|h|hrs?|hours?|m|mins?|minutes?|s|secs?|seconds?)\b/gi;
  let m;
  while ((m = re.exec(s))) {
    hit = true;
    const n = parseFloat(m[1].replace(',', '.'));
    const u = m[2].toLowerCase();
    total += u.startsWith('d') ? n * 1440 : u.startsWith('h') ? n * 60 : u.startsWith('s') ? n / 60 : n;
  }
  if (hit) return Math.round(total);
  if (/^\d+$/.test(s)) return +s;
  return null;
}

export function fmtMinutes(m) {
  if (m == null) return '';
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  const r = m % 60;
  return r ? `${h} h ${r} min` : `${h} h`;
}

// "Serves 4", "4 servings", "12 cookies", "4-6" -> { servings, text }
export function readYield(v) {
  if (v == null) return { servings: null, text: '' };
  const s = Array.isArray(v) ? v.map(String).sort((a, b) => b.length - a.length)[0] : String(v);
  const a = readAmount(s.replace(/^(serves|makes|yield|yields|servings?:?)\s*/i, ''));
  return { servings: a.qty != null ? a.qty : null, text: s.trim() };
}

// °F <-> °C inside step text, for metric or imperial display.
export function convertTemps(text, system) {
  if (system === 'metric') return String(text).replace(/(\d{3})\s*°?\s*F\b/g, (_, f) => `${Math.round(((+f - 32) * 5) / 9 / 5) * 5}°C`);
  if (system === 'imperial') return String(text).replace(/(\d{2,3})\s*°?\s*C\b/g, (_, c) => `${Math.round(((+c * 9) / 5 + 32) / 5) * 5}°F`);
  return String(text);
}
