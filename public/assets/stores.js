// Common Australian loyalty, membership and library cards, so adding one fills in its
// website, colours and barcode type. Colours are close to each brand's own; the barcode type is
// the usual one and scanning the card replaces it with what the camera actually read.
// Add a line to add a store: [name, website, background, text, barcode, other names].
const W = '#ffffff';
const K = '#111111';
const LIST = [
  ['Flybuys', 'flybuys.com.au', '#0a4da2', W, 'code128', 'coles kmart officeworks target'],
  ['Everyday Rewards', 'everyday.com.au', '#ff6a00', W, 'ean13', 'woolworths big w bws'],
  ['Qantas Frequent Flyer', 'qantas.com', '#e40000', W, 'code128', 'qff qantas points'],
  ['Velocity Frequent Flyer', 'velocityfrequentflyer.com', '#c8102e', W, 'code128', 'virgin australia velocity'],
  ['RACV', 'racv.com.au', '#003a70', W, 'code128', 'racv member roadside'],
  ['IKEA Family', 'ikea.com.au', '#0058a3', '#ffdb00', 'code128', 'ikea'],
  ['Myer one', 'myer.com.au', '#111111', W, 'code128', 'myer'],
  ['David Jones', 'davidjones.com', '#111111', W, 'code128', 'dj djs'],
  ['My Dan\'s', 'danmurphys.com.au', '#00543c', W, 'code128', 'dan murphys dan murphy\'s'],
  ['Priceline Sister Club', 'priceline.com.au', '#e2007a', W, 'code128', 'priceline'],
  ['Chemist Warehouse', 'chemistwarehouse.com.au', '#e3051b', W, 'code128', 'chemist'],
  ['Bunnings PowerPass', 'bunnings.com.au', '#0d5257', W, 'code128', 'bunnings powerpass trade'],
  ['JB Hi-Fi Perks', 'jbhifi.com.au', '#fff200', K, 'code128', 'jb hifi jb hi fi'],
  ['rebel active', 'rebelsport.com.au', '#e30613', W, 'code128', 'rebel sport'],
  ['Petbarn Friends for Life', 'petbarn.com.au', '#00a3e0', W, 'code128', 'petbarn'],
  ['Petstock Rewards', 'petstock.com.au', '#ff6900', W, 'code128', 'petstock'],
  ['Mecca Beauty Loop', 'mecca.com', '#111111', W, 'code128', 'mecca'],
  ['Sephora Beauty Pass', 'sephora.com.au', '#111111', W, 'code128', 'sephora'],
  ['Costco', 'costco.com.au', '#e31837', W, 'code128', 'costco membership'],
  ['HOYTS Rewards', 'hoyts.com.au', '#d71920', W, 'code128', 'hoyts cinema'],
  ['Village Cinemas', 'villagecinemas.com.au', '#111111', W, 'code128', 'village cinema'],
  ['ALL Accor Live Limitless', 'all.accor.com', '#1e1852', W, 'code128', 'accor novotel ibis mercure'],
  ['Marriott Bonvoy', 'marriott.com', '#1c1c1c', W, 'code128', 'marriott'],
  ['Hilton Honors', 'hilton.com', '#104c97', W, 'code128', 'hilton'],
  ['IHG One Rewards', 'ihg.com', '#f0821e', W, 'code128', 'ihg holiday inn intercontinental crowne plaza'],
  ['Medicare', 'servicesaustralia.gov.au', '#007a33', W, 'none', 'medicare card'],
  ['State Library Victoria', 'slv.vic.gov.au', '#111111', W, 'code128', 'library slv'],
  ['Darebin Libraries', 'darebinlibraries.vic.gov.au', '#5b2c86', W, 'code128', 'library darebin'],
  ['Yarra Libraries', 'yarracity.vic.gov.au', '#00857c', W, 'code128', 'library yarra'],
  ['City of Melbourne Libraries', 'melbourne.vic.gov.au', '#111111', W, 'code128', 'library melbourne'],
  ['Kathmandu Summit Club', 'kathmandu.com.au', '#ed1c24', W, 'code128', 'kathmandu'],
  ['Country Road Club', 'countryroad.com.au', '#111111', W, 'code128', 'country road'],
  ['Adairs Linen Lovers', 'adairs.com.au', '#111111', W, 'code128', 'adairs'],
  ['Boost Vibe', 'boostjuice.com.au', '#e6007e', W, 'qr', 'boost juice'],
  ['Guzman y Gomez', 'guzmanygomez.com.au', '#111111', W, 'qr', 'gyg'],
  ['Gelatissimo', 'gelatissimo.com.au', '#6d2077', W, 'qr', 'gelato'],
];

export const STORES = LIST.map(([name, site, color, fg, barcode, also]) => ({ name, website: `https://${site}`, site, color, fg, barcode, words: `${name} ${also || ''} ${site}`.toLowerCase() }));

// Best matches for what's been typed, most likely first.
export function findStores(text, limit = 6) {
  const q = String(text || '').trim().toLowerCase();
  if (q.length < 2) return [];
  const score = (s) => (s.name.toLowerCase().startsWith(q) ? 0 : s.words.split(/\s+/).some((w) => w.startsWith(q)) ? 1 : s.words.includes(q) ? 2 : 9);
  return STORES.map((s) => [score(s), s]).filter(([n]) => n < 9).sort((a, b) => a[0] - b[0] || a[1].name.localeCompare(b[1].name)).slice(0, limit).map(([, s]) => s);
}
