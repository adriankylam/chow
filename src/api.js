// The /api/v1 routes (signed-in people and phones) and /api/public (share links).
import { router, json, error } from './lib/http.js';
import { parseJSON } from './db.js';
import { libraryRoutes, outRecipe, seedUnits } from './library.js';
import { planRoutes } from './plans.js';
import { listRoutes } from './lists.js';
import { scrapeRoutes } from './scrape.js';
import { ideaRoutes } from './photoideas.js';
import { householdRoutes } from './households.js';
import { inboxRoutes } from './mailin.js';
import { importRoutes, exportRoutes } from './importer.js';
import { aiRoutes } from './ai.js';
import { cardRoutes } from './cards.js';
import { walletRoutes } from './wallet.js';
import { tripRoutes, tripPublicRoutes } from './trips.js';
import { travelRoutes } from './travel.js';
import { placeRoutes } from './places.js';
import { flightRoutes, flightPublicRoutes } from './flights.js';
import { liveRoutes, livePublicRoutes } from './live.js';
import { mealsAhead } from './entry.js';
import { body, clean, need, pickHousehold, DAY_RE } from './util.js';
import { BASE_UNITS } from '../public/assets/ingredients.js';

const extraRoutes = {
  'GET /api/v1/health': async (req, env) => {
    const rev = await env.DB.prepare(`SELECT value FROM meta WHERE key = 'rev'`).first();
    return json({ ok: true, app: 'chow', rev: Number(rev && rev.value) || 0, updated: new Date().toISOString() });
  },
  // The week ahead, for the home dashboard card and other readers (/api/v1 rules: flat JSON).
  'GET /api/v1/today': async (req, env, ctx, p, url) => {
    const household = await pickHousehold(env, ctx, url.searchParams.get('household'));
    if (!household) return error(404, 'no_household', 'No such household');
    return json(await mealsAhead(env, { household, days: Number(url.searchParams.get('days') || 7) }), { cache: 'private, max-age=60' });
  },
  // Dogear: add a prep task ("Defrost the chicken") for a day. Dogear acts as its owner,
  // so only Satchel's admin can do this.
  'POST /api/v1/prep': async (req, env, ctx) => {
    if (!env.DOGEAR) return error(503, 'not_set_up', 'The satchel Worker has no DOGEAR binding');
    if (!ctx.user.admin) return error(403, 'not_allowed', 'Prep tasks go to Adrian\'s Dogear, so only he can add them');
    const b = await body(req);
    const title = clean(b.title, 200);
    if (!title) return error(400, 'title', 'Say what to do');
    const r = await env.DOGEAR.addTask({ title, due: DAY_RE.test(b.due || '') ? b.due : 'today', time: /^\d{2}:\d{2}$/.test(b.time || '') ? b.time : null, project: clean(b.project, 60) || undefined, labels: ['chow'] });
    if (!r || !r.ok) return error(502, (r && r.code) || 'dogear', (r && r.error) || 'Dogear didn\'t answer');
    return json({ ok: true, task: r.task || null }, { status: 201 });
  },
  // Maps "Send to iPhone": a Howl alert to Adrian's phone with the place link (his own Howl, so admin only).
  'POST /api/v1/maps/send': async (req, env, ctx) => {
    if (!env.HOWL) return error(503, 'not_set_up', 'The satchel Worker has no HOWL binding');
    if (!ctx.user.admin) return error(403, 'not_allowed', 'Alerts go to Adrian\'s phone, so only he can send them');
    const b = await body(req);
    const name = clean(b.name, 160);
    const link = String(b.link || '');
    if (!name || !/^https:\/\//.test(link)) return error(400, 'bad_request', 'Send a name and a link');
    const r = await env.HOWL.send({ app: 'Satchel', title: name, message: clean(b.address, 300) || 'From Satchel Maps', url: link.slice(0, 500), url_title: 'Open the map', priority: 0 });
    if (!r || r.status !== 1) return error(502, 'howl', (r && r.errors && r.errors[0]) || 'Howl didn\'t take it');
    return json({ ok: true });
  },
  'POST /api/v1/setup/units': async (req, env, ctx) => {
    if (!ctx.user.admin) return error(403, 'not_allowed', 'Admin only');
    return json({ added: await seedUnits(env, BASE_UNITS) });
  },
};

export function makeApi() {
  return router({
    ...extraRoutes,
    ...householdRoutes,
    ...libraryRoutes,
    ...planRoutes,
    ...listRoutes,
    ...scrapeRoutes,
    ...ideaRoutes,
    ...importRoutes,
    ...exportRoutes,
    ...aiRoutes,
    ...cardRoutes,
    ...walletRoutes,
    ...tripRoutes,
    ...travelRoutes,
    ...placeRoutes,
    ...flightRoutes,
    ...liveRoutes,
    ...inboxRoutes,
  });
}

// Share links: one recipe, read-only, no sign-in. The token is the only key.
async function shareRow(env, tok) {
  if (!/^[A-Za-z0-9]{10,60}$/.test(tok)) return null;
  const s = await env.DB.prepare('SELECT * FROM shares WHERE token = ?').bind(tok).first();
  if (!s || (s.expires_at && s.expires_at < Date.now())) return null;
  return env.DB.prepare('SELECT * FROM recipes WHERE id = ?').bind(s.recipe).first();
}

export const publicApi = router({
  ...tripPublicRoutes,
  ...flightPublicRoutes,
  ...livePublicRoutes,
  'GET /api/public/share/:token': async (req, env, ctx, { token }) => {
    const row = await shareRow(env, token);
    if (!row) return error(404, 'not_found', 'This link has expired or was removed');
    const r = outRecipe(row);
    const pick = async (table, ids) => {
      const list = [...new Set(ids.filter(Boolean))];
      if (!list.length) return [];
      return (await env.DB.prepare(`SELECT * FROM ${table} WHERE id IN (${list.map(() => '?').join(',')})`).bind(...list).all()).results.map((x) => ({ ...x, aliases: parseJSON(x.aliases, []) }));
    };
    const units = await pick('units', r.ingredients.map((i) => i.unit));
    const foods = await pick('foods', r.ingredients.map((i) => i.food));
    const orgs = await pick('orgs', [...r.categories, ...r.tags, ...r.tools]);
    delete r.createdBy; delete r.assets; delete r.mealieId;
    return json({ recipe: { ...r, image: r.image ? `/api/public/share/${token}/image` : null }, units, foods, orgs }, { cache: 'private, max-age=60' });
  },
  'GET /api/public/share/:token/image': async (req, env, ctx, { token }) => {
    const row = await shareRow(env, token);
    if (!row || !row.image) return error(404, 'not_found', 'No picture');
    const obj = await env.FILES.get(row.image);
    if (!obj) return error(404, 'not_found', 'No picture');
    return new Response(obj.body, { headers: { 'content-type': obj.httpMetadata.contentType || 'image/jpeg', 'cache-control': 'private, max-age=3600', 'x-content-type-options': 'nosniff' } });
  },
}, { prefix: '/api/public/' });

export { need };
