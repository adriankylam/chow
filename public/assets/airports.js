// Airports for the flight log: about 8,000 airports with an IATA code, from mwgg/Airports
// (MIT License), in airports.v1.json as [icao, iata, name, city, country, lat, lng, tz].
// Loaded only when the Flights page needs it. Pure functions (no DOM) so tests can use them.

export const AIRPORTS_URL = '/assets/airports.v1.json';

export function indexAirports(data) {
  const list = (data.airports || []).map(([icao, iata, name, city, country, lat, lng, tz]) => ({ icao, iata, name, city, country, lat, lng, tz }));
  const byCode = new Map();
  for (const a of list) {
    if (a.iata && !byCode.has(a.iata)) byCode.set(a.iata, a);
    if (a.icao && !byCode.has(a.icao)) byCode.set(a.icao, a);
  }
  return { list, byCode, continents: data.continents || {} };
}

let loaded = null;
export function loadAirports() {
  if (!loaded) loaded = fetch(AIRPORTS_URL).then((r) => { if (!r.ok) throw new Error('The airport list didn\'t load'); return r.json(); }).then(indexAirports).catch((e) => { loaded = null; throw e; });
  return loaded;
}

// "MEL", "YMML", "melbourne", "heathrow" -> best matches first.
export function searchAirports(idx, q, n = 8) {
  const s = String(q || '').trim().toLowerCase();
  if (!s) return [];
  const up = s.toUpperCase();
  const exact = idx.byCode.get(up);
  const out = exact ? [exact] : [];
  const seen = new Set(out);
  const score = (a) => {
    const name = a.name.toLowerCase(); const city = (a.city || '').toLowerCase();
    if (city === s) return 0;
    if (city.startsWith(s)) return 1;
    if (name.startsWith(s)) return 2;
    if (city.includes(s) || name.includes(s)) return 3;
    return 9;
  };
  const hits = [];
  for (const a of idx.list) {
    if (seen.has(a)) continue;
    const sc = score(a);
    if (sc < 9) hits.push([sc, /international/i.test(a.name) ? 0 : 1, a]);
  }
  hits.sort((x, y) => x[0] - y[0] || x[1] - y[1] || x[2].name.localeCompare(y[2].name));
  return out.concat(hits.slice(0, n - out.length).map((x) => x[2]));
}

export const airportCode = (a) => (a && (a.iata || a.icao)) || '';
export const airportLabel = (a) => (a ? `${airportCode(a)} · ${a.city && !a.name.includes(a.city) ? `${a.city}, ` : ''}${a.name}` : '');
