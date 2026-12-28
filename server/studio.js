// One project: the Director, the crew, their copies of the project, pictures, and what the user sees.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { newId, readJson, writeJson } from './store.js';
import * as G from './git.js';
import { sendToCloud, runTurn, classify, ENGINES } from './engines.js';
import { makeImage } from './images.js';
import { cloudTurn, handIn, onGitHub, takePictures, PICTURES } from './cloud.js';
import { directorRole, crewRole, cloudRole, crewJob, newJob, QUIET, TEST_RULES, recap } from './prompts.js';
import { testSession } from './test-session.js';
import { directorTools, crewTools, commitOnly } from './studio-tools.js';
import { serverOf, hideBrowser, slug, CATALOG } from './toolbox.js';
import { runShell, childEnv } from './platform.js';
import { tempOf, tempEnv, dropProfiles, dropAll, sweep } from './temp.js';
import { Preview } from './preview.js';

const NAMES = ['Mira', 'Kato', 'Ines', 'Otto', 'Suri', 'Bram', 'Lena', 'Teo', 'Yuki', 'Nils', 'Zara', 'Ivo', 'Runa', 'Dario', 'Esme', 'Kofi', 'Tilda', 'Arlo', 'Noor', 'Vito', 'Hana', 'Milo', 'Freya', 'Sami'];
// Forward slashes and quotes, so that Node reads the path right on Windows and with spaces in it.
const GUARD = `${process.env.NODE_OPTIONS || ''} --require "${fileURLToPath(new URL('./guard.cjs', import.meta.url)).replace(/\\/g, '/')}"`.trim();
const BUSY = ['preparing', 'working'];
const IDLE_COPIES = 4;
const RETRY_DELAY = Number(process.env.DIRECTOR_RETRY_MS || 15000);
const CHECK_TIME = 15 * 60000; // for checking one merge; the CLIs give up on a tool after 20 minutes
const TEST_TIME = Number(process.env.DIRECTOR_CLOUD_TEST_MS || 10 * 60000);
const CONTINUE = 'You were interrupted before you finished. Look at the state of your work and continue where you left off, then give your final report.';

const said = (t) => `The Director says:\n${t}`;

export class Studio {
  constructor(hub, meta) {
    this.hub = hub; this.id = meta.id; this.path = meta.path;
    this.dir = hub.store.projectDir(meta.id);
    this.media = path.join(this.dir, 'media');
    fs.mkdirSync(this.media, { recursive: true });
    this.s = readJson(path.join(this.dir, 'state.json'), null) || {
      name: meta.name, branch: null, paused: false, autoPush: true, remote: null,
      commands: { setup: '', run: '', check: '', url: '' },
      director: { engine: hub.settings.directorEngine, session: null, fresh: true },
      agents: [], jobs: [], feed: [], inbox: [], media: [], plan: [], vision: '', usage: { claude: 0, codex: 0 },
    };
    this.s.name = meta.name;
    this.directorToken = hub.token(this, null);
    this.turns = new Map();   // agent id -> running turn
    this.logs = new Map();
    this.mergeQueue = []; this.mergeRun = false;
    this.merging = new Set(); // agents whose work is being checked and merged right now
    this.preview = new Preview(this);
    this.live = '';
    this.directorTurn = null; this.directorNow = null; this.testing = new Set();
    this.nudged = false; this.closed = false;
    this.recover();
  }

  // -------------------------------------------------------------- saving and telling the window

  save() { if (!this.saveTimer) this.saveTimer = setTimeout(() => this.flush(), 250); }
  flush() { clearTimeout(this.saveTimer); this.saveTimer = null; writeJson(path.join(this.dir, 'state.json'), this.s); }
  emit(type, data) { this.hub.broadcast({ project: this.id, type, data }); }
  post(item) {
    const it = { id: newId(10), ts: Date.now(), ...item };
    this.s.feed.push(it);
    if (this.s.feed.length > 1200) this.s.feed.splice(0, this.s.feed.length - 1000);
    this.save(); this.emit('feed', it);
    if (['ask', 'problem'].includes(it.kind)) this.hub.phone?.news(this, it);
    return it;
  }
  touch(item) { this.save(); this.emit('feed', item); }
  news(text, extra = {}) { return this.post({ kind: 'news', text, ...extra }); }
  agentChanged(a) { this.save(); this.emit('agent', this.agentView(a)); }
  changed() { this.save(); this.emit('project', this.head()); }

  agentView(a) {
    const { brief, notes, resume, jobs, jobNotes, next, ...v } = a;
    return { ...v, jobKey: `${jobs?.length || 0}/${jobNotes?.length || 0}/${next?.length || 0}`, waitingFor: a.status === 'queued' ? this.blocker(a) : null, playable: a.workspace !== 'read_only' && a.status !== 'dismissed' && a.turns > 0 && (a.status === 'merged' ? !!a.play : this.preview.can(a)) };
  }
  head() {
    const s = this.s;
    return {
      id: this.id, name: s.name, path: this.path, branch: s.branch, remote: s.remote, paused: s.paused, pausedWhy: s.pausedWhy || null,
      autoPush: s.autoPush, commands: s.commands, plan: s.plan, vision: s.vision, jobs: s.jobs, media: s.media, usage: s.usage, pushed: s.pushed || null,
      cloud: { on: !!s.cloud?.on, set: !!this.hub.store.cloud[this.id], ready: this.cloudReady(), problem: s.cloud?.problem || null, page: s.cloud?.page || null, testing: this.cloudTest || null, github: onGitHub(s.remote) },
      director: { engine: s.director.engine, model: s.director.model || this.hub.settings.directorModels[s.director.engine] || null, busy: !!this.directorTurn, now: this.directorNow, queued: s.inbox.length, limitedUntil: this.hub.limitedUntil(s.director.engine) },
      preview: this.preview.view(),
    };
  }
  view() { return { ...this.head(), feed: this.s.feed.slice(-400), wire: this.wire(), agents: this.s.agents.map((a) => this.agentView(a)), live: spoken(this.live) }; }

  // -------------------------------------------------------------- opening

  async open() {
    const s = this.s;
    // Direct with a CLI that is really there.
    const ok = (e) => this.hub.engines[e]?.installed && this.hub.engines[e].signedIn !== false, d = s.director;
    if (d.fresh && !ok(d.engine)) d.engine = ['claude', 'codex'].find(ok) || d.engine;
    s.branch ||= await G.branch(this.path);
    s.remote = await G.remote(this.path);
    this.sweepTemp();
    await this.fixIgnore().catch((e) => console.error('ignore rules', e));
    // Resumed CLI sessions can still have the original game-specific instructions.
    if ((s.knows || 0) < 3) {
      s.knows = 3;
      if (d.session) s.inbox.push({ from: 'studio', text: '[studio] Director now supports any kind of project. Keep the current brief and workflow. Match the crew, deliverables and checks to the goal. Only use concept art for visual decisions and playtesting for games. Use set_commands and let_user_play for runnable previews. Agents can use ready_to_play for their own previews. For other files, tell the user where to find them under Project folder.' });
    }
    this.changed();
  }
  async fixIgnore() {
    await G.locked(this.path, async () => {
      if (await G.branch(this.path) !== this.s.branch || !await G.fixIgnore(this.path)) return;
      await commitOnly(this, ['.gitignore'], 'Stop ignoring project folders named build, temp, logs or saved');
      this.news('Folders inside the project named build, temp, logs or saved are no longer left out');
    });
  }

  recover() {
    let lost = 0;
    for (const a of this.s.agents) if (BUSY.includes(a.status)) { a.half = !!a.session; a.status = 'queued'; a.resume = a.session ? CONTINUE : null; a.now = null; lost++; }
    for (const j of this.s.jobs) for (const i of j.items) if (i.status === 'working') { i.status = 'waiting'; lost++; }
    if (this.s.handling?.length) { this.s.inbox.unshift(...this.s.handling); this.s.handling = null; lost++; }
    if (lost && !this.s.paused) { this.s.paused = true; this.s.pausedWhy = 'restart'; }
  }

  begin(idea) {
    const facts = idea ? `The user described their project like this:\n\n${idea}` : 'The user has not said anything about their project yet.';
    this.tell(`[studio] This project was just opened in the app. ${facts}\n\nLook at what is already in the folder. Then write the user a greeting of one or two sentences, with what you found if the project isn't empty, and after that use ask_user for the first questions about their goal, intended audience or deliverable. Follow the user’s brief and what you find in the project.`);
  }

  async close() {
    this.closed = true;
    this.halt();
    this.preview.stopAll();
    this.flush();
  }

  // -------------------------------------------------------------- the Director

  tell(text, extra = {}) { this.s.inbox.push({ from: 'studio', text, ...extra }); this.save(); this.wake(); }
  // about and note come with a picture the user marked with the preview they had open.
  // Whatever the user says or answers also means: if someone waits for a limit, see whether it is still there.
  goOn() { for (const e of Object.keys(ENGINES)) if (this.hub.limitedUntil(e)) this.hub.recheck(e, true).catch((x) => console.error('limit', x)); }
  say(text, images = [], { about, note, extra = [] } = {}) {
    this.nudged = false;
    this.post({ kind: 'user', text, images: images.map((f) => path.basename(f)), ...(about ? { about } : {}) });
    this.s.inbox.push({ from: 'user', text: [text || (note ? '(no words, only the marks)' : ''), note].filter(Boolean).join('\n\n'), images: [...images, ...extra] });
    this.save(); this.goOn();
    if (this.s.paused && this.s.pausedWhy !== 'user') this.resume();
    this.wake(50);
  }
  point({ key, inside, text, picture, close }) {
    const r = !inside && this.preview.runs.get(key), one = (x) => { const who = (id) => id && this.s.agents.find((y) => y.id === id), a = who(x.agent), by = !a && who(x.from); return `${x.name}: ${a ? `the unmerged work of ${a.name} (${a.role}), in ${x.dir}${BUSY.includes(a.status) ? ', who is changing it right now' : ''}` : `the main version, in ${x.dir}${by ? `, started from the card of ${by.name} (${by.role})` : ''}`}${x.version ? `, at commit ${x.version}` : ''}${x.url ? `, opened at ${x.url}` : ''}`; };
    const what = inside ? 'They pointed at Director\'s own window, outside the preview.' : !r ? 'Nothing was started from Director, so use the picture to identify what was open.' : `They were previewing ${one(r)}`;
    this.say(text, [picture], { about: inside ? 'In Director' : r ? `Previewing ${r.name}` : 'Previewing', extra: close ? [close] : [], note: `[studio] The user marked this with Director's own pointing key. Their marks are the red lines in the picture${close ? '; the second picture is the marked part, larger' : ''}.\n${what}\nLook at the pictures first. Then give it to whoever made that version, with the path of the picture, what is wrong and where.` });
  }
  wake(delay = 1200) {
    if (this.closed) return;
    clearTimeout(this.wakeTimer);
    this.wakeTimer = setTimeout(() => this.direct().catch((e) => { console.error(e); this.post({ kind: 'problem', text: e.message }); }), delay);
    this.changed();
  }

  directorInstructions() {
    const set = this.hub.settings;
    const engines = Object.keys(ENGINES).filter((e) => set.use[e]).map((e) => `${e === 'codex' ? 'chatgpt' : e} (${e === 'claude' ? 'Claude CLI' : 'ChatGPT CLI, also paints pictures'})`).join(', ');
    return directorRole({ name: this.s.name, path: this.path, branch: this.s.branch, remote: this.s.remote, maxAgents: this.hub.localLimit ?? set.maxAgents, engines, access: set.access, mediaDir: this.media });
  }

  async direct() {
    const s = this.s, d = s.director;
    if (this.closed || s.paused || this.directorTurn || !s.inbox.length) return;
    if (this.hub.limitedUntil(d.engine)) return;
    const items = s.inbox.splice(0);
    s.handling = items;
    let prompt = items.map((i) => i.from === 'user'
      ? `The user says:\n${i.text || '(sent pictures)'}${i.images?.length ? `\n\nPictures they attached:\n${i.images.map((f) => `- ${f}`).join('\n')}` : ''}`
      : i.text).join('\n\n---\n\n');
    const taking = d.fresh && s.feed.some((f) => f.kind === 'director');
    if (taking) prompt = `${this.recap()}\n\n---\n\n${prompt}`;
    if (d.cut) { prompt = `[studio] Your last turn was cut short.\n\n---\n\n${prompt}`; d.cut = false; }

    const before = this.workCount();
    const turn = runTurn({
      engine: d.engine, cwd: this.path, env: tempEnv(tempOf(this.id, 'director')), prompt, session: d.session, instructions: this.directorInstructions(),
      model: this.hub.settings.directorModels[d.engine] || '', effort: this.hub.settings.directorEffort,
      patience: 25, only: ['Read', 'Glob', 'Grep', 'WebSearch', 'WebFetch'], readOnly: true, access: 'guarded',
      servers: { studio: { url: this.hub.mcpUrl(this.directorToken) } },
      addDirs: d.engine === 'claude' ? [this.media, this.crewDir()].filter((p) => fs.existsSync(p)) : [],
      images: d.engine === 'codex' ? items.flatMap((i) => i.images || []) : [],
    }, (e) => this.heard(e));
    this.directorTurn = turn; this.directorNow = 'Thinking';
    this.changed();
    const r = await turn.done;
    this.directorTurn = null; this.directorNow = null; this.setLive(''); this.hub.spent();
    s.handling = null;
    if (r.usage) s.usage[d.engine] += r.usage.output;
    if (this.closed) { s.inbox.unshift(...items); return this.flush(); }

    if (r.stopped) { // paused, or the user cut in
      if (s.paused) s.inbox.unshift(...items); else d.cut = true;
    } else if (!r.ok) {
      s.inbox.unshift(...items);
      if (d.session && /no conversation found|session.{0,20}not found|no rollout found|thread.{0,20}not found/i.test(r.error || '')) { d.session = null; d.fresh = true; }
      else {
        const c = classify(r.error);
        if (c.kind === 'limit') this.hub.limit(d.engine, r.resetAt || c.resetAt, r.error);
        else if (c.kind === 'auth') { this.hub.authProblem(d.engine); s.paused = true; s.pausedWhy = 'auth'; this.post({ kind: 'problem', text: `The ${ENGINES[d.engine].label} CLI isn't signed in, so the Director can't work.`, action: 'signin', engine: d.engine }); }
        else if (c.kind === 'passing' && (d.tries = (d.tries || 0) + 1) <= 3) { setTimeout(() => this.wake(), RETRY_DELAY * d.tries); return this.changed(); }
        else { d.tries = 0; s.paused = true; s.pausedWhy = 'error'; this.post({ kind: 'problem', text: `The Director stopped with an error: ${r.error}`, action: 'resume' }); }
      }
    } else {
      d.session = r.session; d.fresh = false; d.tries = 0;
      this.maybeNudge(before); this.quiet();
    }
    if (this.nextDirector && !r.stopped) {
      const n = this.nextDirector, same = n.engine === d.engine; this.nextDirector = null;
      this.hub.setDirector(n.engine, n.model);
      this.tell(`[studio] ${same ? 'You now run on the model the user asked for.' : 'The user asked for you to direct.'} Tell them in one short line that you are here, then carry on with the work.`);
    }
    this.changed(); this.tick();
    if (s.inbox.length) this.wake();
  }

  heard(e) {
    const d = this.s.director;
    if (e.type === 'session') { d.session = e.id; d.fresh = false; this.save(); }
    else if (e.type === 'model') { d.model = e.model; this.changed(); }
    else if (e.type === 'text_start') this.setLive('');
    else if (e.type === 'delta') this.setLive(this.live + e.text);
    else if (e.type === 'text') { this.setLive(''); const t = spoken(e.text); if (t) this.post({ kind: 'director', text: t }); }
    else if (e.type === 'tool') { this.directorNow = directorDoing(e); this.note(e); this.changed(); }
    else if (e.type === 'thinking') { this.directorNow = 'Thinking'; this.changed(); }
  }
  setLive(t) {
    this.live = t;
    if (this.liveTimer) return;
    this.liveTimer = setTimeout(() => { this.liveTimer = null; this.emit('live', spoken(this.live)); }, 60);
  }

  // Nothing is going on any more and no question is open: the user would want to know.
  quiet() {
    const s = this.s, last = s.feed.findLast((f) => ['director', 'ask', 'problem', 'user'].includes(f.kind));
    if (s.inbox.length || last?.kind !== 'director' || s.feed.some((f) => f.kind === 'ask' && f.status === 'open') || s.agents.some((a) => BUSY.includes(a.status) || a.status === 'queued') || s.jobs.some((j) => j.items.some((i) => ['waiting', 'working'].includes(i.status)))) return;
    this.hub.phone?.news(this, last);
  }

  // If everything is quiet but the plan isn't finished, the Director gets one push to go on.
  workCount() { return this.s.agents.length + this.s.jobs.length + this.s.feed.filter((f) => f.kind === 'ask').length + this.s.agents.reduce((n, a) => n + (a.turns || 0) + (a.merges || 0), 0); }
  maybeNudge(before) {
    const s = this.s;
    if (this.workCount() !== before) { this.nudged = false; return; }
    const active = s.agents.some((a) => BUSY.includes(a.status) || a.status === 'queued') || s.jobs.some((j) => j.items.some((i) => ['waiting', 'working'].includes(i.status)));
    const open = s.feed.some((f) => f.kind === 'ask' && f.status === 'open');
    const left = s.plan.flatMap((m) => m.tasks || []).filter((t) => t.status !== 'done');
    if (active || open || s.inbox.length || !left.length || this.nudged) return;
    this.nudged = true;
    this.tell(`[studio] Nobody is working, nothing is waiting for the user, and the plan still has open tasks: ${left.slice(0, 8).map((t) => t.title).join('; ')}. Carry on with the plan. If you really need something from the user first, ask with ask_user.`);
  }

  interrupt() { if (this.directorTurn) this.directorTurn.stop(); }
  switchDirector(engine) {
    if (!ENGINES[engine]) return;
    const d = this.s.director;
    if (this.directorTurn) this.directorTurn.stop();
    Object.assign(d, { engine, model: null, session: null, fresh: true, cut: false, tries: 0 });
    this.news(`${ENGINES[engine].label} is the Director now.`);
    if (this.s.pausedWhy && this.s.pausedWhy !== 'user') { this.s.paused = false; this.s.pausedWhy = null; }
    this.changed(); this.wake();
  }
  recap() {
    const talk = this.s.feed.filter((f) => ['user', 'director', 'ask'].includes(f.kind)).slice(-30)
      .map((f) => f.kind === 'ask' ? `(card shown: ${f.title}${f.answerText ? `; the user answered: ${f.answerText}` : '; not answered yet'})` : `${f.kind === 'user' ? 'User' : 'Director'}: ${f.text}`).join('\n').slice(-12000);
    return recap({ vision: this.s.vision, plan: this.planText(), team: this.teamText(), talk });
  }

  // -------------------------------------------------------------- pause

  halt() {
    if (this.directorTurn) this.directorTurn.stop();
    for (const t of this.turns.values()) t.stop();
  }
  pause() { this.s.paused = true; this.s.pausedWhy = 'user'; this.halt(); this.news(this.s.agents.some((a) => a.where === 'cloud' && a.cloud?.turn) ? 'Paused. People in the cloud still finish their current job; it waits there until you continue.' : 'Paused. Nobody is working until you continue.'); this.changed(); }
  resume() {
    this.s.paused = false; this.s.pausedWhy = null; this.changed();
    this.tick(); this.pumpImages(); this.wake(50);
  }

  // -------------------------------------------------------------- the crew

  crewDir() { return `${this.path}.crew`; }
  find(name) {
    const n = String(name || '').trim().toLowerCase();
    const a = [...this.s.agents].reverse().find((x) => x.id === n || x.name.toLowerCase() === n || slug(x.name) === slug(n));
    if (!a) throw new Error(`There is no agent called "${name}". The crew: ${this.s.agents.filter((x) => x.status !== 'dismissed').map((x) => x.name).join(', ') || 'nobody yet'}.`);
    return a;
  }

  // ---- the cloud. Same crew, but the work happens on Anthropic's computers; see cloud.js.
  cloudReady() { return !!(this.s.cloud?.on && !this.s.cloud.problem && this.hub.store.cloud[this.id] && onGitHub(this.s.remote) && !this.hub.settings.apiKeys); }
  whyNotCloud(a) {
    if (!this.cloudReady()) return this.s.cloud?.problem || 'the cloud is not set up for this project';
    if (a.engine !== 'claude') return 'only Claude agents can run there';
    if (a.tools?.length) return 'outside tools only work on this computer';
    if (a.workspace === 'main_folder') return 'the main folder is on this computer';
    return null;
  }

  recruit({ name, role, brief, engine, model, effort, tools = [], workspace = 'own_copy', where, inside_agent, after = [] }) {
    const set = this.hub.settings;
    let e = { chatgpt: 'codex', gpt: 'codex', codex: 'codex', claude: 'claude' }[String(engine || '').toLowerCase()];
    if (!e || !set.use[e]) e = ['claude', 'codex'].find((x) => set.use[x] && !this.hub.limitedUntil(x)) || (set.use.claude ? 'claude' : 'codex');
    const known = this.hub.tools.filter((t) => t.on !== false);
    const use = tools.map((t) => {
      const hit = known.find((k) => k.id === slug(t) || k.name.toLowerCase() === String(t).toLowerCase());
      if (!hit) throw new Error(`The tool "${t}" is not connected. Connected: ${known.map((k) => k.id).join(', ') || 'none'}. Use request_tool to ask the user for it, or recruit without it.`);
      return hit.id;
    });
    const deps = after.map((x) => this.find(x).id);
    const inside = inside_agent ? this.find(inside_agent) : null;
    const taken = new Set(this.s.agents.map((a) => a.name.toLowerCase()));
    let n = String(name || '').trim().slice(0, 24);
    if (!n || taken.has(n.toLowerCase())) n = NAMES.find((x) => !taken.has(x.toLowerCase())) || `Agent ${this.s.agents.length + 1}`;
    const id = newId(6);
    const a = {
      id, name: n, role: cap(role.trim().slice(0, 80)), brief, engine: e, model: model || set.models[e] || '', effort: effort || '', tools: use,
      workspace: inside ? 'read_only' : workspace, inside: inside?.id || null, after: deps, color: this.s.agents.length % 8,
      status: 'queued', now: null, createdAt: Date.now(), turns: 0, tokens: 0, notes: [], jobNotes: [], jobs: [], next: [], changes: null, report: null,
    };
    if (a.workspace === 'own_copy') { a.branch = `crew/${slug(n)}-${id.slice(0, 4)}`; a.dir = path.join(this.crewDir(), `${slug(n)}-${id.slice(0, 4)}`); }
    else a.dir = inside ? inside.dir : this.path;
    a.where = where === 'computer' || this.whyNotCloud(a) ? 'computer' : 'cloud';
    if (a.where === 'cloud') { a.branch ||= `crew/${slug(n)}-${id.slice(0, 4)}`; a.cloud = {}; }
    this.s.agents.push(a);
    this.news(`${n} joined as ${a.role}`, { agent: a.id, type: 'joined' });
    this.agentChanged(a); this.tick();
    return a;
  }

  // Why a queued agent can't start yet, in words the user can read. null = it can.
  blocker(a) {
    if (this.s.paused) return 'Paused';
    if (this.merging.has(a.id)) return 'Earlier work is going into the project';
    const until = this.hub.limitedUntil(a.engine);
    if (until) return `${ENGINES[a.engine].label} limit until ${new Date(until).toLocaleString([], { ...(new Date(until).toDateString() === new Date().toDateString() ? {} : { weekday: 'short' }), hour: '2-digit', minute: '2-digit' })}`;
    const wait = a.after.map((id) => this.s.agents.find((x) => x.id === id)).filter((x) => x && !['merged', 'reported', 'dismissed'].includes(x.status));
    if (wait.length) return `Waiting for ${wait.map((x) => x.name).join(' and ')}`;
    const busy = this.s.agents.filter((x) => x !== a && BUSY.includes(x.status));
    if (a.workspace === 'main_folder') { const m = busy.find((x) => x.workspace === 'main_folder'); if (m) return `${m.name} is using the main folder`; }
    if (a.inside) { const t = this.s.agents.find((x) => x.id === a.inside && (BUSY.includes(x.status) || x.status === 'queued')); if (t) return `Waiting for ${t.name}`; }
    for (const id of a.tools) if (this.hub.tools.find((t) => t.id === id)?.oneFolder) { const u = this.hub.toolUser(id, a.id); if (u) return `${u} is using ${id}`; }
    const cloud = a.where === 'cloud';
    if (cloud) {
      if (busy.filter((x) => x.where === 'cloud').length >= this.hub.settings.maxCloud) return 'Waiting for a free place in the cloud';
    } else {
      const used = this.hub.settings.autoAgents && this.hub.localBusy ? this.hub.localBusy(a) : busy.filter((x) => x.where !== 'cloud').length;
      if (used >= (this.hub.localLimit ?? this.hub.settings.maxAgents)) return 'Waiting for a free place';
    }
    return null;
  }

  tick() {
    if (this.closed || this.s.paused) return;
    for (const a of this.s.agents) if (a.status === 'queued' && !(a.retryAt > Date.now()) && !this.blocker(a)) {
      a.status = 'preparing'; a.now = 'Getting ready';
      this.work(a).catch((e) => { console.error(e); this.fail(a, e.message); });
    }
    for (const a of this.s.agents) if (a.status === 'queued') this.emit('agent', this.agentView(a));
  }

  async ensureCopy(a) {
    if (a.workspace !== 'own_copy') return false;
    if (fs.existsSync(path.join(a.dir, '.git'))) return false;
    await G.locked(this.path, async () => {
      const has = (await G.branches(this.path)).includes(a.branch);
      if (has) await G.addExisting(this.path, a.dir, a.branch);
      else await G.addWorktree(this.path, a.dir, a.branch, this.s.branch);
    });
    if (!a.base) a.base = await G.head(a.dir);
    a.bare = a.where === 'cloud'; // nothing installed here yet; prepare() does it when someone needs it
    return true;
  }

  // Brings the latest project version into an agent's copy, then puts back undone work they are to repair.
  // Remembers what clashed: a.conflicts have markers for the agent to fix, a.clashes need choose_version.
  async update(a) {
    let c = await G.catchUp(a.dir, this.s.branch);
    if (c.pending) return c;
    // Markers that were sent back once and are still there stay on the list.
    const old = await G.leftoverMarkers(a.dir, a.conflicts || []);
    const failed = (x) => { a.conflicts = [...new Set([...old, ...(x.conflicts || [])])]; a.clashes = [...(a.clashes || []).filter((o) => !(x.clashes || []).some((n) => n.file === o.file)), ...(x.clashes || [])]; a.unresolved = a.conflicts.length > 0; };
    failed(c);
    while (c.ok && a.restore?.length) {
      c = await G.bringBack(a.dir, a.restore[0]);
      if (c.ok || c.conflicts) { a.restore.shift(); failed(c); }
    }
    return c;
  }
  conflictNotes(a, c) {
    const out = [];
    if (c.ok) return out;
    if (a.conflicts?.length) out.push(`The project moved on while you were away. Your copy now has the latest version, but these files changed in both places and contain conflict markers (<<<<<<<, =======, >>>>>>>). Fix them first, keeping both intentions, and remove every marker: ${a.conflicts.join(', ')}`);
    if (a.clashes?.length) out.push(`These files also changed in both places and can't be mixed line by line: ${a.clashes.map((x) => x.file).join(', ')}. The project's version is in ${this.path}. The Director chooses which one stays. Unless your job says otherwise, leave them as they are and say in your report what is special about yours.`);
    if (c.error) out.push(`The latest version of the project could not be brought into your copy, so it may be out of date. Say so in your report. Git said: ${c.error}`);
    return out;
  }

  // What the Director added to the current job. People hired before 1.8.1 have it only in their log.
  notesOf(a) { return a.jobNotes || this.logOf(a.id).filter((l) => l.type === 'message').map((l) => ({ ts: l.ts, text: /The Director says:\n([\s\S]*)/.exec(l.text)?.[1] })).filter((n) => n.text); }

  // The next job becomes the current one; the one before is kept with its report.
  startJob(a) {
    const n = a.next.shift();
    (a.jobs ||= []).push({ role: a.role, brief: a.brief, notes: this.notesOf(a), report: a.report, doneAt: a.report ? a.doneAt : null });
    if (a.jobs.length > 20) a.jobs.shift();
    a.brief = n.brief; if (n.role) a.role = n.role; a.jobNotes = []; a.report = null; a.unsent = true;
    this.news(`${a.name} has a new job${n.role ? ` as ${n.role}` : ''}`, { agent: a.id });
  }

  async work(a) {
    if (a.next?.length && !a.resume && !a.unsent) this.startJob(a);
    this.agentChanged(a);
    const cloud = a.where === 'cloud';
    // Their job was sent before Director closed or paused. They went on meanwhile, so just listen again.
    if (cloud && a.resume && a.session && a.cloud?.turn) return this.runCloud(a, { attach: true });
    const fresh = await this.ensureCopy(a);
    if (this.closed) return;
    if (cloud && a.workspace === 'own_copy' && a.turns > 0) await this.fromCloud(a);
    const notes = a.notes.splice(0);
    // Also for a copy that was just made again: its branch may be far behind the project.
    if (a.workspace === 'own_copy' && !a.resume && (a.turns > 0 || a.after.length)) {
      const c = await G.locked(this.path, async () => {
        if (!(await G.conflictFiles(a.dir)).length) await G.commitAll(a.dir, `${cap(a.role)}: unfinished\n\nAgent: ${a.name} (${ENGINES[a.engine].label})`);
        return this.update(a);
      });
      notes.push(...this.conflictNotes(a, c));
    }
    if ((fresh || a.bare) && !cloud && this.s.commands.setup) {
      a.bare = false;
      a.now = 'Installing what the project needs'; this.agentChanged(a);
      const r = await runShell(this.s.commands.setup, { cwd: a.dir, timeout: 1200000 });
      if (r.code !== 0) notes.push(`The project's setup command (${this.s.commands.setup}) failed in your copy:\n${r.out.slice(-1500)}`);
    }
    if (this.s.paused || this.closed || a.status !== 'preparing') { if (a.status === 'preparing') { a.status = 'queued'; a.notes.unshift(...notes); this.agentChanged(a); } return; }

    if (cloud) return this.runCloud(a, { notes });
    const inside = a.inside && this.s.agents.find((x) => x.id === a.inside);
    const tools = a.tools.map((id) => this.hub.tools.find((t) => t.id === id)).filter(Boolean);
    const others = this.s.agents.filter((x) => x !== a && BUSY.includes(x.status) && x.workspace !== 'read_only').map((x) => `  - ${x.name}: ${x.role}`).join('\n');
    const hidden = this.hub.settings.hiddenTests !== false;
    const instructions = crewRole({ hidden, agent: a, project: { name: this.s.name }, readOnly: a.workspace === 'read_only', mainFolder: a.workspace === 'main_folder', inside: inside?.name, team: others, tools: tools.map((t) => { const tip = CATALOG.find((c) => c.id === t.id)?.tip; return tip ? `${t.name} (${tip})` : t.name; }).join(', ') });
    const first = !a.session;
    const job = a.unsent ? newJob({ brief: a.brief, vision: this.s.vision }) : null;
    const prompt = first ? crewJob({ brief: a.brief, vision: this.s.vision, notes: this.startNotes(a, notes) })
      // After an interruption it must be clear which of several jobs is meant.
      : [a.resume, a.resume && a.jobs?.length && !job ? `Your job right now:\n${a.brief}` : null, job, ...notes].filter(Boolean).join('\n\n') || CONTINUE;
    const quiet = first ? '' : '\n\n' + TEST_RULES + (hidden ? '\n' + QUIET : '');
    a.resume = null; a.unsent = false; a.half = true; a.status = 'working'; a.now = 'Reading the job'; a.startedAt = Date.now(); a.turns++;
    this.log(a, first || job ? 'job' : 'message', first || job ? a.brief : prompt);
    this.agentChanged(a);

    const servers = Object.fromEntries(tools.map((t) => [t.id, t.auth ? { url: this.hub.toolUrl(this.hub.token(this, a.id), t.id) } : hidden ? hideBrowser(serverOf(t)) : serverOf(t)]));
    servers.studio = { url: this.hub.mcpUrl(this.hub.token(this, a.id)) };
    const tmp = tempEnv(tempOf(this.id, a.id));
    const tests = testSession(tmp.TEMP);
    const env = { ...tmp, ...tests.env, NODE_OPTIONS: GUARD, DIRECTOR_VISIBLE_TESTS: hidden ? '0' : '1', ...(hidden ? { BROWSER: 'none', HEADLESS: '1' } : {}) };
    for (const server of Object.values(servers)) if (server.command) server.env = { ...server.env, ...env };
    const turn = runTurn({
      engine: a.engine, cwd: a.dir, prompt: prompt + quiet, env, session: a.session, instructions, model: a.model, effort: a.effort,
      access: this.hub.settings.access, readOnly: a.workspace === 'read_only', servers, addDirs: a.engine === 'claude' ? [this.media] : [],
    }, (e) => {
      if (e.type === 'thinking' || (e.type === 'tool' && /^(edit|multiedit|write|apply_patch)$/i.test(e.name))) tests.interrupt();
      this.crewHeard(a, e);
    });
    this.turns.set(a.id, turn);
    const r = await turn.done;
    try {
      const evidence = await tests.finish();
      if (evidence) {
        this.log(a, 'tool', evidence);
        if (r.ok) r.text += '\n\n' + evidence;
      }
    } catch (e) { r.ok = false; r.error = e.message; }
    this.turns.delete(a.id); this.hub.spent(); this.cleanTemp(a);
    a.now = null; a.spent = (a.spent || 0) + (Date.now() - a.startedAt);
    if (r.session) a.session = r.session;
    if (r.usage) { a.tokens += r.usage.output; this.s.usage[a.engine] += r.usage.output; }
    await this.settle(a, r, prompt, notes);
    this.tick();
  }

  // Brings what they pushed into the copy on this computer.
  async fromCloud(a) {
    const f = await G.fetchBranch(a.dir, a.branch);
    if (f.ok) await G.locked(a.dir, () => G.takeBranch(a.dir, a.branch));
    else if (!f.missing) throw new Error(`GitHub can't be reached, so ${a.name}'s work from the cloud isn't here yet: ${f.error}`);
  }

  async runCloud(a, { attach, notes = [] }) {
    const { hub } = this, task = hub.store.cloud[this.id], tester = a.workspace === 'read_only';
    let text = '', undo = () => {};
    if (!attach) {
      if (!task || !onGitHub(this.s.remote)) { this.leaveCloud(a, 'the cloud is not set up for this project', notes); return this.tick(); }
      a.now = 'Sending the project to the cloud'; this.agentChanged(a);
      const inside = a.inside && this.s.agents.find((x) => x.id === a.inside);
      if (tester) { await G.pushLane(this.path, inside ? inside.branch : this.s.branch, a.branch); a.cloud.last = (await G.git(this.path, ['rev-parse', inside ? inside.branch : this.s.branch])).out.trim(); }
      else {
        // Conflict markers travel too: fixing them is part of the job. saveWork checks that they are gone.
        await G.locked(a.dir, () => G.commitAll(a.dir, `Bring in the latest project version\n\nAgent: ${a.name} (${ENGINES[a.engine].label})`));
        const r = await G.push(a.dir, a.branch); if (!r.ok) throw new Error(`GitHub didn't take ${a.name}'s branch, which the cloud needs: ${r.error}`);
        a.cloud.last = await G.head(a.dir);
      }
      if (this.s.paused || this.closed || a.status !== 'preparing') { if (a.status === 'preparing') { a.status = 'queued'; a.notes.unshift(...notes); this.agentChanged(a); } return; }
      a.cloud.turn = newId(8);
      const c = this.s.commands, first = !a.session, job = a.unsent ? newJob({ brief: a.brief, vision: this.s.vision }) : null, end = handIn(a.branch, a.cloud.turn);
      const others = this.s.agents.filter((x) => x !== a && BUSY.includes(x.status) && x.workspace !== 'read_only').map((x) => `  - ${x.name}: ${x.role}`).join('\n');
      const role = first && cloudRole({ agent: a, project: { name: this.s.name }, branch: a.branch, main: this.s.branch, tester, team: others, pictures: PICTURES, handIn: end,
        commands: [['setup', 'Prepare a fresh copy'], ['run', 'Start the project'], ['check', 'Test the project']].filter(([k]) => c[k]).map(([k, t]) => `- ${t}: ${c[k]}`).join('\n') });
      const say = first ? crewJob({ brief: a.brief, notes: this.startNotes(a, notes) }) : [job, ...notes].filter(Boolean).join('\n\n') || CONTINUE;
      text = first ? `${role}\n\n${say}` : `First get the latest version: ${tester ? `git fetch origin ${a.branch} && git checkout -B ${a.branch} origin/${a.branch}` : `commit what you have, then git pull --no-rebase origin ${a.branch}`}\n\n${say}\n\n${end}`;
      const was = { unsent: a.unsent, half: a.half };
      undo = () => { Object.assign(a, was); a.turns--; a.cloud.turn = null; a.notes.unshift(...notes); };
      this.log(a, first || job ? 'job' : 'message', first || job ? a.brief : say);
      a.unsent = false; a.turns++; a.startedAt = Date.now();
    }
    a.resume = null; a.half = true; a.status = 'working'; a.now = attach ? 'Working in the cloud' : 'Starting in the cloud'; this.agentChanged(a);
    const turn = cloudTurn({ dir: tester ? this.path : a.dir, branch: a.branch, session: a.session, ...task, text, on: a.cloud, attach }, (e) => {
      if (e.type === 'saved') { if (a.now === 'Starting in the cloud') a.now = 'Working in the cloud'; this.agentChanged(a); }
      else if (e.type === 'silent') this.post({ kind: 'problem', text: `${a.name} hasn't sent anything from the cloud for over an hour. The session may be waiting for an answer from you, or your Claude limit is used up.`, action: 'open', url: a.cloud.page });
      else this.crewHeard(a, e);
    });
    this.turns.set(a.id, turn);
    let r = await turn.done;
    this.turns.delete(a.id); this.hub.spent();
    a.now = null; a.spent = (a.spent || 0) + (Date.now() - a.startedAt);
    if (r.session) a.session = r.session;
    if (r.unsent && a.status !== 'dismissed') {
      if (r.setup) { undo(); this.cloudProblem(r.error); this.leaveCloud(a, r.error); return this.tick(); }
      if (r.later) { undo(); a.status = 'queued'; a.retryAt = Date.now() + r.later; this.log(a, 'error', r.error); setTimeout(() => this.tick(), r.later + 50); return this.agentChanged(a); }
      if (/archived/i.test(r.error)) r.error = `Session not found: ${r.error}`;
      if (!/session.{0,20}not found/i.test(r.error)) undo(); // it never got the message
    }
    if (r.ok) {
      a.cloud.turn = null;
      try { if (tester) r.text += await this.cloudPictures(a); else await this.fromCloud(a); }
      catch (e) { r = { ok: false, session: a.session, error: `${a.name} finished in the cloud, but the work could not be brought to this computer. ${e.message}` }; }
    }
    await this.settle(a, r, text, notes);
    this.tick();
  }
  async cloudPictures(a) {
    const l = await takePictures(this.path, a.branch, this.media);
    for (const p of l) this.addMedia(p.file, { label: p.name, title: `From ${a.name}`, from: a.name, kind: 'screenshot' });
    return l.length ? `\n\nTheir pictures:\n${l.map((p) => `- ${p.name}: ${p.file}`).join('\n')}` : '';
  }
  cloudProblem(why) {
    if (this.s.cloud) this.s.cloud.problem = why;
    this.post({ kind: 'problem', text: `The cloud doesn't take jobs any more: ${why} Everyone works on this computer until it is fixed under Settings.`, action: 'cloud' });
    this.changed();
  }
  // Nobody gets stuck because of the cloud: they do the job here instead.
  leaveCloud(a, why, notes = []) {
    a.where = 'computer'; a.session = null; a.cloud = null; a.resume = null; a.status = 'queued'; a.notes.unshift(...notes);
    this.log(a, 'error', `Moved to this computer: ${why}`); this.agentChanged(a);
  }
  // Tries the whole way once: start someone, get their report from GitHub, send a follow-up, get the next one.
  async testCloud() {
    if (this.cloudTest) return;
    const step = (t) => { this.cloudTest = t; this.changed(); }, end = (problem, page) => { this.cloudTest = null; Object.assign(this.s.cloud, { problem, page: page || null }); if (!problem) this.s.cloud.on = true; this.changed(); };
    this.s.cloud ||= { on: false }; const branch = `crew/cloud-test-${newId(4)}`, on = {};
    let session, sent = false;
    const round = async (text) => {
      on.turn = newId(8);
      const t = cloudTurn({ dir: this.path, branch, session, ...this.hub.store.cloud[this.id], on, text: `This is only a test of the connection. Don't read the project and don't change anything. ${session ? '' : `Run git fetch origin ${branch} && git checkout -B ${branch} origin/${branch} first. `}Hand in a report that just says: The cloud works.\n\n${handIn(branch, on.turn)}` }, (e) => { if (e.type === 'saved' && !sent) { sent = true; step('A cloud agent started. Waiting for its answer on GitHub'); } });
      const late = setTimeout(() => { on.late = true; t.stop(); }, TEST_TIME), r = await t.done; clearTimeout(late); session = r.session || session;
      if (r.ok) return null;
      return on.late ? 'The cloud agent started, but nothing arrived on GitHub in ten minutes. Open its page to see why. Usually Claude is not allowed to write to this repository yet, or the cloud task has another repository.' : r.error;
    };
    try {
      step('Sending a test branch to GitHub');
      on.last = await G.head(this.path); await G.pushLane(this.path, on.last, branch);
      let bad = await round(); if (bad) return end(bad, on.page);
      step('The answer arrived. Trying a follow-up message');
      bad = await round(); if (bad) return end(on.late ? 'Starting works, but the follow-up message got no answer in ten minutes. Open its page to see why.' : `Starting works, but follow-up messages don't: ${bad}`, on.page);
      const was = this.s.cloud.on; end(null);
      this.news('The cloud works. New Claude agents work there from now on');
      if (!was) this.tell('[studio] Agents can now run in the cloud, so they no longer slow down the user\'s computer. New Claude agents without outside tools go there by themselves; choose with `where` in recruit. They see only what is in the project, so save approved pictures into it first. People already on the crew stay on the computer. Nothing needs to be done now.');
      this.tick();
    } catch (e) { end(e.message, on.page); }
    finally { G.dropRemote(this.path, branch).catch(() => {}); }
  }
  askCloud(a, text) { return sendToCloud(a.session, text); }

  // Installs what the project needs in a copy that so far only held files from the cloud.
  async prepare(a) {
    if (!a.bare || !this.s.commands.setup || !fs.existsSync(a.dir)) return;
    await G.locked(`prepare ${a.dir}`, async () => { if (a.bare && (await runShell(this.s.commands.setup, { cwd: a.dir, timeout: 900000 })).code === 0) { a.bare = false; this.save(); } });
  }

  // For someone who starts without any memory: everything said about this job, and what they already finished.
  startNotes(a, notes) {
    const told = this.notesOf(a).map((n) => said(n.text));
    const before = (a.jobs || []).filter((j) => j.report).slice(-5).map((j) => `- ${firstLine(j.report)}`);
    return [...(before.length ? [`You already finished these jobs in this project; don't do them again:\n${before.join('\n')}`] : []), ...notes.filter((n) => !told.includes(n)), ...told].join('\n\n');
  }

  crewHeard(a, e) {
    if (e.type === 'session') { a.session = e.id; this.save(); return; }
    if (e.type === 'model') { a.runs = e.model; this.agentChanged(a); return; }
    if (e.type === 'ready') { const down = (e.servers || []).filter((s) => s.status === 'failed'); if (down.length) this.log(a, 'error', `Could not reach: ${down.map((s) => s.name).join(', ')}`); return; }
    if (e.type === 'tool') { a.now = e.label; this.log(a, 'tool', e.label, e.detail); }
    else if (e.type === 'text') this.log(a, 'text', e.text);
    else if (e.type === 'tool_error') { this.log(a, 'error', e.text); return; }
    else if (e.type === 'thinking') { if (a.now === 'Thinking') return; a.now = 'Thinking'; }
    else return;
    this.agentChanged(a);
  }

  async settle(a, r, prompt, notes = []) {
    if (a.status === 'dismissed') return;
    if (this.closed || (r.stopped && this.s.paused)) { a.status = 'queued'; a.resume = a.session ? CONTINUE : null; if (!a.session && prompt) a.turns--; return this.agentChanged(a); }
    if (r.stopped) {
      if (a.cutIn) { a.cutIn = false; a.status = 'queued'; return this.agentChanged(a); }
      a.status = 'stopped'; this.news(`${a.name} was stopped`, { agent: a.id, type: 'stopped' }); return this.agentChanged(a);
    }
    if (!r.ok) {
      if (a.session && /no conversation found|session.{0,20}not found|no rollout found|thread.{0,20}not found/i.test(r.error || '')) {
        a.session = null; a.status = 'queued'; const told = this.notesOf(a).map((n) => said(n.text));
        a.notes.unshift('You may have started on this before, but the conversation was lost. The files in your folder show what is already done.', ...notes.filter((n) => !told.includes(n) && !a.notes.includes(n))); return this.agentChanged(a);
      }
      const c = classify(r.error);
      this.log(a, 'error', r.error);
      if (c.kind === 'limit') {
        a.status = 'queued'; a.resume = a.session ? CONTINUE : null;
        this.hub.limit(a.engine, r.resetAt || c.resetAt, r.error);
        return this.agentChanged(a);
      }
      if (c.kind === 'passing' && (a.tries = (a.tries || 0) + 1) <= 3) {
        a.status = 'queued'; a.resume = a.session ? CONTINUE : null; a.retryAt = Date.now() + RETRY_DELAY * a.tries;
        setTimeout(() => this.tick(), RETRY_DELAY * a.tries + 50); return this.agentChanged(a);
      }
      if (c.kind === 'auth') this.hub.authProblem(a.engine, this);
      return this.fail(a, r.error);
    }
    a.tries = 0; a.half = false; a.report = r.text; a.doneAt = Date.now();
    const saved = await this.saveWork(a);
    if (a.notes.length || a.next?.length) { a.status = 'queued'; return this.agentChanged(a); }
    const inside = a.inside && this.s.agents.find((x) => x.id === a.inside);
    if (a.workspace === 'read_only') {
      a.status = 'reported';
      this.news(`${a.name} finished ${inside ? `checking ${inside.name}'s work` : 'looking'}`, { agent: a.id, type: 'done' });
      this.tell(`[studio] ${a.name} (${a.role}) reports${inside ? ` on ${inside.name}'s unmerged work` : ''}:\n\n${r.text}`);
    } else {
      const n = a.changes?.files.length || 0;
      a.status = a.workspace === 'main_folder' ? 'merged' : 'delivered';
      this.news(`${a.name} finished`, { agent: a.id, type: 'done' });
      this.tell(`[studio] ${a.name} (${a.role}) finished and reports:\n\n${r.text}\n\n(${n ? `${n} file${n > 1 ? 's' : ''} changed, +${a.changes.added} -${a.changes.removed}` : 'No files changed'}. ${a.workspace === 'main_folder' ? 'This was done in the main folder, so it is already in the project.' : 'Not in the project yet: check it, then merge_work or send notes.'}${saved})`);
    }
    this.agentChanged(a);
  }

  async saveWork(a) {
    if (a.workspace === 'read_only') return '';
    let note = '';
    if (a.conflicts?.length) {
      const left = await G.leftoverMarkers(a.dir, a.conflicts);
      if (left.length) note = ` Conflict markers are still in: ${left.join(', ')}. Send ${a.name} back to finish that before merging.`;
      a.unresolved = left.length > 0; a.conflicts = left;
    }
    if (a.clashes?.length) note += ` ${this.clashText(a)}`;
    try {
      await G.locked(a.workspace === 'main_folder' ? this.path : a.dir, async () => {
        const start = a.workspace === 'main_folder' ? await G.head(this.path) : null;
        const c = await G.commitAll(a.dir, `${cap(a.role)}: ${firstLine(a.report)}\n\nAgent: ${a.name} (${ENGINES[a.engine].label})`);
        if (c.skipped?.length) note += ` Not saved because they are over 95 MB and GitHub would refuse them: ${c.skipped.join(', ')}. Make them smaller or set up Git LFS.`;
        if (a.workspace === 'main_folder') { a.changes = await G.diffStat(this.path, start); if (c.committed) { a.sha = c.sha; a.merges = (a.merges || 0) + 1; this.pushSoon(); } }
        else a.changes = await G.diffStat(a.dir, this.s.branch);
      });
    } catch (e) { note += ` Saving the work failed: ${e.message}`; }
    return note;
  }

  fail(a, error) {
    a.status = 'failed'; a.now = null; a.error = String(error).slice(0, 1500);
    this.log(a, 'error', a.error);
    this.news(`${a.name} ran into a problem`, { agent: a.id, type: 'failed' });
    this.tell(`[studio] ${a.name} (${a.role}, ${ENGINES[a.engine].label}) stopped with an error:\n${a.error}\n\nTheir files so far are kept. You can send them on with message_agent or give the job to someone else.`);
    this.agentChanged(a);
  }

  messageAgent(name, message, interrupt, bringBack, isJob, role) {
    const a = this.find(name);
    if (a.status === 'dismissed') throw new Error(`${a.name} was dismissed. Recruit someone new.`);
    if (bringBack) {
      if (!a.undone?.length) throw new Error(`Nothing ${a.name} made was undone, so there is nothing to bring back. Send the message without bring_back.`);
      if (BUSY.includes(a.status)) throw new Error(`${a.name} is still working. Bring the undone work back when they have reported.`);
      // The last one undone comes back first, as with any pile.
      a.restore = [...a.undone].reverse(); a.undone = [];
    }
    // Someone whose work is in the project or reported has nothing left to correct, so what comes next is a new job.
    if (isJob ?? ['merged', 'reported'].includes(a.status)) {
      a.next ||= []; a.next[interrupt ? 'unshift' : 'push']({ brief: message, role: role?.trim() ? cap(role.trim().slice(0, 80)) : null });
      if (!BUSY.includes(a.status) && !a.resume && !a.unsent) this.startJob(a);
    } else { a.jobNotes = this.notesOf(a); a.jobNotes.push({ ts: Date.now(), text: message }); a.notes.push(said(message)); }
    if (BUSY.includes(a.status)) {
      if (interrupt && this.turns.has(a.id)) { a.cutIn = true; this.turns.get(a.id).stop(); return `${a.name} was interrupted and continues with your message.`; }
      return `${a.name} is still working and gets this as soon as the current step ends.`;
    }
    if (a.status !== 'queued') { a.status = 'queued'; a.error = null; a.retryAt = 0; a.tries = 0; }
    this.agentChanged(a); this.tick();
    return a.status === 'queued' ? `${a.name} has it and starts when possible (${this.blocker(a) || 'soon'}).` : `${a.name} is on it.`;
  }

  stopAgent(name) {
    const a = this.find(name);
    this.stopCloud(a);
    if (this.turns.has(a.id)) this.turns.get(a.id).stop();
    else if (['queued', 'preparing'].includes(a.status)) { a.status = 'stopped'; this.agentChanged(a); }
    return a;
  }

  clashText(a) {
    return `${a.name} and the project both changed ${a.clashes.map((x) => x.file).join(', ')}, and such files can't be mixed. Compare the project's version (in ${this.path}) with ${a.name}'s (in ${a.dir}), then decide each one with choose_version. If both hold something the user needs, have an agent build one that has it all first.`;
  }

  async chooseVersion(name, file, keep) {
    const a = this.find(name), want = String(file).replace(/\\/g, '/');
    if (BUSY.includes(a.status)) throw new Error(`${a.name} is still working. Choose when they have reported.`);
    const c = a.clashes?.find((x) => x.file === want);
    if (!c) throw new Error(`There is nothing to choose for ${file}. ${a.clashes?.length ? `Still open: ${a.clashes.map((x) => x.file).join(', ')}.` : `${a.name} has no clashing files.`}`);
    return G.locked(this.path, async () => {
      await G.chooseVersion(a.dir, c, keep === 'game' ? this.s.branch : null);
      a.clashes = a.clashes.filter((x) => x !== c);
      // Files with markers in them are still the agent's to finish; until then nothing is committed.
      if (!a.clashes.length && !a.unresolved) await G.commitAll(a.dir, `${cap(a.role)}: bring in the latest project version\n\nAgent: ${a.name} (${ENGINES[a.engine].label})`);
      this.agentChanged(a);
      const next = a.clashes.length ? `Still to choose: ${a.clashes.map((x) => x.file).join(', ')}.` : a.unresolved ? `${a.name} still has to fix ${a.conflicts.join(', ')}.` : 'You can merge now.';
      return `${keep === 'game' ? "The project's" : `${a.name}'s`} version of ${want} stays. ${next}`;
    });
  }

  // Merging. Everything that is ready at the same time goes in together after one check of the whole, so that six
  // finished jobs don't mean six full test runs. What arrives during a check waits and forms the next group.
  mergeWork(name, summary, despite) {
    const a = this.find(name);
    if (a.workspace !== 'own_copy') throw new Error(`${a.name} did not work in a separate copy, so there is nothing to merge.`);
    if (this.merging.has(a.id)) throw new Error(`${a.name}'s work is already on its way into the project.`);
    this.mergeable(a); this.merging.add(a.id);
    return new Promise((ok, no) => {
      const end = (f) => (v) => { this.merging.delete(a.id); this.agentChanged(a); f(v); setTimeout(() => this.tick(), 0); };
      this.mergeQueue.push({ a, summary, despite: String(despite || '').trim(), until: Date.now() + CHECK_TIME, ok: end(ok), no: end(no) });
      this.mergeAll();
    });
  }
  async mergeAll() {
    if (this.mergeRun) return;
    this.mergeRun = true;
    try {
      while (this.mergeQueue.length) {
        await new Promise((r) => setTimeout(r, 200)); // several calls made at once arrive one after another
        const l = this.mergeQueue.splice(0), alone = l.filter((e) => e.despite), group = l.filter((e) => !e.despite);
        for (let i = 0; i < group.length; i += 8) await this.mergeGroup(group.slice(i, i + 8));
        for (const e of alone) await this.mergeOne(e);
      }
    } finally { this.mergeRun = false; }
  }
  async mergeOne(e) { try { e.ok(await this.checkAndMerge(e.a, e.summary, e.despite, e.until)); } catch (x) { e.no(x); } }
  mergeMessage(a, summary, more = '') { return `${summary}\n\nAgent: ${a.name}, ${a.role} (${ENGINES[a.engine].label})${more}`; }

  async mergeGroup(group, round = 1) {
    if (group.length < 2 || !this.s.commands.check) { for (const e of group) await this.mergeOne(e); return; }
    let left = group; // whoever has no answer yet
    const done = (e, f, v) => { left = left.filter((x) => x !== e); e[f](v); };
    try {
      for (const e of group) {
        try {
          this.mergeable(e.a);
          if (!await G.locked(this.path, () => this.combine(e.a))) { if (e.a.status !== 'queued') e.a.status = 'merged'; done(e, 'ok', `${e.a.name} has nothing new to merge.`); }
        } catch (x) { done(e, 'no', x); }
      }
      if (left.length < 2) return await this.mergeGroup(left);
      const dir = path.join(this.crewDir(), 'together'), joined = [], later = [];
      const { base, fresh } = await G.locked(this.path, () => G.cleanTree(this.path, dir, this.s.branch));
      for (const e of left) {
        e.stat = await G.diffStat(this.path, base, e.a.branch);
        const r = await G.merge(dir, e.a.branch, this.mergeMessage(e.a, e.summary));
        // Two in this group clash: the later one goes after the others, and then its maker gets to fix it.
        if (r.ok) { e.sha = r.sha; joined.push(e); } else later.push(e);
      }
      if (joined.length < 2) { const l = [...joined, ...later]; left = []; for (const e of l) await this.mergeOne(e); return; }
      const until = Math.min(...joined.map((e) => e.until));
      if (until - Date.now() < 60000) throw new Error('Not merged: there was no time left to check it. Merge it again.');
      const bad = await this.check(dir, until, fresh);
      if (this.closed) throw new Error('Director is closing. Nothing was merged.');
      if (bad) { // someone in here breaks it: try the halves
        left = []; const half = Math.ceil(joined.length / 2);
        await this.mergeGroup(joined.slice(0, half)); await this.mergeGroup([...joined.slice(half), ...later]); return;
      }
      const moved = await G.locked(this.path, async () => {
        if (await G.head(this.path) !== base) return true;
        for (const e of joined) this.mergeable(e.a);
        await G.forward(this.path, joined.at(-1).sha);
      });
      if (moved) { left = []; if (round < 4) return await this.mergeGroup([...joined, ...later], round + 1); for (const e of [...joined, ...later]) await this.mergeOne(e); return; }
      const names = joined.map((e) => e.a.name);
      for (const e of joined) done(e, 'ok', this.merged(e.a, e.summary, { sha: e.sha, stat: e.stat }) + ` The check passed, once for ${names.join(', ')} together.`);
      if (later.length) { left = []; await this.mergeGroup(later); }
    } catch (x) { for (const e of [...left]) done(e, 'no', x); }
  }

  // What happens after work went in, alone or in a group.
  merged(a, summary, { sha, stat }) {
    a.changes = stat; a.sha = sha; a.merges = (a.merges || 0) + 1; a.mergedAt = Date.now(); (a.shas ||= []).push(sha);
    if (a.status !== 'queued') a.status = 'merged'; // someone who already has a next job keeps it
    this.news(summary, { agent: a.id, type: 'merged', sha });
    this.agentChanged(a); this.pushSoon(); this.emit('history', null); this.tidy().catch(() => {});
    return `Merged. ${a.name}'s work is in the project now (${sha.slice(0, 7)}).`;
  }
  mergeable(a) {
    if (a.status === 'dismissed') throw new Error(`${a.name} was dismissed.`);
    if (BUSY.includes(a.status)) throw new Error(`${a.name} is still working. Wait for the report.`);
    if (a.status === 'queued' && a.half) throw new Error(`${a.name} is in the middle of the job and goes on by themselves (${this.blocker(a) || 'soon'}). Wait for the report.`);
    if (a.unresolved) throw new Error(`${a.name}'s files still contain conflict markers (${a.conflicts.join(', ')}). Send them back to fix that first.`);
    if (a.clashes?.length) throw new Error(`Not merged; the main version is untouched. ${this.clashText(a)}`);
    const m = this.s.agents.find((x) => x.workspace === 'main_folder' && BUSY.includes(x.status));
    if (m) throw new Error(`${m.name} is working in the main folder right now. Merge after ${m.name} finishes.`);
  }

  // One job alone: put together and checked in the agent's own copy, so the main version only ever gets what passed.
  async checkAndMerge(a, summary, despite, until) {
    this.mergeable(a);
    if (this.s.commands.check && until - Date.now() < 60000) throw new Error('Not merged: there was no time left to check it. Merge it again.');
    for (let round = 1; ; round++) {
      const base = await G.locked(this.path, () => this.combine(a));
      if (!base) { if (a.status !== 'queued') a.status = 'merged'; this.agentChanged(a); return `${a.name} has nothing new to merge.`; }
      const bad = await this.checkCopy(a, until);
      if (this.closed) throw new Error('Director is closing. Nothing was merged.');
      if (bad && !despite) throw new Error(`Not merged; the main version is untouched. With ${a.name}'s work in it, the project fails its check (${this.s.commands.check}):\n${bad}\n\nSend ${a.name} back with this. If the check command itself is wrong, correct it with set_commands.`);
      const done = await G.locked(this.path, async () => {
        if (await G.head(this.path) !== base) return null; // the project changed during the check
        this.mergeable(a);
        const stat = await G.diffStat(this.path, this.s.branch, a.branch);
        const r = await G.merge(this.path, a.branch, this.mergeMessage(a, summary, bad ? `\nMerged although the check failed: ${despite}` : ''));
        if (!r.ok) throw new Error(`Not merged; the main version is untouched. Git said: ${r.blocked || `it clashes in ${r.conflicts.join(', ')}`}\nIf files in the main folder have unsaved changes, save_main_folder keeps them as their own step. They may be the user's own edits.`);
        return { ...r, stat };
      });
      if (!done) { if (round >= 4) throw new Error('Not merged: the project kept changing while it was being checked. Try again.'); continue; }
      const said = this.merged(a, summary, done);
      if (bad) this.news(`The project's own check fails with this change. The Director merged it anyway: ${despite.slice(0, 200)}`);
      const big = await G.bigFiles(a.dir).catch(() => []);
      return `${said}${this.s.commands.check ? bad ? ' The check fails, so have it repaired next.' : ' The check passed.' : ' It was not checked, because there is no check command yet. Set one with set_commands.'}${big.length ? ` Left out because they are over 95 MB: ${big.join(', ')}.` : ''}`;
    }
  }

  // Puts the latest project version into the agent's copy. Returns the project's version it was combined with, or null if there is nothing to merge.
  async combine(a) {
    const on = await G.branch(this.path);
    if (on !== this.s.branch) throw new Error(`The main folder is on the branch "${on}", but this project works on "${this.s.branch}". The user may have switched it. Ask them before going on.`);
    if (fs.existsSync(a.dir)) await G.commitAll(a.dir, `${cap(a.role)}\n\nAgent: ${a.name} (${ENGINES[a.engine].label})`);
    const left = await G.unmerged(this.path, a.branch, this.s.branch);
    if (left === null) throw new Error(`Not merged; the main version is untouched. Git could not compare ${a.name}'s work with the project. The work is safe on the branch ${a.branch}. Try again.`);
    if (!left) return null;
    if (!fs.existsSync(a.dir)) { await G.addExisting(this.path, a.dir, a.branch); if (this.s.commands.setup) await runShell(this.s.commands.setup, { cwd: a.dir, timeout: CHECK_TIME }); }
    const c = await this.update(a);
    if (c.ok) return G.head(this.path);
    this.agentChanged(a);
    if (a.conflicts?.length) throw new Error(`Not merged: ${a.name}'s work and the current project changed the same places in ${a.conflicts.join(', ')}. The main version is untouched. ${a.name}'s copy now has both versions with conflict markers in those files. Use message_agent to have ${a.name} resolve them (say which intention matters), then merge again.${a.clashes.length ? ` ${this.clashText(a)}` : ''}`);
    if (a.clashes?.length) throw new Error(`Not merged; the main version is untouched. ${this.clashText(a)}`);
    throw new Error(`Not merged; the main version is untouched. The latest project version could not be brought into ${a.name}'s copy. Git said: ${c.error || 'an earlier merge there is not finished'}`);
  }

  // Runs the project's check on the combined version. Returns what went wrong, or null.
  async checkCopy(a, until) {
    if (!this.s.commands.check) return null;
    await this.prepare(a);
    return this.check(a.dir, until);
  }
  async check(dir, until, fresh) {
    const { check, setup } = this.s.commands;
    const go = (cmd) => this.shell(cmd, { cwd: dir, timeout: Math.max(1000, until - Date.now()) });
    if (fresh && setup) await go(setup);
    let r = await go(check);
    // The project may need something new since this copy was prepared.
    if (r.code !== 0 && setup && !fresh && until - Date.now() > 60000 && (await go(setup)).code === 0) r = await go(check);
    return r.code === 0 ? null : r.out.trim().slice(-4000) || `It ended with code ${r.code}.`;
  }

  // Waiting can be stopped here; the agent itself has to be asked.
  stopCloud(a) {
    if (a.where !== 'cloud' || !a.session || !a.cloud?.turn) return;
    a.cloud.turn = null;
    this.askCloud(a, 'Stop working on this job now. Commit and push what you have, then end your turn. You do not need to hand in a report.').then((r) => { if (!r.ok) this.log(a, 'error', `The cloud agent could not be told to stop: ${r.error}`); }).catch(() => {});
  }

  async dismiss(name) {
    const a = this.find(name);
    if (this.merging.has(a.id)) throw new Error(`${a.name}'s work is going into the project right now. Try again after that.`);
    this.stopCloud(a);
    if (this.turns.has(a.id)) this.turns.get(a.id).stop();
    if (a.where === 'cloud' && a.workspace === 'own_copy' && a.turns && fs.existsSync(a.dir)) await this.fromCloud(a).catch((e) => this.log(a, 'error', e.message));
    const was = a.status;
    a.status = 'dismissed'; a.now = null;
    let left = 0, kept = '';
    if (a.workspace === 'own_copy' && a.branch) {
      if (fs.existsSync(a.dir)) {
        await new Promise((r) => setTimeout(r, BUSY.includes(was) ? 1500 : 0));
        // What can't be saved exists only in this folder, so then the folder stays.
        try { const c = await G.commitAll(a.dir, `${cap(a.role)}: unfinished\n\nAgent: ${a.name}`); if (c.skipped.length) kept = `it has files over 95 MB that can't be saved: ${c.skipped.join(', ')}`; }
        catch (e) { kept = `saving it failed: ${e.message}`; }
      }
      await G.locked(this.path, async () => {
        left = await G.unmerged(this.path, a.branch, this.s.branch);
        this.preview.stop(a.id);
        if (!kept) await G.removeWorktree(this.path, a.dir);
        // Only when git says for certain that everything is in the project.
        if (left === 0 && !kept) await G.git(this.path, ['branch', '-D', a.branch], { check: false });
      });
    }
    // Their branch on GitHub was only for the way to the cloud and back. With unmerged work it stays.
    if (a.where === 'cloud' && a.turns && left === 0 && !kept) G.dropRemote(this.path, a.branch).catch(() => {});
    this.news(`${a.name} left the crew`, { agent: a.id, type: 'left' });
    this.agentChanged(a); this.tick(); this.cleanTemp(a);
    return `${a.name} left.${left === null ? ` Git could not tell whether all their work is in the project, so it is kept on the branch ${a.branch}.` : left ? ` Their unmerged work is kept on the branch ${a.branch}.` : ''}${kept ? ` Their folder ${a.dir} was not removed, because ${kept}` : ''}`;
  }

  // Tests get a temp folder that lasts as long as they do.
  async shell(cmd, o) {
    const id = `test-${newId(6)}`, dir = tempOf(this.id, id); this.testing.add(id);
    try { return await runShell(cmd, { ...o, env: childEnv(tempEnv(dir)) }); }
    finally { this.testing.delete(id); dropAll(dir).catch(() => {}); }
  }
  // A moment later, because browsers take a second to close.
  cleanTemp(a) { setTimeout(() => (a.status === 'dismissed' ? dropAll : dropProfiles)(tempOf(this.id, a.id)).catch(() => {}), 3000).unref(); }
  // What people who left, or finished over a day ago, still have lying around.
  sweepTemp() {
    const old = (a) => a.status === 'dismissed' || (['merged', 'reported'].includes(a.status) && Date.now() - (a.mergedAt || a.doneAt || 0) > 864e5);
    return sweep(this.id, ['director', ...this.testing, ...this.s.agents.filter((a) => !old(a)).map((a) => a.id)]).catch((e) => console.error('temp files', e));
  }

  // Merged agents keep their session, but not their folder; it comes back if they get a new job.
  async tidy() {
    this.sweepTemp();
    const idle = this.s.agents.filter((a) => a.status === 'merged' && a.workspace === 'own_copy' && fs.existsSync(a.dir)).sort((x, y) => (y.mergedAt || 0) - (x.mergedAt || 0));
    for (const a of idle.slice(IDLE_COPIES)) await G.locked(this.path, async () => { if (a.status === 'merged' && !this.preview.runs.has(a.id) && fs.existsSync(a.dir) && !(await G.bigFiles(a.dir)).length) await G.removeWorktree(this.path, a.dir); });
  }

  // -------------------------------------------------------------- GitHub

  pushSoon() {
    if (!this.s.autoPush || !this.s.remote) return;
    clearTimeout(this.pushTimer);
    this.pushTimer = setTimeout(() => this.push().catch((e) => console.error(e)), 2500);
  }
  async push() {
    return G.locked(this.path, async () => {
      this.s.remote = await G.remote(this.path);
      if (!this.s.remote) throw new Error('This project is not on GitHub yet.');
      let r = await G.push(this.path, this.s.branch);
      if (!r.ok && /(non-fast-forward|fetch first|rejected)/i.test(r.error) && !/protected|GH0|large file/i.test(r.error)) {
        await G.git(this.path, ['fetch', 'origin', this.s.branch], { check: false, timeout: 600000 });
        const m = await G.merge(this.path, `origin/${this.s.branch}`, `Bring in changes from GitHub`);
        if (m.ok) r = await G.push(this.path, this.s.branch);
        else r = { ok: false, error: m.conflicts ? `GitHub has changes that clash with the local version in: ${m.conflicts.join(', ')}` : m.blocked };
      }
      this.s.pushed = { ok: r.ok, ts: Date.now(), error: r.error };
      if (!r.ok && this.lastPushError !== r.error) { this.lastPushError = r.error; this.post({ kind: 'problem', text: `GitHub didn't accept the latest version: ${r.error}`, action: 'push' }); }
      if (r.ok) this.lastPushError = null;
      this.changed();
      return r;
    });
  }

  // -------------------------------------------------------------- files the user sees

  addMedia(file, { label, title, from, kind }) {
    const ext = path.extname(file).toLowerCase();
    const id = newId(10);
    const name = `${slug(title || 'file')}-${slug(label || path.basename(file, ext))}-${id.slice(0, 5)}${ext}`;
    const inMedia = path.dirname(path.resolve(file)) === path.resolve(this.media);
    if (!inMedia) fs.copyFileSync(file, path.join(this.media, name));
    const m = { id, file: inMedia ? path.basename(file) : name, label: label || '', title: title || '', from: from || 'Director', kind: kind || mediaKind(ext), ts: Date.now() };
    this.s.media.push(m);
    this.changed();
    return m;
  }

  // Agents and the Director may only show or copy files from the project, the crew's copies, or this project's media.
  resolveFile(p, base = this.path) {
    const f = path.resolve(base, String(p || ''));
    const real = fs.existsSync(f) ? fs.realpathSync(f) : f;
    const inside = (root) => { try { const r = path.relative(fs.realpathSync(root), real); return r && !r.startsWith('..') && !path.isAbsolute(r); } catch { return false; } };
    if (![this.path, this.crewDir(), this.media].some(inside)) throw new Error(`${p} is outside this project.`);
    if (!fs.existsSync(f) || !fs.statSync(f).isFile()) throw new Error(`There is no file at ${p}.`);
    return f;
  }

  ask(card) { return this.post({ kind: 'ask', status: 'open', ...card }); }

  answer(id, a) {
    const c = this.s.feed.find((f) => f.id === id && f.kind === 'ask');
    if (!c || c.status !== 'open') return;
    c.status = 'answered'; c.answer = a;
    const note = a.note?.trim();
    let t;
    if (c.type === 'question') {
      t = c.questions.map((q, i) => { const x = a.answers?.[i] || {}; const v = [...(x.picked || []).map((k) => q.options[k]?.label), x.text?.trim()].filter(Boolean); return `${q.question}\n-> ${v.join('; ') || '(no answer, your call)'}`; }).join('\n');
    } else if (c.type === 'show') {
      const at = (st) => c.items.filter((_, i) => a.marks?.[i] === st).map((i) => `${i.label} (${path.join(this.media, i.file)})`).join(', ');
      t = c.ask === 'approve' ? (a.approved ? 'Approved.' : 'Wants changes.') : [at('yes') && `Picked: ${at('yes')}`, at('no') && `Crossed out: ${at('no')}`].filter(Boolean).join('\n') || 'Picked none of them.';
      for (const [i, it] of c.items.entries()) if (a.marks?.[i] === 'yes' || (c.ask === 'approve' && a.approved)) { const m = this.s.media.find((x) => x.file === it.file); if (m) m.approved = true; }
    } else if (c.type === 'tool') t = a.connected ? `${c.tool} is connected now. Agents can use it as "${a.connected}".` : 'The user skipped this. Work without it.';
    if (note) t = `${t}\nTheir words: ${note}`;
    c.answerText = t;
    this.touch(c); this.changed(); this.nudged = false;
    if (this.s.paused && this.s.pausedWhy !== 'user') this.resume();
    this.s.inbox.push({ from: 'studio', text: `[studio] The user answered the card "${c.title}":\n${t}` });
    this.save(); this.goOn(); this.wake(50);
  }

  // -------------------------------------------------------------- pictures

  makeImages({ title, pictures, references = [], transparent }) {
    const refs = references.map((r) => this.resolveFile(r));
    const job = { id: newId(8), title, refs, transparent: !!transparent, ts: Date.now(), items: pictures.map((p) => ({ id: newId(6), label: p.label, prompt: p.description, status: 'waiting' })) };
    this.s.jobs.push(job);
    if (this.s.jobs.length > 80) this.s.jobs.splice(0, this.s.jobs.length - 80);
    this.news(`Painting ${pictures.length === 1 ? 'a picture' : `${pictures.length} pictures`}: ${title}`, { type: 'paint', job: job.id });
    this.changed(); this.pumpImages();
    return job;
  }
  pumpImages() {
    if (this.closed || this.s.paused || this.hub.limitedUntil('codex')) return;
    for (const job of this.s.jobs) for (const it of job.items) {
      if (it.status !== 'waiting') continue;
      if (this.hub.painting >= this.hub.settings.imageJobs) return;
      this.paint(job, it).catch((e) => { it.status = 'failed'; it.error = e.message; this.jobDone(job); });
    }
  }
  async paint(job, it) {
    it.status = 'working'; this.hub.painting++; this.changed();
    const t = makeImage({ project: this.id, prompt: it.prompt, references: job.refs, transparent: job.transparent, model: this.hub.settings.models.codex, out: path.join(this.media, `${slug(job.title)}-${slug(it.label)}-${it.id}`) });
    const r = await t.done;
    this.hub.painting--; this.hub.spent();
    if (r.usage) this.s.usage.codex += r.usage.output;
    if (r.ok) { it.status = 'done'; it.file = path.basename(r.file); this.addMedia(r.file, { label: it.label, title: job.title, from: 'ChatGPT', kind: 'image' }); }
    else {
      const c = classify(r.error);
      if (this.closed) it.status = 'waiting';
      else if (c.kind === 'limit') { it.status = 'waiting'; this.hub.limit('codex', r.resetAt || c.resetAt, r.error); }
      else if (c.kind === 'passing' && (it.tries = (it.tries || 0) + 1) <= 2) { it.status = 'waiting'; }
      else { if (c.kind === 'auth') this.hub.authProblem('codex', this); it.status = 'failed'; it.error = String(r.error).slice(0, 500); }
    }
    this.changed(); this.hub.pumpImages(); this.jobDone(job);
  }
  jobDone(job) {
    if (job.reported || job.items.some((i) => ['waiting', 'working'].includes(i.status))) return this.changed();
    job.reported = true;
    this.tell(`[studio] The pictures for "${job.title}" are ready:\n${job.items.map((i) => `- ${i.label}: ${i.status === 'done' ? path.join(this.media, i.file) : `failed (${i.error})`}`).join('\n')}\n\nLook at each one yourself before showing the good ones with show_user.`);
  }

  // -------------------------------------------------------------- words for the Director

  planText() { return this.s.plan.map((m) => `## ${m.title}${m.goal ? `\n${m.goal}` : ''}\n${(m.tasks || []).map((t) => `- [${{ done: 'x', doing: '~' }[t.status] || ' '}] ${t.title}${t.who ? ` (${t.who})` : ''}`).join('\n')}`).join('\n\n'); }
  teamText() {
    return this.s.agents.filter((a) => a.status !== 'dismissed').slice(-40).map((a) => {
      const st = { queued: `waiting to start (${this.blocker(a) || 'next'})`, preparing: 'getting ready', working: `working for ${mins(Date.now() - a.startedAt)}: ${a.now || 'thinking'}`, delivered: 'finished, waiting for your review', merged: 'merged, free for a new job', reported: 'reported', failed: `failed: ${a.error?.slice(0, 160)}`, stopped: 'stopped' }[a.status];
      return `- ${a.name} (${a.role}, ${a.engine === 'codex' ? 'chatgpt' : 'claude'}${a.where === 'cloud' ? ', in the cloud' : ''}): ${st}`;
    }).join('\n');
  }

  // The Director's own steps, so that it can be checked later what it did.
  note(e) { fs.mkdirSync(path.join(this.dir, 'logs'), { recursive: true }); fs.appendFile(path.join(this.dir, 'logs', 'director.jsonl'), JSON.stringify({ ts: Date.now(), type: 'tool', name: e.name, text: e.label, detail: e.detail }) + '\n', () => {}); }
  log(a, type, text, detail) {
    const e = { ts: Date.now(), type, text: String(text || '').slice(0, 8000), ...(detail ? { detail } : {}) };
    const l = this.logOf(a.id); l.push(e); if (l.length > 600) l.splice(0, 200);
    fs.mkdirSync(path.join(this.dir, 'logs'), { recursive: true });
    fs.appendFile(path.join(this.dir, 'logs', `${a.id}.jsonl`), JSON.stringify(e) + '\n', () => {});
    this.emit('log', { agent: a.id, entry: e });
  }
  wire() {
    return this.s.agents.filter((a) => [...BUSY, 'delivered', 'reported'].includes(a.status)).slice(-12)
      .flatMap((a) => this.logOf(a.id).slice(-15).map((e) => ({ agent: a.id, ts: e.ts, type: e.type, text: e.text.slice(0, 300) }))).sort((x, y) => x.ts - y.ts).slice(-60);
  }
  logOf(id) {
    if (!this.logs.has(id)) {
      let l = [];
      try { l = fs.readFileSync(path.join(this.dir, 'logs', `${path.basename(id)}.jsonl`), 'utf8').trim().split('\n').slice(-500).map((x) => JSON.parse(x)); } catch {}
      this.logs.set(id, l);
    }
    return this.logs.get(id);
  }

  mcpTools(agentId) {
    if (!agentId) return directorTools(this);
    const a = this.s.agents.find((x) => x.id === agentId);
    return a ? crewTools(this, a) : [];
  }
}

// The Director ends turns the user needn't hear about with [quiet].
const spoken = (t) => { const x = String(t || '').replace(/\s*\[quiet\]\s*$/i, '').trim(); return /^(no response requested\.?|\[q?u?i?e?t?)$/i.test(x) ? '' : x; };
const mins = (ms) => { const m = Math.round(ms / 60000); return m < 1 ? 'less than a minute' : m === 1 ? '1 minute' : `${m} minutes`; };
const firstLine = (t) => { const l = String(t || '').split('\n').map((x) => x.replace(/[*#_`>-]/g, '').replace(/^\s*done\b[:\s]*/i, '').trim()).find((x) => x.length > 3) || 'work'; return l.length > 72 ? l.slice(0, 71) + '…' : l; };
export function mediaKind(ext) {
  if (/\.(png|jpe?g|webp|gif|avif|svg|bmp)$/.test(ext)) return 'image';
  if (/\.(mp4|webm|mov)$/.test(ext)) return 'video';
  if (/\.(mp3|wav|ogg|m4a|flac)$/.test(ext)) return 'sound';
  if (/\.(glb|gltf)$/.test(ext)) return 'model';
  return 'file';
}

const DOING = {
  recruit: 'Recruiting', message_agent: 'Giving notes', review_work: 'Checking work', merge_work: 'Checking work and putting it into the project', choose_version: 'Choosing between two versions', make_images: 'Ordering pictures',
  show_user: 'Preparing something to show you', ask_user: 'Writing you a question', update_vision: 'Updating the vision', update_plan: 'Updating the plan', look_at_game: 'Inspecting the preview',
  run_check: 'Testing the project', team_status: 'Checking on the crew', read_report: 'Reading a report', save_to_project: 'Saving a project file', project_history: 'Looking at the history',
};
function directorDoing(e) { const m = /^mcp__studio__(.+)$/.exec(e.name); return m ? DOING[m[1]] || 'Managing' : e.label; }
const cap = (t) => t.charAt(0).toUpperCase() + t.slice(1);
