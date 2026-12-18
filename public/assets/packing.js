// Packing lists from a template: each template item says how many (per trip, per night or
// per day, up to a limit), whether each traveller needs one or the group shares it, and when
// it's needed (activities, weather, overseas). Used by the trip page and the tests.

// [key, label, icon]
export const ACTIVITIES = [
  ['city', 'City and sightseeing', 'city'], ['beach', 'Beach and pool', 'beach'], ['hiking', 'Hiking', 'mountain'], ['camping', 'Camping', 'tent'],
  ['ski', 'Snow and skiing', 'snow'], ['business', 'Work', 'briefcase'], ['formal', 'Dinner or wedding', 'glass'], ['road', 'Road trip', 'car'],
  ['flight', 'Flying', 'plane'], ['kids', 'With kids', 'kids'], ['gym', 'Gym or running', 'dumbbell'],
];
export const WEATHER = [['hot', 'Hot'], ['cold', 'Cool'], ['freezing', 'Freezing'], ['rain', 'Rain']];
export const CATEGORIES = ['Documents', 'Clothes', 'Toiletries', 'Health', 'Tech', 'Gear', 'Kids', 'Food', 'Home', 'Other'];

// when: every word must match (activities, weather tags, "overseas", "long" = 5+ nights,
// "home" = done before leaving). who: "each" (default) or "shared".
const I = (name, category, o = {}) => ({ name, category, qty: o.qty || 1, per: o.per || 'trip', max: o.max || null, when: o.when || [], who: o.who || 'each' });

export const STARTER = [
  I('Passport', 'Documents', { when: ['overseas'] }),
  I('Driver\'s licence', 'Documents'),
  I('Travel insurance details', 'Documents', { when: ['overseas'], who: 'shared' }),
  I('Bookings and tickets', 'Documents', { who: 'shared' }),
  I('Wallet and cards', 'Documents'),
  I('Some local cash', 'Documents', { when: ['overseas'], who: 'shared' }),
  I('Underwear', 'Clothes', { per: 'night', qty: 1, max: 10 }),
  I('Socks', 'Clothes', { per: 'night', qty: 1, max: 10 }),
  I('T-shirts', 'Clothes', { per: 'night', qty: 1, max: 7 }),
  I('Pants or shorts', 'Clothes', { per: 'night', qty: 0.4, max: 4 }),
  I('Pyjamas', 'Clothes'),
  I('Comfortable shoes', 'Clothes'),
  I('Jumper', 'Clothes', { when: ['cold'] }),
  I('Warm jacket', 'Clothes', { when: ['freezing'] }),
  I('Beanie and gloves', 'Clothes', { when: ['freezing'] }),
  I('Thermals', 'Clothes', { when: ['ski'] }),
  I('Ski jacket and pants', 'Clothes', { when: ['ski'] }),
  I('Rain jacket', 'Clothes', { when: ['rain'] }),
  I('Umbrella', 'Gear', { when: ['rain'], who: 'shared' }),
  I('Hat', 'Clothes', { when: ['hot'] }),
  I('Sunglasses', 'Clothes'),
  I('Swimmers', 'Clothes', { when: ['beach'] }),
  I('Thongs', 'Clothes', { when: ['beach'] }),
  I('Beach towel', 'Gear', { when: ['beach'] }),
  I('Hiking boots', 'Clothes', { when: ['hiking'] }),
  I('Day pack', 'Gear', { when: ['hiking'] }),
  I('Water bottle', 'Gear'),
  I('Work clothes', 'Clothes', { when: ['business'], per: 'day', max: 5 }),
  I('Laptop and charger', 'Tech', { when: ['business'] }),
  I('Nice outfit', 'Clothes', { when: ['formal'] }),
  I('Dress shoes', 'Clothes', { when: ['formal'] }),
  I('Gym gear', 'Clothes', { when: ['gym'] }),
  I('Toothbrush and toothpaste', 'Toiletries'),
  I('Deodorant', 'Toiletries'),
  I('Shampoo and body wash', 'Toiletries', { who: 'shared' }),
  I('Razor', 'Toiletries'),
  I('Sunscreen', 'Toiletries', { when: ['hot'], who: 'shared' }),
  I('Insect repellent', 'Health', { when: ['hiking'], who: 'shared' }),
  I('Medicines and scripts', 'Health'),
  I('First aid kit', 'Health', { who: 'shared', when: ['long'] }),
  I('Phone charger', 'Tech'),
  I('Power bank', 'Tech'),
  I('Travel adaptor', 'Tech', { when: ['overseas'], who: 'shared' }),
  I('Headphones', 'Tech'),
  I('Eye mask and earplugs', 'Health', { when: ['flight'] }),
  I('Neck pillow', 'Gear', { when: ['flight', 'overseas'] }),
  I('Snacks for the road', 'Food', { when: ['road'], who: 'shared' }),
  I('Car phone mount', 'Tech', { when: ['road'], who: 'shared' }),
  I('Tent, sleeping bag and mat', 'Gear', { when: ['camping'] }),
  I('Head torch', 'Gear', { when: ['camping'] }),
  I('Nappies and wipes', 'Kids', { when: ['kids'], who: 'shared' }),
  I('Kids\' toys and books', 'Kids', { when: ['kids'], who: 'shared' }),
  I('Empty the fridge', 'Home', { who: 'shared', when: ['home'] }),
  I('Take the bins out', 'Home', { who: 'shared', when: ['home'] }),
  I('Pause deliveries', 'Home', { who: 'shared', when: ['home', 'long'] }),
];

export function nightsBetween(start, end) {
  if (!start || !end) return 0;
  return Math.max(0, Math.round((Date.parse(`${end}T12:00:00Z`) - Date.parse(`${start}T12:00:00Z`)) / 86400e3));
}

function wanted(item, words) {
  return item.when.every((w) => words.has(w));
}

// -> [{ name, category, qty, person }] ready for POST /trips/:id/items. Items in the "Home"
// category are shared to-dos and only come up when "home" is in `extra`.
export function packingList(template, { nights = 0, travellers = [], activities = [], weather = [], international = false, extra = ['home'] } = {}) {
  const words = new Set([...activities, ...weather, ...extra]);
  if (international) words.add('overseas');
  if (nights >= 5) words.add('long');
  const people = travellers.length ? travellers : [''];
  const out = [];
  for (const item of template) {
    if (!wanted(item, words)) continue;
    let qty = item.qty;
    if (item.per === 'night') qty = Math.ceil(item.qty * (nights + 1));
    else if (item.per === 'day') qty = Math.ceil(item.qty * Math.max(1, nights));
    else if (item.per === 'person') qty = item.qty * people.length;
    qty = Math.max(1, Math.min(item.max || 99, Math.round(qty)));
    const who = item.who === 'shared' || item.category === 'Home' ? [''] : people;
    for (const person of who) out.push({ name: item.name, category: item.category, qty, person });
  }
  return out;
}

// The current packing list -> template items (Save as template).
export function asTemplate(items) {
  const seen = new Map();
  for (const i of items) {
    const key = i.name.toLowerCase();
    if (!seen.has(key)) seen.set(key, { name: i.name, category: i.category, qty: i.qty, per: 'trip', when: [], who: i.person ? 'each' : 'shared' });
  }
  return [...seen.values()];
}
