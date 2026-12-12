// Import from a web page: fetch it, read its schema.org Recipe (JSON-LD or microdata), and
// hand the browser a draft to check before saving. Nothing is saved here.

import { json, error } from './lib/http.js';
import { body } from './util.js';
import { recipeFromHtml, pageBasics } from '../public/assets/schemaorg.js';
import { guardPaused, retryAfter } from './lib/guard.js';
import { UA, recipeFor, fetchImage, setImage } from './library.js';

const MAX_HTML = 3 * 1024 * 1024;

function okUrl(u) {
  try {
    const url = new URL(String(u || '').trim());
    if (!/^https?:$/.test(url.protocol)) return null;
    // No local or private addresses.
    if (/^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|0\.|\[)/i.test(url.hostname) || !url.hostname.includes('.')) return null;
    url.hash = '';
    return url;
  } catch { return null; }
}

export async function scrape(env, rawUrl) {
  const url = okUrl(rawUrl);
  if (!url) return { fail: error(400, 'bad_url', 'That doesn\'t look like a web address') };
  const paused = await guardPaused(env, 'chow:scrape');
  if (paused) return { fail: error(503, 'paused', `Importing from the web is paused: ${paused.reason}`, { headers: { 'retry-after': String(retryAfter(paused)) } }) };
  let res;
  try {
    res = await fetch(url.href, { headers: { 'user-agent': UA, accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.5', 'accept-language': 'en-AU,en;q=0.8' }, redirect: 'follow' });
  } catch {
    return { fail: error(502, 'fetch_failed', 'Couldn\'t reach that page') };
  }
  if (!res.ok) return { fail: error(502, 'fetch_failed', `That page answered ${res.status}. Some sites block importers: try "Paste page" instead.`) };
  const len = Number(res.headers.get('content-length') || 0);
  if (len > MAX_HTML) return { fail: error(413, 'too_big', 'That page is too big to read') };
  const html = (await res.text()).slice(0, MAX_HTML);
  const final = res.url || url.href;
  const draft = recipeFromHtml(html, final);
  if (!draft || (!draft.ingredientLines.length && !draft.steps.length)) {
    const b = pageBasics(html);
    return { fail: error(422, 'no_recipe', 'No recipe found on that page. Try "Paste page" or type it in.', { extra: { basics: b } }) };
  }
  return { draft };
}

// A photo for a recipe that has none: the picture its source page names (the recipe data's image,
// else the page's share picture). One page and one picture per call; the browser goes through a
// list one recipe at a time, so each call stays well inside the Worker's limits.
async function photoFromSource(env, sourceUrl) {
  const url = okUrl(sourceUrl);
  if (!url) return { code: 'no_source', error: 'This recipe has no web page to look on' };
  const paused = await guardPaused(env, 'chow:scrape');
  if (paused) return { code: 'paused', error: `Looking on the web is paused: ${paused.reason}`, status: 503 };
  let res;
  try {
    res = await fetch(url.href, { headers: { 'user-agent': UA, accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.5', 'accept-language': 'en-AU,en;q=0.8' }, redirect: 'follow' });
  } catch { return { code: 'fetch_failed', error: 'Couldn\'t reach the recipe\'s page' }; }
  if (!res.ok) return { code: 'fetch_failed', error: res.status === 404 || res.status === 410 ? 'The recipe\'s page is gone' : `The recipe's page answered ${res.status}` };
  const html = (await res.text()).slice(0, MAX_HTML);
  const final = res.url || url.href;
  const draft = recipeFromHtml(html, final);
  const found = [draft && draft.imageUrl, pageBasics(html).image].filter(Boolean);
  const images = [...new Set(found.map((u) => { try { return new URL(u, final).href; } catch { return null; } }).filter(Boolean))];
  if (!images.length) return { code: 'no_photo', error: 'The recipe\'s page has no photo' };
  return { images };
}

export const scrapeRoutes = {
  'POST /api/v1/recipes/:id/find-photo': async (req, env, ctx, { id }) => {
    const { row, fail } = await recipeFor(env, ctx, id, 'editor');
    if (fail) return fail;
    if (row.image && !(await body(req)).replace) return json({ image: row.image, kept: true });
    const full = await guardPaused(env, 'chow:uploads');
    if (full) return error(503, 'paused', `New pictures are paused: ${full.reason}`, { headers: { 'retry-after': String(retryAfter(full)) } });
    const r = await photoFromSource(env, row.source_url);
    if (!r.images) return error(r.status || 422, r.code, r.error);
    for (const u of r.images) {
      const key = await fetchImage(env, row.id, u);
      if (key) { await setImage(env, row, key); return json({ image: key, from: u }); }
    }
    return error(422, 'no_photo', 'The photo on the recipe\'s page couldn\'t be downloaded');
  },
  'POST /api/v1/scrape': async (req, env) => {
    const b = await body(req);
    const r = await scrape(env, b.url);
    if (r.fail) return r.fail;
    const dup = await env.DB.prepare('SELECT id, slug, name FROM recipes WHERE source_url = ? LIMIT 1').bind(r.draft.sourceUrl).first();
    return json({ draft: r.draft, existing: dup || null });
  },
  // The page's HTML pasted or uploaded by the browser (for sites that block fetching).
  'POST /api/v1/scrape/html': async (req, env) => {
    const b = await body(req);
    const draft = recipeFromHtml(String(b.html || '').slice(0, MAX_HTML), String(b.url || ''));
    if (!draft) return error(422, 'no_recipe', 'No recipe found in that page');
    return json({ draft });
  },
};
