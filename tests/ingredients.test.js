import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseIngredient, readAmount, fmtNum, showIngredient, minutes, readYield, mergeItems, convertTemps, BASE_UNITS } from '../public/assets/ingredients.js';

const units = BASE_UNITS.map((u, i) => ({ id: `u${i}`, name: u.name, plural: u.plural, abbrev: u.abbrev, aliases: u.aliases }));
const byName = (n) => units.find((u) => u.name === n).id;

test('amounts: fractions, unicode, ranges, words', () => {
  assert.equal(readAmount('1 1/2 cups').qty, 1.5);
  assert.equal(readAmount('1½ cups').qty, 1.5);
  assert.equal(readAmount('¾ cup').qty, 0.75);
  assert.deepEqual([readAmount('2-3 cloves').qty, readAmount('2-3 cloves').max], [2, 3]);
  assert.deepEqual([readAmount('2 to 3 eggs').qty, readAmount('2 to 3 eggs').max], [2, 3]);
  assert.equal(readAmount('a pinch of salt').qty, 1);
  assert.equal(readAmount('salt to taste').qty, null);
  assert.equal(readAmount('0,5 l').qty, 0.5);
});

test('parse lines into amount, unit, food and note', () => {
  const a = parseIngredient('1 1/2 cups plain flour, sifted', { units });
  assert.equal(a.quantity, 1.5);
  assert.equal(a.unit, byName('cup'));
  assert.equal(a.foodText, 'plain flour');
  assert.equal(a.note, 'sifted');
  const b = parseIngredient('2 tbsp olive oil (extra virgin)', { units });
  assert.equal(b.unit, byName('tablespoon'));
  assert.equal(b.foodText, 'olive oil');
  assert.equal(b.note, 'extra virgin');
  const c = parseIngredient('3 eggs', { units });
  assert.equal(c.unit, null);
  assert.equal(c.foodText, 'eggs');
  const d = parseIngredient('2 x 400 g cans chopped tomatoes', { units });
  assert.equal(d.quantity, 400);
  assert.equal(d.unit, byName('gram'));
  assert.match(d.note, /2 ×/);
  const e = parseIngredient('Salt and pepper, to taste', { units });
  assert.equal(e.quantity, null);
  assert.equal(e.foodText, 'Salt and pepper');
  const f = parseIngredient('500g beef mince', { units });
  assert.equal(f.quantity, 500);
  assert.equal(f.unit, byName('gram'));
  assert.equal(f.foodText, 'beef mince');
  const g = parseIngredient('2 large brown onions, diced', { units, foods: [{ id: 'f1', name: 'brown onion', plural: 'brown onions' }] });
  assert.equal(g.food, 'f1');
  assert.equal(g.note, 'large, diced');
});

test('fractions and display, scaled and converted', () => {
  assert.equal(fmtNum(1.5), '1 ½');
  assert.equal(fmtNum(0.333), '⅓');
  assert.equal(fmtNum(2), '2');
  assert.equal(fmtNum(0.3, { fraction: false }), '0.3');
  const lib = { units: new Map(units.map((u) => [u.id, u])), foods: new Map([['f', { id: 'f', name: 'flour' }]]) };
  const ing = { quantity: 1, unit: byName('cup'), food: 'f', note: 'sifted' };
  assert.equal(showIngredient(ing, lib).text, '1 cup flour, sifted');
  assert.equal(showIngredient(ing, lib, { scale: 2 }).text, '2 cups flour, sifted');
  const oz = { quantity: 8, unit: byName('ounce'), food: 'f' };
  assert.equal(showIngredient(oz, lib, { system: 'metric' }).text, '225 g flour');
  assert.equal(showIngredient({ original: 'A splash of love' }, lib).text, 'A splash of love');
});

test('times and yields', () => {
  assert.equal(minutes('PT1H30M'), 90);
  assert.equal(minutes('1 hour 15 minutes'), 75);
  assert.equal(minutes('45 mins'), 45);
  assert.equal(minutes('1:20'), 80);
  assert.equal(minutes('P0DT0H20M'), 20);
  assert.equal(minutes('soon'), null);
  assert.equal(readYield('Serves 4').servings, 4);
  assert.equal(readYield(['4', '4 servings']).servings, 4);
  assert.equal(readYield('12 cookies').servings, 12);
});

test('merge shopping items by food and unit', () => {
  const m = mergeItems([
    { food: 'a', unit: 'g', quantity: 100, refs: [{ recipe: 'r1' }] },
    { food: 'a', unit: 'g', quantity: 50, refs: [{ recipe: 'r2' }] },
    { food: 'a', unit: 'cup', quantity: 1 },
    { note: 'Paper towels' }, { note: 'paper towels' },
  ]);
  assert.equal(m.length, 3);
  assert.equal(m[0].quantity, 150);
  assert.equal(m[0].refs.length, 2);
});

test('oven temperatures', () => {
  assert.equal(convertTemps('Bake at 350°F for 20 minutes', 'metric'), 'Bake at 175°C for 20 minutes');
  assert.equal(convertTemps('Heat to 180C', 'imperial'), 'Heat to 355°F');
});

test('unitInfo: T is a tablespoon and t a teaspoon; a unit\'s own name wins', async () => {
  const { unitInfo } = await import('../public/assets/ingredients.js');
  assert.equal(unitInfo({ name: 'tablespoon', abbrev: 'tbsp', aliases: ['T', 'tbs'] }).key, 'tbsp');
  assert.equal(unitInfo({ name: 'teaspoon', abbrev: 'tsp', aliases: ['t'] }).key, 'tsp');
  assert.equal(unitInfo({ name: 'T' }).key, 'tbsp');
  assert.equal(unitInfo({ name: 't' }).key, 'tsp');
});

test('tidy rules: plurals and preparing words group; meaning words stay', async () => {
  const { foodGroups, orgGroups, singular, splitPrep } = await import('../public/assets/tidyrules.js');
  assert.equal(singular('tomatoes'), 'tomato');
  assert.equal(singular('red chillies'), 'red chilli');
  assert.equal(singular('hummus'), 'hummus');
  assert.deepEqual(splitPrep('finely chopped red onions'), { base: 'red onions', prep: 'finely chopped' });
  assert.deepEqual(splitPrep('freshly ground black pepper'), { base: 'freshly ground black pepper', prep: '' });
  assert.deepEqual(splitPrep('extra virgin olive oil'), { base: 'extra virgin olive oil', prep: '' });
  const g = foodGroups([{ id: 1, name: 'onion', uses: 2 }, { id: 2, name: 'onions', uses: 9 }, { id: 3, name: 'chopped onion', uses: 1 }, { id: 4, name: 'ground beef', uses: 3 }, { id: 5, name: 'beef', uses: 1 }]);
  assert.equal(g.length, 1);
  assert.equal(g[0].target.name, 'onion');
  assert.equal(g[0].plural, 'onions');
  assert.deepEqual(g[0].members.map((m) => [m.food.name, m.prep]), [['onions', ''], ['chopped onion', 'chopped']]);
  const o = orgGroups([{ id: 1, kind: 'tag', name: 'Air Fryer', uses: 3 }, { id: 2, kind: 'tag', name: 'Airfryer', uses: 1 }, { id: 3, kind: 'category', name: 'Air fryer' }]);
  assert.equal(o.length, 1);
  assert.equal(o[0].target.name, 'Air Fryer');
});
