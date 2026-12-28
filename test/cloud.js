// Agents in the cloud, against a stand-in for the service and for GitHub. The stand-in's agents clone, work and push like real ones.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'director cloud '));
fs.writeFileSync(path.join(root, 'gitconfig'), '[core]\n autocrlf=false\n[user]\n name=T\n email=t@t\n[init]\n defaultBranch=main\n');
Object.assign(process.env, { DIRECTOR_NO_BROWSER: '1', DIRECTOR_DATA: path.join(root, 'data'), GIT_CONFIG_GLOBAL: path.join(root, 'gitconfig'), DIRECTOR_CLOUD_POLL: '150', DIRECTOR_CLOUD_MINUTE: '1000000', DIRECTOR_RETRY_MS: '200', DIRECTOR_CLOUD_TEST_MS: '20000' });
const sh = (dir, ...a) => execFileSync('git', a, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const wait = async (f, what = 'something', ms = 20000) => { for (const t = Date.now(); Date.now() - t < ms;) { const r = await f(); if (r) return r; await new Promise((k) => setTimeout(k, 50)); } throw new Error(`Timed out waiting for ${what}`); };
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- the service
const cloud = { fires: [], sent: [], reply: null, sendError: null, work: null, sessions: new Map() };
const service = http.createServer((q, r) => { let b = ''; q.on('data', (d) => { b += d; }); q.on('end', () => {
  const json = (c, o, h = {}) => r.writeHead(c, { 'content-type': 'application/json', ...h }).end(JSON.stringify(o));
  if (q.url === '/send') { // what the CLI would do
    const { session, text } = JSON.parse(b); cloud.sent.push({ session, text });
    if (cloud.sendError) return json(200, { ok: false, session_id: session, error: cloud.sendError });
    if (!cloud.sessions.has(session)) return json(200, { ok: false, session_id: session, error: `Session not found: ${session}` });
    json(200, { ok: true, session_id: session }); return run(session, text);
  }
  if (cloud.reply) { const x = cloud.reply(); if (x) return json(...x); }
  if (q.headers.authorization !== 'Bearer sk-ant-oat01-good-token') return json(401, { error: { type: 'authentication_error', message: 'bad token' } });
  assert.ok(q.headers['anthropic-version']); const { text } = JSON.parse(b); assert.ok(text.length <= 65536);
  const id = `session_${cloud.fires.length + 1}`; cloud.fires.push({ id, text }); cloud.sessions.set(id, { dir: path.join(root, 'vm', id) });
  json(200, { type: 'routine_fire', claude_code_session_id: id, claude_code_session_url: `https://claude.ai/code/${id}` }); run(id, text);
}); });
await new Promise((k) => service.listen(0, '127.0.0.1', k));
process.env.DIRECTOR_CLOUD_API = `http://127.0.0.1:${service.address().port}`;
const FIRE = `${process.env.DIRECTOR_CLOUD_API}/v1/claude_code/routines/trig_abc/fire`;

// A cloud agent. It knows only the text it was given: branch, commands and turn are read from there.
async function run(id, text) {
  const s = cloud.sessions.get(id); const branch = /origin HEAD:(crew\/[\w-]+)/.exec(text)?.[1] || s.branch; s.branch = branch;
  const turn = /Director-Turn: (\w+)/.exec(text)?.[1];
  if (!fs.existsSync(s.dir)) { fs.mkdirSync(path.dirname(s.dir), { recursive: true }); sh(path.dirname(s.dir), 'clone', '-q', remote, s.dir); }
  if (text.includes('checkout -B')) { sh(s.dir, 'fetch', '-q', 'origin', branch); sh(s.dir, 'checkout', '-q', '-B', branch, `origin/${branch}`); }
  else if (text.includes('pull --no-rebase')) sh(s.dir, 'pull', '-q', '--no-rebase', '--no-edit', 'origin', branch);
  const me = {
    id, text, dir: s.dir, branch, turn, n: s.n = (s.n || 0) + 1,
    write: (f, t) => { fs.mkdirSync(path.dirname(path.join(s.dir, f)), { recursive: true }); fs.writeFileSync(path.join(s.dir, f), t); },
    commit: (m) => { sh(s.dir, 'add', '-A'); sh(s.dir, 'commit', '-qm', m); sh(s.dir, 'push', '-q', 'origin', `HEAD:${branch}`); },
    report: (t) => { fs.writeFileSync(`${s.dir}.md`, `Report\n\n${t}\n\nDirector-Turn: ${turn}\n\nCo-Authored-By: Claude <noreply@anthropic.com>\n`); sh(s.dir, 'commit', '-q', '--allow-empty', '-F', `${s.dir}.md`); sh(s.dir, 'push', '-q', 'origin', `HEAD:${branch}`); },
  };
  try { if (/only a test of the connection/.test(text)) me.report('The cloud works.'); else await cloud.work?.(me); } catch (e) { console.log('   cloud agent:', e.message); }
}

// ---- the CLI: only the one call that the app makes
const cli = path.join(root, 'cli'); fs.mkdirSync(cli);
fs.writeFileSync(path.join(cli, 'claude.js'), `const a=process.argv.slice(2);if(a.includes('--version')){console.log('2.9.9 (Claude Code)');process.exit()}const i=a.indexOf('--cloud');if(i<0||!a.includes('-p')){console.error('LOCAL RUN');process.exit(1)}let b='';process.stdin.on('data',d=>b+=d).on('end',async()=>{const r=await(await fetch('${process.env.DIRECTOR_CLOUD_API}/send',{method:'POST',body:JSON.stringify({session:a[i+1],text:b})})).json();console.log(JSON.stringify(r));process.exit(r.ok?0:1)})`);
fs.writeFileSync(path.join(cli, 'claude.cmd'), '@"%~dp0\\node.exe" "%~dp0\\claude.js" %*'); fs.writeFileSync(path.join(cli, 'claude'), `#!/bin/sh\nexec "${process.execPath}" "${cli}/claude.js" "$@"\n`, { mode: 0o755 });

const remote = path.join(root, 'github.git'); sh(root, 'init', '-q', '--bare', '-b', 'main', remote);
const { startApp } = await import('../server/main.js'); const G = await import('../server/git.js'); const { configureEngines } = await import('../server/engines.js');
const hub = await startApp({ port: 4760, window: false }); await hub.checked;
hub.settings.paths = { claude: path.join(cli, process.platform === 'win32' ? 'claude.cmd' : 'claude') }; configureEngines(hub.settings);
const cookie = (await fetch(hub.url, { redirect: 'manual' })).headers.get('set-cookie').split(';')[0];
const post = async (p, b = {}) => { const r = await fetch(`http://127.0.0.1:${hub.port}/api/${p}`, { method: 'POST', headers: { 'content-type': 'application/json', cookie }, body: JSON.stringify({ project: 'g', ...b }) }); const j = await r.json(); if (!r.ok) throw new Error(j.error); return j; };
const dir = path.join(root, 'Game'); await G.init(dir); fs.writeFileSync(path.join(dir, 'a.js'), '1\n2\n3\n'); fs.writeFileSync(path.join(dir, 'hero.glb'), Buffer.from([0, 1])); await G.commitAll(dir, 'Start'); sh(dir, 'remote', 'add', 'origin', remote); sh(dir, 'push', '-q', 'origin', 'main');
hub.store.projects.push({ id: 'g', name: 'Game', path: dir }); let s = await hub.studio('g'); const told = []; const quiet = (x) => { x.wake = () => {}; const t = x.tell.bind(x); x.tell = (m) => { told.push(m); t(m); }; }; quiet(s);
const use = (name, args) => s.mcpTools(null).find((t) => t.name === name).run(args);
const read = (d, f) => { try { return fs.readFileSync(path.join(d, f), 'utf8'); } catch { return null; } };
const is = (a, st) => wait(() => a.status === st || (a.status === 'failed' && st !== 'failed' && assert.fail(`failed: ${a.error}`)), `${a.name} to be ${st}, is ${a.status}`);
const on = (b) => { try { return sh(remote, 'rev-parse', '--verify', '-q', `refs/heads/${b}`); } catch { return null; } };

let bad = 0; const only = process.env.ONLY;
const test = async (name, f) => { if (only && !name.includes(only)) return; cloud.work = cloud.reply = cloud.sendError = null; try { await f(); console.log(`  ok  ${name}`); } catch (e) { bad++; console.log(`  XX  ${name}: ${String(e.stack || e).slice(0, 900)}`); } };

await test('a wrong address or token is explained, and the token never comes back to the window', async () => {
  await assert.rejects(post('project/cloud/save', { url: 'https://evil.example/fire', token: 'sk-ant-oat01-good-token' }), /not the address/); await assert.rejects(post('project/cloud/save', { url: FIRE, token: 'nope' }), /not a token/);
  await post('project/cloud/save', { url: FIRE, token: 'sk-ant-oat01-wrong-token' }); await wait(() => !s.cloudTest); assert.match(s.head().cloud.problem, /token is not accepted/); assert.equal(s.cloudReady(), false);
  const all = JSON.stringify([await post('state'), await post('project/open')]); assert.ok(!all.includes('wrong-token'));
});
await test('the connection test goes the whole way twice, then turns the cloud on and cleans up', async () => {
  await post('project/cloud/save', { url: FIRE, token: 'sk-ant-oat01-good-token' }); await wait(() => !s.cloudTest); assert.equal(s.head().cloud.problem, null); assert.equal(s.cloudReady(), true);
  assert.equal(cloud.fires.length, 1); assert.equal(cloud.sent.length, 1); await wait(() => !sh(remote, 'branch').includes('cloud-test')); assert.ok(told.some((t) => /can now run in the cloud/.test(t)));
});
if (only && !s.cloudReady()) { hub.store.cloud.g = { url: FIRE, token: 'sk-ant-oat01-good-token' }; s.s.cloud = { on: true }; }

let ann;
await test('someone works in the cloud: steps, report and files arrive, and merging works as always', async () => {
  s.s.vision = 'x'.repeat(100); s.s.commands.setup = 'node -e "require(\'fs\').writeFileSync(\'ready.log\',\'\')"'; s.s.commands.check = 'node -e "process.exit(require(\'fs\').existsSync(\'ready.log\')?0:1)"';
  cloud.work = async (m) => { m.write('src/boss.js', 'boss\n'); m.commit('Boss can walk'); await pause(500); m.write('src/boss.js', 'boss 2\n'); m.commit('Boss can jump'); m.report('**Done** The boss\n\n# With a heading\n**Problems** none'); };
  const said = await use('recruit', { name: 'Ann', role: 'boss builder', brief: 'BUILD THE BOSS' }); assert.match(said, /in the cloud/); ann = s.find('Ann'); await is(ann, 'delivered');
  assert.match(cloud.fires.at(-1).text, /BUILD THE BOSS/); assert.match(cloud.fires.at(-1).text, /Prepare a fresh copy: node/);
  assert.equal(ann.report, '**Done** The boss\n\n# With a heading\n**Problems** none'); assert.deepEqual(ann.changes.files.map((f) => f.file), ['src/boss.js']); assert.ok(s.logOf(ann.id).some((l) => l.text === 'Boss can jump')); assert.ok(told.at(-1).includes('The boss'));
  assert.equal(read(ann.dir, 'ready.log'), null, 'nothing is installed here before it is needed'); assert.match(await use('merge_work', { agent: 'Ann', summary: 'A boss' }), /check passed/); assert.equal(read(dir, 'src/boss.js'), 'boss 2\n');
});
await test('the next job goes to the same person, who first gets the latest game', async () => {
  fs.writeFileSync(path.join(dir, 'new.js'), 'new\n'); await G.commitAll(dir, 'Someone else');
  let saw; const fires = cloud.fires.length; cloud.work = async (m) => { saw = read(m.dir, 'new.js'); m.write('menu.js', 'menu\n'); m.commit('Menu'); m.report('Menu done'); };
  await use('message_agent', { agent: 'Ann', message: 'BUILD THE MENU', new_job: true, role: 'menu builder' }); await is(ann, 'delivered'); assert.equal(saw, 'new\n'); assert.equal(cloud.fires.length, fires); assert.match(cloud.sent.at(-1).text, /BUILD THE MENU/); assert.doesNotMatch(cloud.sent.at(-1).text, /BUILD THE BOSS/); assert.equal(ann.report, 'Menu done');
  await use('merge_work', { agent: 'Ann', summary: 'A menu' }); assert.equal(read(dir, 'menu.js'), 'menu\n');
});
await test('clashing code travels to the cloud with its markers, and unfixed markers can\'t be merged', async () => {
  cloud.work = async (m) => { m.write('a.js', 'ann\n2\n3\n'); m.commit('Ann'); m.report('ok'); }; await use('message_agent', { agent: 'Ann', message: 'CHANGE A', new_job: true }); await is(ann, 'delivered');
  fs.writeFileSync(path.join(dir, 'a.js'), 'main\n2\n3\n'); await G.commitAll(dir, 'Main changed it'); await assert.rejects(use('merge_work', { agent: 'Ann', summary: 'x' }), /conflict markers/);
  let saw; cloud.work = async (m) => { saw = read(m.dir, 'a.js'); m.report('did nothing'); }; await use('message_agent', { agent: 'Ann', message: 'fix it' }); await is(ann, 'delivered'); assert.match(saw, /<<<<<<< /);
  await assert.rejects(use('merge_work', { agent: 'Ann', summary: 'x' }), /conflict markers/);
  cloud.work = async (m) => { m.report('again nothing'); }; await use('message_agent', { agent: 'Ann', message: 'really fix it' }); await is(ann, 'delivered'); await assert.rejects(use('merge_work', { agent: 'Ann', summary: 'x' }), /conflict markers/, 'also the second time');
  cloud.work = async (m) => { m.write('a.js', 'main\nann\n2\n3\n'); m.commit('Both'); m.report('fixed'); }; await use('message_agent', { agent: 'Ann', message: 'please' }); await is(ann, 'delivered'); await use('merge_work', { agent: 'Ann', summary: 'Both' }); assert.equal(read(dir, 'a.js'), 'main\nann\n2\n3\n');
});
await test('a tester in the cloud sees unmerged work, sends pictures, and changes nothing', async () => {
  cloud.work = async (m) => { m.write('jump.js', 'jump\n'); m.commit('Jump'); m.report('jump'); }; await use('recruit', { name: 'Bob', role: 'builder', brief: 'x' }); const bob = s.find('Bob'); await is(bob, 'delivered');
  let saw; cloud.work = async (m) => { saw = read(m.dir, 'jump.js'); m.write('cloud-pictures/jump high.png', Buffer.from([0x89, 0x50, 0, 255, 10, 13, 7])); m.write('junk.txt', 'junk'); m.commit('Looked'); m.report('It jumps'); };
  await use('recruit', { name: 'Tess', role: 'playtester', brief: 'PLAY', inside_agent: 'Bob' }); const tess = s.find('Tess'); await is(tess, 'reported'); assert.equal(saw, 'jump\n'); assert.equal(tess.where, 'cloud');
  const pic = /jump high: (.+\.png)/.exec(told.at(-1))[1]; assert.deepEqual([...fs.readFileSync(pic)], [0x89, 0x50, 0, 255, 10, 13, 7]); await use('merge_work', { agent: 'Bob', summary: 'Jump' }); assert.equal(read(dir, 'junk.txt'), null); assert.equal(read(dir, 'jump.js'), 'jump\n');
  await use('dismiss_agent', { agent: 'Tess' }); await use('dismiss_agent', { agent: 'Bob' }); await wait(() => !on(tess.branch) && !on(bob.branch), 'their branches to go');
});
await test('pausing and restarting Director loses nothing and sends nothing twice', async () => {
  let go; cloud.work = async (m) => { m.write('slow.js', '1'); m.commit('Half way'); await new Promise((r) => { go = r; }); m.write('slow.js', '2'); m.commit('Finished'); m.report('slow done'); };
  await use('recruit', { name: 'Cyd', role: 'builder', brief: 'SLOW' }); let a = s.find('Cyd'); await wait(() => s.logOf(a.id).some((l) => l.text === 'Half way')); const n = cloud.fires.length, m = cloud.sent.length;
  s.pause(); await is(a, 'queued'); s.resume(); await is(a, 'working');
  await s.close(); hub.studios.delete('g'); go(); await pause(600); s = await hub.studio('g'); quiet(s); a = s.find('Cyd'); assert.equal(a.status, 'queued'); await use('message_agent', { agent: 'Cyd', message: 'and a note' });
  cloud.work = async (x) => { x.report('note done'); }; s.resume(); await is(a, 'delivered'); assert.equal(read(a.dir, 'slow.js'), '2'); assert.equal(cloud.fires.length, n); assert.equal(cloud.sent.length, m + 1); assert.match(cloud.sent.at(-1).text, /and a note/); assert.ok(s.logOf(a.id).some((l) => l.text === 'Finished'));
  ann = s.find('Ann');
});
await test('cutting in reaches someone who is still working, and only the new report counts', async () => {
  let go; cloud.work = async (m) => { if (/NEW/.test(m.text)) { m.report('the new one'); return; } await new Promise((r) => { go = r; }); }; await use('message_agent', { agent: 'Ann', message: 'OLD', new_job: true }); await is(ann, 'working'); await wait(() => ann.cloud.turn && go);
  await use('message_agent', { agent: 'Ann', message: 'NEW', new_job: true, interrupt: true }); await is(ann, 'delivered'); assert.equal(ann.report, 'the new one'); go();
});
await test('stopping tells the agent in the cloud too', async () => {
  let go; cloud.work = async (m) => { if (!/Stop working/.test(m.text)) await new Promise((r) => { go = r; }); }; await use('message_agent', { agent: 'Ann', message: 'LONG', new_job: true }); await is(ann, 'working'); await wait(() => go); await use('stop_agent', { agent: 'Ann' }); await is(ann, 'stopped'); await wait(() => /Stop working/.test(cloud.sent.at(-1).text)); go();
});
await test('a lost session starts again with the current job', async () => {
  cloud.sessions.delete(ann.session); const n = cloud.fires.length; cloud.work = async (m) => m.report('back'); await use('message_agent', { agent: 'Ann', message: 'AFTER THE LOSS', new_job: true }); await is(ann, 'delivered'); assert.equal(cloud.fires.length, n + 1); assert.match(cloud.fires.at(-1).text, /AFTER THE LOSS/); assert.doesNotMatch(cloud.fires.at(-1).text, /# Your job\nLONG/);
});
await test('someone who forgets the report is asked for it', async () => {
  const { cloudTurn } = await import('../server/cloud.js'); const b = 'crew/quiet-1'; await G.pushLane(dir, 'main', b); const o = { turn: 'q1', last: sh(dir, 'rev-parse', 'main') };
  cloud.work = async (m) => { if (/not heard from you/.test(m.text)) m.report('forgot, sorry'); }; const seen = []; const t = cloudTurn({ dir, branch: b, url: FIRE, token: 'sk-ant-oat01-good-token', text: `origin HEAD:${b}\nDirector-Turn: q1\ngit checkout -B`, on: o }, (e) => { seen.push(e.type); if (e.type === 'saved' && o.sent && !o.asked) o.heard = Date.now() - 31 * 1000000; }); const r = await t.done; assert.equal(r.text, 'forgot, sorry'); assert.equal(o.asked, 0); G.dropRemote(dir, b);
});
await test('a full hour is waited out; an unclear start is never repeated', async () => {
  let k = 0; cloud.reply = () => k++ ? null : [429, { error: { message: 'hourly' } }, { 'retry-after': '1' }]; cloud.work = async (m) => m.report('later'); await use('recruit', { name: 'Dan', role: 'builder', brief: 'x' }); const d = s.find('Dan'); await wait(() => k); await is(d, 'delivered'); assert.equal(k, 2); assert.equal(hub.limitedUntil('claude'), null);
  k = 0; cloud.reply = () => { k++; throw new Error('cut'); }; const crash = (e) => {}; process.on('uncaughtException', crash); const srv = service.listeners('request')[0]; service.removeAllListeners('request'); service.on('request', (q) => { k++; q.socket.destroy(); }); k = 0;
  await use('recruit', { name: 'Eve', role: 'builder', brief: 'x' }); const e = s.find('Eve'); await is(e, 'failed'); await pause(700); assert.equal(k, 1); assert.match(e.error, /unclear/); service.removeAllListeners('request'); service.on('request', srv); process.off('uncaughtException', crash);
});
await test('what can\'t run in the cloud stays here, and the Director hears why', async () => {
  hub.store.tools = [{ id: 'blender', name: 'Blender', command: 'x', on: true }]; s.s.paused = true;
  for (const [o, m] of [[{ engine: 'chatgpt' }, /only Claude/], [{ tools: ['blender'] }, /outside tools/], [{ workspace: 'main_folder' }, /main folder/]]) assert.match(await use('recruit', { role: 'x', brief: 'x', where: 'cloud', ...o }), m);
  assert.match(await use('recruit', { role: 'x', brief: 'x', where: 'computer' }), /on this computer\./); for (const a of s.s.agents) if (a.status === 'queued') a.status = 'stopped'; s.s.paused = false; hub.store.tools = [];
});
await test('people in the cloud have their own limit and don\'t take places on this computer', async () => {
  hub.settings.maxCloud = 1; hub.settings.maxAgents = 1; const go = []; cloud.work = async (m) => { await new Promise((r) => go.push(r)); m.report('x'); }; await use('recruit', { name: 'Fay', role: 'x', brief: 'x' }); await use('recruit', { name: 'Gus', role: 'x', brief: 'x' }); const f = s.find('Fay'), g = s.find('Gus'); await is(f, 'working');
  assert.match(s.blocker(g), /in the cloud/); assert.equal(s.blocker({ id: 'z', engine: 'codex', where: 'computer', after: [], tools: [] }), null); await wait(() => go.length); go[0](); await is(f, 'delivered'); await wait(() => go.length > 1); go[1](); await is(g, 'delivered'); hub.settings.maxCloud = 4; hub.settings.maxAgents = 6;
});
await test('if the cloud task is gone, the job is done here and the user is told once', async () => {
  cloud.reply = () => [404, { error: { message: 'gone' } }]; const n = s.s.feed.length; let here = 0; const work = s.work.bind(s); s.work = async (a) => { if (a.where === 'computer') { here++; a.status = 'stopped'; assert.equal(a.session, null); assert.equal(a.brief, 'STILL TO DO'); return; } return work(a); };
  await use('recruit', { name: 'Hal', role: 'x', brief: 'STILL TO DO' }); const h = s.find('Hal'); await is(h, 'stopped'); assert.equal(here, 1); assert.equal(s.s.feed.slice(n).filter((f) => f.action === 'cloud').length, 1); assert.equal(s.cloudReady(), false); assert.equal(h.turns, 0); s.work = work;
});

console.log(bad ? `${bad} FAILED` : 'All good.');
await s.close(); service.close(); await pause(300); try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 }); } catch {}
process.exit(bad ? 1 : 0);
