// Cards: loyalty, membership and library cards, each with a barcode and an optional Apple
// Wallet pass. A card is either the person's own (owner = their email, only they see it) or
// the household's (owner NULL: viewers see it, cooks and up change it).

import { json, error } from './lib/http.js';
import { newId, parseJSON } from './db.js';
import { body, clean, text, num, need, pickHousehold, token, DAY_RE } from './util.js';
import { roleIn, rank } from './roles.js';
import { UA, IMAGE_TYPES, MAX_IMAGE } from './library.js';
import { okUrl } from './scrape.js';
import { buildPass } from './wallet.js';
import { siteOrigin } from './origin.js';

export const BARCODES = ['code128', 'ean13', 'qr', 'pdf417', 'aztec', 'none'];
const HEX = /^#[0-9a-f]{6}$/i;

export function outCard(c) {
  return {
    id: c.id, household: c.household, mine: !!c.owner, owner: c.owner, name: c.name, number: c.number, barcode: c.barcode, code: c.code,
    color: c.color, fg: c.fg, logo: c.logo ? `/api/v1/cards/${c.id}/image?v=${encodeURIComponent(c.logo.slice(-8))}` : null,
    website: c.website, member: c.member, pin: c.pin, notes: c.notes, expires: c.expires, locations: parseJSON(c.locations, []),
    position: c.position, walletAt: c.wallet_at, updatedAt: c.updated_at,
  };
}

function cleanLocations(v) {
  if (!Array.isArray(v)) return null;
  return v.map((l) => ({ name: clean(l && l.name, 120), address: clean(l && l.address, 200), lat: num(l && l.lat), lng: num(l && l.lng) }))
    .filter((l) => l.lat != null && l.lng != null && Math.abs(l.lat) <= 90 && Math.abs(l.lng) <= 180).slice(0, 10);
}

// The fields a person may set.
export function cleanCard(b, cur = {}) {
  const pick = (k, f) => (b[k] !== undefined ? f(b[k]) : cur[k]);
  const out = {
    name: pick('name', (v) => clean(v, 80)),
    number: pick('number', (v) => clean(v, 120)),
    barcode: pick('barcode', (v) => (BARCODES.includes(v) ? v : 'code128')),
    code: pick('code', (v) => clean(v, 500)),
    color: pick('color', (v) => (HEX.test(v) ? v.toLowerCase() : '#f0a040')),
    fg: pick('fg', (v) => (HEX.test(v) ? v.toLowerCase() : '#ffffff')),
    website: pick('website', (v) => { const s = clean(v, 200); return s && !/^https?:\/\//i.test(s) ? `https://${s}` : s; }),
    member: pick('member', (v) => clean(v, 120)),
    pin: pick('pin', (v) => clean(v, 40)),
    notes: pick('notes', (v) => text(v, 4000)),
    expires: pick('expires', (v) => (DAY_RE.test(v || '') ? v : null)),
    locations: b.locations !== undefined ? JSON.stringify(cleanLocations(b.locations) || []) : cur.locations,
  };
  for (const k of ['number', 'code', 'website', 'member', 'pin', 'notes']) if (out[k] == null) out[k] = '';
  if (out.barcode == null) out.barcode = 'code128';
  if (out.color == null) out.color = '#f0a040';
  if (out.fg == null) out.fg = '#ffffff';
  if (out.locations == null) out.locations = '[]';
  // EAN-13 only takes 12 or 13 digits; anything else is shown as Code 128.
  if (out.barcode === 'ean13' && !/^\d{12,13}$/.test(out.code || out.number)) out.barcode = 'code128';
  return out;
}

// -> { card } | { fail }. min: 'viewer' to read, 'cook' to change.
export async function cardFor(env, ctx, id, min = 'viewer') {
  const c = await env.DB.prepare('SELECT * FROM cards WHERE id = ?').bind(id).first();
  if (!c) return { fail: error(404, 'not_found', 'No such card') };
  if (c.owner) {
    if (c.owner !== ctx.user.email) return { fail: error(404, 'not_found', 'No such card') };
    if (!roleIn(ctx.user, c.household)) return { fail: error(404, 'not_found', 'No such card') };
    return { card: c };
  }
  const deny = need(ctx, c.household, min);
  return deny ? { fail: deny } : { card: c };
}

const LINK_ICON = /<link\b[^>]*>/gi;
// A site's own icons, biggest first (apple-touch-icon, then icon links, then /favicon.ico).
export function iconLinks(html, base) {
  const out = [];
  for (const tag of String(html).match(LINK_ICON) || []) {
    const rel = (/\brel\s*=\s*["']?([^"'>]+)/i.exec(tag) || [])[1] || '';
    if (!/icon/i.test(rel)) continue;
    const href = (/\bhref\s*=\s*["']?([^"'\s>]+)/i.exec(tag) || [])[1];
    if (!href) continue;
    const sizes = (/\bsizes\s*=\s*["']?(\d+)/i.exec(tag) || [])[1];
    let u;
    try { u = new URL(href.replace(/&amp;/g, '&'), base).toString(); } catch { continue; }
    const score = (/apple-touch/i.test(rel) ? 1000 : 0) + Number(sizes || (/\.svg/i.test(u) ? 64 : 16));
    out.push({ url: u, score });
  }
  try { out.push({ url: new URL('/favicon.ico', base).toString(), score: 1 }); } catch { /* bad base */ }
  return [...new Map(out.sort((a, b) => b.score - a.score).map((x) => [x.url, x])).values()].map((x) => x.url).slice(0, 6);
}

export const cardRoutes = {
  'GET /api/v1/cards': async (req, env, ctx, p, url) => {
    const household = await pickHousehold(env, ctx, url.searchParams.get('household'));
    if (!household) return error(404, 'no_household', 'No such household');
    const rows = (await env.DB.prepare('SELECT * FROM cards WHERE household = ? AND (owner IS NULL OR owner = ?) ORDER BY position, name COLLATE NOCASE LIMIT 500').bind(household, ctx.user.email).all()).results;
    return json({ household, cards: rows.map(outCard), canEdit: rank(roleIn(ctx.user, household)) >= rank('cook') });
  },
  'POST /api/v1/cards': async (req, env, ctx) => {
    const b = await body(req);
    const mine = b.mine !== false;
    const household = await pickHousehold(env, ctx, b.household, mine ? 'viewer' : 'cook');
    if (!household) return error(403, 'not_allowed', 'You need to be a cook in this household to add shared cards');
    const c = cleanCard(b);
    if (!c.name) return error(400, 'name', 'Give the card a name');
    const t = Date.now();
    const last = await env.DB.prepare('SELECT MAX(position) AS p FROM cards WHERE household = ?').bind(household).first();
    const row = { id: newId(), household, owner: mine ? ctx.user.email : null, ...c, logo: null, serial: newId(), auth: token('', 32), position: ((last && last.p) || 0) + 1, wallet_at: null, created_by: ctx.user.email, created_at: t, updated_at: t };
    await env.DB.prepare(`INSERT INTO cards (id, household, owner, name, number, barcode, code, color, fg, logo, website, member, pin, notes, expires, locations, serial, auth, position, created_by, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).bind(row.id, row.household, row.owner, row.name, row.number, row.barcode, row.code, row.color, row.fg, row.logo, row.website, row.member, row.pin, row.notes, row.expires, row.locations, row.serial, row.auth, row.position, row.created_by, t, t).run();
    return json({ card: outCard(row) }, { status: 201 });
  },
  'GET /api/v1/cards/:id': async (req, env, ctx, { id }) => {
    const { card, fail } = await cardFor(env, ctx, id);
    return fail || json({ card: outCard(card) });
  },
  'PUT /api/v1/cards/:id': async (req, env, ctx, { id }) => {
    const { card, fail } = await cardFor(env, ctx, id, 'cook');
    if (fail) return fail;
    const b = await body(req);
    const c = cleanCard(b, card);
    if (!c.name) return error(400, 'name', 'Give the card a name');
    // Moving between "mine" and "household": only the person who made it.
    let owner = card.owner;
    if (b.mine !== undefined && card.created_by === ctx.user.email) owner = b.mine ? ctx.user.email : (need(ctx, card.household, 'cook') ? card.owner : null);
    const position = num(b.position) != null ? num(b.position) : card.position;
    const t = Date.now();
    await env.DB.prepare('UPDATE cards SET owner = ?, name = ?, number = ?, barcode = ?, code = ?, color = ?, fg = ?, website = ?, member = ?, pin = ?, notes = ?, expires = ?, locations = ?, position = ?, updated_at = ? WHERE id = ?')
      .bind(owner, c.name, c.number, c.barcode, c.code, c.color, c.fg, c.website, c.member, c.pin, c.notes, c.expires, c.locations, position, t, id).run();
    return json({ card: outCard({ ...card, ...c, owner, position, updated_at: t }) });
  },
  'DELETE /api/v1/cards/:id': async (req, env, ctx, { id }) => {
    const { card, fail } = await cardFor(env, ctx, id, 'cook');
    if (fail) return fail;
    await env.DB.prepare('DELETE FROM cards WHERE id = ?').bind(id).run();
    if (card.logo) await env.FILES.delete(card.logo);
    return json({ ok: true });
  },
  // The card's logo: a PNG the page made (so Wallet can use it too).
  'PUT /api/v1/cards/:id/image': async (req, env, ctx, { id }) => {
    const { card, fail } = await cardFor(env, ctx, id, 'cook');
    if (fail) return fail;
    const type = String(req.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    if (!IMAGE_TYPES[type]) return error(415, 'bad_type', 'Send a PNG');
    const bytes = await req.arrayBuffer();
    if (bytes.byteLength > 1024 * 1024) return error(413, 'too_big', 'Logos can be up to 1 MB');
    const key = `card/${id}/${newId().slice(0, 8)}.${IMAGE_TYPES[type]}`;
    await env.FILES.put(key, bytes, { httpMetadata: { contentType: type } });
    await env.DB.prepare('UPDATE cards SET logo = ?, updated_at = ? WHERE id = ?').bind(key, Date.now(), id).run();
    if (card.logo) await env.FILES.delete(card.logo);
    return json({ card: outCard({ ...card, logo: key }) });
  },
  'DELETE /api/v1/cards/:id/image': async (req, env, ctx, { id }) => {
    const { card, fail } = await cardFor(env, ctx, id, 'cook');
    if (fail) return fail;
    if (card.logo) await env.FILES.delete(card.logo);
    await env.DB.prepare('UPDATE cards SET logo = NULL, updated_at = ? WHERE id = ?').bind(Date.now(), id).run();
    return json({ card: outCard({ ...card, logo: null }) });
  },
  'GET /api/v1/cards/:id/image': async (req, env, ctx, { id }) => {
    const { card, fail } = await cardFor(env, ctx, id);
    if (fail) return fail;
    const obj = card.logo && await env.FILES.get(card.logo);
    if (!obj) return error(404, 'not_found', 'No logo');
    return new Response(obj.body, { headers: { 'content-type': obj.httpMetadata.contentType || 'image/png', 'cache-control': 'private, max-age=31536000, immutable', 'x-content-type-options': 'nosniff' } });
  },
  // The Apple Wallet pass (.pkpass). Adding it again replaces the copy in Wallet.
  'GET /api/v1/cards/:id/pass': async (req, env, ctx, { id }, url) => {
    const { card, fail } = await cardFor(env, ctx, id);
    if (fail) return fail;
    const r = await buildPass(env, card, siteOrigin(url));
    if (r.fail) return r.fail;
    await env.DB.prepare('UPDATE cards SET wallet_at = ? WHERE id = ?').bind(Date.now(), id).run();
    const file = `${card.name.replace(/[^\w-]+/g, '-').replace(/^-|-$/g, '') || 'card'}.pkpass`;
    return new Response(r.bytes, { headers: { 'content-type': 'application/vnd.apple.pkpass', 'content-disposition': `attachment; filename="${file}"`, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' } });
  },
  // Logo ideas from a shop's website: its icons, biggest first.
  'GET /api/v1/cards-logos': async (req, env, ctx, p, url) => {
    const site = okUrl(/^https?:\/\//i.test(url.searchParams.get('site') || '') ? url.searchParams.get('site') : `https://${url.searchParams.get('site') || ''}`);
    if (!site) return error(400, 'bad_url', 'Give a website, like ikea.com.au');
    let html = '';
    let base = site.toString();
    try {
      const res = await fetch(base, { headers: { accept: 'text/html', 'user-agent': UA }, redirect: 'follow', cf: { cacheTtl: 86400 } });
      if (res.ok) { base = res.url || base; html = (await res.text()).slice(0, 300000); }
    } catch { /* the site may block Workers: still try /favicon.ico */ }
    return json({ icons: iconLinks(html, base) }, { cache: 'private, max-age=3600' });
  },
  // A picture from the web, passed through (the page's CSP only loads pictures from Rover).
  'GET /api/v1/cards-logo': async (req, env, ctx, p, url) => {
    const u = okUrl(url.searchParams.get('u'));
    if (!u) return error(400, 'bad_url', 'Not a picture address');
    try {
      const res = await fetch(u.toString(), { headers: { accept: 'image/png,image/svg+xml,image/*;q=0.8', 'user-agent': UA }, redirect: 'follow', cf: { cacheTtl: 86400 } });
      let type = String(res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
      if (type === 'image/vnd.microsoft.icon' || type === 'image/x-icon') type = 'image/x-icon';
      if (!res.ok || !(IMAGE_TYPES[type] || type === 'image/x-icon' || type === 'image/svg+xml') || Number(res.headers.get('content-length') || 0) > MAX_IMAGE) return error(422, 'no_picture', 'No picture there');
      return new Response(res.body, { headers: { 'content-type': type, 'cache-control': 'private, max-age=86400', 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'" } });
    } catch { return error(502, 'no_picture', 'Could not get that picture'); }
  },
};
