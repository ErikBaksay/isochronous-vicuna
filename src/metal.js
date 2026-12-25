/* ---------- Liquid metal, drawn here from your own numbers. No picture files. ---------- */
const METAL = (() => {
  const rand = seed => { let s = (Math.abs(Math.floor(seed)) % 2147483646) + 1; return () => (s = (s * 16807) % 2147483647) / 2147483647; };
  const clamp = (v, a, b) => v < a ? a : v > b ? b : v;
  const pause = () => new Promise(r => setTimeout(r));

  /* Three box blurs are close to a Gaussian and cost the same at any width. */
  function blur(src, W, H, sigma) {
    const r = Math.round(sigma * 1.0), out = Float32Array.from(src); if (r < 1) return out;
    const n = 2 * r + 1, line = new Float32Array(Math.max(W, H));
    const pass = (count, len, step, stride) => {
      for (let c = 0; c < count; c++) {
        const o = c * stride; let sum = 0;
        for (let i = -r; i <= r; i++) sum += out[o + clamp(i, 0, len - 1) * step];
        for (let i = 0; i < len; i++) { line[i] = sum / n; sum += out[o + Math.min(len - 1, i + r + 1) * step] - out[o + Math.max(0, i - r) * step]; }
        for (let i = 0; i < len; i++) out[o + i * step] = line[i];
      }
    };
    for (let k = 0; k < 3; k++) { pass(H, W, 1, W); pass(W, H, W, 1); }
    return out;
  }
  /* Smooth random hills between about -1 and 1. Cubic, because metal shows every crease. */
  function noise(W, H, cell, seed) {
    const out = new Float32Array(W * H), rnd = rand(seed);
    for (const [c, a] of [[cell, 1.1], [cell / 2, .45]]) {
      const gw = Math.ceil(W / c) + 4, gh = Math.ceil(H / c) + 4, g = Float32Array.from({ length: gw * gh }, () => rnd() * 2 - 1);
      const wt = f => { const e = 1 - f; return [e * e * e / 6, (3 * f * f * f - 6 * f * f + 4) / 6, (3 * e * e * e - 6 * e * e + 4) / 6, f * f * f / 6]; };
      const xs = Array.from({ length: W }, (_, x) => { const i = Math.floor(x / c); return [i, wt(x / c - i)]; }), row = new Float32Array(gw);
      for (let y = 0; y < H; y++) {
        const j = Math.floor(y / c), v = wt(y / c - j);
        for (let i = 0; i < gw; i++) row[i] = v[0] * g[j * gw + i] + v[1] * g[(j + 1) * gw + i] + v[2] * g[(j + 2) * gw + i] + v[3] * g[(j + 3) * gw + i];
        for (let x = 0; x < W; x++) { const [i, u] = xs[x]; out[y * W + x] += a * (u[0] * row[i] + u[1] * row[i + 1] + u[2] * row[i + 2] + u[3] * row[i + 3]); }
      }
    }
    return out;
  }
  /* Blows the flat shape up like a membrane under pressure. Solved small first, then refined. */
  function inflate(M, W, H, flat, h2 = 1) {
    const w = W + 2, u = new Float32Array(w * (H + 2)); let sweeps = 160;
    if (Math.min(W, H) > 90) {
      const a = W >> 1, b = H >> 1, m = new Uint8Array(a * b);
      for (let y = 0; y < b; y++) for (let x = 0; x < a; x++) { const i = 2 * y * W + 2 * x; m[y * a + x] = M[i] + M[i + 1] + M[i + W] + M[i + W + 1] >= 2 ? 1 : 0; }
      const c = inflate(m, a, b, flat, h2 * 4), at = (x, y) => c[clamp(y, 0, b - 1) * a + clamp(x, 0, a - 1)];
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (M[y * W + x]) {
        const X = (x - .5) / 2, Y = (y - .5) / 2, i = Math.floor(X), j = Math.floor(Y), f = X - i, g = Y - j;
        u[(y + 1) * w + x + 1] = (at(i, j) * (1 - f) + at(i + 1, j) * f) * (1 - g) + (at(i, j + 1) * (1 - f) + at(i + 1, j + 1) * f) * g;
      }
      sweeps = 10;
    }
    const k = 1 / (4 + flat * h2), om = sweeps > 100 ? 1.85 : 1.2;
    for (let s = 0; s < sweeps; s++) {
      for (let x = 1; x <= W; x++) { u[x] = u[w + x]; u[(H + 1) * w + x] = u[H * w + x]; }
      for (let y = 1; y <= H; y++) {
        const o = y * w; u[o] = u[o + 1]; u[o + W + 1] = u[o + W];
        for (let x = 1, i = o + 1, m = (y - 1) * W; x <= W; x++, i++, m++) if (M[m]) u[i] += om * ((u[i - 1] + u[i + 1] + u[i - w] + u[i + w] + h2) * k - u[i]);
      }
    }
    const out = new Float32Array(W * H); for (let y = 0; y < H; y++) out.set(u.subarray((y + 1) * w + 1, (y + 1) * w + 1 + W), y * W);
    return out;
  }
  const S = Float32Array.from({ length: 4097 }, (_, i) => 1 / (1 + Math.exp(-(i / 256 - 8)))), sg = v => v <= -8 ? 0 : v >= 8 ? 1 : S[(v + 8) * 256 | 0];
  /* What a studio with one bright window looks like in a mirror pointing this way. */
  function tone(gx, gy) {
    const n = 1 / Math.sqrt(gx * gx + gy * gy + .81), nz = .9 * n, X = -2 * nz * gx * n, Y = 2 * nz * gy * n, e = Y + .35 * X;
    let E = .06 + .86 * sg((e - .18) * 16) * (1 - .55 * sg((e - .62) * 14)) + .3 * sg((-e - .45) * 9) + sg((.1 - Math.abs(X + .42)) * 40) * sg((.3 - Math.abs(Y - .55)) * 30) + .5 * sg((.05 - Math.abs(e + .12)) * 60) + .1 * clamp(2 * nz * nz - 1, 0, 1);
    const f = (1 - nz) ** 3; return clamp(E * (1 - .35 * f) + .25 * f, 0, 1.15);
  }
  const STOPS = [[0, 8, 9, 12], [.15, 35, 38, 46], [.45, 126, 133, 143], [.8, 223, 227, 232], [1.15, 255, 255, 255]], BASE = [223, 224, 226];
  const RAMP = Float32Array.from({ length: 3 * 1025 }, (_, i) => { const t = Math.floor(i / 3) / 1024 * 1.15, k = i % 3 + 1; let j = 0; while (j < 3 && t > STOPS[j + 1][0]) j++; const a = STOPS[j], b = STOPS[j + 1]; return a[k] + (b[k] - a[k]) * (t - a[0]) / (b[0] - a[0]); });

  /* `shape(x, y)` is above 0 inside the metal, in picture units: 2 per CSS pixel at `zoom` 1. */
  async function paint(canvas, { w, h, zoom = 1, shape, bumps = 34, cell = 190, seed = 1, flat = .00045, fade = 60 }) {
    const k = Math.min(Math.max(1.25, Math.min(devicePixelRatio || 1, 2)), Math.sqrt(620000 / (w * h))), W = Math.round(w * k), H = Math.round(h * k), q = k / 2 * zoom;
    canvas.width = W; canvas.height = H;
    const st = 3, a = Math.ceil(W / st) + 2, b = Math.ceil(H / st) + 2, f = new Float32Array(a * b);
    for (let y = 0; y < b; y++) for (let x = 0; x < a; x++) f[y * a + x] = clamp(shape(x * st / q, y * st / q), -1, 1);
    await pause();
    let M = new Float32Array(W * H);
    for (let y = 0; y < H; y++) { const j = y / st | 0, g = y / st - j; for (let x = 0; x < W; x++) { const i = x / st | 0, e = x / st - i, o = j * a + i; M[y * W + x] = (f[o] * (1 - e) + f[o + 1] * e) * (1 - g) + (f[o + a] * (1 - e) + f[o + a + 1] * e) * g > 0 ? 1 : 0; } }
    M = blur(M, W, H, 3 * q); const m = new Uint8Array(W * H); for (let i = 0; i < m.length; i++) m[i] = M[i] > .5 ? 1 : 0;
    await pause();
    let z = inflate(m, W, H, flat / (q * q)); for (let i = 0; i < z.length; i++) z[i] = Math.sqrt(2 * z[i]);
    await pause();
    z = blur(z, W, H, 1.6 * q); const nz = noise(W, H, cell * q, seed); for (let i = 0; i < z.length; i++) if (m[i]) z[i] += nz[i] * .5 * bumps * q * Math.min(1, z[i] / (50 * q)); else z[i] = 0;
    await pause();
    const T = new Float32Array(W * H);
    for (let y = 0; y < H; y++) { const u = y ? W : 0, d = y < H - 1 ? W : 0; for (let x = 0; x < W; x++) { const i = y * W + x; if (m[i]) T[i] = tone((z[i + (x < W - 1 ? 1 : 0)] - z[i - (x ? 1 : 0)]) / 2, (z[i + d] - z[i - u]) / 2); } }
    await pause();
    const F = Float32Array.from(m), A = blur(F, W, H, 1.4 * q), B = blur(F, W, H, 2.4 * q), C = blur(T, W, H, 2.4 * q);
    /* Shadows are soft, so a small copy is enough. */
    const s = 4, sw = Math.ceil(W / s), sh = Math.ceil(H / s), lo = new Float32Array(sw * sh); for (let y = 0; y < sh; y++) for (let x = 0; x < sw; x++) lo[y * sw + x] = m[Math.min(H - 1, y * s) * W + Math.min(W - 1, x * s)];
    const s1 = blur(lo, sw, sh, 24 * q / s), s2 = blur(lo, sw, sh, 7 * q / s);
    const shade = (g, x, y) => { x = clamp(x / s, 0, sw - 1.001); y = clamp(y / s, 0, sh - 1.001); const i = x | 0, j = y | 0, e = x - i, v = y - j, o = j * sw + i; return (g[o] * (1 - e) + g[o + 1] * e) * (1 - v) + (g[o + sw] * (1 - e) + g[o + sw + 1] * e) * v; };
    await pause();
    const cx = canvas.getContext('2d'), im = cx.createImageData(W, H), D = im.data, rnd = rand(5);
    for (let y = 0, i = 0; y < H; y++) {
      const keep = clamp((H - 1 - y) / (fade * q), 0, 1);
      for (let x = 0; x < W; x++, i++) {
        const al = A[i], ed = clamp((B[i] - .8) / .19, 0, 1), t = al > .004 ? C[i] / (B[i] + 1e-3) * (1 - ed) + T[i] * ed : 0, r = Math.min(1024, t / 1.15 * 1024 | 0) * 3;
        const dark = al < .996 ? 1 - .3 * shade(s1, x - 10 * q, y - 26 * q) - .32 * shade(s2, x - 4 * q, y - 9 * q) : 1, g = (rnd() - .5) * 2;
        for (let c = 0; c < 3; c++) D[i * 4 + c] = BASE[c] + ((BASE[c] * dark) * (1 - al) + RAMP[r + c] * al - BASE[c]) * keep + g;
        D[i * 4 + 3] = 255;
      }
    }
    cx.putImageData(im, 0, 0);
  }

  const cache = new Map();
  /* Same numbers, same picture: it is drawn once and then reused. */
  function picture(key, label, opt) {
    key += `/${Math.round(opt.w)}x${Math.round(opt.h)}`; let c = cache.get(key);
    if (!c) {
      c = document.createElement('canvas'); c.className = 'metal'; c.setAttribute('role', 'img'); cache.set(key, c); if (cache.size > 12) cache.delete(cache.keys().next().value);
      paint(c, opt).then(() => c.classList.add('on'));
    }
    c.setAttribute('aria-label', label); c.style.width = `${opt.w}px`; c.style.height = `${opt.h}px`; return c;
  }
  const hash = t => { let h = 7; for (const c of String(t)) h = (h * 31 + c.charCodeAt(0)) % 1000003; return h; };

  const drop = (x, y, a, b, r) => (r - Math.hypot(x - a, y - b)) / 40;
  /* Today: a pool that grows with the length of the night. Each day has its own shape. */
  function pool(w, h, id, hours, flip) {
    const zoom = Math.min(w / 390, h / 470), rnd = rand(hash(id)), j = a => (rnd() - .5) * a, big = clamp(.93 + (hours - 7.5) * .05, .78, 1.08), left = 780 - 2 * w / zoom;
    const B = [[560, 190, 185], [330, 330, 150], [640, 470, 130], [250, 560, 96], [130, 250, 44], [110, 420, 27], [440, 640, 52], [560, 690, 24], [700, 690, 36], [90, 610, 20], [330, 735, 17], [180, 130, 25], [320, 110, 40], [180, 705, 30], [640, 780, 14], [455, 770, 11]]
      .map(([x, y, r]) => r > 60 ? [x + j(110), y + j(100), r * big * (1 + j(.2))] : [x + j(50), y + j(40), r * (1 + j(.4))]);
    B.push([770, 40, 190 * big], [790, 330, 120 * big]);
    if (left < -150) B.push([left * .45, 300 + j(200), 34], [left * .75, 480 + j(200), 18], [left * .3, 560 + j(100), 13]);
    const p = Array.from({ length: 4 }, () => rnd() * 6.28), wx = (x, y) => 26 * Math.sin(y / 118 + p[0]) + 9 * Math.sin((x + y) / 70 + p[1]), wy = (x, y) => 26 * Math.sin(x / 125 + p[2]) + 9 * Math.sin((x - y) / 76 + p[3]);
    return { w, h, zoom, seed: hash(id), fade: 110, shape: (X, y) => { const x = (flip ? 2 * w / zoom - X : X) + left, u = wx(x, y), v = wy(x, y); let f = 0; for (const [a, b, r] of B) { const k = r > 60 ? 1 : 0; f += (r * r / ((x + u * k - a) ** 2 + (y + v * k - b) ** 2 + 30)) ** 1.7; } return f - 1; } };
  }
  /* Sleep: the stream follows the heart rate of the night. `pts` are [x 0..1, y in CSS px]. */
  function stream(w, h, id, pts, low) {
    const rnd = rand(hash(id)), W = 2 * w, at = x => { x = clamp(x / W, 0, 1); let i = 1; while (i < pts.length - 1 && pts[i][0] < x) i++; const [a, b] = [pts[i - 1], pts[i]], f = clamp((x - a[0]) / (b[0] - a[0] || 1), 0, 1); return 2 * (a[1] + (b[1] - a[1]) * f); };
    const line = Float32Array.from({ length: Math.ceil(W / 6) + 8 }, (_, i) => at((i - 3) * 6)), top = blur(line, line.length, 1, 2), t = x => { const i = clamp(x / 6 + 3, 0, top.length - 1.01), j = i | 0; return top[j] + (top[j + 1] - top[j]) * (i - j); };
    const p = [rnd() * 6.28, rnd() * 6.28], thick = x => 88 + 24 * Math.sin(x / 84 + p[0]) + 13 * Math.sin(x / 37 + p[1]), lx = low * W, D = [], B = [];
    B.push([lx + 6, t(lx) + 104, 42], [lx + 12, t(lx) + 172, 19]);
    const count = Math.round(W / 130); for (let i = 0; i < count; i++) { const x = (i + .2 + rnd() * .6) * W / count, y = t(x) + 160 + rnd() * 130, r = 8 + rnd() ** 3 * 22; if (Math.abs(x - lx) > 90 && y < 2 * h - 70) { D.push([x, y, r]); if (r > 16) D.push([x + 8 - rnd() * 22, y + r + 24, 8]); } }
    return { w, h, seed: hash(id) + 3, cell: 130, bumps: 14, fade: 60, shape: (x, y) => {
      const a = t(x); let f = Math.min(y - a, a + thick(x) - y) / 40;
      for (const [u, v, r] of B) { const d = drop(x, y, u, v, r), k = clamp(.5 + (d - f) / .9, 0, 1); f = y > a ? f + (d - f) * k + .45 * k * (1 - k) : f; }
      for (const [u, v, r] of D) f = Math.max(f, drop(x, y, u, v, r)); return f; } };
  }
  /* Trends: one bar per night, from bedtime to waking. `bars` are [x, top, bottom] in CSS px. */
  const rods = (w, h, id, bars, r) => ({ w, h, seed: hash(id), cell: 120, bumps: Math.min(15, r * 1.1), fade: 1, shape: (x, y) => { let f = -1; for (const [cx, a, b] of bars) if (Math.abs(x - 2 * cx) < 4 * r) f = Math.max(f, (2 * r - Math.hypot(x - 2 * cx, y - clamp(y, 2 * a + 2 * r, Math.max(2 * a + 2 * r, 2 * b - 2 * r)))) / 40); return f; } });
  function ring(w, h) {
    const zoom = Math.min(w / 390, h / 320), ox = 390 - w / zoom, c = Math.cos(-.3), s = Math.sin(-.3), D = [[92, 176, 24], [52, 246, 11], [700, 520, 30], [640, 574, 13], [90, 500, 17], [400, 290, 20], [446, 322, 8]];
    return { w, h, zoom, seed: 223, cell: 170, bumps: 20, flat: .0002, fade: 60, shape: (X, y) => { const x = X + ox, a = x - 410 + 9 * Math.sin(y / 120), b = y - 300 + 9 * Math.sin(x / 130), u = a * c + b * s, v = b * c - a * s; let f = Math.min(1 - Math.hypot(u / 268, v / 222), Math.hypot((u + 6) / 180, (v + 10) / 140) - 1) * 4; for (const d of D) f = Math.max(f, drop(x, y, ...d)); return f; } };
  }

  /* Live pulse: every beat sends a ripple outwards. Drawn by the graphics chip; a still picture without one. */
  const FRAG = `precision highp float; uniform vec2 R; uniform float K, T; uniform float B[5];
float sg(float v,float s){return 1./(1.+exp(-clamp(v*s,-30.,30.)));}
float hills(vec2 p){return sin(p.x/71.+.3+T*.21)*.5+sin(p.y/83.+1.7-T*.17)*.5+sin((p.x+p.y)/97.+4.+T*.13)*.45+sin((p.x*.8-p.y)/61.+2.2)*.3;}
float edge(float x){return 760.+60.*sin(x/780.*5.2+.6+T*.10)+26.*sin(x/780.*13.+1.-T*.23);}
float height(vec2 p){ float d=length(vec2(p.x-390.,(p.y-400.)*1.12))+hills(p*1.3)*5.; float g=max(edge(p.x)-p.y,0.);
 float z=40.*(1.-exp(-sqrt(500.*(1.-exp(-g*.0632)))/40.)); float r=sin((d-20.)/19.)*exp(-d/250.)*5.5*smoothstep(0.,60.,d)+20.*exp(-d*d/2116.);
 for(int i=0;i<5;i++){ float a=B[i]; if(a<0.||a>4.) continue; float w=d-a*330.; r+=sin(w/19.)*exp(-w*w/9000.)*15.*exp(-a*.95)*smoothstep(0.,.12,a); r-=16.*exp(-d*d/1500.)*exp(-a*7.)*a*7.; }
 float q=clamp(g/330.,0.,1.); q=q*q*q*(q*(6.*q-15.)+10.); return z+r*q+hills(p)*14.*q; }
vec3 ramp(float t){ vec3 c=mix(vec3(8,9,12),vec3(35,38,46),clamp(t/.15,0.,1.)); c=mix(c,vec3(126,133,143),clamp((t-.15)/.3,0.,1.)); c=mix(c,vec3(223,227,232),clamp((t-.45)/.35,0.,1.)); return mix(c,vec3(255),clamp((t-.8)/.35,0.,1.))/255.; }
void main(){ vec2 p=vec2(gl_FragCoord.x-R.x*.5,R.y-gl_FragCoord.y)/K+vec2(390.,0.); float h=1.2; float gx=(height(p+vec2(h,0))-height(p-vec2(h,0)))/(2.*h), gy=(height(p+vec2(0,h))-height(p-vec2(0,h)))/(2.*h);
 vec3 n=normalize(vec3(-gx,gy,1.)); float X=2.*n.z*n.x,Y=2.*n.z*n.y,Z=2.*n.z*n.z-1.,e=Y+.35*X;
 float E=.06+.86*sg(e-.18,16.)*(1.-.55*sg(e-.62,14.))+.3*sg(-e-.45,9.)+sg(.1-abs(X+.42),40.)*sg(.3-abs(Y-.55),30.)+.5*sg(.05-abs(e+.12),60.)+.1*max(Z,0.); float f=pow(1.-n.z,3.); E=clamp(E*(1.-.35*f)+.25*f,0.,1.15);
 vec3 base=vec3(223,224,226)/255.; float g=edge(p.x)-p.y; float s=1.-.30*smoothstep(-70.,24.,g+22.)-.28*smoothstep(-22.,8.,g+9.); vec3 c=mix(base*s,ramp(E),smoothstep(-1.2,1.8,g)); gl_FragColor=vec4(mix(base,c,clamp(((R.y-1.)-(R.y-gl_FragCoord.y))/K/60.,0.,1.)),1.); }`;
  function pulse(w, h) {
    const c = document.createElement('canvas'), k = Math.min(devicePixelRatio || 1, Math.sqrt(700000 / (w * h))), beats = [-1, -1, -1, -1, -1].map(() => -1e9), still = matchMedia('(prefers-reduced-motion: reduce)').matches;
    c.className = 'metal on'; c.setAttribute('role', 'img'); c.setAttribute('aria-label', 'Liquid metal that ripples with every heartbeat'); c.style.width = `${w}px`; c.style.height = `${h}px`; c.width = Math.round(w * k); c.height = Math.round(h * k);
    const gl = c.getContext('webgl', { alpha: false, antialias: false }), out = { el: c, beat() { beats.pop(); beats.unshift(performance.now()); }, stop() { this.done = true; gl?.getExtension('WEBGL_lose_context')?.loseContext(); } };
    const zoom = h / 470, prog = gl && (() => {
      const p = gl.createProgram(); for (const [t, s] of [[gl.VERTEX_SHADER, 'attribute vec2 a; void main(){gl_Position=vec4(a,0.,1.);}'], [gl.FRAGMENT_SHADER, FRAG]]) { const x = gl.createShader(t); gl.shaderSource(x, s); gl.compileShader(x); gl.attachShader(p, x); }
      gl.linkProgram(p); return gl.getProgramParameter(p, gl.LINK_STATUS) ? p : null; })();
    if (!prog) {
      const s = document.createElement('canvas'); s.className = 'metal'; s.style.cssText = c.style.cssText; out.el = s;
      paint(s, { w, h, zoom, seed: 9, cell: 200, bumps: 60, flat: .004, fade: 60, shape: (x, y) => { x += 390 - w / zoom; return (760 + 60 * Math.sin(x / 150 + .6) - y) / 40; } }).then(() => s.classList.add('on')); return out;
    }
    gl.useProgram(prog); gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW); gl.enableVertexAttribArray(0); gl.bindAttribLocation(prog, 0, 'a'); const loc = gl.getAttribLocation(prog, 'a'); gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    const u = n => gl.getUniformLocation(prog, n), uT = u('T'), uB = u('B'); gl.viewport(0, 0, c.width, c.height); gl.uniform2f(u('R'), c.width, c.height); gl.uniform1f(u('K'), k / 2 * zoom);
    const t0 = performance.now(); let odd = false, slow = 0, prev = t0;
    const frame = now => { if (out.done) return; slow = now - prev > 45 ? slow + 1 : Math.max(0, slow - 1); prev = now;
      /* Too much for this device: draw fewer points. */
      if (slow > 12 && c.width > 300) { slow = 0; c.width *= .7; c.height *= .7; gl.viewport(0, 0, c.width, c.height); gl.uniform2f(u('R'), c.width, c.height); gl.uniform1f(u('K'), c.width / w / 2 * zoom); }
      if ((odd = !odd)) { gl.uniform1f(uT, still ? 0 : (now - t0) / 1000); gl.uniform1fv(uB, beats.map(b => still ? -1 : Math.min(99, (now - b) / 1000))); gl.drawArrays(gl.TRIANGLES, 0, 3); } if (!still) requestAnimationFrame(frame); };
    requestAnimationFrame(frame); return out;
  }
  return { picture, pool, stream, rods, ring, pulse, paint };
})();
