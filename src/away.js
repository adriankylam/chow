// Days a household is away on a trip (leave day up to the night before home), used to
// leave those days' meals off shopping lists. Kept in step with public/assets/away.js.
export async function awayDays(env, household, from, to) {
  const rows = (await env.DB.prepare('SELECT start_day, end_day FROM trips WHERE household = ? AND start_day IS NOT NULL AND end_day IS NOT NULL AND end_day > start_day AND start_day <= ? AND end_day > ?')
    .bind(household, to, from).all()).results;
  const days = new Set();
  for (const r of rows) {
    for (let d = r.start_day; d < r.end_day; d = next(d)) days.add(d);
  }
  return days;
}
function next(day) {
  const t = new Date(`${day}T12:00:00Z`);
  t.setUTCDate(t.getUTCDate() + 1);
  return t.toISOString().slice(0, 10);
}
