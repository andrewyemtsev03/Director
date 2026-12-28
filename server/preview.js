// Runs the project for the Preview button, and for the Director's own look at it.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { killTree, childEnv, isWin, findBrowser } from './platform.js';
import { serveFolder } from './gamefiles.js';
import * as G from './git.js';

const ADDRESS = /https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\])(?::\d+)?[^\s"'<>)\]]*/i;
const plain = (s) => s.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '');

// How to preview something: static web files (folder), or a command. open is the page in it, how the controls.
export function howToPlay(x) {
  x ||= {};
  const t = (v, n) => String(v ?? '').trim().slice(0, n), out = { folder: t(x.folder, 300), command: t(x.command, 1000), open: t(x.open, 500), how: t(x.how, 400) };
  if (/^[a-z]+:\/\//i.test(out.open)) { const u = new URL(out.open); out.open = u.pathname + u.search + u.hash; }
  return Object.fromEntries(Object.entries(out).filter(([, v]) => v));
}

export class Preview {
  constructor(studio) { this.st = studio; this.runs = new Map(); this.opening = new Map(); this.last = null; }
  view() { return Object.fromEntries([...this.runs].map(([k, r]) => [k, { status: r.status, url: r.url, error: r.error, name: r.name, program: !!r.child }])); }
  // Programs that would be cut off by closing. Folders are open at no cost.
  get busy() { return [...this.runs.values()].some((r) => r.child); }

  // Without a way of its own, an agent's version plays the way they said, or the way the whole project does.
  wayFor(agent, way) { const w = howToPlay(way), own = agent?.play || {}, all = this.st.s.commands; return w.folder || w.command ? w : own.folder || own.command ? { ...own, ...w } : { ...(all.folder ? howToPlay({ folder: all.folder, open: all.open }) : all.run ? { command: all.run } : all.url && !agent ? { url: all.url } : {}), ...(own.open ? { open: own.open } : {}), ...w }; }
  can(agent) { const w = this.wayFor(agent); return !!(w.folder || w.command || w.url) && (!agent || fs.existsSync(agent.dir)); }

  // Pressed twice, it still starts once.
  play(agent = null, given = null) {
    const k = agent?.id || 'main', now = this.opening.get(k); if (now) return now;
    const p = this.start(agent, given).finally(() => this.opening.delete(k)); this.opening.set(k, p); return p;
  }
  // Merged work is played in the project itself, still the way its maker said.
  async start(agent, given) {
    const from = agent;
    if (agent && (agent.status === 'merged' || agent.workspace !== 'own_copy' || !fs.existsSync(agent.dir))) { given ||= agent.play; if (!given) throw new Error('That work is now in the project. Use Preview at the top.'); agent = null; }
    const key = from ? from.id : 'main', dir = agent ? agent.dir : this.st.path, way = this.wayFor(agent, given), id = JSON.stringify([way, dir]), old = this.runs.get(key);
    if (old && old.id !== id) this.stop(key);
    else if (old && old.status === 'running') { this.last = key; old.at = Date.now(); return old; }
    else if (old && old.status === 'starting') return old.ready;
    if (!way.folder && !way.command && !way.url) throw new Error('There is nothing to preview yet. The Director can set up a preview for runnable projects.');
    if (agent) await this.st.prepare(agent);
    const run = { id, status: 'starting', url: null, error: null, out: '', name: agent ? `${agent.name}'s work` : 'Main project', agent: agent?.id || null, from: from?.id || null, open: way.open, dir, at: Date.now() };
    run.version = await G.head(dir).then((h) => h.slice(0, 10)).catch(() => null);
    this.runs.set(key, run); this.last = key;
    const page = (base) => { try { return way.open ? new URL(way.open.replace(/^\/+/, '/'), base).href : base; } catch { return base; } };
    if (way.url) { run.url = page(way.url); run.status = 'running'; this.st.changed(); return run; }
    if (way.folder) {
      const root = path.resolve(dir, way.folder), rel = path.relative(dir, root);
      try { if (rel.startsWith('..') || path.isAbsolute(rel)) throw new Error('The folder has to be inside the project.'); if (!fs.existsSync(root)) throw new Error(`There is no folder ${way.folder} in ${run.name.toLowerCase()}.`); run.files = await serveFolder(root, `${this.st.id}/${key}`); }
      catch (e) { this.runs.delete(key); throw e; }
      run.url = page(run.files.url); run.status = 'running'; this.st.changed(); return run;
    }
    const child = spawn(way.command, { cwd: dir, shell: true, windowsHide: true, detached: !isWin, env: childEnv({ BROWSER: 'none', FORCE_COLOR: '0' }) }), home = !agent && this.st.s.commands.url;
    run.child = child;
    run.ready = new Promise((resolve, reject) => {
      const settle = (f) => { clearTimeout(t); this.st.changed(); f(); };
      const t = setTimeout(() => { if (run.status === 'starting') { run.status = 'running'; run.url = home ? page(home) : null; settle(() => resolve(run)); } }, home ? 8000 : 20000);
      const hear = (b) => {
        run.out = (run.out + plain(String(b))).slice(-20000);
        const m = run.status === 'starting' && run.out.match(ADDRESS);
        if (m) { run.url = page(m[0].replace('0.0.0.0', 'localhost').replace(/\[::1?\]/, 'localhost').replace(/[.,]$/, '')); run.status = 'running'; settle(() => resolve(run)); }
      };
      child.stdout.on('data', hear); child.stderr.on('data', hear);
      child.on('error', (e) => { run.status = 'failed'; run.error = e.message; settle(() => reject(e)); });
      child.on('close', (code) => {
        const early = run.status === 'starting';
        run.status = early && code ? 'failed' : 'stopped'; run.child = null;
        run.error = code && early ? run.out.trim().split('\n').slice(-8).join('\n') || `It closed with code ${code}.` : null;
        settle(() => (early && code ? reject(new Error(`The preview didn't start:\n${run.error}`)) : resolve(run)));
      });
    });
    run.ready.catch(() => {});
    this.st.changed();
    return run.ready;
  }

  // What the user may have on their screen, the latest first. A game that opened its own window may have let go of the command.
  played() { return [...this.runs].filter(([, r]) => r.status === 'running' || (r.status === 'stopped' && !r.error && Date.now() - r.at < 108e5)).map(([key, r]) => ({ key, name: r.name, at: r.at })).sort((a, b) => b.at - a.at); }

  stop(key = 'main') { const r = this.runs.get(key); if (!r) return; if (r.child) killTree(r.child); r.files?.close(); this.runs.delete(key); if (this.last === key) this.last = null; this.st.changed(); }
  stopAll() { for (const k of [...this.runs.keys()]) this.stop(k); }

  async photo(agent, page, wait) {
    const browser = findBrowser();
    if (!browser) throw new Error('No Edge or Chrome was found to look with.');
    const key = agent ? agent.id : 'main';
    const had = this.runs.get(key)?.status === 'running';
    const last = this.last, run = await this.play(agent); this.last = last;
    if (!run.url) throw new Error('This project does not run in a browser. Send a tester instead.');
    const url = page ? new URL(page, run.url).href : run.url;
    const file = path.join(this.st.media, `game-${Date.now()}.png`);
    try { const errors = await shoot(browser, url, file, Math.min(Math.max(wait, 1), 60)); this.st.addMedia(file, { label: agent ? `${agent.name}'s version` : 'Main project', title: 'Project preview', kind: 'screenshot' }); return { file, errors }; }
    finally { if (!had) this.stop(key); }
  }
}

// Drives a hidden browser over its debugging port, so the project runs in real time and its errors can be read.
export async function shoot(browser, url, file, wait) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'director-look-'));
  const child = spawn(browser, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--window-size=1600,900', '--hide-scrollbars', '--mute-audio', '--no-first-run', '--no-default-browser-check',
    '--autoplay-policy=no-user-gesture-required', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader', ...(process.getuid?.() === 0 ? ['--no-sandbox'] : []), 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true, detached: !isWin });
  try {
    const ws = await new Promise((resolve, reject) => {
      let e = ''; const t = setTimeout(() => reject(new Error('The browser did not start.')), 30000);
      child.stderr.on('data', (d) => { e += d; const m = e.match(/DevTools listening on (ws:\/\/\S+)/); if (m) { clearTimeout(t); resolve(m[1]); } });
      child.on('error', reject); child.on('exit', () => reject(new Error('The browser closed unexpectedly.')));
    });
    const http = ws.replace(/^ws/, 'http').replace(/\/devtools.*/, '');
    let page; for (let i = 0; i < 40 && !page; i++) { page = (await (await fetch(`${http}/json/list`)).json()).find((p) => p.type === 'page'); if (!page) await sleep(100); }
    const c = await cdp(page.webSocketDebuggerUrl);
    const errors = [];
    c.on('Runtime.exceptionThrown', (p) => errors.push(p.exceptionDetails.exception?.description?.split('\n').slice(0, 3).join(' ') || p.exceptionDetails.text));
    c.on('Runtime.consoleAPICalled', (p) => { if (p.type === 'error') errors.push(p.args.map((a) => a.value ?? a.description ?? '').join(' ')); });
    c.on('Log.entryAdded', (p) => { if (p.entry.level === 'error') errors.push(`${p.entry.text} ${p.entry.url || ''}`); });
    await c.send('Page.enable'); await c.send('Runtime.enable'); await c.send('Log.enable');
    await c.send('Page.addScriptToEvaluateOnNewDocument', { source: fs.readFileSync(new URL('./fake-lock.js', import.meta.url), 'utf8') });
    const nav = await c.send('Page.navigate', { url });
    if (nav.errorText) throw new Error(`The preview address didn't answer (${nav.errorText}).`);
    await sleep(wait * 1000);
    const shot = await c.send('Page.captureScreenshot', { format: 'png' }, 60000);
    fs.writeFileSync(file, Buffer.from(shot.data, 'base64'));
    c.close();
    return [...new Set(errors)].slice(0, 12).join('\n').slice(0, 3000);
  } finally {
    killTree(child);
    setTimeout(() => fs.rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 400 }, () => {}), 1500);
  }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function cdp(url) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url); let n = 0; const wait = new Map(), on = {};
    ws.onerror = () => reject(new Error('Could not talk to the browser.'));
    ws.onmessage = (m) => { const j = JSON.parse(m.data); if (j.id) { const w = wait.get(j.id); wait.delete(j.id); if (w) j.error ? w[1](new Error(j.error.message)) : w[0](j.result); } else on[j.method]?.(j.params); };
    ws.onopen = () => resolve({
      send: (method, params = {}, limit = 30000) => new Promise((ok, no) => { const id = ++n; const t = setTimeout(() => no(new Error(`${method} took too long`)), limit); wait.set(id, [(v) => { clearTimeout(t); ok(v); }, (e) => { clearTimeout(t); no(e); }]); ws.send(JSON.stringify({ id, method, params })); }),
      on: (k, f) => { on[k] = f; }, close: () => ws.close(),
    });
  });
}
