// Days you're away on a trip, so the meal planner and Today can pause meals then.
// A trip's nights count (leave day up to the night before you're home): you're away for
// dinner on the day you leave and home for dinner on the day you get back.
import { api, addDays } from './ui.js';
import { state } from './app.js';

let cache = null;
export async function awayDays() {
  if (cache && cache.household === state.household && Date.now() - cache.at < 60000) return cache.days;
  const days = new Map();
  try {
    const { trips } = await api('GET', `/api/v1/trips?household=${state.household}`);
    for (const t of trips) {
      if (!t.start || !t.end || t.end <= t.start) continue;
      for (let d = t.start; d < t.end; d = addDays(d, 1)) if (!days.has(d)) days.set(d, t);
    }
  } catch { /* no trips: nothing paused */ }
  cache = { household: state.household, at: Date.now(), days };
  return days;
}
export function forgetAway() { cache = null; }
