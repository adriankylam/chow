// An in-memory stand-in for Collar's CollarApp entrypoint (props { app: 'chow' }), for tests
// and the local server. Same answers as the real one ({ ok: true, ... } or { ok: false, status,
// code, error }), but only what Chow uses. The real service: github.com/adriankylam/collar.
const ROLES = ['viewer', 'cook', 'editor', 'owner', 'admin'];
const fail = (status, code, error) => ({ ok: false, status, code, error });

export function fakeCollar({ owner = 'owner@example.com' } = {}) {
  const users = new Map(); // email -> { userId, email, name, status, owner }
  const grants = []; // { userId, scope, role }
  const devices = new Map(); // token -> { id, userId, label, createdAt, usedAt }
  let n = 0;
  const pub = (u) => ({ userId: u.userId, email: u.email, name: u.name, status: u.status, owner: !!u.owner });
  const byId = (id) => [...users.values()].find((u) => u.userId === id);
  const ensure = (email, name = '') => {
    let u = users.get(email);
    if (!u) { u = { userId: `u${++n}`, email, name, status: 'invited', owner: email === owner }; users.set(email, u); }
    return u;
  };
  ensure(owner).status = 'active';
  const highest = (rs) => rs.reduce((a, b) => (ROLES.indexOf(b) > ROLES.indexOf(a) ? b : a), null);
  return {
    users, grants, devices,
    async whoami(email) {
      const u = users.get(String(email).toLowerCase());
      if (!u || u.status === 'removed') return { ok: true, user: null };
      if (u.status === 'paused') return { ok: true, user: { ...pub(u), admin: false, scopes: {} } };
      const mine = grants.filter((g) => g.userId === u.userId);
      const admin = u.owner || mine.some((g) => g.scope === '*' && g.role === 'admin');
      if (!admin && !mine.length) return { ok: true, user: null };
      if (u.status === 'invited') u.status = 'active';
      const scopes = {};
      for (const g of mine) scopes[g.scope] = highest([scopes[g.scope], g.role].filter(Boolean));
      return { ok: true, user: { ...pub(u), admin, scopes } };
    },
    async listMembers(scope = '*') {
      return { ok: true, members: grants.filter((g) => g.scope === scope).map((g) => ({ ...pub(byId(g.userId)), role: g.role, scope })).filter((m) => m.status !== 'removed') };
    },
    async invite({ email, name = '', scope = '*', role } = {}) {
      if (!ROLES.includes(role)) return fail(400, 'bad_role', 'Unknown role');
      const e = String(email).toLowerCase();
      const created = !users.has(e) || users.get(e).status === 'removed';
      const u = ensure(e, name);
      if (u.status === 'removed') u.status = 'invited';
      await this.setRole({ userId: u.userId, scope, role });
      return { ok: true, user: pub(u), created, ...(created ? { access: { ok: false, code: 'not_set_up' } } : {}) };
    },
    async setRole({ userId, scope = '*', role } = {}) {
      if (!byId(userId)) return fail(404, 'not_found', 'No such person');
      if (!ROLES.includes(role)) return fail(400, 'bad_role', 'Unknown role');
      const g = grants.find((x) => x.userId === userId && x.scope === scope);
      if (g) g.role = role; else grants.push({ userId, scope, role });
      return { ok: true, grant: { userId, scope, role } };
    },
    async removeRole({ userId, scope = '*' } = {}) {
      const i = grants.findIndex((x) => x.userId === userId && x.scope === scope);
      if (i < 0) return fail(404, 'not_found', 'No such role');
      grants.splice(i, 1);
      return { ok: true, removed: true };
    },
    async issueDeviceToken({ userId, label = '' } = {}) {
      const u = byId(userId);
      if (!u || u.status === 'paused' || u.status === 'removed') return fail(403, 'not_allowed', 'That person has no access');
      const token = `cl1_${crypto.randomUUID().replace(/-/g, '')}${crypto.randomUUID().replace(/-/g, '')}`;
      const d = { id: `d${++n}`, userId, label, createdAt: new Date().toISOString(), usedAt: null };
      devices.set(token, d);
      return { ok: true, device: { ...d, token } };
    },
    async verifyDeviceToken(token) {
      const d = devices.get(token);
      const u = d && byId(d.userId);
      if (!u || !['active', 'invited'].includes(u.status)) return { ok: true, user: null };
      d.usedAt = new Date().toISOString();
      return { ok: true, user: { ...pub(u), deviceId: d.id, label: d.label } };
    },
    async listDevices(userId) { return { ok: true, devices: [...devices.values()].filter((d) => d.userId === userId) }; },
    async revokeDevice({ id, userId } = {}) {
      for (const [t, d] of devices) if (d.id === id && (!userId || d.userId === userId)) { devices.delete(t); return { ok: true, removed: true }; }
      return fail(404, 'not_found', 'No such device');
    },
    // Test helper: pause someone (Kennel does this in real life).
    pause(email) { users.get(email).status = 'paused'; for (const [t, d] of devices) if (d.userId === users.get(email).userId) devices.delete(t); },
  };
}
