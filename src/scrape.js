// Import from a web page: fetch it, read its schema.org Recipe (JSON-LD or microdata), and
// hand the browser a draft to check before saving. Nothing is saved here.

import { json, error } from './lib/http.js';
import { body } from './util.js';
import { recipeFromHtml, pageBasics } from '../public/assets/schemaorg.js';
import { guardPaused, retryAfter } from './lib/guard.js';
import { UA } from './library.js';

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

export const scrapeRoutes = {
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
