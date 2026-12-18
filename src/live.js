// Live location links (Maps): "share my arrival time" while navigating, and "share where I am"
// for a set time. The phone (or page) sends its position every 30 seconds or so; anyone with
// the link sees it on /share/live/#token without signing in. Positions are kept only on the
// link's row (the latest one, no history) and the row is removed a day after it ends.
import { json, error } from './lib/http.js';
import { body, clean, num, token } from './util.js';

const coord = (v, max) => { const n = num(v); return n != null && Math.abs(n) <= max ? n : null; };
const point = (p) => (p && coord(p.lat, 90) != null && coord(p.lng, 180) != null ? { name: clean(p.name, 120) || '', lat: coord(p.lat, 90), lng: coord(p.lng, 180) } : null);
const KINDS = ['eta', 'here'];
const MODES = ['drive', 'walk', 'transit', 'bike'];

export function outLive(r, { pub = false } = {}) {
  const now = Date.now();
  const live = !r.ended && r.expires_at > now;
  return {
    ...(pub ? {} : { token: r.token, owner: r.owner }),
    kind: r.kind, name: r.name, mode: r.mode, dest: r.dest ? JSON.parse(r.dest) : null,
    at: r.lat != null ? { lat: r.lat, lng: r.lng, accuracy: r.accuracy, heading: r.heading } : null,
    eta: r.eta, updatedAt: r.updated_at, expiresAt: r.expires_at, live, ended: !live,
  };
}

async function mine(env, ctx, tok) {
  const row = await env.DB.prepare('SELECT * FROM live_shares WHERE token = ?').bind(String(tok || '')).first();
  if (!row || row.owner !== ctx.user.email) return { fail: error(404, 'not_found', 'No such link') };
  return { row };
}

export const liveRoutes = {
  'GET /api/v1/live': async (req, env, ctx) => {
    const rows = (await env.DB.prepare('SELECT * FROM live_shares WHERE owner = ? AND ended = 0 AND expires_at > ? ORDER BY created_at DESC LIMIT 20').bind(ctx.user.email, Date.now()).all()).results;
    return json({ shares: rows.map((r) => outLive(r)) });
  },
  'POST /api/v1/live': async (req, env, ctx) => {
    const b = await body(req);
    const kind = KINDS.includes(b.kind) ? b.kind : 'here';
    const minutes = Math.min(24 * 60, Math.max(5, Math.round(num(b.minutes) || (kind === 'eta' ? 180 : 60))));
    const t = Date.now();
    const tok = token('lv', 24);
    const dest = point(b.dest);
    const name = clean(b.name, 80) || (ctx.user.name || ctx.user.email.split('@')[0]);
    // Old links of this person's: drop the ones that ended more than a day ago.
    await env.DB.prepare('DELETE FROM live_shares WHERE owner = ? AND (ended = 1 OR expires_at < ?) AND updated_at < ?').bind(ctx.user.email, t, t - 86400e3).run();
    await env.DB.prepare('INSERT INTO live_shares (token, owner, kind, name, mode, dest, lat, lng, accuracy, heading, eta, created_at, updated_at, expires_at, ended) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)')
      .bind(tok, ctx.user.email, kind, name, MODES.includes(b.mode) ? b.mode : '', dest ? JSON.stringify(dest) : null, coord(b.lat, 90), coord(b.lng, 180), num(b.accuracy), num(b.heading), clean(b.eta, 40) || null, t, t, t + minutes * 60000).run();
    const row = await env.DB.prepare('SELECT * FROM live_shares WHERE token = ?').bind(tok).first();
    return json({ share: outLive(row), url: `${new URL(req.url).origin}/share/live/#${tok}` });
  },
  'PUT /api/v1/live/:token': async (req, env, ctx, { token: tok }) => {
    const { row, fail } = await mine(env, ctx, tok);
    if (fail) return fail;
    const b = await body(req);
    const lat = coord(b.lat, 90); const lng = coord(b.lng, 180);
    const ended = b.ended ? 1 : row.ended;
    const more = num(b.addMinutes);
    const expires = more ? Math.min(row.expires_at + more * 60000, Date.now() + 24 * 3600e3) : row.expires_at;
    await env.DB.prepare('UPDATE live_shares SET lat = ?, lng = ?, accuracy = ?, heading = ?, eta = ?, updated_at = ?, expires_at = ?, ended = ? WHERE token = ?')
      .bind(lat ?? row.lat, lng ?? row.lng, num(b.accuracy) ?? row.accuracy, num(b.heading) ?? row.heading, 'eta' in b ? (clean(b.eta, 40) || null) : row.eta, Date.now(), expires, ended, row.token).run();
    return json({ share: outLive(await env.DB.prepare('SELECT * FROM live_shares WHERE token = ?').bind(row.token).first()) });
  },
  'DELETE /api/v1/live/:token': async (req, env, ctx, { token: tok }) => {
    const { row, fail } = await mine(env, ctx, tok);
    if (fail) return fail;
    await env.DB.prepare('UPDATE live_shares SET ended = 1, lat = NULL, lng = NULL, updated_at = ? WHERE token = ?').bind(Date.now(), row.token).run();
    return json({ ok: true });
  },
};

export const livePublicRoutes = {
  'GET /api/public/live/:token': async (req, env, ctx, { token: tok }) => {
    if (!/^lv[\w-]{8,64}$/.test(String(tok))) return error(404, 'not_found', 'This link has ended');
    const row = await env.DB.prepare('SELECT * FROM live_shares WHERE token = ?').bind(tok).first();
    if (!row) return error(404, 'not_found', 'This link has ended');
    const out = outLive(row, { pub: true });
    if (!out.live) { out.at = null; }
    return json({ share: out }, { cache: 'no-store' });
  },
};
