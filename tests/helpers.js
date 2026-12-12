import { FakeD1 } from './d1.js';
import { resetSchemaCache } from '../src/db.js';
import { handle, resetSeeded } from '../src/worker.js';
import { clearCollarCache } from '../src/lib/collar.js';
import { resetHouseholdCache } from '../src/util.js';
import { fakeCollar } from './fake-collar.js';

// A stand-in R2 bucket in memory.
export function fakeR2() {
  const store = new Map();
  return {
    store,
    async put(key, buf, opts = {}) {
      const bytes = typeof buf === 'string' ? new TextEncoder().encode(buf) : new Uint8Array(buf instanceof ArrayBuffer ? buf : buf.buffer ? buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) : buf);
      store.set(key, { buf: bytes, type: opts.httpMetadata && opts.httpMetadata.contentType });
    },
    async get(key) {
      const o = store.get(key);
      return o ? { body: o.buf, httpMetadata: { contentType: o.type }, arrayBuffer: async () => o.buf.slice().buffer } : null;
    },
    async delete(keys) { for (const k of [].concat(keys)) store.delete(k); },
    // size and etag like R2 (the etag here is a simple hash of the bytes, the same for the same bytes)
    async list({ prefix = '' } = {}) {
      const etag = (b) => { let h = 2166136261; for (const x of b) h = Math.imul(h ^ x, 16777619) >>> 0; return h.toString(16); };
      return { objects: [...store.entries()].filter(([k]) => k.startsWith(prefix)).map(([key, o]) => ({ key, size: o.buf.byteLength, etag: etag(o.buf) })), truncated: false };
    },
  };
}

export function freshEnv(extra = {}) {
  resetSchemaCache();
  resetSeeded();
  resetHouseholdCache();
  clearCollarCache();
  return { DB: new FakeD1(), FILES: fakeR2(), COLLAR: fakeCollar(), ASSETS: { fetch: async () => new Response('asset') }, DEV_EMAIL: 'owner@example.com', ...extra };
}

// Calls the Worker from localhost as `as` (default: the owner).
export function client(env, as, extraHeaders = {}) {
  return async (method, path, body, headers = {}) => {
    const init = { method, headers: { 'x-chow': '1', origin: 'http://localhost', ...(as ? { 'x-dev-email': as } : {}), ...extraHeaders, ...headers } };
    if (body !== undefined) {
      if (body instanceof Uint8Array) init.body = body;
      else { init.body = JSON.stringify(body); init.headers['content-type'] = 'application/json'; }
    }
    const waits = [];
    const res = await handle(new Request('http://localhost' + path, init), env, { waitUntil: (p) => waits.push(p) });
    await Promise.all(waits);
    const text = await res.text();
    let data = null;
    try { data = JSON.parse(text); } catch { data = text; }
    return { status: res.status, data, headers: res.headers };
  };
}

// A recipe draft as the web app sends it.
export const PANCAKES = {
  name: 'Pancakes', description: 'Fluffy weekend pancakes', servings: 4, yieldText: '8 pancakes', prepMin: 10, cookMin: 20,
  ingredients: [
    { quantity: 1.5, unitText: 'cup', foodText: 'plain flour', note: 'sifted' },
    { quantity: 2, foodText: 'eggs' },
    { quantity: 300, unitText: 'millilitre', foodText: 'milk' },
    { quantity: 1, unitText: 'tablespoon', foodText: 'butter', note: 'melted' },
  ],
  steps: [{ text: 'Whisk the flour, eggs and milk.' }, { text: 'Cook on a hot pan, 2 minutes a side.' }],
  categoriesNames: ['Breakfast'], tagsNames: ['Quick', 'Kids'],
};
