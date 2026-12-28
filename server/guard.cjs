// Loaded into every Node program the crew starts while "Playtest out of sight" is on. It makes sure that test
// browsers stay hidden and silent and can't take the mouse, also in scripts the agents write themselves.
const Module = require('module'), fs = require('fs'), path = require('path'), cp = require('child_process');
let page = ''; try { page = fs.readFileSync(path.join(__dirname, 'fake-lock.js'), 'utf8'); } catch {}
const once = Symbol.for('director.guard');

const BROWSER = /(^|[\\/])(msedge|chrome|chromium|chromium-browser|google-chrome|microsoft-edge|chrome-headless-shell|headless_shell)(\.exe)?$/i;
const quiet = (file, args) => {
  if (!BROWSER.test(String(file)) || !Array.isArray(args) || args.some((a) => /^--type=/.test(a))) return args;
  const add = []; if (!/headless.shell/i.test(file) && !args.some((a) => /^--headless/.test(a))) add.push('--headless=new');
  if (!args.includes('--mute-audio')) add.push('--mute-audio');
  return [...add, ...args];
};
for (const k of ['spawn', 'execFile', 'spawnSync', 'execFileSync']) { const f = cp[k]; cp[k] = function (file, args, ...r) { return f.call(this, file, quiet(file, args), ...r); }; }

const wrap = (o, k, make) => { const f = o?.[k]; if (typeof f !== 'function' || f[once]) return; const g = make(f); g[once] = true; try { o[k] = g; } catch {} };
const calm = async (ctx) => { try { if (ctx && !ctx[once]) { ctx[once] = true; await ctx.addInitScript({ content: page }); } } catch {} return ctx; };
const hidden = (o) => ({ ...o, headless: true, args: [...(o?.args || []).filter((a) => a !== '--start-maximized'), '--mute-audio'] });
function playwright(m) {
  for (const n of ['chromium', 'firefox', 'webkit']) {
    const t = m[n]; if (!t) continue; const P = Object.getPrototypeOf(t);
    const tame = (b) => { const B = Object.getPrototypeOf(b);
      wrap(B, 'newContext', (f) => async function (...a) { return calm(await f.apply(this, a)); });
      wrap(B, 'newPage', (f) => async function (...a) { const p = await f.apply(this, a); await calm(p.context()); return p; }); return b; };
    for (const k of ['launch', 'launchServer']) wrap(P, k, (f) => async function (o, ...r) { const b = await f.call(this, hidden(o), ...r); return k === 'launch' ? tame(b) : b; });
    wrap(P, 'launchPersistentContext', (f) => async function (d, o, ...r) { return calm(await f.call(this, d, hidden(o), ...r)); });
  }
}
function puppeteer(m) {
  const t = m.launch ? m : m.default; if (!t) return;
  wrap(t, 'launch', (f) => async function (o, ...r) {
    const b = await f.call(this, { ...hidden(o), headless: o?.headless === 'shell' ? 'shell' : true }, ...r);
    const tame = async (p) => { try { if (p && !p[once]) { p[once] = true; await p.evaluateOnNewDocument(page); } } catch {} return p; };
    for (const p of await b.pages()) await tame(p);
    b.on('targetcreated', async (x) => { if (x.type() === 'page') tame(await x.page().catch(() => null)); });
    wrap(b, 'newPage', (g) => async function (...a) { return tame(await g.apply(this, a)); });
    return b;
  });
}
const load = Module._load;
Module._load = function (id, ...r) {
  const m = load.call(this, id, ...r);
  try { if (/(^|[\\/])(playwright|playwright-core|@playwright[\\/]test)([\\/]index(\.js|\.mjs)?)?$/.test(id) || (m && m.chromium && m.firefox)) playwright(m); else if (/(^|[\\/])puppeteer(-core)?$/.test(id) || (m && typeof m === 'object' && m.PuppeteerNode && (m.launch || m.default?.launch))) puppeteer(m); } catch {}
  return m;
};
