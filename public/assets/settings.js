// Settings: my account, the household (settings, members, webhooks), phones, API tokens
// (Home Assistant), import and export.
import { h, icon, api, toast, fail, dialog, confirm, prompt, ago, shrink, download } from './ui.js';
import { sync, kvClear } from './store.js';
import { page, go, state, canIn, hh, prefs, savePrefs, refresh } from './app.js';

// Grouped by part of Satchel: you first, then Trips, Cards and Meals.
const TABS = [
  ['account', 'Account', 'You'],
  ['phones', 'Phones', 'You'],
  ['members', 'People', 'You'],
  ['travel', 'Maps and trains', 'Trips'],
  ['flights', 'Flights', 'Trips'],
  ['wallet', 'Apple Wallet', 'Cards'],
  ['household', 'Household', 'Meals'],
  ['import', 'Import', 'Meals'],
  ['export', 'Export', 'Meals'],
  ['api', 'Home Assistant and API', 'Meals'],
  ['webhooks', 'Webhooks', 'Meals'],
];
const GROUP_ICON = { You: 'users2', Trips: 'plane', Cards: 'wallet', Meals: 'book' };

const field = (label, el, hint) => h('label', { class: 'field' }, label, el, hint ? h('span', { class: 'muted small' }, hint) : null);
const card = (title, ...kids) => h('section', { class: 'ch-card ch-set' }, title ? h('h2', null, title) : null, ...kids);

export async function renderSettings(main, { tab }) {
  const owner = canIn(state.household, 'owner');
  // The iPhone app's key can't reach phones, people, tokens or import (the server refuses), so those stay on the website.
  const ios = document.documentElement.dataset.shell === 'ios';
  const WEB_ONLY = ['phones', 'members', 'api', 'import'];
  const tabs = TABS.filter(([id]) => !(ios && WEB_ONLY.includes(id))).filter(([id]) => (['webhooks', 'import'].includes(id) ? owner : id === 'wallet' ? state.me.user.admin : true));
  if (!tabs.some((t) => t[0] === tab)) tab = 'account';
  const body = h('div');
  main.replaceChildren(...page('Settings', h('div', { class: 'ch-page' },
    h('div', { class: 'ch-head' }, h('h1', null, 'Settings')),
    h('div', { class: 'ch-set-layout' },
      h('nav', { class: 'ch-set-nav' }, [...new Set(tabs.map((t) => t[2]))].map((g) => h('div', { class: 'ch-set-group' },
        h('div', { class: `ch-set-ghead ${g.toLowerCase()}` }, icon(GROUP_ICON[g]), g),
        tabs.filter((t) => t[2] === g).map(([id, label]) => h('a', { href: `#/settings/${id}`, class: id === tab ? 'on' : '' }, label)))),
        ios ? h('p', { class: 'muted small' }, 'Phones, People, recipe import and Home Assistant tokens are on the website.') : null),
      body))));
  const fn = { flights: async (b) => (await import('./flightsettings.js')).flightSettings(b), travel, account, household, members, phones, api: apiTab, webhooks, wallet: walletTab, import: importTab, export: exportTab }[tab];
  try { await fn(body); } catch (e) { body.replaceChildren(h('p', { class: 'muted' }, e.message)); }
}

// ---------- Account ----------

async function account(body) {
  const me = state.me.user;
  const name = h('input', { class: 'ch-input', value: me.name || '' });
  const units = h('select', { class: 'ch-select' }, [['as-written', 'As written in the recipe'], ['metric', 'Metric (g, ml, °C)'], ['imperial', 'US (cups, oz, °F)']].map(([v, l]) => h('option', { value: v, selected: (prefs().units || 'as-written') === v }, l)));
  const wake = h('input', { type: 'checkbox', checked: prefs().wake !== false });
  const landing = h('select', { class: 'ch-select' }, [['today', 'Today'], ['trips', 'Trips'], ['meals', 'Meals']].map(([v, l]) => h('option', { value: v, selected: (prefs().landing || 'today') === v }, l)));
  body.replaceChildren(
    card('You', h('p', { class: 'muted' }, `Signed in as ${me.email}${me.admin ? ' (Satchel admin)' : ''}.`),
      field('Name', name, 'Shown on comments and the timeline.'),
      h('button', { type: 'button', class: 'btn primary', onclick: async () => { try { await api('PUT', '/api/v1/me', { name: name.value.trim() }); state.me.user.name = name.value.trim(); toast('Saved'); } catch (e) { fail(e); } } }, 'Save')),
    card('Start page', field('Open Satchel on', landing, 'Where Satchel opens when you go to its address.'),
      h('button', { type: 'button', class: 'btn', onclick: async () => { await savePrefs({ landing: landing.value }); toast('Saved'); } }, 'Save')),
    card('Cooking',
      field('Show amounts', units),
      h('label', { class: 'ch-inline' }, wake, 'Keep the screen on in cook mode'),
      h('button', { type: 'button', class: 'btn', onclick: async () => { await savePrefs({ units: units.value, wake: wake.checked }); toast('Saved'); } }, 'Save')),
    card('Your households', h('ul', null, state.me.households.map((x) => h('li', null, `${x.name}: ${state.me.roleLabels[x.role] || x.role}`)))),
    card('This device',
      h('p', { class: 'muted small' }, 'Satchel keeps a copy of your recipes on this device so it opens fast and works offline.'),
      h('button', { type: 'button', class: 'btn', onclick: async () => { await kvClear(); toast('Cleared. Reloading…'); setTimeout(() => location.reload(), 600); } }, 'Clear the copy on this device')),
    card('Keys', h('p', { class: 'muted small' }, '/ search recipes · n new · g then t Today · t trips · m meals · p planner · in cook mode: ← → steps, space starts a timer')));
}

// ---------- Trips: maps and trains ----------

async function travel(body) {
  const f = state.me.features || {};
  const row = (on, name, what, how) => h('div', { class: 'ch-set-status' }, h('span', { class: `ch-dot ${on ? 'ok' : 'off'}` }), h('div', null, h('b', null, name), h('div', { class: 'muted small' }, on ? what : how)));
  body.replaceChildren(card('Maps and trains',
    row(f.maps, 'Google Maps', 'On: place search, routes, train times between stops and trip maps.', 'Off: only cities and towns can be found. Add the GOOGLE_MAPS_KEY secret to the satchel Worker to turn it on.'),
    row(f.ptv, 'PTV live departures', 'On: live Victorian departures on train, tram and bus stops in a trip.', 'Off: add the PTV_DEVID and PTV_KEY secrets to the satchel Worker.'),
    row(true, 'Weather, currency and holidays', 'Always on (Open-Meteo, exchange rates and public holidays need no key).', '')));
  let inbox = {};
  try { inbox = await api('GET', `/api/v1/inbox?household=${state.household}`); } catch { /* not a cook */ }
  body.append(card('Email in',
    inbox.address
      ? h('p', null, 'Forward booking confirmations to ', h('b', null, inbox.address), '. Flights, trains, hotels, car hire, restaurant and event bookings land on the trip whose dates cover them; anything else waits under Bookings to file on the Trips page.')
      : h('p', { class: 'muted small' }, 'Not set up. It needs an Email Routing rule that sends an address to the satchel Worker, and that address in INBOX_ADDRESS in wrangler.jsonc (not the Cloudflare dashboard).'),
    h('p', { class: 'muted small' }, 'Only mail from people who can plan trips here is taken, and only when their email provider vouches for the sender (SPF or DKIM).')));
}

// ---------- Apple Wallet ----------

async function walletTab(body) {
  const w = await api('GET', '/api/v1/wallet');
  const readB64 = async (file) => { const b = new Uint8Array(await file.arrayBuffer()); let s = ''; for (const x of b) s += String.fromCharCode(x); return btoa(s); };
  const makeCsr = async () => {
    if (w.state !== 'none' && !(await confirm('Start again?', 'A new signing request replaces the key Satchel has now. Passes already in Wallet keep working, but new ones need the new certificate.', { ok: 'Start again', danger: true }))) return;
    try { const r = await api('POST', '/api/v1/wallet/csr'); download('Satchel.certSigningRequest', r.csr, 'application/pkcs10'); walletTab(body); } catch (e) { fail(e); }
  };
  const certInput = h('input', { type: 'file', accept: '.cer,.crt,.pem,application/pkix-cert' });
  const wwdrInput = h('input', { type: 'file', accept: '.cer,.crt,.pem,application/pkix-cert' });
  const upload = async () => {
    if (!certInput.files[0]) { toast('Choose the pass.cer file first'); return; }
    try {
      const payload = { cert: await readB64(certInput.files[0]) };
      if (wwdrInput.files[0]) payload.wwdr = await readB64(wwdrInput.files[0]);
      await api('POST', '/api/v1/wallet/cert', payload);
      toast('Apple Wallet is ready');
      walletTab(body);
    } catch (e) { fail(e); }
  };
  const steps = card('Set up',
    h('ol', { class: 'ch-setup-steps' },
      h('li', null, h('button', { type: 'button', class: 'btn primary', onclick: makeCsr }, icon('download'), w.state === 'none' ? 'Make a signing request' : 'Make a new signing request'), h('span', { class: 'muted small' }, ' Satchel keeps the private key in its database. Only the request is downloaded.')),
      h('li', null, 'On ', h('a', { href: 'https://developer.apple.com/account/resources/identifiers/list/passTypeId', target: '_blank', rel: 'noopener noreferrer' }, 'Apple Developer > Identifiers > Pass Type IDs'), ', make an ID such as pass.com.adrianlam.chow (if you haven\'t), open it and choose Create Certificate. Upload Satchel.certSigningRequest, then download the certificate (pass.cer).'),
      h('li', null, field('Apple\'s certificate (pass.cer)', certInput),
        h('details', null, h('summary', { class: 'muted small' }, 'Only if Satchel can\'t download Apple\'s intermediate certificate'), field('Apple WWDR G4 certificate (AppleWWDRCAG4.cer from apple.com/certificateauthority)', wwdrInput)),
        h('button', { type: 'button', class: 'btn primary', disabled: w.state === 'none', onclick: upload }, icon('upload'), 'Check and save'))));
  body.replaceChildren(
    card('Apple Wallet passes',
      w.state === 'ready'
        ? h('div', null, h('p', null, w.expired ? 'The certificate has expired. Make a new signing request below.' : 'Ready. Every card in the iPhone app has an Add to Apple Wallet button.'),
          h('p', { class: 'muted small' }, `Pass Type ID ${w.passTypeId} · team ${w.teamId} · certificate expires ${new Date(w.expires).toLocaleDateString()}`))
        : h('p', { class: 'muted' }, w.state === 'csr' ? 'Waiting for Apple\'s certificate (step 3).' : 'Not set up yet. It takes about five minutes, once.')),
    steps,
    w.state !== 'none' ? card('Turn off', h('p', { class: 'muted small' }, 'Removes the key and certificate from Satchel. Cards stay; passes already in Wallet stay too.'),
      h('button', { type: 'button', class: 'btn danger', onclick: async () => { if (await confirm('Remove Apple Wallet set-up?', 'New passes can\'t be made until you set it up again.', { ok: 'Remove', danger: true })) { await api('DELETE', '/api/v1/wallet').catch(fail); walletTab(body); } } }, 'Remove')) : null);
}

// ---------- Household ----------

async function household(body) {
  const x = hh();
  const owner = canIn(x.id, 'owner');
  const s = x.settings || {};
  const name = h('input', { class: 'ch-input', value: x.name, disabled: !owner });
  const zones = typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : ['Australia/Melbourne'];
  const tz = h('select', { class: 'ch-select', disabled: !owner }, zones.map((z) => h('option', { value: z, selected: z === (s.timezone || 'Australia/Melbourne') }, z)));
  const first = h('select', { class: 'ch-select', disabled: !owner }, [[1, 'Monday'], [0, 'Sunday'], [6, 'Saturday']].map(([v, l]) => h('option', { value: v, selected: (s.firstDay ?? 1) === v }, l)));
  const dinner = h('input', { type: 'time', class: 'ch-input', value: s.dinnerTime || '18:00', disabled: !owner });
  const lock = h('input', { type: 'checkbox', checked: !!s.lockEdits, disabled: !owner });
  const actions = (s.recipeActions || []).map((a) => ({ ...a }));
  const actBox = h('div');
  const drawActions = () => actBox.replaceChildren(...actions.map((a, i) => h('div', { class: 'ch-row' },
    h('input', { class: 'ch-input', value: a.title, placeholder: 'Title', disabled: !owner, oninput: (e) => { a.title = e.target.value; } }),
    h('input', { class: 'ch-input ch-grow', value: a.url, placeholder: 'https://…/{slug}', disabled: !owner, oninput: (e) => { a.url = e.target.value; } }),
    h('select', { class: 'ch-select small', disabled: !owner, onchange: (e) => { a.kind = e.target.value; } }, [['link', 'Open link'], ['post', 'Send (POST)']].map(([v, l]) => h('option', { value: v, selected: a.kind === v }, l))),
    owner ? h('button', { type: 'button', class: 'icon-btn small', onclick: () => { actions.splice(i, 1); drawActions(); } }, icon('trash')) : null)),
  owner ? h('button', { type: 'button', class: 'btn small', onclick: () => { actions.push({ title: '', url: '', kind: 'link' }); drawActions(); } }, icon('plus'), 'Add an action') : null);
  drawActions();
  const save = async () => {
    try {
      const r = await api('PUT', `/api/v1/households/${x.id}`, { name: name.value.trim(), settings: { timezone: tz.value, firstDay: Number(first.value), dinnerTime: dinner.value, lockEdits: lock.checked, recipeActions: actions.filter((a) => a.title && a.url) } });
      Object.assign(x, { name: r.name, settings: r.settings });
      toast('Saved');
    } catch (e) { fail(e); }
  };
  body.replaceChildren(
    card(x.name,
      field('Name', name), h('div', { class: 'ch-grid2' }, field('Time zone', tz), field('Week starts on', first)),
      field('Dinner time', dinner, 'Used by the homepage and Home Assistant for "what\'s for dinner".'),
      h('label', { class: 'ch-inline' }, lock, 'Only editors and owners can change recipes (cooks can still plan and shop)')),
    card('Recipe actions', h('p', { class: 'muted small' }, 'Extra buttons on every recipe. {slug}, {id}, {name} and {url} are filled in. "Send" posts the recipe as JSON (for example to a Home Assistant webhook).'), actBox),
    owner ? h('button', { type: 'button', class: 'btn primary', onclick: save }, 'Save') : null,
    state.me.user.admin ? card('All households',
      h('p', { class: 'muted small' }, 'Recipes are shared by every household. Meal plans, shopping lists, cookbooks and webhooks belong to one.'),
      h('ul', null, state.me.households.map((y) => h('li', null, y.name, ' ', y.id !== x.id ? h('button', { type: 'button', class: 'btn ghost small', onclick: async () => {
        if (!(await confirm(`Remove ${y.name}?`, 'Its meal plans, lists and webhooks go; its recipes and cookbooks move to another household.', { ok: 'Remove', danger: true }))) return;
        try { await api('DELETE', `/api/v1/households/${y.id}`); await refreshMe(); go('#/settings/household'); } catch (e) { fail(e); }
      } }, 'Remove') : h('span', { class: 'muted small' }, '(this one)')))),
      h('button', { type: 'button', class: 'btn', onclick: async () => {
        const n = await prompt('New household', { label: 'Name', placeholder: 'Mum and Dad' });
        if (!n) return;
        try { const r = await api('POST', '/api/v1/households', { name: n }); await refreshMe(); state.household = r.id; savePrefs({ household: r.id }); go('#/settings/household'); } catch (e) { fail(e); }
      } }, icon('plus'), 'New household')) : null);
}

async function refreshMe() { state.me = await api('GET', '/api/v1/me'); }

// ---------- People ----------

async function members(body) {
  const x = hh();
  const { members: list, canManage } = await api('GET', `/api/v1/households/${x.id}/members`);
  const roles = state.me.roles;
  const labels = state.me.roleLabels;
  const ROLE_HELP = { viewer: 'can look at recipes, plans and lists', cook: 'can also plan meals, shop and rate', editor: 'can also add and change recipes', owner: 'can also invite people and change settings' };
  body.replaceChildren(
    card(`People in ${x.name}`,
      h('div', { class: 'ch-table' }, list.map((m) => h('div', { class: 'ch-trow' },
        h('span', { class: 'ch-grow' }, h('b', null, m.name || m.email), m.name ? h('span', { class: 'muted small' }, ` ${m.email}`) : null, m.status && m.status !== 'active' ? h('span', { class: 'ch-badge' }, m.status) : null),
        m.everyHousehold ? h('span', { class: 'muted small' }, `${labels[m.role] || m.role} everywhere`)
          : canManage && m.userId ? h('select', { class: 'ch-select small', onchange: async (e) => { try { await api('PUT', `/api/v1/households/${x.id}/members/${m.userId}`, { role: e.target.value }); toast('Saved'); } catch (er) { fail(er); } } }, roles.map((r) => h('option', { value: r, selected: r === m.role }, labels[r])))
            : h('span', { class: 'muted small' }, labels[m.role] || m.role),
        canManage && m.userId && !m.everyHousehold ? h('button', { type: 'button', class: 'icon-btn small', title: 'Remove', onclick: async () => { if (await confirm(`Remove ${m.name || m.email}?`, `They lose access to ${x.name}.`, { ok: 'Remove', danger: true })) { await api('DELETE', `/api/v1/households/${x.id}/members/${m.userId}`).catch(fail); members(body); } } }, icon('trash')) : null))),
      h('ul', { class: 'muted small' }, roles.map((r) => h('li', null, h('b', null, labels[r]), ` ${ROLE_HELP[r] || ''}`)))),
    canManage ? card('Invite someone', invite(x, roles, labels, () => members(body))) : null);
}

function invite(x, roles, labels, done) {
  const email = h('input', { class: 'ch-input', type: 'email', placeholder: 'name@example.com', required: true });
  const name = h('input', { class: 'ch-input', placeholder: 'Optional' });
  const role = h('select', { class: 'ch-select' }, roles.map((r) => h('option', { value: r, selected: r === 'cook' }, labels[r])));
  return h('form', { onsubmit: async (e) => {
    e.preventDefault();
    try {
      const r = await api('POST', `/api/v1/households/${x.id}/members`, { email: email.value.trim(), name: name.value.trim(), role: role.value });
      const msg = h('textarea', { rows: 6, readonly: true }, r.message);
      await dialog('Invited', h('div', null, h('p', null, 'Satchel doesn\'t send emails. Send them this message yourself:'), msg, r.accessNote ? h('p', { class: 'ch-callout warn' }, r.accessNote) : null,
        h('button', { type: 'button', class: 'btn small', onclick: () => navigator.clipboard.writeText(r.message).then(() => toast('Copied')) }, icon('copy'), 'Copy')), [{ label: 'Done', value: true, primary: true }]);
      done();
    } catch (er) { fail(er); }
  } }, h('div', { class: 'ch-grid3' }, field('Email', email), field('Name', name), field('Role', role)), h('button', { type: 'submit', class: 'btn primary' }, 'Invite'));
}

// ---------- Phones ----------

async function phones(body) {
  const { devices } = await api('GET', '/api/v1/devices');
  body.replaceChildren(card('Phones',
    h('p', { class: 'muted small' }, 'Link the Satchel iPhone app by scanning a code. Each phone gets its own key that you can take back here.'),
    devices.length ? h('div', { class: 'ch-table' }, devices.map((d) => h('div', { class: 'ch-trow' }, h('span', { class: 'ch-grow' }, d.name, h('span', { class: 'muted small' }, ` linked ${ago(d.createdAt)}${d.usedAt ? `, used ${ago(d.usedAt)}` : ''}`)),
      h('button', { type: 'button', class: 'btn ghost small', onclick: async () => { if (await confirm(`Unlink ${d.name}?`, 'The app on that phone stops working until it is linked again.', { ok: 'Unlink', danger: true })) { await api('DELETE', `/api/v1/devices/${d.id}`).catch(fail); phones(body); } } }, 'Unlink')))) : h('p', { class: 'muted' }, 'No phones linked.'),
    h('button', { type: 'button', class: 'btn primary', onclick: async () => {
      const name = await prompt('Link a phone', { label: 'Phone name', value: 'iPhone', ok: 'Make a code' });
      if (!name) return;
      try {
        const out = await api('POST', '/api/v1/devices', { name });
        const { default: qrcode } = await import('/assets/vendor/qrcode-generator.2.0.4.js');
        const qr = qrcode(0, 'M');
        qr.addData(out.pair);
        qr.make();
        const box = h('div', { class: 'ch-qr' });
        box.innerHTML = qr.createSvgTag({ cellSize: 5, margin: 4, scalable: true });
        await dialog('Scan with the Satchel app', h('div', null, h('p', { class: 'muted small' }, `Open Satchel on ${name} and tap Scan link code. The code works once and is only shown now.`), box,
          h('details', null, h('summary', { class: 'small' }, 'Can\'t scan? Copy the code'), h('div', { class: 'ch-row' }, h('input', { class: 'ch-input ch-grow', readonly: true, value: out.pair }), h('button', { type: 'button', class: 'btn small', onclick: () => navigator.clipboard.writeText(out.pair).then(() => toast('Copied')) }, 'Copy')))), [{ label: 'Done', value: true, primary: true }]);
        phones(body);
      } catch (e) { fail(e); }
    } }, icon('plus'), 'Link a phone')));
}

// ---------- API tokens ----------

async function apiTab(body) {
  const { tokens } = await api('GET', '/api/v1/tokens');
  const names = Object.fromEntries(state.me.households.map((x) => [x.id, x.name]));
  body.replaceChildren(
    card('Home Assistant',
      h('p', null, 'Satchel speaks the same API as Mealie, so Home Assistant\'s Mealie integration works with it:'),
      h('ol', null,
        h('li', null, 'Make a token below.'),
        h('li', null, 'In Home Assistant: Settings > Devices and services > Add integration > Mealie.'),
        h('li', null, 'Host: ', h('code', null, location.origin), '. API token: the token. Leave "Verify SSL" on.')),
      h('p', { class: 'muted small' }, 'You get today\'s meals as calendars and to-do lists for shopping, and can add to the meal plan or a list from Home Assistant. Each token is tied to one household.')),
    card('API tokens',
      tokens.length ? h('div', { class: 'ch-table' }, tokens.map((t) => h('div', { class: 'ch-trow' }, h('span', { class: 'ch-grow' }, t.name, h('span', { class: 'muted small' }, ` · ${names[t.household] || t.household} · made ${ago(t.created_at)}${t.used_at ? `, used ${ago(t.used_at)}` : ', not used yet'}`)),
        h('button', { type: 'button', class: 'btn ghost small', onclick: async () => { if (await confirm(`Delete ${t.name}?`, 'Anything using it stops working.', { ok: 'Delete', danger: true })) { await api('DELETE', `/api/v1/tokens/${t.id}`).catch(fail); apiTab(body); } } }, 'Delete')))) : h('p', { class: 'muted' }, 'No tokens yet.'),
      h('button', { type: 'button', class: 'btn primary', onclick: async () => {
        const n = h('input', { class: 'ch-input', value: 'Home Assistant' });
        const hsel = h('select', { class: 'ch-select' }, state.me.households.filter((x) => canIn(x.id, 'cook')).map((x) => h('option', { value: x.id, selected: x.id === state.household }, x.name)));
        const v = await dialog('New API token', h('div', null, field('Name', n), field('Household', hsel)), [{ label: 'Cancel', value: null }, { label: 'Make token', primary: true, value: () => ({ name: n.value.trim(), household: hsel.value }) }]);
        if (!v) return;
        try {
          const r = await api('POST', '/api/v1/tokens', v);
          await dialog('Your token', h('div', null, h('p', null, 'Copy it now: Satchel only shows it once.'), h('div', { class: 'ch-row' }, h('input', { class: 'ch-input ch-grow', readonly: true, value: r.token }), h('button', { type: 'button', class: 'btn small', onclick: () => navigator.clipboard.writeText(r.token).then(() => toast('Copied')) }, 'Copy'))), [{ label: 'Done', value: true, primary: true }]);
          apiTab(body);
        } catch (e) { fail(e); }
      } }, icon('plus'), 'New token')));
}

// ---------- Webhooks ----------

async function webhooks(body) {
  const x = hh();
  const { webhooks: list } = await api('GET', `/api/v1/webhooks?household=${x.id}`);
  const row = (w) => {
    const name = h('input', { class: 'ch-input', value: w.name });
    const url = h('input', { class: 'ch-input ch-grow', value: w.url, placeholder: 'https://…' });
    const time = h('input', { type: 'time', class: 'ch-input', value: w.time });
    const on = h('input', { type: 'checkbox', checked: !!w.enabled });
    return h('div', { class: 'ch-card ch-set' },
      h('div', { class: 'ch-row' }, name, url, time, h('label', { class: 'ch-inline' }, on, 'On')),
      h('div', { class: 'ch-row' }, w.last_sent ? h('span', { class: 'muted small' }, `Last sent for ${w.last_sent}`) : null, h('span', { class: 'ch-grow' }),
        h('button', { type: 'button', class: 'btn small', onclick: async () => { try { const r = await api('POST', `/api/v1/webhooks/${w.id}/test`, {}); toast(`Sent: ${r.status}`); } catch (e) { fail(e); } } }, 'Send a test'),
        h('button', { type: 'button', class: 'btn small primary', onclick: async () => { try { await api('PUT', `/api/v1/webhooks/${w.id}`, { name: name.value, url: url.value.trim(), time: time.value, enabled: on.checked }); toast('Saved'); } catch (e) { fail(e); } } }, 'Save'),
        h('button', { type: 'button', class: 'icon-btn small', title: 'Delete', onclick: async () => { await api('DELETE', `/api/v1/webhooks/${w.id}`).catch(fail); webhooks(body); } }, icon('trash'))));
  };
  body.replaceChildren(
    h('p', { class: 'muted' }, `Each day at the set time (${(x.settings && x.settings.timezone) || 'Australia/Melbourne'}), Satchel posts that day's meal plan as JSON to the address. Handy for Home Assistant automations or a kitchen display.`),
    ...list.map(row),
    h('button', { type: 'button', class: 'btn primary', onclick: async () => {
      const u = await prompt('New webhook', { label: 'Address (https://)', placeholder: 'https://ha.example.com/api/webhook/…', ok: 'Add' });
      if (!u) return;
      try { await api('POST', '/api/v1/webhooks', { household: x.id, url: u, name: 'Webhook', time: '08:00' }); webhooks(body); } catch (e) { fail(e); }
    } }, icon('plus'), 'Add a webhook'));
}

// ---------- Import ----------

async function importTab(body) {
  const x = hh();
  const log = h('div', { class: 'ch-log' });
  const say = (t, cls) => { log.append(h('div', { class: cls || '' }, t)); log.scrollTop = log.scrollHeight; };
  const status = h('div', { class: 'muted' });
  const file = h('input', { type: 'file', accept: '.zip,.paprikarecipes,.json,.csv,.html,.htm', hidden: true });
  let busy = false;
  file.addEventListener('change', async () => {
    const f = file.files[0];
    file.value = '';
    if (!f || busy) return;
    busy = true;
    log.replaceChildren();
    const { readImport, runImport, describe } = await import('./importers.js');
    try {
      const b = await readImport(f, (t) => { status.textContent = t; });
      status.textContent = '';
      const ok = await confirm('Import?', `${f.name} has ${describe(b) || 'nothing Satchel can use'}. It goes into ${x.name}. Running the same import again updates what came across before; it doesn't make copies.`, { ok: 'Import' });
      if (!ok) { busy = false; return; }
      say(`Importing ${f.name}…`);
      const r = await runImport(b, { household: x.id, api, progress: (t) => { status.textContent = t; }, shrink: (blob) => shrink(blob, 1600) });
      status.textContent = '';
      say(`Done: ${Object.entries(r.totals).filter(([, n]) => n).map(([k, n]) => `${n} ${k}`).join(', ')}.`, 'ok');
      for (const w of r.warnings.slice(0, 50)) say(w, 'warn');
      if (r.warnings.length > 50) say(`…and ${r.warnings.length - 50} more notes.`, 'warn');
      await refresh();
    } catch (e) { status.textContent = ''; say(e.message || String(e), 'warn'); }
    busy = false;
  });
  body.replaceChildren(
    card('From Mealie',
      h('ol', null,
        h('li', null, 'In Mealie, open Settings > Backups (admin) and press Create. Download the zip.'),
        h('li', null, 'Choose that zip here. Satchel reads it on this device, then sends it over in small batches.')),
      h('p', { class: 'muted small' }, 'Comes across: recipes with pictures and files, ingredients, units, aisles (labels), categories, tags, tools, cookbooks, meal plans and rules, shopping lists, comments, the timeline, and everyone\'s ratings and favourites (matched by email when they join). Not copied: Mealie users and passwords, group and server settings.'),
      h('button', { type: 'button', class: 'btn primary', onclick: () => file.click() }, icon('upload'), 'Choose a Mealie backup')),
    card('From other apps',
      h('ul', null,
        h('li', null, h('b', null, 'Paprika: '), 'Export > All recipes (.paprikarecipes).'),
        h('li', null, h('b', null, 'Tandoor: '), 'Import / Export > Export, format Default (a zip).'),
        h('li', null, h('b', null, 'Nextcloud Cookbook: '), 'download the Recipes folder as a zip.'),
        h('li', null, h('b', null, 'Plan to Eat: '), 'Settings > Export recipes (CSV).'),
        h('li', null, h('b', null, 'Recipe Keeper, Copy Me That and others: '), 'their HTML export (a zip of web pages) or schema.org JSON.'),
        h('li', null, h('b', null, 'Satchel: '), 'a Satchel export file (JSON).')),
      h('button', { type: 'button', class: 'btn', onclick: () => file.click() }, icon('upload'), 'Choose a file')),
    file, status, log);
}

// ---------- Export ----------

async function exportTab(body) {
  body.replaceChildren(card('Export',
    h('p', null, 'Everything in the library (recipes, ingredients, units, organisers, cookbooks) as one JSON file. Pictures stay in Satchel; Kennel\'s weekly backup keeps a copy of them.'),
    h('button', { type: 'button', class: 'btn primary', onclick: async () => {
      try {
        const res = await api('GET', '/api/v1/export', undefined, { raw: true });
        download(`chow-${new Date().toISOString().slice(0, 10)}.json`, await res.blob());
      } catch (e) { fail(e); }
    } }, icon('download'), 'Download everything')),
  card('One recipe', h('p', { class: 'muted' }, 'Open a recipe and use … > Download to get it as JSON (schema.org), or Print for paper.')));
}

export { sync };
