// Cards: loyalty, membership and library cards with their barcodes, shown big for the
// checkout, and added to Apple Wallet as a signed pass. They are kept only in the iPhone app,
// in the phone's Keychain (synced to Adrian's other Apple devices by iCloud Keychain), never
// on the server and never on the website. The page reaches them through the app's "cards"
// message handler (ios/Chow/WebHost.swift); the server only signs a Wallet pass for a card
// sent to it, without keeping it.
import { h, icon, api, toast, fail, dialog, confirm, menu, pickFile } from './ui.js';
import { page, go, state } from './app.js';
import { barcodeSvg } from './barcode.js';
import { findStores as matchStores } from './stores.js';

const HOME = { lat: -37.778, lng: 145.017 }; // Fairfield, for "stores near me"
const COLOURS = ['#f0a040', '#e8573f', '#d6336c', '#7048e8', '#3b6fd8', '#1c7ed6', '#0ca678', '#2f9e44', '#e67700', '#495057', '#212529', '#ffffff'];
const BARCODES = [['code128', 'Code 128 (most cards)'], ['ean13', 'EAN-13 (13 digits)'], ['qr', 'QR code'], ['pdf417', 'PDF417 (Wallet only)'], ['aztec', 'Aztec (Wallet only)'], ['none', 'No barcode, just the number']];
const DETECTED = { code_128: 'code128', ean_13: 'ean13', qr_code: 'qr', pdf417: 'pdf417', aztec: 'aztec' };

// The app's Keychain store; missing on the website.
const store = () => window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.cards;
export const cardsHere = () => !!store();
const ask = (msg) => store().postMessage(msg);
const newCardId = () => [...crypto.getRandomValues(new Uint8Array(12))].map((b) => 'abcdefghijkmnpqrstuvwxyz23456789'[b % 32]).join('');

function onlyInApp(main) {
  main.replaceChildren(...page('Cards', h('div', { class: 'ch-page' }, h('h1', null, 'Cards'),
    h('div', { class: 'ch-empty' }, h('p', null, 'Cards are kept only in the Satchel iPhone app.'),
      h('p', { class: 'muted small' }, 'They stay in your iPhone\'s Keychain and sync to your other Apple devices through iCloud Keychain. Satchel\'s server and this website never see them.')))));
}

let walletState = null;
async function wallet() {
  if (walletState) return walletState;
  try { walletState = await api('GET', '/api/v1/wallet'); } catch { walletState = { state: 'unknown' }; }
  return walletState;
}

async function loadCards() {
  const r = await ask({ op: 'list' });
  return { cards: (r && r.cards || []).map((c) => ({ ...c, locations: Array.isArray(c.locations) ? c.locations : [] })) };
}

// Face ID (or the iPhone's passcode) before a PIN or password shows.
async function unlock(reason) {
  try { const r = await ask({ op: 'unlock', reason }); if (r && r.ok) return true; } catch { /* fall through */ }
  toast('Face ID didn\'t confirm it was you');
  return false;
}

// Pick which cards go in Apple Wallet. Ticked cards not there yet are added in one Wallet
// sheet; unticked ones are only marked here, because removing a pass is done in Wallet.
async function chooseWallet(cards) {
  const w = await wallet();
  if (w.state !== 'ready') { toast(state.me.user.admin ? 'Set up Apple Wallet in Settings first' : 'Apple Wallet isn\'t set up yet'); return false; }
  const picked = new Set(cards.filter((c) => c.walletAt).map((c) => c.id));
  const rows = cards.map((c) => h('label', { class: 'ch-choice' },
    h('input', { type: 'checkbox', checked: picked.has(c.id), onchange: (e) => { if (e.target.checked) picked.add(c.id); else picked.delete(c.id); } }),
    h('span', { class: 'ch-wallet-dot', style: { background: c.color } }), h('span', null, h('b', null, c.name), c.walletAt ? h('span', { class: 'muted small' }, ' in Wallet') : null)));
  const ok = await dialog('Cards in Apple Wallet', h('div', null, h('div', { class: 'ch-choices' }, rows),
    h('p', { class: 'muted small' }, 'Ticked cards not in Wallet yet are added together. To take one out, untick it here, then remove it in the Wallet app (open the card, tap ⋯, Remove Pass).')),
  [{ label: 'Cancel', value: null }, { label: 'Save', primary: true, value: true }]);
  if (!ok) return false;
  const add = cards.filter((c) => picked.has(c.id) && !c.walletAt);
  const out = cards.filter((c) => !picked.has(c.id) && c.walletAt);
  try {
    for (const c of out) await ask({ op: 'put', card: { ...c, walletAt: null } });
    if (add.length) {
      const r = await ask({ op: 'walletMany', ids: add.map((c) => c.id) });
      if (r && r.added) for (const c of add) await ask({ op: 'put', card: { ...c, walletAt: Date.now() } });
    }
    if (out.length) toast(`Now remove ${out.map((c) => c.name).join(', ')} in the Wallet app`);
  } catch (e) { fail(e); }
  return true;
}

const masked = (n) => (n && n.replace(/\s+/g, '').length > 6 ? `•••• ${n.replace(/\s+/g, '').slice(-4)}` : n || '');

// Sort order and how often each card is opened, kept on this phone only (like the cards).
const SORTS = [['recent', 'Last opened'], ['used', 'Most used'], ['name', 'A to Z'], ['new', 'Newest first'], ['old', 'Oldest first'], ['colour', 'Colour']];
const local = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
const keep = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* private mode */ } };
const used = (id) => { const u = local('cards:used', {}); u[id] = (u[id] || 0) + 1; keep('cards:used', u); const t = local('cards:opened', {}); t[id] = Date.now(); keep('cards:opened', t); };
const hue = (hex) => {
  const m = /^#?([\da-f]{2})([\da-f]{2})([\da-f]{2})$/i.exec(hex || '');
  if (!m) return 999;
  const [r, g, b] = m.slice(1).map((x) => parseInt(x, 16) / 255);
  const mx = Math.max(r, g, b); const mn = Math.min(r, g, b); const d = mx - mn;
  if (d < 0.08) return 400 + (1 - mx) * 100; // greys and black last
  const h0 = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return (h0 * 60 + 360) % 360;
};
function sorted(cards, how) {
  const at = new Map(cards.map((c, i) => [c.id, i])); // the Keychain keeps them in the order added
  const uses = local('cards:used', {});
  const byName = (a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
  const list = [...cards];
  if (how === 'name') return list.sort(byName);
  if (how === 'new') return list.sort((a, b) => at.get(b.id) - at.get(a.id));
  if (how === 'old') return list;
  if (how === 'recent') { const t = local('cards:opened', {}); return list.sort((a, b) => (t[b.id] || 0) - (t[a.id] || 0) || at.get(b.id) - at.get(a.id)); }
  if (how === 'colour') return list.sort((a, b) => hue(a.color) - hue(b.color) || byName(a, b));
  return list.sort((a, b) => (uses[b.id] || 0) - (uses[a.id] || 0) || byName(a, b));
}

function tile(c, { big } = {}) {
  return h(big ? 'div' : 'a', { class: `ch-pass${big ? ' big' : ''}`, href: big ? null : `#/cards/${c.id}`, onclick: big ? null : () => used(c.id), style: { background: c.color, color: c.fg } },
    h('div', { class: 'ch-pass-top' },
      c.logo ? h('img', { class: 'ch-pass-logo', src: c.logo, alt: '', loading: 'lazy' }) : h('span', { class: 'ch-pass-icon' }, icon('wallet'))),
    h('div', { class: 'ch-pass-name' }, c.name),
    big ? null : h('div', { class: 'ch-pass-num' }, masked(c.number), c.walletAt ? h('span', { class: 'ch-pass-wallet', title: 'In Apple Wallet' }, icon('wallet')) : null));
}

export async function renderCards(main) {
  if (!cardsHere()) { onlyInApp(main); return; }
  const box = h('div');
  const search = h('input', { class: 'ch-input', type: 'search', placeholder: 'Find a card', 'aria-label': 'Find a card', oninput: () => draw() });
  const sortBy = h('select', { class: 'ch-input ch-pass-sort', 'aria-label': 'Sort cards', onchange: () => { keep('cards:sort', sortBy.value); draw(); } },
    SORTS.map(([v, l]) => h('option', { value: v }, l)));
  sortBy.value = local('cards:sort', 'used');
  let data = { cards: [] };
  const draw = () => {
    const q = search.value.trim().toLowerCase();
    const list = sorted(data.cards, sortBy.value).filter((c) => !q || `${c.name} ${c.number} ${c.notes}`.toLowerCase().includes(q));
    box.replaceChildren(
      list.length ? h('div', { class: 'ch-passes' }, list.map((c) => tile(c))) : h('div', { class: 'ch-empty' }, data.cards.length ? 'No card matches.' : h('div', null, h('p', null, 'No cards yet.'), h('p', { class: 'muted small' }, 'Add your loyalty, membership and library cards. Each one can go into Apple Wallet.'))),
      h('p', { class: 'muted small' }, 'Kept on this iPhone and in your iCloud Keychain only.'));
  };
  main.replaceChildren(...page('Cards', h('div', { class: 'ch-page' },
    h('div', { class: 'ch-head' }, h('h1', null, 'Cards'), h('span', { class: 'ch-grow' }),
      h('button', { type: 'button', class: 'btn', onclick: async () => { if (await chooseWallet(data.cards)) { data = await loadCards(); draw(); } } }, icon('wallet'), 'Wallet'),
      h('button', { type: 'button', class: 'btn primary', onclick: async () => { const c = await editCard(null); if (c) go(`#/cards/${c.id}`); } }, icon('plus'), 'Add card')),
    h('div', { class: 'ch-pass-find' }, search, sortBy), box)));
  try { data = await loadCards(); draw(); } catch (e) { box.replaceChildren(h('p', { class: 'muted' }, e.message)); }
}

export async function renderCard(main, { id }) {
  if (!cardsHere()) { onlyInApp(main); return; }
  let data;
  try { data = await loadCards(); } catch (e) { main.replaceChildren(...page('Card', h('div', { class: 'ch-page' }, h('p', null, e.message)))); return; }
  let c = data.cards.find((x) => x.id === id);
  if (!c) { main.replaceChildren(...page('Card', h('div', { class: 'ch-page' }, h('h1', null, 'Card not found'), h('a', { href: '#/cards' }, 'All cards')))); return; }
  const canEdit = true;
  const w = await wallet();
  const code = await barcodeSvg(c.barcode, c.code || c.number);
  let showPin = false;
  const pin = h('span');
  const drawPin = () => pin.replaceChildren(showPin ? c.pin : '••••', h('button', { type: 'button', class: 'btn ghost small', onclick: async () => {
    if (!showPin && !(await unlock(`Show the ${c.name} PIN or password`))) return;
    showPin = !showPin; drawPin();
  } }, icon('eye'), showPin ? 'Hide' : 'Show'));
  drawPin();
  const row = (label, value) => (value ? h('div', { class: 'ch-prop' }, h('span', { class: 'muted small' }, label), h('span', null, value)) : null);
  const remind = async () => {
    const due = new Date(`${c.expires}T12:00:00`);
    due.setDate(due.getDate() - 14);
    const day = due.toISOString().slice(0, 10);
    try { await api('POST', '/api/v1/prep', { title: `Renew ${c.name} (expires ${c.expires})`, due: day, project: 'Cards' }); toast(`Added a to-do in Dogear for ${day}`); } catch (e) { fail(e); }
  };
  const walletBtn = w.state === 'ready'
    ? h('button', { type: 'button', class: 'btn primary ch-wallet-btn', onclick: async () => {
      try {
        await ask({ op: 'wallet', id: c.id });
        if (!c.walletAt) { c = { ...c, walletAt: Date.now() }; await ask({ op: 'put', card: c }); }
      } catch (e) { fail(e); }
    } }, icon('wallet'), c.walletAt ? 'Add to Apple Wallet again' : 'Add to Apple Wallet')
    : h('span', { class: 'muted small' }, state.me.user.admin ? h('a', { href: '#/settings/wallet' }, 'Set up Apple Wallet') : 'Apple Wallet isn\'t set up yet.');
  main.replaceChildren(...page(c.name, h('div', { class: 'ch-page ch-card-page' },
    h('div', { class: 'ch-head' }, h('a', { class: 'icon-btn', href: '#/cards', 'aria-label': 'All cards' }, icon('left')), h('h1', null, c.name), h('span', { class: 'ch-grow' }),
      canEdit ? h('button', { type: 'button', class: 'icon-btn', title: 'More', onclick: (e) => menu(e.currentTarget, [
        { label: 'Edit', icon: 'edit', onclick: async () => { if (c.pin && !(await unlock(`Edit ${c.name}`))) return; const n = await editCard(c); if (n) renderCard(main, { id }); } },
        { label: 'Copy number', icon: 'copy', onclick: () => navigator.clipboard.writeText(c.number).then(() => toast('Copied')) },
        c.expires && state.me.user.admin && state.me.features.dogear ? { label: 'Remind me before it expires', icon: 'task', onclick: remind } : null,
        'sep',
        { label: 'Delete', icon: 'trash', danger: true, onclick: async () => { if (await confirm('Delete this card?', `"${c.name}" goes from Satchel. A copy in Apple Wallet stays until you remove it there.`, { ok: 'Delete', danger: true })) { try { await ask({ op: 'remove', id: c.id }); go('#/cards'); } catch (er) { fail(er); } } } },
      ]) }, icon('more')) : null),
    tile(c, { big: true }),
    h('div', { class: 'ch-scan-panel', onclick: (e) => e.currentTarget.classList.toggle('max') , title: 'Tap to make it bigger' },
      code || (c.barcode === 'pdf417' || c.barcode === 'aztec' ? h('p', { class: 'muted small' }, 'This barcode type shows in Apple Wallet.') : null),
      h('div', { class: 'ch-scan-num' }, c.number || c.code)),
    h('div', { class: 'ch-row' }, walletBtn),
    h('section', { class: 'ch-card ch-set' },
      row('Member', c.member), row('Number', c.number), c.code && c.code !== c.number ? row('Barcode holds', c.code) : null,
      row('Expires', c.expires), c.pin ? h('div', { class: 'ch-prop' }, h('span', { class: 'muted small' }, 'PIN'), pin) : null,
      c.website ? h('div', { class: 'ch-prop' }, h('span', { class: 'muted small' }, 'Website'), h('a', { href: c.website, target: '_blank', rel: 'noopener noreferrer' }, c.website.replace(/^https?:\/\//, ''))) : null,
      c.locations.length ? h('div', { class: 'ch-prop' }, h('span', { class: 'muted small' }, 'Shows on the lock screen near'), h('span', null, c.locations.map((l) => l.name).join(', '))) : null,
      c.notes ? h('p', { class: 'ch-pre' }, c.notes) : null,
      h('p', { class: 'muted small' }, 'Only on your iPhone and in your iCloud Keychain.')))));
}

// ---------- Add and edit ----------

function colourRow(value, onPick) {
  const input = h('input', { type: 'color', value, oninput: (e) => onPick(e.target.value) });
  const wrap = h('div', { class: 'ch-swatches' }, COLOURS.map((col) => h('button', { type: 'button', class: 'ch-swatch', style: { background: col }, title: col, onclick: () => { input.value = col; onPick(col); } })), input);
  wrap.set = (v) => { input.value = v; };
  return wrap;
}

// A logo picture -> 160 px PNG on a transparent square (small enough for the Keychain), and
// its main colour.
async function toPng(blob) {
  const url = URL.createObjectURL(blob);
  try {
    const img = await new Promise((resolve, reject) => { const i = new Image(); i.onload = () => resolve(i); i.onerror = reject; i.src = url; });
    const size = 160;
    const cv = document.createElement('canvas');
    cv.width = size; cv.height = size;
    const g = cv.getContext('2d');
    const scale = Math.min(size / (img.naturalWidth || size), size / (img.naturalHeight || size));
    const w = (img.naturalWidth || size) * scale; const ht = (img.naturalHeight || size) * scale;
    g.drawImage(img, (size - w) / 2, (size - ht) / 2, w, ht);
    const px = g.getImageData(0, 0, size, size).data;
    const counts = new Map();
    for (let i = 0; i < px.length; i += 16) {
      if (px[i + 3] < 200) continue;
      const [r, gr, b] = [px[i], px[i + 1], px[i + 2]];
      if ((r > 235 && gr > 235 && b > 235) || (r < 20 && gr < 20 && b < 20)) continue;
      const k = `${r >> 4},${gr >> 4},${b >> 4}`;
      counts.set(k, (counts.get(k) || 0) + 1);
    }
    const top = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
    const colour = top ? `#${top[0].split(',').map((v) => (Number(v) * 16 + 8).toString(16).padStart(2, '0')).join('')}` : null;
    const png = await new Promise((r) => cv.toBlob(r, 'image/png'));
    return { png, colour };
  } finally { URL.revokeObjectURL(url); }
}

// Scan a barcode: the iPhone app's scanner, else the browser's BarcodeDetector (Chrome,
// Android), from the camera or a photo. -> { value, type } or null.
async function scan() {
  const native = window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.chow;
  if (native) {
    return new Promise((resolve) => {
      window.chowScanned = (r) => { window.chowScanned = null; resolve(r && r.value ? r : null); };
      native.postMessage({ type: 'scan' });
    });
  }
  if (!('BarcodeDetector' in window)) { toast('This browser can\'t read barcodes. Type the number, or use the Satchel iPhone app.'); return null; }
  const detector = new window.BarcodeDetector();
  const found = (codes) => (codes && codes[0] ? { value: codes[0].rawValue, type: DETECTED[codes[0].format] || 'code128' } : null);
  const video = h('video', { class: 'ch-scan-video', playsinline: true, muted: true, autoplay: true });
  let stream = null;
  let result = null;
  let stop = false;
  const fromPhoto = async () => {
    const f = await pickFile('image/*');
    if (!f) return;
    try { result = found(await detector.detect(await createImageBitmap(f))); } catch { result = null; }
    if (result) document.querySelector('.ch-dialog.scan form').requestSubmit(); else toast('No barcode found in that photo');
  };
  const content = h('div', null, video, h('p', { class: 'muted small' }, 'Hold the barcode in the middle of the picture.'), h('button', { type: 'button', class: 'btn ghost small', onclick: fromPhoto }, icon('camera'), 'Use a photo instead'));
  const run = async (d) => {
    d.classList.add('scan');
    try {
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
      video.srcObject = stream;
      await video.play();
      while (!stop && !result) {
        try { result = found(await detector.detect(video)); } catch { /* not ready */ }
        if (result) { d.querySelector('form').requestSubmit(); break; }
        await new Promise((r) => setTimeout(r, 250));
      }
    } catch { content.prepend(h('p', { class: 'muted small' }, 'The camera isn\'t available. Use a photo instead.')); }
  };
  const ok = await dialog('Scan the card', content, [{ label: 'Cancel', value: null }, { label: 'Use it', primary: true, value: () => result }], { onOpen: run });
  stop = true;
  if (stream) stream.getTracks().forEach((t) => t.stop());
  return ok || null;
}

async function findStores(cardName, chosen) {
  if (!state.me.features.maps) { toast('Store locations need Google Maps (set up the GOOGLE_MAPS_KEY secret).'); return null; }
  const q = h('input', { class: 'ch-input', value: cardName || '', placeholder: 'Store name, like Ikea Richmond' });
  const results = h('div', { class: 'ch-choices' });
  const picked = new Map(chosen.map((l) => [`${l.lat},${l.lng}`, l]));
  const search = async () => {
    results.replaceChildren(h('p', { class: 'muted small' }, 'Searching…'));
    try {
      const r = await api('GET', `/api/v1/travel/places?q=${encodeURIComponent(q.value)}&near=${HOME.lat},${HOME.lng}`);
      results.replaceChildren(...(r.places.length ? r.places.map((p) => {
        const k = `${p.lat},${p.lng}`;
        const box = h('input', { type: 'checkbox', checked: picked.has(k), onchange: (e) => { if (e.target.checked) picked.set(k, { name: p.name, address: p.address, lat: p.lat, lng: p.lng }); else picked.delete(k); } });
        return h('label', { class: 'ch-choice' }, box, h('span', null, h('b', null, p.name), h('span', { class: 'muted small' }, ` ${p.address}`)));
      }) : [h('p', { class: 'muted small' }, 'Nothing found.')]));
    } catch (e) { results.replaceChildren(h('p', { class: 'muted small' }, e.message)); }
  };
  const content = h('div', null, h('div', { class: 'ch-row' }, q, h('button', { type: 'button', class: 'btn', onclick: search }, icon('search'), 'Search')), results, h('p', { class: 'muted small' }, 'Apple Wallet shows the card on your lock screen near these places (10 at most).'));
  q.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); search(); } });
  setTimeout(search, 0);
  const ok = await dialog('Stores for this card', content, [{ label: 'Cancel', value: null }, { label: 'Done', primary: true, value: true }], { wide: true });
  return ok ? [...picked.values()].slice(0, 10) : null;
}

export async function editCard(c) {
  const cur = c || { name: '', number: '', barcode: 'code128', code: '', color: '#f0a040', fg: '#ffffff', website: '', member: state.me.user.name || '', pin: '', notes: '', expires: null, locations: [], logo: null };
  const f = { ...cur, locations: [...cur.locations] };
  let logoBlob = null;
  let dropLogo = false;
  const preview = h('div', { class: 'ch-pass-preview' });
  const drawPreview = () => preview.replaceChildren(tile({ ...f, id: 'x', logo: logoBlob ? URL.createObjectURL(logoBlob) : dropLogo ? null : f.logo }, { big: true }));
  const input = (k, attrs = {}) => h('input', { class: 'ch-input', value: f[k] || '', oninput: (e) => { f[k] = e.target.value; drawPreview(); }, ...attrs });
  const name = input('name', { placeholder: 'Start typing, like Flybuys or IKEA', required: true, autocomplete: 'off' });
  const number = input('number', { placeholder: 'The number on the card', inputmode: 'text', autocomplete: 'off' });
  const code = input('code', { placeholder: 'Same as the number', autocomplete: 'off' });
  const type = h('select', { class: 'ch-select', onchange: (e) => { f.barcode = e.target.value; drawCode(); } }, BARCODES.map(([v, l]) => h('option', { value: v, selected: v === f.barcode }, l)));
  const bg = colourRow(f.color, (v) => { f.color = v; drawPreview(); });
  const fg = h('select', { class: 'ch-select', onchange: (e) => { f.fg = e.target.value; drawPreview(); } }, [['#ffffff', 'White text'], ['#111111', 'Black text']].map(([v, l]) => h('option', { value: v, selected: v === f.fg }, l)));
  const site = input('website', { placeholder: 'ikea.com.au', inputmode: 'url' });
  // The barcode as the checkout will see it, redrawn as the number or type changes.
  const codeBox = h('div', { class: 'ch-scan-panel ch-code-preview' });
  let codeTurn = 0;
  const drawCode = async () => {
    const turn = ++codeTurn;
    const value = f.code || f.number;
    let out = null;
    if (!value) out = h('p', { class: 'muted small' }, 'The barcode shows here once there\'s a number.');
    else if (f.barcode === 'none') out = h('p', { class: 'muted small' }, 'No barcode: the number shows on its own.');
    else {
      try { out = await barcodeSvg(f.barcode, value); } catch { out = null; }
      if (!out) out = h('p', { class: 'muted small' }, f.barcode === 'pdf417' || f.barcode === 'aztec' ? 'This barcode type only shows in Apple Wallet.' : 'This number can\'t be shown as that barcode type. Try Code 128.');
    }
    if (turn === codeTurn) codeBox.replaceChildren(out, value ? h('div', { class: 'ch-scan-num' }, value) : '');
  };
  number.addEventListener('input', drawCode);
  code.addEventListener('input', drawCode);
  let scanned = false;
  // Type a store's name: pick it to fill in the website, colours, barcode type and logo.
  const sugg = h('div', { class: 'ch-store-sugg' });
  const pickStore = async (st) => {
    sugg.replaceChildren();
    f.name = st.name; name.value = st.name;
    f.website = st.website; site.value = st.site;
    f.color = st.color; bg.set(st.color);
    if (![...fg.options].some((o) => o.value === st.fg)) fg.append(h('option', { value: st.fg }, 'Brand text colour'));
    f.fg = st.fg; fg.value = st.fg;
    if (!scanned) { f.barcode = st.barcode; type.value = st.barcode; }
    drawPreview(); drawCode();
    if (!logoBlob && !(c && c.logo)) autoLogo(st.site);
  };
  const drawSugg = () => {
    const found = matchStores(name.value);
    sugg.replaceChildren(...found.filter((st) => st.name !== name.value).map((st) => h('button', { type: 'button', class: 'ch-store-pick', onclick: () => pickStore(st) },
      h('span', { class: 'ch-wallet-dot', style: { background: st.color } }), h('span', null, st.name), h('span', { class: 'muted small' }, st.site))));
  };
  name.addEventListener('input', drawSugg);
  // A store not in the list: look up its website and logo on the web (Wikidata) once the name is typed.
  let looked = '';
  name.addEventListener('change', async () => {
    const n = name.value.trim();
    if (n.length < 2 || n === looked || logoBlob || (c && c.logo) || matchStores(n).some((st) => st.name.toLowerCase() === n.toLowerCase())) return;
    looked = n;
    try {
      const r = await api('GET', `/api/v1/cards-site?name=${encodeURIComponent(n)}`);
      if (name.value.trim() !== n) return;
      if (r.website && !f.website) { f.website = r.website; site.value = r.website.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, ''); }
      if (r.website || r.logo) autoLogo(r.website ? new URL(r.website).hostname : '', r.logo);
    } catch { /* optional */ }
  });
  const stores = h('span', { class: 'muted small' });
  const drawStores = () => { stores.textContent = f.locations.length ? f.locations.map((l) => l.name).join(', ') : 'None'; };
  drawStores();

  const useLogo = async (blob) => {
    try {
      const { png, colour } = await toPng(blob);
      logoBlob = png; dropLogo = false;
      if (colour && (!c || f.color === '#f0a040')) { f.color = colour; bg.set(colour); }
      drawPreview();
    } catch { toast('That picture couldn\'t be read'); }
  };
  const findLogo = async () => {
    const s = (f.website || f.name).trim();
    if (!s) { toast('Add the website first'); return; }
    try {
      const r = await api('GET', `/api/v1/cards-logos?site=${encodeURIComponent(s.includes('.') ? s : `${s.replace(/\s+/g, '')}.com.au`)}`);
      const pick = await dialog('Pick a logo', h('div', { class: 'ch-logo-picks' }, r.icons.map((u) => h('button', { type: 'button', class: 'ch-logo-pick', onclick: (e) => { e.currentTarget.closest('dialog').querySelectorAll('.ch-logo-pick').forEach((b) => b.classList.remove('on')); e.currentTarget.classList.add('on'); e.currentTarget.closest('dialog').dataset.pick = u; } },
        h('img', { src: `/api/v1/cards-logo?u=${encodeURIComponent(u)}`, alt: '', onerror: (e) => e.target.closest('button').remove() })))), [{ label: 'Cancel', value: null }, { label: 'Use it', primary: true, value: (form) => form.closest('dialog').dataset.pick || null }]);
      if (!pick) return;
      const blob = await api('GET', `/api/v1/cards-logo?u=${encodeURIComponent(pick)}`, undefined, { raw: true }).then((res) => res.blob());
      await useLogo(blob);
    } catch (e) { fail(e); }
  };

  // The store's logo, picked for you (the first one that loads); "Find the logo" picks by hand.
  const autoLogo = async (siteName, first = '') => {
    try {
      const r = siteName ? await api('GET', `/api/v1/cards-logos?site=${encodeURIComponent(siteName)}`) : { icons: [] };
      for (const u of [first, ...r.icons.slice(0, 4)].filter(Boolean)) {
        const res = await api('GET', `/api/v1/cards-logo?u=${encodeURIComponent(u)}`, undefined, { raw: true }).catch(() => null);
        if (!res || !res.ok) continue;
        if (logoBlob) return; // picked by hand meanwhile
        await useLogo(await res.blob());
        return;
      }
    } catch { /* the logo is optional */ }
  };

  drawPreview();
  drawCode();
  const content = h('div', { class: 'ch-card-edit' },
    c ? preview : null, // adding: no big preview, so the fields fit above the keyboard
    codeBox,
    h('div', { class: 'ch-row' }, h('button', { type: 'button', class: 'btn', onclick: async () => { const r = await scan(); if (r) { scanned = true; f.number = r.value; f.code = ''; f.barcode = r.type; number.value = r.value; code.value = ''; type.value = r.type; drawPreview(); drawCode(); } } }, icon('scan'), 'Scan the barcode')),
    h('label', { class: 'field' }, 'Store or card name', name), sugg,
    h('label', { class: 'field' }, 'Card number', number),
    h('div', { class: 'ch-grid2' }, h('label', { class: 'field' }, 'Barcode', type), h('label', { class: 'field' }, 'Barcode holds (if different)', code)),
    h('div', { class: 'field' }, 'Colour', bg, fg),
    h('label', { class: 'field' }, 'Website', site),
    h('div', { class: 'ch-row' },
      h('button', { type: 'button', class: 'btn small', onclick: findLogo }, icon('globe'), 'Find the logo'),
      h('button', { type: 'button', class: 'btn small', onclick: async () => { const file = await pickFile('image/*'); if (file) useLogo(file); } }, icon('upload'), 'Upload a logo'),
      f.logo ? h('button', { type: 'button', class: 'btn ghost small', onclick: () => { dropLogo = true; logoBlob = null; drawPreview(); } }, 'No logo') : null),
    h('div', { class: 'ch-grid2' }, h('label', { class: 'field' }, 'Name on the card', input('member')), h('label', { class: 'field' }, 'Expires', h('input', { class: 'ch-input', type: 'date', value: f.expires || '', onchange: (e) => { f.expires = e.target.value || null; } }))),
    h('label', { class: 'field' }, 'PIN or password (Face ID to see it)', input('pin', { autocomplete: 'off' })),
    h('label', { class: 'field' }, 'Notes', h('textarea', { rows: 3, oninput: (e) => { f.notes = e.target.value; } }, f.notes || '')),
    h('div', { class: 'field' }, 'Stores (lock screen reminders)', h('div', { class: 'ch-row' }, stores, h('button', { type: 'button', class: 'btn small', onclick: async () => { const l = await findStores(f.name, f.locations); if (l) { f.locations = l; drawStores(); } } }, icon('pin'), 'Choose stores'))));
  const ok = await dialog(c ? 'Edit card' : 'Add a card', content, [{ label: 'Cancel', value: null }, { label: c ? 'Save' : 'Add', primary: true, value: true, check: () => { if (!f.name.trim()) { toast('Give the card a name'); return false; } return true; } }], { wide: true });
  if (!ok) return null;
  const toDataUrl = (blob) => new Promise((resolve, reject) => { const r = new FileReader(); r.onload = () => resolve(r.result); r.onerror = reject; r.readAsDataURL(blob); });
  try {
    const all = c ? [] : (await loadCards()).cards;
    const logo = logoBlob ? await toDataUrl(logoBlob) : dropLogo ? null : (c && c.logo) || null;
    const saved = {
      ...(c || {}), id: c ? c.id : newCardId(), name: f.name.trim(), number: f.number, barcode: f.barcode, code: f.code, color: f.color, fg: f.fg,
      website: f.website && !/^https?:\/\//i.test(f.website) ? `https://${f.website}` : f.website, member: f.member, pin: f.pin, notes: f.notes,
      expires: f.expires, locations: f.locations, logo,
      position: c ? c.position : all.reduce((m, x) => Math.max(m, Number(x.position) || 0), 0) + 1,
      createdAt: c ? c.createdAt : Date.now(), updatedAt: Date.now(),
    };
    if (saved.barcode === 'ean13' && !/^\d{12,13}$/.test(saved.code || saved.number)) saved.barcode = 'code128';
    await ask({ op: 'put', card: saved });
    toast(c ? 'Saved' : 'Card added');
    return saved;
  } catch (e) { fail(e); return null; }
}
