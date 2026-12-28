import * as T from './vendor/three.module.min.js';
import { COLS, ROWS, THRONE } from './keep.js';

const step = 2.9, width = step * COLS, depth = step * ROWS;
const stone = 0x444355, trim = 0x747081, iron = 0x292435, brass = 0xbe8946, oak = 0x783d2c;
const inks = [0x9162d9, 0xc65643, 0x36998e, 0x4d7bb8, 0x9b3866, 0xcc883e, 0x578f58, 0x987bd8];
const pos = (i) => [(i % COLS - (COLS - 1) / 2) * step, (Math.floor(i / COLS) - (ROWS - 1) / 2) * step];
const PI = Math.PI;

function paint(w, h, draw) {
  const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
  draw(cv.getContext('2d'), w, h);
  const tex = new T.CanvasTexture(cv);
  tex.colorSpace = T.SRGBColorSpace;
  return tex;
}

function glass(c, w, h) {
  c.fillStyle = '#14233f'; c.fillRect(0, 0, w, h);
  const g = c.createLinearGradient(0, 0, 0, h);
  for (const [x, col] of [[0, '#383462'], [.35, '#78ceff'], [.67, '#446ace'], [1, '#18164a']]) g.addColorStop(x, col);
  c.fillStyle = g; c.fillRect(0, 0, w, h);
  c.strokeStyle = '#21243c'; c.lineWidth = 4;
  for (let i = -512; i <= 512; i += 64) {
    c.beginPath(); c.moveTo(i, 0); c.lineTo(i + 256, h); c.moveTo(i, 0); c.lineTo(i - 256, h); c.stroke();
  }
  c.lineWidth = 10;
  for (const x of [0, 66, 128, 190, 256]) { c.beginPath(); c.moveTo(x, h); c.lineTo(x, 192); c.lineTo(128, 120); c.stroke(); }
  c.fillStyle = '#1d2040'; c.beginPath(); c.arc(128, 160, 68, 0, PI * 2); c.fill();
  c.strokeStyle = '#ddbb74'; c.lineWidth = 5; c.stroke();
  c.fillStyle = '#e8fcff'; c.beginPath(); c.arc(124, 160, 47, 0, PI * 2); c.fill();
  c.fillStyle = '#1d2040'; c.beginPath(); c.arc(140, 144, 42, 0, PI * 2); c.fill();
  c.fillStyle = '#f7c874'; c.fillRect(138, 143, 5, 26); c.fillRect(128, 153, 25, 5);
}

function carpet(c, w, h) {
  c.fillStyle = '#741d36'; c.fillRect(0, 0, w, h);
  c.strokeStyle = '#d49c55';
  for (const d of [8, 21, 58, 64]) { c.lineWidth = d === 21 ? 9 : 3; c.strokeRect(d, d, w - d * 2, h - d * 2); }
  c.translate(w / 2, h / 2);
  for (let n = 0; n < 4; n++) {
    for (let x = -216; x <= 216; x += 36) {
      c.save(); c.translate(x, 215); c.rotate(PI / 4); c.strokeRect(-7, -7, 14, 14); c.restore();
    }
    c.rotate(PI / 2);
  }
  for (const r of [100, 110, 160, 168]) { c.beginPath(); c.arc(0, 0, r, 0, PI * 2); c.stroke(); }
  c.lineWidth = 6;
  for (let j = 0; j < 2; j++) { c.strokeRect(-96, -96, 192, 192); c.rotate(PI / 4); }
  c.beginPath();
  for (let j = 0; j < 16; j++) { const r = j % 2 ? 29 : 90; c.lineTo(Math.cos(j * PI / 8) * r, Math.sin(j * PI / 8) * r); }
  c.fillStyle = '#e1b364'; c.fill();
}

export function createKeep(canvas, onPick, onLabel) {
  const renderer = new T.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: 'low-power' });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 1.6));
  const scene = new T.Scene(), camera = new T.OrthographicCamera(-1, 1, 1, -1, .1, 100);
  const stage = new T.Group(); scene.add(stage);
  const geo = {
    box: new T.BoxGeometry(), round: new T.CylinderGeometry(.5, .5, 1, 12),
    point: new T.ConeGeometry(.5, 1, 8), bowl: new T.CylinderGeometry(.5, .3, 1, 10),
    gem: new T.OctahedronGeometry(.5), sphere: new T.SphereGeometry(.5, 12, 9),
    ring: new T.TorusGeometry(.465, .035, 6, 32), sheet: new T.PlaneGeometry()
  };
  const materials = new Map(), textures = new Set();
  function material(color, lit = true) {
    if (color.isMaterial) return color;
    const key = color + '/' + lit;
    if (!materials.has(key)) materials.set(key, lit ? new T.MeshStandardMaterial({ color, roughness: .86 }) : new T.MeshBasicMaterial({ color }));
    return materials.get(key);
  }
  function map(name, w, h, draw, options = {}) {
    const tex = paint(w, h, draw); textures.add(tex);
    const m = new T.MeshBasicMaterial({ map: tex, ...options }); materials.set(name, m); return m;
  }
  const glassMat = map('glass', 256, 512, glass);
  const rug = map('rug', 512, 512, carpet, { color: 0xaa97a3 });
  const shade = map('contact', 64, 64, (c) => {
    const g = c.createRadialGradient(32, 32, 0, 32, 32, 32);
    g.addColorStop(0, '#070310ee'); g.addColorStop(.5, '#07031099'); g.addColorStop(1, '#07031000');
    c.fillStyle = g; c.fillRect(0, 0, 64, 64);
  }, { transparent: true, depthWrite: false });
  const glow = map('glow', 64, 64, (c) => {
    const g = c.createRadialGradient(32, 32, 0, 32, 32, 32);
    g.addColorStop(0, '#fff9c9'); g.addColorStop(.24, '#ffaf4799'); g.addColorStop(1, '#f36a0000');
    c.fillStyle = g; c.fillRect(0, 0, 64, 64);
  }, { transparent: true, depthWrite: false, blending: T.AdditiveBlending });
  const group = (root, x = 0, y = 0, z = 0) => {
    const g = new T.Group(); root.add(g); g.position.set(x, y, z); return g;
  };
  function shape(root, type, color, x, y, z, w, h, d = 1) {
    const m = new T.Mesh(geo[type], material(color)); m.scale.set(w, h, d); m.position.set(x, y, z); root.add(m); return m;
  }
  const box = (r, ...args) => shape(r, 'box', ...args);
  const round = (r, col, x, y, z, d, h) => shape(r, 'round', col, x, y, z, d, h, d);
  const shine = (col) => material(col, false);
  const flat = (r, col, x, y, z, w, h) => { const m = shape(r, 'sheet', col, x, y, z, w, h); m.rotation.x = -PI / 2; return m; };
  const shadow = (r, x, z, w, h) => flat(r, shade, x, .035, z, w, h);
  const white = new T.MeshStandardMaterial({ roughness: .84 }); materials.set('stone', white);
  // Batch static masonry and furniture by geometry. The animated parts stay separate.
  function batch(root) {
    const sets = new Map(), inverse = new T.Matrix4();
    root.updateWorldMatrix(true, true); inverse.copy(root.matrixWorld).invert();
    root.traverse((m) => {
      if (!m.isMesh) return;
      const mat = m.material.isMeshStandardMaterial ? white : m.material;
      const key = m.geometry.uuid + mat.uuid;
      if (!sets.has(key)) sets.set(key, { geo: m.geometry, mat, parts: [] });
      sets.get(key).parts.push(m);
    });
    root.clear();
    for (const { geo, mat, parts } of sets.values()) {
      const b = new T.InstancedMesh(geo, mat, parts.length);
      parts.forEach((m, i) => {
        b.setMatrixAt(i, new T.Matrix4().multiplyMatrices(inverse, m.matrixWorld));
        if (mat === white) b.setColorAt(i, m.material.color);
      });
      root.add(b);
    }
  }
  const light = new T.DirectionalLight(0xffdda7, 2.05); light.position.set(6, 12, 7);
  const moon = new T.DirectionalLight(0x8abaff, 2.4); moon.position.set(-5, 7, -9);
  scene.add(light, moon, new T.HemisphereLight(0xe2dcff, 0x70466a, 1.38));
  const flares = [];
  const screenLight = glow.clone();
  screenLight.color.setRGB(.11, .66, 1.45);
  screenLight.opacity = .6;
  materials.set('screen-light', screenLight);
  function fire(root, x, y, z, power) {
    const holder = group(root, x, y, z);
    round(holder, iron, 0, .12, 0, .68, .24);
    round(holder, brass, 0, .29, 0, .45, .1);
    round(holder, iron, 0, .59, 0, .23, .6);
    shape(holder, 'bowl', brass, 0, .93, 0, .68, .34, .68);
    round(holder, iron, 0, 1.1, 0, .75, .09);
    round(holder, shine(0xff8734), 0, 1.16, 0, .52, .08);
    shadow(holder, 0, 0, 1.8, 1.6);
    const flame = group(scene, x, y + 1.16, z);
    for (let i = -1; i <= 1; i++) {
      const h = i ? .39 : .68;
      shape(flame, 'gem', shine(i ? 0xff8427 : 0xffeb72), i * .15, h * .49, 0, .24, h, .29).rotation.z = i * -.22;
    }
    const halo = shape(flame, 'sheet', glow, 0, .25, 0, 2.2, 2.2);
    const lamp = new T.PointLight(0xff7828, power, 5.3, 1.8);
    lamp.position.set(x, y + 1.72, z); scene.add(lamp);
    flares.push({ flame, halo, lamp, power });
  }
  // Tall pointed lancets with leaded glass and stone voussoirs.
  const arch = new T.Shape();
  arch.moveTo(-.86, 0); arch.lineTo(.86, 0); arch.lineTo(.86, 1.92);
  arch.quadraticCurveTo(.84, 2.55, 0, 3.13); arch.quadraticCurveTo(-.84, 2.55, -.86, 1.92); arch.closePath();
  geo.arch = new T.ShapeGeometry(arch);
  const attr = geo.arch.attributes;
  for (let i = 0; i < attr.position.count; i++) attr.uv.setXY(i, attr.position.getX(i) / 1.72 + .5, attr.position.getY(i) / 3.13);
  function lancet(root) {
    shape(root, 'arch', iron, 0, .8, .24, 1.21, 1.13);
    shape(root, 'arch', glassMat, 0, .9, .27, 1, 1);
    for (const s of [-1, 1]) {
      box(root, trim, s * .93, 1.86, .34, .16, 2, .18);
      for (let j = 0; j < 5; j++) {
        const t = j / 5, next = t + .2;
        const u = (k) => .93 * (1 - k * k), v = (k) => 2.84 + 1.36 * k;
        const dx = u(next) - u(t), dy = v(next) - v(t);
        const m = box(root, j % 2 ? stone : trim, s * (u(t) + dx / 2), v(t) + dy / 2, .34, .18, Math.hypot(dx, dy), .19);
        m.rotation.z = -s * Math.atan2(dx, dy);
      }
    }
    box(root, trim, 0, .81, .38, 2.26, .18, .45);
  }
  function banner(r) {
    const velvet = 0x881939;
    box(r, brass, 0, 3.99, .43, 2.12, .08, .09);
    box(r, velvet, 0, 2.62, .42, 1.45, 2.72, .06);
    box(r, velvet, 0, 1.27, .42, 1.02, 1.02, .065).rotation.z = PI / 4;
    for (const s of [-1, 1]) box(r, brass, s * .63, 2.64, .47, .042, 2.63, .03);
    for (const [w, h, ang] of [[.84,.84,PI / 4],[.09,1.65,0],[1.1,.08,0]]) box(r, brass, 0, 2.65, .5, w, h, .03).rotation.z = ang;
    box(r, velvet, 0, 2.65, .53, .62, .62, .03).rotation.z = PI / 4;
    shape(r,'gem',shine(0xffcc61),0,2.65,.58,.35,.72,.14);
  }
  let seed = 183;
  function random() { seed = seed * 16807 % 2147483647; return seed / 2147483647; }
  const masonry = () => [0x444153, 0x393847, 0x474352, 0x504e5b, 0x423d50][Math.floor(random() * 5)];
  function wall(r, count) {
    const len = count * step;
    box(r, iron, 0, 2.18, -.11, len, 4.45, .46);
    for (let j = 0; j < 9; j++) for (let i = 0; i < count * 3; i++) {
      const x = -len / 2 + (i + .5 + j % 2 * .36) * step / 3;
      box(r, masonry(), x, .254 + j * .493, .118, step / 3 - .025, .469, .17 + .04 * random());
    }
    for (let k = 0; k < count; k++) {
      const panel = group(r, (k + .5) * step - len / 2);
      if (k % 2) banner(panel); else lancet(panel);
      box(panel, stone, 0, 4.52, -.03, step - .025, .21, .74);
      box(panel, trim, 0, 4.65, -.03, step - .035, .075, .78);
      box(panel, iron, 0, .29, .27, step, .58, .32);
      box(panel, brass, 0, .6, .27, step, .05, .38);
    }
    for (let k = 0; k <= count; k++) {
      const p = group(r, k * step - len / 2, 0, .2);
      box(p, stone, 0, 2.18, 0, .46, 4.46, .58);
      for (const y of [.22, .65, 3.8, 4.22, 4.67]) {
        const size = y === 4.67 || y === .22 ? .78 : .64;
        box(p, y === 3.8 ? brass : trim, 0, y, 0, size, y === .22 ? .44 : .14, size);
      }
      box(p, iron, 0, 4.94, 0, .57, .49, .57);
      shape(p, 'point', stone, 0, 5.57, 0, .75, .9, .75);
      shape(p, 'gem', brass, 0, 6.02, 0, .18, .36, .18);
    }
  }
  box(stage, 0x201b2a, 0, -.5, 0, width + 1, .78, depth + 1);
  box(stage, brass, 0, -.68, 0, width + 1.04, .06, depth + 1.04);
  for (let x = 0; x < COLS * 3; x++) for (let z = 0; z < ROWS * 3; z++) {
    box(stage, masonry(), (x + .5) * step / 3 - width / 2, -.09, (z + .5) * step / 3 - depth / 2, step / 3 - .018, .18, step / 3 - .018);
  }
  for (const s of [-1, 1]) {
    box(stage, trim, 0, -.14, s * (depth / 2 + .24), width + 1, .29, .48);
    box(stage, trim, s * (width / 2 + .24), -.14, 0, .48, .29, depth);
    box(stage, brass, 0, .013, s * (depth / 2 + .07), width + .12, .02, .065);
    box(stage, brass, s * (width / 2 + .07), .013, 0, .065, .02, depth);
  }
  for (const i of [0, 1, 2]) box(stage, stone, .13, -.13 - i * .23, depth / 2 + .72 + i * .46, 3.45 + i * .35, .25, .49);
  flat(stage, rug, 0, .021, .38, 4.88, 4.88);
  wall(group(stage, 0, 0, -depth / 2 - .28), COLS);
  const left = group(stage, -width / 2 - .28, 0, 0); left.rotation.y = PI / 2; wall(left, ROWS);
  for (const s of [-1, 1]) { fire(stage, s * 2.65, .03, depth / 2 + .12, 7); fire(stage, s * step, 0, -depth / 2 + .27, 9); }
  fire(stage, -width / 2 + .32, 0, 1.44, 9);
  batch(stage);
  // Rising cinders share one draw call for all five braziers.
  const sparks = new T.BufferGeometry();
  const ash = new T.BufferAttribute(new Float32Array(flares.length * 12 * 3), 3);
  sparks.setAttribute('position', ash);
  const embers = new T.PointsMaterial({ color: 0xffbc55, size: 1.7, transparent: true, opacity: .8 });
  materials.set('embers', embers);
  const fireflies = new T.Points(sparks, embers);
  fireflies.frustumCulled = false;
  scene.add(fireflies);
  const books = [0x972c39, 0x225458, 0xbe7530, 0x2e3f75, 0x673867, 0x9c5d2c];
  function archive(r) {
    shadow(r, 0, 0, 3.1, 2.4);
    box(r, 0x241622, 0, 1.01, -.25, 2.08, 2.02, .13);
    for (const x of [-1.03, 1.03]) box(r, oak, x, 1.05, 0, .13, 2.1, .69);
    for (let k = 0; k <= 3; k++) {
      box(r, oak, 0, .13 + k * .64, 0, 2.25, .12, .74);
      box(r, brass, 0, .15 + k * .64, .38, 2.22, .033, .03);
      if (k === 3) continue;
      for (let b = 0; b < 10; b++) {
        const h = .32 + random() * .17, x = -.85 + b * .19, y = .19 + k * .64;
        box(r, books[Math.floor(random() * books.length)], x, y + h / 2, .06, .17, h, .48);
        box(r, brass, x, y + .1, .31, .16, .033, .02);
      }
    }
    for (const x of [-1, 1]) shape(r, 'gem', brass, x, 2.2, 0, .23, .39, .23);
  }
  function relic(r) {
    shadow(r, 0, 0, 2.65, 2.58);
    for (const [d,h,y,col] of [[1.65,.23,.12,iron],[1.45,.1,.28,brass],[1.15,.52,.6,stone],[1.38,.12,.89,brass],[1.45,.11,1,iron]]) round(r,col,0,y,0,d,h);
    for (const a of [-.7, .7]) shape(r, 'ring', brass, 0, 1.86, 0, 1.65, 1.65, 1.65).rotation.y = a;
    shape(r, 'sphere', shine(0x64efd6), 0, 1.86, 0, .82, .82, .82);
    const band = shape(r, 'ring', shine(0xffdd8d), 0, 1.87, 0, 1.21, 1.21, 1.21);
    band.rotation.x = 1.22;
  }
  function desk(r, chief, occupied, mode) {
    shadow(r, 0, 0, 3.45, 2.9);
    shadow(r, 0, .83, 1.9, 1.45);
    for (const x of [-.95,.95]) {
      box(r, oak, x, .49, -.36, .28, .98, .89);
      for (const y of [.12,.88]) box(r, brass, x, y, -.36, .31, .09, .92);
    }
    box(r, iron, 0, .92, -.36, 2.44, .12, 1.19);
    box(r, oak, 0, 1.03, -.36, 2.48, .13, 1.23);
    box(r, brass, 0, 1.03, .26, 2.37, .035, .025);
    // A thick bronze bezel, inset glass, scrolling lines, keyboard and a candle.
    box(r, iron, 0, 1.16, -.62, .59, .16, .32);
    box(r, brass, 0, 1.69, -.64, 1.54, .98, .21);
    box(r, 0x161728, 0, 1.69, -.62, 1.48, .93, .24);
    const active = mode === 'active';
    const phosphor = mode === 'blocked' ? 0xff6f69 : mode === 'review' ? 0xffcf61 : chief ? 0xfdb764 : 0x67fff4;
    box(r, shine(occupied ? (chief ? 0x412333 : 0x083844) : 0x141724), 0, 1.69, -.492, 1.34, .78, .025);
    if (occupied) {
      if (active && !chief) {
        shape(r, 'sheet', screenLight, 0, 1.68, -.44, 2.45, 1.64);
        flat(r, screenLight, 0, 1.105, -.05, 2.1, 1.7);
      }
      box(r, shine(phosphor), 0, 1.99, -.47, 1.26, .04, .022);
      for (let j = 0; j < 5; j++) {
        const w = [.67, .43, .56, .29, .47][j];
        box(r, shine(j % 2 ? 0x7eacb7 : phosphor), -.58 + w / 2, 1.87 - j * .11, -.47, w, .034, .022);
      }
      for (let j = 0; j < 4; j++) box(r, shine(phosphor), .25 + .096*j, 1.44 + j * .034, -.47, .066, .09 + j * .068, .025);
    }
    box(r, iron, 0, 1.13, .045, 1.08, .073, .32);
    for (let j = -4; j < 5; j++) for (const z of [-.04,.06,.16]) box(r, active ? shine(0x5fb8c9) : trim, j * .108, 1.175, z, .082, .025, .067);
    for (let j = 0; j < 3; j++) box(r, books[(j + 1) * 2 % books.length], -.95, 1.15 + .1*j, -.17, .39, .085, .52).rotation.y = j * .14;
    round(r, brass, .99, 1.16, -.29, .31, .14);
    round(r, 0xf1d8ab, .99, 1.37, -.29, .13, .35);
    shape(r, 'gem', shine(0xffde76), .99, 1.64, -.29, .12, .21, .12);
    const seat = chief ? 0x8d253b : 0x49283b;
    for (const x of [-.36,.36]) {
      for (const z of [.52,1.06]) box(r, iron, x, .31, z, .085, .62, .085);
      box(r, brass, x, 1.03, 1.12, .08, chief ? 1.64 : .94, .095);
    }
    box(r, seat, 0, .61, .82, .88, .18, .74);
    box(r, seat, 0, .98, 1.15, .84, .72, .13);
    box(r, brass, 0, 1.35, 1.15, .88, .055, .17);
  }
  function mage(root, color, chief) {
    const coat = chief ? 0x982337 : inks[color % inks.length];
    const actor = group(root, 0, 0, 0);
    const body = group(actor, 0, .69, .76);
    shape(body, 'bowl', coat, 0, .33, 0, .91, .78, .66).rotation.x = PI;
    round(body, brass, 0, .62, 0, .64, .095);
    const head = group(body, 0, 1.03, -.035);
    shape(head, 'sphere', coat, 0, 0, 0, .84, .92, .79);
    shape(head, 'sphere', 0x1b1327, 0, -.035, -.22, .67, .67, .5);
    for (const x of [-.13,.13]) shape(head, 'sphere', shine(0xffc679), x, .03, -.46, .085, .12, .065);
    shape(head, 'point', coat, 0, .4, .075, .58, .62, .6).rotation.x = .36;
    if (chief) {
      round(head, brass, 0, .27, .02, .83, .16);
      for (let k = 0; k < 8; k++) shape(head, 'point', brass, .34 * Math.sin(k*PI/4), .46, .02+.34*Math.cos(k*PI/4), .2, .42, .2);
    } else shape(head, 'gem', brass, 0, .14, .37, .19, .26, .11);
    const arms = [-1,1].map((s) => {
      const arm = group(body, s * .38, .48, -.02);
      shape(arm, 'sphere', coat, 0, -.013, -.19, .3, .3, .5);
      shape(arm, 'sphere', brass, 0, 0, -.39, .26, .26, .16);
      shape(arm, 'sphere', 0xd9a381, 0, 0, -.52, .19, .17, .23);
      return arm;
    });
    return { body, head, arms };
  }

  // The crest grows over the entrance after the first crew level-up.
  const crest = group(scene, 0, .04, depth / 2 + .08);
  for (const x of [-1.85, 1.85]) {
    round(crest, iron, x, .18, 0, .67, .36);
    round(crest, brass, x, .37, 0, .72, .08);
    shape(crest, 'gem', shine(0x9cdcff), x, .95, 0, .39, .96, .39);
    shape(crest, 'ring', brass, x, .95, 0, .79, 1.31, .79).rotation.y = .4;
  }
  batch(crest);
  const spots = [];
  const tiles = new T.Group(); scene.add(tiles);
  for (let i = 0; i < COLS * ROWS; i++) {
    const [x, z] = pos(i);
    const root = group(scene, x, 0, z);
    const highlight = flat(tiles, shine(0xe8be65), x, .05, z, step - .13, step - .13);
    highlight.material = new T.MeshBasicMaterial({ transparent: true, opacity: .24, depthWrite: false });
    materials.set('tile' + i, highlight.material);
    const square = new T.LineLoop(new T.BufferGeometry().setFromPoints([[-1,-1], [1,-1], [1,1], [-1,1]].map(([a,b]) => new T.Vector3(x + a*1.37,.06,z + b*1.37))), new T.LineBasicMaterial());
    tiles.add(square);
    spots.push({ root, x, z, highlight, square });
  }
  let board, focus, building, hover = -1, dirty = true;
  function disposeInstances(root) {
    root.traverse((m) => { if (m.isInstancedMesh) m.dispose(); });
  }
  function sync(cells, selected, placing, level) {
    crest.visible = level >= 2;
    board = cells; focus = selected; building = placing;
    for (const [i, slot] of spots.entries()) {
      const c = cells[i];
      const hash = c && [c.kind, c.angle, c.who?.id, c.mode].join('/');
      if (hash === slot.hash) continue;
      disposeInstances(slot.root); slot.root.clear(); slot.hash = hash; slot.actor = slot.cursor = null;
      if (!c) continue;
      slot.root.rotation.y = c.angle * PI / 2;
      const still = group(slot.root);
      if (c.kind === 'archive') archive(still);
      else if (c.kind === 'orb') relic(still);
      else {
        const chief = i === THRONE;
        desk(still, chief, !!c.who, c.mode);
        if (c.who) slot.actor = mage(slot.root, c.who.color, chief);
        if (c.mode === 'active') slot.cursor = box(slot.root, shine(0xfff9c4), 0, 1.33, -.457, .072, .04, .02);
      }
      batch(still);
    }
    mark(); dirty = true;
  }
  function mark() {
    if (!board) return;
    for (const [i, s] of spots.entries()) {
      const valid = building && !board[i], hot = hover === i, chosen = focus === i;
      s.highlight.visible = s.square.visible = !!(valid || chosen || hot);
      const tint = chosen ? 0xffd679 : valid ? 0x73f2c3 : building ? 0xf65d4d : 0xf4deb2;
      s.highlight.material.color.setHex(tint); s.square.material.color.setHex(tint);
      s.highlight.material.opacity = hot ? .42 : chosen ? .25 : .097;
    }
    canvas.style.cursor = board[hover] || building && hover >= 0 ? 'pointer' : 'grab';
    dirty = true;
  }
  const pan = new T.Vector2();
  const ray = new T.Raycaster(), floor = new T.Plane(new T.Vector3(0,1,0), 0);
  const point = new T.Vector3(), pointer = new T.Vector2();
  let w = 0, h = 0, drag = null, frame, last = 0, zoom = 1;
  const reduce = matchMedia('(prefers-reduced-motion: reduce)');
  function project() {
    if (!w || !h) return;
    const half = Math.max(9.38, 10.95 * h / w) / zoom;
    camera.left = -half * w / h; camera.right = -camera.left; camera.top = half; camera.bottom = -half;
    camera.position.set(13, 24, 20);
    camera.lookAt(0, 0, 0);
    camera.position.y += 2.04;
    camera.translateX(pan.x); camera.translateY(pan.y);
    camera.updateProjectionMatrix(); camera.updateMatrixWorld();
    for (const [i, s] of spots.entries()) {
      point.set(s.x, 2.68, s.z).project(camera);
      onLabel(i, (point.x+1) * w/2, (1-point.y) * h/2);
    }
    dirty = true;
  }
  const resize = new ResizeObserver(() => {
    w = canvas.clientWidth; h = canvas.clientHeight;
    if (w && h) { renderer.setSize(w, h, false); project(); }
  });
  resize.observe(canvas);
  function select(e) {
    const rect = canvas.getBoundingClientRect();
    pointer.set(2 * (e.clientX-rect.left)/w - 1, 1 - 2 * (e.clientY-rect.top)/h);
    ray.setFromCamera(pointer, camera);
    // Pick raised objects by their visible surface, empty tiles by their floor.
    if (!building) {
      const hit = ray.intersectObjects(spots.map((s) => s.root), true)[0];
      if (hit) {
        let p = hit.object; while (p.parent !== scene) p = p.parent;
        return spots.findIndex((s) => s.root === p);
      }
    }
    if (!ray.ray.intersectPlane(floor, point)) return -1;
    const a = Math.floor((point.x + width/2) / step), b = Math.floor((point.z + depth/2) / step);
    return a >= 0 && a < COLS && b >= 0 && b < ROWS ? a + COLS*b : -1;
  }
  function magnify(factor) {
    if (!factor) { zoom = 1; pan.set(0,0); }
    else zoom = T.MathUtils.clamp(zoom*factor, .7, 2.7);
    project();
  }
  const events = new AbortController();
  const listen = (name, fn) => canvas.addEventListener(name, fn, { signal: events.signal, passive: false });
  listen('wheel', (e) => { e.preventDefault(); magnify(e.deltaY < 0 ? 1.1 : 1/1.1); });
  listen('keydown', (e) => {
    const i = hover < 0 ? 7 : hover;
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault(); onPick(i); return;
    }
    const offset = { ArrowRight: i % COLS < COLS-1 ? 1 : 0, ArrowLeft: i % COLS ? -1 : 0, ArrowUp: -COLS, ArrowDown: COLS }[e.key];
    if (offset === undefined) return;
    e.preventDefault(); hover = T.MathUtils.clamp(i + offset, 0, COLS * ROWS - 1);
    mark();
  });
  listen('pointerdown', (e) => {
    if (!e.isPrimary || e.button !== 0) return;
    canvas.setPointerCapture(e.pointerId);
    drag = { x: e.clientX, y: e.clientY, start: pan.clone(), moved: false };
  });
  listen('pointermove', (e) => {
    if (drag && e.isPrimary) {
      const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
      if (Math.hypot(dx,dy) > 5) drag.moved = true;
      if (drag.moved) {
        const u = camera.top * 2/h;
        pan.set(T.MathUtils.clamp(drag.start.x-dx*u,-8,8), T.MathUtils.clamp(drag.start.y+dy*u,-6,6));
        project();
      }
    } else { const i = select(e); if (i !== hover) { hover = i; mark(); } }
  });
  listen('pointerleave', () => { hover = -1; mark(); });
  listen('pointercancel', () => { drag = null; });
  listen('pointerup', (e) => {
    if (e.isPrimary && drag && !drag.moved) onPick(select(e));
    drag = null;
  });
  function render(t) {
    frame = requestAnimationFrame(render);
    if (!w || !h || document.hidden || !board || !dirty && (reduce.matches || t-last < 40)) return;
    dirty = false; last = t;
    const sec = reduce.matches ? 0 : t / 1000;
    for (const [j, f] of flares.entries()) {
      const flicker = 1 + .1 * Math.sin(sec*10+j*7) + .08 * Math.sin(sec*17+j*4);
      f.flame.scale.y = flicker; f.lamp.intensity = f.power*flicker;
      f.halo.quaternion.copy(camera.quaternion);
      for (let k = 0; k < 12; k++) {
        const n = j * 12 + k, t = (sec * (.35 + k%4 * .054) + n*.387) % 1;
        ash.setXYZ(n, f.flame.position.x + .28*Math.sin(t*4 + n*17),
          f.flame.position.y + t * 1.4, f.flame.position.z + .24*Math.cos(t*7 + n*13));
      }
    }
    for (const [i, s] of spots.entries()) {
      if (board[i]?.kind === 'orb') s.root.rotation.y = sec * .4;
      if (!s.actor) continue;
      const { body, head, arms } = s.actor;
      const working = board[i].mode === 'active';
      body.position.y = .69 + .016 * Math.sin(sec * 2.7 + i);
      body.rotation.x = working ? -.12 : .035;
      head.rotation.y = working ? Math.sin(sec*2 + i)*.19 : .37 * Math.sin(sec*.7 + i);
      arms.forEach((arm, j) => { arm.rotation.x = working ? .14 * Math.sin(sec*13+i+PI*j) : -.38; });
      if (s.cursor) s.cursor.position.x = -.56 + (sec * .64 % 1) * 1.12;
    }
    ash.needsUpdate = true;
    renderer.render(scene, camera);
  }
  frame = requestAnimationFrame(render);
  return { sync, magnify, project, dispose() {
    cancelAnimationFrame(frame); resize.disconnect(); events.abort();
    disposeInstances(scene); sparks.dispose();
    for (const s of spots) { s.square.geometry.dispose(); s.square.material.dispose(); }
    for (const m of materials.values()) m.dispose();
    for (const tex of textures) tex.dispose();
    for (const g of Object.values(geo)) g.dispose();
    renderer.dispose(); renderer.forceContextLoss();
  } };
}
