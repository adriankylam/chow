import { test } from 'node:test';
import assert from 'node:assert/strict';
import { moved, siteOrigin, ORIGIN } from '../src/origin.js';

// Chow became Satchel on 18 Dec 2026: page visits on the old address move, API calls stay.
test('old address: pages redirect to Satchel, API calls are left alone', () => {
  const page = moved(new Request('https://chow.adrianlam.com/share/trip/?x=1'), new URL('https://chow.adrianlam.com/share/trip/?x=1'));
  assert.equal(page.status, 301);
  assert.equal(page.headers.get('location'), `${ORIGIN}/share/trip/?x=1`);
  assert.equal(moved(new Request('https://chow.adrianlam.com/api/app/v1/me'), new URL('https://chow.adrianlam.com/api/app/v1/me')), null);
  assert.equal(moved(new Request('https://chow.adrianlam.com/', { method: 'POST' }), new URL('https://chow.adrianlam.com/')), null);
  assert.equal(moved(new Request('https://satchel.adrianlam.com/'), new URL('https://satchel.adrianlam.com/')), null);
  assert.equal(siteOrigin(new URL('https://chow.adrianlam.com/api/v1/x')), 'https://satchel.adrianlam.com');
  assert.equal(siteOrigin(new URL('http://localhost:8787/api/v1/x')), 'http://localhost:8787');
});
