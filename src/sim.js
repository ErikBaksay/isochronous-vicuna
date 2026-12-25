/* ---------- Simulated ring for demo mode. Speaks the same byte protocol as the real one. ---------- */
class SimRing {
  constructor({ key = null, ext = false, history = true, delay = 0, nights = 4 } = {}) {
    this.key = key; this.ext = ext; this.delay = delay; this.modes = { 2: 0, 4: 0, 8: 1 }; this.sent = []; this.authed = false;
    this.t0 = Date.now() / 1000 - (nights + 3) * 86400; this.events = history ? this.fake(nights) : [];
    this.onframe = () => {};
  }
  now() { return Math.round((Date.now() / 1000 - this.t0) * 10); }
  ds(unix) { return Math.round((unix - this.t0) * 10); }
  fake(nights) {
    const out = [], now = Date.now() / 1000, add = (u, tag, b) => { if (u <= now) out.push({ ds: this.ds(u), tag, b: Uint8Array.from(b) }); };
    let s = 7; const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647;
    const mid = new Date(); mid.setHours(0, 0, 0, 0);
    for (let d = 1 - nights; d <= 0; d++) {
      const m = mid / 1000 + d * 86400, bed = m - 3600 * (0.6 + rnd()), up = m + 3600 * (6.6 + rnd());
      for (let t = m - 5400; t < m + 81000; t += 300) {
        const asleep = t > bed && t < up, x = (t - bed) / (up - bed), cyc = ((t - bed) / 5400) % 1, deep = asleep && x < .55 && cyc > .25 && cyc < .7, rem = asleep && x > .15 && cyc > .78 - x * .2, up2 = asleep && (x < .03 || rnd() < .04);
        const hour = (t - m) / 3600, walk = !asleep && ((hour > 8 && hour < 8.5) || (hour > 17.3 && hour < 18.2 + (d % 3) * .3));
        if (d < -3 && !asleep) continue;
        const bpm = asleep ? 60 - 7 * Math.sin(Math.PI * Math.min(1, x * 1.15)) - (deep ? 3 : 0) + (rem ? rnd() * 6 : rnd() * 2) + (up2 ? 9 : 0) : 68 + 9 * Math.sin((t - m) / 7000) + rnd() * 8 + (walk ? 38 : 0);
        const ibi = () => Math.round(60000 / (bpm + rnd() * 3));
        if (asleep) {
          const v = Array.from({ length: 6 }, ibi);
          add(t, 0x60, [...v.map(i => i >> 3), ...v.map(i => 40 | (i & 1)), ((v[0] & 6) << 5) | ((v[1] & 6) << 3) | ((v[2] & 6) << 1) | ((v[3] & 6) >> 1), ((v[4] & 6) << 5) | ((v[5] & 6) << 3) | 2]);
          add(t + 1, 0x5d, [Math.round(bpm), Math.round(42 + 8 * x + (deep ? 12 : 0) - (rem ? 8 : 0) + rnd() * 9 + (d % 5))]);
          add(t + 2, 0x6a, [Math.round(bpm * 2), 0, 0, 0, Math.round((13.6 + rnd()) * 8), 4, up2 ? 30 : Math.floor(rnd() * (deep ? 2 : 4)), 1, 0, 0]);
          add(t + 3, 0x75, le(Math.round((34.4 + rnd() * 0.5) * 100), 2));
          const r = Math.round((0.70 + rnd() * 0.05) * 16384); add(t + 4, 0x8b, [0, r >> 8, r & 255, 200]);
        } else add(t, 0x80, Array.from({ length: 7 }, ibi).flatMap(i => [i >> 3, (i & 7) | 8]));
      }
      /* Movement levels, one byte per minute in tenths of a MET. */
      for (let t = up; t < m + 81000; t += 780) add(t, 0x50, [1, ...Array.from({ length: 13 }, (_, i) => { const h = (t - m) / 3600 + i / 60; return (h > 8 && h < 8.5) || (h > 17.3 && h < 18.2 + (d % 3) * .3) ? 30 + Math.floor(rnd() * 14) : rnd() < .06 ? 18 + Math.floor(rnd() * 14) : 10 + Math.floor(rnd() * 5); })]);
      add(up + 600, 0x76, [...le(this.ds(bed), 4), ...le(this.ds(up), 4)]);
    }
    return out.sort((a, b) => a.ds - b.ds);
  }
  close() { this.stopped = true; clearInterval(this.beat); }
  async write(b) { this.sent.push(hex(b)); if (this.delay) await sleep(this.delay); setTimeout(() => this.handle(b), 1); }
  say(...a) { this.onframe(Uint8Array.from(a.flatMap(x => typeof x === 'number' ? [x] : [...x]))); }
  async handle(b) {
    const p = b.slice(2);
    switch (b[0]) {
      case 0x08: return this.say(unhex('091202010002060701000105000cffeeddccbbaa'));
      case 0x0c: return this.authed ? this.say(0x0d, 6, 87, 0, 0, 0, 0xf0, 0x0f) : null;
      case 0x18: { const s = new TextEncoder().encode(p[0] === 8 ? 'DEMO00000000' : 'ORE_06'); return this.say(0x19, s.length + 1, 0, s); }
      case 0x24: if (this.key) return this.say(0x25, 1, 1); this.key = p; return this.say(0x25, 1, 0);
      case 0x12: this.events.push({ ds: this.now(), tag: 0x42, b: cat(b.slice(2, 6), [0, 0, 0, 0, 2]) }); return this.say(0x13, 0);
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
    let n = 0;
    this.beat = setInterval(() => { const i = 900 + Math.round(60 * Math.sin(n++ / 5)) + Math.round(Math.random() * 30); this.say(0x2f, 15, 0x28, 2, 1, 2, 0, 0, i & 255, 0x10 | (i >> 8), 0, 0, 0, 0, 0x42, 0x0c, 0x7f); }, 900);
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
