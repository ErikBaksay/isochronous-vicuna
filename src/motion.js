/* ---------- Movement ----------
   Two kinds. Flow: a small program on the graphics chip that makes the five materials move like liquid metal.
   Everything else only moves or fades finished layers, which the browser does without drawing them again.
   Nothing moves when the device asks for reduced motion, and the app works the same without any of this. */
const CALM = matchMedia('(prefers-reduced-motion:reduce)');
const SPRING = CSS.supports('transition-timing-function', 'linear(0,1)') ? 'linear(0,0.036,0.124,0.242,0.37,0.498,0.616,0.719,0.807,0.878,0.933,0.974,1.002,1.021,1.032,1.037,1.038,1.036,1.033,1.028,1.023,1.018,1.014,1.01,1.007,1.004,1.002,1.001,1,0.999,0.999,0.999,1)' : 'cubic-bezier(.2,.9,.25,1)', GLIDE = 'cubic-bezier(.16,1,.3,1)';
document.documentElement.style.setProperty('--spring', SPRING);

const Flow = (() => {
  const VERT = `#version 300 es
in vec2 a; out vec2 v; void main(){ v = vec2(a.x, 1. - a.y); gl_Position = vec4(a * 2. - 1., 0., 1.); }`;
  /* v runs over the box from its top left. crop is the part of the picture the box shows, exactly as CSS cuts it. */
  const FRAG = `#version 300 es
precision highp float; in vec2 v; out vec4 o;
uniform sampler2D pic; uniform vec4 crop; uniform vec2 at, size, light; uniform float t, amp; uniform vec4 drops[5], finger;
float grey(vec2 p){ return dot(textureLod(pic, p, 3.).rgb, vec3(.3, .55, .15)); }
void main(){
  vec2 uv = crop.xy + v * crop.zw, px = at + v * size, q = uv * vec2(.78, 1.), k = crop.zw / size; float lift = 0.;
  vec2 d = vec2(sin(q.y * 5.1 + t * .33 + sin(q.x * 3.1 + t * .21)), cos(q.x * 4.3 - t * .29 + sin(q.y * 3.7 - t * .24)));
  d += .45 * vec2(sin(q.y * 9.7 - t * .43 + d.x * 1.4), cos(q.x * 8.9 + t * .38 + d.y * 1.4));
  uv += d * amp * vec2(.036, .03);
  /* A drop is a wave running outwards: where, how old, how strong. */
  for (int i = 0; i < 5; i++) { vec4 w = drops[i]; if (w.w <= 0.) continue; vec2 r = px - w.xy; float l = length(r) + .01, x = (l - w.z * 430.) / (34. + w.z * 60.), h = exp(-x * x) * w.w * exp(-w.z * 1.7); uv -= r / l * h * 46. * k; lift += h * (.55 - x); }
  vec2 r = px - finger.xy; float g = exp(-dot(r, r) / 9000.); uv -= finger.zw * g * k;
  vec3 c = texture(pic, uv).rgb; float e = .008, b = grey(uv);
  vec2 n = vec2(grey(uv + vec2(e, 0.)) - b, grey(uv + vec2(0., e)) - b);
  float shine = clamp(dot(n, light) * 3.2, -.35, .5) * amp, s = (uv.x * .8 + uv.y * .55 - light.x * .35) * 2.2 - t * .11, sweep = pow(.5 + .5 * sin(s * 3.1), 10.) * .3 * amp;
  o = vec4(c * (1. + shine + sweep * (.3 + b) + clamp(lift, -.7, 1.1) * .62), 1.);
}`;
  let gl, sheet, loc = {}, dead = false, raf = 0, before = 0, drawn = 0, slow = 0, frames = 0, quality = 1, pace = 30, t = 20, amp = 0, speed = 1, boost = 0, busy = false, touched = performance.now();
  let light = [.6, -.8], lean = null, drops = [], finger = { x: 0, y: 0, vx: 0, vy: 0 }, list = []; const pics = {}, U = ['pic', 'crop', 'at', 'size', 'light', 't', 'amp', 'drops', 'finger'];
  const end = () => { dead = true; cancelAnimationFrame(raf); raf = 0; for (const x of list) x.cv?.remove(); list = []; };
  function start() {
    sheet = document.createElement('canvas'); sheet.width = sheet.height = 4;
    /* A device that would have to do this on its processor keeps the still pictures. */
    gl = sheet.getContext('webgl2', { alpha: false, antialias: false, depth: false, powerPreference: 'low-power', failIfMajorPerformanceCaveat: true }); if (!gl) return end();
    const p = gl.createProgram(); for (const [k, src] of [[gl.VERTEX_SHADER, VERT], [gl.FRAGMENT_SHADER, FRAG]]) { const s = gl.createShader(k); gl.shaderSource(s, src); gl.compileShader(s); gl.attachShader(p, s); }
    gl.linkProgram(p); if (!gl.getProgramParameter(p, gl.LINK_STATUS)) return end(); gl.useProgram(p); for (const u of U) loc[u] = gl.getUniformLocation(p, u);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW); const a = gl.getAttribLocation(p, 'a'); gl.enableVertexAttribArray(a); gl.vertexAttribPointer(a, 2, gl.FLOAT, false, 0, 0);
    sheet.addEventListener('webglcontextlost', end);
  }
  /* The pictures are already in the page, as CSS backgrounds. */
  function picture(url) {
    const p = pics[url] = { ready: false }, img = new Image(); img.src = url;
    img.decode().then(() => { if (dead) return; p.w = img.width; p.h = img.height; p.tex = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, p.tex); for (const k of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, k, gl.MIRRORED_REPEAT); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, img); gl.generateMipmap(gl.TEXTURE_2D); p.ready = true; go(); }).catch(() => {});
    return p;
  }
  const seen = new IntersectionObserver(es => { for (const e of es) { const x = list.find(x => x.node === e.target); if (x) x.on = e.isIntersecting; } go(); });
  const sized = new ResizeObserver(es => { for (const e of es) { const x = list.find(x => x.node === e.target); if (x) fit(x); } go(); });
  function fit(x) { x.w = x.node.clientWidth; x.h = x.node.clientHeight; x.crop = null; }
  function draw() {
    let show = list.filter(x => x.on && x.w && x.h && x.pic.ready); const top = show.filter(x => x.node.className.includes('skin')); if (top.length) show = top; /* the live view covers the rest */ if (!show.length) return;
    const area = show.reduce((a, x) => a + x.w * x.h, 0), k = Math.min(Math.min(devicePixelRatio, 3), Math.sqrt(3.6e6 / area)) * quality; let W = 0, H = 0, left = 0, row = 0;
    /* Side by side in rows: one tall stack would be larger than some graphics chips can draw. */
    const wide = Math.max(Math.sqrt(area) * k * 1.1, ...show.map(x => Math.round(x.w * k)));
    for (const x of show) { x.pw = Math.max(1, Math.round(x.w * k)); x.ph = Math.max(1, Math.round(x.h * k)); if (left && left + x.pw > wide) { H += row; left = row = 0; } x.x = left; x.y = H; left += x.pw; row = Math.max(row, x.ph); W = Math.max(W, left); }
    H += row;
    if (sheet.width < W || sheet.height < H) { sheet.width = Math.max(W, sheet.width); sheet.height = Math.max(H, sheet.height); }
    const now = performance.now(), D = new Float32Array(20); drops.forEach((d, i) => D.set([d.x, d.y, Math.max(0, now - d.t) / 1000, d.s], i * 4));
    gl.uniform1f(loc.t, t); gl.uniform1f(loc.amp, amp * amp * (3 - 2 * amp)); gl.uniform2f(loc.light, ...light); gl.uniform4fv(loc.drops, D); gl.uniform4f(loc.finger, finger.x, finger.y, finger.vx, finger.vy);
    const moved = drops.length || finger.vx || finger.vy;
    for (const x of show) {
      if (!x.crop) { const s = Math.max(x.w / x.pic.w, x.h / x.pic.h), cw = x.w / (x.pic.w * s), ch = x.h / (x.pic.h * s), [px, py] = x.pos; x.crop = [(1 - cw) * px, (1 - ch) * py, cw, ch]; }
      const r = moved ? x.node.getBoundingClientRect() : { left: 0, top: 0 };
      gl.viewport(x.x, sheet.height - x.y - x.ph, x.pw, x.ph); gl.bindTexture(gl.TEXTURE_2D, x.pic.tex); gl.uniform4f(loc.crop, ...x.crop); gl.uniform2f(loc.at, r.left, r.top); gl.uniform2f(loc.size, x.w, x.h); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }
    for (const x of show) {
      if (!x.cv) { x.cv = el('canvas', { class: 'flow', 'aria-hidden': 'true' }); x.ctx = x.cv.getContext('2d', { alpha: false }); }
      if (x.cv.width !== x.pw || x.cv.height !== x.ph) { x.cv.width = x.pw; x.cv.height = x.ph; }
      x.ctx.drawImage(sheet, x.x, x.y, x.pw, x.ph, 0, 0, x.pw, x.ph); if (!x.cv.isConnected) x.node.prepend(x.cv);
    }
  }
  function frame(now) {
    raf = 0; const took = now - before, dt = Math.min(100, took); before = now;
    drops = drops.filter(d => now - d.t < 2600); const quick = drops.length || Math.abs(finger.vx) + Math.abs(finger.vy) > .3 || boost > .2, rest = now - touched > 45000 && !busy && !quick;
    speed += ((rest ? 0 : busy ? 3.2 : 1) - speed) * Math.min(1, dt / 700); boost *= Math.exp(-dt / 420); t += dt / 1000 * (speed + boost); amp = Math.min(1, amp + dt / 1800);
    const f = Math.exp(-dt / 260); finger.vx *= f; finger.vy *= f; if (Math.abs(finger.vx) + Math.abs(finger.vy) < .05) finger.vx = finger.vy = 0;
    /* Slow movement needs 30 pictures a second, a touch gets every one the screen can show. */
    if (quick && pace < 40 || now - drawn > pace) { drawn = now; draw(); }
    /* Too slow for this device: fewer pixels, then fewer pictures a second, but never so few that it looks blurred. Then the still pictures, which are always sharp. */
    if (took < 1000) { slow += (took - slow) * .06; if (++frames > (slow > 60 ? 15 : 50) && slow > 25) { frames = 0; slow = 16; quality -= .12; if (quality < .8) pace = 45; if (quality < .6) { log('movement: off, this device is too slow for it'); return end(); } } }
    if (rest && speed < .02) { listen(false); return; }
    next();
  }
  const next = () => { if (!raf && !dead && !document.hidden && list.some(x => x.on)) raf = requestAnimationFrame(frame); };
  function go() { if (dead || raf) return; before = performance.now(); frames = 0; slow = 16; listen(true); next(); }
  const wake = () => { touched = performance.now(); go(); };
  /* Light moves over the metal as the device is tilted. Only the change against how it is held counts. */
  const tilt = e => { if (e.gamma == null) return; lean ||= [e.gamma, e.beta]; lean[0] += (e.gamma - lean[0]) * .01; lean[1] += (e.beta - lean[1]) * .01; const c = v => Math.max(-1.6, Math.min(1.6, v)); light[0] += (.6 + c((e.gamma - lean[0]) / 12) - light[0]) * .15; light[1] += (-.8 + c((e.beta - lean[1]) / 12) - light[1]) * .15; };
  let hears = false; const listen = on => { if (on === hears) return; hears = on; (on ? addEventListener : removeEventListener)('deviceorientation', tilt); };
  function drop(x, y, s = 1) { if (dead || CALM.matches) return; drops.push({ x, y, s, t: performance.now() }); if (drops.length > 5) drops.shift(); wake(); }
  addEventListener('pointerdown', e => { wake(); if (e.target.closest?.('.mat')) drop(e.clientX, e.clientY, .8); }, { passive: true });
  addEventListener('pointermove', e => { const c = v => Math.max(-60, Math.min(60, v)); if (e.target.closest?.('.mat')) { finger.vx = c(finger.vx + e.movementX * .5); finger.vy = c(finger.vy + e.movementY * .5); finger.x = e.clientX; finger.y = e.clientY; wake(); } }, { passive: true });
  addEventListener('scroll', wake, { passive: true }); document.addEventListener('visibilitychange', () => { if (!document.hidden) wake(); });
  CALM.addEventListener('change', () => location.reload());
  return {
    get on() { return !!gl && !dead && list.some(x => x.cv); }, get moving() { return !!raf; },
    /* Called after every render: takes over the materials now on the page, and draws them before they are first seen. */
    scan() {
      if (dead || CALM.matches) return; if (!gl) { start(); if (dead) return; }
      const nodes = [...document.querySelectorAll('.face.mat,.card.mat,.battery .mat,#live .skin')]; list = list.filter(x => nodes.includes(x.node) || (seen.unobserve(x.node), sized.unobserve(x.node), false));
      for (const node of nodes) { if (list.some(x => x.node === node)) continue; const c = getComputedStyle(node), url = c.backgroundImage.slice(5, -2), x = { node, on: true, pic: pics[url] || picture(url), pos: c.backgroundPosition.split(' ').map(v => parseFloat(v) / 100) }; fit(x); list.push(x); seen.observe(node); sized.observe(node); }
      wake(); draw();
    },
    drop, stir(by = 7) { if (!dead) { boost = by; wake(); } }, set busy(v) { busy = v; if (v) wake(); },
  };
})();

const glide = (node, frames, o = {}) => CALM.matches ? null : node.animate(frames, { duration: 700, easing: GLIDE, fill: 'backwards', ...o });
/* Numbers turn like a counter, digit by digit, from the old value or a few steps before the new one. The text itself is there all along. */
function roll(node, to, from, wait = 0) {
  node.roll?.cancel(); node.textContent = to; if (CALM.matches || !/\d/.test(to) || to === from) return;
  const value = s => +s.replace(/\D/g, ''), up = from == null || value(to) >= value(from), old = from?.replace(/\D/g, '').split('').reverse(), n = to.replace(/\D/g, '').length; let k = 0, last;
  const parts = [...to].map(c => {
    if (!/\d/.test(c)) return c; const i = k++, d = +c, was = old ? +(old[n - 1 - i] ?? 0) : (d + 6 - Math.min(i, 3)) % 10; if (was === d) return c;
    const run = [was]; while (run.at(-1) !== d) run.push((run.at(-1) + (up ? 1 : 9)) % 10); const s = el('u', { class: 'dg', 'data-run': (up ? run : run.reverse()).join('\n') }, c); s.style.setProperty(up ? '--b' : '--a', 0); s.go = [(up ? 1 : -1) * (1 - 1 / run.length) * 100, i]; return s;
  });
  node.replaceChildren(...parts); node.classList.add('rolling');
  for (const s of parts) if (s.go) last = glide(s, [{ transform: `translateY(${s.go[0]}%)` }, { transform: 'none' }], { duration: 900, delay: wait + s.go[1] * 70, pseudoElement: '::after' });
  const done = () => { node.classList.remove('rolling'); node.textContent = to; }; if (!last) return done();
  node.roll = last; last.onfinish = () => { if (node.roll === last) done(); };
}
/* The sentence arrives word by word. Afterwards it is plain text again. */
function arrive(h) {
  if (CALM.matches || h.contains(document.activeElement)) return; h.normalize(); const plain = [...h.childNodes]; let i = 0, last;
  h.replaceChildren(...plain.flatMap(n => n.nodeType === 3 ? n.data.split(/( +)/).filter(Boolean).map(w => w.trim() ? el('span', { class: 'w' }, w) : w) : n));
  for (const w of h.children) last = glide(w, [{ transform: 'translateY(.55em)', opacity: 0 }, { transform: 'none', opacity: 1 }], { duration: 650, delay: 40 + 30 * i++ });
  if (last) last.onfinish = () => { if (h.isConnected && !h.contains(document.activeElement)) h.replaceChildren(...plain); };
}
/* A marker slides from where it was to where it is now. */
const slide = (node, dx, dy = 0) => (dx || dy) && glide(node, [{ transform: `translate(${dx}px,${dy}px)` }, { transform: 'none' }], { duration: 600, easing: SPRING });
