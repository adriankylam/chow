// Apple Wallet passes for cards, signed here with WebCrypto (no packages, no Mac needed).
//
// Setting up (Settings > Wallet, admin only), once:
//   1. Rover makes a key pair and a certificate signing request (CSR). The private key stays in
//      Rover's database (meta wallet_key) and never leaves the Worker.
//   2. Adrian uploads the CSR on developer.apple.com (Identifiers > Pass Type IDs > the ID >
//      Create Certificate) and gives Rover the pass.cer that Apple returns.
//   3. Rover checks the certificate matches its key, fetches Apple's WWDR G4 intermediate (or
//      takes an uploaded copy), checks Apple signed it, and keeps both.
// Then GET /api/v1/cards/:id/pass is a signed .pkpass. Changing a card and adding it again
// replaces the copy in Wallet (same serial number).

import { json, error } from './lib/http.js';
import { parseJSON } from './db.js';
import { body } from './util.js';
import { parseCert, signedBy, signDetached, makeCsr, newKeyPair, importKey, derFrom, pem, toB64, fromB64 } from './asn1.js';
import { zip } from './zipwrite.js';

const WWDR_URL = 'https://www.apple.com/certificateauthority/AppleWWDRCAG4.cer';
const KEYS = ['wallet_key', 'wallet_spki', 'wallet_cert', 'wallet_wwdr'];

async function getMeta(env, keys) {
  const rows = (await env.DB.prepare(`SELECT key, value FROM meta WHERE key IN (${keys.map(() => '?').join(',')})`).bind(...keys).all()).results;
  return Object.fromEntries(rows.map((r) => [r.key, r.value]));
}
const putMeta = (env, key, value) => env.DB.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').bind(key, value);

// -> { state: 'none' | 'csr' | 'ready', passTypeId, teamId, expires }
export async function walletState(env) {
  const m = await getMeta(env, KEYS);
  if (!m.wallet_key) return { state: 'none' };
  if (!m.wallet_cert || !m.wallet_wwdr) return { state: 'csr' };
  const c = parseCert(fromB64(m.wallet_cert));
  return { state: 'ready', passTypeId: c.subject[OID_UID] || null, teamId: c.subject[OID_OU] || null, expires: c.notAfter ? new Date(c.notAfter).toISOString() : null, expired: c.notAfter != null && c.notAfter < Date.now() };
}
const OID_UID = '0.9.2342.19200300.100.1.1';
const OID_OU = '2.5.4.11';

async function signer(env) {
  const m = await getMeta(env, KEYS);
  if (!m.wallet_key || !m.wallet_cert || !m.wallet_wwdr) return null;
  const cert = parseCert(fromB64(m.wallet_cert));
  return { key: await importKey(fromB64(m.wallet_key)), cert, wwdr: parseCert(fromB64(m.wallet_wwdr)), passTypeId: cert.subject[OID_UID], teamId: cert.subject[OID_OU] };
}

const sameBytes = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

// Check and keep Apple's certificate (and the intermediate). -> state or { fail }
export async function acceptCert(env, certInput, wwdrInput, fetcher = fetch) {
  const m = await getMeta(env, KEYS);
  if (!m.wallet_key) return { fail: error(409, 'no_key', 'Make the signing request first') };
  let cert;
  try { cert = parseCert(derFrom(certInput)); } catch { return { fail: error(400, 'bad_cert', 'That isn\'t a certificate file. Use the pass.cer Apple gave you.') }; }
  if (!sameBytes(cert.spki, fromB64(m.wallet_spki))) return { fail: error(400, 'wrong_key', 'That certificate was made for a different signing request. Use the request Rover made, or make a new one.') };
  if (!cert.subject[OID_UID] || !/^pass\./.test(cert.subject[OID_UID])) return { fail: error(400, 'not_pass', 'That isn\'t a Pass Type ID certificate') };
  let wwdrDer = null;
  if (wwdrInput) { try { wwdrDer = derFrom(wwdrInput); } catch { wwdrDer = null; } }
  if (!wwdrDer) {
    try {
      const res = await fetcher(WWDR_URL, { cf: { cacheTtl: 86400 } });
      if (res.ok) wwdrDer = new Uint8Array(await res.arrayBuffer());
    } catch { wwdrDer = null; }
  }
  if (!wwdrDer) return { fail: error(502, 'wwdr', `Rover couldn't download Apple's WWDR G4 certificate. Download it from ${WWDR_URL} and add it here too.`) };
  let wwdr;
  try { wwdr = parseCert(wwdrDer); } catch { return { fail: error(400, 'bad_wwdr', 'The Apple WWDR file isn\'t a certificate') }; }
  if (!(await signedBy(cert, wwdr))) return { fail: error(400, 'not_apple', 'That certificate wasn\'t signed by Apple\'s WWDR G4 certificate') };
  await env.DB.batch([putMeta(env, 'wallet_cert', toB64(cert.der)), putMeta(env, 'wallet_wwdr', toB64(wwdr.der))]);
  return { state: await walletState(env) };
}

// ---------- The pass ----------

const FORMATS = { code128: 'PKBarcodeFormatCode128', ean13: 'PKBarcodeFormatCode128', qr: 'PKBarcodeFormatQR', pdf417: 'PKBarcodeFormatPDF417', aztec: 'PKBarcodeFormatAztec' };

function rgb(hex, fallback) {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(String(hex || ''));
  if (!m) return fallback;
  return `rgb(${parseInt(m[1], 16)}, ${parseInt(m[2], 16)}, ${parseInt(m[3], 16)})`;
}

export function passJson(card, { passTypeId, teamId, origin }) {
  const code = card.code || card.number;
  const fields = (list) => list.filter((f) => f.value);
  const p = {
    formatVersion: 1,
    passTypeIdentifier: passTypeId,
    teamIdentifier: teamId,
    serialNumber: card.serial,
    organizationName: card.name,
    description: `${card.name} card`,
    foregroundColor: rgb(card.fg, 'rgb(255, 255, 255)'),
    labelColor: rgb(card.fg, 'rgb(255, 255, 255)'),
    backgroundColor: rgb(card.color, 'rgb(240, 160, 64)'),
    storeCard: {
      headerFields: [],
      primaryFields: [],
      secondaryFields: fields([{ key: 'member', label: 'Member', value: card.member }]),
      auxiliaryFields: fields([{ key: 'number', label: 'Number', value: card.number }, card.expires ? { key: 'expires', label: 'Expires', value: `${card.expires}T00:00:00Z`, dateStyle: 'PKDateStyleMedium', ignoresTimeZone: true } : {}]),
      backFields: fields([
        { key: 'notes', label: 'Notes', value: card.notes },
        { key: 'website', label: 'Website', value: card.website },
        { key: 'chow', label: 'Edit this card', value: `${origin}/#/cards/${card.id}` },
      ]),
    },
  };
  if (!card.logo) p.logoText = card.name;
  if (card.barcode && FORMATS[card.barcode] && code) {
    const b = { format: FORMATS[card.barcode], message: code, messageEncoding: 'iso-8859-1', altText: card.number || code };
    p.barcodes = [b];
    p.barcode = b; // iOS 8 and older
  }
  const locs = parseJSON(card.locations, []).filter((l) => Number.isFinite(l.lat) && Number.isFinite(l.lng)).slice(0, 10);
  if (locs.length) p.locations = locs.map((l) => ({ latitude: l.lat, longitude: l.lng, relevantText: l.name ? `${card.name} at ${l.name}` : `${card.name} is nearby` }));
  if (card.expires) p.expirationDate = `${card.expires}T23:59:59Z`;
  return p;
}

const sha1hex = async (b) => [...new Uint8Array(await crypto.subtle.digest('SHA-1', b))].map((x) => x.toString(16).padStart(2, '0')).join('');

async function bytesOf(res) { return res && res.ok ? new Uint8Array(await res.arrayBuffer()) : null; }
const isPng = (b) => b && b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47;

export async function buildPass(env, card, origin) {
  const s = await signer(env);
  if (!s) return { fail: error(409, 'wallet_not_set_up', 'Apple Wallet isn\'t set up yet. Adrian can set it up in Settings > Wallet.') };
  const enc = new TextEncoder();
  const files = [{ name: 'pass.json', data: enc.encode(JSON.stringify(passJson(card, { passTypeId: s.passTypeId, teamId: s.teamId, origin }))) }];
  const logo = card.logo ? await env.FILES.get(card.logo).then((o) => (o ? o.arrayBuffer() : null)).then((b) => (b ? new Uint8Array(b) : null)) : null;
  const appIcon = await bytesOf(await env.ASSETS.fetch(new Request(`${origin}/icons/icon-192.v3.png`)).catch(() => null));
  const icon = isPng(logo) ? logo : isPng(appIcon) ? appIcon : null;
  if (icon) { files.push({ name: 'icon.png', data: icon }, { name: 'icon@2x.png', data: icon }); }
  if (isPng(logo)) files.push({ name: 'logo.png', data: logo }, { name: 'logo@2x.png', data: logo });
  const manifest = {};
  for (const f of files) manifest[f.name] = await sha1hex(f.data);
  const manifestBytes = enc.encode(JSON.stringify(manifest));
  const signature = await signDetached({ content: manifestBytes, key: s.key, cert: s.cert, chain: [s.wwdr] });
  files.push({ name: 'manifest.json', data: manifestBytes }, { name: 'signature', data: signature });
  return { bytes: zip(files) };
}

export const walletRoutes = {
  'GET /api/v1/wallet': async (req, env) => json(await walletState(env)),
  // Step 1: a new key and signing request (replaces any earlier key).
  'POST /api/v1/wallet/csr': async (req, env, ctx) => {
    if (!ctx.user.admin) return error(403, 'not_allowed', 'Only Rover\'s admin can set up Apple Wallet');
    const keys = await newKeyPair();
    const pkcs8 = new Uint8Array(await crypto.subtle.exportKey('pkcs8', keys.privateKey));
    const spki = new Uint8Array(await crypto.subtle.exportKey('spki', keys.publicKey));
    const csr = await makeCsr(keys, { email: ctx.user.email });
    await env.DB.batch([
      putMeta(env, 'wallet_key', toB64(pkcs8)), putMeta(env, 'wallet_spki', toB64(spki)),
      env.DB.prepare(`DELETE FROM meta WHERE key IN ('wallet_cert', 'wallet_wwdr')`),
    ]);
    return json({ csr: pem('CERTIFICATE REQUEST', csr), state: 'csr' });
  },
  // Step 2: Apple's certificate, as base64 (the page reads the .cer file); wwdr optional.
  'POST /api/v1/wallet/cert': async (req, env, ctx) => {
    if (!ctx.user.admin) return error(403, 'not_allowed', 'Only Rover\'s admin can set up Apple Wallet');
    const b = await body(req);
    if (!b.cert) return error(400, 'cert', 'Add the certificate file');
    const dec = (x) => (/-----BEGIN/.test(x) ? String(x) : fromB64(String(x)));
    const r = await acceptCert(env, dec(b.cert), b.wwdr ? dec(b.wwdr) : null);
    return r.fail || json(r.state);
  },
  'DELETE /api/v1/wallet': async (req, env, ctx) => {
    if (!ctx.user.admin) return error(403, 'not_allowed', 'Only Rover\'s admin can do that');
    await env.DB.prepare(`DELETE FROM meta WHERE key IN (${KEYS.map(() => '?').join(',')})`).bind(...KEYS).run();
    return json({ state: 'none' });
  },
};

