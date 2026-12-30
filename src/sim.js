/* ---------- Simulated ring for demo mode. Speaks the same byte protocol as the real one. ---------- */

/* Demo scenarios, all made up. day(d, rnd, weekend) describes the night that ends on day d (0 is today) and the day after it:
   bed: hours from midnight, len: hours in bed, vary: how uneven both are, low: lowest pulse, ox: higher means less oxygen,
   wake: share of restless moments, move: how much walking, run: hours of running, off: not worn that night, bare: no oxygen and temperature. */
const SCENES = {
  steady: { name: 'Steady sleeper', note: 'Regular nights, calm pulse' },
  short: { name: 'Short nights', note: 'Late, uneven, too little sleep', rest: 78, day: (d, rnd, we) => ({ bed: we ? 2 : .9, len: we ? 7 : 5.3, vary: 1.7, low: 60 + 2 * Math.sin(d / 5), hrv: 20, breath: 15.4, temp: 34.7, wake: .1, move: .35 }) },
  sick: { name: 'Sick days', note: 'Pulse and skin temperature up', rest: 88, day: d => { const k = [1, .85, .4][-d] ?? 0; return { low: 51 + 13 * k, hrv: 44 - 24 * k, breath: 13.8 + 2.8 * k, temp: 34.5 + 1.3 * k, ox: .035 * k, wake: .04 + .1 * k, len: 7.8 + 1.4 * k, move: 1 - .92 * k }; } },
  sport: { name: 'Hard training', note: 'Low pulse, long runs', rest: 54, day: d => { const hard = d % 7 === 0; return { bed: -1.4, len: 8.4, low: 42 - d / 45 + (hard ? 5 : 0), hrv: 84 + d / 12 - (hard ? 24 : 0), breath: 12.6, move: 1.3, run: d % 3 === 0 ? .9 : d % 3 === -1 ? .5 : 0 }; } },
  gaps: { name: 'Patchy data', note: 'Missed nights, low battery', battery: 9, day: (d, rnd) => ({ off: d !== 0 && (rnd() < .3 || (d < -40 && d > -75)), bare: d % 4 === 0, vary: 1.2, wake: .07 }) },
  first: { name: 'First day', note: 'Worn by day, no night yet', nights: 2, day: () => ({ off: true }) },
  new: { name: 'New ring', note: 'Go through the set-up', nights: 3 },
};
class SimRing {
  constructor({ key = null, ext = false, history = true, delay = 0, nights = 4, scene = 'steady' } = {}) {
    this.key = key; this.ext = ext; this.delay = delay; this.scene = SCENES[scene]; this.modes = { 2: 0, 4: 0, 8: 1 }; this.sent = []; this.authed = false;
    this.t0 = Date.now() / 1000 - (nights + 3) * 86400; this.events = history ? this.fake(1 - nights, 0) : [];
    this.onframe = () => {};
  }
  now() { return Math.round((Date.now() / 1000 - this.t0) * 10); }
  ds(unix) { return Math.round((unix - this.t0) * 10); }
  night(d) {
    let s = Math.floor(((Math.sin((d + 5000) * 12.9898) * 43758.5453) % 1 + 1) * 1e9); const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647, off = x => (rnd() + rnd() - 1) * x; rnd();
    const date = new Date(); date.setHours(0, 0, 0, 0); date.setDate(date.getDate() + d); const m = date / 1000, we = date.getDay() % 6 === 0;
    const p = { bed: we ? -.2 : -.9, len: 7.8, vary: .9, low: 51 + 1.5 * Math.sin(d / 23), hrv: 44 + 4 * Math.sin(d / 17), breath: 13.8, temp: 34.5, ox: 0, wake: .04, move: 1, run: 0, ...this.scene.day?.(d, rnd, we) };
    const bed = m + 3600 * (p.bed + (rnd() - .5) * p.vary), up = bed + 3600 * (p.len + (rnd() - .5) * p.vary);
    return { ...p, m, bed, up, rnd, late: rnd(), low: p.low + off(3), hrv: p.hrv * (1 + off(.18)), breath: p.breath + off(.5), temp: p.temp + off(.25), ox: p.ox + off(.018) };
  }
  /* Nights from day `a` to day `b`, each with the day after it. A night that is not over yet is left out. */
  fake(a, b) {
    const out = [], now = Date.now() / 1000, add = (u, tag, b) => { if (u <= now) out.push({ ds: this.ds(u), tag, b: Uint8Array.from(b) }); };
    for (let d = a; d <= b; d++) {
      const p = this.night(d), { m, bed, up, rnd } = p, after = this.night(d + 1), next = after.bed;
      const walking = h => (h > 8 && h < 8 + .5 * p.move) || (h > 17.3 && h < 17.3 + (.1 + .8 * p.late) * p.move), running = h => h > 18.6 && h < 18.6 + p.run;
      const full = after.up + 900 > now; /* The newest night comes with every heartbeat, movement and skin temperature. For all of them the demo would open too slowly. */
      const beats = v => [...v.map(i => i >> 3), ...v.map((i, k) => (v.amp?.[k] ?? 20) << 1 | (i & 1)), ((v[0] & 6) << 5) | ((v[1] & 6) << 3) | ((v[2] & 6) << 1) | ((v[3] & 6) >> 1), ((v[4] & 6) << 5) | ((v[5] & 6) << 3) | 2];
      const ibis = (bpm, n) => Array.from({ length: n }, () => Math.round(60000 / (bpm + rnd() * 3)));
      if (!p.off && up + 900 <= now) {
        for (let t = bed; t < up; t += 300) {
          const x = (t - bed) / (up - bed), cyc = ((t - bed) / 5400) % 1, deep = x < .55 && cyc > .25 && cyc < .7, rem = x > .15 && cyc > .78 - x * .2, stir = x < .03 || rnd() < p.wake;
          const bpm = p.low + 9 - 7 * Math.sin(Math.PI * Math.min(1, x * 1.15)) - (deep ? 3 : 0) + (rem ? rnd() * 6 : rnd() * 2) + (stir ? 9 : 0), v = ibis(bpm, 6);
          if (full) this.whole(p, t, { bpm, deep, rem, stir }, add, beats); else add(t, 0x60, beats(v));
          add(t + 1, 0x5d, [Math.round(bpm), Math.max(8, Math.round(p.hrv + 8 * x + (deep ? 12 : 0) - (rem ? 8 : 0) + (rnd() - .5) * 9))]);
          add(t + 2, 0x6a, [Math.round(bpm * 2), 0, 0, 0, Math.round((p.breath + rnd() - .3) * 8), 4, stir ? 30 : Math.floor(rnd() * (deep ? 2 : 4)), 1, 0, 0]);
          if (p.bare) continue;
          if (!full) add(t + 3, 0x75, le(Math.round((p.temp + rnd() * .4 + Math.sin(t / 2600) * .15) * 100), 2));
          const r = Math.round((.66 + p.ox + rnd() * .05) * 16384); add(t + 4, 0x8b, [0, r >> 8, r & 255, 200]);
        }
        add(up + 600, 0x76, [...le(this.ds(bed), 4), ...le(this.ds(up), 4)]);
      }
      if (d >= -3) for (let t = up + 300; t < next; t += 300) { const h = (t - m) / 3600; add(t, 0x80, ibis(p.low + 17 + 8 * Math.sin((t - m) / 7000) + rnd() * 8 + (running(h) ? 74 : walking(h) ? 36 : 0), 7).flatMap(i => [i >> 3, (i & 7) | 8])); }
      /* Movement levels, one byte per minute in tenths of a MET. */
      for (let t = up; t + 780 < next; t += 780) add(t, 0x50, [1, ...Array.from({ length: 13 }, (_, i) => { const h = (t - m) / 3600 + i / 60; return running(h) ? 82 + Math.floor(rnd() * 16) : walking(h) ? 30 + Math.floor(rnd() * 14) : rnd() < .035 * p.move ? 18 + Math.floor(rnd() * 14) : 10 + Math.floor(rnd() * 5); })]);
    }
    /* Skin temperature all day from three places on the ring, warm at night and cooler outside, and an hour on the table on some evenings. */
    for (let d = a; d <= b; d++) {
      const p = this.night(d), next = this.night(d + 1).bed;
      for (let t = p.off ? p.up : p.bed; t < next; t += d >= -3 ? 300 : 1800) {
        const h = (t - p.m) / 3600, out = (h > 8 && h < 9) || (h > 17.2 && h < 18.2), wave = Math.sin(t / 2900) * .5 + Math.sin(t / 1130) * .3 + Math.sin(t / 401) * .12, table = d % 2 && h > 20 && h < 21, asleep = t < p.up;
        if (asleep && p.bare) continue;
        const v = table ? 24 + wave : asleep ? p.temp - .2 + wave * .4 - 1.6 * Math.exp((p.bed - t) / 1500) : p.temp - 1.7 + wave + .9 * Math.sin((h - 12) / 4) - (out ? 3.1 : 0);
        add(t + 6, 0x46, [v - .55, v, v + .4].flatMap(x => [...le(Math.round(x * 100), 2)]));
      }
    }
    /* The battery loses about 14 % a day and is charged at 20. Written down once per percent. */
    const level = t => { const x = (this.scene.battery ?? 87) + (now - t) / 86400 * 14; return x <= 100 ? x : 20 + (x - 100) % 80; };
    for (let t = this.t0 + 3 * 86400, was = 0; t < now; t += 1800) { const x = Math.min(100, Math.ceil(level(t))); if (x !== was) add(t, 0x61, [0x24, was = x, ...le(3600 + x * 7, 2), 0]); }
    return out.sort((x, y) => x.ds - y.ds);
  }
  /* Five minutes of a night in full. The pulse follows the breath: slowly and evenly in deep sleep, unevenly in REM. */
  whole(p, t, { bpm, deep, rem, stir }, add, beats) {
    const { rnd } = p, st = p.beat ??= { at: t, drift: 0, breath: 0, buf: [], turn: 40 }, norm = () => rnd() + rnd() + rnd() - 1.5;
    const swing = p.hrv * (deep ? .8 : rem ? .35 : .55), wander = stir ? 60 : rem ? 34 : deep ? 7 : 16;
    while (st.at < t + 300) {
      st.drift = st.drift * .94 + norm() * wander * .34; st.breath += Math.PI * 2 * (p.breath + (rem ? norm() * 5 : norm() * (deep ? .3 : 1.2))) / bpm;
      const v = Math.max(420, Math.min(1900, Math.round(60000 / bpm + swing * Math.sin(st.breath) + st.drift + norm() * 6)));
      st.at += v / 1000; st.buf.push(v);
      if (st.buf.length === 6) { const g = st.buf; g.amp = g.map((_, k) => Math.max(4, Math.min(120, Math.round((deep ? 62 : rem ? 46 : 54) + 7 * Math.sin(st.breath - k) + norm() * (stir ? 40 : 4))))); add(st.at, 0x60, beats(g)); st.buf = []; }
    }
    const awake = Math.floor(rnd() * 8), fp = x => { const i = Math.floor(x); return [Math.round((x - i) * 255), i]; }, q = x => { const i = Math.min(15, Math.floor(x)), f = Math.round((x - i) * 4095); return [f & 255, f >> 8 | i << 4]; };
    for (let k = 0; k < 10; k++) {
      const big = (stir && k >= awake) || rnd() < (deep ? .003 : rem ? .04 : .02), a = big ? .5 + rnd() * 9 : rnd() * .12, g = big ? .02 + rnd() * .2 : .002 + rnd() * .003;
      add(t + k * 30 + 12, 0x72, [fp(a), fp(a * (3 + rnd() * 3)), fp(a * .7), q(g), q(g * (big ? 8 : 2)), q(g * .8)].flat());
      if (!p.bare && k % 5 === 4) add(t + k * 30 + 14, 0x75, Array.from({ length: 5 }, () => le(Math.round((p.temp + .25 + norm() * .05 + Math.sin(t / 2600) * .15) * 100), 2)).flatMap(x => [...x]));
    }
  }
  close() { this.stopped = true; clearInterval(this.beat); }
  async write(b) { this.sent.push(hex(b)); if (this.delay) await sleep(this.delay); setTimeout(() => this.handle(b), 1); }
  say(...a) { this.onframe(Uint8Array.from(a.flatMap(x => typeof x === 'number' ? [x] : [...x]))); }
  async handle(b) {
    const p = b.slice(2);
    switch (b[0]) {
      case 0x08: return this.say(unhex('091202010002060701000105000cffeeddccbbaa'));
      case 0x0c: return this.authed ? this.say(0x0d, 6, this.scene.battery ?? 87, 0, 0, 0, 0xf0, 0x0f) : null;
      case 0x18: { const s = new TextEncoder().encode(p[0] === 8 ? 'DEMO00000000' : 'ORE_06'); return this.say(0x19, s.length + 1, 0, s); }
      case 0x24: if (this.key) return this.say(0x25, 1, 1); this.key = p; return this.say(0x25, 1, 0);
      case 0x12: this.events.push({ ds: this.now(), tag: 0x42, b: Uint8Array.from(b.slice(2, 11)) }); return this.say(0x13, 0);
      case 0x16: return this.say(0x17, 1, 0);
      case 0x1c: return this.say(0x1d, 1, 0);
      case 0x28: return this.say(0x29, 1, 0);
      case 0x10: return this.legacy(u32(p, 0), p[4]);
      case 0x2f: break;
      default: return null;
    }
    if (p[0] === 0x2b) { this.nonce = crypto.getRandomValues(new Uint8Array(15)); return this.say(0x2f, 16, 0x2c, this.nonce); }
    if (p[0] === 0x2d) {
      if (!this.key) return this.say(0x2f, 2, 0x2e, 2);
      this.authed = hex(await answerChallenge(this.key, this.nonce)) === hex(p.slice(1));
      return this.say(0x2f, 2, 0x2e, this.authed ? 0 : 1);
    }
    if (p[0] === 0x20) return this.say(0x2f, 6, 0x21, p[1], this.modes[p[1]] ?? 0, 0, 0, 0);
    if (p[0] === 0x22) { this.modes[p[1]] = p[2]; return this.say(0x2f, 3, 0x23, p[1], 0); }
    if (p[0] === 0x26) { this.say(0x2f, 3, 0x27, p[1], 0); return this.pulse(p[2] === 2 && this.modes[2] === 3); }
    if (p[0] === 0x41) return this.ext ? this.bundled(u32(p, 2) / 100, u16(p, 10)) : this.say(0x2f, 2, 0, 0x41);
  }
  pulse(on) {
    clearInterval(this.beat); if (!on) return;
    let n = 0; const beat = 60000 / (this.scene.rest ?? 66);
    this.beat = setInterval(() => { const i = Math.round(beat + 40 * Math.sin(n++ / 5) + Math.random() * 25); this.say(0x2f, 15, 0x28, 2, 1, 2, 0, 0, i & 255, 0x10 | (i >> 8), 0, 0, 0, 0, 0x42, 0x0c, 0x7f); }, beat);
  }
  pick(ds, max) { const all = this.events.filter(e => e.ds >= ds); return { take: all.slice(0, max), left: all.slice(max).reduce((s, e) => s + e.b.length + 6, 0) }; }
  legacy(ds, max) {
    const { take, left } = this.pick(ds, max);
    for (const e of take) this.say(e.tag, e.b.length + 4, le(e.ds, 4), e.b);
    this.say(0x11, 8, take.length & 255, 0, le(left, 4), 0, 0);
  }
  bundled(ds, max) {
    const { take, left } = this.pick(Math.floor(ds), max);
    const vi = n => { const o = []; do { o.push((n % 128) | (n >= 128 ? 128 : 0)); n = Math.floor(n / 128); } while (n); return o; };
    let stream = [];
    for (const e of take) { const body = [...vi(e.ds * 100), ...e.b], one = [0xaa, e.tag, body.length, ...body]; stream.push(...le(one.length, 2), ...one); }
    for (let i = 0; i < stream.length; i += 150) { const c = stream.slice(i, i + 150); this.say(0x2f, c.length + 1, 0x43, c); }
    this.say(0x2f, 10, 0x42, le(take.length, 2), 0, le(left, 4), 0, 0);
  }
}
