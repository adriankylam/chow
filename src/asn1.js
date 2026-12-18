// Just enough DER (ASN.1) to sign Apple Wallet passes with WebCrypto and no packages:
// read certificates, write a certificate signing request (PKCS #10) and a detached CMS
// signature (PKCS #7 SignedData). Everything works on Uint8Arrays.

// ---------- Writing ----------

function lengthBytes(n) {
  if (n < 0x80) return [n];
  const out = [];
  while (n > 0) { out.unshift(n & 0xff); n = Math.floor(n / 256); }
  return [0x80 | out.length, ...out];
}

export function concat(...parts) {
  const flat = parts.flat(Infinity).filter(Boolean);
  const out = new Uint8Array(flat.reduce((a, p) => a + p.length, 0));
  let at = 0;
  for (const p of flat) { out.set(p, at); at += p.length; }
  return out;
}

export function tlv(tag, ...content) {
  const body = concat(...content);
  return concat(new Uint8Array([tag, ...lengthBytes(body.length)]), body);
}

export const seq = (...c) => tlv(0x30, ...c);
export const set = (...c) => tlv(0x31, ...c);
export const nul = () => new Uint8Array([0x05, 0x00]);
export const octets = (b) => tlv(0x04, b);
export const ctx = (n, ...c) => tlv(0xa0 + n, ...c); // [n] constructed (EXPLICIT, or IMPLICIT SET/SEQUENCE)
export const utf8 = (s) => tlv(0x0c, new TextEncoder().encode(s));
export const printable = (s) => tlv(0x13, new TextEncoder().encode(s));
export const ia5 = (s) => tlv(0x16, new TextEncoder().encode(s));
export const bitString = (b) => tlv(0x03, new Uint8Array([0]), b);

export function int(n) {
  if (n instanceof Uint8Array) return tlv(0x02, n);
  const out = [];
  do { out.unshift(n & 0xff); n = Math.floor(n / 256); } while (n > 0);
  if (out[0] & 0x80) out.unshift(0);
  return tlv(0x02, new Uint8Array(out));
}

export function oid(dotted) {
  const p = dotted.split('.').map(Number);
  const out = [p[0] * 40 + p[1]];
  for (const v of p.slice(2)) {
    const b = [];
    let x = v;
    do { b.unshift(x & 0x7f); x = Math.floor(x / 128); } while (x > 0);
    for (let i = 0; i < b.length - 1; i++) b[i] |= 0x80;
    out.push(...b);
  }
  return tlv(0x06, new Uint8Array(out));
}

export function utcTime(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  const s = `${p(d.getUTCFullYear() % 100)}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}Z`;
  return tlv(0x17, new TextEncoder().encode(s));
}

// DER sorts SET OF members by their encodings.
export function setOf(items) {
  const sorted = [...items].sort((a, b) => {
    for (let i = 0; i < Math.min(a.length, b.length); i++) if (a[i] !== b[i]) return a[i] - b[i];
    return a.length - b.length;
  });
  return set(...sorted);
}

export const OID = {
  rsaEncryption: '1.2.840.113549.1.1.1',
  sha256WithRSA: '1.2.840.113549.1.1.11',
  sha256: '2.16.840.1.101.3.4.2.1',
  data: '1.2.840.113549.1.7.1',
  signedData: '1.2.840.113549.1.7.2',
  contentType: '1.2.840.113549.1.9.3',
  messageDigest: '1.2.840.113549.1.9.4',
  signingTime: '1.2.840.113549.1.9.5',
  cn: '2.5.4.3',
  c: '2.5.4.6',
  o: '2.5.4.10',
  ou: '2.5.4.11',
  uid: '0.9.2342.19200300.100.1.1',
  email: '1.2.840.113549.1.9.1',
};

const algo = (o) => seq(oid(o), nul());

// ---------- Reading ----------

// -> { tag, start, len, hdr, end, bytes (whole TLV), body }
export function read(buf, at = 0) {
  const tag = buf[at];
  let len = buf[at + 1];
  let hdr = 2;
  if (len & 0x80) {
    const n = len & 0x7f;
    len = 0;
    for (let i = 0; i < n; i++) len = len * 256 + buf[at + 2 + i];
    hdr = 2 + n;
  }
  const end = at + hdr + len;
  if (end > buf.length) throw new Error('Truncated DER');
  return { tag, start: at, len, hdr, end, bytes: buf.subarray(at, end), body: buf.subarray(at + hdr, end) };
}

export function children(node) {
  const out = [];
  let at = 0;
  while (at < node.body.length) { const c = read(node.body, at); out.push(c); at = c.end; }
  return out;
}

export function oidString(body) {
  const out = [Math.floor(body[0] / 40), body[0] % 40];
  let v = 0;
  for (let i = 1; i < body.length; i++) {
    v = v * 128 + (body[i] & 0x7f);
    if (!(body[i] & 0x80)) { out.push(v); v = 0; }
  }
  return out.join('.');
}

function nameMap(node) {
  const out = {};
  for (const rdn of children(node)) {
    for (const atv of children(rdn)) {
      const [o, v] = children(atv);
      out[oidString(o.body)] = new TextDecoder().decode(v.body);
    }
  }
  return out;
}

function time(node) {
  const s = new TextDecoder().decode(node.body);
  const m = node.tag === 0x17 ? /^(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)?Z$/.exec(s) : /^(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)?Z$/.exec(s);
  if (!m) return null;
  let y = Number(m[1]);
  if (node.tag === 0x17) y += y < 50 ? 2000 : 1900;
  return Date.UTC(y, Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6] || 0));
}

// An X.509 certificate (DER) -> the parts a signer needs.
export function parseCert(der) {
  const cert = read(der);
  if (cert.tag !== 0x30) throw new Error('Not a certificate');
  const [tbs, sigAlg, sig] = children(cert);
  let f = children(tbs);
  if (f[0].tag === 0xa0) f = f.slice(1); // version
  const [serial, , issuer, validity, subject, spki] = f;
  const [notBefore, notAfter] = children(validity);
  return {
    der: cert.bytes,
    tbs: tbs.bytes,
    sigAlg: oidString(children(sigAlg)[0].body),
    signature: sig.body.subarray(1),
    serial: serial.body,
    issuer: issuer.bytes,
    subject: nameMap(subject),
    issuerName: nameMap(issuer),
    notBefore: time(notBefore),
    notAfter: time(notAfter),
    spki: spki.bytes,
  };
}

// ---------- PEM ----------

export function toB64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
export function fromB64(b64) { return Uint8Array.from(atob(String(b64).replace(/\s+/g, '')), (c) => c.charCodeAt(0)); }

export function pem(label, der) {
  return `-----BEGIN ${label}-----\n${toB64(der).replace(/.{1,64}/g, '$&\n')}-----END ${label}-----\n`;
}

// PEM or raw DER -> DER bytes.
export function derFrom(input) {
  if (input instanceof Uint8Array && input[0] === 0x30) return input;
  const text = input instanceof Uint8Array ? new TextDecoder().decode(input) : String(input);
  const m = /-----BEGIN [^-]+-----([\s\S]+?)-----END [^-]+-----/.exec(text);
  return fromB64(m ? m[1] : text);
}

// ---------- Building ----------

const RSA = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' };

export async function newKeyPair() {
  return crypto.subtle.generateKey({ ...RSA, modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]) }, true, ['sign', 'verify']);
}
export const importKey = (pkcs8) => crypto.subtle.importKey('pkcs8', pkcs8, RSA, false, ['sign']);
const sign = async (key, data) => new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, data));

function name(parts) {
  return seq(...parts.map(([o, v]) => set(seq(oid(o), o === OID.c ? printable(v) : o === OID.email ? ia5(v) : utf8(v)))));
}

// A PKCS #10 request for Apple's "Pass Type ID certificate" page.
export async function makeCsr(keys, { cn = 'Satchel Wallet passes', email, country = 'AU' } = {}) {
  const spki = new Uint8Array(await crypto.subtle.exportKey('spki', keys.publicKey));
  const subject = name([[OID.cn, cn], email ? [OID.email, email] : null, [OID.c, country]].filter(Boolean));
  const info = seq(int(0), subject, spki, ctx(0));
  const sig = await sign(keys.privateKey, info);
  return seq(info, algo(OID.sha256WithRSA), bitString(sig));
}

// A certificate signed by `issuerKey` (tests and the demo; Apple makes the real one).
export async function makeCert({ subject, issuer, spki, issuerKey, serial = 1, days = 365 }) {
  const now = Date.now();
  const tbs = seq(ctx(0, int(2)), int(serial), algo(OID.sha256WithRSA), name(issuer), seq(utcTime(new Date(now - 60e3)), utcTime(new Date(now + days * 86400e3))), name(subject), spki);
  return seq(tbs, algo(OID.sha256WithRSA), bitString(await sign(issuerKey, tbs)));
}

// Did the issuer's certificate sign this one? (RSA SHA-256 only, which Apple uses.)
export async function signedBy(cert, issuerCert) {
  if (cert.sigAlg !== OID.sha256WithRSA) return false;
  const key = await crypto.subtle.importKey('spki', issuerCert.spki, RSA, false, ['verify']);
  return crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, cert.signature, cert.tbs);
}

// Detached CMS SignedData over `content` (the pass's manifest.json), with the signer's and
// the intermediate's certificates, as Wallet wants.
export async function signDetached({ content, key, cert, chain = [], at = new Date() }) {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', content));
  const attrs = [
    seq(oid(OID.contentType), set(oid(OID.data))),
    seq(oid(OID.signingTime), set(utcTime(at))),
    seq(oid(OID.messageDigest), set(octets(digest))),
  ];
  const signedAttrs = setOf(attrs); // signed as a SET; stored as [0] IMPLICIT
  const signature = await sign(key, signedAttrs);
  const stored = concat(new Uint8Array([0xa0]), signedAttrs.subarray(1));
  const signerInfo = seq(int(1), seq(cert.issuer, int(cert.serial)), algo(OID.sha256), stored, algo(OID.rsaEncryption), octets(signature));
  const signedData = seq(int(1), set(algo(OID.sha256)), seq(oid(OID.data)), ctx(0, cert.der, ...chain.map((c) => c.der)), set(signerInfo));
  return seq(oid(OID.signedData), ctx(0, signedData));
}
