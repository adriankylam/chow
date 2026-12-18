import { test } from 'node:test';
import assert from 'node:assert/strict';
import { skuOf, placeSuggest } from '../src/travel.js';

test('autocomplete is counted as its own Google SKU', () => {
  assert.equal(skuOf('https://places.googleapis.com/v1/places:autocomplete'), 'autocomplete');
  assert.equal(skuOf('https://places.googleapis.com/v1/places/abc?languageCode=en&sessionToken=x'), 'place_details');
});

test('placeSuggest sends the session token and maps predictions', async () => {
  const real = globalThis.fetch;
  let sent;
  globalThis.fetch = async (url, init) => { sent = { url, body: JSON.parse(init.body) }; return new Response(JSON.stringify({ suggestions: [
    { placePrediction: { placeId: 'p1', structuredFormat: { mainText: { text: 'Fairfield Station' }, secondaryText: { text: 'Fairfield VIC' } } } },
    { queryPrediction: { text: { text: 'fairfield cafes' } } },
  ] }), { headers: { 'content-type': 'application/json' } }); };
  try {
    const out = await placeSuggest({ GOOGLE_MAPS_KEY: 'k' }, 'fairf', { lat: -37.78, lng: 145.02 }, 'sess12345');
    assert.equal(sent.body.sessionToken, 'sess12345');
    assert.equal(sent.body.input, 'fairf');
    assert.deepEqual(out, [{ id: 'p1', name: 'Fairfield Station', address: 'Fairfield VIC' }]);
  } finally { globalThis.fetch = real; }
});
