// Director: starts the local app, serves its window, and connects everything together.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { graphics, measure } from './capacity.js';
import { Usage } from './usage.js';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Store, newId, writeJson, readJson } from './store.js';
import { Studio } from './studio.js';
import { ENGINES, checkEngine, listModels, configureEngines } from './engines.js';
import { handleMcp } from './mcp-server.js';
import { probe } from './mcp-client.js';
import * as O from './oauth.js';
import { checkAddress, onGitHub } from './cloud.js';
import { cloudTask } from './prompts.js';
import { CATALOG, fromCatalog, serverOf, slug, findInstalled, helperPrograms } from './toolbox.js';
import * as P from './platform.js';
import windowsIcon from './windows-icon.cjs';
import * as G from './git.js';
import { sweep } from './temp.js';
import { Phone } from './phone.js';
import { ownWindow, getWindow, openOwn } from './own-window.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const WEB = path.join(ROOT, 'web');
const VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.woff2': 'font/woff2', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.avif': 'image/avif', '.mp4': 'video/mp4', '.webm': 'video/webm', '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.m4a': 'audio/mp4', '.glb': 'model/gltf-binary', '.gltf': 'model/gltf+json', '.json': 'application/json', '.ico': 'image/x-icon' };

class Hub {
  constructor() {
    this.store = new Store();
    this.settings = this.store.settings;
    this.capacity = measure(null, 0);
    this.studios = new Map(); this.tokens = new Map(); this.clients = new Set();
    this.limits = {}; this.lately = {}; this.looking = {}; setInterval(() => this.watchLimits(), 30000).unref(); this.painting = 0; this.slots = [];
    this.key = crypto.randomBytes(24).toString('base64url');
    this.engines = {}; this.usage = new Usage(this); this.phone = new Phone(this);
    configureEngines(this.settings);
  }
  get localLimit() { return this.settings.autoAgents ? this.capacity.limit : this.settings.maxAgents; }
  localBusy(except) {
    let count = 0;
    for (const studio of this.studios.values()) for (const agent of studio.s.agents) {
      if (agent !== except && agent.where !== 'cloud' && ['working', 'preparing'].includes(agent.status)) count++;
    }
    return count;
  }
  refreshCapacity() {
    const previous = this.capacity;
    this.capacity = measure(this.gpu, this.localBusy());
    if (previous.limit !== this.capacity.limit || previous.gpu !== this.capacity.gpu || Math.round(previous.free) !== Math.round(this.capacity.free)) this.tellAll();
    // An agent finishing in one project can free a slot in another.
    if (this.settings.autoAgents) for (const studio of this.studios.values()) {
      if (studio.s.agents.some((a) => a.status === 'queued' && a.where !== 'cloud')) studio.tick();
    }
  }
  get tools() { return this.store.tools; }

  token(studio, agent) {
    for (const [t, v] of this.tokens) if (v.studio === studio && v.agent === agent) return t;
    const t = crypto.randomBytes(24).toString('base64url');
    this.tokens.set(t, { studio, agent });
    return t;
  }
  // Tools with a browser sign-in are reached through this app, which adds the login.
  toolUrl(token, id) { return `http://127.0.0.1:${this.port}/tool/${token}/${id}`; }
  saveLogin() { this.store.save(); this.tellAll(); }
  // Checks a tool. If it wants a sign-in, opens the browser for it, waits for the user, and checks again.
  async connect(t) {
    const save = () => this.saveLogin();
    const check = async () => {
      if (!t.auth) return probe(serverOf(t));
      let token; try { token = await O.login(t, save); } catch (e) { return { ok: false, error: e.message, signIn: t.auth.lost ? '' : undefined }; }
      const s = serverOf(t); return probe({ ...s, headers: { ...s.headers, Authorization: `Bearer ${token}` } });
    };
    const r = await check();
    // With a key typed in by the user, a refusal means that the key is wrong.
    if (r.ok || r.signIn === undefined || Object.keys(t.headers || {}).some((k) => /^authorization$/i.test(k))) return r;
    try {
      const found = await O.discover(t.url, r.signIn); if (!found) return r;
      const tell = (data) => this.broadcast({ type: 'signin', data });
      try {
        t.auth = await O.signIn({ id: t.id, name: t.name, found, scope: CATALOG.find((c) => c.id === t.id && c.url === t.url)?.scope, back: `http://127.0.0.1:${this.port}/signed-in`, show: (url) => { tell({ id: t.id, name: t.name, url }); P.openExternal(url); } });
      } finally { tell(null); }
      return await check();
    } catch (e) { return { ok: false, error: e.message }; }
  }
  mcpUrl(token) { return `http://127.0.0.1:${this.port}/mcp/${token}`; }

  broadcast(msg) { const d = `data: ${JSON.stringify(msg)}\n\n`; for (const c of this.clients) c.write(d); }
  common() {
    return {
      settings: this.settings, capacity: this.capacity, engines: this.engines, limits: this.limits, plans: this.usage.plans, helpers: this.helpers, platform: process.platform, window: ownWindow(), phone: this.phone.view(),
      labels: Object.fromEntries(Object.entries(ENGINES).map(([k, v]) => [k, { label: v.label, install: v.install, signIn: v.signIn }])),
      tools: this.tools.map(publicTool), catalog: CATALOG.map(({ command, args, ...c }) => c),
      projects: this.store.projects.map((p) => { const s = this.studios.get(p.id); return { ...p, missing: !fs.existsSync(p.path), working: s ? s.s.agents.filter((a) => a.status === 'working').length : 0, waiting: s ? s.s.feed.filter((f) => f.kind === 'ask' && f.status === 'open').length : 0 }; }),
    };
  }
  // Nobody is looking and nobody is working: nothing is lost by closing.
  idle() {
    return !this.phone.on && !this.clients.size && !this.painting && [...this.studios.values()].every((s) => !s.turns.size && !s.directorTurn && !s.preview.busy
      && (s.s.paused || (!s.s.inbox.length && !s.s.agents.some((a) => ['queued', 'preparing', 'working'].includes(a.status)) && !s.s.jobs.some((j) => j.items.some((i) => ['waiting', 'working'].includes(i.status))))));
  }
  // Someone finished a turn: look again soon, once for everybody.
  spent() { this.lookAgain ||= setTimeout(() => { this.lookAgain = null; this.usage.refresh(); }, 3000); this.lookAgain.unref?.(); }
  busy() { return [...this.studios.values()].some((s) => s.turns.size || s.directorTurn); }
  tellAll() { this.broadcast({ type: 'common', data: this.common() }); }

  async refreshEngines() {
    this.helpers = helperPrograms();
    const [a, b] = await Promise.all([checkEngine('claude'), checkEngine('codex')]);
    this.engines = { claude: a, codex: b };
    this.tellAll(); this.usage.refresh();
    return this.engines;
  }

  // ---- limits are per subscription, so they are shared by all projects
  limitedUntil(e) { return this.limits[e] > Date.now() ? this.limits[e] : null; }
  limit(engine, resetAt, text) {
    const now = Date.now(), on = this.limitedUntil(engine), l = (this.lately[engine] ||= { end: 0, tries: 0 }), again = now - l.end < 20 * 60000;
    if (!on) l.tries = again ? l.tries + 1 : 0;
    // Refused again right after it should have ended: look again soon, a little later each time.
    const until = Math.max(now + [1, 2, 5, 10, 15][Math.min(l.tries, 4)] * 60000, Math.min(resetAt || now + 15 * 60000, now + 8 * 864e5));
    if (on && on >= until) return;
    this.holdUntil(engine, until);
    const first = !on && !(again && until - now < 30 * 60000); // one card is enough for that
    if (first) for (const s of this.studios.values()) {
      s.post({ kind: 'problem', text: `${ENGINES[engine].label} reached its usage limit. Everyone using it continues at ${new Date(until).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' })}${resetAt ? '' : ' or when it answers again'}.`, action: s.s.director.engine === engine ? 'switch' : null, engine, until });
      if (s.s.director.engine !== engine) s.tell(`[studio] ${ENGINES[engine].label} reached its usage limit until about ${new Date(until).toLocaleString()}. Agents on it wait and go on by themselves. Move only urgent work to the other engine.`);
      s.changed();
    }
    this.tellAll();
  }
  holdUntil(engine, until) {
    this.limits[engine] = until; this.lately[engine] = { tries: 0, ...this.lately[engine], end: until };
    clearTimeout(this[`t_${engine}`]);
    this[`t_${engine}`] = setTimeout(() => this.free(engine), Math.min(until - Date.now() + 5000, 2 ** 31 - 1));
  }
  // The limit is over: everyone goes on.
  free(engine) {
    if (this.limits[engine] === undefined) return;
    clearTimeout(this[`t_${engine}`]); this.lately[engine] = { tries: 0, ...this.lately[engine], end: Date.now() };
    delete this.limits[engine]; this.tellAll(); for (const s of this.studios.values()) { s.changed(); s.tick(); s.pumpImages(); s.wake(); }
  }
  // Is it really still used up? asked: the user wants to go on, so without a clear yes we just try.
  async recheck(engine, asked) {
    if (!this.limitedUntil(engine) || this.looking[engine]) return; this.looking[engine] = true;
    try {
      const t = Date.now(); await this.usage.plan(engine, asked ? 0 : undefined);
      const p = this.usage.plans[engine], full = p?.at >= t ? p.windows.filter((w) => w.used >= 100 && !(w.resetsAt <= Date.now())) : null;
      if (!this.limitedUntil(engine)) return;
      if (full?.length) { const until = Math.max(...full.map((w) => w.resetsAt || 0)); if (until > Date.now() && until < this.limits[engine]) { this.holdUntil(engine, until); this.tellAll(); for (const s of this.studios.values()) s.changed(); } if (!asked || full.some((w) => !w.name.includes(','))) return; }
      if (full || asked) this.free(engine);
    } finally { this.looking[engine] = false; }
  }
  // Timers stand still while the computer sleeps, and a time read from a message can be wrong. So look now and then.
  watchLimits() {
    for (const e of Object.keys(this.limits)) if (!this.limitedUntil(e)) { if (Date.now() - this.limits[e] > 10000) this.free(e); } else if (Date.now() - (this.usage.asked[e] || 0) > 10 * 60000) this.recheck(e).catch(() => {});
  }
  authProblem(engine, studio) {
    if (this.engines[engine]) this.engines[engine].signedIn = false;
    this.tellAll();
    if (studio && !studio.s.feed.slice(-15).some((f) => f.action === 'signin' && f.engine === engine)) studio.post({ kind: 'problem', text: `The ${ENGINES[engine].label} CLI isn't signed in.`, action: 'signin', engine });
  }
  toolUser(id, except) { for (const s of this.studios.values()) for (const a of s.s.agents) if (a.id !== except && ['preparing', 'working'].includes(a.status) && a.tools.includes(id)) return a.name; return null; }
  pumpImages() { while (this.slots.length && this.painting < this.settings.imageJobs) this.slots.shift()(); for (const s of this.studios.values()) s.pumpImages(); }
  async paintSlot(fn) {
    if (this.painting >= this.settings.imageJobs) await new Promise((r) => this.slots.push(r));
    this.painting++;
    try { return await fn(); } finally { this.painting--; this.pumpImages(); }
  }

  setDirector(engine, model) {
    const s = this.settings; s.directorEngine = engine; s.directorModels = { ...s.directorModels, [engine]: String(model || '').trim() }; this.store.save();
    for (const x of this.studios.values()) { if (x.s.director.engine !== engine) x.switchDirector(engine); else { x.s.director.model = null; x.changed(); } }
    this.tellAll();
  }

  // ---- projects
  async studio(id) {
    if (this.studios.has(id)) return this.studios.get(id);
    const meta = this.store.projects.find((p) => p.id === id);
    if (!meta) throw new Error('That project is not in the list.');
    if (!fs.existsSync(meta.path)) throw new Error(`The folder ${meta.path} is gone. Move it back, or remove the project from the list.`);
    const s = new Studio(this, meta);
    this.studios.set(id, s);
    await s.open();
    return s;
  }
  async addProject({ mode, name, folder, url, idea }) {
    await this.checked;
    if (!this.helpers?.git) throw new Error('Git is needed to keep every version of your project. Install it from https://git-scm.com and restart Director.');
    let dir = String(folder || '').trim().replace(/^"|"$/g, '');
    if (!dir) throw new Error('Choose a folder.');
    if (!path.isAbsolute(dir)) throw new Error('Give the full path of the folder.');
    if (mode === 'new' || mode === 'clone') {
      if (mode === 'clone') { if (!/^(https:\/\/|git@|ssh:\/\/)/.test(url || '')) throw new Error('Paste the full GitHub address, starting with https://'); name ||= url.split(/[/:]/).pop().replace(/\.git$/, ''); }
      if (!name?.trim()) throw new Error('Give the project a name.');
      const safe = name.trim().replace(/[<>:"/\\|?*\x00-\x1f]/g, '').replace(/[. ]+$/, '') || 'Project';
      dir = path.join(dir, safe);
      if (fs.existsSync(dir) && fs.readdirSync(dir).length) throw new Error(`${dir} already exists and isn't empty. Pick another name, or open it as an existing project.`);
      if (mode === 'clone') await G.clone(url.trim(), dir); else await G.init(dir);
    } else {
      if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) throw new Error(`There is no folder at ${dir}.`);
      const top = await G.isRepo(dir);
      if (top && fs.realpathSync(top) !== fs.realpathSync(dir)) throw new Error(`This folder is part of a bigger project at ${top}. Open that folder instead.`);
      if (!top) await G.init(dir);
    }
    if (!await G.hasCommits(dir)) await G.commitAll(dir, 'Start the project').then(async (c) => { if (!c.committed) { fs.writeFileSync(path.join(dir, '.gitignore'), G.DEFAULT_IGNORE); await G.commitAll(dir, 'Start the project'); } });
    if (!await G.branch(dir)) throw new Error('This project is not on a branch right now. Switch to the branch you want to work on, then open it again.');
    dir = path.resolve(dir);
    let p = this.store.projects.find((x) => path.resolve(x.path) === dir);
    const fresh = !p;
    if (!p) { p = { id: newId(8), name: (name || path.basename(dir)).trim(), path: dir }; this.store.projects.unshift(p); }
    p.opened = Date.now(); this.store.save();
    const s = await this.studio(p.id);
    if (fresh) s.begin(String(idea || '').trim());
    this.tellAll();
    return s.view();
  }
  async removeProject(id) {
    const s = this.studios.get(id);
    if (s) { await s.close(); this.studios.delete(id); }
    delete this.store.cloud[id];
    this.store.projects = this.store.projects.filter((p) => p.id !== id);
    this.store.save(); this.tellAll();
  }
}

const publicTool = ({ env, headers, auth, ...t }) => ({ ...t, ...(auth ? { signedIn: !auth.lost } : {}), keys: [...Object.keys(env || {}), ...Object.keys(headers || {})] });

// ---------------------------------------------------------------- what the window can ask for

// A picture sent by the window, kept with the project's other pictures.
function keep(s, data) {
  const m = /^data:image\/(png|jpe?g|webp|gif);base64,(.+)$/s.exec(data || ''); if (!m) return null;
  const f = path.join(s.media, `yours-${Date.now()}-${newId(4)}.${m[1].replace('jpeg', 'jpg')}`);
  fs.writeFileSync(f, Buffer.from(m[2], 'base64')); return f;
}
function api(hub) {
  const st = (b) => hub.studio(b.project);
  return {
    'state': () => hub.common(),
    'engines/check': () => hub.refreshEngines(),
    'engines/signin': (b) => { if (!ENGINES[b.engine]) throw new Error('Unknown.'); P.openTerminal(ENGINES[b.engine].signIn); },
    'models': async () => ({ claude: await listModels('claude'), codex: await listModels('codex') }),
    // Who directs, and on which model. Counts from the Director's next step, in every open project.
    'director/model': async (b) => {
      if (!ENGINES[b.engine]) throw new Error('Unknown.');
      hub.setDirector(b.engine, b.model);
    },
    'usage': async (b) => { if (b.fresh) await hub.usage.refresh(20000); return hub.usage.view({ days: b.days, game: b.game }); },
    'settings': async (b) => {
      const s = hub.settings, was = s.directorEngine;
      for (const k of ['directorEngine', 'directorEffort', 'access', 'apiKeys', 'hiddenTests']) if (b[k] !== undefined) s[k] = b[k];
      if (['', 'F6', 'F7', 'F8', 'F9', 'F10'].includes(b.pointKey)) s.pointKey = b.pointKey;
      if (typeof b.autoAgents === 'boolean') s.autoAgents = b.autoAgents;
      else if (b.maxAgents !== undefined) s.autoAgents = false;
      for (const k of ['maxAgents', 'imageJobs', 'maxCloud']) if (b[k] !== undefined) s[k] = Math.max(1, Math.min(k === 'imageJobs' ? 6 : 24, Math.floor(Number(b[k])) || 1));
      for (const k of ['use', 'models', 'directorModels', 'paths']) if (b[k]) s[k] = { ...s[k], ...b[k] };
      if (!s.use.claude && !s.use.codex) s.use.claude = true;
      hub.store.save(); configureEngines(s); hub.tellAll();
      if (b.directorEngine && b.directorEngine !== was) for (const x of hub.studios.values()) if (x.s.director.engine !== b.directorEngine) x.switchDirector(b.directorEngine);
      if (b.paths || b.apiKeys !== undefined) await hub.refreshEngines();
      for (const x of hub.studios.values()) { x.tick(); x.pumpImages(); }
    },
    'pick-folder': async (b) => ({ folder: await P.pickFolder(b.title) }),
    'window/get': () => { getWindow(() => hub.tellAll()).then((ok) => { if (ok) show(hub.url); }); },
    'shortcut': async () => {
      if (!P.isWin) throw new Error('This works on Windows only.');
      const q = (t) => `'${t.replace(/'/g, "''")}'`;
      const r = await P.run('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', `$d=[Environment]::GetFolderPath('Desktop'); $s=(New-Object -ComObject WScript.Shell).CreateShortcut((Join-Path $d 'Director AI.lnk')); $s.TargetPath=${q(path.join(ROOT, 'Start Director.bat'))}; $s.WorkingDirectory=${q(ROOT)}; $s.IconLocation=${q(windowsIcon(P.dataDir()))}; $s.WindowStyle=7; $s.Save()`]);
      if (r.code !== 0) throw new Error(`Windows refused: ${r.err.trim().slice(0, 300)}`);
    },
    // The phone. Only the computer's own window gets to these; see MAY in phone.js.
    'here': () => { hub.phone.atPc = Date.now(); },
    'phone/check': async () => { await hub.phone.check(); },
    'phone/on': () => { hub.phone.start().catch((e) => hub.phone.tell('off', e.message)); },
    'phone/off': () => hub.phone.stop(),
    'phone/pair': () => hub.phone.pair(),
    'phone/forget': (b) => hub.phone.forget(b.id),
    'phone/test': async (b) => { const d = hub.phone.data.devices?.find((x) => x.id === b.id); if (!d?.sub) throw new Error('That phone has notifications turned off.'); if (!await hub.phone.send({ title: 'Director', body: 'This is what it looks like when the Director needs you.', tag: 'test' }, b.id)) throw new Error('That phone doesn\'t take notifications any more. Turn them on again there.'); },
    'phone/push': (b, d) => { if (!d) throw new Error('Only for phones.'); hub.phone.subscribe(d, b.sub); },
    'open-link': (b) => { if (/^https?:\/\//.test(b.url)) P.openExternal(b.url); },
    'project/add': (b) => hub.addProject(b),
    'project/open': async (b) => { const s = await st(b); const p = hub.store.projects.find((x) => x.id === b.project); p.opened = Date.now(); hub.store.save(); return s.view(); },
    'project/remove': (b) => hub.removeProject(b.project),
    'project/settings': async (b) => {
      const s = await st(b);
      if (b.autoPush !== undefined) { s.s.autoPush = !!b.autoPush; s.pushSoon(); }
      if (b.commands) for (const k of ['run', 'url', 'setup', 'check']) if (typeof b.commands[k] === 'string') s.s.commands[k] = b.commands[k].trim();
      if (b.branch && b.branch !== s.s.branch) { if (!(await G.branches(s.path)).includes(b.branch)) throw new Error('That branch does not exist.'); if (await G.branch(s.path) !== b.branch) throw new Error(`The project folder is on another branch. Switch it to ${b.branch} first.`); s.s.branch = b.branch; }
      if (b.vision !== undefined && b.vision !== s.s.vision) { await s.mcpTools(null).find((t) => t.name === 'update_vision').run({ content: b.vision }); s.tell('[studio] The user edited the vision document themselves. The current text:\n\n' + s.s.vision); }
      s.changed();
    },
    'project/github': async (b) => {
      const s = await st(b);
      if (b.url) {
        if (!/^(https:\/\/|git@|ssh:\/\/)/.test(b.url)) throw new Error('Paste the full address of an empty GitHub repository.');
        await G.git(s.path, ['remote', await G.remote(s.path) ? 'set-url' : 'add', 'origin', b.url.trim()]);
      } else {
        const r = await P.run('gh', ['repo', 'create', slug(b.name || s.s.name), '--private', '--source', s.path, '--remote', 'origin'], { cwd: s.path, timeout: 120000 });
        if (r.missing) throw new Error('The GitHub program (gh) isn\'t installed. Create an empty private repository on github.com and paste its address instead.');
        if (r.code !== 0) throw new Error(r.err.trim() || 'GitHub refused.');
      }
      s.s.remote = await G.remote(s.path); s.s.autoPush = true;
      const r = await s.push(); if (!r.ok) throw new Error(r.error);
    },
    // Agents in the cloud. The token stays in the settings file and is never sent back to the window.
    'project/cloud/text': async (b) => ({ text: cloudTask((await st(b)).s.name) }),
    'project/cloud/save': async (b) => {
      const s = await st(b);
      if (!onGitHub(s.s.remote)) throw new Error('The cloud gets your project from GitHub, so put it on GitHub first.');
      if (hub.settings.apiKeys) throw new Error('The cloud works with your Claude plan. Turn off "Pay with API keys" first.');
      const old = hub.store.cloud[s.id], url = checkAddress(b.url || old?.url), token = String(b.token || '').trim() || old?.token;
      if (!/^sk-ant-\S{10,}$/.test(token || '')) throw new Error('That is not a token of a cloud task. It starts with sk-ant-.');
      hub.store.cloud[s.id] = { url, token }; hub.store.save();
      s.testCloud().catch((e) => console.error(e));
    },
    'project/cloud/switch': async (b) => { const s = await st(b); s.s.cloud ||= {}; s.s.cloud.on = !!b.on && !!hub.store.cloud[s.id]; s.changed(); s.tick(); },
    'project/cloud/remove': async (b) => { const s = await st(b); delete hub.store.cloud[s.id]; hub.store.save(); s.s.cloud = null; s.changed(); },
    'project/push': async (b) => { const r = await (await st(b)).push(); if (!r.ok) throw new Error(r.error); },
    'project/history': async (b) => G.log((await st(b)).path, 60),
    'project/undo': async (b) => { const s = await st(b); const c = (await G.log(s.path, 200)).find((x) => x.sha === b.sha); const message = await s.mcpTools(null).find((t) => t.name === 'undo_merge').run({ commit: b.sha }); s.tell(`[studio] The user took this change out of the project themselves, from the history: "${c?.subject || b.sha.slice(0, 7)}". ${message}\nDon't put it back unless they ask.`); return { message: 'That change is out of the project.' }; },
    'project/folder': async (b) => P.openFolder((await st(b)).path),
    // Pointing at something in a preview (see point.js): what may be on the screen, and what they marked.
    'point/about': () => {
      const open = [...hub.studios.values()].filter((s) => !s.closed), l = open.flatMap((s) => s.preview.played().map((r) => ({ ...r, project: s.id, game: s.s.name }))).sort((x, y) => y.at - x.at);
      const last = hub.store.projects.filter((p) => open.some((s) => s.id === p.id)).sort((x, y) => (y.opened || 0) - (x.opened || 0))[0];
      return { played: l, project: last ? { id: last.id, name: last.name } : null };
    },
    'point': async (b) => {
      const s = await st(b), picture = keep(s, b.picture); if (!picture) throw new Error('The picture is missing.');
      s.addMedia(picture, { label: 'What you pointed at', title: 'From you', from: 'You', kind: 'image' });
      s.point({ key: b.key, inside: !!b.inside, text: String(b.text || '').trim(), picture, close: keep(s, b.close) });
    },
    'say': async (b) => {
      const s = await st(b); const files = [];
      for (const i of (b.images || []).slice(0, 10)) {
        const f = keep(s, i.data); if (!f) continue; files.push(f);
        s.addMedia(f, { label: i.name || 'Your picture', title: 'From you', from: 'You', kind: 'image' });
      }
      if (!b.text?.trim() && !files.length) return;
      s.say(String(b.text || '').trim(), files);
      if (b.now) s.interrupt();
    },
    'answer': async (b) => (await st(b)).answer(b.id, b.answer || {}),
    'pause': async (b) => (await st(b)).pause(),
    'resume': async (b) => { const s = await st(b); s.resume(); s.goOn(); },
    'interrupt': async (b) => (await st(b)).interrupt(),
    'director': async (b) => (await st(b)).switchDirector(b.engine),
    'agent/stop': async (b) => { const s = await st(b); const a = s.stopAgent(b.agent); s.tell(`[studio] The user stopped ${a.name} (${a.role}). Their work so far is kept.`); },
    'agent/log': async (b) => { const s = await st(b); const a = s.s.agents.find((x) => x.id === b.agent); return { brief: a?.brief, notes: a ? s.notesOf(a) : [], old: a && !a.jobs && !a.jobNotes, next: a?.next || [], earlier: a?.jobs || [], log: s.logOf(b.agent) }; },
    'agent/diff': async (b) => { const s = await st(b); const a = s.find(b.agent); if (a.workspace !== 'own_copy' || a.status === 'merged' || a.status === 'dismissed') return a.sha ? { diff: (await G.git(s.path, ['show', '--no-color', '-m', '--first-parent', '--format=', a.sha])).out.slice(0, 300000) } : { diff: '' }; await G.locked(a.dir, async () => {}); return { diff: (await G.diff(s.path, s.s.branch, a.branch)).slice(0, 300000) }; },
    'play': async (b) => {
      const s = await st(b);
      // From a card: the way to play is the one on the card, never one the window sends.
      const c = b.card && s.s.feed.find((f) => f.id === b.card && f.type === 'play'); if (b.card && !c) throw new Error('That card is gone.');
      const id = c ? c.agent : b.agent, r = await s.preview.play(id ? s.s.agents.find((x) => x.id === id) || null : null, c?.way);
      return { url: r.url, status: r.status };
    },
    'play/stop': async (b) => (await st(b)).preview.stop(b.agent || 'main'),
    'tools/installed': async (b) => findInstalled(b.project ? (await st(b)).path : null).filter((f) => !hub.tools.some((t) => t.id === slug(f.name))).map(({ env, headers, ...f }) => ({ ...f, keys: Object.keys({ ...env, ...headers }) })),
    'tools/add': async (b) => {
      let t;
      if (b.catalog) t = fromCatalog(b.catalog, b.values);
      else if (b.installed) { const f = findInstalled(b.project ? (await st(b)).path : null).find((x) => x.name === b.installed); if (!f) throw new Error('It is no longer there.'); const c = CATALOG.find((x) => x.id === slug(f.name)); t = { id: slug(f.name), group: c?.group || 'Yours', about: c?.about || `From ${f.from}`, oneFolder: c?.oneFolder || /unreal|unity|blender/i.test(f.name), spends: !!c?.spends, ...f, name: c?.name || f.name }; delete t.from; }
      else {
        if (!b.name?.trim()) throw new Error('Give it a name.');
        t = { id: slug(b.name), name: b.name.trim(), group: 'Yours', about: b.about || '', oneFolder: !!b.oneFolder, env: {}, headers: {} };
        const target = String(b.target || '').trim(); if (!target) throw new Error('Give the command or the address.');
        const pairs = Object.fromEntries(String(b.keys || '').split('\n').map((l) => l.match(/^\s*([\w-]+)\s*[=:]\s*(.+?)\s*$/)).filter(Boolean).map((m) => [m[1], m[2]]));
        if (/^https?:\/\//.test(target)) { t.url = target; t.headers = pairs; } else { const w = [...target.matchAll(/"([^"]*)"|(\S+)/g)].map((m) => m[1] ?? m[2]); t.command = w[0]; t.args = w.slice(1); t.env = pairs; }
      }
      if (t.id === 'studio') t.id = 'studio-tool';
      const r = await hub.connect(t);
      if (!r.ok && !b.anyway) return { ok: false, error: r.error };
      const old = hub.tools.find((x) => x.id === t.id); if (old?.auth && old.auth.refresh !== t.auth?.refresh) O.signOut(old);
      t.can = r.tools || []; t.on = true; t.checked = r.ok;
      hub.store.tools = [...hub.tools.filter((x) => x.id !== t.id), t]; hub.store.save(); hub.tellAll();
      if (b.card) (await st(b)).answer(b.card, { connected: t.id });
      else for (const s of hub.studios.values()) s.s.inbox.length || s.s.director.session ? s.s.inbox.push({ from: 'studio', text: `[studio] The user connected a new tool: ${t.name} (${t.id}).` }) : null;
      return { ok: r.ok, tool: publicTool(t) };
    },
    'tools/test': async (b) => { const t = hub.tools.find((x) => x.id === b.id); if (!t) throw new Error('Unknown tool.'); const r = await hub.connect(t); t.checked = r.ok; if (r.ok) t.can = r.tools; hub.store.save(); hub.tellAll(); return { ok: r.ok, error: r.error }; },
    'tools/switch': (b) => { const t = hub.tools.find((x) => x.id === b.id); if (t) { t.on = !!b.on; hub.store.save(); hub.tellAll(); } },
    'tools/cancel': (b) => O.cancel(b.id),
    'tools/remove': (b) => { O.cancel(b.id); O.signOut(hub.tools.find((x) => x.id === b.id) || {}); hub.store.tools = hub.tools.filter((x) => x.id !== b.id); hub.store.save(); hub.tellAll(); },
    'quit': () => { setTimeout(() => shutdown(hub), 200); },
  };
}

// ---------------------------------------------------------------- the local web server

export async function startApp({ port = Number(process.env.DIRECTOR_PORT || 4747), window = true } = {}) {
  const hub = new Hub();
  const routes = api(hub);
  const read = (req, max) => new Promise((ok, no) => { const p = []; let n = 0; req.on('data', (c) => { n += c.length; if (n > max) { no(new Error('Too large.')); req.destroy(); } else p.push(c); }); req.on('end', () => ok(Buffer.concat(p).toString('utf8'))); req.on('error', no); });
  const json = (res, code, o) => res.writeHead(code, { 'Content-Type': 'application/json' }).end(JSON.stringify(o ?? {}));
  const file = (req, res, f, cache) => {
    let s; try { s = fs.statSync(f); } catch { return res.writeHead(404).end(); }
    if (!s.isFile()) return res.writeHead(404).end();
    const h = { 'Content-Type': TYPES[path.extname(f).toLowerCase()] || 'application/octet-stream', 'Cache-Control': cache ? 'private, max-age=31536000, immutable' : 'no-cache', 'X-Content-Type-Options': 'nosniff', 'Accept-Ranges': 'bytes' };
    if (/\.svg$/i.test(f)) h['Content-Security-Policy'] = "script-src 'none'";
    const m = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range || '');
    if (m && +m[1] < s.size) { const a = +m[1], b = m[2] ? Math.min(+m[2], s.size - 1) : s.size - 1; res.writeHead(206, { ...h, 'Content-Range': `bytes ${a}-${b}/${s.size}`, 'Content-Length': b - a + 1 }); return fs.createReadStream(f, { start: a, end: b }).pipe(res); }
    res.writeHead(200, { ...h, 'Content-Length': s.size }); fs.createReadStream(f).pipe(res);
  };
  const server = http.createServer(async (req, res) => {
    try {
      const here = [`127.0.0.1:${hub.port}`, `localhost:${hub.port}`];
      const url = new URL(req.url, 'http://x'); const p = decodeURIComponent(url.pathname);
      const far = hub.phone.far(req) && await hub.phone.let(req, res, p, url, read); if (res.headersSent) return;
      if (!far && !here.includes(req.headers.host)) return res.writeHead(403).end();
      if (far) return far.open ? file(req, res, path.join(WEB, path.basename(p)), false) : await serve(req, res, p, far);
      if (p.startsWith('/mcp/')) { // the CLIs
        const t = hub.tokens.get(p.slice(5)); if (!t || req.headers.origin) return res.writeHead(404).end();
        return await handleMcp(req, res, req.method === 'POST' ? await read(req, 2e7) : '', { name: 'studio', tools: t.studio.mcpTools(t.agent) });
      }
      if (p.startsWith('/tool/')) { // the CLIs, on their way to a tool the user signed in to
        const [, , key, id] = p.split('/'), t = hub.tokens.get(key), a = t?.agent && t.studio.s.agents.find((x) => x.id === t.agent);
        const tool = a && !req.headers.origin && a.tools.includes(id) && hub.tools.find((x) => x.id === id && x.auth && x.on !== false);
        if (!tool || !['GET', 'POST', 'DELETE'].includes(req.method)) return res.writeHead(404).end();
        return await O.relay(req, res, req.method === 'POST' ? await read(req, 5e7) : '', tool, () => hub.saveLogin());
      }
      // The browser comes back here after a sign-in. It has no key; the secret state in the address is what counts.
      if (p === '/signed-in' && req.method === 'GET') return res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'" }).end(O.comeBack(url.searchParams));
      // Everything else needs the key the app gave its own window. Other web pages can't get in.
      if (p === '/' && url.searchParams.get('key') === hub.key) return res.writeHead(302, { 'Set-Cookie': `director_${hub.port}=${hub.key}; HttpOnly; SameSite=Strict; Path=/`, Location: '/' }).end();
      if (req.headers.origin && !here.includes(req.headers.origin.replace(/^http:\/\//, ''))) return res.writeHead(403).end();
      const ok = (req.headers.cookie || '').split(/;\s*/).includes(`director_${hub.port}=${hub.key}`);
      if (!ok) { res.writeHead(p === '/' ? 200 : 403, { 'Content-Type': 'text/html; charset=utf-8' }); return res.end('<!doctype html><title>Director</title><body style="font:16px system-ui;background:#2b2b2b;color:#eee;display:grid;place-items:center;height:100vh;margin:0"><p>Director is running. Open it again with its own start file to get in.</p>'); }
      return await serve(req, res, p);
    } catch (e) { console.error(e); if (!res.headersSent) res.writeHead(500); res.end(); }
  });
  // For whoever has been let in: the window on this computer, or a paired phone.
  const serve = async (req, res, p, phone) => {
      if (p === '/api/events') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
        res.write(`data: ${JSON.stringify({ type: 'common', data: hub.common() })}\n\n`);
        if (phone) res.phone = phone.id; else if (!/Electron/.test(req.headers['user-agent'])) P.nameWindow(ROOT);
        hub.clients.add(res); const beat = setInterval(() => res.write(': \n\n'), 20000);
        req.on('close', () => { clearInterval(beat); hub.clients.delete(res); }); return;
      }
      if (p.startsWith('/api/')) {
        const f = routes[p.slice(5)]; if (!f || req.method !== 'POST') return json(res, 404, { error: 'Unknown request.' });
        if (!/^application\/json/.test(req.headers['content-type'] || '')) return json(res, 415, { error: 'JSON only.' });
        try { return json(res, 200, await f(JSON.parse(await read(req, 1.5e8) || '{}'), phone)); } catch (e) { return json(res, 400, { error: e.message }); }
      }
      if (p.startsWith('/media/')) { const [, , id, name] = p.split('/'); const s = hub.studios.get(id); return s && name ? file(req, res, path.join(s.media, path.basename(name)), true) : res.writeHead(404).end(); }
      const f = path.normalize(path.join(WEB, p === '/' ? 'index.html' : p));
      if (!f.startsWith(WEB + path.sep)) return res.writeHead(404).end();
      if (p === '/' || p === '/point.html') res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self' blob: data:; worker-src 'self' blob:; frame-ancestors 'none'");
      // On a phone it can become an app on the home screen.
      if (p === '/' && phone) return res.writeHead(200, { 'Content-Type': TYPES['.html'], 'Cache-Control': 'no-store' }).end(fs.readFileSync(f, 'utf8').replace('initial-scale=1"', 'initial-scale=1, viewport-fit=cover"').replace('</head>', '<link rel="manifest" href="/app.webmanifest" crossorigin="use-credentials">\n<link rel="apple-touch-icon" href="/phone.png">\n<meta name="mobile-web-app-capable" content="yes">\n<meta name="apple-mobile-web-app-capable" content="yes">\n<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">\n<meta name="theme-color" content="#0b0518">\n</head>'));
      return file(req, res, f, false);
  };
  await new Promise((ok, no) => { let n = 0; const go = (p) => { server.once('error', (e) => { if (e.code === 'EADDRINUSE' && n++ < 30) go(p + 1); else no(e); }); server.listen(p, '127.0.0.1', () => { server.removeAllListeners('error'); hub.port = server.address().port; ok(); }); }; go(port); });
  hub.server = server;
  hub.url = `http://127.0.0.1:${hub.port}/?key=${hub.key}`;
  writeJson(path.join(hub.store.dir, 'running.json'), { pid: process.pid, url: hub.url, version: VERSION });
  setInterval(() => { if (hub.clients.size && hub.busy()) hub.usage.refresh(); }, 60000).unref();
  sweep(null, hub.store.projects.map((p) => p.id)).catch((e) => console.error('temp files', e));
  if (hub.phone.on) hub.phone.start(true).catch(console.error);
  const monitor = setInterval(() => hub.refreshCapacity(), 10000).unref();
  server.once('close', () => clearInterval(monitor));
  const hardware = graphics().then((gpu) => { hub.gpu = gpu; hub.refreshCapacity(); });
  hub.checked = Promise.all([hub.refreshEngines(), hardware]).then(([engines]) => engines).catch(console.error);
  if (window) show(hub.url);
  return hub;
}

const show = (url) => openOwn(url, () => P.openWindow(url)) || P.openWindow(url);

async function shutdown(hub) {
  hub.phone.stayAwake(false);
  for (const s of hub.studios.values()) await s.close();
  fs.rmSync(path.join(hub.store.dir, 'running.json'), { force: true });
  process.exit(0);
}

// Starting it twice just brings up the window again. After an update the old version is closed first.
async function alreadyRunning() {
  const r = readJson(path.join(P.dataDir(), 'running.json'), null);
  if (!r?.url) return null;
  const knock = async () => { try { const x = await fetch(r.url, { redirect: 'manual', signal: AbortSignal.timeout(1500) }); return x.status === 302 ? x : null; } catch { return null; } };
  const x = await knock();
  if (!x || r.version === VERSION) return x && r.url;
  console.log('  Closing the older version. The crew goes on where it was.');
  const cookie = x.headers.get('set-cookie').split(';')[0];
  await fetch(new URL('/api/quit', r.url), { method: 'POST', headers: { 'Content-Type': 'application/json', cookie }, body: '{}' }).catch(() => {});
  for (let i = 0; i < 60; i++) { if (!await knock()) return null; await new Promise((k) => setTimeout(k, 500)); }
  throw new Error('An older Director is still running. Close its window, then start again.');
}

// Runs the app without a terminal. This one only waits until it is up.
async function startHidden() {
  const file = path.join(P.dataDir(), 'director.log'), run = path.join(P.dataDir(), 'running.json');
  fs.mkdirSync(P.dataDir(), { recursive: true }); fs.rmSync(run, { force: true });
  const out = fs.openSync(file, 'w');
  const child = spawn(process.execPath, [fileURLToPath(import.meta.url), ...process.argv.slice(2).filter((a) => a !== '--hidden')], { detached: true, windowsHide: true, stdio: ['ignore', out, out], cwd: ROOT });
  let dead = false; child.on('exit', () => { dead = true; }); child.on('error', () => { dead = true; }); child.unref();
  for (let i = 0; i < 80 && !dead; i++) { if (fs.existsSync(run)) return; await new Promise((k) => setTimeout(k, 250)); }
  throw new Error(`Director didn't start.\n${fs.readFileSync(file, 'utf8').slice(-1500)}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (Number(process.versions.node.split('.')[0]) < 22) throw new Error(`Director needs Node.js 22 or newer. This is ${process.version}. Get it from https://nodejs.org`);
    const url = await alreadyRunning();
    if (url) { show(url); setTimeout(() => process.exit(0), 500); }
    else if (process.argv.includes('--hidden')) { await startHidden(); process.exit(0); }
    else {
      const hub = await startApp({ window: !process.argv.includes('--no-window') });
      console.log(`Director ${VERSION} is running. If no window opened: ${hub.url}`);
      for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK']) try { process.on(sig, () => shutdown(hub)); } catch {}
      process.on('unhandledRejection', (e) => console.error(e));
      process.on('uncaughtException', (e) => console.error(e));
      const limit = Number(process.env.DIRECTOR_IDLE_MS || 600000); let since = Date.now();
      setInterval(() => { if (!hub.idle()) since = Date.now(); else if (Date.now() - since > limit) { console.log('Nobody is here. Closing.'); shutdown(hub); } }, Math.min(limit, 15000));
    }
  } catch (e) { console.error(`\n  ${e.message}\n`); process.exit(1); }
}
