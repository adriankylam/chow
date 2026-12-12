// Where a recipe came from: the website (from its source address) or a recipe
// book typed in by hand. Used by the server (summaries) and the browser (Sources page).

const SITES = {
  'recipetineats.com': 'RecipeTin Eats',
  'allrecipes.com': 'Allrecipes', 'allrecipes.com.au': 'Allrecipes', 'allrecipes.co.uk': 'Allrecipes',
  'goodfood.com.au': 'Good Food', 'bbcgoodfood.com': 'BBC Good Food',
  'taste.com.au': 'taste.com.au', 'delicious.com.au': 'delicious.',
  'hellofresh.com': 'HelloFresh', 'hellofresh.com.au': 'HelloFresh', 'hellofresh.co.uk': 'HelloFresh',
  'marleyspoon.com.au': 'Marley Spoon', 'marleyspoon.com': 'Marley Spoon',
  'cooking.nytimes.com': 'NYT Cooking', 'nytimes.com': 'NYT Cooking',
  'sbs.com.au': 'SBS Food', 'abc.net.au': 'ABC', 'kidspot.com.au': 'Kidspot',
  'seriouseats.com': 'Serious Eats', 'jamieoliver.com': 'Jamie Oliver',
  'marionskitchen.com': "Marion's Kitchen", 'inspiredtaste.net': 'Inspired Taste',
  'bonappetit.com': 'Bon Appétit', 'epicurious.com': 'Epicurious', 'foodnetwork.com': 'Food Network',
  'budgetbytes.com': 'Budget Bytes', 'smittenkitchen.com': 'Smitten Kitchen', 'thekitchn.com': 'The Kitchn',
  'simplyrecipes.com': 'Simply Recipes', 'food.com': 'Food.com', 'tasty.co': 'Tasty',
  'woolworths.com.au': 'Woolworths', 'coles.com.au': 'Coles',
  'youtube.com': 'YouTube', 'youtu.be': 'YouTube', 'instagram.com': 'Instagram', 'tiktok.com': 'TikTok',
  'notinthekitchen.com': 'Not Quite Nigella', 'notquitenigella.com': 'Not Quite Nigella',
  'gimmesomeoven.com': 'Gimme Some Oven', 'cafedelites.com': 'Cafe Delites', 'skinnytaste.com': 'Skinnytaste',
};

// The website a recipe address belongs to: { key, name }, or null.
export function siteFor(url) {
  let host;
  try { host = new URL(url).hostname.toLowerCase().replace(/^(www|m|amp)\./, ''); } catch { return null; }
  if (!host) return null;
  const parts = host.split('.');
  for (let i = 0; i < parts.length - 1; i++) {
    const h = parts.slice(i).join('.');
    if (SITES[h]) return { key: SITES[h].toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''), name: SITES[h] };
  }
  return { key: host, name: host };
}

// A recipe book name as typed, tidied (spaces, length).
export function bookName(s) {
  return String(s || '').replace(/\s+/g, ' ').trim().slice(0, 120);
}

// Group recipe summaries by source. Returns { sites: [{key,name,count}], books: [{name,count}], none }.
export function sourceGroups(recipes) {
  const sites = new Map(), books = new Map();
  let none = 0;
  for (const r of recipes) {
    const s = r.sourceUrl ? siteFor(r.sourceUrl) : null;
    if (s) { const g = sites.get(s.key) || { ...s, count: 0 }; g.count++; sites.set(s.key, g); }
    const b = bookName(r.book);
    if (b) { const k = b.toLowerCase(); const g = books.get(k) || { name: b, count: 0 }; g.count++; books.set(k, g); }
    if (!s && !b) none++;
  }
  const order = (a, b) => b.count - a.count || a.name.localeCompare(b.name);
  return { sites: [...sites.values()].sort(order), books: [...books.values()].sort(order), none };
}

// Does a recipe match a source filter ('site:<key>', 'book:<name>' or 'none')?
export function matchesSource(r, src) {
  if (!src) return true;
  if (src === 'none') return !r.sourceUrl && !bookName(r.book);
  if (src.startsWith('site:')) { const s = r.sourceUrl ? siteFor(r.sourceUrl) : null; return !!s && s.key === src.slice(5); }
  if (src.startsWith('book:')) return bookName(r.book).toLowerCase() === src.slice(5).toLowerCase();
  return true;
}
