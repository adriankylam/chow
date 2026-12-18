// Flight tracks from files: GPX, KML, CSV and readsb / tar1090 trace JSON. Pure functions (no
// DOM), parsed in the browser. Points: [lat, lng, altitudeFt|null, unixSeconds|null,
// groundSpeedKt|null, onGround 1/0/null, estimated 1/0].

const M_TO_FT = 3.28084;
const num = (v) => { const n = Number(v); return v === '' || v == null || !Number.isFinite(n) ? null : n; };
const secs = (v) => { if (v == null || v === '') return null; const n = Number(v); if (Number.isFinite(n)) return n > 1e12 ? Math.round(n / 1000) : n; const t = Date.parse(String(v).trim().replace(' ', 'T') + (/[zZ]|[+-]\d{2}:?\d{2}$/.test(String(v).trim()) ? '' : 'Z')); return Number.isFinite(t) ? Math.round(t / 1000) : null; };
const ok = (lat, lng) => lat != null && lng != null && Math.abs(lat) <= 90 && Math.abs(lng) <= 180;

function attr(tag, name) { const m = new RegExp(`\\b${name}\\s*=\\s*["']([^"']*)["']`).exec(tag); return m ? m[1] : null; }
function inner(xml, name) { const m = new RegExp(`<(?:\\w+:)?${name}\\b[^>]*>([\\s\\S]*?)</(?:\\w+:)?${name}>`).exec(xml); return m ? m[1].trim() : null; }
function blocks(xml, name) { return [...xml.matchAll(new RegExp(`<(?:\\w+:)?${name}\\b[^>]*>([\\s\\S]*?)</(?:\\w+:)?${name}>`, 'g'))].map((m) => m[1]); }

export function parseGpx(xml) {
  // The longest track segment (or route) in the file.
  const segs = blocks(xml, 'trkseg').concat(blocks(xml, 'rte'));
  let best = [];
  for (const seg of segs.length ? segs : [xml]) {
    const pts = [];
    for (const m of seg.matchAll(/<(?:\w+:)?(?:trkpt|rtept)\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:\w+:)?(?:trkpt|rtept)>)/g)) {
      const lat = num(attr(m[1], 'lat')); const lng = num(attr(m[1], 'lon'));
      if (!ok(lat, lng)) continue;
      const body = m[2] || '';
      const ele = num(inner(body, 'ele'));
      const sp = num(inner(body, 'speed'));
      pts.push([lat, lng, ele == null ? null : Math.round(ele * M_TO_FT), secs(inner(body, 'time')), sp == null ? null : Math.round(sp * 1.94384), null, 0]);
    }
    if (pts.length > best.length) best = pts;
  }
  return best;
}

export function parseKml(xml) {
  // gx:Track: <when> and <gx:coord> pairs.
  const tracks = blocks(xml, 'Track');
  let best = [];
  for (const t of tracks) {
    const whens = blocks(t, 'when'); const coords = blocks(t, 'coord');
    const pts = coords.map((c, i) => { const [lng, lat, alt] = c.trim().split(/\s+/).map(Number); return ok(lat, lng) ? [lat, lng, Number.isFinite(alt) ? Math.round(alt * M_TO_FT) : null, secs(whens[i]), null, null, 0] : null; }).filter(Boolean);
    if (pts.length > best.length) best = pts;
  }
  if (best.length) return best;
  // Timestamped placemarks (one point each).
  const marks = blocks(xml, 'Placemark').map((p) => {
    const when = inner(p, 'when'); const c = inner(p, 'coordinates');
    if (!when || !c || /\s\S/.test(c.trim())) return null;
    const [lng, lat, alt] = c.trim().split(',').map(Number);
    return ok(lat, lng) ? [lat, lng, Number.isFinite(alt) ? Math.round(alt * M_TO_FT) : null, secs(when), null, null, 0] : null;
  }).filter(Boolean);
  if (marks.length >= 2) return marks.sort((a, b) => a[3] - b[3]);
  // Otherwise the longest line.
  for (const line of blocks(xml, 'LineString')) {
    const c = inner(line, 'coordinates') || '';
    const pts = c.trim().split(/\s+/).map((x) => { const [lng, lat, alt] = x.split(',').map(Number); return ok(lat, lng) ? [lat, lng, Number.isFinite(alt) ? Math.round(alt * M_TO_FT) : null, null, null, null, 0] : null; }).filter(Boolean);
    if (pts.length > best.length) best = pts;
  }
  return best;
}

export function csvRows(textIn) {
  const rows = []; let row = []; let cell = ''; let q = false;
  const s = textIn.replace(/^\uFEFF/, '');
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) { if (c === '"') { if (s[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c; continue; }
    if (c === '"') q = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && s[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((x) => x.trim() !== ''));
}
export const headerKey = (h) => String(h).trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');

const CSV_COLS = {
  lat: ['latitude', 'lat', 'position_latitude'], lng: ['longitude', 'lon', 'lng', 'position_longitude'], pos: ['position', 'coordinates'],
  alt: ['altitude', 'alt', 'altitude_ft', 'altitude_feet'], time: ['utc', 'date_utc', 'timestamp', 'time', 'date_time', 'datetime'],
  gs: ['speed', 'ground_speed', 'groundspeed', 'ground_speed_kt', 'speed_kt'],
};
export function parseTrackCsv(textIn) {
  const rows = csvRows(textIn);
  if (rows.length < 3) return [];
  const head = rows[0].map(headerKey);
  const col = (names) => head.findIndex((h) => names.includes(h));
  const c = Object.fromEntries(Object.entries(CSV_COLS).map(([k, v]) => [k, col(v)]));
  if ((c.lat < 0 || c.lng < 0) && c.pos < 0) throw new Error('The CSV needs latitude and longitude columns (or a position column)');
  return rows.slice(1).map((r) => {
    let lat; let lng;
    if (c.lat >= 0 && c.lng >= 0) { lat = num(r[c.lat]); lng = num(r[c.lng]); } else { [lat, lng] = String(r[c.pos] || '').split(/[,;\s]+/).map(num); }
    if (!ok(lat, lng)) return null;
    return [lat, lng, c.alt >= 0 ? num(r[c.alt]) : null, c.time >= 0 ? secs(r[c.time]) : null, c.gs >= 0 ? num(r[c.gs]) : null, null, 0];
  }).filter(Boolean);
}

// readsb / tar1090 trace: { timestamp, trace: [[secondsAfter, lat, lon, alt|'ground', gs, track, flags, ...]] }.
// flags bit 2: a new leg starts here; bit 1: estimated position. -> [legs]
export function parseReadsb(data) {
  const d = typeof data === 'string' ? JSON.parse(data) : data;
  if (!d || !Array.isArray(d.trace) || !Number.isFinite(d.timestamp)) throw new Error('Not a readsb trace (it needs "timestamp" and "trace")');
  const legs = []; let cur = [];
  for (const p of d.trace) {
    if (!Array.isArray(p)) continue;
    const flags = Number(p[6]) || 0;
    if (flags & 2 && cur.length) { legs.push(cur); cur = []; }
    const lat = num(p[1]); const lng = num(p[2]);
    if (!ok(lat, lng)) continue;
    const ground = p[3] === 'ground';
    cur.push([lat, lng, ground ? 0 : num(p[3]), Math.round(d.timestamp + Number(p[0])), num(p[4]), ground ? 1 : 0, flags & 1 ? 1 : 0]);
  }
  if (cur.length) legs.push(cur);
  return legs.filter((l) => l.length >= 2);
}

const km = (a, b) => { const r = Math.PI / 180; const s = Math.sin(((b[0] - a[0]) * r) / 2) ** 2 + Math.cos(a[0] * r) * Math.cos(b[0] * r) * Math.sin(((b[1] - a[1]) * r) / 2) ** 2; return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(s))); };
// The leg that starts within 75 km of from and ends within 75 km of to (only if exactly one does).
export function pickLeg(legs, from, to) {
  if (legs.length === 1) return 0;
  if (!from || !to || from.lat == null || to.lat == null) return -1;
  const hits = legs.map((l, i) => (km(l[0], [from.lat, from.lng]) < 75 && km(l[l.length - 1], [to.lat, to.lng]) < 75 ? i : -1)).filter((i) => i >= 0);
  return hits.length === 1 ? hits[0] : -1;
}

// name -> { format, legs: [points] }.
export function parseTrackFile(name, textIn) {
  const ext = String(name).toLowerCase().split('.').pop();
  if (ext === 'gpx') return { format: 'gpx', legs: [parseGpx(textIn)] };
  if (ext === 'kml') return { format: 'kml', legs: [parseKml(textIn)] };
  if (ext === 'csv') return { format: 'csv', legs: [parseTrackCsv(textIn)] };
  if (ext === 'json') return { format: 'readsb', legs: parseReadsb(textIn) };
  throw new Error('Use a .gpx, .kml, .csv or readsb .json file');
}

export function trackSummary(points) {
  return {
    points: points.length,
    altitude: points.some((p) => p[2] != null), times: points.some((p) => p[3] != null), speed: points.some((p) => p[4] != null),
    ground: points.some((p) => p[5] != null), estimated: points.some((p) => p[6]),
  };
}

// Takeoff = first change from ground to airborne; landing = the last change back. Without
// ground flags, a point is "on the ground" below 500 ft above the lowest altitude at that end,
// or below 50 kt. -> { takeoff, landing } unix seconds (or null).
export function detectTimes(points) {
  const timed = points.filter((p) => p[3] != null);
  if (timed.length < 2) return { takeoff: null, landing: null };
  const hasFlag = timed.some((p) => p[5] != null);
  const alts = timed.map((p) => p[2]).filter((a) => a != null);
  const floor = alts.length ? Math.min(...alts) : null;
  const onGround = (p) => {
    if (hasFlag && p[5] != null) return p[5] === 1;
    if (p[4] != null && p[4] < 50) return true;
    if (p[2] != null && floor != null) return p[2] - floor < 500 && (p[4] == null || p[4] < 120);
    return false;
  };
  let takeoff = null; let landing = null;
  for (let i = 1; i < timed.length; i++) if (onGround(timed[i - 1]) && !onGround(timed[i])) { takeoff = timed[i][3]; break; }
  for (let i = timed.length - 1; i > 0; i--) if (!onGround(timed[i - 1]) && onGround(timed[i])) { landing = timed[i][3]; break; }
  if (takeoff && landing && landing <= takeoff) landing = null;
  return { takeoff, landing };
}
