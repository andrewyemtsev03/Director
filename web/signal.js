// The live signal on each card. Its shape is the person's real work: every spike is a moment they took steps,
// the right end is now, and each new step sends a charge down the line.
const on = new Set(); let frame = 0, last = 0;
const calm = matchMedia('(prefers-reduced-motion: reduce)');
const N = 32;

function tick(now) {
  frame = on.size && !document.hidden ? requestAnimationFrame(tick) : 0;
  if (now - last < 30) return; const dt = Math.min(.1, (now - last) / 1000); last = now;
  for (const s of on) if (s.live || s.settle > 0) paint(s, dt);
}
const wake = () => { if (!frame && on.size && !document.hidden && !calm.matches) { last = performance.now(); frame = requestAnimationFrame(tick); } };
document.addEventListener('visibilitychange', wake);

export function attach(canvas) {
  const s = { canvas, g: canvas.getContext('2d'), now: Array(N).fill(0), to: Array(N).fill(0), t: Math.random() * 40, live: false, settle: 1, shots: [], heat: 0, seed: Math.random() * 9 };
  const fit = () => { const r = canvas.getBoundingClientRect(), d = Math.min(2, devicePixelRatio || 1); if (!r.width) return; canvas.width = s.w = Math.round(r.width * d); canvas.height = s.h = Math.round(r.height * d); s.d = d; paint(s, 0); };
  const ro = new ResizeObserver(fit); ro.observe(canvas); on.add(s); wake();
  return {
    set(pulse, live, step) {
      const top = Math.max(3, ...pulse); s.to = pulse.map((n) => n ? .3 + .7 * Math.sqrt(n / top) : 0);
      if (s.live && step !== s.step && s.shots.length < 5) { s.shots.push(0); s.heat = 1; } s.step = step; s.live = live; s.settle = 1.5;
      s.color = getComputedStyle(canvas).color.match(/[\d.]+/g).slice(0, 3).map(Number); if (/^color\(/.test(getComputedStyle(canvas).color)) s.color = s.color.map((x) => x * 255);
      if (calm.matches || !s.drawn) { if (calm.matches) s.now = [...s.to]; paint(s, 0); s.drawn = true; } wake();
    },
    off() { ro.disconnect(); on.delete(s); },
  };
}

const mix = (c, k, a) => `rgba(${c.map((x) => Math.round(x + (255 - x) * k)).join()},${a})`;
// Repeatable noise, so the line has a character of its own instead of a plain wave.
const rough = (i, s) => { const x = Math.sin(i * 127.1 + s * 311.7) * 43758.5453; return (x - Math.floor(x)) * 2 - 1; };

function paint(s, dt) {
  const { g, w, h, d } = s; if (!w || !s.color) return; const c = s.color, mid = h / 2, pad = 7 * d, len = w - pad * 2;
  s.t += dt; s.settle -= dt; s.heat = Math.max(0, s.heat - dt * 1.6);
  for (let i = 0; i < N; i++) s.now[i] += (s.to[i] - s.now[i]) * Math.min(1, dt * 5);
  s.shots = s.shots.map((x) => x + dt * 1.15).filter((x) => x < 1.15);
  g.clearRect(0, 0, w, h); g.lineJoin = 'bevel'; g.lineCap = 'round'; g.globalCompositeOperation = 'lighter';

  // Height at x: the work done then, lifted where a charge is passing.
  const at = (u) => { const p = u * (N - 1), i = Math.floor(p), f = p - i, a = s.now[i] || 0, b = s.now[Math.min(N - 1, i + 1)] || 0; let y = a + (b - a) * f; for (const q of s.shots) y += .55 * Math.exp(-(((u - (1 - q)) / .035) ** 2)); return Math.min(1, y); };
  const step = 3.1 * d, n = Math.floor(len / step), beat = Math.floor(s.t * 11), blend = s.t * 11 - beat;
  const line = (k, gain, skip) => {
    g.beginPath();
    for (let i = 0; i <= n; i++) {
      const u = i / n, e = at(u), r = rough(i * skip + k * 57, s.seed + (s.live ? beat % 997 : 3)), r2 = rough(i * skip + k * 57, s.seed + (s.live ? (beat + 1) % 997 : 3));
      const v = r + (r2 - r) * (s.live ? blend : 0), side = i % 2 ? 1 : -1; // teeth, not hills
      const y = mid + side * e * gain * (h / 2 - 2 * d) * (.22 + .78 * Math.abs(v) ** .8) + v * .5 * d;
      i ? g.lineTo(pad + u * len, y) : g.moveTo(pad, y);
    }
  };
  const dim = s.live ? 1 : .6;
  // the wire itself, fading into the past
  const f = g.createLinearGradient(pad, 0, w - pad, 0); f.addColorStop(0, mix(c, 0, .12 * dim)); f.addColorStop(1, mix(c, .2, .75 * dim));
  g.strokeStyle = f; g.lineWidth = d; g.beginPath(); g.moveTo(pad, mid); g.lineTo(w - pad, mid); g.stroke();
  const past = (k, a) => { const q = g.createLinearGradient(pad, 0, w - pad, 0); q.addColorStop(0, mix(c, k, a * .45 * dim)); q.addColorStop(.55, mix(c, k, a * dim)); q.addColorStop(1, mix(c, k, a * dim)); return q; };
  line(0, 1, 1); g.strokeStyle = past(0, .2); g.lineWidth = 7 * d; g.stroke(); g.strokeStyle = past(.08, .3); g.lineWidth = 2.6 * d; g.stroke();
  g.strokeStyle = past(.35, .95); g.lineWidth = 1.05 * d; g.stroke();
  line(1, .5, 3); g.strokeStyle = past(.8, .5); g.lineWidth = .8 * d; g.stroke();

  // charges
  const spot = (x, y, r, a) => { const q = g.createRadialGradient(x, y, 0, x, y, r); q.addColorStop(0, mix(c, .9, a)); q.addColorStop(.25, mix(c, .35, a * .55)); q.addColorStop(1, mix(c, 0, 0)); g.fillStyle = q; g.fillRect(x - r, y - r, r * 2, r * 2); };
  for (const q of s.shots) { const x = pad + (1 - q) * len; if (x > 0) { const tail = g.createLinearGradient(x, 0, x + 34 * d, 0); tail.addColorStop(0, mix(c, .85, .95)); tail.addColorStop(1, mix(c, .2, 0)); g.strokeStyle = tail; g.lineWidth = 1.8 * d; g.beginPath(); g.moveTo(x, mid); g.lineTo(Math.min(w - pad, x + 34 * d), mid); g.stroke(); spot(x, mid, 15 * d, 1); } }
  // now
  if (s.live) { const b = .55 + .25 * Math.sin(s.t * 5) + s.heat * .5; spot(w - pad, mid, (9 + 8 * s.heat) * d, Math.min(1, b)); g.fillStyle = mix(c, .85, 1); g.fillRect(w - pad - d, mid - (3 + 5 * s.heat) * d, 2 * d, (6 + 10 * s.heat) * d); }
  g.globalCompositeOperation = 'source-over';
}
