import test from 'node:test';
import assert from 'node:assert/strict';
import { countLookup } from '../src/flights.js';
import { usage, skuOf } from '../src/travel.js';

function fakeDB() {
  const meta = new Map();
  return {
    meta,
    prepare(sql) {
      let args = [];
      const st = {
        bind(...a) { args = a; return st; },
        async run() {
          if (sql.includes("'adb:quota'")) meta.set('adb:quota', args[0]);
          else if (sql.includes('INSERT INTO meta')) meta.set(args[0], String((Number(meta.get(args[0])) || 0) + args[2]));
          return {};
        },
        async first() { return meta.has('adb:quota') ? { value: meta.get('adb:quota') } : null; },
        async all() { const p = args[0].replace('%', ''); return { results: [...meta].filter(([k]) => k.startsWith(p)).map(([key, value]) => ({ key, value })) }; },
      };
      return st;
    },
  };
}

test('AeroDataBox lookups are counted, with the plan limit RapidAPI reports', async () => {
  const env = { DB: fakeDB(), AERODATABOX_KEY: 'k' };
  assert.equal(skuOf('https://aerodatabox.p.rapidapi.com/flights/number/QF1/2026-12-19'), 'aerodatabox');
  const h = new Headers({ 'x-ratelimit-requests-limit': '300', 'x-ratelimit-requests-remaining': '297' });
  await countLookup(env, 'https://aerodatabox.p.rapidapi.com/flights/number/QF1/2026-12-19', h);
  await countLookup(env, 'https://aerodatabox.p.rapidapi.com/flights/number/QF2/2026-12-19', new Headers());
  await countLookup(env, 'https://api.adsbdb.com/v0/callsign/QF1', h);
  const u = await usage(env);
  assert.equal(u.flights.used, 2);
  assert.equal(u.flights.limit, 300);
  assert.equal(u.flights.remaining, 297);
  assert.equal((await usage({ DB: fakeDB() })).flights, null);
});
