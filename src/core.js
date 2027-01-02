/* ---------- Ring protocol. Ported from open_oura (MIT, (c) 2026 Thomas Marchand) ---------- */
const SVC = '98ed0001-a541-11e4-b6a0-0002a5d5c51b';
const CHR_WRITE = '98ed0002-a541-11e4-b6a0-0002a5d5c51b';
const COMPANY = 0x02b2;
const F = { DAY_HR: 2, SPO2: 4, REST_HR: 8, STEPS: 0x0b };

const hex = b => Array.from(b, x => x.toString(16).padStart(2, '0')).join('');
const unhex = s => Uint8Array.from((s.match(/../g) || []).map(h => parseInt(h, 16)));
const u16 = (b, o) => b[o] | (b[o + 1] << 8);
const i16 = (b, o) => (u16(b, o) << 16) >> 16;
const u32 = (b, o) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
const le = (n, len) => { const o = new Uint8Array(len); for (let i = 0; i < len; i++) { o[i] = n % 256; n = Math.floor(n / 256); } return o; };
const cat = (...a) => { const o = new Uint8Array(a.reduce((s, x) => s + x.length, 0)); let i = 0; for (const x of a) { o.set(x, i); i += x.length; } return o; };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const median = a => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const mean = a => a.length ? a.reduce((x, y) => x + y, 0) / a.length : null;

/* One notification can hold several tag|length|payload packets. */
function parseMany(f) {
  const out = [];
  let i = 0;
  while (i + 2 <= f.length) {
    const end = i + 2 + f[i + 1];
    if (end > f.length) break;
    out.push({ tag: f[i], p: f.slice(i + 2, end) });
    i = end;
  }
  if (!out.length && f.length >= 2) out.push({ tag: f[0], p: f.slice(2) });
  return out;
}

/* The ring wants AES-128 of its padded 15 byte challenge. One CBC block with a zero IV is the same thing. */
async function answerChallenge(key, nonce) {
  const k = await crypto.subtle.importKey('raw', key, 'AES-CBC', false, ['encrypt']);
  const c = await crypto.subtle.encrypt({ name: 'AES-CBC', iv: new Uint8Array(16) }, k, nonce.slice(0, 16));
  return new Uint8Array(c).slice(0, 16);
}

/* Every request this app can send. Reset and firmware commands are left out on purpose. */
const REQ = {
  firmware: () => unhex('0803000000'),
  battery: () => unhex('0c00'),
  serial: () => unhex('1803080010'),
  hardware: () => unhex('1803180010'),
  nonce: () => unhex('2f012b'),
  auth: enc => cat([0x2f, 17, 0x2d], enc),
  setKey: key => cat([0x24, 16], key),
  time: (unix, tz) => cat([0x12, 9], le(unix, 8), [tz & 255]),
  stream: () => unhex('160102'),
  notify: () => unhex('1c01bf'),
  flush: () => unhex('280100'),
  events: (ds, max) => cat([0x10, 9], le(ds, 4), [max], [255, 255, 255, 255]),
  eventsExt: (ds, max) => cat([0x2f, 12, 0x41, 0], le(ds * 100, 8), le(max, 2)),
  featStatus: f => Uint8Array.of(0x2f, 2, 0x20, f),
  featMode: (f, m) => Uint8Array.of(0x2f, 3, 0x22, f, m),
  featSub: (f, m) => Uint8Array.of(0x2f, 3, 0x26, f, m),
};

/* Newer firmware sends history as length prefixed bundles split over packets. */
class Bundles {
  constructor() { this.buf = new Uint8Array(0); }
  push(chunk) {
    this.buf = cat(this.buf, chunk);
    const out = [];
    while (this.buf.length >= 2) {
      const n = u16(this.buf, 0);
      if (this.buf.length < 2 + n) break;
      if (n) out.push(...this.unpack(this.buf.slice(2, 2 + n)));
      this.buf = this.buf.slice(2 + n);
    }
    return out;
  }
  unpack(b) {
    const out = [];
    let i = 0, lastMs = null, lastTs = null;
    while (i + 3 <= b.length) {
      const tag = b[i + 1], start = i + 3, end = start + b[i + 2];
      if (tag < 0x41 || end > b.length) break;
      let v = 0, used = 0, ok = false;
      for (let k = 0; k < 10 && start + k < end; k++) {
        v += (b[start + k] & 0x7f) * 2 ** (7 * k); used = k + 1;
        if (!(b[start + k] & 0x80)) { ok = true; break; }
      }
      if (!ok) break;
      const ms = lastMs !== null && v < 1e8 ? lastMs + v : v;
      lastMs = ms;
      let ts = Math.floor(ms / 100);
      if (lastTs !== null && v > 0 && ts <= lastTs) ts = lastTs + 1;
      lastTs = ts;
      out.push({ ds: ts, tag, b: b.slice(start + used, end) });
      i = end;
    }
    return out;
  }
}

const MAX_JUMP = 180 * 864000, MAX_DS = 5 * 365 * 864000;

/* Drops corrupt or repeated events so a bad timestamp cannot move the bookmark. */
function validateBatch(events, start) {
  let anchor = start || null, min = 0, rejected = 0;
  if (!start) {
    const ts = events.map(e => e.ds).filter(t => t <= MAX_DS).sort((a, b) => a - b);
    if (ts.length) { const m = ts[ts.length >> 1]; anchor = min = ts.find(t => m - t <= MAX_JUMP); }
  }
  let max = start;
  const good = events.filter(e => {
    if (e.ds < start) return false;
    if ((!start && (e.ds > MAX_DS || e.ds < min)) || (anchor !== null && e.ds > anchor + MAX_JUMP)) { rejected++; return false; }
    anchor = Math.max(anchor ?? e.ds, e.ds); max = Math.max(max, e.ds);
    return true;
  });
  return { events: good, max, rejected };
}

/* Turns stored bytes into readings. Returns null for anything not understood; the bytes stay stored. */
function decode(tag, b) {
  switch (tag) {
    /* The last byte is the time zone the phone sent with the clock, in half hours. 0 can also mean that none was kept. */
    case 0x42: { if (b.length < 4) return null; const z = b.length === 9 && !(b[4] | b[5] | b[6] | b[7]) ? b[8] << 24 >> 24 : 0; return { unix: u32(b, 0), zone: z && z >= -24 && z <= 28 ? z * 30 : null }; }
    case 0x85: return b.length >= 10 ? { unix: u32(b, 0) } : null;
    case 0x46: case 0x69: case 0x75: {
      if (!b.length || b.length % 2) return null;
      const c = []; for (let i = 0; i < b.length; i += 2) c.push(i16(b, i) / 100);
      return c.every(x => x >= -40 && x <= 85) ? { temps: c } : null;
    }
    /* The ring's own notes. Only one kind is understood for certain: the battery level, written down when it changes. */
    case 0x61: return b.length >= 4 && b[0] === 0x24 && b[1] <= 100 && u16(b, 2) > 2500 && u16(b, 2) < 5000 ? { battery: b[1] } : null;
    case 0x5d: {
      if (!b.length || b.length % 2) return null;
      const s = []; for (let i = 0; i < b.length; i += 2) s.push({ hr: b[i], hrv: b[i + 1] });
      return { five: s };
    }
    case 0x80: {
      const ibi = [];
      for (let i = 0; i + 1 < b.length; i += 2) {
        const v = (b[i + 1] & 7) | (b[i] << 3);
        if (((b[i + 1] >> 3) & 3) === 1 && v >= 300 && v <= 2000) ibi.push(v);
      }
      return { ibi };
    }
    case 0x60: {
      if (b.length !== 14) return null;
      const lo = [(b[12] >> 5) & 6, (b[12] >> 3) & 6, (b[12] >> 1) & 6, (b[12] & 3) << 1, (b[13] >> 5) & 6, (b[13] >> 3) & 6];
      const raw = lo.map((l, k) => (b[6 + k] & 1) | (b[k] << 3) | l), up = (b[13] & 15) === 7 ? 0 : (b[13] & 15) + 1;
      return { ibi: raw.filter(v => v >= 300 && v <= 2000), raw, amp: raw.map((_, k) => (b[6 + k] >> 1) << up) };
    }
    /* Movement in 30 seconds of sleep: how far the ring turned (mean, most, spread), then how hard it was shaken (mean, most, spread). */
    case 0x72: {
      if (b.length < 12) return null;
      const a = o => b[o + 1] + b[o] / 255, g = o => (b[o] | (b[o + 1] & 15) << 8) / 4095 + (b[o + 1] >> 4);
      return { acm: [a(0), a(2), a(4), g(6), g(8), g(10)].map(v => Math.round(v * 1e4) / 1e4) };
    }
    case 0x6a: return b.length >= 10 && b[6] < 120 && b[7] < 3 ? { hr: b[0] / 2, breath: b[4] / 8, moves: b[6], state: b[7] } : null;
    case 0x6f: {
      const e = b[b.length - 1] === 255 ? b.length - 1 : b.length;
      const v = Array.from(b.slice(1, e)).filter(x => x >= 70 && x <= 100);
      return v.length ? { spo2: v } : null;
    }
    case 0x8b: {
      if (b.length < 4 || (b.length - 1) % 3) return null;
      const v = [];
      for (let o = 1; o + 3 <= b.length; o += 3) {
        const r = ((b[o] << 8) | b[o + 1]) / 16384;
        v.push(Math.min(100, Math.max(85, -13.4 * r * r - 5.1 * r + 105.2)));
      }
      return { spo2: v };
    }
    case 0x50: return b.length > 1 ? { met: Array.from(b.slice(1), x => x < 128 ? x * 0.1 : 12.8 + (x - 128) * 0.2) } : null;
    case 0x76: return b.length >= 8 ? { start: u32(b, 0), end: u32(b, 4) } : null;
  }
  return null;
}

/* Live beat: 2f len 28 02 status state time:2 ibi:2. Top four bits of the interval must be 1 (valid). */
function parseLive(pk) {
  const p = pk.p;
  if (pk.tag !== 0x2f || p[0] !== 0x28 || p[1] !== F.DAY_HR || p.length < 8) return null;
  const ibi = ((p[7] & 15) << 8) | p[6];
  return (p[7] >> 4) === 1 && ibi >= 300 && ibi <= 2000 ? { ibi, bpm: Math.floor(60000 / ibi) } : null;
}

const AUTH_TEXT = {
  1: 'The ring has a different key. If it was set up in the Oura app, factory reset it first.',
  2: 'The ring has no key yet. Install the key first.',
  3: 'The ring belongs to another setup. Factory reset it first.',
};

class Ring {
  /* link: { write(bytes), close(), onframe } */
  constructor(link, log = () => {}, quiet = 1500) {
    this.link = link; this.log = log; this.quiet = quiet;
    this.sink = null; this.tail = Promise.resolve(); this.onlive = null;
    link.onframe = f => {
      for (const pk of parseMany(f)) {
        const beat = parseLive(pk);
        if (pk.tag === 0x2f && pk.p[0] === 0x28) { if (beat && this.onlive) this.onlive(beat); continue; }
        if (this.sink) this.sink(pk);
      }
    };
  }

  /* Sends one request at a time and collects replies until `done` matches or the ring goes quiet. */
  request(bytes, done, { quiet = this.quiet, name = '' } = {}) {
    const run = () => new Promise((res, rej) => {
      const got = []; let timer = null;
      const finish = () => { clearTimeout(timer); this.sink = null; res(got); };
      const arm = () => { clearTimeout(timer); timer = setTimeout(() => { this.log(`${name}: no more replies, ${got.length} received`); finish(); }, quiet); };
      this.sink = pk => { got.push(pk); if (done && done(pk)) finish(); else arm(); };
      this.abort = e => { clearTimeout(timer); this.sink = null; rej(e); };
      Promise.resolve(this.link.write(bytes)).then(() => { if (this.sink) arm(); }, e => { this.sink = null; rej(e); });
    });
    const next = this.tail.then(run, run);
    this.tail = next.catch(() => {});
    return next;
  }
  drop() { if (this.sink && this.abort) this.abort(new Error('The ring disconnected.')); }

  async one(bytes, tag, name) { return (await this.request(bytes, p => p.tag === tag, { name })).find(p => p.tag === tag)?.p; }
  async ext(bytes, sub, name) { return (await this.request(bytes, p => p.tag === 0x2f && p.p[0] === sub, { name })).find(p => p.tag === 0x2f && p.p[0] === sub)?.p; }

  async firmware() { const p = await this.one(REQ.firmware(), 0x09, 'firmware'); return p && p.length >= 6 ? `${p[3]}.${p[4]}.${p[5]}` : null; }
  async battery() { const p = await this.one(REQ.battery(), 0x0d, 'battery'); return p && p.length ? p[0] : null; }
  async text(bytes, name) { const p = await this.one(bytes, 0x19, name); return p && p[0] === 0 ? String.fromCharCode(...p.slice(1)).replace(/\0+$/, '').trim() : null; }
  serial() { return this.text(REQ.serial(), 'serial'); }
  hardware() { return this.text(REQ.hardware(), 'hardware'); }

  async installKey(key) {
    const p = await this.one(REQ.setKey(key), 0x25, 'install key');
    if (!p) return null;
    this.log(`install key: status ${p[0]}`);
    return p[0];
  }
  async login(key) {
    const n = await this.ext(REQ.nonce(), 0x2c, 'challenge');
    if (!n || n.length < 2) throw new Error('The ring did not answer the login. Put it on its charger next to the tablet and try again.');
    const p = await this.ext(REQ.auth(await answerChallenge(key, n.slice(1))), 0x2e, 'login');
    if (!p) throw new Error('The ring did not confirm the login. Try again.');
    this.log(`login: status ${p[1]}`);
    if (p[1] !== 0) { const e = new Error(AUTH_TEXT[p[1]] || `The ring refused the login (status ${p[1]}).`); e.auth = p[1]; throw e; }
  }
  setTime(d = new Date()) { return this.one(REQ.time(Math.floor(d / 1000), Math.round(-d.getTimezoneOffset() / 30)), 0x13, 'set clock'); }
  openStream() { return this.one(REQ.stream(), 0x17, 'open stream'); }
  async mode(f) { const p = await this.ext(REQ.featStatus(f), 0x21, `sensor ${f} status`); return p && p.length >= 3 ? p[2] : null; }
  async setMode(f, m) { const p = await this.ext(REQ.featMode(f, m), 0x23, `sensor ${f} set ${m}`); return p ? p[2] : null; }

  /* Reads history from `cursor`. onBatch must store the events before it resolves. */
  async drain(cursor, onBatch) {
    let start = cursor, total = 0, tails = 0, ext = true, flush = true;
    const end = p => p.tag === 0x11 || (p.tag === 0x2f && (p.p[0] === 0x42 || p.p[0] === 0));
    const opt = { quiet: Math.min(this.quiet * 4, 6000), name: 'history' };
    for (let round = 0; round < 100000; round++) {
      if (flush) await this.one(REQ.flush(), 0x29, 'flush');
      let pks;
      if (ext) {
        pks = await this.request(REQ.eventsExt(start, 4096), end, opt);
        if (pks.some(p => p.tag === 0x2f && p.p[0] === 0)) { ext = false; this.log('history: using the older request'); }
      }
      if (!ext) pks = await this.request(REQ.events(start, 255), end, opt);
      let left = null; const raw = [], bundles = new Bundles();
      for (const { tag, p } of pks) {
        if (tag === 0x11 && p.length >= 6) left = u32(p, 2);
        else if (tag === 0x2f && p[0] === 0x42 && p.length >= 10) {
          if (p[9]) throw new Error(`The ring refused the history request (code ${p[9]}).`);
          left = u32(p, 4);
        } else if (tag === 0x2f && p[0] === 0x43) raw.push(...bundles.push(p.slice(1)));
        else if (tag >= 0x41 && p.length >= 4) raw.push({ ds: u32(p, 0), tag, b: p.slice(4) });
      }
      if (left === null) throw new Error('The connection dropped during sync. What was read is saved. Sync again to continue.');
      const v = validateBatch(raw, start);
      if (v.rejected) this.log(`history: ignored ${v.rejected} corrupt events`);
      /* A full batch can stop in the middle of events that share a time. Ask for that time again; duplicates are ignored on save. */
      const next = !v.events.length ? start : !ext && left > 0 && v.max > start ? v.max : v.max + 1;
      total += v.events.length;
      await onBatch(v.events, next, left, total);
      const moved = v.events.length && next > start;
      if (!moved) {
        if (!left) break;
        throw new Error('The ring says there is more data but sent none. Sync again.');
      }
      start = next; flush = left === 0;
      if (left === 0 && v.events.length < 32) { if (++tails >= 3) break; } else tails = 0;
    }
    return { total, cursor: start };
  }

  /* The ring stops live mode after about 20 seconds, so it is requested again every 15. */
  async live(onbeat, signal) {
    this.onlive = onbeat;
    const burst = async () => {
      await this.ext(REQ.featMode(F.DAY_HR, 3), 0x23, 'live on');
      await this.ext(REQ.featSub(F.DAY_HR, 2), 0x27, 'live subscribe');
    };
    try {
      await this.openStream();
      await this.one(REQ.notify(), 0x1d, 'notifications');
      while (!signal.aborted) {
        await burst();
        for (let i = 0; i < 60 && !signal.aborted; i++) await sleep(250);
      }
    } finally {
      this.onlive = null;
      try { await this.setMode(F.DAY_HR, 1); await this.ext(REQ.featSub(F.DAY_HR, 0), 0x27, 'live off'); } catch { /* already disconnected */ }
    }
  }
}

/* ---------- Analysis ---------- */

/* Ring time counts tenths of a second since start. Anchors tie it to the clock. */
function makeClock(anchors) {
  const a = [...anchors].sort((x, y) => x.ds - y.ds);
  return ds => {
    if (!a.length) return null;
    let lo = 0, hi = a.length - 1;
    while (lo < hi) { const m = (lo + hi) >> 1; if (a[m].ds < ds) lo = m + 1; else hi = m; }
    const c = a[lo], p = a[lo - 1];
    const n = p && ds - p.ds < Math.abs(c.ds - ds) ? p : c;
    return n.unix + (ds - n.ds) / 10;
  };
}

/* ---------- Local time ---------- */
/* Every time is shown on the clock of the place where it happened, not where this device is now.
   A zone is a name like Europe/Sofia, or minutes east of UTC when only the ring's own record is left. */
const ZONES = new Map();
function offset(zone, t) {
  if (typeof zone === 'number') return zone * 60;
  let z = ZONES.get(zone);
  if (!z) ZONES.set(zone, z = { days: new Map(), f: new Intl.DateTimeFormat('en-US', { timeZone: zone, calendar: 'gregory', numberingSystem: 'latn', hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' }) });
  const at = m => { const p = Object.fromEntries(z.f.formatToParts(m * 6e4).map(x => [x.type, +x.value])); return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute) / 1000 - m * 60; };
  const k = Math.floor(t / 86400); if (!z.days.has(k)) { const a = at(k * 1440); z.days.set(k, a === at(k * 1440 + 1440) ? a : null); }
  return z.days.get(k) ?? at(Math.floor(t / 60));
}
const isZone = z => { try { return Number.isFinite(offset(z, 1.7e9)); } catch { return false; } };
const deviceZone = () => { const z = Intl.DateTimeFormat().resolvedOptions().timeZone; return z && isZone(z) ? z : -new Date().getTimezoneOffset(); };
let HERE = deviceZone();
const local = (t, zone = HERE) => new Date((t + offset(zone, t)) * 1000).toISOString();
const dayId = (t, zone) => local(t, zone).slice(0, 10);
const dayStart = (id, zone = HERE) => { const t = Date.parse(`${id}T00:00:00Z`) / 1000; return t - offset(zone, t - offset(zone, t)); };

/* The zone log says where this device was: { t, zone }, one entry at the start and one at the end of each stay.
   Entries with `you` were set by hand for one night. */
function addZone(log, t, zone, you) {
  const same = (a, b) => a.zone === b.zone || ((typeof a.zone === 'number' || typeof b.zone === 'number') && offset(a.zone, a.t) === offset(b.zone, a.t));
  const a = [...log.filter(x => x.t !== t || (x.you && !you)), you ? { t, zone, you: true } : { t, zone }].sort((x, y) => x.t - y.t);
  for (let i = a.length - 2; i > 0; i--) if (!a[i].you && !a[i - 1].you && same(a[i - 1], a[i]) && same(a[i], a[i + 1]) && (typeof a[i].zone === 'number' || a[i].zone === a[i - 1].zone)) a.splice(i, 1);
  return a;
}
function makePlace(log = []) {
  const at = t => (log.findLast(x => x.t <= t) || log[0])?.zone ?? HERE;
  /* When the device came to another zone after the night: opened within three hours of waking, nobody flew in between,
     so the night was already there. Later than that, the night belongs to the place before. */
  const night = (start, end) => {
    const own = log.find(x => x.you && x.t >= start - 3600 && x.t <= end); if (own) return own.zone;
    const next = log.find(x => x.t > end); return next && next.t - end < 10800 ? next.zone : at(end);
  };
  return { at, night, day: t => dayId(t, at(t)) };
}

/* Sleep stages in 5 minute steps, estimated from pulse, its variability, movement and time of night.
   Each step gets a score per stage, then the likeliest path through the night is chosen (Viterbi).
   The weights are hand-set from what is commonly described about sleep. They are not checked against a sleep lab. */
const STAGES = ['deep', 'light', 'rem', 'awake'];
function estimateStages(b, hr, hrv, moves) {
  const n = Math.floor((b.end - b.start) / 300); if (n < 24) return null;
  const bin = (s, f) => { const a = Array.from({ length: n }, () => []); for (const [t, v] of s) { const i = Math.floor((t - b.start) / 300); if (i >= 0 && i < n) a[i].push(v); } return a.map(x => x.length ? f(x) : null); };
  const H = bin(hr, median), V = bin(hrv, mean), M = bin(moves, mean), have = a => a.filter(x => x !== null).length / n;
  if (have(H) < .6 || (have(V) < .5 && have(M) < .5)) return null;
  const score = a => { const k = a.filter(x => x !== null), m = median(k) ?? 0, d = 1.48 * (median(k.map(x => Math.abs(x - m))) ?? 0) || 1; return a.map(x => x === null ? 0 : Math.max(-3, Math.min(3, (x - m) / d))); };
  const jump = H.map((x, i) => x === null || !i || H[i - 1] === null ? null : Math.abs(x - H[i - 1]));
  /* Pulse drifts over the whole night, so REM and waking are judged against the hour and a half around them. */
  const near = H.map((x, i) => { const k = Math.min(9, i, n - 1 - i); return x === null ? null : x - mean(H.slice(i - k, i + k + 1).filter(y => y !== null)); });
  const h = score(H), l = score(near), v = score(V), m = score(M.map(x => x === null ? null : Math.log1p(x))), r = score(jump);
  const cost = [[0, -1.4, -3.5, -2.6], [-1.4, 0, -1.6, -1.8], [-3.5, -1.4, 0, -1.8], [-3.5, -1, -2.8, 0]];
  let best = [-4, -1, -8, 0]; const from = [];
  for (let i = 0; i < n; i++) {
    const x = i / n, min = i * 5;
    const fit = [
      -.25 * h[i] - .3 * l[i] + .35 * v[i] - .5 * m[i] - .5 * r[i] + 1.5 * (1 - 2.4 * x) - .4,
      .5,
      .5 * l[i] - .3 * v[i] - .25 * m[i] + .45 * r[i] + (min < 60 ? -4 : .7 * (Math.min(x, .7) - .3)),
      .4 * h[i] + .6 * l[i] - .1 * v[i] + 1.1 * m[i] + .3 * r[i] - 1.7,
    ];
    const next = [], back = [];
    for (let s = 0; s < 4; s++) { let k = 0, top = -Infinity; for (let p = 0; p < 4; p++) { const c = best[p] + cost[p][s]; if (c > top) { top = c; k = p; } } next.push(top + fit[s]); back.push(k); }
    best = next; from.push(back);
  }
  let s = best.indexOf(Math.max(...best)); const path = [];
  for (let i = n - 1; i >= 0; i--) { path.unshift(s); s = from[i][s]; }
  return path.join('');
}

/* The sleep model: open_oura's own program, compiled to WebAssembly (third_party/sleep). It reads every heartbeat,
   the movement and the skin temperature of a night and gives one stage per 30 seconds.
   Returns input => stages, or null where the night cannot be staged. */
async function sleepModel(wasm) {
  const mod = await WebAssembly.compile(wasm), fresh = async () => (await WebAssembly.instantiate(mod)).exports;
  let x = await fresh();
  return async input => {
    try {
      const at = x.room(input.length); new Float64Array(x.memory.buffer, at, input.length).set(input); /* Making room can move the memory. */
      const n = x.run(); if (n <= 0) return null;
      return { first: x.first() / 1000, steps: new Uint8Array(x.memory.buffer, x.result(), n).slice() };
    } catch { x = await fresh(); return null; } /* The program stopped. Its memory cannot be trusted any more. */
  };
}
/* What the model needs of one night, as one list of numbers, or which readings cover too little of the night. */
function sleepInput(b, raw, clock) {
  const lo = b.start * 1000, hi = b.end * 1000, near = raw.filter(e => e.t >= b.start - 600 && e.t <= b.end + 600); if (!near.length) return { lack: 'everything' };
  /* One clock for the whole night, so a small correction in the middle does not tear the heartbeats apart. */
  const mid = near[near.length >> 1].ds, at = clock(mid), ms = ds => Math.round((at + (ds - mid) / 10) * 1000), inside = t => t >= lo && t <= hi;
  const beats = [], moves = [], temps = [];
  for (const { ds, d } of near) {
    const t = ms(ds);
    if (d.raw) { let u = t - d.raw.reduce((x, y) => x + y, 0); d.raw.forEach((v, i) => { if (inside(u)) beats.push([u, v, d.amp[i]]); u += v; }); }
    else if (d.acm) { if (inside(t)) moves.push([t, ...[...d.acm].reverse()]); }
    else d.temps.forEach((v, i) => { const u = t - 30000 * (d.temps.length - 1 - i); if (inside(u)) temps.push([u, v]); });
  }
  const covered = s => new Set(s.map(x => Math.floor((x[0] - lo) / 3e5))).size / Math.ceil((hi - lo) / 3e5);
  const lack = [covered(beats) < .7 && 'heartbeats', covered(moves) < .7 && 'movement', covered(temps) < .5 && 'temperature'].filter(Boolean); if (lack.length) return { lack: lack.join(', ') };
  const time = (x, y) => x[0] - y[0]; moves.sort(time); temps.sort(time);
  /* Age, build and sex are not known to this app. The model takes them as missing. */
  return { list: Float64Array.from([Math.round(lo), Math.round(hi), -1, -1, -1, beats.length, moves.length, temps.length, ...[beats, moves, temps].flatMap(s => s.flat())]) };
}
/* The model's 30 second steps as 5 minute steps for the picture, and the exact seconds of each stage.
   A step of five minutes takes its most frequent stage, or awake from two minutes on. What the model left out at either end was spent awake. */
function modelStages(b, { first, steps }) {
  const n = Math.floor((b.end - b.start) / 300), count = Array.from({ length: n }, () => [0, 0, 0, 0]), spent = [0, 0, 0, 0]; if (n < 24) return null;
  steps.forEach((s, i) => { if (s < 1 || s > 4) return; const k = Math.floor((first + i * 30 - b.start) / 300); if (k >= 0 && k < n) count[k][s - 1]++; spent[s - 1] += 30; });
  spent[3] = Math.max(0, Math.round(b.end - b.start) - spent[0] - spent[1] - spent[2]);
  if (!(spent[0] + spent[1] + spent[2])) return null;
  return { stages: count.map(c => c[3] > 3 ? 3 : [3, 0, 2, 1].reduce((m, s) => c[s] > c[m] ? s : m)).join(''), spent };
}

/* Replaces the estimated stages of these nights with the model's, where the ring sent enough for it. `made` says what a
   result was made from, so a night that has not changed keeps the one it has in `old`. Returns one word per night for the log. */
async function modelNights(nights, raw, clock, model, old = []) {
  const said = [];
  for (const n of nights) {
    const { list, lack } = sleepInput(n, raw, clock); if (lack) { said.push(`too little ${lack}`); continue; }
    const made = [list.length, ...list.slice(0, 8)].join(), was = old.find(x => x.made === made); if (was) { Object.assign(n, { stages: was.stages, spent: was.spent, made }); said.push('kept'); continue; }
    const out = await model(list), got = out && modelStages(n, out); if (got) Object.assign(n, got, { made }); said.push(got ? 'done' : 'failed');
  }
  return said;
}

/* Steps are estimated from the ring's movement level per minute (MET). Walking at 3 MET is close to 100 steps a minute.
   Cycling and other sport also raise the level, so this is a rough count. */
const PACE = [[1.5, 0], [2, 35], [3, 100], [5, 118], [8, 160], [12, 172]];
function stepsPerMinute(met) {
  if (met <= PACE[0][0]) return 0;
  for (let i = 1; i < PACE.length; i++) if (met <= PACE[i][0]) { const [a, b] = [PACE[i - 1], PACE[i]]; return a[1] + (b[1] - a[1]) * (met - a[0]) / (b[0] - a[0]); }
  return PACE.at(-1)[1];
}

/* Several readings of one kind as one middle value per five minutes. */
function slots(series) {
  const m = new Map(); for (const [t, v] of series) { const k = Math.floor(t / 300) * 300; if (!m.has(k)) m.set(k, []); m.get(k).push(v); }
  return [...m].map(([t, v]) => [t + 150, median(v)]).sort((a, b) => a[0] - b[0]);
}
/* The ring notes its temperature all the time, also on a table or a charger. It was on a finger if it felt a pulse around
   the same time. On days without any daytime pulse (that sensor can be off) only the warmth itself can tell. */
function worn(warm, hr, pulseDays, place) {
  const near = (t, s) => { let lo = 0, hi = hr.length; while (lo < hi) { const m = (lo + hi) >> 1; if (hr[m][0] < t) lo = m + 1; else hi = m; } return Math.min(Math.abs((hr[lo]?.[0] ?? Infinity) - t), Math.abs((hr[lo - 1]?.[0] ?? -Infinity) - t)) <= s; };
  return warm.filter(([t, v]) => v >= 20 && v <= 42 && (near(t, 1200) || (v >= 28 && (near(t, 5400) || !pulseDays.has(place.day(t))))));
}
/* How long the battery lasts, from how it went down between charges. power is a list of [time, percent]. */
function outlook(power, now) {
  const runs = []; let r = null;
  for (const [t, p] of power) {
    if (!r || p > r.low + 2) runs.push(r = { from: t, top: p, low: p, end: t }); else if (p >= r.top) { r.top = r.low = p; r.from = t; } else r.low = Math.min(r.low, p);
    r.end = t;
  }
  const good = runs.filter(x => x.end - x.from >= 43200 && x.top - x.low >= 5), days = good.reduce((s, x) => s + x.end - x.from, 0) / 86400; if (!days) return null;
  const perDay = good.reduce((s, x) => s + x.top - x.low, 0) / days, [t, p] = power.at(-1);
  return { perDay, left: Math.max(0, p / perDay - (now - t) / 86400), charged: runs.length > 1 && r.top > 40 ? { t: r.from, to: r.top } : null };
}

/* Early warning: how far four night readings are from your own usual, all in the direction they take when the body is under strain.
   Our own rules, not Oura's. Each has the direction, and the least spread that still counts as normal. */
const SIGNS = { temp: [1, () => .25], low: [1, () => 2], breath: [1, () => .4], hrv: [-1, m => Math.max(4, m * .08)] }, LEARN = 14;
/* skip(day, shown): nights that do not count as usual when looking at the day shown.
   nights: newest first. Gives level 0 to 2, or null with how many nights are known, while it is still learning. */
function signs(nights, i, skip = () => false) {
  const n = nights[i], from = n && new Date(Date.parse(`${n.day}T12:00:00Z`) - 42 * 864e5).toISOString().slice(0, 10), before = n ? nights.slice(i + 1).filter(x => x.day >= from && !skip(x.day, n.day)) : [];
  const read = (night, k, base) => {
    const v = night?.[k], past = base.map(x => x[k]).filter(x => x != null); if (v == null || past.length < 10) return null;
    const [way, floor] = SIGNS[k], m = median(past), z = way * (v - m) / Math.max(floor(m), 1.48 * median(past.map(x => Math.abs(x - m))));
    return { k, v, usual: m, points: z >= 3.5 ? 2 : z >= 2 ? 1 : 0 };
  };
  const known = before.length, all = Object.keys(SIGNS); if (!n || known < LEARN) return { level: null, known, parts: [] };
  const parts = all.map(k => read(n, k, before)).filter(Boolean), odd = parts.filter(p => p.points), sum = odd.reduce((a, p) => a + p.points, 0);
  if (parts.length < 2) return { level: null, known, parts };
  /* One reading alone counts only when it is far off and was off the night before as well. */
  const again = odd.some(p => p.points === 2 && read(nights[i + 1], p.k, before.filter(x => x.day < nights[i + 1].day))?.points);
  return { level: odd.length >= 3 && sum >= 4 ? 2 : odd.length >= 2 || again ? 1 : 0, known, parts };
}

function analyse(events, clock, place = makePlace()) {
  const power = [], warm = [], pulseDays = new Set(), raw = [], beats = [], hrv = [], breath = [], temp = [], spo2 = [], met = [], moves = [], beds = [], sleepTimes = [];
  for (const e of events) {
    const d = decode(e.tag, e.b); if (!d) continue;
    const t = clock(e.ds); if (t === null) continue;
    if (e.tag === 0x60 || e.tag === 0x72 || e.tag === 0x75) raw.push({ ds: e.ds, t, d });
    if (e.tag === 0x80) { for (const i of d.ibi) beats.push([t, 60000 / i]); if (d.ibi.length) pulseDays.add(place.day(t)); }
    else if (e.tag === 0x46) warm.push([t, median(d.temps)]);
    else if (e.tag === 0x61) power.push([Math.round(t), d.battery]);
    else if (e.tag === 0x60) { if (d.ibi.length >= 3) beats.push([t, 60000 / median(d.ibi)]); }
    else if (e.tag === 0x5d) d.five.forEach((s, i) => { if (s.hrv) hrv.push([t + i * 300, s.hrv]); if (s.hr >= 30) beats.push([t + i * 300, s.hr]); });
    else if (e.tag === 0x6a) { sleepTimes.push(t); moves.push([t, d.moves]); if (d.breath >= 5 && d.breath <= 40) breath.push([t, d.breath]); if (d.hr >= 30) beats.push([t, d.hr]); }
    else if (e.tag === 0x75 || e.tag === 0x69) temp.push([t, median(d.temps)]);
    else if (e.tag === 0x6f || e.tag === 0x8b) spo2.push([t, median(d.spo2)]);
    else if (e.tag === 0x50) d.met.forEach((m, i) => met.push([t + i * 60, m]));
    else if (e.tag === 0x76 && d.end > d.start) beds.push({ start: clock(d.start), end: clock(d.end), source: 'ring' });
  }
  const byTime = (a, b) => a[0] - b[0];
  for (const s of [beats, hrv, breath, temp, spo2, met, moves, power]) s.sort(byTime);
  const hr = slots(beats), skin = worn(slots(warm), hr, pulseDays, place);

  /* If the ring reported no bedtime, use a long run of its sleep samples. */
  sleepTimes.sort((a, b) => a - b);
  let run = null; const guess = [];
  for (const t of sleepTimes) { if (run && t - run.end < 3600) run.end = t; else guess.push(run = { start: t, end: t, source: 'estimate' }); }
  for (const g of guess) if (g.end - g.start >= 7200 && !beds.some(b => b.start < g.end && b.end > g.start)) beds.push(g);

  const nights = new Map();
  for (const b of beds) {
    const len = b.end - b.start; if (len < 7200 || len > 57600) continue;
    const zone = place.night(b.start, b.end), id = dayId(b.end, zone), old = nights.get(id);
    if (old && old.end - old.start >= len) continue;
    const part = s => s.filter(([t]) => t >= b.start && t <= b.end), within = s => part(s).map(x => x[1]);
    const h = within(hr), m = within(moves);
    /* What the night's curves are drawn from: one value per five minutes, null where the ring sent none. */
    const steps = Math.floor(len / 300), lines = {};
    for (const [k, s, f, z] of [['hrv', hrv, median, 1], ['breath', breath, median, 10], ['temp', temp, median, 100], ['spo2', spo2, median, 10], ['moves', moves, mean, 10]]) {
      const a = Array.from({ length: steps }, () => []); for (const [t, v] of part(s)) a[Math.floor((t - b.start) / 300)]?.push(v);
      if (a.some(x => x.length)) lines[k] = a.map(x => x.length ? Math.round(f(x) * z) / z : null);
    }
    nights.set(id, { day: id, zone, start: b.start, end: b.end, source: b.source, low: h.length ? Math.min(...h) : null, avg: mean(h), hrv: mean(within(hrv)), breath: median(within(breath)), temp: median(within(temp)), spo2: median(within(spo2)), moves: m.length ? mean(m) : null, lines,
      hr: part(hr).map(([t, v]) => [Math.round(t), Math.round(v * 10) / 10]), stages: estimateStages(b, part(beats), part(hrv), part(moves)) });
  }

  /* One level per minute: the ring can report the same minute twice. */
  const days = new Map(), minutes = new Map(met.map(([t, m]) => [Math.floor(t / 60), m]));
  for (const [k, m] of minutes) { const id = place.day(k * 60); if (!days.has(id)) days.set(id, { steps: 0, active: 0, light: 0, hours: Array(24).fill(0) }); const d = days.get(id), s = stepsPerMinute(m); d.steps += s; d.hours[+local(k * 60, place.at(k * 60)).slice(11, 13)] += s; if (m >= 3) d.active++; else if (m >= 1.5) d.light++; }
  /* Skin while awake: how warm it was mostly, and the middle. The very lowest and highest are left out, a ring just put on is still cold. */
  const awake = new Map(); for (const [t, v] of skin) if (![...nights.values()].some(n => t >= n.start && t <= n.end)) { const id = place.day(t); if (!awake.has(id)) awake.set(id, []); awake.get(id).push(v); }
  for (const [id, d] of days) { d.steps = Math.round(d.steps); d.hours = d.hours.map(Math.round); const v = awake.get(id)?.sort((a, b) => a - b); if (v?.length > 5) d.skin = [.1, .5, .9].map(q => Math.round(v[Math.round(q * (v.length - 1))] * 100) / 100); }
  return { hr, skin, power, hrv, met, days, raw, nights: [...nights.values()].sort((a, b) => b.end - a.end) };
}

/* ---------- Export file ---------- */
const CSV_HEAD = 'time_utc,ring_time,type,bytes';
const toCsv = (rows, clock) => rows.map(r => { const t = clock(r.ds); return `${t ? new Date(t * 1000).toISOString() : ''},${r.ds},0x${r.tag.toString(16)},${r.h}`; });
const zoneRows = log => log.map(x => `${new Date(x.t * 1000).toISOString()},${x.you ? 'you' : ''},zone,${x.zone}`);
/* Reads the file back. Rows are split where the ring's own time started over (after a reset), and the
   clock is rebuilt from the times in the file. */
function fromCsv(text) {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/), parts = [], zones = []; let bad = 0;
  if (lines[0].trim() !== CSV_HEAD) throw new Error('This is not a file exported by this app.');
  let part = null, off = null, prev = null;
  for (const line of lines.slice(1)) {
    if (!line) continue;
    const z = /^([^,]*),(you)?,zone,([\w+/-]+)$/.exec(line);
    if (z) { const t = Date.parse(z[1]) / 1000, zone = /^-?\d+$/.test(z[3]) ? +z[3] : z[3]; if (t && isZone(zone)) zones.push({ t, zone, you: !!z[2] }); else bad++; continue; }
    const m = /^([^,]*),(\d{1,10}),0x([0-9a-f]{2}),((?:[0-9a-f]{2})*)$/.exec(line), unix = m && m[1] ? Date.parse(m[1]) / 1000 : null;
    if (!m || +m[2] > 0xffffffff || Number.isNaN(unix)) { bad++; continue; }
    const row = { ds: +m[2], tag: parseInt(m[3], 16), h: m[4] };
    const o = unix === null ? null : unix - row.ds / 10;
    if (!part || (o !== null && off !== null && Math.abs(o - off) > 86400)) { parts.push(part = { rows: [], anchors: [] }); off = prev = null; }
    if (o !== null) { if (off === null || Math.abs(o - off) > .05) { if (prev) part.anchors.push(prev); part.anchors.push({ ds: row.ds, unix }); off = o; } prev = { ds: row.ds, unix }; }
    part.rows.push(row);
  }
  return { parts, bad, zones };
}
