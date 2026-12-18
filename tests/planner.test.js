import { test } from 'node:test';
import assert from 'node:assert/strict';
import { freshEnv, client } from './helpers.js';
import { newKeyPair, makeCert, parseCert, derFrom, read, children, oidString, OID, toB64 } from '../src/asn1.js';
import { acceptCert, passJson } from '../src/wallet.js';
import { iconLinks, cleanCard } from '../src/cards.js';
import { tripIcs } from '../src/trips.js';
import { outRoute, summarise, staticMapUrl } from '../src/travel.js';
import { packingList, STARTER } from '../public/assets/packing.js';
import { encodeCode128, encodeEan13 } from '../public/assets/barcode.js';

// Unzip a stored zip (what src/zipwrite.js makes) into { name: bytes }.
function unzip(bytes) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const out = {};
  let at = 0;
  while (dv.getUint32(at, true) === 0x04034b50) {
    const size = dv.getUint32(at + 18, true);
    const nameLen = dv.getUint16(at + 26, true);
    const name = new TextDecoder().decode(bytes.subarray(at + 30, at + 30 + nameLen));
    out[name] = bytes.subarray(at + 30 + nameLen, at + 30 + nameLen + size);
    at += 30 + nameLen + size;
  }
  return out;
}

// A pretend Apple: a "WWDR" CA that signs the pass certificate for Chow's request.
async function fakeApple(env, api, passTypeId = 'pass.com.adrianlam.chow') {
  const csr = (await api('POST', '/api/v1/wallet/csr')).data.csr;
  assert.match(csr, /BEGIN CERTIFICATE REQUEST/);
  const req = read(derFrom(csr));
  const spki = children(children(req)[0])[2].bytes; // CertificationRequestInfo.subjectPKInfo
  const ca = await newKeyPair();
  const caSpki = new Uint8Array(await crypto.subtle.exportKey('spki', ca.publicKey));
  const caName = [[OID.cn, 'Apple Worldwide Developer Relations Certification Authority'], [OID.ou, 'G4'], [OID.o, 'Apple Inc.'], [OID.c, 'US']];
  const wwdr = await makeCert({ subject: caName, issuer: caName, spki: caSpki, issuerKey: ca.privateKey, serial: 7 });
  const cert = await makeCert({ subject: [[OID.uid, passTypeId], [OID.cn, `Pass Type ID: ${passTypeId}`], [OID.ou, 'TEAM123456'], [OID.o, 'Adrian'], [OID.c, 'AU']], issuer: caName, spki, issuerKey: ca.privateKey, serial: 123456789 });
  return { cert, wwdr };
}

test('cards: mine vs household, edit rights, EAN fallback', async () => {
  const env = freshEnv();
  const api = client(env);
  const r = await api('POST', '/api/v1/cards', { name: 'Flybuys', number: '6008 9412 3456', barcode: 'ean13', color: '#0055AA' });
  assert.equal(r.status, 201);
  assert.equal(r.data.card.barcode, 'code128'); // spaces: not 12-13 digits
  assert.equal(r.data.card.mine, true);
  const shared = (await api('POST', '/api/v1/cards', { name: 'RACV', number: '3081234567890', barcode: 'ean13', mine: false })).data.card;
  assert.equal(shared.barcode, 'ean13');
  assert.equal(shared.mine, false);
  const list = (await api('GET', '/api/v1/cards')).data.cards;
  assert.deepEqual(list.map((c) => c.name).sort(), ['Flybuys', 'RACV']);
  const put = await api('PUT', `/api/v1/cards/${shared.id}`, { notes: 'Roadside: 13 11 11', locations: [{ name: 'Ikea Richmond', lat: -37.82, lng: 145.0 }, { lat: 'x' }] });
  assert.equal(put.data.card.notes, 'Roadside: 13 11 11');
  assert.equal(put.data.card.locations.length, 1);
  assert.equal(cleanCard({ website: 'ikea.com.au' }).website, 'https://ikea.com.au');
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
  const up = await api('PUT', `/api/v1/cards/${shared.id}/image`, png, { 'content-type': 'image/png' });
  assert.equal(up.status, 200);
  assert.match(up.data.card.logo, /\/image\?v=/);
  assert.equal((await api('DELETE', `/api/v1/cards/${shared.id}`)).status, 200);
  assert.equal((await api('GET', `/api/v1/cards/${shared.id}`)).status, 404);
});

test('cards: someone else never sees my own cards', async () => {
  const env = freshEnv();
  const api = client(env);
  await api('GET', '/api/v1/me');
  await env.COLLAR.invite({ email: 'cook@example.com', scope: 'home', role: 'cook' });
  const mine = (await api('POST', '/api/v1/cards', { name: 'Qantas FF', number: '123' })).data.card;
  const other = client(env, 'cook@example.com');
  const res = await other('GET', `/api/v1/cards/${mine.id}`);
  assert.ok(res.status === 404 || res.status === 403, `got ${res.status}`);
});

test('wallet: set up with a signing request, then a signed .pkpass', async () => {
  const env = freshEnv();
  const api = client(env);
  assert.equal((await api('GET', '/api/v1/wallet')).data.state, 'none');
  const card = (await api('POST', '/api/v1/cards', { name: 'Ikea Family', number: '6275980123456789', barcode: 'qr', member: 'Adrian', expires: '2027-06-30' })).data.card;
  assert.equal((await api('GET', `/api/v1/cards/${card.id}/pass`)).data.code, 'wallet_not_set_up');

  const { cert, wwdr } = await fakeApple(env, api);
  // A certificate for some other key is refused.
  const stranger = await newKeyPair();
  const strangerSpki = new Uint8Array(await crypto.subtle.exportKey('spki', stranger.publicKey));
  const wrong = await makeCert({ subject: [[OID.uid, 'pass.x'], [OID.ou, 'T']], issuer: [[OID.cn, 'x']], spki: strangerSpki, issuerKey: stranger.privateKey });
  assert.equal((await api('POST', '/api/v1/wallet/cert', { cert: toB64(wrong), wwdr: toB64(wwdr) })).data.code, 'wrong_key');
  // No WWDR given and Apple can't be reached: ask for the file.
  const noWwdr = await acceptCert(env, cert, null, async () => { throw new Error('offline'); });
  assert.equal(noWwdr.fail.status, 502);

  const ok = await api('POST', '/api/v1/wallet/cert', { cert: toB64(cert), wwdr: toB64(wwdr) });
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
  assert.equal(ok.data.state, 'ready');
  assert.equal(ok.data.passTypeId, 'pass.com.adrianlam.chow');
  assert.equal(ok.data.teamId, 'TEAM123456');

  const res = await api('GET', `/api/v1/cards/${card.id}/pass`);
  assert.equal(res.headers.get('content-type'), 'application/vnd.apple.pkpass');
  const raw = await (await import('../src/worker.js')).handle(new Request(`http://localhost/api/v1/cards/${card.id}/pass`, { headers: { 'x-chow': '1' } }), env, { waitUntil() {} });
  const files = unzip(new Uint8Array(await raw.arrayBuffer()));
  assert.deepEqual(Object.keys(files).sort(), ['manifest.json', 'pass.json', 'signature']);
  const pass = JSON.parse(new TextDecoder().decode(files['pass.json']));
  assert.equal(pass.passTypeIdentifier, 'pass.com.adrianlam.chow');
  assert.equal(pass.teamIdentifier, 'TEAM123456');
  assert.equal(pass.barcodes[0].format, 'PKBarcodeFormatQR');
  assert.equal(pass.barcodes[0].message, '6275980123456789');
  assert.equal(pass.logoText, 'Ikea Family');
  const manifest = JSON.parse(new TextDecoder().decode(files['manifest.json']));
  const sha1 = async (b) => [...new Uint8Array(await crypto.subtle.digest('SHA-1', b))].map((x) => x.toString(16).padStart(2, '0')).join('');
  assert.equal(manifest['pass.json'], await sha1(files['pass.json']));

  // The signature: CMS SignedData, detached, both certificates, signed attributes verify
  // with the pass certificate's key, and the digest matches the manifest.
  const ci = read(files.signature);
  const [type, wrapped] = children(ci);
  assert.equal(oidString(type.body), OID.signedData);
  const sd = children(children(wrapped)[0]);
  assert.equal(children(sd[2]).length, 1, 'detached: no content');
  assert.equal(children(sd[3]).length, 2, 'signer + WWDR certificates');
  const si = children(children(sd[4])[0]);
  const attrs = si[3];
  assert.equal(attrs.tag, 0xa0);
  const signedSet = new Uint8Array(attrs.bytes); signedSet[0] = 0x31;
  const certParsed = parseCert(cert);
  const key = await crypto.subtle.importKey('spki', certParsed.spki, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
  assert.ok(await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, si[5].body, signedSet), 'signature verifies');
  const digestAttr = children(attrs).find((a) => oidString(children(a)[0].body) === OID.messageDigest);
  const digest = children(children(digestAttr)[1])[0].body;
  const want = new Uint8Array(await crypto.subtle.digest('SHA-256', files['manifest.json']));
  assert.deepEqual([...digest], [...want]);
});

test('pass.json: colours, EAN as Code 128, locations, no barcode for "none"', () => {
  const p = passJson({ id: 'c1', serial: 's1', name: 'RACV', number: '3081234567890', barcode: 'ean13', code: '', color: '#0055aa', fg: '#ffffff', member: '', notes: '', website: '', expires: null, locations: '[{"name":"Ikea","lat":-37.8,"lng":145}]', logo: null }, { passTypeId: 'pass.x', teamId: 'T', origin: 'https://chow.adrianlam.com' });
  assert.equal(p.backgroundColor, 'rgb(0, 85, 170)');
  assert.equal(p.barcodes[0].format, 'PKBarcodeFormatCode128');
  assert.equal(p.locations[0].relevantText, 'RACV at Ikea');
  assert.equal(p.storeCard.secondaryFields.length, 0);
  const none = passJson({ id: 'c', serial: 's', name: 'Library', number: '123', barcode: 'none', locations: '[]' }, { passTypeId: 'pass.x', teamId: 'T', origin: '' });
  assert.equal(none.barcodes, undefined);
});

test('logo finder reads icon links, biggest first', () => {
  const html = '<link rel="icon" href="/fav-32.png" sizes="32x32"><link rel="apple-touch-icon" href="https://cdn.x.com/touch.png" sizes="180x180"><link rel="stylesheet" href="/a.css">';
  assert.deepEqual(iconLinks(html, 'https://www.x.com/au/'), ['https://cdn.x.com/touch.png', 'https://www.x.com/fav-32.png', 'https://www.x.com/favicon.ico']);
});

test('barcodes: Code 128 and EAN-13 patterns', () => {
  const c = encodeCode128('6275980123');
  assert.ok(c.length > 0 && c.every((w) => w >= 1 && w <= 4));
  // start code + data + checksum + stop: every symbol is 11 modules, stop is 13.
  assert.equal(c.reduce((a, b) => a + b, 0) % 11, 2);
  const e = encodeEan13('400638133393');
  assert.equal(e.digits, '4006381333931'); // check digit added
  assert.equal(e.bits.length, 95);
  assert.throws(() => encodeEan13('abc'));
});

test('trips: packing list, ticks, to-buy to a shopping list, plan, files, share and calendar', async () => {
  const env = freshEnv();
  const api = client(env);
  const t = (await api('POST', '/api/v1/trips', { name: 'Tokyo', place: { name: 'Tokyo', lat: 35.68, lng: 139.69, country: 'jp', tz: 'Asia/Tokyo' }, start: '2027-04-10', end: '2027-04-03', travellers: ['Adrian', 'Leo'], activities: ['city', 'hiking'] })).data.trip;
  assert.equal(t.start, '2027-04-03'); // swapped
  assert.equal(t.place.country, 'JP');
  const items = packingList(STARTER, { nights: 7, travellers: ['Adrian', 'Leo'], activities: ['city', 'hiking'], weather: ['rain'], international: true });
  assert.ok(items.some((i) => i.name === 'Passport' && i.person === 'Adrian'));
  assert.ok(items.some((i) => i.name === 'Umbrella'));
  assert.ok(!items.some((i) => i.name === 'Swimmers'));
  const undies = items.find((i) => i.name === 'Underwear' && i.person === 'Leo');
  assert.equal(undies.qty, 8);
  const added = (await api('POST', `/api/v1/trips/${t.id}/items`, { items })).data.items;
  assert.equal(added.length, items.length);
  const plug = added.find((i) => i.name === 'Travel adaptor');
  const ops = [{ op: 'put', id: plug.id, item: { packed: true } }, { op: 'add', id: 'x1', item: { name: 'Pocket wifi', category: 'Tech', buy: true } }];
  const after = (await api('POST', `/api/v1/trips/${t.id}/batch`, { ops })).data;
  assert.equal(after.items.find((i) => i.id === plug.id).packed, true);
  assert.ok(after.items.find((i) => i.id === 'x1').buy);
  const list = (await api('POST', '/api/v1/lists', { name: 'Shops' })).data.list;
  assert.equal((await api('POST', `/api/v1/trips/${t.id}/to-list`, { list: list.id })).data.added, 1);
  assert.match((await api('GET', `/api/v1/lists/${list.id}`)).data.items[0].note, /Pocket wifi \(for Tokyo\)/);

  const flight = (await api('POST', `/api/v1/trips/${t.id}/stops`, { kind: 'flight', title: 'QF79 MEL → NRT', day: '2027-04-03', time: '09:45', endDay: '2027-04-03', endTime: '19:05', ref: 'ABC123', place: { name: 'Melbourne Airport', lat: -37.67, lng: 144.84 } })).data.stop;
  await api('POST', `/api/v1/trips/${t.id}/stops`, { kind: 'stay', title: 'Hotel Gracery', day: '2027-04-03', endDay: '2027-04-10' });
  const pdf = new TextEncoder().encode('%PDF-1.4 fake');
  const f = await api('POST', `/api/v1/trip-stops/${flight.id}/assets`, pdf, { 'content-type': 'application/pdf', 'x-file-name': 'e-ticket.pdf' });
  assert.equal(f.status, 201);
  const file = f.data.files[0];
  assert.equal((await api('GET', `/api/v1/trip-files/${t.id}/${file.id}`)).status, 200);
  const full = (await api('GET', `/api/v1/trips/${t.id}`)).data;
  assert.equal(full.stops.length, 2);
  assert.equal(full.stops[0].title, 'QF79 MEL → NRT');

  const share = (await api('POST', `/api/v1/trips/${t.id}/shares`, {})).data.token;
  const pub = await api('GET', `/api/public/trip/${share}`);
  assert.equal(pub.status, 200);
  assert.equal(pub.data.trip.household, undefined);
  assert.equal(pub.data.stops[0].files[0].key, undefined);
  assert.equal((await api('GET', `/api/public/trip/${share}/file/${file.id}`)).status, 200);
  const ics = await api('GET', `/api/public/trip/${share}/calendar.ics`);
  assert.match(ics.data, /BEGIN:VCALENDAR/);
  assert.match(ics.data, /DTSTART;TZID=Asia\/Tokyo:20270403T094500/);
  assert.match(ics.data, /Booking: ABC123/);
  await api('DELETE', `/api/v1/trips/${t.id}/shares/${share}`);
  assert.equal((await api('GET', `/api/public/trip/${share}`)).status, 404);

  // Writes from public links are refused.
  assert.equal((await api('POST', `/api/public/trip/${share}`, {})).status, 405);
  assert.equal((await api('DELETE', `/api/v1/trips/${t.id}`)).status, 200);
  assert.equal(env.FILES.store.size, 0);
});

test('calendar: all-day stays, long lines folded', () => {
  const trip = { id: 't', name: 'Trip', place: '{}', start_day: '2027-01-01', end_day: '2027-01-03', travellers: '[]', activities: '[]', settings: '{}' };
  const ics = tripIcs(trip, [{ id: 's', day: '2027-01-01', time: null, endDay: '2027-01-03', kind: 'stay', title: 'A very long hotel name '.repeat(5), place: {}, dest: {}, ref: '', notes: '' }]);
  assert.match(ics, /DTEND;VALUE=DATE:20270104/);
  assert.ok(ics.split('\r\n').every((l) => l.length <= 75));
});

test('routes: transit legs from Google\'s answer', () => {
  const r = outRoute({ duration: '1860s', distanceMeters: 9000, legs: [{ steps: [
    { travelMode: 'WALK', staticDuration: '120s', distanceMeters: 150 },
    { travelMode: 'WALK', staticDuration: '60s', distanceMeters: 80 },
    { travelMode: 'TRANSIT', staticDuration: '1140s', transitDetails: { headsign: 'Flinders Street', stopCount: 6, transitLine: { name: 'Hurstbridge', vehicle: { type: 'HEAVY_RAIL', name: { text: 'Train' } }, color: '#be1014', agencies: [{ name: 'Metro Trains' }] }, stopDetails: { departureStop: { name: 'Fairfield' }, arrivalStop: { name: 'Flinders Street' }, departureTime: '2027-01-05T08:12:00Z', arrivalTime: '2027-01-05T08:31:00Z' } } },
    { travelMode: 'WALK', staticDuration: '300s', distanceMeters: 400 },
  ] }] }, 'TRANSIT');
  assert.equal(r.minutes, 31);
  assert.equal(r.steps.length, 3);
  assert.equal(r.steps[0].minutes, 3);
  assert.equal(r.steps[1].line, 'Hurstbridge');
  assert.equal(r.leaves, '2027-01-05T08:12:00Z');
  assert.deepEqual(summarise([{ max: 30, min: 18, rain: 5, code: 61 }, { max: 24, min: 9, rain: 0, code: 1 }]).tags, ['hot', 'cold', 'rain']);
  assert.match(staticMapUrl({ GOOGLE_MAPS_KEY: 'k' }, [{ lat: 1, lng: 2 }, { lat: 3, lng: 4 }]), /markers=.*label%3A2/);
});

test('travel: places fall back to Open-Meteo without a Google key; maps need the key', async () => {
  const env = freshEnv();
  const api = client(env);
  const real = globalThis.fetch;
  globalThis.fetch = async (u) => {
    if (String(u).startsWith('https://geocoding-api.open-meteo.com/')) return new Response(JSON.stringify({ results: [{ name: 'Tokyo', admin1: 'Tokyo', country: 'Japan', country_code: 'JP', latitude: 35.6, longitude: 139.7, timezone: 'Asia/Tokyo' }] }));
    throw new Error(`unexpected fetch ${u}`);
  };
  try {
    const r = await api('GET', '/api/v1/travel/places?q=Tokyo');
    assert.equal(r.data.source, 'open-meteo');
    assert.equal(r.data.places[0].tz, 'Asia/Tokyo');
    assert.equal((await api('GET', '/api/v1/travel/route?from=1,2&to=3,4')).data.code, 'no_maps_key');
    assert.equal((await api('GET', '/api/v1/travel/ptv/departures?type=0&stop=1')).data.code, 'no_ptv_key');
  } finally { globalThis.fetch = real; }
});
