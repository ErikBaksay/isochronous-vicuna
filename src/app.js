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
/* Times are written as the clock showed them where they happened. */
let place = makePlace();
const clockText = (t, zone = place.at(t)) => local(t, zone).slice(11, 16);
const dayText = id => when(id, { weekday: 'short', day: 'numeric', month: 'short' }).replace(',', '');
const dateText = (t, zone = place.at(t)) => dayText(dayId(t, zone));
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
const S = { cfg: null, ring: null, link: null, device: null, busy: '', live: null, bpm: null, info: {}, modes: {}, hr: [], skin: [], power: [], nights: [], days: {}, zones: [], usual: { sick: [], from: null }, pids: [], tab: 'Today', day: null, card: null, back: 0, pulse: new Map(), period: 'Week', open: new Set(), step: 1, draft: null, showAll: false, saved: false };
const lines = [];
/* The log holds step names and results only. Never the key, the challenge, the serial or any health value. */
function log(t) { lines.push(`${new Date().toLocaleTimeString('en-GB')} ${t}`); if (lines.length > 600) lines.shift(); const p = $('#log'); if (p) p.textContent = lines.join('\n'); }
function say(t, bad) { const m = $('#msg'); clearTimeout(say.t); m.textContent = t || ''; m.classList.toggle('on', !!t); m.classList.toggle('bad', !!bad); if (t && !bad && !t.endsWith('…')) say.t = setTimeout(() => m.classList.remove('on'), 5000); }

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
  await DB.wipe().catch(() => {}); if (SCENE === 'new') { S.tab = 'Ring'; return; }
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
const demoBox = () => {
  const scenes = el('div', {}, Object.entries(SCENES).map(([id, x]) => { const on = DEMO && id === SCENE; return act(x.name, x.note, on ? 'Showing' : 'Show', () => on ? open('Today') : openDemo(id), on ? { 'aria-current': 'true' } : {}); }));
  if (DEMO) return el('section', { class: 'group scenes' }, fold('Change demo data', scenes, el('div', { class: 'buttons', style: 'padding-bottom:16px' }, quiet('Leave demo', leaveDemo))));
  return el('section', { class: 'group scenes' }, el('h2', {}, 'Demo'), el('p', { class: 'small' }, 'The whole app with made-up data. No ring needed, and your own data stays as it is.'), el('div', { class: 'buttons', style: 'padding-bottom:10px' }, quiet('Open demo', () => openDemo())), scenes);
};

/* ---------- Sync ---------- */
async function sync(ring) {
  const { cfg } = S;
  await ring.openStream();
  if (await ring.setTime() === undefined) log('set clock: no confirmation');
  S.info.fw ||= await ring.firmware(); S.info.battery = await ring.battery();
  await ring.one(REQ.flush(), 0x29, 'sleep analysis');
  for (const f of [F.DAY_HR, F.SPO2, F.REST_HR, F.STEPS]) S.modes[f] = await ring.mode(f);
  /* The walking sensor is switched on once. After that the switch on the Ring page decides. A ring without it just says no. */
  if (!cfg.steps && S.modes[F.STEPS] === 0) { const r = await ring.setMode(F.STEPS, 1); S.modes[F.STEPS] = await ring.mode(F.STEPS); log(`walking sensor: ${S.modes[F.STEPS] ? 'switched on' : 'the ring said no'}, status ${r}`); }
  if (S.modes[F.STEPS] != null) cfg.steps = true;
  const before = cfg.cursor; let top = 0; const seen = {}, rung = [], warm = [], notes = {}, now = () => Math.floor(Date.now() / 1000);
  const { total } = await ring.drain(cfg.cursor, async (events, next, left, sum) => {
    for (const e of events) { seen[e.tag] = (seen[e.tag] || 0) + 1; top = Math.max(top, e.ds); if (e.tag === 0x46) warm.push([e.ds, e.b.length >> 1]); if (e.tag === 0x61) { const k = e.b.every(x => x > 31 && x < 127) ? 'text' : `0x${hex(e.b.slice(0, 1))}`; notes[k] = (notes[k] || 0) + 1; } }
    await DB.tx(['events', 'anchors', 'meta'], 'readwrite', t => {
      for (const e of events) {
        t.objectStore('events').put({ pid: cfg.pid, ds: e.ds, tag: e.tag, h: hex(e.b) });
        const { unix: u, zone } = decode(e.tag, e.b) || {};
        if (u > 1.7e9 && u < now() + 86400) { t.objectStore('anchors').put({ pid: cfg.pid, ds: e.ds, unix: u }); if (zone != null) rung.push({ t: u, zone }); }
      }
      cfg.cursor = next; t.objectStore('meta').put(cfg, 'cfg');
    });
    say(`Reading the ring: ${sum} records, ${Math.ceil(left / 1024)} KB left…`);
  });
  /* This sync is written down by name. The rest came from other devices with the same key. */
  await keepZones([...rung.filter(x => x.t < now() - 600), ...zoneNow()]);
  if (total && !seen[0x42]) await DB.tx('anchors', 'readwrite', t => { t.objectStore('anchors').put({ pid: cfg.pid, ds: top, unix: now() }); });
  if (S.info.battery != null) { const p = await DB.get('power') || {}; (p[cfg.pid] ||= []).push([now(), S.info.battery, 1]); await DB.set('power', p); }
  cfg.last = now(); cfg.battery = S.info.battery; cfg.fw = S.info.fw; await DB.set('cfg', cfg);
  log(`history: ${total} new. ${Object.entries(seen).map(([t, n]) => `0x${(+t).toString(16)}×${n}`).join(' ')}`); if (warm.length) log(`temperature: ${warm.length} records, ${[...new Set(warm.map(x => x[1]))].join(' or ')} values each, mostly ${median(warm.slice(1).map((x, i) => (x[0] - warm[i][0]) / 10))} s apart`);
  if (Object.keys(notes).length) log(`ring notes: ${Object.entries(notes).map(([k, n]) => `${k}×${n}`).join(' ')}`);
  S.day = null; await digest(cfg.pid, Math.max(0, before - 3.5 * 864000)); await load();
  return total ? `Synced. ${total} new records.` : 'Synced. Nothing new on the ring.';
}
const doSync = () => run('Syncing', async () => { S.live?.abort(); const ring = await connect(); await ring.login(unhex(S.cfg.key)); return sync(ring); });

/* Remembers where this device is. Asked again whenever the app comes to the front: it may have travelled. */
const zoneNow = () => { HERE = deviceZone(); return [{ t: Math.floor(Date.now() / 1000), zone: HERE }]; };
async function keepZones(list) { for (const x of list) S.zones = addZone(S.zones, x.t, x.zone, x.you); place = makePlace(S.zones); await DB.set('zones', S.zones); }
/* The ring keeps the zone of every sync with its clock record, also from before this app wrote it down. */
async function oldZones() {
  const out = [];
  for (const pid of S.pids) for (const a of await DB.all('anchors', pid)) {
    const rows = await DB.tx('events', 'readonly', t => t.objectStore('events').getAll(IDBKeyRange.bound([pid, a.ds, 0x42], [pid, a.ds, 0x43])));
    for (const r of rows) { const d = decode(r.tag, unhex(r.h)); if (d?.zone != null && d.unix === a.unix) out.push({ t: d.unix, zone: d.zone }); }
  }
  return out;
}
/* You say where a night was. Days and nights around it can change with it, so all of them are worked out again. */
const setZone = (n, zone) => run('Changing the time zone', async () => {
  S.zones = S.zones.filter(x => !x.you || x.t < n.start - 3600 || x.t > n.end);
  await keepZones([{ t: Math.round(n.start), zone, you: true }]); await DB.set('analysis', 0);
  for (const p of S.pids) await digest(p, 0); await DB.set('analysis', ANALYSIS); await load();
  const at = S.nights.find(x => Math.abs(x.end - n.end) < 3600); if (S.day && at) S.day = at.day;
  return `This night is shown in ${zoneName(zone, n.end)}${typeof zone === 'number' ? '' : ' time'}.`;
});

const parse = rows => rows.map(r => ({ ds: r.ds, tag: r.tag, b: unhex(r.h) }));
/* The sleep model runs beside the page, so nothing freezes while it works. It is unpacked from the page itself.
   Without it (old browser, a crash, over a minute) the nights keep their estimated stages. */
function openModel() {
  let work, wait = null; const done = x => { const w = wait; wait = null; if (w) { clearTimeout(w.t); w.ok(x); } }, stop = why => { if (work) { log(`sleep model: ${why}`); work.terminate(); work = null; } done(null); };
  try {
    const unpack = async text => new Uint8Array(await new Response(new Blob([Uint8Array.from(atob(text), c => c.charCodeAt(0))]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
    const url = URL.createObjectURL(new Blob([`${sleepModel}\nconst unpack = ${unpack};\nlet model; onmessage = async e => { try { if (typeof e.data === 'string') model = unpack(e.data).then(sleepModel); else postMessage(await (await model)(e.data)); } catch (x) { postMessage(String(x)); } };`], { type: 'text/javascript' }));
    work = new Worker(url); work.onmessage = e => typeof e.data === 'string' ? stop(e.data) : done(e.data); work.onerror = e => stop(e.message || 'could not start'); work.postMessage($('#model').textContent.trim());
  } catch (e) { stop(e.message); log(`sleep model: ${e.message}`); }
  return { run: list => new Promise(ok => { if (!work) return ok(null); wait = { ok, t: setTimeout(() => stop('took too long'), 60000) }; work.postMessage(list); }), close: () => { work?.terminate(); work = null; } };
}
/* Works out nights and days from the stored records, ten days at a time so a long history fits in memory.
   A night or day that began before the first record read is skipped: half of it would replace the full one. */
async function digest(pid, from) {
  const clock = makeClock(await DB.all('anchors', pid)), end = await DB.last(pid), step = 8640000, days = await DB.get('days') || {}, model = openModel(), said = [], all = await DB.get('power') || {}, since = from ? clock(from) : 0, power = (all[pid] || []).filter(x => x[2] || x[0] < since);
  if (!from) for (const id in days) if (days[id].pid === pid) delete days[id];
  for (let a = from; a <= end; a += step) {
    const rows = await DB.range('events', pid, a, a + step + 1300000); if (!rows.length) continue;
    const r = analyse(parse(rows), clock, place), t0 = a ? clock(a) : 0, t1 = clock(a + step), last = a + step > end;
    const mine = t => t >= t0 && (last || t < t1);
    power.push(...r.power.filter(x => mine(x[0])));
    const fresh = r.nights.filter(n => mine(n.start)), old = await DB.all('nights', pid), gone = old.filter(n => mine(n.start) && !fresh.some(x => x.day === n.day));
    if (fresh.length) say('Working out your sleep…');
    said.push(...await modelNights(fresh, r.raw, clock, model.run, old));
    await DB.tx('nights', 'readwrite', t => { const s = t.objectStore('nights'); for (const n of gone) s.delete([pid, n.day]); for (const n of fresh) s.put({ pid, ...n }); });
    for (const [id, d] of r.days) if (mine(dayStart(id, place.at(Date.parse(`${id}T12:00:00Z`) / 1000))) || !a) days[id] = days[id] && days[id].pid !== pid && days[id].steps > d.steps ? days[id] : { pid, ...d };
  }
  model.close(); if (said.length) log(`sleep model: ${[...new Set(said)].map(x => `${x}×${said.filter(y => y === x).length}`).join('; ')}`);
  await DB.set('days', days); all[pid] = power.sort((x, y) => x[0] - y[0]).slice(-3000); await DB.set('power', all);
}
/* The history of every ring setup is shown together, so a reset or an import does not hide old nights. */
async function load() {
  const best = new Map(), size = n => (n.hr?.length ? 1e6 : 0) + n.end - n.start;
  for (const pid of S.pids) for (const n of await DB.all('nights', pid)) if (!best.has(n.day) || size(n) > size(best.get(n.day))) best.set(n.day, n);
  S.nights = [...best.values()].sort((a, b) => b.end - a.end); S.days = await DB.get('days') || {}; S.hr = []; S.skin = []; S.power = []; S.pulse = new Map();
  const pid = S.cfg?.pid ?? S.pids.at(-1); if (pid === undefined) return;
  const end = await DB.last(pid); if (end < 0) return;
  S.power = (await DB.get('power'))?.[pid] || [];
  ({ hr: S.hr, skin: S.skin } = analyse(parse(await DB.range('events', pid, Math.max(0, end - 1728000), end + 1)), makeClock(await DB.all('anchors', pid)), place));
}

/* Every five minute pulse and skin temperature of one calendar day, worked out from the raw records of all ring setups. */
async function pulseOf(day) {
  const noon = Date.parse(`${day}T12:00:00Z`) / 1000, from = noon - 97200, to = noon + 97200, hr = new Map(), skin = new Map();
  for (const pid of S.pids) {
    const clock = makeClock(await DB.all('anchors', pid)), end = await DB.last(pid); if (end < 0) continue;
    const at = t => { let lo = 0, hi = end + 1; while (lo < hi) { const m = (lo + hi) >>> 1; if (clock(m) < t) lo = m + 1; else hi = m; } return lo; };
    const r = analyse(parse(await DB.range('events', pid, at(from - 7200), at(to + 7200))), clock, place);
    for (const [into, list] of [[hr, r.hr], [skin, r.skin]]) for (const [t, v] of list) if (place.day(t) === day && !into.has(t)) into.set(t, v);
  }
  const sorted = m => [...m].sort((a, b) => a[0] - b[0]); return { hr: sorted(hr), skin: sorted(skin) };
}
/* The day the screens show. null is the newest: today, and the latest night. */
async function pick(day) {
  const from = S.day || today(); S.day = day && day < today() ? day : null; const cache = S.pulse;
  if (S.day && S.tab === 'Today' && !cache.has(day)) cache.set(day, await pulseOf(day).catch(e => { log(`day: ${e.message}`); return { hr: [], skin: [] }; }));
  render((S.day || today()) < from ? 'older' : 'newer'); scrollTo(0, 0);
}

/* ---------- Live heart rate ---------- */
const WAIT = 'Keep your hand still, with the sensors on the palm side.';
async function live() {
  if (S.live || S.busy) return;
  const ac = S.live = new AbortController(), skin = el('div', { class: 'mat pulse skin' }), ring = el('i', { class: 'ring' });
  const n = el('h1', {}, '–'), text = el('p', {}, 'Connecting to the ring…'), stop = () => { ac.abort(); text.textContent = 'Stopping…'; };
  const box = el('div', { id: 'live', class: 'mat pulse', role: 'dialog', 'aria-label': 'Live pulse' }, skin, ring, el('button', { class: 'close', 'aria-label': 'Close', onclick: stop }, icon('X')),
    el('div', { class: 'read' }, n, el('span', {}, 'beats a minute'), text), el('button', { class: 'btn big', onclick: stop }, 'Stop measuring'));
  /* Each beat from the ring sends one wave out from the number. */
  const beat = () => { if (CALM.matches) return; const r = n.getBoundingClientRect(); if (Flow.on) Flow.drop(r.left + r.width / 2, r.top + r.height / 2, 1.7); else ring.animate([{ transform: 'scale(1)', opacity: .8 }, { transform: 'scale(7)', opacity: 0 }], { duration: 1100, easing: 'cubic-bezier(.1,.6,.3,1)' }); n.animate([{ transform: 'scale(1)' }, { transform: 'scale(1.05)' }, { transform: 'scale(1)' }], { duration: 420, easing: 'ease-out' }); };
  document.body.append(box); glide(box, [{ opacity: 0 }, { opacity: 1 }], { duration: 350 }); $('main').inert = $('nav').inert = true; say(''); render(); history.pushState({ live: true }, ''); box.querySelector('.big').focus();
  const last = []; let hint, lock; try { lock = await navigator.wakeLock?.request('screen'); } catch { /* optional */ }
  try {
    const fresh = !S.ring, r = await connect(); if (fresh) await r.login(unhex(S.cfg.key));
    if (!ac.signal.aborted) text.textContent = `Looking for your pulse. ${WAIT}`;
    hint = setTimeout(() => { if (!last.length) text.textContent = 'No pulse yet. The ring must be on your finger, sensors on the palm side.'; }, 25000);
    await r.live(b => { last.push(b.ibi); if (last.length > 5) last.shift(); beat(); if (ac.signal.aborted) return; const bpm = String(Math.round(60000 / median(last))); if (bpm !== n.textContent) roll(n, bpm, /\d/.test(n.textContent) ? n.textContent : null); text.textContent = WAIT; }, ac.signal);
  } catch (e) { log(`failed: ${e.name}: ${e.message}`); say(HELP[e.name] || e.message, true); }
  finally { clearTimeout(hint); lock?.release?.(); box.remove(); $('main').inert = false; S.live = null; $('nav').inert = false; if (history.state?.live) history.back(); render(); }
}

/* ---------- Files ---------- */
const KEY_FILE = DEMO ? 'demo-key.txt' : 'ring-key.txt';
function save(name, text, type = 'text/plain') { const a = el('a', { href: URL.createObjectURL(new Blob([].concat(text), { type })), download: name }); document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 60000); }
async function copy(text, what) { try { await navigator.clipboard.writeText(text); say(`${what} copied.`); return true; } catch { say(`Could not copy the ${what.toLowerCase()}. Use the file instead.`, true); return false; } }
const exportAll = () => run('Preparing the file', async () => {
  const out = [CSV_HEAD + '\n', ...zoneRows(S.zones).map(x => x + '\n')]; let n = 0;
  for (const pid of S.pids) { const rows = await DB.all('events', pid); if (rows.length) out.push(toCsv(rows, makeClock(await DB.all('anchors', pid))).join('\n') + '\n'); n += rows.length; }
  save(`${DEMO ? 'demo' : 'ring'}-data-${dayId(Date.now() / 1000)}.csv`, out, 'text/csv');
  return `${n} records exported.`;
});
const importFile = () => { const f = el('input', { type: 'file', accept: '.csv,text/csv,text/plain', id: 'file', hidden: true }); f.addEventListener('change', () => { if (f.files[0]) importAll(f.files[0]); f.remove(); }); $('#file')?.remove(); document.body.append(f); f.click(); };
const importAll = file => run('Reading the file', async () => {
  const { parts, bad, zones } = fromCsv(await file.text()); let n = 0;
  await keepZones([...zones, ...parts.flatMap(p => p.rows).filter(r => r.tag === 0x42).map(r => decode(r.tag, unhex(r.h))).filter(d => d?.zone != null && d.unix > 1.7e9 && d.unix < Date.now() / 1000 + 86400).map(d => ({ t: d.unix, zone: d.zone }))]);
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
const TABS = ['Today', 'Sleep', 'Trends', 'Ring'];
const ICONS = { Today: 'M12 7.8a4.2 4.2 0 1 0 0 8.4 4.2 4.2 0 0 0 0-8.4M12 2.8v2M12 19.2v2M2.8 12h2M19.2 12h2M5.5 5.5l1.4 1.4M17.1 17.1l1.4 1.4M5.5 18.5l1.4-1.4M17.1 6.9l1.4-1.4', Sleep: 'M20 14.2A8.3 8.3 0 1 1 9.8 4a6.6 6.6 0 0 0 10.2 10.2z', Trends: 'M4 19V11M10 19V5M16 19v-6M21 19V8', Ring: 'M12 6a7.2 7.2 0 1 0 0 14.4A7.2 7.2 0 0 0 12 6M9 4h6',
  Pulse: 'M12 20S4 15.2 4 9.5a4.3 4.3 0 0 1 8-2.2 4.3 4.3 0 0 1 8 2.2C20 15.2 12 20 12 20z', Steps: 'M4 17.5 9 12l3.5 3L20 7M15 7h5v5', Variability: 'M2.5 12.5h4l2.4-6 4.2 12 2.8-8 1.3 2h4.3', Temperature: 'M9.3 13.6V5.4a2.7 2.7 0 0 1 5.4 0v8.2a4.3 4.3 0 1 1-5.4 0zM12 9v7.4', L: 'M14.5 5.5 8 12l6.5 6.5', R: 'M9.5 5.5 16 12l-6.5 6.5', Down: 'M6 9.5l6 6 6-6', X: 'M6 6l12 12M18 6 6 18', Sync: 'M19.5 12a7.5 7.5 0 0 1-13.4 4.6M4.5 12a7.5 7.5 0 0 1 13.4-4.6M18.4 3.2v4.4H14M5.6 20.8v-4.4H10' };
const icon = (name, size = 24, w = 2) => svg('svg', { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': w, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' }, svg('path', { pathLength: 1, d: ICONS[name] }));
/* The five subjects, each with its own material. */
const TOPIC = { Sleep: 'sleep', Pulse: 'pulse', Steps: 'steps', Variability: 'calm', Temperature: 'warm' };
/* Per measure: name, digits, unit, and how far from your usual still counts as usual. */
const KEYS = { low: ['Lowest pulse', 0, '', 2], avg: ['Average pulse', 0, '', 2], hrv: ['Variability', 0, ' ms', 4], breath: ['Breathing', 1, '', .4], temp: ['Skin', 1, ' °C', .2], spo2: ['Oxygen', 0, '%', 1] };
/* How each night reading is drawn: colour, least height of the scale, and the point it rests on. */
const CURVE = { hrv: ['#24453e', 20, 'high'], breath: ['#5a2140', 3, 'low'], temp: ['#8f2f41', 1, 'high'], spo2: ['#5a2140', 4, 'low'], moves: ['#744200', 4, 'high'] };
const show = (k, v) => v == null ? 'No data' : num(v, KEYS[k][1]) + KEYS[k][2];
/* Sick days never count as your usual, nor do nights before you started over. */
const sickOn = day => S.usual.sick.find(x => day >= x.from && (!x.to || day <= x.to));
const apart = (day, shown) => !!sickOn(day) || !!S.usual.from && shown >= S.usual.from && day < S.usual.from;
const signOf = i => signs(S.nights, i, apart);
async function setUsual(x) { S.usual = { ...S.usual, ...x }; try { await DB.set('usual', S.usual); } catch (e) { say(e.message, true); } render(); }
function usual(k, i) { const v = S.nights.slice(i + 1).filter(n => !apart(n.day, S.nights[i].day)).slice(0, 14).map(n => n[k]).filter(x => x != null); return v.length >= 3 ? median(v) : null; }
function versus(k, i) {
  const v = S.nights[i][k], u = usual(k, i); if (v == null || u === null) return '';
  return Math.abs(v - u) <= KEYS[k][3] ? 'as usual' : `usually ${num(u, KEYS[k][1])}`;
}
const today = () => dayId(Date.now() / 1000);
const round = n => (n < 1000 ? Math.round(n / 50) * 50 : Math.round(n / 100) * 100).toLocaleString('en-GB');
const long = n => n.end - n.start;
const asleep = n => n.spent ? n.spent[0] + n.spent[1] + n.spent[2] : n.stages ? [...n.stages].filter(c => c !== '3').length * 300 : null;
const lowAt = n => n.hr?.length ? n.hr.reduce((a, b) => b[1] < a[1] ? b : a)[0] : null;
const when = (id, o) => new Date(`${id}T12:00:00Z`).toLocaleDateString('en-GB', { timeZone: 'UTC', ...o });
const dayName = id => `${id === today() ? 'Today' : id === shift(today(), -1) ? 'Yesterday' : when(id, { weekday: 'long' })}${id > shift(today(), -2) ? ',' : ''} ${when(id, { day: 'numeric', month: 'short' })}${id.slice(0, 4) === today().slice(0, 4) || id > shift(today(), -300) ? '' : ` ${id.slice(0, 4)}`}`;
const firstDay = () => [...S.nights.map(n => n.day), ...Object.keys(S.days), ...(S.hr.length ? [place.day(S.hr[0][0])] : []), today()].sort()[0];
const shift = (id, d) => new Date(Date.parse(`${id}T12:00:00Z`) + d * 864e5).toISOString().slice(0, 10);

/* Sizes that charts need in pixels. The same numbers are in style.css. */
function view() {
  const W = document.documentElement.clientWidth, H = innerHeight, wide = W >= 900 && W > H, pad = W >= 600 ? 40 : W < 360 ? 18 : 24, A = W - 96;
  return { W, H, wide, col: wide ? (Math.min(A, 1240) - 152) / 2 : W - 2 * pad, sheet: Math.min(760, wide ? .58 * A - 60 : W - 2 * pad) };
}
const arrows = (what, older, newer, mid, more) => { const a = (i, name, on) => el('button', { class: 'arrow', 'aria-label': `${name} ${what}`, disabled: !on, onclick: on || (() => {}) }, icon(i, 24, 2.4)); return el('div', { class: 'dates' }, a('L', 'Previous', older), mid, a('R', 'Next', newer), more); };
/* Arrows to step, and the date itself opens the calendar. older and newer are days, or nothing at the end. */
function dates(day, older, newer, what, note, more) {
  const text = dayName(day), box = el('input', { type: 'date', tabindex: '-1', 'aria-hidden': 'true', min: firstDay(), max: today(), onchange: () => { if (box.value && box.validity.valid) pick(box.value); } }); box.value = day;
  return arrows(what, older && (() => pick(older)), newer && (() => pick(newer)),
    el('div', { class: 'when' }, box, el('button', { id: 'when', 'aria-label': `${text}, choose a date`, onclick: () => { try { box.showPicker(); } catch { box.focus(); box.click(); } } }, text, icon('Down', 16, 2.8)), note && el('small', {}, note)), more);
}
const row = (name, val, note) => el('div', { class: 'item' }, el('dt', {}, name, note && el('small', {}, note)), el('dd', { class: 'val' }, val));
const list = (...rows) => { const r = rows.flat().filter(Boolean); return r.length > 0 && el('dl', {}, r); };
const btn = (t, on, a = {}) => el('button', { class: 'btn', onclick: on, disabled: !!S.busy, ...a }, t);
const quiet = (t, on, a = {}) => btn(t, on, { class: 'btn soft', ...a });
const act = (name, note, go, on, a = {}) => el('button', { class: 'item', onclick: on, disabled: !!S.busy, ...a }, el('span', { class: 't' }, name, el('small', {}, note)), el('span', { class: 'go' }, go));
/* Lowest, typical and highest of every hour, for whoever wants the numbers. */
function byHour(name, series, d) {
  const h = new Map(); for (const [t, x] of series) { const o = offset(place.at(t), t), k = Math.floor((t + o) / 3600) * 3600 - o; if (!h.has(k)) h.set(k, []); h.get(k).push(x); }
  return h.size > 0 && fold(name, table(['Hour', 'Lowest', 'Typical', 'Highest'], [...h].reverse().map(([k, x]) => [clockText(k), ...[Math.min(...x), median(x), Math.max(...x)].map(y => num(y, d))])));
}
const table = (head, rows) => el('table', {}, el('thead', {}, el('tr', {}, head.map(t => el('th', { scope: 'col' }, t)))), el('tbody', {}, rows.map(r => el('tr', {}, r.map(t => el('td', {}, t))))));
const measure = (cls = 'btn soft big wide') => S.cfg && btn('Measure pulse', live, { class: cls });
function fold(name, ...kids) { const d = el('details', { ontoggle: () => { if (d.isConnected) d.open ? S.open.add(name) : S.open.delete(name); } }, el('summary', {}, name), ...kids); d.open = S.open.has(name); return d; }
/* Two kinds of page: text on cream (a, b and c are its blocks), and a material with a sheet over it. */
const plain = (name, a, b, c) => el('div', { class: `page plain ${name}` }, el('div', { class: 'a' }, a), el('div', { class: 'b' }, b), c && el('div', { class: 'c' }, c));
const cover = (name, topic, { top, big, under = [], close }, ...sheet) => el('div', { class: `page cover ${name}` },
  el('div', { class: `face mat ${topic}` }, el('div', { class: 'top' }, top), el('div', { class: 'big' }, el('div', {}, el('h1', /^\d/.test(big) ? {} : { class: 'words' }, big === '–' ? 'No data' : big), under.filter(Boolean).map(t => el('p', {}, t))), close && el('button', { class: 'close', 'aria-label': 'Back to Today', onclick: () => history.back() }, icon('X')))),
  el('div', { class: 'sheet' }, sheet.flat().filter(Boolean)));

/* ---------- Words made from the numbers ---------- */
const tight = t => t.replaceAll(' ', '\u00a0'); /* never breaks over two lines */
/* How a night compares with the ones before it, or nothing when there are too few. */
function compared(i) {
  const n = S.nights[i], len = long(n), before = S.nights.slice(i + 1);
  for (const [word, less] of [['longest', x => long(x) < len], ['shortest', x => long(x) > len]]) {
    let k = 0; while (before[k] && less(before[k])) k++;
    if (k >= 3) return `your ${word} ${before[k] ? `since ${before[k].day > shift(n.day, -7) ? when(before[k].day, { weekday: 'long' }) : when(before[k].day, { day: 'numeric', month: 'short' })}` : 'so far'}`;
  }
  const v = before.slice(0, 14).map(long); if (v.length < 3) return '';
  const d = len - median(v); return Math.abs(d) < 1200 ? 'about as long as usual' : `${tight(span(Math.abs(d)))} ${d > 0 ? 'longer' : 'shorter'} than usual`;
}
/* When most of the deep sleep was over, if that was early in the night. */
function sleepWords(n) {
  if (!n.stages) return n.low ? `Your pulse settled to ${num(n.low)}${lowAt(n) ? ` at ${clockText(lowAt(n), n.zone)}` : ''}.` : 'The ring sent no pulse for this night.';
  const N = n.stages.length, at = [...n.stages].flatMap((c, i) => c === '0' ? [i] : []), awake = (n.spent?.[3] ?? [...n.stages].filter(c => c === '3').length * 300) / 300;
  if (awake / N > .13) return `A restless night, awake for about ${tight(span(awake * 300))}.`;
  if (at.length / N < .06) return 'There was little deep sleep this time.';
  const most = at[Math.ceil(at.length * .7) - 1] + 1; if (most / N > .56) return 'Your deep sleep was spread through the night.';
  return `Most of your deep sleep came before ${clockText(Math.ceil((n.start + most * 300) / 1800) * 1800, n.zone)}.`;
}

/* ---------- Charts ---------- */
/* Evens out the five minute steps so the line reads as one movement. */
function soft(hr) { return hr.map(([t], i) => { let s = 0, w = 0; for (let j = Math.max(0, i - 3); j <= Math.min(hr.length - 1, i + 3); j++) { if (Math.abs(hr[j][0] - t) > 1500) continue; const k = Math.exp(-((j - i) ** 2) / 4); s += k * hr[j][1]; w += k; } return [t, s / w]; }); }
function hours(start, end, w, zone) {
  const out = [], X = t => (t - start) / (end - start) * w, every = end - start > 50400 ? 4 : 2; let last = -40;
  for (let t = Math.ceil(start / 900) * 900; t < end; t += 900) { const x = X(t), c = clockText(t, zone); if (c.endsWith(':00') && c.slice(0, 2) % every === 0 && x > 20 && x < w - 20 && x - last > 40) { last = x; out.push(el('span', { style: `left:${x.toFixed(1)}px` }, c)); } }
  return el('div', { class: 'hours', 'aria-hidden': 'true' }, out);
}
const weekdays = (start, end, w) => el('div', { class: 'hours', 'aria-hidden': 'true' }, Array.from({ length: 8 }, (_, i) => shift(place.day(start), i)).map(d => { const x = (dayStart(d, place.at(end)) + 43200 - start) / (end - start) * w; return x > 16 && x < w - 16 && el('span', { style: `left:${x.toFixed(1)}px` }, when(d, { weekday: 'short' })); }));
/* One measure over time. Drag along it to read any moment; letting go returns to the point it rests on: the lowest, highest or last. */
function heartLine({ hr, start, end, zone, rest = 'low', least = 10, color, even = true, week, text: say = v => num(v) }, w, name) {
  const s = even ? soft(soft(hr)) : hr.map(p => [...p]), low = rest === 'last' ? hr.length - 1 : hr.reduce((b, p, i) => (rest === 'low' ? p[1] < hr[b][1] : p[1] > hr[b][1]) ? i : b, 0), dip = hr[low][1] - s[low][1];
  for (const p of s) p[1] += dip * Math.exp(-(((p[0] - hr[low][0]) / 900) ** 2)); /* the line goes through that real reading */
  const v = s.map(p => p[1]), mid = (Math.min(...v) + Math.max(...v)) / 2, lo = Math.min(mid - least / 2, ...v), hi = Math.max(mid + least / 2, ...v), gap = week ? Infinity : Math.min(7200, Math.max(2400, 3 * median(hr.slice(1).map((p, i) => p[0] - hr[i][0]))));
  const pts = s.map(([t, b]) => [3 + (t - start) / (end - start) * (w - 6), 34 + (hi - b) / (hi - lo) * 78, t]), g = svg('svg', { width: w, height: 122, viewBox: `0 0 ${w} 122`, role: 'img', 'aria-label': name });
  g.append(svg('path', { class: 'draw', pathLength: 1, d: pts.map((q, i) => `${i && q[2] - pts[i - 1][2] < gap ? 'L' : 'M'}${q[0].toFixed(1)} ${q[1].toFixed(1)}`).join(''), fill: 'none', stroke: 'currentColor', 'stroke-width': 3, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }));
  const dot = svg('circle', { r: 7, fill: '#3a1408', stroke: '#f6e6d2', 'stroke-width': 3 }), text = svg('text', { 'text-anchor': 'middle' }); g.append(dot, text);
  /* Under a finger the number stays above it. At rest it takes the free place nearest to its dot, beside or below it too. */
  const put = (i, rest) => {
    const [x, y, t] = pts[i], label = `${say(hr[i][1])} ${week ? dateText(t).split(' ')[0] : 'at'} ${clockText(t, zone)}`, half = label.length * 4.5, mid = Math.min(w - half, Math.max(half, x));
    const spot = (c, under) => { const near = pts.filter(q => Math.abs(q[0] - c) < half + 4).map(q => q[1]), over = Math.abs(x - c) < half + 12; return under ? Math.max(...near, over ? y : 0) + 25 : Math.max(15, Math.min(...near, over ? y : 999) - 15); };
    let best = [mid, spot(mid)], cost = y - best[1];
    if (rest) for (let c = half; c <= w - half; c += 4) for (const under of [false, true]) { const at = spot(c, under), d = Math.abs(at - 5 - y) + Math.abs(c - mid) * .45 + (under ? 6 : 0); if (at <= 122 && d < cost) { cost = d; best = [c, at]; } }
    dot.setAttribute('cx', x); dot.setAttribute('cy', y); text.setAttribute('x', best[0]); text.setAttribute('y', best[1]); text.textContent = label;
  };
  const box = el('div', { class: 'line', ...(color && { style: `color:${color}` }) }, g, week ? weekdays(start, end, w) : hours(start, end, w, zone)), at = e => { const x = e.clientX - box.getBoundingClientRect().left; let b = 0; pts.forEach((q, i) => { if (Math.abs(q[0] - x) < Math.abs(pts[b][0] - x)) b = i; }); put(b); };
  for (const k of ['pointermove', 'pointerdown']) box.addEventListener(k, at); for (const k of ['pointerleave', 'pointercancel']) box.addEventListener(k, () => put(low, true)); put(low, true); return box;
}
const nightLine = (n, w) => n.hr?.length > 5 && el('section', { class: 'panel' }, el('h2', {}, 'Pulse through the night'), heartLine(n, w - 20, `Pulse through the night, lowest ${num(n.low)} at ${clockText(lowAt(n), n.zone)}`));

/* One reading of the night: its middle value in a row, and its whole curve when the row is opened. */
const curveOf = (n, k) => (n.lines?.[k] || []).flatMap((v, i) => v === null ? [] : [[n.start + i * 300 + 150, v]]);
function nightCurve(n, k, w, title) {
  const c = curveOf(n, k), [color, least, rest] = CURVE[k], top = Math.max(...c.map(x => x[1])), text = k === 'moves' ? v => v < top * .12 ? 'still' : v < top * .45 ? 'some' : 'a lot' : v => show(k, v);
  return c.length > 5 && el('section', { class: 'panel' }, title && el('h2', {}, title), heartLine({ hr: c, start: n.start, end: n.end, zone: n.zone, color, least, rest, text }, w - 20, `${KEYS[k]?.[0] || 'Movement'} through the night`));
}
function nightRows(n, i, w, keys) {
  return el('div', { class: 'rows' }, keys.map(k => {
    let name = 'Movement', val, note; const c = curveOf(n, k);
    if (k === 'moves') {
      if (n.moves == null || c.length < 6) return null;
      const u = usual('moves', i), x = u ? n.moves / u : 0; val = !u ? '' : x > 1.3 ? 'Restless' : x < .75 ? 'Calmer' : 'As usual'; note = `most at ${clockText(c.reduce((a, b) => b[1] > a[1] ? b : a)[0], n.zone)}`;
    } else { name = KEYS[k][0]; val = show(k, n[k]); note = versus(k, i); }
    const words = [el('span', { class: 't' }, name, note && el('small', {}, note))], chart = nightCurve(n, k, w);
    if (!chart) return el('div', { class: 'item' }, words, el('span', { class: 'val' }, val));
    const s = soft(c), line = spark(Array.from({ length: Math.min(24, s.length) }, (_, j, a = Math.min(24, s.length)) => s[Math.round(j * (s.length - 1) / (a - 1))][1])); line.style.color = CURVE[k][0];
    const d = fold(name, chart); d.firstChild.replaceChildren(...words, line, el('span', { class: 'val' }, val)); d.firstChild.addEventListener('click', () => d.classList.add('open')); return d;
  }));
}

const LAYERS = [['Deep', 0, '#451634'], ['Light', 1, '#a34a5c'], ['REM', 2, '#e5743d'], ['Awake', 3, '#dc9b34']];
function stagesBox(n, w) {
  if (!n.stages) return null;
  const N = n.stages.length, Y = [66, 44, 22, 0], runs = []; for (let i = 0; i < N; i++) { const s = +n.stages[i]; if (runs.at(-1)?.s === s) runs.at(-1).n++; else runs.push({ s, i, n: 1 }); }
  const g = svg('svg', { class: 'wipe', width: w, height: 82, viewBox: `0 0 ${w} 82`, role: 'img', 'aria-label': 'Sleep stages through the night' }), X = i => i / N * w;
  runs.forEach((r, k) => { const p = runs[k - 1]; if (p) g.append(svg('path', { d: `M${X(r.i).toFixed(1)} ${Math.min(Y[p.s], Y[r.s]) + 8}V${Math.max(Y[p.s], Y[r.s]) + 8}`, stroke: '#d9b79c', 'stroke-width': 1.5 })); });
  for (const r of runs) g.append(svg('rect', { x: X(r.i).toFixed(1), y: Y[r.s], width: Math.max(3, X(r.n)).toFixed(1), height: 16, rx: Math.min(5, Math.max(3, X(r.n)) / 2).toFixed(1), fill: LAYERS[r.s][2] }));
  const len = LAYERS.map(([, s]) => n.spent ? n.spent[s] : runs.filter(r => r.s === s).reduce((a, r) => a + r.n * 300, 0)), most = Math.max(...len);
  return [el('section', {}, el('p', { class: 'small', style: 'margin-bottom:12px' }, 'Sleep stages, estimate'), g, hours(n.start, n.end, w)),
    el('dl', {}, LAYERS.map(([name, s, c]) => el('div', { class: 'stage' }, el('dt', {}, name), el('dd', { class: 'track' }, len[s] > 0 && el('i', { style: `width:${(len[s] / most * 100).toFixed(1)}%;background:${c}` })), el('dd', { class: 'val' }, span(len[s])))))];
}
/* Bars cut out of one picture of the material, so it runs on from bar to bar. items: { v, text, label, name, on, open } */
function bars(topic, items, w, h, cls = '') {
  const step = w / items.length, gap = Math.min(10, step * .2), b = step - gap, top = Math.max(...items.map(x => x.v || 0)), few = items.length <= 7, r = Math.min(12, b / 2.4), X = i => (i + .5) * step, at = items.findLastIndex(x => x.v === top), half = x => Math.max(18, (x.text || '').length * 3.6), put = i => `left:${Math.min(w - half(items[i]), Math.max(half(items[i]), X(i))).toFixed(1)}px;bottom:${((items[i].v ? Math.max(4, items[i].v / top * h) : 0) + 3).toFixed(1)}px`;
  const pic = Math.max(w, h * .85);
  const box = el('div', { class: `bars ${cls}`, style: `width:${w}px;height:${h}px` }, items.map((x, i) => {
    const bh = x.v ? Math.max(4, x.v / top * h) : 0, left = i * step + gap / 2;
    return [bh > 0 && el('i', { class: `col mat ${topic}`, style: `--i:${few ? i : i / 4};left:${left.toFixed(1)}px;width:${b.toFixed(1)}px;height:${bh.toFixed(1)}px;border-radius:${r}px ${r}px 0 0;background-size:${pic.toFixed(0)}px auto;background-position:${-left.toFixed(1)}px ${(bh - h - 40).toFixed(1)}px` }),
      bh > 0 && (few || i === at) && el('span', { class: `num${x.on ? ' on' : ''}`, style: put(i) }, x.text),
      x.label && el('span', { class: `day${x.on ? ' on' : ''}`, style: `left:${X(i).toFixed(1)}px` }, x.label),
      x.open && el('button', { class: 'hit bar', 'aria-label': x.name, style: `left:${(i * step).toFixed(1)}px;width:${step.toFixed(1)}px`, onclick: x.open })];
  }).flat().filter(Boolean));
  /* Many bars have one number. It follows the finger, and returns to the highest bar. */
  const n = box.querySelector('.num'); if (!cls.includes('drag') || !n) return box;
  const go = i => { n.style.cssText = put(i); n.textContent = items[i].text; };
  for (const k of ['pointermove', 'pointerdown']) box.addEventListener(k, e => go(Math.min(items.length - 1, Math.max(0, Math.floor((e.clientX - box.getBoundingClientRect().left) / step))))); for (const k of ['pointerleave', 'pointercancel']) box.addEventListener(k, () => go(at));
  return box;
}
/* From the coolest to the warmest of each day, with a line at the middle. items: { v: [low, middle, high], label, name, on, open } */
function ranges(topic, items, w, h) {
  const all = items.flatMap(x => x.v || []), lo = Math.min(...all), hi = Math.max(...all, lo + 2), step = w / items.length, b = Math.min(30, step - 14), Y = v => (hi - v) / (hi - lo) * h;
  return el('div', { class: 'bars', style: `width:${w}px;height:${h}px` }, items.map((x, i) => {
    const mid = (i + .5) * step, top = x.v && Math.min(Y(x.v[2]), Y(x.v[0]) - b), bh = x.v && Y(x.v[0]) - top;
    return [x.v && el('i', { class: `col range mat ${topic}`, style: `--i:${i};--m:${Math.min(bh - 8, Math.max(8, Y(x.v[1]) - top)).toFixed(1)}px;left:${(mid - b / 2).toFixed(1)}px;top:${top.toFixed(1)}px;bottom:auto;width:${b}px;height:${bh.toFixed(1)}px;border-radius:${b / 2}px;background-size:${w}px auto;background-position:${(b / 2 - mid).toFixed(1)}px ${(-top - 40).toFixed(1)}px` }),
      x.v && el('span', { class: `num${x.on ? ' on' : ''}`, style: `left:${mid.toFixed(1)}px;bottom:${(h - top + 3).toFixed(1)}px` }, num(x.v[1], 1)),
      el('span', { class: `day${x.on ? ' on' : ''}`, style: `left:${mid.toFixed(1)}px` }, x.label),
      x.open && el('button', { class: 'hit bar', 'aria-label': x.name, style: `left:${(i * step).toFixed(1)}px;width:${step.toFixed(1)}px`, onclick: x.open })];
  }).flat().filter(Boolean));
}
const chart = (name, note, node) => el('section', {}, el('div', { class: 'head' }, el('h2', {}, name), el('span', {}, note)), node);
function spark(v) {
  const k = v.filter(x => x !== null), lo = Math.min(...k), hi = Math.max(...k), d = Math.max(hi - lo, Math.abs(hi) * .02, .1), mid = (hi + lo) / 2, p = v.map((x, i) => x === null ? null : [6 + i * 98 / Math.max(1, v.length - 1), 19 - (x - mid) / d * 24]).filter(Boolean), s = svg('svg', { class: 'spark', width: 110, height: 38, viewBox: '0 0 110 38', 'aria-hidden': 'true' });
  s.append(svg('path', { class: 'draw', pathLength: 1, d: 'M' + p.map(q => q.map(z => z.toFixed(1)).join(' ')).join('L'), fill: 'none', stroke: 'currentColor', 'stroke-width': 2.5, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }), svg('circle', { cx: p.at(-1)[0], cy: p.at(-1)[1], r: 4.5, fill: '#3a1408' })); return s;
}

/* ---------- Today ---------- */
/* Everything the screens need to know about one day. */
function dayFacts() {
  const past = S.day, id = past || today(), i = past ? S.nights.findIndex(n => n.day === past) : S.nights.length ? 0 : -1, n = S.nights[i], day = S.days[id], now = Date.now() / 1000;
  const { hr, skin } = past ? S.pulse.get(past) || { hr: [], skin: [] } : { hr: S.hr.filter(([t]) => place.day(t) === id), skin: S.skin.filter(([t]) => place.day(t) === id) }, v = hr.map(x => x[1]), last = S.hr.at(-1), at = x => x && (x[0] > now - 64800 ? `at ${clockText(x[0])}` : dateText(x[0]));
  return { past, id, i, n, day, hr, v, last, skin, warm: S.skin.at(-1), warmAt: at(S.skin.at(-1)), range: v.length > 0 && `${num(Math.min(...v))} to ${num(Math.max(...v))}`, lastAt: at(last), late: n && n.day !== id };
}
/* Number and note of each card. The page behind a card starts with the same number. */
function facts(f, name) {
  const { n, i, day, v, last, past } = f, of = f.late ? `night to ${dayText(n.day)}` : '';
  if (name === 'Sleep') return n ? [span(long(n)), of || `${clockText(n.start, n.zone)} to ${clockText(n.end, n.zone)}`] : ['–', past ? 'no night stored' : 'after your first night'];
  if (name === 'Steps') return day ? [round(day.steps), `${day.active} active minutes`] : ['–', past ? 'nothing stored' : 'nothing yet today'];
  if (name === 'Variability') return n?.hrv != null ? [show('hrv', n.hrv), of || versus('hrv', i) + (versus('hrv', i).startsWith('usually') ? ' ms' : '') || 'last night'] : ['–', past ? 'no night stored' : 'after your first night'];
  if (name === 'Temperature') return !past && f.warm ? [`${num(f.warm[1], 1)}°`, `last, ${f.warmAt}`] : day?.skin ? [`${num(day.skin[1], 1)}°`, 'typical while awake'] : n?.temp != null ? [`${num(n.temp, 1)}°`, of || 'asleep'] : ['–', past ? 'nothing stored' : 'nothing yet'];
  return n?.low != null ? [num(n.low), lowAt(n) ? `lowest, at ${clockText(lowAt(n), n.zone)}` : 'lowest'] : past ? v.length ? [num(median(v)), 'typical'] : ['–', 'nothing stored'] : last ? [num(last[1]), `last, ${f.lastAt}`] : ['–', 'nothing yet'];
}
function openCard(name, from) {
  if (name === 'Sleep') return morph(from, () => { S.tab = 'Sleep'; S.card = null; });
  morph(from, () => { S.card = name; history.pushState({ card: name }, ''); });
}
/* The card grows into its page where the browser can do that. */
function morph(from, change, back) {
  const go = () => { change(); render(back ? '' : 'new'); scrollTo(0, 0); const c = back && $(`[data-card=${back}]`); if (c) c.style.viewTransitionName = 'face'; };
  if (!document.startViewTransition || CALM.matches) { back = null; return go(); }
  if (from) from.style.viewTransitionName = 'face';
  document.startViewTransition(go).finished.catch(() => {}).finally(() => { for (const c of document.querySelectorAll('.card')) c.style.viewTransitionName = ''; });
}
function wallet(f) {
  return el('div', { class: 'wallet' }, Object.entries(TOPIC).map(([name, topic]) => { const [big, note] = facts(f, name), c = el('button', { class: `card mat ${topic}`, 'data-card': name, 'aria-label': `${name}, ${big === '–' ? 'no data' : big}, ${note}. Open`, onclick: () => openCard(name, c) }, el('span', { class: 'chip' }, icon(name)), el('div', {}, el('b', {}, name), el('small', {}, note)), el('span', { class: 'serif' }, big)); return c; }));
}
/* A number inside the sentence. Tapping it opens the same page as its card. */
const hi = (name, text) => el('button', { class: `hi ${TOPIC[name]}`, 'aria-label': `${text}, open ${name}`, onclick: () => openCard(name, $(`[data-card=${name}]`)) }, text);
const mark = (name, text) => el('span', { class: `hi ${TOPIC[name]}` }, text);
/* A comma or full stop stays on the line of the number before it. */
const lead = (...parts) => { for (let i = 1; i < parts.length; i++) if (parts[i - 1]?.nodeName && /^[,.]/.test(parts[i])) { parts[i - 1] = el('span', { class: 'keep' }, parts[i - 1], parts[i][0]); parts[i] = parts[i].slice(1); }
  const h = el('h1', { class: 'say' }, parts); if (h.textContent.length > 125) h.classList.add('long'); return h; };
const SIGN = ['No signs', 'Some signs', 'Strong signs'], openSigns = () => openCard('Signs');
const signPill = level => el('button', { class: 'hi warm', 'aria-label': `${SIGN[level]} of strain, open`, onclick: openSigns }, SIGN[level]);
const learning = s => s.known < LEARN ? `learning, ${s.known} of ${LEARN} nights` : 'too little was measured';
/* Below the cards: what the early warning says, also when there is nothing to warn about. */
function signRow(f) {
  if (!f.n) return null; const s = signOf(f.i);
  return el('button', { class: 'item signs', onclick: openSigns }, el('span', { class: 't' }, 'Early warning', el('small', {}, s.level === null ? learning(s) : sickOn(f.id) ? `sick since ${dayText(sickOn(f.id).from)}` : f.late ? `night to ${dayText(f.n.day)}` : 'compared with your usual nights')), el('span', { class: 'go' }, s.level === null ? 'Open' : SIGN[s.level]));
}
function sentence(f) {
  const { n, i, day, v, last, past, late } = f, out = [], walked = day && day.steps >= 50, steps = walked && [past ? 'you walked about ' : 'you have walked about ', hi('Steps', round(day.steps)), past ? ' steps.' : ' steps so far.'];
  const cap = p => p && [p[0].replace('you', 'You'), ...p.slice(1)];
  const sign = n && !late ? signOf(i).level : 0;
  if (sign) {
    const u = usual('low', i), d = u === null || n.low == null ? 0 : Math.round(n.low) - Math.round(u);
    out.push(signPill(sign), ` of strain ${past ? 'that' : 'last'} night. You slept `, hi('Sleep', span(long(n))), ...(n.low != null ? [' and your pulse settled to ', hi('Pulse', num(n.low)), d > 2 ? `, ${d} above your usual.` : '.'] : ['.']));
  } else if (n) {
    const c = compared(i); out.push(late ? `Your latest night, to ${when(n.day, { weekday: 'long' })}, was ` : 'A night of ', hi('Sleep', span(long(n))), late ? ' long' : '', c && !late ? `, ${c}` : '', '. ');
    if (n.low != null && !late) {
      const u = usual('low', i), d = u === null ? 0 : Math.round(n.low) - Math.round(u), pulse = ['Your pulse settled to ', hi('Pulse', num(n.low))];
      out.push(...(Math.abs(d) > 4 ? [...pulse, `, ${Math.abs(d)} ${d > 0 ? 'above' : 'below'} your usual. `, cap(steps)] : [...pulse, ...(steps ? [' and ', steps] : ['.'])]));
    } else out.push(cap(steps));
  } else if (past) {
    if (!v.length && !day) out.push('Nothing was stored for this day.');
    else out.push('No sleep was stored for this day. ', ...(v.length ? ['Your pulse was mostly ', hi('Pulse', num(median(v))), ...(steps ? [' and ', steps] : ['.'])] : [cap(steps)]));
  } else if (last) out.push('Your last pulse was ', hi('Pulse', num(last[1])), ...(steps ? [' and ', steps] : ['.']), ' Wear the ring to bed for your first night.');
  else out.push('Wear the ring to bed tonight, then sync in the morning.');
  return lead(...out.flat());
}
/* Nothing set up yet: the whole app can be opened, and this page says where to begin. */
function welcome() {
  const can = DEMO || navigator.bluetooth, a = [(can ? btn : quiet)('Set up ring', () => open('Ring')), !DEMO && (can ? quiet : btn)('Open demo', () => openDemo())].filter(Boolean);
  const promise = { Sleep: 'your nights, hour by hour', Pulse: 'all day, asleep and live', Steps: 'worked out from movement', Variability: 'how rested your heart is', Temperature: 'your skin, day and night' };
  return plain('Today', [el('p', { class: 'name' }, 'Your ring'), lead(DEMO ? 'No ring yet. Set it up in three steps.' : 'No ring yet. Set it up, or look around with made-up data.'), el('div', { class: a.length > 1 ? 'two' : '' }, can ? a : a.reverse())],
    el('div', { class: 'wallet' }, Object.entries(TOPIC).map(([name, topic]) => el('div', { class: `card mat ${topic}` }, el('span', { class: 'chip' }, icon(name)), el('div', {}, el('b', {}, name), el('small', {}, promise[name]))))));
}
/* Beside the date: how fresh the page is and a sync, or on a past day the way back to today. */
const syncPill = () => el('button', { class: `pill${S.busy ? ' busy' : ''}`, 'aria-label': S.busy || 'Sync the ring', disabled: !!S.busy, onclick: doSync }, icon('Sync', 20, 2.4), 'Sync');
const freshness = () => !S.cfg.last ? 'not synced yet' : `synced ${place.day(S.cfg.last) === today() ? clockText(S.cfg.last) : dateText(S.cfg.last)}`;
function todayScreen() {
  if (!S.cfg && !S.nights.length) return welcome();
  if (S.card) return { Pulse: pulsePage, Steps: stepsPage, Variability: calmPage, Temperature: warmPage, Signs: signsPage }[S.card]();
  const f = dayFacts(), behind = S.cfg && (!S.cfg.last || place.day(S.cfg.last) <= f.id) && (f.late || (f.past && !f.n));
  const beside = f.past ? el('button', { class: 'pill', 'aria-label': 'Back to today', onclick: () => pick(null) }, 'Today') : S.cfg && syncPill();
  return plain('Today', [dates(f.id, f.id > firstDay() && shift(f.id, -1), f.past && shift(f.id, 1), 'day', !f.past && S.cfg && freshness(), beside), sentence(f), behind && el('p', { class: 'lead small' }, 'Sync the ring to get the rest of it.')],
    wallet(f), (!f.past || f.n) && [!f.past && measure(), signRow(f)]);
}

/* ---------- The pages behind the cards ---------- */
const cardTop = f => dates(f.id, f.id > firstDay() && shift(f.id, -1), f.past && shift(f.id, 1), 'day');
function pulsePage() {
  const f = dayFacts(), { n, i, hr, v, last, past } = f, w = view().sheet, [big, note] = facts(f, 'Pulse');
  const u = n && usual('low', i), d = u ? Math.round(n.low) - Math.round(u) : 0;
  return cover('Pulse', 'pulse', { top: cardTop(f), big, close: true, under: [note === 'typical' ? 'typical pulse of the day' : `${note[0].toUpperCase()}${note.slice(1)}`, f.late && `night to ${dayText(n.day)}`] },
    el('h2', { class: 'claim' }, u ? Math.abs(d) <= KEYS.low[3] ? 'Your pulse came down as far as it usually does.' : `Your lowest pulse was ${Math.abs(d)} ${d > 0 ? 'above' : 'below'} your usual ${num(u)}.` : v.length ? `Your pulse ran from ${f.range} during the day.` : last && !past ? 'Wear the ring to see your pulse through the day.' : 'No pulse was stored for this day.'),
    n && nightLine(n, w), hr.length > 5 && el('section', { class: 'panel' }, el('h2', {}, 'Pulse through the day'), heartLine({ hr, start: hr[0][0], end: hr.at(-1)[0] }, w - 20, `Pulse through the day, ${f.range}`)),
    list(v.length > 0 && row('Typical pulse', num(median(v)), `${past ? 'this day' : 'today'}, ${f.range}`), !past && last && row('Latest pulse', num(last[1]), f.lastAt), n?.avg != null && row(KEYS.avg[0], num(n.avg), `at night, ${versus('avg', i) || 'nothing to compare yet'}`)),
    !past && measure('btn big wide'),
    byHour('Heart rate by hour', hr));
}
const warmDay = id => { const v = Object.entries(S.days).filter(([d, x]) => x.skin && d < id && d >= shift(id, -14)).map(([, x]) => x.skin[1]); return v.length >= 3 ? median(v) : null; };
function warmPage() {
  const f = dayFacts(), { n, i, id, day, skin, warm, past } = f, w = view().sheet, [big, note] = facts(f, 'Temperature'), mine = day?.skin, u = warmDay(id), d = mine && u ? mine[1] - u : 0, c = v => `${num(v, 1)} °C`;
  const words = !mine ? skin.length ? 'A few more hours awake, then this day can be compared.' : past ? 'No skin temperature was stored for this day.' : 'Wear the ring, then sync to see your skin temperature today.' : u === null ? 'Your usual shows here after three days.' : Math.abs(d) <= .6 ? `Your skin ${past ? 'was' : 'is'} about as warm as it usually is by day.` : d > 0 ? `Your skin ${past ? 'was' : 'is'} ${num(d, 1)} °C warmer than usual by day.` : `Your skin ${past ? 'was' : 'is'} ${num(-d, 1)} °C cooler than usual by day. Cold air often does that.`;
  const items = week(id, x => [S.days[x]?.skin, S.days[x]?.skin ? `${c(S.days[x].skin[1])}, ${num(S.days[x].skin[0], 1)} to ${num(S.days[x].skin[2], 1)}` : '']);
  return cover('Temperature', 'warm', { top: cardTop(f), big, close: true, under: [big === '–' ? note : `Skin, ${note.replace('last, ', 'measured ')}`] }, el('h2', { class: 'claim' }, words),
    skin.length > 2 && el('section', { class: 'panel' }, el('h2', {}, 'Skin through the day'), heartLine({ hr: skin, start: skin[0][0], end: skin.at(-1)[0], rest: past ? 'high' : 'last', least: 2, color: '#8f2f41', text: c }, w - 20, `Skin temperature through the day, ${num(Math.min(...skin.map(x => x[1])), 1)} to ${num(Math.max(...skin.map(x => x[1])), 1)} °C`)),
    items.some(x => x.v) && chart('While awake', 'seven days, °C', ranges('warm', items, w, 150)),
    list(!past && warm && row('Latest', c(warm[1]), f.warmAt), mine && row('Awake', c(mine[1]), `mostly ${num(mine[0], 1)} to ${num(mine[2], 1)}${u ? `, usually ${num(u, 1)}` : ''}`), n?.temp != null && row('Asleep', show('temp', n.temp), f.late ? `night to ${dayText(n.day)}` : versus('temp', i))),
    !past && S.cfg && btn('Sync for the newest', doSync, { class: 'btn big wide' }),
    byHour('Temperature by hour', skin, 1),
    el('p', { class: 'small' }, 'The ring measures the skin of your finger by itself, all day. That is not your body temperature: cold air or washing your hands moves it by several degrees. It is steadiest at night, so compare nights to spot a fever.'));
}
/* The seven days that end on the day shown. */
const week = (id, of, name) => Array.from({ length: 7 }, (_, i) => { const day = shift(id, i - 6), [v, text] = of(day); return { v, text, label: when(day, { weekday: 'short' }), on: i === 6, name: `${dayName(day)}, ${text || 'no data'}`, open: v ? () => pick(day) : null }; });
const short = n => n < 1000 ? String(Math.round(n / 50) * 50) : `${(n / 1000).toFixed(1)}k`;
function stepsPage() {
  const f = dayFacts(), { id, day, past } = f, w = view().sheet, [big, note] = facts(f, 'Steps'), full = Object.entries(S.days).filter(([d]) => d < id && d >= shift(id, -14)).map(([, d]) => d.steps), u = full.length >= 3 ? median(full) : null, d = day && u ? day.steps - u : 0;
  const words = !day ? 'No movement was stored for this day.' : u === null ? 'Your usual shows here after three full days.' : !past ? `You usually walk about ${round(u)} steps in a full day.` : Math.abs(d) < Math.max(500, u * .1) ? 'About as many steps as usual.' : `About ${round(Math.abs(d))} ${d > 0 ? 'more' : 'fewer'} steps than usual.`;
  const best = Object.entries(S.days).filter(([d]) => d <= id && d >= shift(id, -29)).sort((a, b) => b[1].steps - a[1].steps)[0], items = week(id, x => [S.days[x]?.steps, S.days[x] ? short(S.days[x].steps) : '']);
  return cover('Steps', 'steps', { top: cardTop(f), big, close: true, under: [day ? `steps, about${past ? '' : ', so far'}` : note, day && note] }, el('h2', { class: 'claim' }, words),
    items.some(x => x.v) && chart('Steps', 'seven days', bars('steps', items, w, 150)),
    day?.hours?.some(x => x) && chart('Through the day', 'steps by hour', bars('steps', day.hours.map((v, h) => ({ v, text: `${v < 25 ? 'no steps' : round(v)} at ${h}:00`, label: h % 6 === 0 && `${h}:00` })), w, 120, 'drag')),
    list(day && row('Active', `${day.active} min`, 'a brisk walk or more'), day?.light != null && row('Light', span(day.light * 60), 'chores and easy walking'), u && row('Usual day', round(u), 'middle of the last two weeks'), best && row('Best day', round(best[1].steps), `${dayText(best[0])}, last 30 days`)),
    day?.hours?.some(x => x) && fold('Steps by hour', table(['Hour', 'Steps'], day.hours.flatMap((v, h) => v >= 25 ? [[`${String(h).padStart(2, '0')}:00`, round(v)]] : []))),
    el('p', { class: 'small' }, 'The ring sends how much you move, not steps. The app turns that into a walking pace, so cycling or housework can count wrongly.'));
}
function calmPage() {
  const f = dayFacts(), { n, i, id, past } = f, w = view().sheet, [big] = facts(f, 'Variability'), u = n && usual('hrv', i), d = u && n.hrv != null ? n.hrv - u : 0, night = x => S.nights.find(y => y.day === x)?.hrv;
  const words = n?.hrv == null ? past ? 'No sleep was stored for this day.' : 'Wear the ring to bed, then sync in the morning.' : !u ? 'Your usual shows here after a few nights.' : Math.abs(d) <= KEYS.hrv[3] ? 'Right where it usually is for you.' : d > 0 ? 'Higher than usual, often a sign of good rest.' : 'Lower than usual. Strain, alcohol or a cold can do that.';
  const items = week(n?.day || id, x => [night(x), night(x) == null ? '' : num(night(x))]);
  return cover('Variability', 'calm', { top: cardTop(f), big, close: true, under: [n?.hrv != null && 'heart rate variability asleep', n && (f.late ? `night to ${dayText(n.day)}` : u && `usually ${num(u)} ms`)] }, el('h2', { class: 'claim' }, words),
    n && nightCurve(n, 'hrv', w, 'Variability through the night'), items.some(x => x.v) && chart('Variability', 'seven nights, ms', bars('calm', items, w, 150)),
    n && nightRows(n, i, w, ['breath', 'temp', 'spo2']),
    el('p', { class: 'small' }, 'Variability is how uneven the time between heartbeats is. Compare it only with your own usual. Oxygen is an estimate. This is not a medical device.'));
}

/* ---------- Early warning ---------- */
/* The day shown is the day meant, so an illness that began earlier can be marked from that day. */
function usualRows(id) {
  const { sick, from } = S.usual, open = sick.find(x => !x.to), rest = sick.filter(x => x !== open), d = dayText(id), free = { disabled: false };
  const since = () => setUsual({ sick: [...rest.filter(x => x.from < id).map(x => x.to >= id ? { ...x, to: shift(id, -1) } : x), { from: id, to: null }] });
  const well = () => setUsual({ sick: open.from < id ? [...rest, { from: open.from, to: shift(id, -1) }] : rest });
  const again = () => confirm('Learn your usual again from today? The early warning is then quiet until 14 new nights are in. No data is deleted, and you can undo it.') && setUsual({ from: today() });
  return el('section', { class: 'group' }, el('h2', {}, 'Your usual'),
    open && id >= open.from ? act('I am well again', open.from === id ? `marked as sick from ${d}` : `since ${d}. Sick from ${dayText(open.from)}`, 'Done', well, free)
      : act(open ? 'It started earlier' : 'I am sick', open ? `sick since ${d}, not ${dayText(open.from)}` : sickOn(id) ? 'this day is marked already' : `since ${d}. Not counted as usual`, 'Mark', since, { disabled: !open && !!sickOn(id) }),
    !open && id === today() && el('p', { class: 'small', style: 'padding:0 0 14px' }, 'Did it start earlier? Go back to that day first, then mark it.'),
    rest.map(x => act(`Sick ${x.from === x.to ? dayText(x.from) : `${dayText(x.from)} to ${dayText(x.to)}`}`, 'not counted as usual', 'Remove', () => setUsual({ sick: sick.filter(y => y !== x) }), free)),
    from ? act('Started over', `only nights from ${dayText(from)} count`, 'Undo', () => setUsual({ from: null }), free) : act('Start over', 'forget what is usual and learn it again', 'Reset', again, free));
}
function signsPage() {
  const f = dayFacts(), { n, i } = f, s = signOf(i), odd = s.parts.filter(p => p.points), one = s.level > 0, prev = one && signOf(i + 1).level > 0;
  const words = !n ? f.past ? 'No sleep was stored for this day.' : 'Wear the ring to bed, then sync in the morning.' : s.level === null ? s.known < LEARN ? `It gets to know your normal nights first. ${LEARN - s.known} more to go.` : 'The ring measured too little of this night to tell.'
    : one ? `Your body worked harder than usual${prev ? ', two nights in a row' : ''}. ${s.level > 1 ? 'Rest, and watch how you feel.' : 'Take it easy.'}` : odd.length ? 'One reading was off, which means little by itself.' : 'Your night looks like your usual ones.';
  const ill = n && sickOn(f.id), sickWords = one ? 'You are marked as sick, and your body is still working harder than usual. Rest.' : 'You are marked as sick, but your night looks like your usual ones.';
  const names = { ...Object.fromEntries(Object.keys(SIGNS).map(k => [k, KEYS[k][0]])), temp: 'Skin asleep' };
  const line = p => { const d = Math.abs(p.v - p.usual), up = SIGNS[p.k][0] > 0; return el('div', { class: 'item trend' }, el('dt', {}, names[p.k], el('small', {}, p.points ? `${show(p.k, d)} ${up ? 'above' : 'below'} usual` : 'as usual')), el('dd', {}, spark(S.nights.slice(i, i + 14).reverse().map(x => x[p.k] ?? null))), el('dd', { class: `val${p.points ? ' odd' : ''}` }, show(p.k, p.v))); };
  const earlier = n ? S.nights.slice(i + 1, i + 31).map((x, k) => [x, signOf(i + 1 + k).level]).filter(x => x[1]) : [];
  return cover('Signs', one ? 'warm' : 'calm', { top: cardTop(f), big: !n ? 'No night' : s.level === null ? 'Learning' : SIGN[s.level], close: true, under: [n && (f.late ? `night to ${dayText(n.day)}` : one ? 'of strain' : s.level === null ? `${Math.min(s.known, LEARN)} of ${LEARN} nights` : 'of strain')] },
    el('h2', { class: 'claim' }, ill && s.level !== null ? sickWords : words), s.parts.length > 0 && list(s.parts.map(line)),
    one && !ill && el('p', { class: 'lead' }, 'A cold on its way can look like this. So can alcohol, hard training, a late meal, a hot room, travel or a bad night.'),
    usualRows(f.id), earlier.length > 0 && el('section', { class: 'group' }, el('h2', {}, 'Earlier signs'), earlier.slice(0, 6).map(([x, l]) => act(when(x.day, { weekday: 'long', day: 'numeric', month: 'short' }), l > 1 ? 'strong signs' : 'some signs', 'Show', () => pick(x.day), { disabled: false }))),
    el('p', { class: 'small' }, `Compares skin temperature, lowest pulse, breathing and variability with your own last six weeks. Several have to be off together, or one far off for two nights. It can miss an illness and it can be wrong. If you feel unwell, trust that and not the ring. This is not a medical device.`));
}

/* ---------- Sleep ---------- */
function sleepScreen() {
  if (!S.nights.length) return cover('Sleep', 'sleep', { top: el('p', { class: 'name' }, 'Sleep'), big: 'Tonight' }, el('h2', { class: 'claim' }, 'Wear the ring to bed, then sync in the morning.'), el('p', { class: 'lead' }, 'Your night shows up here.'));
  const i = S.day ? S.nights.findIndex(n => n.day === S.day) : 0, n = S.nights[i], id = n?.day || S.day;
  const top = dates(id, S.nights.find(x => x.day < id)?.day, S.nights.findLast(x => x.day > id)?.day, 'night');
  if (!n) return cover('Sleep', 'sleep', { top, big: 'No night' }, el('h2', { class: 'claim' }, 'No sleep was stored for this day.'));
  const w = view().sheet, s = asleep(n), v = (n.hr || []).map(x => x[1]);
  return cover('Sleep', 'sleep', { top, big: span(long(n)), under: [`In bed, ${clockText(n.start, n.zone)} to ${clockText(n.end, n.zone)}${away(n) ? `, ${zoneName(n.zone, n.end)} time` : ''}`, s && `Asleep about ${span(s)}`] },
    el('h2', { class: 'claim' }, sleepWords(n)), stagesBox(n, w), nightLine(n, w),
    list(row(KEYS.avg[0], show('avg', n.avg), [versus('avg', i), v.length && `${num(Math.min(...v))} to ${num(Math.max(...v))}`].filter(Boolean).join(', '))), nightRows(n, i, w, ['hrv', 'breath', 'temp', 'spo2', 'moves']), !DEMO && zoneRow(n),
    el('p', { class: 'small' }, `${n.source === 'estimate' ? 'The ring sent no bedtime, so it is estimated from sleep readings. ' : ''}${n.spent ? 'Stages are worked out from every heartbeat, your movement and skin temperature. They are an estimate, not a sleep lab. ' : n.stages ? 'The ring sent too little of this night for the full sleep model, so these stages are a rough guess from pulse, its variability and movement. ' : ''}Oxygen is an estimate. This is not a medical device.`));
}

/* Named after its city. The ring keeps only the offset, so the name comes from a place you were in with the same one. */
function zoneName(zone, t) {
  if (typeof zone === 'number') { const x = S.zones.find(y => typeof y.zone === 'string' && offset(y.zone, t) === zone * 60); if (x) return zoneName(x.zone, t); const m = Math.abs(zone); return `UTC${zone < 0 ? '−' : '+'}${Math.floor(m / 60)}${m % 60 ? `:${m % 60}` : ''}`; }
  return zone.split('/').at(-1).replaceAll('_', ' ');
}
const away = n => n.zone != null && offset(n.zone, n.end) !== offset(HERE, n.end);
function zoneRow(n) {
  const now = n.zone ?? HERE, near = [...new Set([now, ...S.zones.map(x => x.zone), HERE])].filter((z, i, a) => !i || (typeof z === 'string' && zoneName(z) !== zoneName(a[0], n.end)));
  const opt = z => el('option', { value: z, selected: z === now }, zoneName(z, n.end)), box = el('select', { 'aria-label': 'Time zone of this night', disabled: !!S.busy }, near.map(opt));
  /* The whole list is long, so it is only built when it is about to open. */
  const fill = () => { if (box.length > near.length) return; const all = (Intl.supportedValuesOf?.('timeZone') || []).filter(z => z.includes('/') && !near.includes(z)); if (all.length) box.append(el('optgroup', { label: 'Everywhere' }, all.sort((a, b) => zoneName(a).localeCompare(zoneName(b))).map(opt))); };
  for (const k of ['pointerdown', 'focus']) box.addEventListener(k, fill);
  box.addEventListener('change', () => setZone(n, /^-?\d+$/.test(box.value) ? +box.value : box.value));
  return el('label', { class: 'item zone' }, el('span', { class: 't' }, 'Time zone', el('small', {}, 'where you slept, tap to change')), el('span', { class: 'go' }, zoneName(now, n.end)), box);
}

/* ---------- Trends ---------- */
/* Minutes since noon, so an evening and the morning after it are on one scale. */
const noon = (t, zone) => { const x = clockText(t, zone); return (+x.slice(0, 2) * 60 + +x.slice(3) + 720) % 1440; };
/* Groups for the chosen period: one per day, or one per month for the year. S.back counts whole periods into the past. */
function groups() {
  const N = { Week: 7, Month: 30 }[S.period], end = S.nights[0].day;
  if (N) return Array.from({ length: N }, (_, i) => { const day = shift(end, i - N + 1 - S.back * N); return { day, nights: S.nights.filter(n => n.day === day) }; });
  return Array.from({ length: 12 }, (_, i) => { const m = new Date(Date.UTC(+end.slice(0, 4), +end.slice(5, 7) - 12 + i - S.back * 12, 1)).toISOString().slice(0, 7); return { day: `${m}-01`, month: m, nights: S.nights.filter(n => n.day.startsWith(m)) }; });
}
function trendsScreen() {
  if (!S.nights.length) return cover('Trends', 'steps', { top: el('p', { class: 'name' }, 'Trends'), big: 'Not yet' }, el('h2', { class: 'claim' }, 'After a few nights you can compare them here.'));
  const { W, col } = view(), g = groups(), all = g.flatMap(x => x.nights), year = S.period === 'Year', month = S.period === 'Month', oldest = S.nights.at(-1).day, d = (x, o) => when(x.day, o);
  const range = year ? `${d(g[0], { month: 'short', year: 'numeric' })} to ${d(g.at(-1), { month: 'short', year: 'numeric' })}` : `${g[0].day.slice(0, 7) === g.at(-1).day.slice(0, 7) ? +g[0].day.slice(8) : d(g[0], { day: 'numeric', month: 'long' })} to ${d(g.at(-1), { day: 'numeric', month: 'long' })}`;
  const move = by => () => { S.back += by; render(by > 0 ? 'older' : 'newer'); };
  const stepsOf = x => year ? mean(Object.entries(S.days).filter(([k]) => k.startsWith(x.month) && k !== today()).map(([, y]) => y.steps)) : S.days[x.day]?.steps ?? null;
  const whole = year ? Object.entries(S.days).filter(([k]) => k !== today() && k >= g[0].day && k.slice(0, 7) <= g.at(-1).month).map(([, y]) => y.steps) : g.filter(x => x.day !== today()).map(stepsOf).filter(x => x !== null);
  const label = (x, i) => year ? d(x, { month: 'short' }).slice(0, W < 600 ? 1 : 3) : month ? (g.length - 1 - i) % 5 === 0 && String(+x.day.slice(8)) : d(x, { weekday: 'short' });
  const most = (word, v) => { const ok = g.filter(x => v(x)); if (ok.length < 2) return ''; const x = ok.reduce((a, b) => v(b) > v(a) ? b : a); return year ? `${word} in ${d(x, { month: 'long' })}` : `${word} on ${month ? d(x, { day: 'numeric', month: 'long' }) : d(x, { weekday: 'long' })}`; };
  const bed = x => x.nights.length ? mean(x.nights.map(long)) : null, clock = s => { const m = Math.round(s / 60); return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`; }, w = Math.floor(col), last = g.length - 1;
  const nights = bars('sleep', g.map((x, i) => ({ v: bed(x), text: bed(x) && clock(bed(x)), label: label(x, i), on: i === last, name: x.nights.length && !year ? `Night to ${dayText(x.day)}, ${span(bed(x))}` : '', open: x.nights.length && !year ? () => { S.day = x.day; open('Sleep'); } : null })), w, 140, 'nights');
  const walks = whole.length > 0 && bars('steps', g.map((x, i) => ({ v: stepsOf(x), text: short(stepsOf(x) || 0), label: label(x, i), on: i === last })), w, 140);
  const trend = (name, of, text, tip) => { const v = g.map(of).map(x => x ?? null), k = v.filter(x => x !== null); if (k.length < 2) return null; return el('div', { class: 'item trend' }, el('dt', {}, name, el('small', {}, tip || (k.length > 3 ? `usually ${text(median(k.slice(0, -1))).replace(/ .*/, '')}` : ''))), el('dd', {}, spark(v)), el('dd', { class: 'val' }, text(k.at(-1)))); };
  const of = k => x => mean(x.nights.map(n => n[k]).filter(v => v != null)), noonText = m => { const t = (Math.round(m) + 720) % 1440; return `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`; };
  const awake = x => year ? mean(Object.entries(S.days).filter(([k, y]) => k.startsWith(x.month) && y.skin).map(([, y]) => y.skin[1])) : S.days[x.day]?.skin?.[1];
  const rows = [...['low', 'hrv', 'breath', 'spo2', 'temp'].map(k => trend(k === 'temp' ? 'Skin asleep' : KEYS[k][0], of(k), v => show(k, v))), trend('Skin awake', awake, v => show('temp', v)), trend('Asleep', x => mean(x.nights.map(asleep).filter(v => v !== null)), span, 'estimate'), trend('To bed', x => mean(x.nights.map(n => noon(n.start, n.zone))), noonText)].filter(Boolean);
  const text = all.length ? ['Your nights are about ', mark('Sleep', span(mean(all.map(long)))), ' long', ...(whole.length ? [' and you walk about ', mark('Steps', round(mean(whole))), ' steps a day.'] : ['.'])] : [`No nights were stored in this ${S.period.toLowerCase()}.`];
  return plain('Trends', [arrows('period', g[0].day > oldest && move(1), S.back > 0 && move(-1), el('div', { class: 'when' }, el('span', { id: 'range' }, range))),
    el('div', { class: 'seg', role: 'group', 'aria-label': 'Period' }, ['Week', 'Month', 'Year'].map(p => el('button', { 'aria-pressed': String(p === S.period), onclick: () => { S.period = p; S.back = 0; render('new'); } }, p === S.period && el('i', {}), p))), lead(...text)],
  [all.length > 0 && chart('Time in bed', most('longest', bed), nights), walks && chart('Steps', most('most', x => x.day === today() ? null : stepsOf(x)), walks)],
  rows.length ? el('dl', {}, rows) : all.length > 0 && el('p', { class: 'lead' }, 'Lines for pulse, breathing and more start after two nights.'));
}

/* ---------- Ring: set-up, sync, sensors, files, demo ---------- */
const logBox = () => fold('Connection log', el('p', { class: 'small' }, 'Has no key, serial number or health values, so it is safe to share when something fails.'), el('pre', { id: 'log' }, lines.join('\n')), quiet('Copy log', () => copy(lines.join('\n'), 'Log'), { disabled: false, style: 'margin-bottom:16px' }));
const legal = () => el('p', { class: 'small' }, `${S.cfg?.fw ? `Firmware ${S.cfg.fw}. ` : ''}Not a medical device. Not affiliated with Oura. Ring protocol from open_oura, MIT licence, © 2026 Thomas Marchand. Typefaces Young Serif and Gantari, Open Font License.`);
const wipe = async () => { if (!confirm(DEMO ? 'Delete the demo data? The demo then starts again.' : 'Delete the ring key and all data from this browser? Without your saved key file you would have to factory reset the ring.')) return; S.link?.close(); try { await DB.wipe(); location.reload(); } catch (e) { say(e.message, true); } };
const installRow = () => S.install && act('Install app', 'opens from the home screen, also offline', 'Install', async () => { const p = S.install; S.install = null; await p.prompt(); render(); });
const importRow = () => act('Import data', 'a file this app exported', 'Open', importFile);

function setupScreen() {
  const can = DEMO || navigator.bluetooth, d = S.draft, at = S.step;
  const keyBox = el('input', { class: 'key', 'aria-label': 'Ring key', placeholder: '32 characters', autocomplete: 'off', spellcheck: 'false' });
  const step = (cls, name, text, ...kids) => el('li', { class: cls }, el('h2', {}, name), el('p', {}, text), el('div', { class: 'buttons' }, kids.filter(Boolean)));
  return cover('Setup', 'pulse', { top: el('p', { class: 'name' }, 'Your ring'), big: 'Set up' }, el('p', { class: 'lead' }, can ? 'Everything stays in this browser. The page cannot send data anywhere.' : 'This browser cannot use Bluetooth, so it cannot reach the ring. Chrome on an Android tablet or phone can. The demo and Import data work here too.'),
    !can && demoBox(), el('ol', { class: 'steplist' },
      step(at > 1 ? 'done' : '', 'Connect', 'Put the ring on its charger next to this device. Turn on Bluetooth and Location. Accept the pairing request if Android shows one.',
        (at === 1 ? btn : quiet)('Connect ring', () => { S.showAll = false; setupConnect(); }, { disabled: !can || !!S.busy || at > 1 }), at === 1 && quiet('Show all Bluetooth devices', () => { S.showAll = true; S.device = null; setupConnect(); }, { disabled: !can || !!S.busy })),
      step(at < 2 ? 'wait' : S.saved ? 'done' : '', 'Save your ring key', 'This key unlocks your ring. If you lose it, you have to factory reset the ring. Keep the file private.',
        (at === 2 && !S.saved ? btn : quiet)('Save key file', () => { save(KEY_FILE, d.key + '\n'); S.saved = true; render(); }, { disabled: at < 2 }), quiet('Copy key', async () => { if (await copy(d.key, 'Key')) { S.saved = true; render(); } }, { disabled: at < 2 })),
      step(at < 2 || !S.saved ? 'wait' : '', 'Install the key', 'Only works on a new or factory reset ring. Afterwards the Oura app cannot use the ring until you factory reset it.',
        (S.saved ? btn : quiet)('Install key and sync', setupInstall, { disabled: at < 2 || !S.saved || !!S.busy }))),
    el('div', {}, fold('Use a key I already have', el('div', { class: 'buttons', style: 'padding-bottom:16px' }, keyBox, quiet('Connect with this key', () => useKey(keyBox.value), { disabled: !can || !!S.busy }))), logBox(), importRow(), installRow()), can && demoBox(), legal());
}
function ringScreen() {
  if (!S.cfg) return setupScreen();
  const c = S.cfg, b = c.battery, names = { [F.DAY_HR]: ['Heart rate', 'during the day'], [F.SPO2]: ['Blood oxygen', 'at night'], [F.REST_HR]: ['Resting heart rate', 'at night'], ...(S.modes[F.STEPS] != null && { [F.STEPS]: ['Walking', 'how you walk, for a better step count'] }) }, last = S.hr.at(-1), warm = S.skin.at(-1), now = Date.now() / 1000, power = S.power, life = power.length > 1 && outlook(power, now), lately = power.filter(x => x[0] > now - 7 * 86400);
  const days = x => x < 1 ? 'less than a day' : `about ${Math.round(x)} day${Math.round(x) === 1 ? '' : 's'}`, seen = (name, x, text) => x && el('div', { class: 'item' }, el('span', { class: 't' }, name, el('small', {}, x[0] > now - 64800 ? `measured at ${clockText(x[0])}` : dateText(x[0]))), el('span', { class: 'val' }, text));
  const flip = (f, [name, note]) => el('label', { class: 'item sw' }, el('span', { class: 't' }, name, el('small', {}, note)), el('input', { type: 'checkbox', role: 'switch', checked: !!S.modes[f], disabled: S.modes[f] == null || !!S.busy, onchange: e => { const on = e.target.checked; run('Changing the sensor', async () => { const r = await S.ring.setMode(+f, on ? 1 : 0); S.modes[f] = await S.ring.mode(+f); if (r) throw new Error(`The ring refused the change (status ${r}).`); return `${name}: ${on ? 'on' : 'off'}.`; }); } }));
  const fresh = c.last && place.day(c.last) === today(), charge = b == null ? '' : b < 25 ? 'Charge it soon. ' : b >= 60 && fresh ? 'Charged, and up to date' : '';
  return plain('Ring', [el('p', { class: 'name' }, 'Your ring'),
    lead(charge.endsWith('date') ? `${charge} since ${clockText(c.last)}.` : `${charge}${!c.last ? 'Not synced yet.' : fresh ? `Up to date since ${clockText(c.last)}.` : `Last synced on ${when(place.day(c.last), { weekday: 'long', day: 'numeric', month: 'long' })}.`}`),
    b != null && el('div', { class: `battery wide${b < 40 ? ' low' : ''}`, style: `--p:${b}%` }, el('div', { class: 'mat pulse', style: `width:${b}%` }), el('span', {}, life ? `Battery, ${days(life.left)} left` : 'Battery'), el('b', { class: 'serif' }, `${b}%`)),
    btn(S.ring ? 'Sync now' : 'Connect and sync', doSync, { class: 'btn big wide' }), measure()],
  [DEMO && demoBox(),
    life && lately.length > 5 && lately.at(-1)[0] - lately[0][0] > 86400 && el('section', { class: 'group' }, el('div', { class: 'panel', style: 'margin-bottom:8px' }, el('h2', {}, 'Battery, seven days'), heartLine({ hr: lately, start: lately[0][0], end: lately.at(-1)[0], rest: 'last', least: 50, even: false, week: true, text: v => `${v}%` }, view().col - 20, `Battery over the last seven days, now ${lately.at(-1)[1]}%`)),
      list(row('Uses in a day', `${num(life.perDay)}%`, `a full charge lasts ${days(100 / life.perDay)}`), life.charged && row('Last charged', `to ${life.charged.to}%`, dateText(life.charged.t)))),
    el('section', { class: 'group' }, el('h2', {}, 'Sensors'), S.ring ? Object.entries(names).map(([f, n]) => flip(f, n)) : el('p', { class: 'small' }, 'Connect to change which sensors run.')),
    el('section', { class: 'group' }, el('h2', {}, 'Your data'), seen('Last pulse', last, last && num(last[1])), seen('Last skin temperature', warm, warm && `${num(warm[1], 1)} °C`),
      act('Export data', 'kept only on this device, so save a copy now and then', 'Save', exportAll), importRow(), act('Save key file', 'the only way back into the ring without a reset', 'Save', () => save(KEY_FILE, c.key + '\n')), installRow(), act('Delete everything', 'key and data, from this browser only', 'Delete', wipe), logBox()),
    !DEMO && demoBox(), legal()]);
}

/* ---------- Drawing ---------- */
/* How a page arrives: 'tab', 'new', 'older' or 'newer'. A page that is only refreshed stays still, apart from numbers that changed. */
function enter(how, was) {
  const m = $('main'), same = was.key === `${S.tab} ${S.card}`, nums = () => Object.fromEntries([...document.querySelectorAll('[data-card] .serif,.face h1,.battery b')].map(n => [n.closest('[data-card]')?.dataset.card || n.tagName, n]));
  if (how === undefined) return { key: S.shown, nums: Object.fromEntries(Object.entries(nums()).map(([k, n]) => [k, n.textContent])), at: S.at, seg: [...document.querySelectorAll('.seg button')].findIndex(b => b.ariaPressed === 'true') };
  m.className = ''; clearTimeout(enter.t); if (how) { void m.offsetWidth; m.className = `enter ${how}`; enter.t = setTimeout(() => { m.className = ''; }, 1900); }
  Object.entries(nums()).forEach(([k, n], i) => { const old = same ? was.nums[k] : null; if (how ? old !== n.textContent : old) roll(n, n.textContent, old, how === 'tab' && !old ? 120 + i * 70 : 0); });
  if (how) { const h = $('h1.say'); if (h) arrive(h); }
  const side = (a, b) => [a.offsetLeft - b.offsetLeft, a.offsetTop - b.offsetTop], tabs = [...$('nav').children], now = tabs.findIndex(b => b.ariaCurrent), seg = [...document.querySelectorAll('.seg button')], on = seg.findIndex(b => b.ariaPressed === 'true');
  if (S.at >= 0 && S.at !== now) slide(tabs[now].querySelector('i'), ...side(tabs[S.at], tabs[now])); S.at = now; S.shown = `${S.tab} ${S.card}`;
  if (same && was.seg >= 0 && was.seg !== on) slide(seg[on].querySelector('i'), ...side(seg[was.seg], seg[on]));
  if (how) Flow.stir(how === 'older' || how === 'newer' ? 9 : 4); Flow.busy = !!S.busy; Flow.scan();
}
function open(tab) { S.tab = tab; S.back = 0; if (S.card) { S.card = null; if (history.state?.card) history.back(); } render('tab'); scrollTo(0, 0); }
function render(how = '') {
  const old = enter(undefined, {}), typed = $('input.key')?.value, mark = n => n && n !== document.body && (n.id || n.getAttribute('aria-label') || n.textContent), was = mark(document.activeElement);
  const nav = $('nav'); nav.hidden = false; $('#msg').classList.toggle('high', !S.cfg && S.tab === 'Ring'); nav.replaceChildren(...TABS.map(t => el('button', { onclick: () => { if (t === 'Today' || t === S.tab) S.day = null; open(t); }, ...(t === S.tab ? { 'aria-current': 'page' } : {}) }, t === S.tab && el('i', {}), icon(t), t)));
  $('#app').replaceChildren({ Today: todayScreen, Sleep: sleepScreen, Trends: trendsScreen, Ring: ringScreen }[S.tab]());
  const face = $('.face'); $('meta[name=theme-color]').content = DEMO ? '#3a1408' : face ? `rgb(${getComputedStyle(face).getPropertyValue('--s').trim().split(' ').join(',')})` : '#fdf4e8';
  if (typed && $('input.key')) $('input.key').value = typed;
  if (was) [...document.querySelectorAll('main button, main input, nav button')].find(n => mark(n) === was)?.focus({ preventScroll: true });
  enter(how, old);
}

/* A swipe steps like the arrows beside the date. Charts keep the finger to themselves, and the edges belong to Android. */
let swipe = null;
addEventListener('touchstart', e => { const p = e.touches[0]; swipe = e.touches.length === 1 && !S.live && e.target.closest?.('main') && !e.target.closest('.line,.bars,input,select,pre') && p.clientX > 28 && p.clientX < innerWidth - 28 ? [p.clientX, p.clientY, e.timeStamp] : null; }, { passive: true });
addEventListener('touchend', e => {
  if (!swipe) return; const p = e.changedTouches[0], dx = p.clientX - swipe[0], dy = p.clientY - swipe[1], quick = e.timeStamp - swipe[2] < 700; swipe = null;
  if (quick && Math.abs(dx) > 56 && Math.abs(dx) > 2 * Math.abs(dy)) document.querySelectorAll('.dates .arrow')[dx > 0 ? 0 : 1]?.click();
}, { passive: true });
addEventListener('touchcancel', () => { swipe = null; }, { passive: true });

/* ---------- Start ---------- */
const ANALYSIS = 5; /* Raise this when analyse() changes: stored nights are then worked out again from the raw records. */
let seenW = 0, seenH = 0, later;
addEventListener('resize', () => { clearTimeout(later); later = setTimeout(() => { const { W, H } = view(); if (W === seenW && Math.abs(H - seenH) < 130) return; seenW = W; seenH = H; if (!S.live) render(); }, 200); });
/* Back closes the live pulse, or the page behind a card. */
addEventListener('popstate', () => { S.live?.abort(); const card = history.state?.card || null, old = S.card; if (S.live || card === old) return; morph(null, () => { S.card = card; }, old); });
addEventListener('hashchange', () => location.reload());
document.addEventListener('visibilitychange', async () => { if (document.hidden || !S.pids.length || S.busy) return; const was = HERE; await keepZones(zoneNow()).catch(e => log(`time zone: ${e.message}`)); if (HERE !== was && !S.live && !S.busy) render(); });
addEventListener('beforeinstallprompt', e => { e.preventDefault(); S.install = e; if (!S.live) render(); });
if (location.protocol.startsWith('http')) navigator.serviceWorker?.register('sw.js').catch(e => log(`offline copy: ${e.message}`));

(async () => {
  ({ W: seenW, H: seenH } = view());
  if (DEMO) { $('#demo').hidden = false; $('#demo span').textContent = `Demo: ${SCENES[SCENE].name}. Made-up data.`; }
  $('#leave').addEventListener('click', leaveDemo);
  try {
    if (DEMO) { await startDemo(); render('tab'); return; }
    S.cfg = await DB.get('cfg') || null; S.draft = await DB.get('draft') || null; S.pids = await DB.get('pids') || (S.cfg ? [S.cfg.pid] : []);
    S.usual = await DB.get('usual') || S.usual; S.zones = await DB.get('zones') || []; place = makePlace(S.zones);
    if (S.pids.length) {
      const was = await DB.get('analysis'), old = was !== ANALYSIS, redo = async () => { for (const p of S.pids) await digest(p, 0); await DB.set('pids', S.pids); await DB.set('analysis', ANALYSIS); await load(); };
      await keepZones([...old ? await oldZones() : [], ...zoneNow()]);
      /* Since version 3 the stored nights can be shown as they are, while the new stages are worked out behind them. */
      if (old && was >= 3) { await load(); render('tab'); await run('Working out your sleep', redo); return; }
      if (old) { say('Working out your nights…'); await redo(); say(''); } else await load();
    } else await DB.set('analysis', ANALYSIS);
  } catch (e) { say(DEMO ? `The demo could not start: ${e.message}` : `Saved data could not be opened: ${e.message}`, true); }
  render('tab');
})();
