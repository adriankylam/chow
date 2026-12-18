// schema.org Recipe -> a Satchel recipe draft. Used by URL import (src/scrape.js), the
// Nextcloud Cookbook import and "paste JSON". No DOM code (shared with the Worker).
import { minutes, readYield } from './ingredients.js';

const strip = (s) => decode(String(s == null ? '' : s).replace(/<br\s*\/?>/gi, '\n').replace(/<\/p>\s*<p[^>]*>/gi, '\n\n').replace(/<[^>]+>/g, '')).replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', deg: '°', frac12: '½', frac14: '¼', frac34: '¾', ndash: '–', mdash: '—', hellip: '…', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', eacute: 'é', egrave: 'è', times: '×', reg: '®', copy: '©', trade: '™' };
export function decode(s) {
  return String(s).replace(/&(#x[0-9a-f]+|#\d+|[a-z]+\d*);/gi, (m, e) => {
    if (e[0] === '#') { const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : m; }
    return ENT[e.toLowerCase()] != null ? ENT[e.toLowerCase()] : m;
  });
}

const list = (v) => (v == null ? [] : Array.isArray(v) ? v : [v]);
const isType = (o, t) => o && typeof o === 'object' && list(o['@type']).some((x) => String(x).toLowerCase() === t.toLowerCase());

// Find the Recipe in parsed JSON-LD (object, array or @graph, nested anywhere).
export function findRecipe(data, depth = 0) {
  if (!data || typeof data !== 'object' || depth > 6) return null;
  if (Array.isArray(data)) { for (const d of data) { const r = findRecipe(d, depth + 1); if (r) return r; } return null; }
  if (isType(data, 'Recipe')) return data;
  for (const k of ['@graph', 'mainEntity', 'mainEntityOfPage', 'itemListElement', 'item']) {
    const r = data[k] && findRecipe(data[k], depth + 1);
    if (r) return r;
  }
  return null;
}

function imageUrl(img) {
  for (const i of list(img)) {
    if (typeof i === 'string' && i) return i;
    if (i && typeof i === 'object' && (i.url || i.contentUrl || i['@id'])) return i.url || i.contentUrl || i['@id'];
  }
  return '';
}

function words(v) {
  const out = [];
  for (const x of list(v)) {
    if (typeof x === 'string') out.push(...x.split(/\s*[,;]\s*/));
    else if (x && x.name) out.push(x.name);
  }
  return [...new Set(out.map((s) => strip(s)).filter((s) => s && s.length <= 60))];
}

// Steps: strings, HowToStep, HowToSection (with itemListElement), or one long text.
function steps(v) {
  const out = [];
  const add = (text, title) => {
    const t = strip(text);
    if (t) out.push({ title: title || '', text: t });
  };
  const walk = (x, section) => {
    if (typeof x === 'string') {
      const parts = x.includes('\n') ? x.split(/\n+/) : [x];
      parts.forEach((p, i) => add(p.replace(/^\s*(\d+[.)]|step\s*\d+:?)\s*/i, ''), i === 0 ? section : ''));
      return;
    }
    if (!x || typeof x !== 'object') return;
    if (isType(x, 'HowToSection') || (x.itemListElement && !x.text)) {
      list(x.itemListElement).forEach((y, i) => walk(y, i === 0 ? strip(x.name || '') : ''));
      return;
    }
    add(x.text || x.description || x.name || '', section);
  };
  for (const x of list(v)) walk(x, '');
  return out;
}

const NUTRITION = ['calories', 'carbohydrateContent', 'cholesterolContent', 'fatContent', 'fiberContent', 'proteinContent', 'saturatedFatContent', 'sodiumContent', 'sugarContent', 'transFatContent', 'unsaturatedFatContent'];

// -> { name, description, imageUrl, yieldText, servings, prepMin, cookMin, totalMin,
//      ingredientLines, steps: [{title, text}], nutrition, categories, tags, sourceUrl }
export function fromSchema(r, sourceUrl = '') {
  const y = readYield(r.recipeYield);
  const nutrition = {};
  if (r.nutrition && typeof r.nutrition === 'object') for (const k of NUTRITION) if (r.nutrition[k] != null && r.nutrition[k] !== '') nutrition[k] = strip(r.nutrition[k]);
  const ingredientLines = list(r.recipeIngredient || r.ingredients).flatMap((x) => (typeof x === 'string' ? [strip(x)] : x && (x.text || x.name) ? [strip(x.text || x.name)] : [])).filter(Boolean);
  let prep = minutes(r.prepTime);
  let cook = minutes(r.cookTime);
  let total = minutes(r.totalTime);
  if (total == null && (prep != null || cook != null)) total = (prep || 0) + (cook || 0);
  const tags = words(r.keywords).concat(words(r.recipeCuisine));
  return {
    name: strip(r.name || r.headline || 'Untitled recipe').slice(0, 200),
    description: strip(r.description || '').slice(0, 2000),
    imageUrl: imageUrl(r.image),
    yieldText: y.text, servings: y.servings,
    prepMin: prep, cookMin: cook, totalMin: total,
    ingredientLines,
    steps: steps(r.recipeInstructions),
    nutrition,
    categories: words(r.recipeCategory),
    tags: [...new Set(tags)].slice(0, 20),
    tools: words(r.tool),
    sourceUrl: sourceUrl || (typeof r.url === 'string' ? r.url : ''),
  };
}

// Recipe from a whole HTML page: JSON-LD first, then microdata (itemprop) as a fallback.
export function recipeFromHtml(html, url = '') {
  const blocks = [];
  const re = /<script[^>]*type\s*=\s*["']?application\/ld\+json["']?[^>]*>([\s\S]*?)<\/script>/gi;
  let m;
  while ((m = re.exec(html))) {
    const raw = m[1].trim().replace(/^<!\[CDATA\[|\]\]>$/g, '');
    try { blocks.push(JSON.parse(raw)); } catch {
      try { blocks.push(JSON.parse(raw.replace(/[\u0000-\u001f]+/g, ' '))); } catch { /* skip broken block */ }
    }
  }
  const r = findRecipe(blocks);
  if (r) return fromSchema(r, url);
  return microdata(html, url);
}

function microdata(html, url) {
  if (!/itemtype\s*=\s*["'][^"']*schema\.org\/Recipe/i.test(html)) return null;
  const props = (name) => {
    const out = [];
    const re = new RegExp(`<([a-z0-9]+)[^>]*itemprop\\s*=\\s*["'][^"']*\\b${name}\\b[^"']*["'][^>]*>`, 'gi');
    let m;
    while ((m = re.exec(html))) {
      const tag = m[0];
      const content = /\bcontent\s*=\s*["']([^"']*)["']/i.exec(tag) || /\b(?:src|href|datetime)\s*=\s*["']([^"']*)["']/i.exec(tag);
      if (content && !/^(div|li|span|p|ol|ul)$/i.test(m[1])) { out.push(content[1]); continue; }
      const end = html.indexOf(`</${m[1]}`, m.index + tag.length);
      out.push(strip(html.slice(m.index + tag.length, end < 0 ? undefined : end)));
    }
    return out;
  };
  const one = (n) => props(n)[0];
  return fromSchema({
    name: one('name'), description: one('description'), image: one('image'), recipeYield: one('recipeYield'),
    prepTime: one('prepTime'), cookTime: one('cookTime'), totalTime: one('totalTime'),
    recipeIngredient: props('recipeIngredient').length ? props('recipeIngredient') : props('ingredients'),
    recipeInstructions: props('recipeInstructions'), recipeCategory: props('recipeCategory'), keywords: one('keywords'),
  }, url);
}

// Open Graph title and image, for pages with no recipe data at all.
export function pageBasics(html) {
  const meta = (p) => { const m = new RegExp(`<meta[^>]+(?:property|name)\\s*=\\s*["']${p}["'][^>]*>`, 'i').exec(html); const c = m && /content\s*=\s*["']([^"']*)["']/i.exec(m[0]); return c ? decode(c[1]) : ''; };
  const title = meta('og:title') || ((/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html) || [])[1] || '');
  return { title: strip(title), image: meta('og:image'), description: meta('og:description') || meta('description') };
}
