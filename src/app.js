/* ---------- App ---------- */
/* #demo opens the demo, #demo=sick a certain scenario. The demo has its own storage and never touches the real one. */
const DEMO = location.hash.startsWith('#demo'), SCENE = Object.hasOwn(SCENES, location.hash.slice(6)) ? location.hash.slice(6) : 'steady', DEMO_NIGHTS = 14;
const $ = s => document.querySelector(s);
const el = (t, a = {}, ...kids) => {
  const n = document.createElement(t);
  for (const [k, v] of Object.entries(a)) { if (k.startsWith('on')) n.addEventListener(k.slice(2), v); else if (typeof v === 'boolean') n[k] = v; else n.setAttribute(k, v); }
  n.append(...kids.flat().filter(x => x !== null && x !== undefined && x !== false)); return n;
};
const svg = (t, a = {}, ...kids) => { const n = document.createElementNS('http://www.w3.org/2000/svg', t); for (const k in a) n.setAttribute(k, a[k]); n.append(...kids); return n; };
const clockText = u => new Date(u * 1000).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
const dateText = u => new Date(u * 1000).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' }).replace(',', '');
const span = s => { const m = Math.round(s / 60); return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')}`; };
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
  range(s, pid, a, b) { return this.tx(s, 'readonly', t => t.objectStore(s).getAll(IDBKeyRange.bound([pid, a], [pid, b], false, true))); },
  last(pid) { return this.tx('events', 'readonly', t => { const o = { ds: -1 }; t.objectStore('events').openKeyCursor(IDBKeyRange.bound([pid], [pid, []]), 'prev').onsuccess = e => { if (e.target.result) o.ds = e.target.result.key[1]; }; return o; }).then(o => o.ds); },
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
const S = { cfg: null, ring: null, link: null, device: null, busy: '', live: null, bpm: null, info: {}, modes: {}, hr: [], nights: [], days: {}, pids: [], tab: 'Today', day: null, pulse: new Map(), period: 'Week', open: new Set(), step: 1, draft: null, showAll: false, saved: false };
const lines = [];
/* The log holds step names and results only. Never the key, the challenge, the serial or any health value. */
function log(t) { lines.push(`${new Date().toLocaleTimeString('en-GB')} ${t}`); if (lines.length > 600) lines.shift(); const p = $('#log'); if (p) p.textContent = lines.join('\n'); }
function say(t, bad) { const m = $('#msg'); clearTimeout(say.t); m.textContent = t || ''; m.classList.toggle('on', !!t); m.classList.toggle('bad', !!bad); if (t && !bad && !t.endsWith('…')) say.t = setTimeout(() => m.classList.remove('on'), 7000); }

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
  if (DEMO) { link = S.link; if (!link) { link = new SimRing({ key: S.cfg && unhex(S.cfg.key), delay: 5, ext: true, scene: SCENE, nights: SCENES[SCENE].nights ?? DEMO_NIGHTS }); if (S.cfg) link.modes = { 2: 1, 4: 1, 8: 1 }; } }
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
  /* A refusal can also mean that this same key is already on the ring, for example after a dropped connection. */
  try { await ring.login(key); }
  catch (e) { throw st ? new Error(`The ring already has another key (status ${st}). If you saved that key, use “Use a key I already have” below. If not, the ring has to be factory reset before it can take a new one.`) : e; }
  await adopt(S.draft);
  for (const f of [F.DAY_HR, F.SPO2, F.REST_HR]) if (await ring.mode(f) === 0) await ring.setMode(f, 1);
  return sync(ring);
});
async function adopt(d) { S.cfg = { pid: d.pid, key: d.key, cursor: 0, last: null }; S.pids = [...new Set([...S.pids, d.pid])]; await DB.set('pids', S.pids); await DB.set('cfg', S.cfg); await DB.set('draft', null); S.draft = null; S.step = 1; navigator.storage?.persist?.().then(ok => log(`storage: protected ${ok}`)); }
function useKey(text) {
  const k = text.replace(/[^0-9a-fA-F]/g, '').toLowerCase();
  if (k.length !== 32) return say('A ring key has 32 characters, 0 to 9 and a to f.', true);
  run('Checking the key', async () => { const ring = await connect(); await ring.login(unhex(k)); await adopt({ pid: Date.now(), key: k }); return sync(ring); });
}

/* ---------- Demo ---------- */
async function startDemo() {
  await DB.wipe().catch(() => {}); if (SCENE === 'new') { S.tab = 'Settings'; return; }
  say('Preparing the demo…'); await sleep(30);
  /* The simulated ring sends two weeks. The rest of the year is worked out here, which is much quicker. */
  if (!SCENES[SCENE].nights) {
    const old = new SimRing({ scene: SCENE, nights: 365, history: false }), nights = [], days = {};
    for (let a = -364; a <= -DEMO_NIGHTS; a += 30) {
      const r = analyse(old.fake(a, Math.min(a + 29, -DEMO_NIGHTS)), ds => old.t0 + ds / 10);
      nights.push(...r.nights); for (const [id, d] of r.days) days[id] = { pid: 1, ...d };
      await sleep(0);
    }
    await DB.tx('nights', 'readwrite', t => { for (const n of nights) t.objectStore('nights').put({ pid: 1, ...n }); });
    await DB.set('days', days); S.pids = [1];
  }
  await adopt({ pid: Date.now(), key: '00112233445566778899aabbccddeeff' });
  const ring = await connect(); await ring.login(unhex(S.cfg.key)); say(await sync(ring));
}
const openDemo = (id = 'steady') => { if (DEMO) location.replace(`#demo=${id}`); else location.hash = `demo=${id}`; };
const leaveDemo = () => { location.hash = ''; };
const demoBox = () => el('section', { class: 'scenes' }, el('h2', {}, 'Demo'), el('p', {}, DEMO ? 'Made-up data. Choose what to look at.' : 'The whole app with made-up data. No ring needed, and your own data stays as it is.'),
  !DEMO && black('Open demo', () => openDemo(), { disabled: !!S.busy }), !DEMO && el('p', { class: 'pick' }, 'Or pick a scenario:'),
  el('div', { class: 'list' }, Object.entries(SCENES).map(([id, s]) => { const on = DEMO && id === SCENE; return el('button', { class: 'item', onclick: () => on ? open('Today') : openDemo(id), disabled: !!S.busy, ...(on ? { 'aria-current': 'true' } : {}) }, el('b', {}, s.name), el('span', { class: 'note' }, on ? 'Showing now' : s.note)); })),
  DEMO && line2('Leave demo', leaveDemo));

/* ---------- Sync ---------- */
async function sync(ring) {
  const { cfg } = S;
  await ring.openStream();
  if (await ring.setTime() === undefined) log('set clock: no confirmation');
  S.info.fw ||= await ring.firmware(); S.info.battery = await ring.battery();
  await ring.one(REQ.flush(), 0x29, 'sleep analysis');
  for (const f of [F.DAY_HR, F.SPO2, F.REST_HR]) S.modes[f] = await ring.mode(f);
  const before = cfg.cursor; let top = 0; const seen = {}, now = () => Math.floor(Date.now() / 1000);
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
  S.day = null; await digest(cfg.pid, Math.max(0, before - 3.5 * 864000)); await load();
  return total ? `Synced. ${total} new records.` : 'Synced. Nothing new on the ring.';
}
const doSync = () => run('Syncing', async () => { S.live?.abort(); const ring = await connect(); await ring.login(unhex(S.cfg.key)); return sync(ring); });

const parse = rows => rows.map(r => ({ ds: r.ds, tag: r.tag, b: unhex(r.h) }));
/* Works out nights and days from the stored records, ten days at a time so a long history fits in memory.
   A night or day that began before the first record read is skipped: half of it would replace the full one. */
async function digest(pid, from) {
  const clock = makeClock(await DB.all('anchors', pid)), end = await DB.last(pid), step = 8640000, days = await DB.get('days') || {};
  for (let a = from; a <= end; a += step) {
    const rows = await DB.range('events', pid, a, a + step + 1300000); if (!rows.length) continue;
    const r = analyse(parse(rows), clock), t0 = a ? clock(a) : 0, t1 = clock(a + step), last = a + step > end;
    const mine = t => t >= t0 && (last || t < t1);
    await DB.tx('nights', 'readwrite', t => { for (const n of r.nights) if (mine(n.start)) t.objectStore('nights').put({ pid, ...n }); });
    for (const [id, d] of r.days) if (mine(dayStart(id)) || !a) days[id] = days[id] && days[id].pid !== pid && days[id].steps > d.steps ? days[id] : { pid, ...d };
  }
  await DB.set('days', days);
}
/* The history of every ring setup is shown together, so a reset or an import does not hide old nights. */
async function load() {
  const best = new Map(), size = n => (n.hr?.length ? 1e6 : 0) + n.end - n.start;
  for (const pid of S.pids) for (const n of await DB.all('nights', pid)) if (!best.has(n.day) || size(n) > size(best.get(n.day))) best.set(n.day, n);
  S.nights = [...best.values()].sort((a, b) => b.end - a.end); S.days = await DB.get('days') || {}; S.hr = []; S.pulse = new Map();
  const pid = S.cfg?.pid ?? S.pids.at(-1); if (pid === undefined) return;
  const end = await DB.last(pid); if (end < 0) return;
  S.hr = analyse(parse(await DB.range('events', pid, Math.max(0, end - 1728000), end + 1)), makeClock(await DB.all('anchors', pid))).hr;
}

/* Every five minute pulse of one calendar day, worked out from the raw records of all ring setups. */
async function pulseOf(day) {
  const from = dayStart(day), to = dayStart(shift(day, 1)), found = new Map();
  for (const pid of S.pids) {
    const clock = makeClock(await DB.all('anchors', pid)), end = await DB.last(pid); if (end < 0) continue;
    const at = t => { let lo = 0, hi = end + 1; while (lo < hi) { const m = (lo + hi) >>> 1; if (clock(m) < t) lo = m + 1; else hi = m; } return lo; };
    for (const [t, v] of analyse(parse(await DB.range('events', pid, at(from - 7200), at(to + 7200))), clock).hr) if (t >= from && t < to && !found.has(t)) found.set(t, v);
  }
  return [...found].sort((a, b) => a[0] - b[0]);
}
/* The day the screens show. null is the newest: today, and the latest night. */
async function pick(day) {
  S.day = day && day < today() ? day : null; const cache = S.pulse;
  if (S.day && S.tab === 'Today' && !cache.has(day)) cache.set(day, await pulseOf(day).catch(e => { log(`day: ${e.message}`); return []; }));
  render(); scrollTo(0, 0);
}

/* ---------- Live heart rate ---------- */
const WAIT = 'Keep your hand still, with the sensors on the palm side.';
async function live() {
  if (S.live || S.busy) return;
  const ac = S.live = new AbortController(), W = document.documentElement.clientWidth, H = innerHeight, fx = METAL.pulse(W, Math.round(H * .56));
  const n = el('h1', {}, '–'), text = el('p', {}, 'Connecting to the ring…'), stop = () => { ac.abort(); text.textContent = 'Stopping…'; };
  const box = el('div', { id: 'live', role: 'dialog', 'aria-label': 'Live pulse' }, fx.el, el('button', { class: 'btn close', onclick: stop }, 'Close'),
    el('div', { class: 'read' }, el('div', { class: 'bpm' }, n, el('span', {}, 'beats', el('br'), 'a minute')), text), el('button', { class: 'btn big', onclick: stop }, 'Stop measuring'));
  document.body.append(box); $('main').inert = $('nav').inert = true; say(''); render(); history.pushState({ live: true }, ''); box.querySelector('.big').focus();
  const last = []; let hint, lock; try { lock = await navigator.wakeLock?.request('screen'); } catch { /* optional */ }
  try {
    const fresh = !S.ring, ring = await connect(); if (fresh) await ring.login(unhex(S.cfg.key));
    if (!ac.signal.aborted) text.textContent = `Looking for your pulse. ${WAIT}`;
    hint = setTimeout(() => { if (!last.length) text.textContent = 'No pulse yet. The ring must be on your finger, sensors on the palm side.'; }, 25000);
    await ring.live(b => { last.push(b.ibi); if (last.length > 5) last.shift(); fx.beat(); if (ac.signal.aborted) return; n.textContent = Math.round(60000 / median(last)); text.textContent = WAIT; }, ac.signal);
  } catch (e) { log(`failed: ${e.name}: ${e.message}`); say(HELP[e.name] || e.message, true); }
  finally { clearTimeout(hint); lock?.release?.(); fx.stop(); box.remove(); $('main').inert = false; S.live = null; $('nav').inert = false; if (history.state?.live) history.back(); render(); }
}

/* ---------- Files ---------- */
const KEY_FILE = DEMO ? 'demo-key.txt' : 'ring-key.txt';
function save(name, text, type = 'text/plain') { const a = el('a', { href: URL.createObjectURL(new Blob([].concat(text), { type })), download: name }); document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 60000); }
async function copy(text, what) { try { await navigator.clipboard.writeText(text); say(`${what} copied.`); return true; } catch { say(`Could not copy the ${what.toLowerCase()}. Use the file instead.`, true); return false; } }
const exportAll = () => run('Preparing the file', async () => {
  const out = [CSV_HEAD + '\n']; let n = 0;
  for (const pid of S.pids) { const rows = await DB.all('events', pid); if (rows.length) out.push(toCsv(rows, makeClock(await DB.all('anchors', pid))).join('\n') + '\n'); n += rows.length; }
  save(`${DEMO ? 'demo' : 'ring'}-data-${dayId(Date.now() / 1000)}.csv`, out, 'text/csv');
  return `${n} records exported.`;
});
const importFile = () => { const f = el('input', { type: 'file', accept: '.csv,text/csv,text/plain', id: 'file', hidden: true }); f.addEventListener('change', () => { if (f.files[0]) importAll(f.files[0]); f.remove(); }); $('#file')?.remove(); document.body.append(f); f.click(); };
const importAll = file => run('Reading the file', async () => {
  const { parts, bad } = fromCsv(await file.text()); let n = 0;
  for (const part of parts) {
    /* Same ring, same setup: ring time and real time line up with what is stored. Otherwise keep it apart. */
    let pid, old = [];
    for (const p of S.pids) { const a = await DB.all('anchors', p), x = part.anchors[0]; if (a.length && x && Math.abs(makeClock(a)(x.ds) - x.unix) < 86400) { pid = p; old = a.map(y => y.ds); break; } }
    if (pid === undefined) { pid = Math.max(Date.now(), ...S.pids.map(p => p + 1)); S.pids = [pid, ...S.pids]; await DB.set('pids', S.pids); }
    const lo = Math.min(...old), hi = Math.max(...old);
    await DB.tx('anchors', 'readwrite', t => { for (const a of part.anchors) if (!old.length || a.ds < lo || a.ds > hi) t.objectStore('anchors').put({ pid, ...a }); });
    for (let i = 0; i < part.rows.length; i += 5000) {
      await DB.tx('events', 'readwrite', t => { for (const r of part.rows.slice(i, i + 5000)) t.objectStore('events').put({ pid, ...r }); });
      n += Math.min(5000, part.rows.length - i); say(`Reading the file: ${n} records…`);
    }
    await digest(pid, 0);
  }
  if (!n) throw new Error('The file holds no records.');
  S.day = null; await load(); log(`import: ${n} records, ${bad} unreadable lines`);
  return `${n} records imported.${bad ? ` ${bad} unreadable lines were left out.` : ''}`;
});
/* ---------- Screens ---------- */
const TABS = ['Today', 'Sleep', 'Trends', 'Settings'];
/* Per measure: name, digits, unit, and how far from your usual still counts as usual. */
const KEYS = { low: ['Lowest pulse', 0, '', 2], avg: ['Heart rate', 0, ' bpm', 2], hrv: ['Variability', 0, ' ms', 4], breath: ['Breathing', 1, '', .4], temp: ['Skin', 1, ' °C', .2], spo2: ['Oxygen', 0, '%', 1] };
const show = (k, v) => v == null ? 'No data' : num(v, KEYS[k][1]) + KEYS[k][2];
function usual(k, i) { const v = S.nights.slice(i + 1, i + 15).map(n => n[k]).filter(x => x != null); return v.length >= 3 ? median(v) : null; }
function versus(k, i, short) {
  const v = S.nights[i][k], u = usual(k, i); if (v == null || u === null) return '';
  const d = v - u; return Math.abs(d) <= KEYS[k][3] ? 'as usual' : short ? `${num(Math.abs(d), KEYS[k][1])} ${d > 0 ? 'above' : 'below'}` : `usually ${num(u, KEYS[k][1])}`;
}
const today = () => dayId(Date.now() / 1000);
const about = n => `about ${(n < 1000 ? Math.round(n / 50) * 50 : Math.round(n / 100) * 100).toLocaleString('en-GB')}`;
const bedText = n => `In bed, ${clockText(n.start)} to ${clockText(n.end)}`;
const dayName = id => id === today() ? 'Today' : id === shift(today(), -1) ? 'Yesterday' : dateText(dayStart(id) + 43200);
const firstDay = () => [...S.nights.map(n => n.day), ...Object.keys(S.days), ...(S.hr.length ? [dayId(S.hr[0][0])] : []), today()].sort()[0];
/* Arrows to step, and the date itself opens the calendar. older and newer are days, or nothing at the end. */
function dates(text, day, older, newer, what) {
  const icon = (d, size = 22) => svg('svg', { width: size, height: size, viewBox: '0 0 22 22', fill: 'none', stroke: 'currentColor', 'stroke-width': size < 22 ? 3.6 : 2.5, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' }, svg('path', { d }));
  const arrow = (d, name, to) => el('button', { class: 'arrow', 'aria-label': `${name} ${what}`, disabled: !to, onclick: () => pick(to) }, icon(d));
  const box = el('input', { type: 'date', tabindex: '-1', 'aria-hidden': 'true', min: firstDay(), max: today(), onchange: () => { if (box.value && box.validity.valid) pick(box.value); } }); box.value = day;
  return el('div', { class: 'dates' }, arrow('M13 4 6 11l7 7', 'Previous', older),
    el('div', { class: 'when' }, box, el('button', { id: 'when', 'aria-label': `${text}, choose a date`, onclick: () => { try { box.showPicker(); } catch { box.focus(); box.click(); } } }, text, icon('M4 8l7 7 7-7', 13))), arrow('M9 4l7 7-7 7', 'Next', newer));
}
const view = () => { const W = document.documentElement.clientWidth, H = innerHeight; return { W, H, wide: W >= 900 && W > H }; };

const title = t => el('h1', { style: `--n:${(Math.max(4, String(t).length) * .62).toFixed(2)}` }, String(t));
const under = (a, b) => el('div', { class: 'under' }, el('span', {}, a), b && el('span', {}, b));
const row = (a, b, c) => el('div', { class: 'item' }, el('dt', {}, a), el('dd', { class: 'note' }, c || ''), el('dd', { class: 'val' }, b));
const black = (t, on, a = {}) => el('button', { class: 'btn', onclick: on, disabled: !!S.busy, ...a }, t);
const line2 = (t, on, a = {}) => el('button', { class: 'btn ghost', onclick: on, disabled: !!S.busy, ...a }, t);
function fold(name, ...kids) { const d = el('details', { ontoggle: () => { if (d.isConnected) d.open ? S.open.add(name) : S.open.delete(name); } }, el('summary', {}, name), ...kids); d.open = S.open.has(name); return d; }
const page = (name, { top, head, art, rest }) => el('div', { class: `page ${name}` }, el('div', { class: 'top' }, top), el('div', { class: 'head' }, head), art && el('div', { class: 'art' }, art), el('div', { class: 'rest' }, rest));
const measure = () => S.cfg && black('Measure pulse', live);

/* Evens out the five minute steps so the line reads as one movement. */
function soft(hr) { return hr.map(([t], i) => { let s = 0, w = 0; for (let j = Math.max(0, i - 3); j <= Math.min(hr.length - 1, i + 3); j++) { if (Math.abs(hr[j][0] - t) > 1500) continue; const k = Math.exp(-((j - i) ** 2) / 4); s += k * hr[j][1]; w += k; } return [t, s / w]; }); }
function plan(n, w, x0, x1, y0, y1) {
  const s = soft(soft(n.hr)), v = s.map(p => p[1]), lo = Math.min(...v), hi = Math.max(lo + 10, ...v), X = t => x0 + (t - n.start) / (n.end - n.start) * (x1 - x0), Y = b => y0 + (hi - b) / (hi - lo) * (y1 - y0);
  const li = n.hr.reduce((b, p, i) => p[1] < n.hr[b][1] ? i : b, 0), ticks = [], d = new Date(n.start * 1000); d.setMinutes(0, 0, 0);
  for (let i = 0; i < 25; i++) { d.setHours(d.getHours() + 1); const t = +d / 1000; if (t < n.end && d.getHours() % (n.end - n.start > 50400 ? 4 : 2) === 0 && X(t) > 22 && X(t) < w - 22) ticks.push([X(t), clockText(t)]); }
  return { pts: s.map(([t, b]) => [X(t), Y(b), t]), li, ticks };
}
const hours = ticks => el('div', { class: 'hours', 'aria-hidden': 'true' }, ticks.map(([x, t]) => el('span', { style: `left:${x.toFixed(1)}px` }, t)));
/* Drag along the night to read any moment. Letting go returns to the lowest point. */
function scrub(box, n, p, put) {
  const at = e => { const x = e.clientX - box.getBoundingClientRect().left; let b = 0; p.pts.forEach((q, i) => { if (Math.abs(q[0] - x) < Math.abs(p.pts[b][0] - x)) b = i; }); put(b); };
  for (const k of ['pointermove', 'pointerdown']) box.addEventListener(k, at); for (const k of ['pointerleave', 'pointercancel']) box.addEventListener(k, () => put(p.li)); put(p.li);
}
const nightLabel = n => `Heart rate through the night, lowest ${num(n.low)} at ${clockText(n.hr.reduce((a, b) => b[1] < a[1] ? b : a)[0])}`;
function heartLine(n, w, name = nightLabel(n)) {
  const p = plan(n, w, 4, w - 4, 24, 100), s = svg('svg', { width: w, height: 112, viewBox: `0 0 ${w} 112`, role: 'img', 'aria-label': name });
  s.append(svg('path', { d: p.pts.map((q, i) => `${i && q[2] - p.pts[i - 1][2] < 2400 ? 'L' : 'M'}${q[0].toFixed(1)} ${q[1].toFixed(1)}`).join(''), fill: 'none', stroke: 'currentColor', 'stroke-width': 3.5, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }));
  const dot = svg('circle', { r: 6.5, fill: '#fff', stroke: 'currentColor', 'stroke-width': 2 }), text = svg('text', { 'text-anchor': 'middle' }); s.append(dot, text);
  const box = el('div', { class: 'line' }, s, hours(p.ticks));
  scrub(box, n, p, i => { const [x, y, t] = p.pts[i]; dot.setAttribute('cx', x); dot.setAttribute('cy', y); text.setAttribute('x', Math.min(w - 42, Math.max(42, x))); text.setAttribute('y', Math.min(...p.pts.filter(q => Math.abs(q[0] - Math.min(w - 42, Math.max(42, x))) < 48).map(q => q[1]), y) - 14); text.textContent = `${num(n.hr[i][1])} at ${clockText(t)}`; });
  return box;
}

function empty(name, big, text, top = el('span', {}, name)) {
  const { W, H, wide } = view(), w = wide ? Math.round(W * .54) : W, h = wide ? H : Math.round(Math.min(W * 1.1, H * .5));
  return page(`${name} cover`, { top: [top, null], head: [title(big), el('p', { class: 'lead' }, text)], art: METAL.picture(`empty/${name}`, 'Liquid metal', METAL.pool(w, h, name, 7, wide)), rest: null });
}

/* Nothing set up yet: the whole app can be opened, and this page says where to begin. */
function welcome() {
  const can = DEMO || navigator.bluetooth, p = empty('Today', 'No ring', 'Set up your ring, or open the demo and see the whole app with made-up data.');
  const a = [(can ? black : line2)('Set up ring', () => open('Settings'), { class: can ? 'btn big' : 'btn ghost big' }), !DEMO && (can ? line2 : black)('Open demo', () => openDemo(), { class: can ? 'btn ghost big' : 'btn big' })];
  p.querySelector('.rest').append(...(can ? a : a.reverse()).filter(Boolean)); return p;
}
function todayScreen() {
  if (!S.cfg && !S.nights.length) return welcome();
  const past = S.day, id = past || today(), i = past ? S.nights.findIndex(n => n.day === past) : 0, n = S.nights[i];
  const { W, H, wide } = view(), w = wide ? Math.round(W * .54) : W, h = wide ? H : Math.round(Math.min(W * 1.256, H * .58, 640)), inner = wide ? W - w - 64 : W - (W >= 600 ? 64 : 48);
  const now = Date.now() / 1000, hr = past ? S.pulse.get(past) || [] : S.hr.filter(([t]) => dayId(t) === id), last = S.hr.at(-1), day = S.days[id], ringText = !past && S.cfg?.battery != null && `Ring ${S.cfg.battery}%`;
  const art = METAL.picture(`today/${n?.day || 'none'}`, 'A pool of liquid metal, larger after a longer night', METAL.pool(w, h, n?.day || 'first', n ? (n.end - n.start) / 3600 : 6.5, wide));
  const byHour = new Map(); for (const [t, v] of hr) { const k = Math.floor(t / 3600) * 3600; if (!byHour.has(k)) byHour.set(k, []); byHour.get(k).push(v); }
  const v = hr.map(x => x[1]), range = v.length && `${num(Math.min(...v))} to ${num(Math.max(...v))}`;
  const rows = [day && row('Steps', about(day.steps), 'estimate'), day && row('Active', `${day.active} min`, 'brisk or more'),
    past ? n && v.length > 0 && row('Typical pulse', num(median(v)), range) : last && n && row('Latest pulse', num(last[1]), last[0] > now - 64800 ? `at ${clockText(last[0])}` : dateText(last[0]))].filter(Boolean);
  const wear = el('p', { class: 'lead' }, 'Wear the ring to bed, then sync in the morning.'), behind = S.cfg && (!S.cfg.last || dayId(S.cfg.last) <= id);
  const head = n ? [title(span(n.end - n.start)), under(n.day === id ? bedText(n) : `Night to ${dateText(n.end)}, ${clockText(n.start)} to ${clockText(n.end)}`, ringText)]
    : past ? [title(v.length ? num(median(v)) : day ? 'No night' : 'No data'), v.length > 0 && under('Typical pulse', range), el('p', { class: 'lead' }, `${v.length || day ? 'No sleep was stored for this day.' : 'Nothing was stored for this day.'}${behind ? ' Sync the ring to get the rest of it.' : ''}`)]
    : last ? [title(num(last[1])), under(`Last pulse, ${last[0] > now - 64800 ? clockText(last[0]) : dateText(last[0])}`, ringText), wear] : [title('Tonight'), under('No readings yet', ringText), wear];
  return page('Today cover', {
    top: [dates(dayName(id), id, id > firstDay() && shift(id, -1), past && shift(id, 1), 'day'), past ? black('Back to today', () => pick(null), { disabled: false }) : measure()], head, art,
    rest: [n ? n.hr?.length > 5 && heartLine(n, inner) : hr.length > 5 && heartLine({ hr, start: hr[0][0], end: hr.at(-1)[0] }, inner, `Heart rate through the day, ${range}`),
      n && el('dl', { class: 'three' }, ['hrv', 'breath', 'spo2'].map(k => el('div', {}, el('dt', {}, KEYS[k][0]), el('dd', { class: 'val' }, n[k] == null ? '–' : show(k, n[k])), el('dd', { class: 'note' }, versus(k, i, true))))),
      rows.length > 0 && el('section', {}, el('h2', {}, n && !past ? 'Today' : 'During the day'), el('dl', {}, rows)),
      byHour.size > 0 && fold('Heart rate by hour', el('table', {}, el('thead', {}, el('tr', {}, ['Hour', 'Lowest', 'Typical', 'Highest'].map(t => el('th', { scope: 'col' }, t)))), el('tbody', {}, [...byHour].reverse().map(([k, v]) => el('tr', {}, el('td', {}, clockText(k)), [Math.min(...v), median(v), Math.max(...v)].map(x => el('td', {}, num(x)))))))),
    ],
  });
}

const STAGE_NAMES = [['Awake', 3], ['REM', 2], ['Light', 1], ['Deep', 0]];
const asleep = n => n.stages ? [...n.stages].filter(c => c !== '3').length * 300 : null;
function stagesBox(n) {
  if (!n.stages) return null; const N = n.stages.length;
  return el('section', { class: 'stages' }, el('h2', {}, 'Sleep stages, estimate'), el('dl', {}, STAGE_NAMES.map(([name, s]) => {
    const g = svg('svg', { viewBox: `0 0 ${N} 10`, preserveAspectRatio: 'none', 'aria-hidden': 'true' }); let from = -1, count = 0;
    for (let i = 0; i <= N; i++) { const on = +n.stages[i] === s && i < N; if (on) count++; if (on && from < 0) from = i; if (!on && from >= 0) { g.append(svg('rect', { x: from + .08, width: i - from - .16, y: 0, height: 10 })); from = -1; } }
    return el('div', { class: 'item' }, el('dt', {}, name), el('dd', { class: 'track' }, g), el('dd', { class: 'val' }, span(count * 300)));
  })), el('p', { class: 'small' }, 'Worked out from pulse, its variability and movement. The ring does not measure stages, so read them as a rough guide.'));
}
function sleepScreen() {
  if (!S.nights.length) return empty('Sleep', 'Tonight', 'Wear the ring to bed, then sync in the morning. Your night shows up here.');
  const i = S.day ? S.nights.findIndex(n => n.day === S.day) : 0, n = S.nights[i], id = n?.day || S.day;
  const bar = dates(n ? `Night to ${dateText(n.end)}` : dayName(id), id, S.nights.find(x => x.day < id)?.day, S.nights.findLast(x => x.day > id)?.day, 'night');
  if (!n) return empty('Sleep', 'No night', 'No sleep was stored for this day.', bar);
  const { W, H, wide } = view(), h = wide ? Math.round(Math.min(320, H * .4)) : W > 600 ? 340 : 280;
  let art = el('p', { class: 'lead' }, 'No heart rate was stored for this night.');
  if (n.hr?.length > 5) {
    const p = plan(n, W, 0, W, 62, h * .56), low = p.pts[p.li], big = el('b'), small = el('span'), tag = el('div', { class: 'tag' }, big, small), pin = el('i', { class: 'pin' });
    art = el('div', { class: 'stream' }, METAL.picture(`sleep/${n.day}`, nightLabel(n), METAL.stream(W, h, n.day, p.pts.map(q => [q[0] / W, q[1]]), low[0] / W)), pin, tag, hours(p.ticks));
    scrub(art, n, p, i => { const [x, y, t] = p.pts[i]; big.textContent = num(n.hr[i][1]); small.textContent = `at ${clockText(t)}`; tag.style.left = `${Math.min(W - 56, Math.max(56, x))}px`; tag.style.top = `${y - 62}px`; pin.style.left = `${x}px`; pin.style.top = `${y - 6}px`; pin.hidden = i === p.li; });
  }
  const s = asleep(n), v = (n.hr || []).map(x => x[1]);
  return page('Sleep', {
    top: [bar],
    head: [title(span(n.end - n.start)), under(bedText(n), s && `Asleep about ${span(s)}`)], art,
    rest: [el('dl', { class: 'cols' }, row('Heart rate', show('avg', n.avg), v.length ? `${num(Math.min(...v))} to ${num(Math.max(...v))}` : ''), ['hrv', 'breath', 'temp', 'spo2'].map(k => row(KEYS[k][0], show(k, n[k]), versus(k, i)))),
      stagesBox(n), el('p', { class: 'small' }, `${n.source === 'estimate' ? 'The ring sent no bedtime, so it is estimated from sleep readings. ' : ''}Oxygen is an estimate. This is not a medical device.`)],
  });
}

/* Minutes since noon, so an evening and the morning after it are on one scale. */
const noon = t => { const d = new Date(t * 1000); return (d.getHours() * 60 + d.getMinutes() + 720) % 1440; };
const shift = (id, d) => { const x = new Date(`${id}T12:00:00`); x.setDate(x.getDate() + d); return dayId(x / 1000); };
/* Groups for the chosen period: one per day, or one per month for the year. */
function groups() {
  const end = S.nights[0].day;
  if (S.period !== 'Year') return Array.from({ length: S.period === 'Week' ? 7 : 30 }, (_, i, N = S.period === 'Week' ? 7 : 30) => { const day = shift(end, i - N + 1), i0 = S.nights.findIndex(n => n.day === day); return { day, nights: i0 < 0 ? [] : [S.nights[i0]], at: i0 }; });
  return Array.from({ length: 12 }, (_, i) => { const d = new Date(+end.slice(0, 4), +end.slice(5, 7) - 12 + i, 1, 12), m = dayId(d / 1000).slice(0, 7); return { day: `${m}-01`, month: m, nights: S.nights.filter(n => n.day.startsWith(m)), at: -1 }; });
}
function spark(v) {
  const k = v.filter(x => x !== null), lo = Math.min(...k), hi = Math.max(...k), d = Math.max(hi - lo, Math.abs(hi) * .02, .1), mid = (hi + lo) / 2, p = v.map((x, i) => x === null ? null : [6 + i * 110 / Math.max(1, v.length - 1), 19 - (x - mid) / d * 26]).filter(Boolean), s = svg('svg', { class: 'spark', width: 122, height: 38, viewBox: '0 0 122 38', 'aria-hidden': 'true' });
  s.append(svg('path', { d: 'M' + p.map(q => q.map(z => z.toFixed(1)).join(' ')).join('L'), fill: 'none', stroke: 'currentColor', 'stroke-width': 2.5, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }), svg('circle', { cx: p.at(-1)[0], cy: p.at(-1)[1], r: 5, fill: '#fff', stroke: 'currentColor', 'stroke-width': 2.5 })); return s;
}
function trendsScreen() {
  if (!S.nights.length) return empty('Trends', 'Not yet', 'After a few nights you can compare them here.');
  const { W, H, wide } = view(), w = wide ? Math.round(W * .54) : W, h = wide ? Math.round(Math.min(560, H - 190)) : W > 600 ? 380 : 260, g = groups(), all = g.flatMap(x => x.nights), year = S.period === 'Year', month = S.period === 'Month';
  const bed = x => mean(x.nights.map(n => noon(n.start))), wake = x => mean(x.nights.map(n => noon(n.start) + (n.end - n.start) / 60)), A = Math.min(...g.filter(x => x.nights.length).map(bed)), Z = Math.max(...g.filter(x => x.nights.length).map(wake));
  const L = wide ? 32 : 18, R = 58, step = (w - L - R) / g.length, X = i => L + (i + .5) * step, Y = m => 12 + (m - A) / (Z - A) * (h - 38), r = Math.min(16, step * .335);
  const bars = g.map((x, i) => x.nights.length && [X(i), Y(bed(x)), Y(wake(x))]).filter(Boolean), ticks = []; for (let m = Math.ceil(A / 120) * 120; m <= Z; m += 120) ticks.push(m);
  const name = x => year ? new Date(`${x.day}T12:00:00`).toLocaleDateString('en-GB', { month: 'short' }) : month ? String(+x.day.slice(8)) : new Date(`${x.day}T12:00:00`).toLocaleDateString('en-GB', { weekday: 'short' });
  const art = el('div', { class: 'bars', style: `width:${w}px;height:${h}px` }, METAL.picture(`trends/${S.period}/${all.map(n => n.day + Math.round(n.start / 60) + Math.round(n.end / 60)).join()}`, `${bars.length} ${year ? 'months' : 'nights'} as bars of liquid metal, from bedtime to waking`, METAL.rods(w, h, S.nights[0].day, bars, r)),
    ticks.map(m => el('span', { class: 'tick', style: `top:${Y(m).toFixed(1)}px` }, `${String(((m + 720) / 60) % 24).padStart(2, '0')}:00`)),
    g.map((x, i) => x.at >= 0 && el('button', { class: 'bar', 'aria-label': `Night to ${dateText(x.nights[0].end)}, ${span(x.nights[0].end - x.nights[0].start)}`, style: `left:${(X(i) - step / 2).toFixed(1)}px;width:${step.toFixed(1)}px`, onclick: () => { S.day = x.day; open('Sleep'); } })),
    g.map((x, i) => (!month || (g.length - 1 - i) % 5 === 0) && el('span', { class: i === g.length - 1 ? 'day on' : 'day', style: `left:${X(i).toFixed(1)}px` }, year && w < 600 ? name(x)[0] : name(x))));
  const near = year ? g : Array.from({ length: month ? 30 : 14 }, (_, i, N = month ? 30 : 14) => { const day = shift(S.nights[0].day, i - N + 1); return { day, nights: S.nights.filter(n => n.day === day) }; });
  const trend = (label, of, text, tip) => { const v = near.map(of).map(x => x ?? null), k = v.filter(x => x !== null); if (k.length < 2) return null; return el('div', { class: 'item trend' }, el('dt', {}, label, el('small', {}, tip || (k.length > 3 ? `usually ${text(median(k.slice(0, -1))).replace(/ .*/, '')}` : ''))), el('dd', {}, spark(v)), el('dd', { class: 'val' }, text(k.at(-1)))); };
  const of = k => x => mean(x.nights.map(n => n[k]).filter(v => v != null));
  const stepsOf = x => year ? mean(Object.entries(S.days).filter(([d]) => d.startsWith(x.month) && d !== today()).map(([, d]) => d.steps)) : x.day === today() ? null : S.days[x.day]?.steps;
  const rows = [...['low', 'hrv', 'breath', 'temp', 'spo2'].map(k => trend(KEYS[k][0], of(k), v => show(k, v))), trend('Asleep', x => mean(x.nights.map(asleep).filter(v => v !== null)), span, 'estimate'), trend('Steps', stepsOf, v => about(v).slice(6), 'estimate, full days')].filter(Boolean);
  return page('Trends', {
    top: [el('span', {}, 'Trends'), el('div', { class: 'seg', role: 'group', 'aria-label': 'Period' }, ['Week', 'Month', 'Year'].map(p => el('button', { 'aria-pressed': String(p === S.period), onclick: () => { S.period = p; render(); } }, p)))],
    head: [title(span(mean(all.map(n => n.end - n.start)))), under(`In bed on average, ${all.length} ${all.length === 1 ? 'night' : 'nights'}`)], art,
    rest: rows.length ? [el('h2', {}, year ? 'Monthly averages' : `Last ${near.length} nights`), el('dl', {}, rows)] : el('p', { class: 'lead' }, 'Lines for pulse, breathing and more start after two nights.'),
  });
}

const logBox = () => fold('Connection log', el('p', { class: 'small' }, 'Has no key, serial number or health values, so it is safe to share when something fails.'), el('pre', { id: 'log' }, lines.join('\n')), line2('Copy log', () => copy(lines.join('\n'), 'Log'), { disabled: false }));
const ringArt = () => { const { W, H, wide } = view(), w = wide ? Math.round(W * .54) : W, h = wide ? H : Math.round(Math.min(W * .82, H * .42)); return METAL.picture('ring', 'A ring of liquid metal', METAL.ring(w, h)); };
const legal = () => el('p', { class: 'small' }, `${S.cfg?.fw ? `Firmware ${S.cfg.fw}. ` : ''}Not a medical device. Not affiliated with Oura. Ring protocol from open_oura, MIT licence, © 2026 Thomas Marchand. Typeface Archivo, Open Font License.`);
const wipe = async () => { if (!confirm(DEMO ? 'Delete the demo data? The demo then starts again.' : 'Delete the ring key and all data from this browser? Without your saved key file you would have to factory reset the ring.')) return; S.link?.close(); try { await DB.wipe(); location.reload(); } catch (e) { say(e.message, true); } };
const installButton = () => S.install && line2('Install app', async () => { const p = S.install; S.install = null; await p.prompt(); render(); });

function setupScreen() {
  const can = DEMO || navigator.bluetooth, d = S.draft, at = S.step;
  const keyBox = el('input', { class: 'key', 'aria-label': 'Ring key', placeholder: '32 characters', autocomplete: 'off', spellcheck: 'false' });
  const step = (cls, name, text, ...kids) => el('li', { class: cls }, el('h2', {}, name), el('p', {}, text), el('div', { class: 'buttons' }, kids));
  return page('Ring cover', {
    top: [el('span', {}, 'Settings'), null], head: [title('Set up'), el('p', { class: 'lead' }, can ? 'Everything stays in this browser. The page cannot send data anywhere.' : 'This browser cannot use Bluetooth, so it cannot reach the ring. Chrome on an Android tablet or phone can. The demo and Import data work here too.')], art: ringArt(),
    rest: [!can && demoBox(), el('ol', { class: 'steps' },
      step(at > 1 ? 'done' : '', 'Connect', 'Put the ring on its charger next to this device. Turn on Bluetooth and Location. Accept the pairing request if Android shows one.',
        (at === 1 ? black : line2)('Connect ring', () => { S.showAll = false; setupConnect(); }, { disabled: !can || !!S.busy || at > 1 }), at === 1 && line2('Show all Bluetooth devices', () => { S.showAll = true; S.device = null; setupConnect(); }, { disabled: !can || !!S.busy })),
      step(at < 2 ? 'wait' : S.saved ? 'done' : '', 'Save your ring key', 'This key unlocks your ring. If you lose it, you have to factory reset the ring. Keep the file private.',
        (at === 2 && !S.saved ? black : line2)('Save key file', () => { save(KEY_FILE, d.key + '\n'); S.saved = true; render(); }, { disabled: at < 2 }), line2('Copy key', async () => { if (await copy(d.key, 'Key')) { S.saved = true; render(); } }, { disabled: at < 2 })),
      step(at < 2 || !S.saved ? 'wait' : '', 'Install the key', 'Only works on a new or factory reset ring. Afterwards the Oura app cannot use the ring until you factory reset it.',
        (S.saved ? black : line2)('Install key and sync', setupInstall, { disabled: at < 2 || !S.saved || !!S.busy }))),
    fold('Use a key I already have', el('div', { class: 'buttons' }, keyBox, line2('Connect with this key', () => useKey(keyBox.value), { disabled: !can || !!S.busy }))), logBox(), el('div', { class: 'grid' }, line2('Import data', importFile), installButton()), can && demoBox(), legal()],
  });
}
function ringScreen() {
  if (!S.cfg) return setupScreen();
  const c = S.cfg, names = { [F.DAY_HR]: 'Heart rate during the day', [F.SPO2]: 'Blood oxygen at night', [F.REST_HR]: 'Resting heart rate' };
  const flip = (f, name) => el('label', { class: 'item sw' }, el('span', {}, name), el('input', { type: 'checkbox', role: 'switch', checked: !!S.modes[f], disabled: S.modes[f] == null || !!S.busy, onchange: e => { const on = e.target.checked; run('Changing the sensor', async () => { const r = await S.ring.setMode(+f, on ? 1 : 0); S.modes[f] = await S.ring.mode(+f); if (r) throw new Error(`The ring refused the change (status ${r}).`); return `${name}: ${on ? 'on' : 'off'}.`; }); } }));
  return page('Ring cover', {
    top: [el('span', {}, 'Settings'), null], head: [title(c.battery != null ? `${c.battery}%` : 'Ring'), under(c.battery != null ? 'Battery' : '', c.last ? `Synced ${dayId(c.last) === today() ? 'today' : dateText(c.last)}, ${clockText(c.last)}` : 'Not synced yet')], art: ringArt(),
    rest: [DEMO && demoBox(), black(S.ring ? 'Sync now' : 'Connect and sync', doSync, { class: 'btn big' }), S.ring ? el('div', { class: 'switches' }, Object.entries(names).map(([f, n]) => flip(f, n))) : el('p', { class: 'lead' }, 'Connect to change which sensors run.'),
      el('div', { class: 'grid' }, line2('Export data', exportAll), line2('Import data', importFile), line2('Save key file', () => save(KEY_FILE, c.key + '\n')), installButton(), line2('Delete everything', wipe)), !DEMO && demoBox(), logBox(), legal()],
  });
}

function open(tab) { S.tab = tab; render(); scrollTo(0, 0); }
function render() {
  const typed = $('input.key')?.value, mark = n => n && n !== document.body && (n.id || n.getAttribute('aria-label') || n.textContent), was = mark(document.activeElement);
  const nav = $('nav'); nav.hidden = false; $('#msg').classList.toggle('high', !S.cfg && S.tab === 'Settings'); nav.replaceChildren(...TABS.map(t => el('button', { onclick: () => { if (t === 'Today' || t === S.tab) S.day = null; open(t); }, ...(t === S.tab ? { 'aria-current': 'page' } : {}) }, t)));
  $('#app').replaceChildren({ Today: todayScreen, Sleep: sleepScreen, Trends: trendsScreen, Settings: ringScreen }[S.tab]());
  if (typed && $('input.key')) $('input.key').value = typed;
  if (was) [...document.querySelectorAll('main button, main input, nav button')].find(n => mark(n) === was)?.focus({ preventScroll: true });
}

/* ---------- Start ---------- */
const ANALYSIS = 2; /* Raise this when analyse() changes: stored nights are then worked out again from the raw records. */
let seenW = 0, seenH = 0, later;
addEventListener('resize', () => { clearTimeout(later); later = setTimeout(() => { const { W, H } = view(); if (W === seenW && Math.abs(H - seenH) < 130) return; seenW = W; seenH = H; if (!S.live) render(); }, 200); });
addEventListener('popstate', () => S.live?.abort());
addEventListener('hashchange', () => location.reload());
addEventListener('beforeinstallprompt', e => { e.preventDefault(); S.install = e; if (!S.live) render(); });
if (location.protocol.startsWith('http')) navigator.serviceWorker?.register('sw.js').catch(e => log(`offline copy: ${e.message}`));

(async () => {
  ({ W: seenW, H: seenH } = view());
  if (DEMO) { $('#demo').hidden = false; $('#demo span').textContent = `Demo: ${SCENES[SCENE].name}. Made-up data.`; }
  $('#leave').addEventListener('click', leaveDemo);
  try {
    if (DEMO) { await startDemo(); render(); return; }
    S.cfg = await DB.get('cfg') || null; S.draft = await DB.get('draft') || null; S.pids = await DB.get('pids') || (S.cfg ? [S.cfg.pid] : []);
    if (S.pids.length) {
      if (await DB.get('analysis') !== ANALYSIS) { say('Working out your nights…'); for (const p of S.pids) await digest(p, 0); await DB.set('pids', S.pids); await DB.set('analysis', ANALYSIS); say(''); }
      await load();
    } else await DB.set('analysis', ANALYSIS);
  } catch (e) { say(DEMO ? `The demo could not start: ${e.message}` : `Saved data could not be opened: ${e.message}`, true); }
  render();
})();
