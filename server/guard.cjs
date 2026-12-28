// Node programs started by local crew. Test lifetime is independent of visibility.
const Module = require('module'), fs = require('fs'), path = require('path'), cp = require('child_process');
let page = ''; try { page = fs.readFileSync(path.join(__dirname, 'fake-lock.js'), 'utf8'); } catch {}
const once = Symbol.for('director.guard');
const turn = process.env.DIRECTOR_TEST_TURN;
const hide = process.env.DIRECTOR_VISIBLE_TESTS !== '1';

const BROWSER = /(^|[\\/])(msedge|chrome|chromium|chromium-browser|google-chrome|microsoft-edge|chrome-headless-shell|headless_shell)(\.exe)?$/i;
const quiet = (file, args) => {
  if (!hide) return args;
  if (!BROWSER.test(String(file)) || !Array.isArray(args) || args.some((a) => /^--type=/.test(a))) return args;
  const add = []; if (!/headless.shell/i.test(file) && !args.some((a) => /^--headless/.test(a))) add.push('--headless=new');
  if (!args.includes('--mute-audio')) add.push('--mute-audio');
  return [...add, ...args];
};
const browser = (file) => BROWSER.test(file) || /(^|[\\/])(firefox(\.exe)?|pw_run\.sh|Playwright\.exe)$/i.test(file);
if (turn) {
  const { watch } = require('./browser-budget.cjs');
  const spawn = cp.ChildProcess.prototype.spawn;
  cp.ChildProcess.prototype.spawn = function (options) {
    const launch = () => spawn.call(this, options);
    if (!browser(options.file) || options.args.some((a) => /^--type=/.test(a))) return launch();
    return watch(turn, this, launch);
  };
}
for (const k of ['spawn', 'execFile', 'spawnSync', 'execFileSync']) {
  const f = cp[k];
  cp[k] = function (file, args, ...r) {
    if (turn && k.endsWith('Sync') && browser(file)) throw new Error('Use asynchronous browser launch so Director can close idle tests.');
    return f.call(this, file, quiet(file, args), ...r);
  };
}
Module.syncBuiltinESMExports();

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
  if (!hide) return m;
  try { if (/(^|[\\/])(playwright|playwright-core|@playwright[\\/]test)([\\/]index(\.js|\.mjs)?)?$/.test(id) || (m && m.chromium && m.firefox)) playwright(m); else if (/(^|[\\/])puppeteer(-core)?$/.test(id) || (m && typeof m === 'object' && m.PuppeteerNode && (m.launch || m.default?.launch))) puppeteer(m); } catch {}
  return m;
};
