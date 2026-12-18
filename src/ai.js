// Photo of a recipe (a cookbook page, a handwritten card, a screenshot) -> a draft recipe,
// read by Workers AI (binding AI, the account's free daily allowance). The browser shrinks the
// picture first. Kennel's cost guard can pause this ("ai" feature).

import { json, error } from './lib/http.js';
import { guardPaused, retryAfter } from './lib/guard.js';
import { readYield, minutes } from '../public/assets/ingredients.js';

export const VISION_MODEL = '@cf/meta/llama-4-scout-17b-16e-instruct';
const MAX = 4 * 1024 * 1024;

const PROMPT = `Read the recipe in this picture. Answer with JSON only, no other words, in this shape:
{"name": "", "description": "", "yield": "", "prepTime": "", "cookTime": "", "ingredients": ["one line per ingredient, as written"], "steps": ["one step per item"], "notes": ""}
Copy the words exactly as they appear. Keep amounts and units as written. Leave a field empty if the picture doesn't show it.`;

function b64(bytes) {
  const u = new Uint8Array(bytes);
  let s = '';
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000));
  return btoa(s);
}

// The first {...} block in the model's answer.
export function readJson(textOut) {
  const s = String(textOut || '');
  const start = s.indexOf('{');
  const end = s.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try { return JSON.parse(s.slice(start, end + 1)); } catch { return null; }
}

export function draftFrom(x) {
  if (!x || typeof x !== 'object') return null;
  const list = (v) => (Array.isArray(v) ? v : typeof v === 'string' ? v.split('\n') : []).map((s) => String(s).trim()).filter(Boolean);
  const y = readYield(x.yield || x.servings || '');
  const prep = minutes(x.prepTime);
  const cook = minutes(x.cookTime);
  return {
    name: String(x.name || 'Recipe from a photo').slice(0, 200), description: String(x.description || '').slice(0, 2000), imageUrl: '',
    yieldText: y.text, servings: y.servings, prepMin: prep, cookMin: cook, totalMin: prep != null || cook != null ? (prep || 0) + (cook || 0) : null,
    ingredientLines: list(x.ingredients).slice(0, 200),
    steps: list(x.steps).slice(0, 100).map((t) => ({ title: '', text: t.replace(/^\d+[.)]\s*/, '') })),
    nutrition: {}, categories: [], tags: [], tools: [], sourceUrl: '',
    notes: x.notes ? [{ title: 'Notes', text: String(x.notes).slice(0, 2000) }] : [],
  };
}

export const aiRoutes = {
  'POST /api/v1/ai/photo': async (req, env) => {
    if (!env.AI) return error(503, 'not_set_up', 'Photo reading needs the AI binding on the satchel Worker');
    const paused = await guardPaused(env, 'chow:ai');
    if (paused) return error(503, 'paused', `Photo reading is paused: ${paused.reason}`, { headers: { 'retry-after': String(retryAfter(paused)) } });
    const type = String(req.headers.get('content-type') || '').split(';')[0];
    if (!/^image\/(jpeg|png|webp)$/.test(type)) return error(415, 'bad_type', 'Send a JPEG, PNG or WebP picture');
    const bytes = await req.arrayBuffer();
    if (bytes.byteLength > MAX) return error(413, 'too_big', 'That picture is too big (4 MB at most)');
    let out;
    try {
      out = await env.AI.run(VISION_MODEL, {
        messages: [{ role: 'user', content: [{ type: 'text', text: PROMPT }, { type: 'image_url', image_url: { url: `data:${type};base64,${b64(bytes)}` } }] }],
        max_tokens: 2048, temperature: 0.1,
      });
    } catch (e) {
      const msg = String(e && e.message || e);
      if (/neuron|quota|limit|429/i.test(msg)) return error(429, 'ai_limit', 'Today\'s free photo reading allowance is used up. Try again tomorrow.');
      return error(502, 'ai_failed', 'The photo reader didn\'t answer. Try again.');
    }
    const answer = typeof out === 'string' ? out : out && (out.response ?? out.result?.response);
    const draft = draftFrom(typeof answer === 'object' ? answer : readJson(answer));
    if (!draft || (!draft.ingredientLines.length && !draft.steps.length)) return error(422, 'no_recipe', 'Couldn\'t read a recipe in that picture. Try a sharper, straighter photo.');
    return json({ draft });
  },
};
