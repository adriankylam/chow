// Draft (schema.org shape, from a web page, photo or import) -> Satchel recipe input. Names that
// match the library become ids; the rest go as names and the server adds them.
import { lib, unitList, foodList } from './store.js';
import { parseIngredient } from './ingredients.js';

export function draftToRecipe(d) {
  const units = unitList();
  const foods = foodList();
  const byName = (kind, names) => {
    const ids = [];
    const extra = [];
    for (const n of names || []) {
      const o = [...lib.orgs.values()].find((x) => x.kind === kind && x.name.toLowerCase() === String(n).toLowerCase());
      if (o) ids.push(o.id); else extra.push(n);
    }
    return [ids, extra];
  };
  const [categories, categoriesNames] = byName('category', d.categories);
  const [tags, tagsNames] = byName('tag', d.tags);
  const [tools, toolsNames] = byName('tool', d.tools);
  return {
    name: d.name, description: d.description, servings: d.servings, yieldText: d.yieldText,
    prepMin: d.prepMin, cookMin: d.cookMin, totalMin: d.totalMin, sourceUrl: d.sourceUrl || '', imageUrl: d.imageUrl || '',
    ingredients: (d.ingredientLines || []).map((line) => ({ id: crypto.randomUUID(), ...parseIngredient(line, { units, foods }) })),
    steps: (d.steps || []).map((s) => ({ id: crypto.randomUUID(), title: s.title || '', text: s.text, ingredients: [] })),
    notes: d.notes || [], nutrition: d.nutrition || {},
    categories, tags, tools, categoriesNames, tagsNames, toolsNames,
    settings: { showNutrition: true }, extras: {},
  };
}

