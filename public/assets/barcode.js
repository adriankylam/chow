// Barcodes drawn as SVG in the browser: Code 128, EAN-13 and QR (PDF417 and Aztec show the
// number here and a real barcode in Apple Wallet). No network, so cards work offline.

const C128 = ('212222 222122 222221 121223 121322 131222 122213 122312 132212 221213 221312 231212 112232 122132 122231 113222 '
  + '123122 123221 223211 221132 221231 213212 223112 312131 311222 321122 321221 312212 322112 322211 212123 212321 232121 '
  + '111323 131123 131321 112313 132113 132311 211313 231113 231311 112133 112331 132131 113123 113321 133121 313121 211331 '
  + '231131 213113 213311 213131 311123 311321 331121 312113 312311 332111 314111 221411 431111 111224 111422 121124 121421 '
  + '141122 141221 112214 112412 122114 122411 142112 142211 241211 221114 413111 241112 134111 111242 121142 121241 114212 '
  + '124112 124211 411212 421112 421211 212141 214121 412121 111143 111341 131141 114113 114311 411113 411311 113141 114131 '
  + '311141 411131 211412 211214 211232 2331112').split(' ');
const START_B = 104;
const START_C = 105;
const TO_B = 100;
const TO_C = 99;
const STOP = 106;

// -> widths of bars and spaces, starting with a bar (quiet zones not included).
export function encodeCode128(text) {
  const s = String(text);
  if (!s.length) throw new Error('Nothing to encode');
  for (const ch of s) if (ch.charCodeAt(0) < 32 || ch.charCodeAt(0) > 126) throw new Error('Code 128 here takes plain letters, digits and symbols');
  const codes = [];
  const digitsAhead = (i) => { let n = 0; while (i + n < s.length && s[i + n] >= '0' && s[i + n] <= '9') n++; return n; };
  const start = digitsAhead(0);
  let set = start >= 4 && start % 2 === 0 ? 'C' : 'B';
  codes.push(set === 'C' ? START_C : START_B);
  let i = 0;
  while (i < s.length) {
    if (set === 'C') {
      if (digitsAhead(i) >= 2) { codes.push(Number(s.slice(i, i + 2))); i += 2; continue; }
      codes.push(TO_B); set = 'B';
      continue;
    }
    const run = digitsAhead(i);
    if (run >= 4 && run % 2 === 0) { codes.push(TO_C); set = 'C'; continue; }
    codes.push(s.charCodeAt(i) - 32);
    i++;
  }
  let sum = codes[0];
  for (let k = 1; k < codes.length; k++) sum += codes[k] * k;
  codes.push(sum % 103, STOP);
  return codes.flatMap((c) => C128[c].split('').map(Number));
}

const L = ['0001101', '0011001', '0010011', '0111101', '0100011', '0110001', '0101111', '0111011', '0110111', '0001011'];
const R = L.map((p) => p.replace(/./g, (b) => (b === '0' ? '1' : '0')));
const G = R.map((p) => p.split('').reverse().join(''));
const PARITY = ['LLLLLL', 'LLGLGG', 'LLGGLG', 'LLGGGL', 'LGLLGG', 'LGGLLG', 'LGGGLL', 'LGLGLG', 'LGLGGL', 'LGGLGL'];

export function eanCheck(d12) {
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += Number(d12[i]) * (i % 2 ? 3 : 1);
  return String((10 - (sum % 10)) % 10);
}

// -> { digits (13), bits (95 modules, '1' = bar) }
export function encodeEan13(text) {
  const d = String(text).replace(/\s+/g, '');
  if (!/^\d{12,13}$/.test(d)) throw new Error('EAN-13 needs 12 or 13 digits');
  const digits = d.length === 12 ? d + eanCheck(d) : d;
  const par = PARITY[Number(digits[0])];
  let bits = '101';
  for (let i = 1; i <= 6; i++) bits += (par[i - 1] === 'L' ? L : G)[Number(digits[i])];
  bits += '01010';
  for (let i = 7; i <= 12; i++) bits += R[Number(digits[i])];
  bits += '101';
  return { digits, bits };
}

const NS = 'http://www.w3.org/2000/svg';
function svg(w, h, cls) {
  const s = document.createElementNS(NS, 'svg');
  s.setAttribute('viewBox', `0 0 ${w} ${h}`);
  s.setAttribute('class', cls);
  s.setAttribute('role', 'img');
  s.setAttribute('shape-rendering', 'crispEdges');
  return s;
}
function rect(s, x, y, w, h) {
  const r = document.createElementNS(NS, 'rect');
  r.setAttribute('x', x); r.setAttribute('y', y); r.setAttribute('width', w); r.setAttribute('height', h);
  s.append(r);
}

// An <svg> of the card's barcode, or null (PDF417, Aztec, none, or it can't be encoded).
export async function barcodeSvg(type, value) {
  if (!value) return null;
  try {
    if (type === 'qr') {
      const { default: qrcode } = await import('./vendor/qrcode-generator.2.0.4.js');
      const q = qrcode(0, 'M');
      q.addData(value);
      q.make();
      const n = q.getModuleCount();
      const s = svg(n + 8, n + 8, 'ch-barcode qr');
      for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (q.isDark(y, x)) rect(s, x + 4, y + 4, 1, 1);
      s.setAttribute('aria-label', 'QR code');
      return s;
    }
    if (type === 'ean13') {
      const { bits } = encodeEan13(value);
      const s = svg(95 + 18, 60, 'ch-barcode linear');
      for (let i = 0; i < bits.length; i++) if (bits[i] === '1') rect(s, i + 9, 0, 1, 60);
      s.setAttribute('aria-label', 'EAN-13 barcode');
      return s;
    }
    if (type === 'code128') {
      const widths = encodeCode128(value);
      const total = widths.reduce((a, b) => a + b, 0);
      const s = svg(total + 20, 60, 'ch-barcode linear');
      let x = 10;
      widths.forEach((w, i) => { if (i % 2 === 0) rect(s, x, 0, w, 60); x += w; });
      s.setAttribute('aria-label', 'Code 128 barcode');
      return s;
    }
  } catch { return null; }
  return null;
}
