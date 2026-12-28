// Director on the user's phone. Tailscale connects the user's own devices to each other and passes requests on to this
// computer; nothing is on the public internet. A phone also has to be paired once, with a code only this computer shows.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { findProgram, run, childEnv, isWin, isMac, openExternal, killTree } from './platform.js';
import { newId } from './store.js';
import { newKeys, checkSubscription, push } from './push.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PORT = 8474; // of its own, so nothing else shared over Tailscale gets in the way
const hash = (t) => crypto.createHash('sha256').update(String(t)).digest('hex');
const same = (a, b) => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
const program = () => process.env.DIRECTOR_TAILSCALE || findProgram('tailscale') || ['C:\\Program Files\\Tailscale\\tailscale.exe', '/Applications/Tailscale.app/Contents/MacOS/Tailscale'].find((f) => fs.existsSync(f)) || null;

// What a phone may ask for: talking, answering and looking. Nothing that starts programs, changes settings or adds tools.
const MAY = new Set(['state', 'usage', 'project/open', 'say', 'answer', 'pause', 'resume', 'interrupt', 'agent/stop', 'agent/log', 'agent/diff', 'project/history', 'project/push', 'phone/push']);
const OPEN = new Set(['/phone.png', '/phone-512.png', '/director.png', '/director.ico']); // pictures the phone's system fetches on its own

export class Phone {
  constructor(hub) {
    this.hub = hub; this.data = hub.store.phone;
    this.step = 'off'; this.error = null; this.host = null; this.owner = null; this.code = null; this.atPc = 0; this.later = new Set();
  }
  save() { this.hub.store.save(); }
  get on() { return !!this.data.on; }
  view() {
    return { on: this.on, step: this.step, error: this.error, enable: this.enable || null, address: this.host ? `https://${this.host}` : null, awake: isWin || isMac, key: this.data.keys?.public || null,
      devices: (this.data.devices || []).map(({ id, name, added, seen, sub }) => ({ id, name, added, seen, notify: !!sub })) };
  }
  tell(step, error = null) { this.step = step; this.error = error; this.hub.tellAll(); }

  // ---- the connection
  async look() {
    const exe = program(); if (!exe) return { step: 'install' };
    const r = await run(exe, ['status', '--json'], { timeout: 15000 });
    let s; try { s = JSON.parse(r.out); } catch { return { step: 'signin', error: r.err.trim().slice(0, 300) || 'Tailscale isn\'t answering. Open it once.' }; }
    if (s.BackendState !== 'Running') return { step: 'signin' };
    const name = String(s.Self?.DNSName || '').replace(/\.$/, '').toLowerCase(), owner = s.User?.[s.Self?.UserID]?.LoginName;
    if (!name || !owner) return { step: 'signin', error: 'Tailscale has no name for this computer yet. MagicDNS has to be on in its settings.' };
    return { step: 'ready', name, owner, exe };
  }
  async check() { const l = await this.look(); if (this.step !== 'on' && this.step !== 'starting') this.tell(l.step === 'ready' ? 'off' : l.step, l.error || null); return l; }

  async start(quiet) {
    if (this.step === 'starting') return;
    this.error = null; const l = await this.look();
    if (l.step !== 'ready') { this.tell(l.step, l.error); if (quiet) this.retry(); return; }
    this.tell('starting');
    const r = await this.serve(l.exe);
    if (!r.ok) { this.tell('off', r.error); if (quiet) this.retry(); return; }
    this.host = `${l.name}:${PORT}`; this.owner = l.owner;
    this.data.on = true; this.data.devices ||= []; this.data.keys ||= newKeys(); this.save();
    this.stayAwake(true); this.tell('on');
  }
  // After a restart Tailscale may need a moment.
  retry() { clearTimeout(this.again); this.again = setTimeout(() => { if (this.on && this.step !== 'on') this.start(true); }, Number(process.env.DIRECTOR_PHONE_RETRY || 30000)); this.again.unref?.(); }
  serve(exe) {
    return new Promise((done) => {
      let out = '', asked = false;
      const c = this.asking = spawn(exe, ['serve', '--bg', '--yes', `--https=${PORT}`, `http://127.0.0.1:${this.hub.port}`], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: childEnv() });
      const t = setTimeout(() => { killTree(c); }, 600000);
      const hear = (b) => {
        out = (out + b).slice(-8000);
        // The first time, Tailscale wants a yes on its own page. It goes on by itself after that.
        const m = !asked && /https:\/\/login\.tailscale\.com\/\S+/.exec(out); if (m) { asked = true; this.enable = m[0]; openExternal(m[0]); this.hub.tellAll(); }
      };
      c.stdout.on('data', hear); c.stderr.on('data', hear);
      const end = (r) => { clearTimeout(t); this.enable = null; this.asking = null; done(r); };
      c.on('error', (e) => end({ ok: false, error: e.message }));
      c.on('close', (code) => end(code === 0 ? { ok: true } : { ok: false, error: asked ? 'Tailscale didn\'t get a yes on its page.' : out.trim().split('\n').slice(-3).join(' ').slice(0, 400) || `Tailscale ended with code ${code}.` }));
    });
  }
  async stop() {
    clearTimeout(this.again); if (this.asking) killTree(this.asking);
    this.data.on = false; this.code = null; this.host = null; this.save(); this.stayAwake(false); this.hang(() => true);
    const exe = program(); if (exe) await run(exe, ['serve', `--https=${PORT}`, 'off'], { timeout: 15000 });
    this.tell('off');
  }
  stayAwake(on) {
    if (this.guard) { killTree(this.guard); this.guard = null; }
    if (!on || process.env.DIRECTOR_NO_BROWSER) return;
    const [cmd, args] = isWin ? ['powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(HERE, 'awake.ps1'), '-Parent', String(process.pid)]] : isMac ? ['caffeinate', ['-i', '-w', String(process.pid)]] : [];
    if (cmd) { this.guard = spawn(cmd, args, { windowsHide: true, stdio: 'ignore' }); this.guard.on('error', () => {}); }
  }

  // ---- pairing
  pair() { if (this.step !== 'on') throw new Error('Turn it on first.'); const t = crypto.randomBytes(18).toString('base64url'); this.code = { hash: hash(t), until: Date.now() + 600000 }; return { url: `https://${this.host}/pair?t=${t}`, until: this.code.until }; }
  forget(id) { this.data.devices = this.data.devices.filter((d) => d.id !== id); this.save(); this.hang((d) => d === id); this.hub.tellAll(); }
  hang(which) { for (const c of [...this.hub.clients]) if (c.phone && which(c.phone)) { c.end(); this.hub.clients.delete(c); } }
  known(secret) { const h = hash(secret || ''); return (this.data.devices || []).find((d) => same(d.hash, h)); }

  far(req) { return !!(req.headers['x-forwarded-for'] || req.headers['x-forwarded-host'] || req.headers['tailscale-user-login']); }
  // Every request from outside this computer goes through here. Gives the paired phone, or answers itself.
  async let(req, res, p, url, read) {
    const no = (code, text) => { res.writeHead(code, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Referrer-Policy': 'same-origin', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; form-action 'self'; frame-ancestors 'none'" }).end(page(text)); return null; };
    if (!this.on || !this.host || req.headers.host?.toLowerCase() !== this.host) return no(403, '<p>Director isn\'t open for phones.</p>');
    if (req.headers['tailscale-user-login'] !== this.owner) return no(403, '<p>This Director belongs to someone else.</p>');
    if (req.headers.origin && req.headers.origin.toLowerCase() !== `https://${this.host}`) return no(403, '<p>Not from here.</p>');
    if (req.method === 'GET' && OPEN.has(p)) return { open: true };
    const login = (secret, to) => { res.writeHead(303, { 'Set-Cookie': `director_phone=${secret}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=31536000`, 'Cache-Control': 'no-store', Location: to }).end(); return null; };
    if (p === '/pair') {
      const t = req.method === 'POST' ? new URLSearchParams(await read(req, 2000)).get('t') : url.searchParams.get('t');
      if (!this.code || this.code.until < Date.now() || !same(this.code.hash, hash(t || ''))) return no(410, '<h1>This code is used up</h1><p>Director on your computer shows a new one, under Settings, On your phone.</p>');
      // The button matters: some camera apps open a link just to preview it, and that must not use up the code.
      if (req.method !== 'POST') return no(200, `<h1>Connect this phone?</h1><p>It can then talk to your Director, answer its questions and see your projects.</p><form method="post" action="/pair"><input type="hidden" name="t" value="${t.replace(/[^\w-]/g, '')}"><button>Connect</button></form>`);
      this.code = null; const secret = crypto.randomBytes(32).toString('base64url');
      this.data.devices.push({ id: newId(8), hash: hash(secret), name: nameOf(req.headers['user-agent']), added: Date.now(), seen: Date.now() });
      this.save(); this.hub.tellAll(); return login(secret, '/');
    }
    const secret = /(?:^|;\s*)director_phone=([\w-]+)/.exec(req.headers.cookie || '')?.[1], home = url.searchParams.get('home');
    // An app on the home screen keeps its own cookies, so it brings its key along the first time.
    if (p === '/' && home) return this.known(home) ? login(home, '/') : no(403, LOST);
    const d = secret && this.known(secret);
    if (p === '/app.webmanifest') { res.writeHead(200, { 'Content-Type': 'application/manifest+json', 'Cache-Control': 'no-store' }).end(JSON.stringify({ id: '/', name: 'Director', short_name: 'Director', start_url: d ? `/?home=${secret}` : '/', scope: '/', display: 'standalone', background_color: '#0b0518', theme_color: '#0b0518', icons: [{ src: '/phone.png', sizes: '192x192', type: 'image/png', purpose: 'any maskable' }, { src: '/phone-512.png', sizes: '512x512', type: 'image/png', purpose: 'any maskable' }] })); return null; }
    if (!d) return no(p === '/' ? 200 : 403, LOST);
    if (Date.now() - (d.seen || 0) > 60000) { d.seen = Date.now(); this.save(); this.hub.tellAll(); }
    if (p.startsWith('/api/') && p !== '/api/events' && !MAY.has(p.slice(5))) { res.writeHead(403, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: 'That only works on the computer.' })); return null; }
    return d;
  }

  // ---- notifications
  subscribe(d, sub) { d.sub = sub ? checkSubscription(sub) : null; this.save(); this.hub.tellAll(); }
  async send(data, only) {
    const gone = [];
    await Promise.all((this.data.devices || []).filter((d) => d.sub && (!only || d.id === only)).map(async (d) => {
      try { if (!await push(this.data.keys, d.sub, `https://${this.host || 'director.invalid'}`, data)) gone.push(d); } catch (e) { console.error('notification', e.message); if (only) throw e; }
    }));
    if (gone.length) { for (const d of gone) d.sub = null; this.save(); this.hub.tellAll(); }
    return !gone.length;
  }
  // Something for the user. While they sit at the computer the phone stays quiet; if it's still open when they've left, it speaks up.
  news(studio, item) {
    if (!this.on || !(this.data.devices || []).some((d) => d.sub)) return;
    const title = item.type === 'play' ? 'Ready to preview' : item.kind === 'ask' ? 'The Director asks' : item.kind === 'problem' ? 'Something is stuck' : 'The Director is done for now';
    const text = item.title || item.text || '', open = () => item.kind !== 'ask' || item.type === 'play' || item.status === 'open';
    const go = () => { if (open()) this.send({ title: `${title}, ${studio.s.name}`, body: text.replace(/[*_`#>]+/g, '').replace(/\s+/g, ' ').trim().slice(0, 240), project: studio.id, tag: item.id }).catch(() => {}); };
    const wait = Number(process.env.DIRECTOR_PHONE_WAIT || 150000), here = () => Date.now() - this.atPc < wait;
    if (!here()) return go();
    const t = setInterval(() => { if (!open() || !this.on) stop(); else if (!here()) { stop(); go(); } }, wait / 3), stop = () => { clearInterval(t); this.later.delete(t); }; t.unref?.(); this.later.add(t);
  }
}

const LOST = '<h1>This phone isn\'t connected</h1><p>On your computer, open Director, then Settings, On your phone, and scan the code there.</p>';
const nameOf = (ua = '') => /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? /; ([^;)]+?)(?: Build|\))/.exec(ua)?.[1].replace(/^K$/, 'Android phone') || 'Android phone' : 'Another device';
const page = (body) => `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Director</title><style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:linear-gradient(160deg,#1d0b3f,#07030f 55%,#1a0830);color:#f3ecff;font:17px/1.5 system-ui;text-align:center}main{padding:28px;max-width:360px}img{width:84px;border-radius:20px}h1{font-size:25px;line-height:1.2;margin:22px 0 8px}p{color:#c5b9da;margin:0 0 24px}button{width:100%;padding:15px;border:1px solid #c48bff;border-radius:12px;background:#7a2bff;color:#fff;font:600 18px system-ui}</style><main><img src="/phone.png" alt="">${body}</main></html>`;
