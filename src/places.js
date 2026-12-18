// Maps: saved places in named lists (Favourites, Coffee, Hikes...) plus Home and Work.
// Only Google's place id is kept from Google; name, address and point are what was saved.
import { json, error } from './lib/http.js';
import { newId } from './db.js';
import { body, clean, text, num, need, pickHousehold } from './util.js';

const out = (r) => ({ id: r.id, household: r.household, list: r.list, placeId: r.place_id, name: r.name, address: r.address, lat: r.lat, lng: r.lng, note: r.note, updatedAt: r.updated_at });
const coord = (v, max) => { const n = num(v); return n != null && Math.abs(n) <= max ? n : null; };

function cleanPlace(b, row = {}) {
  const pick = (k, f) => (k in b ? f(b[k]) : row[k]);
  return {
    list: pick('list', (v) => clean(v, 60) || 'Favourites'),
    place_id: 'placeId' in b ? clean(b.placeId, 300) : (row.place_id || ''),
    name: pick('name', (v) => clean(v, 200)),
    address: pick('address', (v) => clean(v, 300)),
    lat: pick('lat', (v) => coord(v, 90)),
    lng: pick('lng', (v) => coord(v, 180)),
    note: pick('note', (v) => text(v, 2000)),
  };
}

async function owned(env, ctx, id, min) {
  const row = await env.DB.prepare('SELECT * FROM saved_places WHERE id = ?').bind(id).first();
  if (!row) return { fail: error(404, 'not_found', 'No such place') };
  const f = need(ctx, row.household, min);
  return f ? { fail: f } : { row };
}

export const placeRoutes = {
  'GET /api/v1/places': async (req, env, ctx, p, url) => {
    const household = await pickHousehold(env, ctx, url.searchParams.get('household'));
    if (!household) return error(404, 'no_household', 'No such household');
    const rows = (await env.DB.prepare('SELECT * FROM saved_places WHERE household = ? ORDER BY list, name LIMIT 2000').bind(household).all()).results;
    return json({ household, places: rows.map(out) });
  },
  'POST /api/v1/places': async (req, env, ctx) => {
    const b = await body(req);
    const household = await pickHousehold(env, ctx, b.household, 'cook');
    if (!household) return error(403, 'not_allowed', 'You need to be a cook in this household to save places');
    const c = cleanPlace(b);
    if (!c.name) return error(400, 'bad_request', 'Give the place a name');
    // Home, Work, Gym and School hold one place each.
    if (['_home', '_work', '_gym', '_school'].includes(c.list)) await env.DB.prepare('DELETE FROM saved_places WHERE household = ? AND list = ?').bind(household, c.list).run();
    const id = newId();
    const t = Date.now();
    await env.DB.prepare('INSERT INTO saved_places (id, household, list, place_id, name, address, lat, lng, note, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(id, household, c.list, c.place_id, c.name, c.address || '', c.lat, c.lng, c.note || '', ctx.user.email, t, t).run();
    return json({ place: out(await env.DB.prepare('SELECT * FROM saved_places WHERE id = ?').bind(id).first()) });
  },
  'PUT /api/v1/places/:id': async (req, env, ctx, { id }) => {
    const { row, fail } = await owned(env, ctx, id, 'cook');
    if (fail) return fail;
    const c = cleanPlace(await body(req), row);
    await env.DB.prepare('UPDATE saved_places SET list = ?, place_id = ?, name = ?, address = ?, lat = ?, lng = ?, note = ?, updated_at = ? WHERE id = ?')
      .bind(c.list, c.place_id, c.name || row.name, c.address || '', c.lat, c.lng, c.note || '', Date.now(), id).run();
    return json({ place: out(await env.DB.prepare('SELECT * FROM saved_places WHERE id = ?').bind(id).first()) });
  },
  'DELETE /api/v1/places/:id': async (req, env, ctx, { id }) => {
    const { fail } = await owned(env, ctx, id, 'cook');
    if (fail) return fail;
    await env.DB.prepare('DELETE FROM saved_places WHERE id = ?').bind(id).run();
    return json({ ok: true });
  },
};
