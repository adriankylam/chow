// Small DOM and network helpers for the Satchel web app (no framework, no build step).

// Screens build children with "cond ? el : null"; let append/replaceChildren skip the nulls
// (and flatten arrays) instead of printing "null".
if (typeof Element !== 'undefined' && !Element.prototype._chow) {
  const tidy = (kids) => kids.flat(Infinity).filter((k) => k != null && k !== false);
  for (const name of ['append', 'replaceChildren', 'prepend']) {
    const orig = Element.prototype[name];
    Element.prototype[name] = function (...kids) { return orig.apply(this, tidy(kids)); };
  }
  Element.prototype._chow = true;
}

export function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
      else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
      else if (k === 'dataset') Object.assign(el.dataset, v);
      else if (k in el && k !== 'list' && k !== 'form' && typeof v !== 'string') el[k] = v;
      else el.setAttribute(k, v === true ? '' : v);
    }
  }
  add(el, kids);
  return el;
}
function add(el, kids) {
  for (const k of kids) {
    if (k == null || k === false) continue;
    if (Array.isArray(k)) add(el, k);
    else el.append(k instanceof Node ? k : document.createTextNode(String(k)));
  }
}

const ICONS = {
  globe: '<circle cx="12" cy="12" r="8.5"/><path d="M3.5 12h17M12 3.5c2.4 2.4 3.5 5.3 3.5 8.5s-1.1 6.1-3.5 8.5c-2.4-2.4-3.5-5.3-3.5-8.5s1.1-6.1 3.5-8.5z"/>',
  minus: '<path d="M5 12h14"/>',
  book: '<path d="M4 4.5A2.5 2.5 0 0 1 6.5 2H20v17H6.5A2.5 2.5 0 0 0 4 21.5z"/><path d="M4 21.5A2.5 2.5 0 0 1 6.5 19H20v3H6.5"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  search: '<circle cx="11" cy="11" r="6.5"/><path d="m16 16 4.5 4.5"/>',
  calendar: '<rect x="3.5" y="5" width="17" height="15.5" rx="2"/><path d="M3.5 10h17M8 3v4M16 3v4"/>',
  cart: '<circle cx="9" cy="20" r="1.3"/><circle cx="18" cy="20" r="1.3"/><path d="M2.5 3.5h3l2.4 11.2a1.5 1.5 0 0 0 1.5 1.2h8.4a1.5 1.5 0 0 0 1.5-1.1l1.7-6.8H6.6"/>',
  star: '<path d="m12 3.2 2.7 5.6 6.1.8-4.5 4.3 1.1 6.1L12 17.1 6.6 20l1.1-6.1-4.5-4.3 6.1-.8z"/>',
  heart: '<path d="M12 20.5s-7.5-4.4-7.5-10.1A4.3 4.3 0 0 1 12 7.6a4.3 4.3 0 0 1 7.5 2.8c0 5.7-7.5 10.1-7.5 10.1z"/>',
  clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
  users: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c.6-3.6 3.2-5.5 6.5-5.5s5.9 1.9 6.5 5.5"/><path d="M16 4.6a3.5 3.5 0 0 1 0 6.8M18 14.7c2 .7 3.2 2.4 3.5 5.3"/>',
  gear: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 0 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 0 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 0 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 0 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>',
  tag: '<path d="M20.6 13.4 13.4 20.6a2 2 0 0 1-2.8 0L3 13V3h10l7.6 7.6a2 2 0 0 1 0 2.8z"/><circle cx="7.5" cy="7.5" r="1.3"/>',
  menu: '<path d="M4 7h16M4 12h16M4 17h16"/>',
  more: '<circle cx="5" cy="12" r="1.4"/><circle cx="12" cy="12" r="1.4"/><circle cx="19" cy="12" r="1.4"/>',
  edit: '<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="m13.5 6.5 4 4"/>',
  trash: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/>',
  x: '<path d="M6 6l12 12M18 6 6 18"/>',
  check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
  chef: '<path d="M7 14.5V20h10v-5.5"/><path d="M7 14.5a4 4 0 0 1-1.2-7.8A4.5 4.5 0 0 1 12 4a4.5 4.5 0 0 1 6.2 2.7A4 4 0 0 1 17 14.5z"/><path d="M7 17h10"/>',
  share: '<circle cx="6" cy="12" r="2.5"/><circle cx="18" cy="6" r="2.5"/><circle cx="18" cy="18" r="2.5"/><path d="m8.2 10.8 7.6-3.6M8.2 13.2l7.6 3.6"/>',
  print: '<path d="M7 9V3h10v6"/><rect x="3.5" y="9" width="17" height="8" rx="2"/><path d="M7 14h10v7H7z"/>',
  link: '<path d="M10 14a4.5 4.5 0 0 0 6.4 0l3-3a4.5 4.5 0 0 0-6.4-6.4l-1 1"/><path d="M14 10a4.5 4.5 0 0 0-6.4 0l-3 3a4.5 4.5 0 0 0 6.4 6.4l1-1"/>',
  camera: '<path d="M4 7.5h3l1.5-2.5h7L17 7.5h3a1 1 0 0 1 1 1V19a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V8.5a1 1 0 0 1 1-1z"/><circle cx="12" cy="13" r="3.8"/>',
  upload: '<path d="M12 16V4M7 9l5-5 5 5"/><path d="M4 16v3a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3"/>',
  download: '<path d="M12 4v12M7 11l5 5 5-5"/><path d="M4 16v3a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3"/>',
  dice: '<rect x="3.5" y="3.5" width="17" height="17" rx="3"/><circle cx="8.5" cy="8.5" r="1.2"/><circle cx="15.5" cy="15.5" r="1.2"/><circle cx="12" cy="12" r="1.2"/>',
  left: '<path d="m15 5-7 7 7 7"/>',
  right: '<path d="m9 5 7 7-7 7"/>',
  timer: '<circle cx="12" cy="13.5" r="7.5"/><path d="M12 9.5v4l2.5 1.5M9.5 2.5h5"/>',
  fridge: '<rect x="5" y="2.5" width="14" height="19" rx="2"/><path d="M5 10h14M8.5 6v1.5M8.5 13v3"/>',
  copy: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V5a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h3"/>',
  list: '<path d="M9 6h11M9 12h11M9 18h11"/><circle cx="4.5" cy="6" r="1"/><circle cx="4.5" cy="12" r="1"/><circle cx="4.5" cy="18" r="1"/>',
  grid: '<rect x="3.5" y="3.5" width="7" height="7" rx="1.5"/><rect x="13.5" y="3.5" width="7" height="7" rx="1.5"/><rect x="3.5" y="13.5" width="7" height="7" rx="1.5"/><rect x="13.5" y="13.5" width="7" height="7" rx="1.5"/>',
  history: '<path d="M3.5 12a8.5 8.5 0 1 0 2.5-6"/><path d="M3 4v4h4M12 8v4l3 2"/>',
  task: '<rect x="4" y="4" width="16" height="16" rx="3"/><path d="m8 12 3 3 5-6"/>',
  plane: '<path d="M21 15.5 13.5 11V5.5a1.5 1.5 0 0 0-3 0V11L3 15.5v2l7.5-2.5v4L8 20.5V22l4-1 4 1v-1.5L13.5 19v-4l7.5 2.5z"/>',
  wallet: '<rect x="3" y="6" width="18" height="14" rx="2.5"/><path d="M3 10h18M7 3.5h10"/><circle cx="16.5" cy="15" r="1.2"/>',
  pin: '<path d="M12 21s-6.5-5.6-6.5-11a6.5 6.5 0 0 1 13 0c0 5.4-6.5 11-6.5 11z"/><circle cx="12" cy="10" r="2.3"/>',
  bolt: '<path d="M13 3 5 13.5h6L10 21l8-10.5h-6z"/>',
  fuel: '<path d="M5 20V5.5A1.5 1.5 0 0 1 6.5 4h6A1.5 1.5 0 0 1 14 5.5V20M3.5 20h12M5 10h9"/><path d="M14 8.5h1.5a1.5 1.5 0 0 1 1.5 1.5v6a1.5 1.5 0 0 0 3 0V8l-2.5-2.5"/>',
  parking: '<rect x="4" y="4" width="16" height="16" rx="3"/><path d="M10 16.5v-9h3a2.8 2.8 0 0 1 0 5.6h-3"/>',
  toilet: '<circle cx="8" cy="5" r="1.6"/><circle cx="16" cy="5" r="1.6"/><path d="M6 21v-5H4.8l1.5-7h3.4l1.5 7H10v5M14.5 21V9h3v12M12 4v17"/>',
  cash: '<rect x="3" y="6.5" width="18" height="11" rx="2"/><circle cx="12" cy="12" r="2.5"/><path d="M6.5 9.5v5M17.5 9.5v5"/>',
  layers: '<path d="m12 4 9 4.5-9 4.5-9-4.5z"/><path d="m3 13 9 4.5 9-4.5"/>',
  nav: '<path d="M12 3 19 20l-7-4-7 4z"/>',
  live: '<circle cx="12" cy="12" r="2.2"/><path d="M8 8a5.6 5.6 0 0 0 0 8M16 8a5.6 5.6 0 0 1 0 8M5.2 5.2a9.6 9.6 0 0 0 0 13.6M18.8 5.2a9.6 9.6 0 0 1 0 13.6"/>',
  school: '<path d="m2.5 9 9.5-5 9.5 5-9.5 5z"/><path d="M6 11v5c2 2 10 2 12 0v-5M21.5 9v6"/>',
  bag: '<rect x="4" y="7" width="16" height="13.5" rx="2.5"/><path d="M9 7V5a3 3 0 0 1 6 0v2M4 12h16"/>',
  train: '<rect x="5.5" y="3" width="13" height="14" rx="3"/><path d="M5.5 10h13M9 21l1.5-4M15 21l-1.5-4"/><circle cx="9" cy="13.5" r=".9"/><circle cx="15" cy="13.5" r=".9"/>',
  bed: '<path d="M3 18V6M3 14h18v4M21 14v-2.5a3 3 0 0 0-3-3h-7v5.5"/><circle cx="7" cy="11" r="2"/>',
  car: '<path d="M4 16.5V12l2-5h12l2 5v4.5"/><path d="M3 12h18v4.5H3z"/><circle cx="7.5" cy="16.5" r="1.8"/><circle cx="16.5" cy="16.5" r="1.8"/>',
  note: '<path d="M5 3.5h10l4 4v13H5z"/><path d="M15 3.5v4h4M8.5 12h7M8.5 16h5"/>',
  route: '<circle cx="6" cy="18" r="2.5"/><circle cx="18" cy="6" r="2.5"/><path d="M8.5 18H16a3 3 0 0 0 0-6H8a3 3 0 0 1 0-6h7.5"/>',
  scan: '<path d="M4 8V5a1 1 0 0 1 1-1h3M16 4h3a1 1 0 0 1 1 1v3M20 16v3a1 1 0 0 1-1 1h-3M8 20H5a1 1 0 0 1-1-1v-3"/><path d="M8 8v8M11 8v8M14 8v8M17 8v8"/>',
  eye: '<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="3"/>',
  city: '<path d="M3.5 21V9.5l5-3v14.5M8.5 21V4.5h7V21M15.5 21V10h5v11M2.5 21h19"/><path d="M11 8h2M11 11.5h2M11 15h2M18 13.5h0M18 16.5h0"/>',
  beach: '<path d="M12 21c-2-5-1.5-9.5 1-13"/><path d="M4 9.5C6.5 5 13 3.5 18 6.5L4 9.5zM13 8l-2.5-4.5M13 8l6.5 1.5"/><path d="M2.5 21c2 0 2-1.2 4-1.2s2 1.2 4 1.2 2-1.2 4-1.2 2 1.2 4 1.2 2-1.2 3-1.2"/>',
  mountain: '<path d="m2.5 20 7-12 4 6.5 2.5-3.5 5.5 9z"/><path d="m7.5 11.5 2 1.5 2-1.5"/>',
  tent: '<path d="M12 4 3 20h18z"/><path d="m12 4 2.5-2M12 4 9.5 2M12 20v-6l-3.5 6M12 14l3.5 6"/>',
  snow: '<path d="M12 2.5v19M3.8 7.2l16.4 9.6M3.8 16.8l16.4-9.6"/><path d="m9.5 4 2.5 2 2.5-2M9.5 20l2.5-2 2.5 2"/>',
  briefcase: '<rect x="3" y="7" width="18" height="13" rx="2"/><path d="M8.5 7V5.5A1.5 1.5 0 0 1 10 4h4a1.5 1.5 0 0 1 1.5 1.5V7M3 12.5h18"/>',
  glass: '<path d="M7 3h10l-.5 5a4.5 4.5 0 0 1-9 0zM12 12.5V20M8.5 20.5h7"/>',
  kids: '<circle cx="8" cy="6" r="2.5"/><circle cx="16.5" cy="9" r="2"/><path d="M4 20v-3.5A4 4 0 0 1 12 16.5V20M13 20v-2.5a3.5 3.5 0 0 1 7 0V20"/>',
  dumbbell: '<path d="M6 7v10M3.5 9.5v5M18 7v10M20.5 9.5v5M6 12h12"/>',
  users2: '<circle cx="9" cy="8" r="3.2"/><path d="M3 20a6 6 0 0 1 12 0M16 4.8a3.2 3.2 0 0 1 0 6.4M18 14a6 6 0 0 1 3 6"/>',
  moon: '<path d="M20 14.5A8.5 8.5 0 1 1 9.5 4a7 7 0 0 0 10.5 10.5z"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2.5v2M12 19.5v2M4.6 4.6 6 6M18 18l1.4 1.4M2.5 12h2M19.5 12h2M4.6 19.4 6 18M18 6l1.4-1.4"/>',
};
export function icon(name, cls) {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  s.setAttribute('viewBox', '0 0 24 24');
  s.setAttribute('aria-hidden', 'true');
  if (cls) s.setAttribute('class', cls);
  s.innerHTML = ICONS[name] || '';
  return s;
}

// ---------- Network ----------

export class ApiError extends Error {
  constructor(status, code, message, data) { super(message); this.status = status; this.code = code; this.data = data; }
}

let onSignin = null;
export function whenSignedOut(fn) { onSignin = fn; }

export async function api(method, path, body, { type, raw } = {}) {
  const headers = { 'x-chow': '1' };
  const init = { method, headers, credentials: 'same-origin' };
  if (body !== undefined) {
    if (body instanceof Blob || body instanceof ArrayBuffer || body instanceof Uint8Array) { init.body = body; headers['content-type'] = type || body.type || 'application/octet-stream'; }
    else { init.body = JSON.stringify(body); headers['content-type'] = 'application/json'; }
  }
  let res;
  try { res = await fetch(path, init); } catch { throw new ApiError(0, 'offline', 'You\'re offline'); }
  if (res.type === 'opaqueredirect' || (res.redirected && !res.url.includes(location.host))) { if (onSignin) onSignin(); throw new ApiError(401, 'signin', 'Your sign-in ran out'); }
  if (raw) { if (!res.ok) throw new ApiError(res.status, 'http', `Error ${res.status}`); return res; }
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch {
    if (res.status === 200 && /<html/i.test(text)) { if (onSignin) onSignin(); throw new ApiError(401, 'signin', 'Your sign-in ran out'); }
  }
  if (!res.ok) {
    if (res.status === 401 && onSignin) onSignin();
    throw new ApiError(res.status, data && data.code, (data && data.error) || `Error ${res.status}`, data);
  }
  return data;
}

// ---------- Feedback ----------

let toastEl = null;
let toastTimer = null;
export function toast(msg, { action, onAction, ms = 3500 } = {}) {
  if (!toastEl) { toastEl = h('div', { class: 'ch-toast', role: 'status' }); document.body.append(toastEl); }
  toastEl.replaceChildren(h('span', null, msg), action ? h('button', { type: 'button', onclick: () => { toastEl.classList.remove('show'); onAction(); } }, action) : null);
  toastEl.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.remove('show'), ms);
  // A handle, for a toast that shows progress.
  const el = toastEl;
  return { set: (m) => { const sp = el.querySelector('span'); if (sp) sp.textContent = m; }, close: () => { clearTimeout(toastTimer); el.classList.remove('show'); } };
}
export function fail(err) { toast(err && err.message ? err.message : 'Something went wrong'); console.warn(err); }

// A <dialog> with content and buttons. buttons: [{ label, value, primary, danger }]
// -> Promise of the clicked value (null when closed).
export function dialog(title, content, buttons = [{ label: 'OK', value: true, primary: true }], { wide, onOpen, cls } = {}) {
  return new Promise((resolve) => {
    const d = h('dialog', { class: `ch-dialog${wide ? ' wide' : ''}${cls ? ` ${cls}` : ''}` });
    const form = h('form', { method: 'dialog' });
    const btns = buttons.map((b) => h('button', { type: b.primary ? 'submit' : 'button', class: `btn${b.primary ? ' primary' : ''}${b.danger ? ' danger' : ''}`, onclick: (e) => { if (!b.primary) { e.preventDefault(); done(b.value); } } }, b.label));
    let result = null;
    const done = (v) => { result = v; d.close(); };
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const p = buttons.find((b) => b.primary);
      if (p && p.check && !p.check(form)) return;
      done(p ? (typeof p.value === 'function' ? p.value(form) : p.value) : true);
    });
    form.append(title ? h('h2', null, title) : null, content, h('div', { class: 'ch-dialog-actions' }, btns));
    d.append(form);
    d.addEventListener('close', () => { d.remove(); resolve(result); });
    document.body.append(d);
    d.showModal();
    if (onOpen) onOpen(d);
    const first = d.querySelector('input:not([type=checkbox]), textarea, select');
    if (first) first.focus();
  });
}
export async function confirm(title, text, { ok = 'OK', danger = false } = {}) {
  return !!(await dialog(title, h('p', null, text), [{ label: 'Cancel', value: false }, { label: ok, value: true, primary: true, danger }]));
}
export async function prompt(title, { label = '', value = '', placeholder = '', ok = 'Save', multiline = false } = {}) {
  const input = multiline ? h('textarea', { rows: 6, placeholder }, value) : h('input', { value, placeholder });
  return dialog(title, h('label', { class: 'field' }, label, input), [{ label: 'Cancel', value: null }, { label: ok, primary: true, value: () => input.value.trim() }]);
}

// A pop-up menu next to an element. items: [{ label, icon, onclick, danger } | 'sep']
export function menu(anchor, items) {
  closeMenus();
  const m = h('div', { class: 'ch-pop ch-menu', role: 'menu' }, items.filter(Boolean).map((it) => (it === 'sep' ? h('div', { class: 'ch-sep' })
    : h('button', { type: 'button', class: `ch-mi${it.danger ? ' danger' : ''}`, role: 'menuitem', onclick: () => { closeMenus(); it.onclick(); } }, h('span', { class: 'ch-mi-icon' }, it.icon ? icon(it.icon) : null), h('span', { class: 'ch-mi-label' }, it.label), it.hint ? h('span', { class: 'ch-mi-hint' }, it.hint) : null))));
  document.body.append(m);
  const r = anchor.getBoundingClientRect();
  const w = m.offsetWidth;
  m.style.position = 'fixed';
  m.style.top = `${Math.min(r.bottom + 4, innerHeight - m.offsetHeight - 8)}px`;
  m.style.left = `${Math.max(8, Math.min(r.right - w, innerWidth - w - 8))}px`;
  setTimeout(() => document.addEventListener('pointerdown', outside, true), 0);
  function outside(e) { if (!m.contains(e.target)) closeMenus(); }
  m._off = () => document.removeEventListener('pointerdown', outside, true);
  const first = m.querySelector('button');
  if (first) first.focus();
  m.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeMenus();
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      const bs = [...m.querySelectorAll('button')];
      const i = bs.indexOf(document.activeElement);
      bs[(i + (e.key === 'ArrowDown' ? 1 : -1) + bs.length) % bs.length].focus();
      e.preventDefault();
    }
  });
  return m;
}
export function closeMenus() { for (const m of document.querySelectorAll('.ch-menu')) { if (m._off) m._off(); m.remove(); } }

// ---------- Formatting ----------

export const MEAL_LABELS = { breakfast: 'Breakfast', lunch: 'Lunch', dinner: 'Dinner', side: 'Side', snack: 'Snack', drink: 'Drink', dessert: 'Dessert' };
export function dayName(day, opts = { weekday: 'long', day: 'numeric', month: 'short' }) {
  return new Date(`${day}T12:00:00`).toLocaleDateString(undefined, opts);
}
export function today() { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; }
export function addDays(day, n) { const d = new Date(`${day}T12:00:00`); d.setDate(d.getDate() + n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; }
export function ago(t) {
  const s = (Date.now() - t) / 1000;
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  if (s < 86400 * 7) return `${Math.round(s / 86400)} d ago`;
  return new Date(t).toLocaleDateString();
}
export const img = (key) => (key ? `/api/v1/files/${key}` : null);

// Stars, read-only or clickable. onPick(value) with halves.
export function stars(value, onPick) {
  const wrap = h('span', { class: `ch-stars${onPick ? ' pick' : ''}`, title: value ? `${value} of 5` : 'Not rated' });
  for (let i = 1; i <= 5; i++) {
    const full = value >= i;
    const half = !full && value >= i - 0.5;
    const s = h(onPick ? 'button' : 'span', { class: `ch-star${full ? ' on' : half ? ' half' : ''}`, type: onPick ? 'button' : null, 'aria-label': onPick ? `${i} stars` : null, onclick: onPick ? () => onPick(value === i ? i - 0.5 : i) : null }, icon('star'));
    wrap.append(s);
  }
  return wrap;
}

// Shrink a picture in the browser to WebP (or JPEG) before upload.
export async function shrink(file, max = 1600, type = 'image/webp', quality = 0.85) {
  const bmp = await createImageBitmap(file).catch(() => null);
  if (!bmp) return file;
  const scale = Math.min(1, max / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas');
  c.width = Math.round(bmp.width * scale);
  c.height = Math.round(bmp.height * scale);
  c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
  const blob = await new Promise((r) => c.toBlob(r, type, quality));
  if (!blob || (type === 'image/webp' && blob.type !== 'image/webp')) return new Promise((r) => c.toBlob(r, 'image/jpeg', quality));
  return blob;
}

export function pickFile(accept, multiple = false) {
  return new Promise((resolve) => {
    const i = h('input', { type: 'file', accept, multiple, style: { display: 'none' } });
    i.addEventListener('change', () => { resolve(multiple ? [...i.files] : i.files[0] || null); i.remove(); });
    document.body.append(i);
    i.click();
  });
}

export function download(name, data, type = 'application/json') {
  const url = URL.createObjectURL(data instanceof Blob ? data : new Blob([data], { type }));
  const a = h('a', { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}
