// Cards: loyalty, membership and library cards with their barcodes, shown big for the
// checkout, and added to Apple Wallet as a signed pass. The list is kept on this device, so
// cards open offline too.
import { h, icon, api, toast, fail, dialog, confirm, menu, pickFile } from './ui.js';
import { kvGet, kvSet } from './store.js';
import { page, go, state, canIn } from './app.js';
import { barcodeSvg } from './barcode.js';

const HOME = { lat: -37.778, lng: 145.017 }; // Fairfield, for "stores near me"
const COLOURS = ['#f0a040', '#e8573f', '#d6336c', '#7048e8', '#3b6fd8', '#1c7ed6', '#0ca678', '#2f9e44', '#e67700', '#495057', '#212529', '#ffffff'];
const BARCODES = [['code128', 'Code 128 (most cards)'], ['ean13', 'EAN-13 (13 digits)'], ['qr', 'QR code'], ['pdf417', 'PDF417 (Wallet only)'], ['aztec', 'Aztec (Wallet only)'], ['none', 'No barcode, just the number']];
const DETECTED = { code_128: 'code128', ean_13: 'ean13', qr_code: 'qr', pdf417: 'pdf417', aztec: 'aztec' };

let walletState = null;
async function wallet() {
  if (walletState) return walletState;
  try { walletState = await api('GET', '/api/v1/wallet'); } catch { walletState = { state: 'unknown' }; }
  return walletState;
}

async function loadCards() {
  const key = `cards:${state.household}`;
  try {
    const r = await api('GET', `/api/v1/cards?household=${state.household}`);
    kvSet(key, r);
    return r;
  } catch (e) {
    const saved = await kvGet(key);
    if (saved) return { ...saved, offline: true };
    throw e;
  }
}

const masked = (n) => (n && n.replace(/\s+/g, '').length > 6 ? `•••• ${n.replace(/\s+/g, '').slice(-4)}` : n || '');

function tile(c, { big } = {}) {
  return h(big ? 'div' : 'a', { class: `ch-pass${big ? ' big' : ''}`, href: big ? null : `#/cards/${c.id}`, style: { background: c.color, color: c.fg } },
    h('div', { class: 'ch-pass-top' },
      c.logo ? h('img', { class: 'ch-pass-logo', src: c.logo, alt: '', loading: 'lazy' }) : h('span', { class: 'ch-pass-icon' }, icon('wallet')),
      c.mine ? null : h('span', { class: 'ch-pass-tag', title: 'Shared with the household' }, icon('users'))),
    h('div', { class: 'ch-pass-name' }, c.name),
    big ? null : h('div', { class: 'ch-pass-num' }, masked(c.number)));
}

export async function renderCards(main) {
  const box = h('div');
  const search = h('input', { class: 'ch-input', type: 'search', placeholder: 'Find a card', 'aria-label': 'Find a card', oninput: () => draw() });
  let data = { cards: [] };
  const draw = () => {
    const q = search.value.trim().toLowerCase();
    const list = data.cards.filter((c) => !q || `${c.name} ${c.number} ${c.notes}`.toLowerCase().includes(q));
    const mine = list.filter((c) => c.mine);
    const shared = list.filter((c) => !c.mine);
    const section = (title, cards) => (cards.length ? h('section', null, h('h3', { class: 'ch-pass-head' }, title, h('span', { class: 'muted small' }, ` ${cards.length}`)), h('div', { class: 'ch-passes' }, cards.map((c) => tile(c)))) : null);
    box.replaceChildren(
      data.offline ? h('p', { class: 'muted small' }, 'Offline: showing the cards saved on this device.') : null,
      list.length ? null : h('div', { class: 'ch-empty' }, data.cards.length ? 'No card matches.' : h('div', null, h('p', null, 'No cards yet.'), h('p', { class: 'muted small' }, 'Add your loyalty, membership and library cards. Each one can go into Apple Wallet.'))),
      section('My cards', mine), section('Household cards', shared));
  };
  main.replaceChildren(...page('Cards', h('div', { class: 'ch-page' },
    h('div', { class: 'ch-head' }, h('h1', null, 'Cards'), h('span', { class: 'ch-grow' }),
      h('button', { type: 'button', class: 'btn primary', onclick: async () => { const c = await editCard(null); if (c) go(`#/cards/${c.id}`); } }, icon('plus'), 'Add card')),
    search, box)));
  try { data = await loadCards(); draw(); } catch (e) { box.replaceChildren(h('p', { class: 'muted' }, e.message)); }
}

export async function renderCard(main, { id }) {
  let data;
  try { data = await loadCards(); } catch (e) { main.replaceChildren(...page('Card', h('div', { class: 'ch-page' }, h('p', null, e.message)))); return; }
  let c = data.cards.find((x) => x.id === id);
  if (!c) { main.replaceChildren(...page('Card', h('div', { class: 'ch-page' }, h('h1', null, 'Card not found'), h('a', { href: '#/cards' }, 'All cards')))); return; }
  const canEdit = c.mine || canIn(c.household, 'cook');
  const w = await wallet();
  const code = await barcodeSvg(c.barcode, c.code || c.number);
  let showPin = false;
  const pin = h('span');
  const drawPin = () => pin.replaceChildren(showPin ? c.pin : '••••', h('button', { type: 'button', class: 'btn ghost small', onclick: () => { showPin = !showPin; drawPin(); } }, icon('eye'), showPin ? 'Hide' : 'Show'));
  drawPin();
  const row = (label, value) => (value ? h('div', { class: 'ch-prop' }, h('span', { class: 'muted small' }, label), h('span', null, value)) : null);
  const remind = async () => {
    const due = new Date(`${c.expires}T12:00:00`);
    due.setDate(due.getDate() - 14);
    const day = due.toISOString().slice(0, 10);
    try { await api('POST', '/api/v1/prep', { title: `Renew ${c.name} (expires ${c.expires})`, due: day, project: 'Cards' }); toast(`Added a to-do in Dogear for ${day}`); } catch (e) { fail(e); }
  };
  const walletBtn = w.state === 'ready'
    ? h('a', { class: 'btn primary ch-wallet-btn', href: `/api/v1/cards/${c.id}/pass`, 'data-pkpass': '1', download: `${c.name}.pkpass` }, icon('wallet'), c.walletAt ? 'Add to Apple Wallet again' : 'Add to Apple Wallet')
    : h('span', { class: 'muted small' }, state.me.user.admin ? h('a', { href: '#/settings/wallet' }, 'Set up Apple Wallet') : 'Apple Wallet isn\'t set up yet.');
  main.replaceChildren(...page(c.name, h('div', { class: 'ch-page ch-card-page' },
    h('div', { class: 'ch-head' }, h('a', { class: 'icon-btn', href: '#/cards', 'aria-label': 'All cards' }, icon('left')), h('h1', null, c.name), h('span', { class: 'ch-grow' }),
      canEdit ? h('button', { type: 'button', class: 'icon-btn', title: 'More', onclick: (e) => menu(e.currentTarget, [
        { label: 'Edit', icon: 'edit', onclick: async () => { const n = await editCard(c); if (n) renderCard(main, { id }); } },
        { label: 'Copy number', icon: 'copy', onclick: () => navigator.clipboard.writeText(c.number).then(() => toast('Copied')) },
        c.expires && state.me.user.admin && state.me.features.dogear ? { label: 'Remind me before it expires', icon: 'task', onclick: remind } : null,
        'sep',
        { label: 'Delete', icon: 'trash', danger: true, onclick: async () => { if (await confirm('Delete this card?', `"${c.name}" goes from Rover. A copy in Apple Wallet stays until you remove it there.`, { ok: 'Delete', danger: true })) { try { await api('DELETE', `/api/v1/cards/${c.id}`); go('#/cards'); } catch (er) { fail(er); } } } },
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
      h('p', { class: 'muted small' }, c.mine ? 'Only you can see this card.' : 'Everyone in the household can see this card.')))));
}

// ---------- Add and edit ----------

function colourRow(value, onPick) {
  const input = h('input', { type: 'color', value, oninput: (e) => onPick(e.target.value) });
  const wrap = h('div', { class: 'ch-swatches' }, COLOURS.map((col) => h('button', { type: 'button', class: 'ch-swatch', style: { background: col }, title: col, onclick: () => { input.value = col; onPick(col); } })), input);
  wrap.set = (v) => { input.value = v; };
  return wrap;
}

// A logo picture -> 256 px PNG on a transparent square, and its main colour.
async function toPng(blob) {
  const url = URL.createObjectURL(blob);
  try {
    const img = await new Promise((resolve, reject) => { const i = new Image(); i.onload = () => resolve(i); i.onerror = reject; i.src = url; });
    const size = 256;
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
  if (!('BarcodeDetector' in window)) { toast('This browser can\'t read barcodes. Type the number, or use the Rover iPhone app.'); return null; }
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
  const cur = c || { name: '', number: '', barcode: 'code128', code: '', color: '#f0a040', fg: '#ffffff', website: '', member: state.me.user.name || '', pin: '', notes: '', expires: null, locations: [], mine: true, logo: null };
  const f = { ...cur, locations: [...cur.locations] };
  let logoBlob = null;
  let dropLogo = false;
  const preview = h('div', { class: 'ch-pass-preview' });
  const drawPreview = () => preview.replaceChildren(tile({ ...f, id: 'x', mine: f.mine, logo: logoBlob ? URL.createObjectURL(logoBlob) : dropLogo ? null : f.logo }, { big: true }));
  const input = (k, attrs = {}) => h('input', { class: 'ch-input', value: f[k] || '', oninput: (e) => { f[k] = e.target.value; drawPreview(); }, ...attrs });
  const name = input('name', { placeholder: 'Flybuys', required: true });
  const number = input('number', { placeholder: 'The number on the card', inputmode: 'text', autocomplete: 'off' });
  const code = input('code', { placeholder: 'Same as the number', autocomplete: 'off' });
  const type = h('select', { class: 'ch-select', onchange: (e) => { f.barcode = e.target.value; } }, BARCODES.map(([v, l]) => h('option', { value: v, selected: v === f.barcode }, l)));
  const bg = colourRow(f.color, (v) => { f.color = v; drawPreview(); });
  const fg = h('select', { class: 'ch-select', onchange: (e) => { f.fg = e.target.value; drawPreview(); } }, [['#ffffff', 'White text'], ['#111111', 'Black text']].map(([v, l]) => h('option', { value: v, selected: v === f.fg }, l)));
  const site = input('website', { placeholder: 'ikea.com.au', inputmode: 'url' });
  const stores = h('span', { class: 'muted small' });
  const drawStores = () => { stores.textContent = f.locations.length ? f.locations.map((l) => l.name).join(', ') : 'None'; };
  drawStores();
  const mine = h('select', { class: 'ch-select', disabled: c && !c.mine && !canIn(c.household, 'cook') }, [['1', 'Just me'], ['0', 'Everyone in the household']].map(([v, l]) => h('option', { value: v, selected: (f.mine ? '1' : '0') === v }, l)));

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

  drawPreview();
  const content = h('div', { class: 'ch-card-edit' },
    preview,
    h('div', { class: 'ch-row' }, h('button', { type: 'button', class: 'btn', onclick: async () => { const r = await scan(); if (r) { f.number = r.value; f.code = ''; f.barcode = r.type; number.value = r.value; code.value = ''; type.value = r.type; drawPreview(); } } }, icon('scan'), 'Scan the barcode')),
    h('label', { class: 'field' }, 'Name', name),
    h('label', { class: 'field' }, 'Card number', number),
    h('div', { class: 'ch-grid2' }, h('label', { class: 'field' }, 'Barcode', type), h('label', { class: 'field' }, 'Barcode holds (if different)', code)),
    h('div', { class: 'field' }, 'Colour', bg, fg),
    h('label', { class: 'field' }, 'Website', site),
    h('div', { class: 'ch-row' },
      h('button', { type: 'button', class: 'btn small', onclick: findLogo }, icon('globe'), 'Find the logo'),
      h('button', { type: 'button', class: 'btn small', onclick: async () => { const file = await pickFile('image/*'); if (file) useLogo(file); } }, icon('upload'), 'Upload a logo'),
      f.logo ? h('button', { type: 'button', class: 'btn ghost small', onclick: () => { dropLogo = true; logoBlob = null; drawPreview(); } }, 'No logo') : null),
    h('div', { class: 'ch-grid2' }, h('label', { class: 'field' }, 'Name on the card', input('member')), h('label', { class: 'field' }, 'Expires', h('input', { class: 'ch-input', type: 'date', value: f.expires || '', onchange: (e) => { f.expires = e.target.value || null; } }))),
    h('label', { class: 'field' }, 'PIN or password (hidden until you tap Show)', input('pin', { autocomplete: 'off' })),
    h('label', { class: 'field' }, 'Notes', h('textarea', { rows: 3, oninput: (e) => { f.notes = e.target.value; } }, f.notes || '')),
    h('div', { class: 'field' }, 'Stores (lock screen reminders)', h('div', { class: 'ch-row' }, stores, h('button', { type: 'button', class: 'btn small', onclick: async () => { const l = await findStores(f.name, f.locations); if (l) { f.locations = l; drawStores(); } } }, icon('pin'), 'Choose stores'))),
    h('label', { class: 'field' }, 'Who sees it', mine));
  const ok = await dialog(c ? 'Edit card' : 'Add a card', content, [{ label: 'Cancel', value: null }, { label: c ? 'Save' : 'Add', primary: true, value: true, check: () => { if (!f.name.trim()) { toast('Give the card a name'); return false; } return true; } }], { wide: true });
  if (!ok) return null;
  const payload = { name: f.name, number: f.number, barcode: f.barcode, code: f.code, color: f.color, fg: f.fg, website: f.website, member: f.member, pin: f.pin, notes: f.notes, expires: f.expires, locations: f.locations, mine: mine.value === '1', household: state.household };
  try {
    let saved = c ? (await api('PUT', `/api/v1/cards/${c.id}`, payload)).card : (await api('POST', '/api/v1/cards', payload)).card;
    if (logoBlob) saved = (await api('PUT', `/api/v1/cards/${saved.id}/image`, logoBlob, { type: 'image/png' })).card;
    else if (dropLogo && c && c.logo) saved = (await api('DELETE', `/api/v1/cards/${saved.id}/image`)).card;
    toast(c ? 'Saved' : 'Card added');
    return saved;
  } catch (e) { fail(e); return null; }
}
