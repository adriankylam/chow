import { test } from 'node:test';
import assert from 'node:assert/strict';
import { siteFor } from '../src/cards.js';

test('siteFor finds the official website and logo on Wikidata, Australian site first', async () => {
  const real = globalThis.fetch;
  globalThis.fetch = async (u) => {
    const q = new URL(u).searchParams;
    if (q.get('action') === 'wbsearchentities') return Response.json({ search: [{ id: 'Q1' }, { id: 'Q2' }] });
    return Response.json({ entities: {
      Q1: { claims: {} },
      Q2: { claims: {
        P856: [{ rank: 'normal', mainsnak: { datavalue: { value: 'https://www.bonds.com' } } }, { rank: 'normal', mainsnak: { datavalue: { value: 'https://www.bonds.com.au/' } } }],
        P154: [{ rank: 'normal', mainsnak: { datavalue: { value: 'Bonds logo.svg' } } }],
      } },
    } });
  };
  try {
    assert.deepEqual(await siteFor('Bonds'), { website: 'https://www.bonds.com.au/', logo: 'https://commons.wikimedia.org/wiki/Special:FilePath/Bonds_logo.svg?width=256' });
  } finally { globalThis.fetch = real; }
});
