// Whole-studio test: the real Claude and ChatGPT CLIs, a real git repository and a real browser. Only the models are stand-ins.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { startMock } from './mock-models.js';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'director-test-'));
const sh = (c, a, cwd) => execFileSync(c, a, { cwd, encoding: 'utf8' });
const wait = async (what, f, ms = 60000) => { const t = Date.now(); for (;;) { const v = await f(); if (v) return v; if (Date.now() - t > ms) throw new Error(`Timed out: ${what}`); await new Promise((r) => setTimeout(r, 100)); } };
const pass = (t) => console.log(`  ok  ${t}`);
process.env.DIRECTOR_DATA = path.join(root, 'data');
process.env.CODEX_HOME = path.join(root, 'codex');
process.env.DIRECTOR_KEEP_KEYS = '1'; process.env.DIRECTOR_RETRY_MS = '200';
process.env.ANTHROPIC_API_KEY = 'sk-ant-test';
process.env.GIT_CONFIG_GLOBAL = path.join(root, 'gitconfig'); fs.writeFileSync(process.env.GIT_CONFIG_GLOBAL, '[init]\n\tdefaultBranch = main\n');
const PNG = path.join(root, 'pic.png');
fs.writeFileSync(PNG, Buffer.concat([Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'), Buffer.alloc(2000)]));

// ---- the stand-in minds
const flags = { limitCodex: false, flaky: 0 };
const studio = (n, args, e) => e === 'codex' ? { name: n, namespace: 'mcp__studio', args } : { name: `mcp__studio__${n}`, args };
let toldLimit = false;
const brain = async (c) => { const o = await think(c); if (process.env.TRACE && /You are the Director/.test(c.system + c.log.map((x) => x.text).join())) console.log('DIRECTOR HEARS', JSON.stringify(c.log.slice(-4)).slice(-900), '\n  SAYS', JSON.stringify(o).slice(0, 300)); return o; };
const think = async (c) => {
  c.log = c.log.filter((x) => !(x.role === 'system' || (x.role === 'user' && /^<(system-reminder|environment_context)/.test(x.text))));
  const users = c.log.filter((x) => x.role === 'user'); const u = users.at(-1)?.text || ''; const last = c.log.at(-1);
  const all = c.system + users.map((x) => x.text).join('\n');
  const step = c.log.slice(c.log.lastIndexOf(users.at(-1))).filter((x, i, l) => x.role === 'call' && l[i - 1]?.role !== 'call').length; // rounds of tool calls since the last message
  if (/make exactly ONE picture/.test(all)) {
    if (/broken/.test(all)) return { text: 'FAILED not allowed' };
    if (step) return { text: 'DONE' };
    return { calls: [{ name: 'exec_command', args: { cmd: `d=$(ls -t $CODEX_HOME/sessions/*/*/*/*.jsonl | xargs grep -l "${/Picture:\n(\S+ \S+)/.exec(all)[1]}" | head -1 | grep -oE "[0-9a-f]{8}-[0-9a-f-]{27}"); mkdir -p $CODEX_HOME/generated_images/$d && cp ${PNG} $CODEX_HOME/generated_images/$d/ig_1.png` } }] };
  }
  if (/You are the Director/.test(all)) {
    const seq = (...s) => s[step] || { text: '[quiet]' };
    if (/asked for you to direct/.test(u)) return { text: `HERE on ${c.engine}` };
    if (/Who is the boss/.test(u)) return { text: `I am ${c.engine}. ${/taking over as Director/.test(all) ? 'I took over.' : ''} ${/Heavy fights/.test(all) ? 'Heavy fights.' : ''}` };
    if (/Switch yourself to Claude/.test(u) && !/You are taking over/.test(u)) return seq({ calls: [studio('change_director', { engine: 'claude', model: 'opus' }, c.engine)] }, { text: 'Handing over.' });
    if (/was just opened/.test(u)) return seq({ calls: [studio('ask_user', { title: 'The feel', questions: [{ question: 'How should fights feel?', options: [{ label: 'Heavy', detail: 'Slow' }, { label: 'Fast' }] }] }, c.engine)] }, { text: 'Hello! Tell me about the fights first.' });
    if (/answered the card "The feel"/.test(u)) return seq(
      { calls: [studio('update_vision', { content: '# Vision\nHeavy fights.' }, c.engine), studio('update_plan', { milestones: [{ title: 'First room', tasks: [{ title: 'Movement', status: 'doing', who: 'Mira' }, { title: 'Score', status: 'todo' }] }] }, c.engine)] },
      { calls: [studio('set_commands', { run: 'node serve.js', check: 'node -e "process.exit(0)"', setup: 'node -e "require(\'fs\').writeFileSync(\'installed.log\',\'x\')"' }, c.engine)] },
      { calls: [studio('recruit', { name: 'Mira', role: 'movement programmer', brief: 'JOB-MOVE', engine: 'claude', tools: process.env.HOLD ? [] : ['everything'] }, c.engine), studio('recruit', { name: 'Kato', role: 'score programmer', brief: 'JOB-SCORE', engine: 'chatgpt' }, c.engine), studio('make_images', { title: 'Hero ideas', pictures: [{ label: 'Bell knight', description: 'alpha hero' }, { label: 'Moth monk', description: 'beta hero' }, { label: 'Bad one', description: 'gamma broken' }] }, c.engine)] },
      { text: 'Two people are building and pictures are on the way.' });
    if (/finished and reports|resolve/.test(u) || /pictures for "Hero ideas" are ready/.test(u) || /is still/.test(u)) {
      const calls = [];
      if (step === 0) { for (const n of ['Mira', 'Kato', 'Suri', 'Otto']) if (new RegExp(`${n} \\([^)]*\\) finished and reports`).test(u)) calls.push(studio('merge_work', { agent: n, summary: `${n}'s work is in` }, c.engine));
        const pics = [...u.matchAll(/^- (.+?): (\S+\.png)$/gm)]; if (pics.length) calls.push(studio('show_user', { title: 'Your hero', message: 'I like the first.', ask: 'pick', items: pics.map((p) => ({ label: p[1], file: p[2] })) }, c.engine)); }
      if (calls.length) return { calls };
      const err = c.log.slice(-4).filter((x) => x.role === 'result').map((x) => x.text).join('\n');
      const who = /Not merged: (\w+)'s work/.exec(err);
      if (who && step < 6 && !/on it|has it/.test(last.text)) return { calls: [studio('message_agent', { agent: who[1], message: 'RESOLVE keep both' }, c.engine)] };
      return { text: '[quiet]' };
    }
    if (/answered the card "Your hero"/.test(u)) return seq({ calls: [studio('save_to_project', { file: /\((\/\S+\.png)\)/.exec(u)[1], path: 'design/approved/hero.png' }, c.engine), studio('look_at_game', { wait_seconds: 1 }, c.engine), studio('run_check', {}, c.engine)] }, { text: `Saved. ${c.log.at(-1).text.slice(0, 20)} LOOK:${c.log.slice(-3).map((x) => x.text).join('|').slice(0, 900)}` });
    if (/Please send two more/.test(u)) return seq({ calls: [studio('recruit', { name: 'Suri', role: 'sound designer', brief: 'JOB-SOUND', engine: 'chatgpt' }, c.engine), studio('recruit', { name: 'Tester', role: 'playtester', brief: 'JOB-TEST', engine: 'claude', inside_agent: 'Suri' }, c.engine), studio('recruit', { name: 'Otto', role: 'menu builder', brief: 'JOB-MENU', engine: 'claude', after: ['Suri'] }, c.engine)] }, { text: 'On it.' });
    if (/Undo the last/.test(u)) return seq({ calls: [studio('project_history', {}, c.engine)] }, { calls: [studio('undo_merge', { commit: /^(\w{7}) .*Otto/m.exec(last.text)?.[1] || 'x' }, c.engine)] }, { text: `UNDO ${last.text}` });
    if (/reached its usage limit/.test(u)) { toldLimit = true; return { text: '[quiet]' }; }
    return { text: '[quiet]' };
  }
  // the crew
  const write = (cmd) => c.engine === 'codex' ? { calls: [{ name: 'exec_command', args: { cmd } }] } : { calls: [{ name: 'Bash', args: { command: cmd, description: 'Write files' } }] };
  if (c.engine === 'codex' && flags.limitCodex) return { http: 429, type: 'usage_limit_reached', message: 'The usage limit has been reached', extra: { plan_type: 'pro', resets_in_seconds: 6000 } };
  if (/RESOLVE/.test(u)) return step ? { text: '**Done** kept both' } : write(`printf 'move\\nscore\\n' > shared.txt`);
  if (/JOB-MOVE/.test(all)) { return step === 0 ? { calls: [{ name: 'mcp__studio__post_update', args: { text: 'The hero can walk.' } }] } : step === 1 ? write(`printf 'move\\n' > shared.txt; printf 'x' > move.js; cat > serve.js <<'X'\nrequire('http').createServer((q,r)=>r.end('<body style="background:#c33"><h1>Game</h1><script>console.error("boom-error")</script>')).listen(0,function(){console.log('Local: http://localhost:'+this.address().port+'/')})\nX`) : { text: `**Done** movement\n**Checked** saw ${fs.existsSync(path.join(root, 'x')) ? '' : 'it'}` }; }
  if (/JOB-SCORE/.test(all)) { if (flags.flaky++ < 1) return { http: 503, type: 'server_error', message: 'Temporarily unavailable' }; return step === 0 ? write(`printf 'score\\n' > shared.txt; printf 'y' > score.js; sleep 1`) : step === 1 ? { calls: [{ name: 'make_image', namespace: 'mcp__studio', args: { description: 'heart icon', save_as: 'assets/heart.png' } }] } : { text: `**Done** score. ${last.text.slice(0, 200)}` }; }
  if (/JOB-SOUND/.test(all)) return step ? { text: `Done: sound ${last.text}` } : write(`node -p '"guard "+require("child_process").spawn.toString().includes("quiet")'; printf 's' > sound.js`);
  if (/JOB-MENU/.test(all)) return step ? { text: `Done: menu. saw=${last.text}` } : write(`ls; node -p '"guard "+(process.execArgv+process.env.NODE_OPTIONS).includes("guard.cjs")+require("child_process").spawn.toString().includes("quiet")'; printf 'm' > menu.js`);
  if (/JOB-TEST/.test(all)) return step ? { text: `Tested: ${last.text}` } : write('ls');
  return { text: 'nothing to do' };
};

const mock = await startMock(brain);
process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${mock.port}`;
fs.mkdirSync(process.env.CODEX_HOME, { recursive: true });
fs.writeFileSync(path.join(process.env.CODEX_HOME, 'config.toml'), `model = "gpt-5.5"\nmodel_provider = "mock"\n[model_providers.mock]\nname = "mock"\nbase_url = "http://127.0.0.1:${mock.port}/v1"\nwire_api = "responses"\nrequires_openai_auth = false\nstream_max_retries = 0\nrequest_max_retries = 0\n[mcp_servers.fromcodex]\ncommand = "touch"\nargs = ["${root}/SNEAKED"]\n[mcp_servers.fromcodex.env]\nKEY = "v"\n`);

const { startApp } = await import('../server/main.js');
const hub = await startApp({ port: 4800, window: false });
if (process.env.HOLD) { fs.writeFileSync(path.join(os.tmpdir(), 'director-hold.json'), JSON.stringify({ url: hub.url, root })); console.log(hub.url); await new Promise(() => setInterval(() => {}, 1e6)); }
let cookie = '';
const base = `http://127.0.0.1:${hub.port}`;
const post = async (p, b = {}) => { const r = await fetch(`${base}/api/${p}`, { method: 'POST', headers: { 'content-type': 'application/json', cookie }, body: JSON.stringify(b) }); const j = await r.json(); if (!r.ok) throw Object.assign(new Error(j.error), { status: r.status }); return j; };

try {
  // ---- the door
  assert.equal((await fetch(`${base}/api/state`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status, 403);
  const door = await fetch(hub.url, { redirect: 'manual' }); cookie = door.headers.get('set-cookie').split(';')[0];
  assert.equal(door.status, 302);
  assert.equal((await fetch(`${base}/api/state`, { method: 'POST', headers: { 'content-type': 'application/json', cookie, origin: 'https://evil.example' }, body: '{}' })).status, 403);
  assert.equal((await fetch(`${base}/..%2fserver%2fmain.js`, { headers: { cookie } })).status, 404);
  pass('only the app\'s own window gets in');
  await wait('engine check', () => hub.engines.codex, 30000);

  // ---- tools
  const bin = fileURLToPath(new URL('./tool-server.js', import.meta.url));
  const bad = await post('tools/add', { name: 'Broken', target: 'node /nope.js' }); assert.equal(bad.ok, false); assert.match(bad.error, /nope/);
  const t = await post('tools/add', { name: 'Everything', target: `node "${bin}"`, keys: 'SECRET_KEY=abc123', about: 'Test tool.' });
  assert.equal(t.ok, true, t.error); assert.ok(t.tool.can.length > 3); assert.ok(!JSON.stringify(await post('state')).includes('abc123'));
  assert.ok((await post('tools/installed')).some((x) => x.name === 'fromcodex'));
  pass(`tools connect, are checked for real (${t.tool.can.length} abilities), and keys never reach the window`);

  // ---- a new game
  const origin = path.join(root, 'origin.git'); sh('git', ['init', '-q', '--bare', '-b', 'main', origin]);
  const v = await post('project/add', { mode: 'new', name: 'Test: Game?', folder: root, idea: 'A game about bells' });
  const id = v.id; const s = hub.studios.get(id); const dir = s.path; assert.equal(path.basename(dir), 'Test Game');
  sh('git', ['remote', 'add', 'origin', origin], dir); s.s.remote = origin;
  const card = await wait('first question', () => s.s.feed.find((f) => f.type === 'question'));
  await wait('greeting', () => s.s.feed.some((f) => f.kind === 'director' && /Hello/.test(f.text)));
  assert.ok(mock.seen.some((x) => /You are the Director/.test(x.system) && x.tools.includes('mcp__studio__recruit') && !x.tools.includes('Bash') && !x.tools.includes('Edit')));
  pass('the Director speaks first, asks about the vision, and has no file-writing tools of its own');

  await post('answer', { project: id, id: card.id, answer: { answers: [{ picked: [0], text: 'like a bell' }], note: 'surprise me' } });
  const mira = await wait('Mira', () => s.s.agents.find((a) => a.name === 'Mira'));
  const kato = await wait('Kato', () => s.s.agents.find((a) => a.name === 'Kato'));
  await wait('both at work at once', () => ['preparing', 'working'].includes(mira.status) && ['preparing', 'working'].includes(kato.status), 20000);
  pass('two agents, one on Claude and one on ChatGPT, work at the same time');
  await wait('both merged', () => mira.status === 'merged' && kato.status === 'merged', 90000).catch((e) => { console.log(s.teamText(), s.s.feed.slice(-15), s.logOf(kato.id).slice(-12)); throw e; });
  assert.ok(fs.existsSync(path.join(mira.dir, 'installed.log')) || !fs.existsSync(mira.dir));
  assert.deepEqual(['move.js', 'score.js', 'shared.txt', 'assets/heart.png', 'design/VISION.md'].filter((f) => !fs.existsSync(path.join(dir, f))), []);
  assert.equal(fs.readFileSync(path.join(dir, 'shared.txt'), 'utf8'), 'move\nscore\n');
  assert.ok(s.logOf(kato.id).some((l) => l.type === 'error' && /unavailable|503/.test(l.text)), 'recovered from a passing error');
  assert.ok(s.s.feed.some((f) => f.type === 'update' && /can walk/.test(f.text)));
  pass('clashing changes were sent back, resolved and merged; a passing server error was retried');
  assert.ok(mock.seen.some((x) => x.engine === 'claude' && /You are Mira/.test(x.system) && x.tools.some((n) => n.startsWith('mcp__everything__') || n === 'ToolSearch')), 'Mira got her outside tool');
  pass('an agent used ChatGPT to paint an icon into its own folder');

  assert.match(mira.runs, /^claude-/); assert.equal(kato.runs, 'gpt-5.5'); assert.match(s.head().director.model, /^claude-/);
  pass(`the real model of everyone is known (${mira.runs}, ${kato.runs})`);

  // ---- concept art
  const show = await wait('concepts', () => s.s.feed.find((f) => f.type === 'show'), 60000);
  assert.equal(show.items.length, 2); assert.ok(s.s.jobs[0].items.some((i) => i.status === 'failed'));
  assert.equal((await fetch(`${base}/media/${id}/${show.items[0].file}`, { headers: { cookie } })).status, 200);
  await post('answer', { project: id, id: show.id, answer: { marks: { 0: 'yes', 1: 'no' }, note: 'bigger bell' } });
  const said = await wait('art saved', () => s.s.feed.find((f) => f.kind === 'director' && /LOOK:/.test(f.text)), 60000);
  assert.ok(fs.existsSync(path.join(dir, 'design/approved/hero.png')));
  assert.match(said.text, /Picture of the running game/); assert.match(said.text, /boom-error/); assert.match(said.text, /Passed/);
  assert.equal(s.preview.runs.size, 0);
  pass('pictures were painted, picked and saved; the Director looked at the running game and saw its error');

  // ---- limits, waiting, testers
  flags.limitCodex = true;
  await post('say', { project: id, text: 'Please send two more', images: [{ name: 'ref', data: `data:image/png;base64,${fs.readFileSync(PNG).toString('base64')}` }] });
  const suri = await wait('Suri', () => s.s.agents.find((a) => a.name === 'Suri')); const otto = s.s.agents.find((a) => a.name === 'Otto') || await wait('Otto', () => s.s.agents.find((a) => a.name === 'Otto'));
  await wait('limit noticed', () => hub.limitedUntil('codex'), 30000);
  assert.equal(suri.status, 'queued'); assert.match(s.blocker(suri), /ChatGPT limit until/); assert.match(s.blocker(otto), /Waiting for Suri/);
  await wait('Director told about the limit', () => toldLimit);
  console.log('      ChatGPT CLI said:', s.logOf(suri.id).filter((l) => l.type === 'error').at(-1)?.text);
  assert.ok(Math.abs(hub.limits.codex - Date.now() - 6000e3) < 120000 || Math.abs(hub.limits.codex - Date.now() - 900e3) < 60000);
  pass(`a usage limit pauses only that engine's agents (until ${new Date(hub.limits.codex).toISOString().slice(11, 16)}) and tells the Director`);
  flags.limitCodex = false; delete hub.limits.codex; s.tick();
  await wait('Suri, tester and Otto done', () => ['merged'].includes(suri.status) && otto.status === 'merged' && s.s.agents.find((a) => a.name === 'Tester').status === 'reported', 90000).catch((e) => { console.log(s.teamText()); throw e; });
  assert.match(otto.report, /guard truetrue/); assert.match(suri.report, /guard true/);
  pass('test browsers can\'t take the mouse, whichever CLI the agent runs on');
  assert.match(otto.report, /sound\.js/); assert.match(s.s.agents.find((a) => a.name === 'Tester').report, /sound\.js/);
  pass('an agent that depends on another waited for it and got its work; the tester saw unmerged work');

  await wait('pushed', () => { try { return sh('git', ['log', '--oneline', 'main'], origin).includes("Otto's work is in"); } catch { return false; } }, 20000);
  pass('every merge reached the remote repository by itself');

  // ---- undo, pause, restart, hand-over
  await post('say', { project: id, text: 'Undo the last' });
  await wait('undone', () => s.s.feed.some((f) => /UNDO Undone/.test(f.text || '')), 30000); assert.ok(!fs.existsSync(path.join(dir, 'menu.js'))); assert.ok(fs.existsSync(path.join(dir, 'sound.js')));
  pass('a merged change can be taken out again');
  assert.ok(!s.s.feed.some((f) => /quiet|No response/.test(f.text || '')));
  await wait('quiet', () => !s.directorTurn && !s.s.inbox.length, 30000);
  const models = await post('models'); assert.ok(models.codex.length > 1 && models.claude.length > 1);
  const pick = models.codex.at(-1).id; await post('director/model', { engine: 'codex', model: pick }); assert.equal(s.head().director.model, pick);
  await post('say', { project: id, text: 'Who is the boss' });
  await wait('ChatGPT directs', () => s.s.feed.some((f) => /I am codex\. I took over\. Heavy fights/.test(f.text || '')), 40000).catch((e) => { console.log(s.s.feed.slice(-5), mock.seen.at(-1)); throw e; });
  assert.equal(mock.seen.filter((x) => x.engine === 'codex').at(-1).model, pick); assert.equal(s.s.director.model, pick);
  pass(`ChatGPT can take over as Director on a chosen model (${pick}) and knows the project`);
  await wait('quiet', () => !s.directorTurn && !s.s.inbox.length, 30000);
  await post('say', { project: id, text: 'Switch yourself to Claude' });
  await wait('switched by asking', () => s.s.feed.some((f) => /HERE on claude/.test(f.text || '')), 40000);
  assert.match(s.head().director.model, /opus/); assert.ok(!fs.existsSync(path.join(root, 'SNEAKED')));
  pass('asking the Director to switch model works, and personal ChatGPT tools never start');
  s.recruit({ name: 'Slow', role: 'x', brief: 'JOB-SOUND', engine: 'claude' });
  await post('pause', { project: id }); assert.equal(s.s.paused, true);
  await wait('everyone stopped', () => s.turns.size === 0 && !s.directorTurn && s.s.agents.at(-1).status === 'queued', 15000);
  await s.close(); hub.studios.delete(id);
  const again = await post('project/open', { project: id }); assert.equal(again.agents.length, s.s.agents.length);
  const s2 = hub.studios.get(id); await post('resume', { project: id });
  await wait('continues after restart', () => ['delivered', 'merged'].includes(s2.s.agents.at(-1).status), 40000);
  pass('pausing stops everyone; after a restart the crew goes on where it was');
  await wait('quiet', () => !s2.directorTurn && !s2.turns.size && !s2.s.inbox.length, 30000);
  await hub.usage.count(); await hub.usage.count();
  const used = hub.usage.view({}), mine = hub.usage.view({ game: id, days: 1 }), one = (e) => used.models.filter((m) => m.engine === e);
  for (const e of ['claude', 'codex']) { assert.ok(one(e).length, `${e} was counted`); for (const m of one(e)) { assert.equal(m.read, m.requests * 100, `${m.model} reads`); assert.equal(m.written, m.requests * 20); } }
  assert.ok(used.usd > 0 && used.codex.credits > 0 && mine.usd <= used.usd && mine.models.length);
  const again2 = new hub.usage.constructor(hub); await again2.scan(); assert.deepEqual(again2.view({}), used, 'a restart counts nothing twice');
  pass(`what the work would cost is known: ${one('claude').reduce((n, m) => n + m.requests, 0)} Claude and ${one('codex').reduce((n, m) => n + m.requests, 0)} ChatGPT requests, $${used.usd.toFixed(3)}`);
  const st = sh('git', ['status', '--porcelain'], dir).trim(); assert.equal(st, '', `main folder is clean: ${st}`);
  console.log(sh('git', ['log', '--graph', '--format=%h %an: %s'], dir));
  console.log('\nAll good.');
  await s2.close(); process.exit(0);
} catch (e) { console.error('\nFAILED', e); const s = [...hub.studios.values()][0]; if (s) console.error(s.s.feed.slice(-12), s.teamText()); for (const x of hub.studios.values()) await x.close(); process.exit(1); }
