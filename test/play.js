// Playing an agent's copy before it is merged, and pointing at a problem. Real files, a real git copy and real commands; no window.
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import http from 'node:http'; import assert from 'node:assert/strict'; import { execFileSync } from 'node:child_process';
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'director play '));
Object.assign(process.env, { DIRECTOR_DATA: path.join(root, 'data'), DIRECTOR_NO_BROWSER: '1', CODEX_HOME: path.join(root, 'codex'), GIT_CONFIG_GLOBAL: path.join(root, 'gc') }); fs.writeFileSync(process.env.GIT_CONFIG_GLOBAL, '');
let bad = 0; const test = async (name, f) => { try { await f(); console.log(`  ok  ${name}`); } catch (e) { bad++; console.log(`  XX  ${name}: ${String(e.stack || e).slice(0, 700)}`); } };
const G = await import('../server/git.js'), { startApp } = await import('../server/main.js'), { howToPlay } = await import('../server/preview.js');
const hub = await startApp({ port: 4971, window: false }); await hub.checked;
const api = async (p, b = {}) => { const r = await fetch(`http://127.0.0.1:${hub.port}/api/${p}`, { method: 'POST', headers: { 'content-type': 'application/json', cookie: `director_${hub.port}=${hub.key}` }, body: JSON.stringify({ project: 'g', ...b }) }), j = await r.json(); if (!r.ok) throw new Error(j.error); return j; };
const raw = (u, headers = {}) => new Promise((ok, no) => { const x = new URL(u); http.get({ host: x.hostname, port: x.port, path: u.slice(x.origin.length), headers }, (r) => { let t = ''; r.on('data', (d) => { t += d; }); r.on('end', () => ok({ status: r.statusCode, headers: r.headers, text: t })); }).on('error', no); });

const dir = path.join(root, 'My Game'); await G.init(dir); fs.mkdirSync(path.join(dir, 'game/vista'), { recursive: true });
fs.writeFileSync(path.join(dir, 'game/index.html'), 'main'); fs.writeFileSync(path.join(dir, 'game/vista/index.html'), 'main vista'); fs.writeFileSync(path.join(dir, 'game/a.js'), '0123456789'); fs.writeFileSync(path.join(dir, 'secret.txt'), 'no'); await G.commitAll(dir, 'start');
hub.store.projects.push({ id: 'g', name: 'Game', path: dir, opened: 1 }); const s = await hub.studio('g'); s.wake = () => {}; s.work = async () => {};
assert.equal(s.s.inbox.length, 0, 'a new game has nothing to catch up on'); const crew = async (name) => { s.recruit({ name, role: 'Renderer', brief: 'x', engine: 'claude' }); const a = s.find(name); a.branch = `crew/${name.toLowerCase()}`; a.dir = path.join(s.crewDir(), name.toLowerCase()); await G.addWorktree(dir, a.dir, a.branch, s.s.branch); a.turns = 1; a.status = 'delivered'; a.bare = false; fs.writeFileSync(path.join(a.dir, 'game/vista/index.html'), `${name} vista`); await G.commitAll(a.dir, `${name}'s vista`); return a; };
const rhea = await crew('Rhea'), vik = await crew('Viktor'), tool = (a, n, x) => s.mcpTools(a && a.id).find((t) => t.name === n).run(x), seen = (a) => s.agentView(a).playable;

await test('an agent says how to play their work, and it opens straight from the files', async () => {
  assert.equal(seen(rhea), false); await assert.rejects(api('play', { agent: rhea.id }), /nothing to preview yet/);
  assert.throws(() => tool(rhea, 'ready_to_play', { folder: 'nope' }), /no folder nope/); assert.throws(() => tool(rhea, 'ready_to_play', { folder: '..' }), /no folder/); assert.throws(() => tool(rhea, 'ready_to_play', { open: '/x' }), /folder or a command/);
  tool(rhea, 'ready_to_play', { folder: 'game', open: 'http://localhost:8080/vista/?a=1', how: 'WASD walks' }); assert.equal(seen(rhea), true); assert.equal(rhea.play.open, '/vista/?a=1');
  const { url } = await api('play', { agent: rhea.id }); assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\/vista\/\?a=1$/); assert.equal((await raw(url)).text, 'Rhea vista');
  assert.ok(!s.preview.busy, 'files alone never keep Director open'); s.preview.stop(rhea.id); assert.equal((await api('play', { agent: rhea.id })).url, url, 'the same address again, so saves stay');
});
await test('the files are safe: nothing outside the folder, no other names, never an old version', async () => {
  const b = new URL(s.preview.runs.get(rhea.id).url).origin;
  for (const p of ['/../secret.txt', '/%2e%2e/secret.txt', '/..%2fsecret.txt', '/%2e%2e%5csecret.txt', '/.git', '/nope']) assert.equal((await raw(b + p)).status, 404, p);
  assert.equal((await raw(`${b}/`, { host: 'evil.example' })).status, 403); const r = await raw(`${b}/a.js`, { range: 'bytes=2-4' }); assert.equal(r.status, 206); assert.equal(r.text, '234'); assert.equal(r.headers['cache-control'], 'no-store'); assert.match(r.headers['content-type'], /javascript/);
  const m = await raw(`${b}/vista?x=1`); assert.equal(m.status, 301); assert.equal(m.headers.location, '/vista/?x=1'); assert.equal((await raw(`${b}//evil.example/..`)).headers.location?.startsWith('//') || false, false);
  if (process.platform !== 'win32') { fs.symlinkSync(path.join(dir, 'secret.txt'), path.join(rhea.dir, 'game/link.txt')); assert.equal((await raw(`${b}/link.txt`)).status, 404); fs.rmSync(path.join(rhea.dir, 'game/link.txt')); }
});
await test('the Director gives a card with a button; the window can only press it', async () => {
  assert.throws(() => tool(null, 'let_user_play', { title: 'x', agent: 'Viktor' }), /Say how to preview/); assert.throws(() => tool(null, 'let_user_play', { title: 'x', folder: 'nope' }), /no folder nope in the project/);
  tool(null, 'let_user_play', { title: 'Rhea\'s shrine', message: 'Look at the snow.', agent: 'Rhea' }); const r = s.s.feed.at(-1); assert.equal(r.type, 'play'); assert.equal(r.status, 'shown', 'it never blocks the Director'); assert.equal(r.how, 'WASD walks'); assert.equal(r.way.open, '/vista/?a=1');
  tool(null, 'let_user_play', { title: 'Viktor\'s', agent: 'Viktor', folder: 'game', open: '/vista/' }); const c = s.s.feed.at(-1);
  await assert.rejects(api('play', { card: 'x', way: { command: 'echo no' } }), /gone/); assert.equal((await raw((await api('play', { card: c.id, way: { command: 'echo no' } })).url)).text, 'Viktor vista'); assert.equal((await raw((await api('play', { card: r.id })).url)).text, 'Rhea vista');
});
await test('a game with a command: starts, says where it is, stops; one with its own window too', async () => {
  fs.writeFileSync(path.join(dir, 'serve.cjs'), "const s=require('http').createServer((q,r)=>r.end('served '+q.url)).listen(0,'127.0.0.1',()=>console.log('open http://127.0.0.1:'+s.address().port+'/'))");
  tool(null, 'set_commands', { run: 'node serve.cjs' }); const [{ url }, again] = await Promise.all([api('play', {}), api('play', {})]); assert.equal(again.url, url, 'pressed twice, started once'); assert.equal((await raw(url)).text, 'served /'); assert.ok(s.preview.busy);
  await api('play/stop'); assert.ok(!s.preview.busy); tool(null, 'set_commands', { folder: 'game', open: '/vista/' }); assert.equal((await raw((await api('play', {})).url)).text, 'main vista'); tool(null, 'set_commands', { folder: '' }); s.preview.stop(); await new Promise((r) => setTimeout(r, 400)); await assert.rejects(raw(url));
  tool(vik, 'ready_to_play', { command: 'node -e "0"' }); const r = await api('play', { agent: vik.id }); assert.deepEqual(r, { url: null, status: 'stopped' }); assert.equal(s.preview.played()[0].name, "Viktor's work", 'it may still be on the screen');
  vik.play = { command: 'node -e "process.exit(3)"' }; await assert.rejects(api('play', { agent: vik.id }), /didn't start/); vik.play = { folder: 'game', open: '/vista/' };
});
const pic = `data:image/jpeg;base64,${Buffer.from('picture').toString('base64')}`;
await test('pointing: the Director gets the pictures, the words and exactly which version', async () => {
  await api('play', { agent: rhea.id }); const a = await api('point/about'); assert.equal(a.played[0].name, "Rhea's work"); assert.equal(a.played[0].project, 'g'); assert.equal(a.project.id, 'g');
  s.s.inbox.length = 0; await api('point', { key: a.played[0].key, text: ' snow looks flat ', picture: pic, close: pic }); const i = s.s.inbox[0], f = s.s.feed.at(-1), head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: rhea.dir, encoding: 'utf8' }).slice(0, 10);
  assert.equal(i.from, 'user'); assert.match(i.text, /^snow looks flat\n/); assert.ok(i.text.includes(`the unmerged work of Rhea (Renderer), in ${rhea.dir}`) && i.text.includes(head) && i.text.includes('/vista/?a=1')); assert.equal(i.images.length, 2); assert.equal(fs.readFileSync(i.images[0], 'utf8'), 'picture');
  assert.equal(f.kind, 'user'); assert.equal(f.text, 'snow looks flat'); assert.equal(f.about, "Previewing Rhea's work"); assert.equal(f.images.length, 1); await assert.rejects(api('point', { text: 'x' }), /picture is missing/);
  await api('play', { agent: vik.id }); const w = (await api('point/about')).played; assert.deepEqual(w.map((x) => x.name), ["Viktor's work", "Rhea's work"], 'the latest first'); await api('point', { key: w[1].key, picture: pic }); assert.match(s.s.inbox.at(-1).text, /^\(no words, only the marks\)[\s\S]*previewing Rhea's work/);
  await api('point', { inside: true, text: 'here', picture: pic }); assert.match(s.s.inbox.at(-1).text, /own window, outside the preview/); s.preview.stopAll(); assert.deepEqual((await api('point/about')).played, []); await api('point', { text: 'here', picture: pic }); assert.match(s.s.inbox.at(-1).text, /Nothing was started from Director/);
  await api('settings', { pointKey: 'F9' }); assert.equal(hub.settings.pointKey, 'F9'); await api('settings', { pointKey: 'Alt+F4' }); assert.equal(hub.settings.pointKey, 'F9');
});
await test('merged work still has its button and plays in the game itself; people who left have none', async () => {
  rhea.status = 'merged'; assert.equal(seen(rhea), true); assert.equal((await raw((await api('play', { agent: rhea.id })).url)).text, 'main vista'); await api('point', { key: rhea.id, text: 'x', picture: pic }); assert.match(s.s.inbox.at(-1).text, /the main version, in .*My Game, started from the card of Rhea \(Renderer\)/);
  s.recruit({ name: 'Ula', role: 'Unreal', brief: 'x', engine: 'claude', workspace: 'main_folder' }); const u = s.find('Ula'); u.turns = 1; tool(u, 'ready_to_play', { folder: 'game' }); u.status = 'merged'; assert.equal(seen(u), true); assert.equal((await raw((await api('play', { agent: u.id })).url)).text, 'main');
  await api('play', { agent: vik.id }); assert.ok(s.preview.runs.has(vik.id)); await tool(null, 'dismiss_agent', { agent: 'Viktor' }); assert.ok(!s.preview.runs.has(vik.id)); assert.ok(!fs.existsSync(vik.dir)); assert.equal(seen(vik), false);
  assert.deepEqual(howToPlay({ folder: ' a ', open: 'x', junk: 1 }), { folder: 'a', open: 'x' });
});
await test('a Director from before 2.0 hears once what is new', async () => { s.s.inbox.length = 0; delete s.s.knows; s.s.director.session = 'x'; await s.open(); await s.open(); assert.equal(s.s.inbox.length, 1); assert.match(s.s.inbox[0].text, /let_user_play/); });
console.log(bad ? `${bad} failed` : 'Playing and pointing work.'); await s.close(); fs.rmSync(root, { recursive: true, force: true }); process.exit(bad ? 1 : 0);
