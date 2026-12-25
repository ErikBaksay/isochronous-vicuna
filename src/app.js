/* ---------- App ---------- */
const DEMO = location.hash === '#demo';
const $ = s => document.querySelector(s);
const el = (t, a = {}, ...kids) => {
  const n = document.createElement(t);
  for (const [k, v] of Object.entries(a)) { if (k.startsWith('on')) n.addEventListener(k.slice(2), v); else if (typeof v === 'boolean') n[k] = v; else n.setAttribute(k, v); }
  n.append(...kids.flat().filter(x => x !== null && x !== undefined && x !== false)); return n;
};
const svg = (t, a = {}, ...kids) => { const n = document.createElementNS('http://www.w3.org/2000/svg', t); for (const k in a) n.setAttribute(k, a[k]); n.append(...kids); return n; };
const clockText = u => new Date(u * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
const dateText = u => new Date(u * 1000).toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' });
const span = s => { const m = Math.round(s / 60); return `${Math.floor(m / 60)} h ${m % 60} min`; };
const num = (v, d = 0) => v === null || v === undefined || Number.isNaN(v) ? null : v.toFixed(d);

/* ---------- Storage: this browser only ---------- */
const DB = {
  open() {
    return this.p ||= new Promise((res, rej) => {
      const r = indexedDB.open(DEMO ? 'ring-demo' : 'ring', 1);
      r.onupgradeneeded = () => { const d = r.result; d.createObjectStore('meta'); d.createObjectStore('events', { keyPath: ['pid', 'ds', 'tag', 'h'] }); d.createObjectStore('anchors', { keyPath: ['pid', 'ds'] }); d.createObjectStore('nights', { keyPath: ['pid', 'day'] }); };
      r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
    });
  },
  async tx(stores, mode, fn) {
    const d = await this.open();
    return new Promise((res, rej) => { const t = d.transaction(stores, mode); const out = fn(t); t.oncomplete = () => res(out instanceof IDBRequest ? out.result : out); t.onerror = t.onabort = () => rej(t.error || new Error('Could not save on this device.')); });
  },
  get(k) { return this.tx('meta', 'readonly', t => t.objectStore('meta').get(k)); },
  set(k, v) { return this.tx('meta', 'readwrite', t => { t.objectStore('meta').put(v, k); }); },
  all(s, pid, from = 0) { return this.tx(s, 'readonly', t => t.objectStore(s).getAll(IDBKeyRange.bound([pid, from], [pid, []]))); },
  wipe() { return new Promise((res, rej) => { this.p?.then(d => d.close()); this.p = null; const r = indexedDB.deleteDatabase(DEMO ? 'ring-demo' : 'ring'); r.onsuccess = () => res(); r.onerror = () => rej(r.error); r.onblocked = () => rej(new Error('Close other tabs with this app and try again.')); }); },
};

/* ---------- Bluetooth ---------- */
const within = (p, ms, text) => Promise.race([p, sleep(ms).then(() => { throw new Error(text); })]);
async function pickRing(showAll) {
  const base = { optionalServices: [SVC] };
  if (showAll) return navigator.bluetooth.requestDevice({ acceptAllDevices: true, ...base });
  const filters = [{ services: [SVC] }, { namePrefix: 'Oura' }];
  try { return await navigator.bluetooth.requestDevice({ filters: [...filters, { manufacturerData: [{ companyIdentifier: COMPANY }] }], ...base }); }
  catch (e) { if (!(e instanceof TypeError)) throw e; return navigator.bluetooth.requestDevice({ filters, ...base }); }
}
class BleLink {
  constructor(device) { this.device = device; this.onframe = () => {}; }
  /* The first secured access makes Android ask to pair, and that access can fail. So each step is retried. */
  async open() {
    let last;
    for (let attempt = 1; attempt <= 4; attempt++) {
      try {
        log(`bluetooth: connecting, attempt ${attempt}`);
        const g = await within(this.device.gatt.connect(), 25000, 'The ring did not answer. Move it closer and make sure no other phone is connected to it.');
        const chars = await within((async () => (await g.getPrimaryService(SVC)).getCharacteristics())(), 20000, 'The ring connected but did not list its services.');
        this.out = chars.find(c => c.uuid === CHR_WRITE);
        if (!this.out) throw new Error('This device is not an Oura ring this app understands.');
        let heard = 0;
        for (const c of chars.filter(c => c.properties.notify || c.properties.indicate)) {
          c.addEventListener('characteristicvaluechanged', this.recv ||= e => { const v = e.target.value; this.onframe(new Uint8Array(v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength))); });
          /* Do not disconnect on the first failure: Android may still be showing its pairing request. */
          const main = c.uuid.startsWith('98ed0003');
          for (let i = 1; ; i++) {
            try { await within(c.startNotifications(), 40000, 'Pairing was not confirmed.'); heard++; break; }
            catch (e) { log(`bluetooth: channel ${c.uuid.slice(4, 8)} failed: ${e.message}`); if (!main) break; if (i >= 8 || !g.connected) throw e; say('Waiting for pairing. Accept the request if Android shows one, also check the notifications.'); await sleep(3000); }
          }
        }
        if (!heard) throw new Error('The ring offers no reply channel.');
        log(`bluetooth: connected, ${heard} channels`);
        return;
      } catch (e) { last = e; log(`bluetooth: ${e.name}: ${e.message}`); try { this.device.gatt.disconnect(); } catch { /* not connected */ } await sleep(1200 * attempt); }
    }
    throw last;
  }
  async write(b) {
    for (let i = 0; ; i++) {
      try { return await (this.out.properties.write ? this.out.writeValueWithResponse(b) : this.out.writeValueWithoutResponse(b)); }
      catch (e) { log(`bluetooth: send failed: ${e.message}`); if (i >= 2 || !this.device.gatt.connected) throw e; await sleep(1500); }
    }
  }
  close() { this.device.gatt.disconnect(); }
}

/* ---------- State ---------- */
const S = { cfg: null, ring: null, link: null, device: null, busy: '', live: null, bpm: null, info: {}, modes: {}, data: null, nights: [], step: 1, draft: null, showAll: false, saved: false };
const lines = [];
/* The log holds step names and results only. Never the key, the challenge, the serial or any health value. */
function log(t) { lines.push(`${new Date().toLocaleTimeString([], { hour12: false })} ${t}`); if (lines.length > 600) lines.shift(); const p = $('#log'); if (p) p.textContent = lines.join('\n'); }
function say(t, bad) { const m = $('#msg'); m.textContent = t || ''; m.className = t ? (bad ? 'on bad' : 'on') : ''; }

const HELP = {
  NotFoundError: 'No ring was chosen. If it was not in the list, use “Show all Bluetooth devices”.',
  NotAllowedError: 'Bluetooth was blocked. Allow it for this page in Chrome, and allow Location for Chrome in Android settings.',
  SecurityError: 'This page is not allowed to use Bluetooth. Open it at its https address in Chrome.',
  NetworkError: 'The Bluetooth connection failed. Put the ring on its charger next to the tablet and try again.',
};
async function run(name, fn) {
  if (S.busy) return;
  S.busy = name; say(name + '…'); render();
  let lock; try { lock = await navigator.wakeLock?.request('screen'); } catch { /* optional */ }
  try { const t = await fn(); say(t || ''); }
  catch (e) { log(`failed: ${e.name}: ${e.message}`); say(HELP[e.name] || e.message, true); }
  finally { lock?.release?.(); S.busy = ''; render(); }
}

async function connect() {
  if (S.ring) return S.ring;
  let link;
  if (DEMO) link = S.link || new SimRing({ key: S.cfg && unhex(S.cfg.key), delay: 5 });
  else {
    if (!S.device) {
      S.device = await pickRing(S.showAll);
      S.device.addEventListener('gattserverdisconnected', () => { log('bluetooth: disconnected'); S.live?.abort(); S.ring?.drop(); S.ring = S.link = null; if (!S.busy) render(); });
    }
    link = new BleLink(S.device); await link.open();
  }
  S.link = link;
  return S.ring = new Ring(link, log, DEMO ? 300 : 1500);
}

/* ---------- Setup ---------- */
const setupConnect = () => run('Connecting to the ring', async () => {
  const ring = await connect();
  const fw = await ring.firmware(); log(`ring: firmware ${fw}`);
  if (!fw) throw new Error('Connected, but the ring did not reply. Try again with the ring on its charger.');
  S.info.fw = fw;
  if (!S.draft) { S.draft = { pid: Date.now(), key: hex(crypto.getRandomValues(new Uint8Array(16))) }; await DB.set('draft', S.draft); }
  S.step = 2; return 'Connected. Save the key before you go on.';
});
const setupInstall = () => run('Installing the key', async () => {
  const ring = await connect(), key = unhex(S.draft.key);
  const st = await ring.installKey(key);
  if (st) throw new Error(`The ring refused the key (status ${st}). It probably already has one. Factory reset the ring, then connect again.`);
  await ring.login(key);
  await adopt(S.draft);
  for (const f of [F.DAY_HR, F.SPO2, F.REST_HR]) if (await ring.mode(f) === 0) await ring.setMode(f, 1);
  return sync(ring);
});
async function adopt(d) { S.cfg = { pid: d.pid, key: d.key, cursor: 0, last: null }; await DB.set('cfg', S.cfg); await DB.set('draft', null); S.draft = null; S.step = 1; navigator.storage?.persist?.().then(ok => log(`storage: protected ${ok}`)); }
function useKey(text) {
  const k = text.replace(/[^0-9a-fA-F]/g, '').toLowerCase();
  if (k.length !== 32) return say('A ring key has 32 characters, 0 to 9 and a to f.', true);
  run('Checking the key', async () => { const ring = await connect(); await ring.login(unhex(k)); await adopt({ pid: Date.now(), key: k }); return sync(ring); });
}

/* ---------- Sync ---------- */
async function sync(ring) {
  const { cfg } = S;
  await ring.openStream();
  if (await ring.setTime() === undefined) log('set clock: no confirmation');
  S.info.fw ||= await ring.firmware(); S.info.battery = await ring.battery();
  await ring.one(REQ.flush(), 0x29, 'sleep analysis');
  for (const f of [F.DAY_HR, F.SPO2, F.REST_HR]) S.modes[f] = await ring.mode(f);
  let top = 0; const seen = {}, now = () => Math.floor(Date.now() / 1000);
  const { total } = await ring.drain(cfg.cursor, async (events, next, left, sum) => {
    for (const e of events) { seen[e.tag] = (seen[e.tag] || 0) + 1; top = Math.max(top, e.ds); }
    await DB.tx(['events', 'anchors', 'meta'], 'readwrite', t => {
      for (const e of events) {
        t.objectStore('events').put({ pid: cfg.pid, ds: e.ds, tag: e.tag, h: hex(e.b) });
        const u = decode(e.tag, e.b)?.unix;
        if (u > 1.7e9 && u < now() + 86400) t.objectStore('anchors').put({ pid: cfg.pid, ds: e.ds, unix: u });
      }
      cfg.cursor = next; t.objectStore('meta').put(cfg, 'cfg');
    });
    say(`Reading the ring: ${sum} records, ${Math.ceil(left / 1024)} KB left…`);
  });
  if (total && !seen[0x42]) await DB.tx('anchors', 'readwrite', t => { t.objectStore('anchors').put({ pid: cfg.pid, ds: top, unix: now() }); });
  cfg.last = now(); cfg.battery = S.info.battery; cfg.fw = S.info.fw; await DB.set('cfg', cfg);
  log(`history: ${total} new. ${Object.entries(seen).map(([t, n]) => `0x${(+t).toString(16)}×${n}`).join(' ')}`);
  await load();
  return total ? `Synced. ${total} new records.` : 'Synced. Nothing new on the ring.';
}
const doSync = () => run('Syncing', async () => { S.live?.abort(); const ring = await connect(); await ring.login(unhex(S.cfg.key)); return sync(ring); });

async function load() {
  const { pid, cursor } = S.cfg;
  const rows = await DB.all('events', pid, Math.max(0, cursor - 3.5 * 864000));
  const clock = makeClock(await DB.all('anchors', pid));
  S.data = analyse(rows.map(r => ({ ds: r.ds, tag: r.tag, b: unhex(r.h) })), clock);
  await DB.tx('nights', 'readwrite', t => { for (const n of S.data.nights) t.objectStore('nights').put({ pid, ...n }); });
  S.nights = (await DB.all('nights', pid)).sort((a, b) => b.end - a.end);
}

/* ---------- Live heart rate ---------- */
async function toggleLive() {
  if (S.live) { S.live.abort(); return; }
  if (S.busy) return;
  const ac = S.live = new AbortController(); S.bpm = null; render(); say('Starting. Wear the ring and keep your hand still…');
  const last = [];
  try {
    const fresh = !S.ring, ring = await connect(); if (fresh) await ring.login(unhex(S.cfg.key));
    const stop = setTimeout(() => { if (S.bpm === null) say('No pulse yet. The ring must be on your finger, sensors on the palm side.'); }, 25000);
    await ring.live(b => { last.push(b.ibi); if (last.length > 5) last.shift(); if (S.bpm === null) say(''); S.bpm = Math.round(60000 / median(last)); center(S.bpm, 'bpm, live'); }, ac.signal);
    clearTimeout(stop); say('');
  } catch (e) { log(`failed: ${e.name}: ${e.message}`); say(HELP[e.name] || e.message, true); }
  finally { S.live = null; S.bpm = null; render(); }
}

/* ---------- Files ---------- */
function save(name, text, type = 'text/plain') { const a = el('a', { href: URL.createObjectURL(new Blob([text], { type })), download: name }); document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 60000); }
async function copy(text, what) { try { await navigator.clipboard.writeText(text); say(`${what} copied.`); return true; } catch { say(`Could not copy the ${what.toLowerCase()}. Use the file instead.`, true); return false; } }
const exportAll = () => run('Preparing the file', async () => {
  const rows = await DB.all('events', S.cfg.pid), clock = makeClock(await DB.all('anchors', S.cfg.pid));
  save(`ring-data-${dayId(Date.now() / 1000)}.csv`, 'time_utc,ring_time,type,bytes\n' + rows.map(r => { const t = clock(r.ds); return `${t ? new Date(t * 1000).toISOString() : ''},${r.ds},0x${r.tag.toString(16)},${r.h}`; }).join('\n'), 'text/csv');
  return `${rows.length} records exported.`;
});

/* ---------- Drawing ---------- */
const center = (big, small) => { const m = $('.mid'); if (m) { m.children[0].textContent = big; m.children[1].textContent = small; } };
function dial() {
  const now = Date.now() / 1000, pts = (S.data?.hr || []).filter(([t]) => t > now - 86400 && t <= now + 300);
  const C = 220, R0 = 112, R1 = 184, lo = 40, hi = Math.max(120, Math.ceil(Math.max(0, ...pts.map(p => p[1])) / 20) * 20);
  const ang = t => { const d = new Date(t * 1000); return ((d.getHours() * 60 + d.getMinutes()) / 1440) * 2 * Math.PI + Math.PI / 2; }; /* noon on top, midnight at the bottom */
  const rad = v => R0 + (Math.min(hi, Math.max(lo, v)) - lo) / (hi - lo) * (R1 - R0);
  const xy = (a, r) => [C + r * Math.cos(a), C + r * Math.sin(a)].map(n => n.toFixed(1));
  const s = svg('svg', { viewBox: '0 0 440 440', role: 'img', 'aria-label': pts.length ? `Heart rate over the last 24 hours, from ${Math.round(Math.min(...pts.map(p => p[1])))} to ${Math.round(Math.max(...pts.map(p => p[1])))} bpm` : 'Heart rate over the last 24 hours, no data yet' });
  s.append(svg('circle', { cx: C, cy: C, r: (R0 + R1) / 2, fill: 'none', stroke: 'var(--panel)', 'stroke-width': R1 - R0 + 16 }));
  const marks = [];
  for (let v = 60; v < hi; v += 40) { const r = rad(v), t = svg('text', { x: C, y: C - r + 4, 'text-anchor': 'middle', class: 'halo' }); t.textContent = v; s.append(svg('circle', { cx: C, cy: C, r, fill: 'none', stroke: 'var(--line)' })); marks.push(t); }
  const n = S.nights[0];
  if (n && n.end > now - 86400) {
    const a = ang(n.start), b = ang(n.end), R = R1 + 14, big = (b - a + 2 * Math.PI) % (2 * Math.PI) > Math.PI ? 1 : 0;
    s.append(svg('path', { d: `M${xy(a, R)}A${R} ${R} 0 ${big} 1 ${xy(b, R)}`, fill: 'none', stroke: 'var(--night)', 'stroke-width': 7, 'stroke-linecap': 'round' }));
  }
  let d = '', prev = 0;
  for (const [t, v] of pts) { d += (t - prev > 1300 ? 'M' : 'L') + xy(ang(t), rad(v)); prev = t; }
  if (d) s.append(svg('path', { d, fill: 'none', stroke: 'var(--pulse)', 'stroke-width': 2.5, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }));
  s.append(...marks);
  const [x1, y1] = xy(ang(now), R0 - 6), [x2, y2] = xy(ang(now), R1 + 6); s.append(svg('line', { x1, y1, x2, y2, stroke: 'var(--ink)', 'stroke-width': 2 }));
  for (const [h, x, y, anchor] of [['12', C, 13, 'middle'], ['18', 440, C + 5, 'end'], ['00', C, 438, 'middle'], ['06', 0, C + 5, 'start']]) { const t = svg('text', { x, y, 'text-anchor': anchor }); t.textContent = h; s.append(t); }
  const dot = svg('circle', { r: 6, fill: 'var(--pulse)', stroke: 'var(--panel)', 'stroke-width': 2, visibility: 'hidden' }); s.append(dot);
  const last = pts.at(-1), rest = () => { dot.setAttribute('visibility', 'hidden'); if (S.live) center(S.bpm ?? '–', S.bpm ? 'bpm, live' : 'waiting for a pulse'); else if (last) center(Math.round(last[1]), `bpm at ${clockText(last[0])}`); else center('–', 'no heart rate yet'); };
  const touch = e => {
    if (!pts.length || S.live) return; const b = s.getBoundingClientRect(), x = (e.clientX - b.left) / b.width * 440 - C, y = (e.clientY - b.top) / b.height * 440 - C;
    if (Math.hypot(x, y) < 80) return rest();
    const a = Math.atan2(y, x); let best, gap = 9; for (const p of pts) { const g = Math.abs(((ang(p[0]) - a + 5 * Math.PI) % (2 * Math.PI)) - Math.PI); if (g < gap) { gap = g; best = p; } }
    const [px, py] = xy(ang(best[0]), rad(best[1])); dot.setAttribute('cx', px); dot.setAttribute('cy', py); dot.setAttribute('visibility', 'visible'); center(Math.round(best[1]), `bpm at ${clockText(best[0])}`);
  };
  s.addEventListener('pointermove', touch); s.addEventListener('pointerdown', touch); s.addEventListener('pointerleave', rest);
  const hours = new Map(); for (const [t, v] of pts) { const h = Math.floor(t / 3600) * 3600; if (!hours.has(h)) hours.set(h, []); hours.get(h).push(v); }
  const box = el('div', {}, el('div', { class: 'dial' + (S.live ? ' live' : '') }, s, el('div', { class: 'mid' }, el('b'), el('span'))),
    el('div', { class: 'center' }, el('button', { onclick: toggleLive, disabled: !!S.busy }, S.live ? 'Stop measuring' : 'Measure heart rate now')),
    pts.length ? el('details', {}, el('summary', { class: 'small' }, 'Heart rate by hour'), el('div', { class: 'scroll' }, el('table', {}, el('tr', {}, ['Hour', 'Lowest', 'Typical', 'Highest'].map(h => el('th', {}, h))), [...hours].map(([h, v]) => el('tr', {}, el('td', {}, clockText(h)), [Math.min(...v), median(v), Math.max(...v)].map(x => el('td', {}, num(x)))))))) : null);
  queueMicrotask(rest); return box;
}
function night() {
  const n = S.nights[0], box = el('div', {});
  if (!n) { box.append(el('h2', {}, 'No night recorded yet'), el('p', { class: 'mute' }, 'Wear the ring to bed, then sync in the morning. Heart rate should appear after the ring has been on your finger for a few minutes and you sync again.')); return box; }
  const rows = [['Lowest heart rate', num(n.low), 'bpm'], ['Average heart rate', num(n.avg), 'bpm'], ['Heart rate variability', num(n.hrv), 'ms'], ['Breathing', num(n.breath, 1), 'per min'], ['Skin temperature', num(n.temp, 1), '°C'], ['Blood oxygen, estimate', num(n.spo2), '%']];
  box.append(el('h2', {}, `Night to ${dateText(n.end)}`), el('p', { class: 'big' }, span(n.end - n.start)), el('p', { class: 'mute' }, `In bed ${clockText(n.start)} to ${clockText(n.end)}${n.source === 'estimate' ? ', estimated from sleep readings' : ''}`),
    el('dl', {}, rows.map(([a, v, u]) => el('div', {}, el('dt', {}, a), el('dd', {}, v === null ? 'No data' : `${v} ${u}`)))));
  const mid = new Date(); mid.setHours(0, 0, 0, 0); const met = S.data?.met.filter(([t]) => t * 1000 >= +mid) || [];
  if (met.length) box.append(el('dl', {}, el('div', {}, el('dt', {}, 'Active today'), el('dd', {}, `${met.filter(m => m[1] >= 3).length} min`))));
  return box;
}
function setup() {
  const can = DEMO || navigator.bluetooth, d = S.draft, at = S.step;
  const keyBox = el('input', { class: 'key', 'aria-label': 'Ring key', placeholder: '32 characters', autocomplete: 'off', spellcheck: 'false' });
  return el('div', {}, el('h1', {}, 'Set up your ring'),
    can ? el('p', { class: 'mute' }, 'Everything stays in this browser. The page cannot send data anywhere.') : el('p', {}, 'This browser cannot use Bluetooth. Open this page in Chrome on your Android tablet or phone. On an iPhone you can only look around with demo data.'),
    el('ol', { class: 'steps' },
      el('li', { class: at > 1 ? 'done' : '' }, el('h3', {}, 'Connect'), el('p', { class: 'mute' }, 'Put the ring on its charger next to this device. Turn on Bluetooth and Location. Accept the pairing request if Android shows one.'),
        el('div', { class: 'row' }, el('button', { class: at === 1 ? 'main' : '', onclick: () => { S.showAll = false; setupConnect(); }, disabled: !can || !!S.busy || at > 1 }, 'Connect ring'), at === 1 && el('button', { class: 'plain', disabled: !can || !!S.busy, onclick: () => { S.showAll = true; S.device = null; setupConnect(); } }, 'Show all Bluetooth devices'))),
      el('li', { class: at < 2 ? 'wait' : S.saved ? 'done' : '' }, el('h3', {}, 'Save your ring key'), el('p', { class: 'mute' }, 'This key unlocks your ring. If you lose it, you have to factory reset the ring. Keep the file private.'),
        el('div', { class: 'row' }, el('button', { class: at === 2 && !S.saved ? 'main' : '', disabled: at < 2, onclick: () => { save('ring-key.txt', d.key + '\n'); S.saved = true; render(); } }, 'Save key file'), el('button', { disabled: at < 2, onclick: async () => { if (await copy(d.key, 'Key')) { S.saved = true; render(); } } }, 'Copy key'))),
      el('li', { class: at < 2 || !S.saved ? 'wait' : '' }, el('h3', {}, 'Install the key'), el('p', { class: 'mute' }, 'Only works on a new or factory reset ring. Afterwards the Oura app cannot use the ring until you factory reset it.'),
        el('div', { class: 'row' }, el('button', { class: S.saved ? 'main' : '', disabled: at < 2 || !S.saved || !!S.busy, onclick: setupInstall }, 'Install key and sync')))),
    el('details', {}, el('summary', {}, 'Use a key I already have'), el('div', { class: 'row' }, keyBox, el('button', { disabled: !can || !!S.busy, onclick: () => useKey(keyBox.value) }, 'Connect with this key'))),
    !DEMO && el('button', { class: 'plain', onclick: () => { location.hash = '#demo'; location.reload(); } }, 'Look around with demo data'), logBox());
}
const logBox = () => el('details', {}, el('summary', {}, 'Connection log'), el('p', { class: 'mute small' }, 'Has no key, serial number or health values, so it is safe to share when something fails.'), el('pre', { id: 'log' }, lines.join('\n')), el('button', { onclick: () => copy(lines.join('\n'), 'Log') }, 'Copy log'));
function home() {
  const c = S.cfg, names = { [F.DAY_HR]: 'Heart rate during the day', [F.SPO2]: 'Blood oxygen at night', [F.REST_HR]: 'Resting heart rate' };
  return el('div', {},
    el('header', {}, el('div', {}, el('h1', {}, 'Ring'), el('p', { class: 'mute' }, [c.battery != null && `Battery ${c.battery}%`, c.last ? `synced ${dateText(c.last)}, ${clockText(c.last)}` : 'not synced yet'].filter(Boolean).join(', '))),
      el('button', { class: 'main', onclick: doSync, disabled: !!S.busy || !!S.live }, S.ring ? 'Sync now' : 'Connect and sync')),
    el('div', { class: 'top' }, dial(), night()),
    S.nights.length > 1 && el('section', {}, el('h2', {}, 'Earlier nights'), el('div', { class: 'scroll' }, el('table', {}, el('tr', {}, ['Night to', 'In bed', 'Lowest', 'Variability', 'Temp'].map(h => el('th', {}, h))),
      S.nights.slice(1, 31).map(n => el('tr', {}, el('td', {}, dateText(n.end)), el('td', {}, span(n.end - n.start)), el('td', {}, n.low === null ? '–' : `${num(n.low)} bpm`), el('td', {}, n.hrv === null ? '–' : `${num(n.hrv)} ms`), el('td', {}, n.temp === null ? '–' : `${num(n.temp, 1)} °C`)))))),
    el('section', {}, el('h2', {}, 'Your ring'),
      S.ring ? Object.entries(names).map(([f, n]) => el('label', { class: 'sw' }, n, el('input', { type: 'checkbox', checked: !!S.modes[f], disabled: S.modes[f] == null || !!S.busy || !!S.live, onchange: e => { const on = e.target.checked; run('Changing the sensor', async () => { const r = await S.ring.setMode(+f, on ? 1 : 0); S.modes[f] = await S.ring.mode(+f); if (r) throw new Error(`The ring refused the change (status ${r}).`); return `${n}: ${on ? 'on' : 'off'}.`; }); } }))) : el('p', { class: 'mute' }, 'Connect to change which sensors run.'),
      el('div', { class: 'row', style: 'margin-top:16px' }, el('button', { onclick: () => save('ring-key.txt', c.key + '\n') }, 'Save key file'), el('button', { onclick: exportAll, disabled: !!S.busy }, 'Export all data'),
        el('button', { class: 'plain', disabled: !!S.busy, onclick: async () => { if (confirm('Delete the ring key and all data from this browser? Without your saved key file you would have to factory reset the ring.')) { S.link?.close(); try { await DB.wipe(); location.reload(); } catch (e) { say(e.message, true); } } } }, 'Delete everything here')),
      el('p', { class: 'mute small', style: 'margin-top:12px' }, `Firmware ${c.fw || 'unknown'}. Not a medical device. Ring protocol from open_oura, MIT licence, © 2026 Thomas Marchand. Not affiliated with Oura.`), logBox()));
}
function render() {
  const open = [...document.querySelectorAll('details')].map(d => d.open), typed = $('input.key')?.value;
  $('#app').replaceChildren(S.cfg ? home() : setup());
  document.querySelectorAll('details').forEach((d, i) => { d.open = !!open[i]; }); if (typed && $('input.key')) $('input.key').value = typed;
}

(async () => {
  if (DEMO) $('#demo').hidden = false;
  $('#leave').addEventListener('click', () => { location.hash = ''; location.reload(); });
  try {
    if (DEMO) await DB.wipe().catch(() => {});
    S.cfg = await DB.get('cfg') || null; S.draft = await DB.get('draft') || null;
    if (DEMO && !new URLSearchParams(location.search).has('setup')) { await adopt({ pid: Date.now(), key: '00112233445566778899aabbccddeeff' }); render(); S.link = new SimRing({ key: unhex(S.cfg.key) }); await doSync(); return; }
    if (S.cfg) await load();
  } catch (e) { say(`Saved data could not be opened: ${e.message}`, true); }
  render();
})();
