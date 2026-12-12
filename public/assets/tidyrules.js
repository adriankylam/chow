// Rules for tidying the library: which ingredient names, tags and units are the same thing.
// Pure functions (no page, no network), so they can be tested in Node.

// Words that describe how an ingredient is prepared or its size, not what it is. They move to
// the ingredient's note ("sliced carrots" -> carrot, note "sliced"). Words that change what the
// food is (ground beef, dried oregano, whole milk, smoked paprika) are left alone.
const PREP = new Set(('chopped diced sliced minced grated crushed shredded crumbled peeled melted softened beaten halved quartered '
  + 'trimmed rinsed drained toasted cooked uncooked frozen fresh freshly small medium large ripe raw boneless skinless packed '
  + 'heaped level finely roughly thinly coarsely lightly cubed julienned deseeded seeded cored zested juiced torn picked washed sifted '
  + 'room-temperature cold warm chilled').split(' '));
const ADVERB = new Set(['finely', 'roughly', 'thinly', 'coarsely', 'lightly', 'freshly']);
const JOIN = new Set(['and', 'or', '&', ',']);

// Nouns that end in s but are not plurals.
const NOT_PLURAL = /(ss|us|is|ous|ics|mas|ves?)$/;
const KEEP = new Set(['hummus', 'couscous', 'asparagus', 'molasses', 'swiss', 'brussels', 'cannabis', 'harissa', 'jus', 'oats', 'greens', 'grits', 'chips', 'noodles', 'sprinkles', 'pancakes']);

export const clean = (s) => String(s || '').replace(/\s+/g, ' ').trim();
export const lower = (s) => clean(s).toLowerCase();

// "tomatoes" -> "tomato", "berries" -> "berry", "onions" -> "onion"; only the last word.
export function singular(name) {
  const words = lower(name).split(' ');
  const w = words[words.length - 1];
  let s = w;
  if (KEEP.has(w) || w.length < 4 || NOT_PLURAL.test(w)) s = w;
  else if (/chillies$/.test(w)) s = w.slice(0, -3) + 'i';
  else if (/(cook|brown|vegg|smooth|cooki)ies$/.test(w)) s = w.slice(0, -1);
  else if (/ies$/.test(w)) s = w.slice(0, -3) + 'y';
  else if (/(tomato|potato|mango|avocado)es$/.test(w)) s = w.slice(0, -2);
  else if (/(ch|sh|x|ss)es$/.test(w)) s = w.slice(0, -2);
  else if (/s$/.test(w)) s = w.slice(0, -1);
  words[words.length - 1] = s;
  return words.join(' ');
}

// "finely chopped red onions" -> { base: 'red onions', prep: 'finely chopped' }
export function splitPrep(name) {
  const words = lower(name).split(' ');
  const prep = [];
  const isPrep = (i) => {
    const w = (words[i] || '').replace(/,$/, '');
    // "finely", "freshly"…: only with a preparing word after them ("freshly ground pepper" stays).
    if (ADVERB.has(w)) return PREP.has((words[i + 1] || '').replace(/,$/, ''));
    return PREP.has(w);
  };
  while (words.length > 1 && (isPrep(0) || (prep.length && JOIN.has(words[0])))) prep.push(words.shift().replace(/,$/, ''));
  while (prep.length && JOIN.has(prep[prep.length - 1])) words.unshift(prep.pop());
  return { base: words.join(' '), prep: prep.join(' ') };
}

// The key two names share when they are the same thing.
export const foodKey = (name) => singular(splitPrep(name).base);
export const orgKey = (name) => singular(lower(name).replace(/[\s\-_]+/g, ''));

// Groups of foods that are the same thing. foods: [{ id, name, plural, uses }]
// -> [{ target, members: [{ food, prep }] }], target = the most used (then the singular, shortest).
export function foodGroups(foods) {
  const by = new Map();
  for (const f of foods) {
    const k = foodKey(f.name);
    if (!k) continue;
    if (!by.has(k)) by.set(k, []);
    by.get(k).push(f);
  }
  const out = [];
  for (const [key, list] of by) {
    if (list.length < 2 && !list.some((f) => splitPrep(f.name).prep)) continue;
    const bare = list.filter((f) => !splitPrep(f.name).prep);
    const pool = bare.length ? bare : [];
    pool.sort((a, b) => (lower(a.name) === key ? -1 : lower(b.name) === key ? 1 : 0) || (b.uses || 0) - (a.uses || 0) || a.name.length - b.name.length);
    const target = pool[0] || null;
    const members = list.filter((f) => f !== target).map((f) => ({ food: f, prep: splitPrep(f.name).prep }));
    // Only prep words and no plain food yet: make one ("sliced carrots" -> new "carrot").
    out.push({ key, target, newName: target ? null : key, members, plural: list.map((f) => lower(splitPrep(f.name).base)).find((n) => n !== key && singular(n) === key) || null });
  }
  return out.filter((g) => g.members.length);
}

// Tags, categories or tools that differ only in case, spaces or a plural.
export function orgGroups(orgs) {
  const by = new Map();
  for (const o of orgs) {
    const k = `${o.kind}:${orgKey(o.name)}`;
    if (!by.has(k)) by.set(k, []);
    by.get(k).push(o);
  }
  const out = [];
  for (const list of by.values()) {
    if (list.length < 2) continue;
    list.sort((a, b) => (b.uses || 0) - (a.uses || 0) || a.name.length - b.name.length);
    out.push({ target: list[0], members: list.slice(1) });
  }
  return out;
}

// Names that read better with a capital first letter (tags, categories, tools).
export const titleCase = (s) => clean(s).replace(/^\p{Ll}/u, (c) => c.toUpperCase());
