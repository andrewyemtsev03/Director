// Nobody's work may get lost on its way into the game. Uses a real git repository, but no CLIs and no models.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'director safety '));
process.env.DIRECTOR_DATA = path.join(root, 'data');
process.env.GIT_CONFIG_GLOBAL = path.join(root, 'gitconfig');
// Keep fixture bytes stable on Windows even if system Git converts line endings.
fs.writeFileSync(process.env.GIT_CONFIG_GLOBAL, '[core]\n autocrlf=false\n');
const { Studio } = await import('../server/studio.js'); const G = await import('../server/git.js'); const { Store } = await import('../server/store.js');

const store = new Store();
const hub = { store, settings: { ...store.settings, paths: {} }, engines: {}, tools: [], limits: {}, painting: 0, token: () => 't', mcpUrl: () => 'http://127.0.0.1:1/x', broadcast() {}, limitedUntil: () => null, toolUser: () => null, spent() {}, authProblem() {}, limit() {}, pumpImages() {} };
const sh = (dir, ...a) => execFileSync('git', a, { cwd: dir, encoding: 'utf8' }).trim();
const write = (dir, f, t) => { const p = path.join(dir, f); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, t); };
const read = (dir, f) => { try { return fs.readFileSync(path.join(dir, f), 'utf8'); } catch { return null; } };
const wait = async (f) => { for (let i = 0; i < 100; i++) { if (await f()) return; await new Promise((r) => setTimeout(r, 100)); } throw new Error('Timed out'); };
let n = 0;
async function game(prepare) {
  const dir = path.join(root, `Game ${++n}`); await G.init(dir); await prepare?.(dir);
  const s = new Studio(hub, { id: `p${n}`, path: dir, name: 'Game' }); s.wake = () => {}; s.tick = () => {}; await s.open(); return s;
}
const hire = async (s, name) => { const a = s.recruit({ name, role: 'builder', brief: 'x', engine: 'claude' }); await s.ensureCopy(a); a.turns = 1; return a; };
const finish = async (s, a) => { a.report = 'did it'; a.half = false; const note = await s.saveWork(a); a.status = 'delivered'; return note; };
const use = (s, name, args) => s.mcpTools(null).find((t) => t.name === name).run(args);
// Everything work() does before the CLI would start. The CLI itself is replaced by one that isn't there.
const begin = async (s, a) => { a.status = 'preparing'; const fail = s.fail; s.fail = () => {}; hub.settings.paths = {}; const E = await import('../server/engines.js'); E.configureEngines({ paths: { claude: '/no/such/claude' } }); await s.work(a); s.fail = fail; a.half = false; a.status = 'stopped'; };

let bad = 0;
const only = process.env.ONLY;
const test = async (name, f) => { if (only && !name.includes(only)) return; try { await f(); console.log(`  ok  ${name}`); } catch (e) { bad++; console.log(`  XX  ${name}: ${String(e.stack || e).slice(0, 700)}`); } };
const BIN = (x) => Buffer.from([0, 1, 2, 0, x]);

await test('a written report goes through independent review and merge without a preview or build', async () => {
  const { crewProgress } = await import('../web/progress.js');
  const s = await game();
  s.begin('Prepare a visitor guide');
  assert.match(s.s.inbox.at(-1).text, /described their project/);
  const writer = await hire(s, 'Lena');
  write(writer.dir, 'guide.md', '# Visitor guide');
  await s.settle(writer, { ok: true, text: 'Drafted guide.md' });
  assert.equal(writer.status, 'delivered');
  assert.equal(read(s.path, 'guide.md'), null);
  const reviewer = s.recruit({ name: 'Noor', role: 'Editor', brief: 'Check guide.md', inside_agent: 'Lena' });
  assert.equal(read(reviewer.dir, 'guide.md'), '# Visitor guide');
  await s.settle(reviewer, { ok: true, text: 'Checked the heading' });
  assert.equal(crewProgress(s.view().agents).xp, 10);
  await use(s, 'merge_work', { agent: 'Lena', summary: 'Visitor guide' });
  assert.equal(read(s.path, 'guide.md'), '# Visitor guide');
  assert.ok(!s.view().agents.some((a) => a.playable));
  assert.equal(crewProgress(s.view().agents).xp, 35);
  await s.close();
  const restored = new Studio(hub, { id: s.id, path: s.path, name: 'Visitor guide' });
  assert.equal(crewProgress(restored.view().agents).xp, 35);
  await restored.close();
});

async function clash() {
  const s = await game(async (d) => { write(d, 'hero.glb', BIN(1)); write(d, 'old.png', BIN(1)); await G.commitAll(d, 'art'); });
  const a = await hire(s, 'Ann'), b = await hire(s, 'Bob');
  write(a.dir, 'hero.glb', BIN(65)); fs.rmSync(path.join(a.dir, 'old.png')); await finish(s, a); await use(s, 'merge_work', { agent: 'Ann', summary: 'a' });
  write(b.dir, 'hero.glb', BIN(66)); write(b.dir, 'old.png', BIN(66)); await finish(s, b);
  await assert.rejects(use(s, 'merge_work', { agent: 'Bob', summary: 'b' }), /hero\.glb/);
  return { s, b };
}
const lastByte = (d, f) => fs.readFileSync(path.join(d, f)).at(-1);

await test('two versions of a model: nobody is overwritten without a decision', async () => {
  const { s, b } = await clash();
  await begin(s, b); assert.match(await finish(s, b), /choose_version/); // sent back, and did nothing about it
  await assert.rejects(use(s, 'merge_work', { agent: 'Bob', summary: 'b' }), /choose_version/);
  assert.equal(lastByte(s.path, 'hero.glb'), 65);
});
await test('choosing the game\'s version keeps it, choosing the agent\'s replaces it', async () => {
  const { s, b } = await clash();
  await use(s, 'choose_version', { agent: 'Bob', file: 'hero.glb', keep: 'game' }); await use(s, 'choose_version', { agent: 'Bob', file: 'old.png', keep: 'agent' });
  await use(s, 'merge_work', { agent: 'Bob', summary: 'b' }); assert.equal(lastByte(s.path, 'hero.glb'), 65); assert.equal(lastByte(s.path, 'old.png'), 66);
  const t = await clash();
  await use(t.s, 'choose_version', { agent: 'Bob', file: 'hero.glb', keep: 'agent' }); await use(t.s, 'choose_version', { agent: 'Bob', file: 'old.png', keep: 'game' });
  await use(t.s, 'merge_work', { agent: 'Bob', summary: 'b' }); assert.equal(lastByte(t.s.path, 'hero.glb'), 66); assert.equal(read(t.s.path, 'old.png'), null);
});
await test('choosing still works after the agent was sent back', async () => {
  const { s, b } = await clash(); await begin(s, b); await finish(s, b);
  await use(s, 'choose_version', { agent: 'Bob', file: 'hero.glb', keep: 'game' }); await use(s, 'choose_version', { agent: 'Bob', file: 'old.png', keep: 'game' });
  await use(s, 'merge_work', { agent: 'Bob', summary: 'b' }); assert.equal(lastByte(s.path, 'hero.glb'), 65); assert.equal(read(s.path, 'old.png'), null);
});
await test('code that clashes still goes back with markers', async () => {
  const s = await game(async (d) => { write(d, 'a.js', 'one\n'); await G.commitAll(d, 'a'); }); const a = await hire(s, 'Ann'), b = await hire(s, 'Bob');
  write(a.dir, 'a.js', 'ann\n'); await finish(s, a); await use(s, 'merge_work', { agent: 'Ann', summary: 'a' }); write(b.dir, 'a.js', 'bob\n'); await finish(s, b);
  await assert.rejects(use(s, 'merge_work', { agent: 'Bob', summary: 'b' }), /conflict markers/); assert.match(read(b.dir, 'a.js'), /<<<<<<< /);
  await begin(s, b); await assert.rejects(use(s, 'merge_work', { agent: 'Bob', summary: 'b' }), /markers/);
  write(b.dir, 'a.js', 'ann\nbob\n'); assert.equal(await finish(s, b), ''); await use(s, 'merge_work', { agent: 'Bob', summary: 'b' }); assert.equal(read(s.path, 'a.js'), 'ann\nbob\n');
});

async function undone() {
  const s = await game(); const a = await hire(s, 'Ann'); write(a.dir, 'boss.js', 'boss\n'); await finish(s, a); await use(s, 'merge_work', { agent: 'Ann', summary: 'Boss' });
  const said = await use(s, 'undo_merge', { commit: sh(s.path, 'rev-parse', '--short', 'HEAD') }); assert.equal(read(s.path, 'boss.js'), null); return { s, a, said };
}
await test('undone work can be brought back, repaired and merged again', async () => {
  const { s, a, said } = await undone(); assert.match(said, /bring_back/);
  await use(s, 'message_agent', { agent: 'Ann', message: 'repair', bring_back: true }); await begin(s, a); assert.equal(read(a.dir, 'boss.js'), 'boss\n');
  write(a.dir, 'fix.js', 'x'); await finish(s, a); await use(s, 'merge_work', { agent: 'Ann', summary: 'Boss again' }); assert.equal(read(s.path, 'boss.js'), 'boss\n'); assert.equal(read(s.path, 'fix.js'), 'x');
});
await test('undone work stays out when the next job is something else', async () => {
  const { s, a } = await undone(); await use(s, 'message_agent', { agent: 'Ann', message: 'new job' }); await begin(s, a);
  write(a.dir, 'other.js', 'x'); await finish(s, a); await use(s, 'merge_work', { agent: 'Ann', summary: 'Other' }); assert.equal(read(s.path, 'boss.js'), null); assert.equal(read(s.path, 'other.js'), 'x');
});
await test('undone work that clashes with later work comes back with markers, never saved half-done', async () => {
  const s = await game(async (d) => { write(d, 'a.js', 'one\n'); await G.commitAll(d, 'a'); }); const a = await hire(s, 'Ann');
  write(a.dir, 'a.js', 'ann\n'); await finish(s, a); await use(s, 'merge_work', { agent: 'Ann', summary: 'a' }); await use(s, 'undo_merge', { commit: sh(s.path, 'rev-parse', 'HEAD') });
  write(s.path, 'a.js', 'two\n'); await G.commitAll(s.path, 'later');
  await use(s, 'message_agent', { agent: 'Ann', message: 'repair', bring_back: true }); await begin(s, a); await begin(s, a); // cut short once, then started again
  assert.match(read(a.dir, 'a.js'), /<<<<<<< /); assert.doesNotMatch(sh(a.dir, 'show', 'HEAD:a.js'), /<<<</);
  write(a.dir, 'a.js', 'two\nann\n'); await finish(s, a); await use(s, 'merge_work', { agent: 'Ann', summary: 'b' }); assert.equal(read(s.path, 'a.js'), 'two\nann\n');
});

await test('someone who comes back after a long time starts from the latest game', async () => {
  const s = await game(); const l = [];
  for (const x of ['Ann', 'Bob', 'Cyd', 'Dan', 'Eve', 'Fay']) { const a = await hire(s, x); write(a.dir, `${x}.js`, x); await finish(s, a); await use(s, 'merge_work', { agent: x, summary: x }); l.push(a); }
  await wait(() => !fs.existsSync(l[0].dir)); await use(s, 'message_agent', { agent: 'Ann', message: 'next' }); await begin(s, l[0]);
  assert.equal(sh(l[0].dir, 'rev-list', '--count', 'HEAD..main'), '0'); assert.equal(read(l[0].dir, 'Fay.js'), 'Fay');
});
await test('someone who was stopped gets the latest game and keeps what they had', async () => {
  const s = await game(async (d) => { write(d, 'a.js', '1\n2\n3\n4\n5\n6\n7\n8\n9\n'); await G.commitAll(d, 'a'); }); const a = await hire(s, 'Ann'), b = await hire(s, 'Bob');
  write(a.dir, 'a.js', 'top\n2\n3\n4\n5\n6\n7\n8\n9\n'); await finish(s, a); await use(s, 'merge_work', { agent: 'Ann', summary: 'a' });
  write(b.dir, 'a.js', '1\n2\n3\n4\n5\n6\n7\n8\nend\n'); b.status = 'stopped'; await use(s, 'message_agent', { agent: 'Bob', message: 'go on' }); await begin(s, b); assert.equal(read(b.dir, 'a.js'), 'top\n2\n3\n4\n5\n6\n7\n8\nend\n');
});

await test('files too big to save survive dismissing and tidying up', async () => {
  const s = await game(); const a = await hire(s, 'Ann'); const big = path.join(a.dir, 'world.bin'); write(a.dir, 'x.js', 'x'); fs.writeFileSync(big, ''); fs.truncateSync(big, 96 * 1024 * 1024);
  await finish(s, a); assert.match(await use(s, 'merge_work', { agent: 'Ann', summary: 'x' }), /world\.bin/);
  for (const x of ['Bob', 'Cyd', 'Dan', 'Eve', 'Fay']) { const b = await hire(s, x); write(b.dir, `${x}.js`, x); await finish(s, b); await use(s, 'merge_work', { agent: x, summary: x }); }
  await s.tidy(); assert.ok(fs.existsSync(big), 'tidying up'); assert.match(await use(s, 'dismiss_agent', { agent: 'Ann' }), /world\.bin/); assert.ok(fs.existsSync(big), 'dismissing');
  const b = s.find('Fay'); await use(s, 'dismiss_agent', { agent: 'Fay' }); assert.ok(!fs.existsSync(b.dir), 'others still go');
});

await test('work is never deleted when git can\'t tell whether it was merged', async () => {
  const s = await game(), a = await hire(s, 'Kai'), has = async (n) => (await G.branches(s.path)).includes(n), main = s.s.branch; fs.writeFileSync(path.join(a.dir, 'kai.txt'), 'work'); await G.commitAll(a.dir, 'kai');
  const b = await hire(s, 'Una'), c = await hire(s, 'Ned'); s.s.branch = 'gone';
  await assert.rejects(s.combine(a), /main folder is on the branch/); assert.equal(await G.unmerged(s.path, a.branch, 'gone'), null); assert.equal(await G.unmerged(s.path, 'crew/nobody', 'gone'), 0);
  assert.match(await s.dismiss('Kai'), /could not tell.*kept on the branch/); assert.ok(await has(a.branch), 'the work is still there'); assert.equal(await G.git(s.path, ['show', `${a.branch}:kai.txt`]).then((r) => r.out), 'work');
  s.s.branch = main; await s.dismiss('Una'); assert.ok(!await has(b.branch), 'a branch with nothing new still goes');
  fs.writeFileSync(path.join(c.dir, 'ned.txt'), 'x'); assert.match(await s.dismiss('Ned'), /unmerged work is kept/); assert.ok(await has(c.branch));
});
await test('a game\'s own build, temp and saved folders are kept; engine output is not', async () => {
  const s = await game(); const a = await hire(s, 'Ann');
  for (const f of ['src/build/place.js', 'src/temp/x.js', 'src/Saved/slot.js', 'src/library/book.js', 'src/logs/x.js', 'build/out.js', 'Temp/x', 'Library/x', 'Saved/x', 'node_modules/a/x.js', 'unity/Library/PackageCache/x']) write(a.dir, f, 'x');
  await finish(s, a); assert.deepEqual(a.changes.files.map((f) => f.file).sort(), ['src/Saved/slot.js', 'src/build/place.js', 'src/library/book.js', 'src/logs/x.js', 'src/temp/x.js']);
});
const OLD = '# Dependencies and build output\nnode_modules/\ndist/\nbuild/\n.cache/\n*.log\n\n# Unity\n[Ll]ibrary/\n[Tt]emp/\n[Oo]bj/\n[Ll]ogs/\n[Uu]ser[Ss]ettings/\n\n# Unreal\nBinaries/\nDerivedDataCache/\nIntermediate/\nSaved/\n\n# Godot\n.godot/\n';
await test('existing projects get the better rules, but only if the rules are ours and nothing floods in', async () => {
  const a = await game((d) => { write(d, '.gitignore', `${OLD}mine/\n`.replace(/\n/g, '\r\n')); write(d, 'src/build/x.js', 'x'); return G.commitAll(d, 'x'); });
  const t = read(a.path, '.gitignore'); assert.match(t, /\r\n\/build\/\r\n/); assert.match(t, /mine\//); assert.doesNotMatch(t, /[^\r]\n/); assert.equal(sh(a.path, 'status', '--porcelain', '-uall'), '?? src/build/x.js');
  const b = await game((d) => { write(d, '.gitignore', 'build/\n'); return G.commitAll(d, 'x'); }); assert.equal(read(b.path, '.gitignore'), 'build/\n');
  const c = await game((d) => { write(d, '.gitignore', OLD); for (let i = 0; i < 201; i++) write(d, `app/build/${i}.o`, 'x'); return G.commitAll(d, 'x'); }); assert.equal(read(c.path, '.gitignore'), OLD);
});

await test('merging earlier work leaves the next job waiting, and half-done work can\'t be merged', async () => {
  const s = await game(); const a = await hire(s, 'Ann'); write(a.dir, 'x.js', 'x'); await finish(s, a);
  await use(s, 'message_agent', { agent: 'Ann', message: 'next job' }); await use(s, 'merge_work', { agent: 'Ann', summary: 'x' });
  assert.equal(read(s.path, 'x.js'), 'x'); assert.equal(a.status, 'queued'); assert.equal(a.notes.length, 1);
  a.half = true; write(a.dir, 'half.js', 'x'); await assert.rejects(use(s, 'merge_work', { agent: 'Ann', summary: 'x' }), /middle of the job/); assert.equal(read(s.path, 'half.js'), null);
});

// ---- jobs: what someone is told and what the user sees
const lastPrompt = (s, a) => s.logOf(a.id).filter((l) => ['job', 'message'].includes(l.type)).at(-1);
const jobBegin = async (s, a) => { let sent; const settle = s.settle; s.settle = async (x, r, prompt, notes) => { sent = { prompt, notes }; }; await begin(s, a); s.settle = settle; return sent; };
await test('a new job replaces the old one, which is kept with its report', async () => {
  const s = await game(); const a = await hire(s, 'Ann'); a.brief = 'JOB ONE'; a.session = 's'; write(a.dir, 'a.js', 'x'); await finish(s, a); await use(s, 'merge_work', { agent: 'Ann', summary: 'a' });
  await use(s, 'message_agent', { agent: 'Ann', message: 'JOB TWO', new_job: true, role: 'menu builder' });
  assert.equal(a.brief, 'JOB TWO'); assert.equal(a.role, 'Menu builder'); assert.equal(a.report, null); assert.deepEqual(a.jobs.map((j) => [j.brief, j.role, j.report]), [['JOB ONE', 'Builder', 'did it']]);
  const { prompt } = await jobBegin(s, a); assert.match(prompt, /new job for you[\s\S]*JOB TWO/); assert.doesNotMatch(prompt, /JOB ONE/); assert.equal(lastPrompt(s, a).text, 'JOB TWO');
});
await test('notes stay notes, and a finished agent\'s next message is a job even if the Director forgets to say so', async () => {
  const s = await game(); const a = await hire(s, 'Ann'); a.brief = 'JOB ONE'; a.session = 's'; write(a.dir, 'a.js', 'x'); await finish(s, a);
  await use(s, 'message_agent', { agent: 'Ann', message: 'a bit faster' }); assert.equal(a.brief, 'JOB ONE'); assert.deepEqual(a.jobNotes.map((n) => n.text), ['a bit faster']);
  assert.match((await jobBegin(s, a)).prompt, /^The Director says:\na bit faster$/); await finish(s, a); await use(s, 'merge_work', { agent: 'Ann', summary: 'a' });
  await use(s, 'message_agent', { agent: 'Ann', message: 'JOB TWO' }); assert.equal(a.brief, 'JOB TWO'); assert.deepEqual(a.jobNotes, []); assert.equal(a.jobs[0].notes.length, 1);
});
await test('a job given to someone who is busy waits until the current one is done', async () => {
  const s = await game(); const a = await hire(s, 'Ann'); a.brief = 'JOB ONE'; a.session = 's'; a.status = 'working'; a.half = true; write(a.dir, 'a.js', 'x');
  await use(s, 'message_agent', { agent: 'Ann', message: 'JOB TWO', new_job: true }); await use(s, 'message_agent', { agent: 'Ann', message: 'JOB THREE', new_job: true }); assert.equal(a.brief, 'JOB ONE');
  await s.settle(a, { ok: false, error: 'overloaded' }, 'p'); assert.equal(a.status, 'queued'); const p = (await jobBegin(s, a)).prompt; assert.match(p, /interrupted/); assert.doesNotMatch(p, /JOB TWO/); assert.equal(a.brief, 'JOB ONE'); // finishes the first one first
  await s.settle(a, { ok: true, text: 'one is done' }, 'p'); assert.equal(a.status, 'queued'); assert.match((await jobBegin(s, a)).prompt, /JOB TWO/); assert.equal(a.jobs[0].report, 'one is done');
  await s.settle(a, { ok: true, text: 'two is done' }, 'p'); assert.match((await jobBegin(s, a)).prompt, /JOB THREE/); await s.settle(a, { ok: true, text: 'three' }, 'p'); assert.equal(a.status, 'delivered'); assert.equal(a.report, 'three'); assert.equal(a.next.length, 0);
});
await test('after an interruption, someone with several jobs is told which one is meant', async () => {
  const s = await game(); const a = await hire(s, 'Ann'); a.brief = 'JOB ONE'; a.session = 's'; await finish(s, a); a.status = 'merged'; await use(s, 'message_agent', { agent: 'Ann', message: 'JOB TWO', new_job: true });
  await jobBegin(s, a); a.status = 'working'; a.half = true; await s.settle(a, { ok: false, error: 'overloaded' }, 'p'); const p = (await jobBegin(s, a)).prompt; assert.match(p, /JOB TWO/); assert.doesNotMatch(p, /JOB ONE/);
});
await test('someone whose conversation was lost gets the current job, never an old one', async () => {
  const s = await game(); const a = await hire(s, 'Ann'); a.brief = 'JOB ONE'; a.session = 's'; await finish(s, a); a.status = 'merged';
  await use(s, 'message_agent', { agent: 'Ann', message: 'JOB TWO', new_job: true }); await use(s, 'message_agent', { agent: 'Ann', message: 'and blue', new_job: false });
  const { prompt, notes } = await jobBegin(s, a); await s.settle(a, { ok: false, error: 'No conversation found' }, prompt, notes); assert.equal(a.session, null); assert.equal(a.status, 'queued');
  const again = (await jobBegin(s, a)).prompt; assert.match(again, /# Your job\nJOB TWO/); assert.doesNotMatch(again, /JOB ONE/); assert.equal(again.split('and blue').length, 2); assert.match(again, /conversation was lost/); assert.match(again, /don't do them again:\n- did it/);
});
await test('people hired before this version keep what the Director told them', async () => {
  const s = await game(); const a = await hire(s, 'Ann'); a.brief = 'JOB ONE'; for (const k of ['jobs', 'jobNotes', 'next']) delete a[k]; s.log(a, 'job', 'JOB ONE'); s.log(a, 'message', 'The Director says:\nJOB TWO'); await finish(s, a);
  assert.deepEqual(s.notesOf(a).map((n) => n.text), ['JOB TWO']); await use(s, 'message_agent', { agent: 'Ann', message: 'JOB THREE', new_job: true }); assert.equal(a.jobs[0].notes[0].text, 'JOB TWO'); assert.equal(a.brief, 'JOB THREE');
});

const check = (js) => `node -e "${js}"`;
await test('work that breaks the game stays out, with the reason', async () => {
  const s = await game(); s.s.commands.check = check("if(require('fs').existsSync('bad.js')){console.log('BOOM line 7');process.exit(1)}");
  const a = await hire(s, 'Ann'); write(a.dir, 'bad.js', 'x'); await finish(s, a); const was = sh(s.path, 'rev-parse', 'HEAD');
  await assert.rejects(use(s, 'merge_work', { agent: 'Ann', summary: 'x' }), /BOOM line 7/); assert.equal(sh(s.path, 'rev-parse', 'HEAD'), was); assert.equal(a.status, 'delivered');
  fs.rmSync(path.join(a.dir, 'bad.js')); write(a.dir, 'good.js', 'x'); await finish(s, a); assert.match(await use(s, 'merge_work', { agent: 'Ann', summary: 'x' }), /check passed/); assert.equal(read(s.path, 'good.js'), 'x');
});
await test('two changes that only break the game together are caught', async () => {
  const s = await game(); s.s.commands.check = check("const f=require('fs').existsSync;process.exit(f('a.js')&&f('b.js')?1:0)"); const a = await hire(s, 'Ann'), b = await hire(s, 'Bob');
  write(a.dir, 'a.js', 'x'); write(b.dir, 'b.js', 'x'); await finish(s, a); await finish(s, b);
  const r = await Promise.allSettled([use(s, 'merge_work', { agent: 'Ann', summary: 'a' }), use(s, 'merge_work', { agent: 'Bob', summary: 'b' })]); assert.deepEqual(r.map((x) => x.status), ['fulfilled', 'rejected']); assert.equal(read(s.path, 'b.js'), null);
});
await test('the check runs again when the game changed meanwhile, and setup runs when something is missing', async () => {
  const s = await game(); const count = path.join(root, 'count').replace(/\\/g, '/'); s.s.commands.check = check(`require('fs').appendFileSync('${count}','x');setTimeout(()=>{},700)`);
  const a = await hire(s, 'Ann'); write(a.dir, 'a.js', 'x'); await finish(s, a); const m = use(s, 'merge_work', { agent: 'Ann', summary: 'a' });
  await wait(() => fs.existsSync(count)); await use(s, 'update_vision', { content: 'New' }); await m; assert.equal(fs.readFileSync(count, 'utf8'), 'xx'); assert.equal(read(s.path, 'a.js'), 'x');
  Object.assign(s.s.commands, { check: check("process.exit(require('fs').existsSync('build/ready')?0:1)"), setup: check("require('fs').mkdirSync('build',{recursive:true});require('fs').writeFileSync('build/ready','')") });
  write(a.dir, 'c.js', 'x'); await finish(s, a); assert.match(await use(s, 'merge_work', { agent: 'Ann', summary: 'c' }), /check passed/);
});
// ---- several at once
const runs = path.join(root, 'runs').replace(/\\/g, '/'); const counted = (js) => { fs.writeFileSync(runs, ''); return check(`require('fs').appendFileSync('${runs}','x');${js}`); }; const ran = () => fs.readFileSync(runs, 'utf8').length;
const crew = async (s, files) => { const l = []; for (const [n, f] of Object.entries(files)) { const a = await hire(s, n); for (const [k, v] of Object.entries(f)) write(a.dir, k, v); await finish(s, a); l.push(a); } return l; };
const together = (s, ...n) => use(s, 'merge_work', { agent: n[0], summary: `By ${n[0]}`, others: n.slice(1).map((x) => ({ agent: x, summary: `By ${x}` })) });
await test('six finished jobs go in after one check, each as its own step that can be undone', async () => {
  const s = await game(); s.s.commands.check = counted(''); const names = ['Ann', 'Bob', 'Cyd', 'Dan', 'Eve', 'Fay'], l = await crew(s, Object.fromEntries(names.map((n) => [n, { [`${n}.js`]: n }])));
  const said = await together(s, ...names); assert.equal(ran(), 1); assert.equal((said.match(/Merged\./g) || []).length, 6); for (const n of names) assert.equal(read(s.path, `${n}.js`), n); assert.ok(l.every((a) => a.status === 'merged' && a.sha)); assert.equal(new Set(l.map((a) => a.sha)).size, 6);
  assert.deepEqual((await G.log(s.path, 6)).map((c) => c.subject).reverse(), names.map((n) => `By ${n}`)); await use(s, 'undo_merge', { commit: l[2].sha }); assert.equal(read(s.path, 'Cyd.js'), null); assert.equal(read(s.path, 'Dan.js'), 'Dan'); assert.equal(sh(s.path, 'status', '--porcelain'), '');
});
await test('one broken job in a group is found and stays out; the others go in', async () => {
  const s = await game(); s.s.commands.check = counted("if(require('fs').existsSync('bad.js')){console.log('BOOM');process.exit(1)}"); const l = await crew(s, { Ann: { 'a.js': '1' }, Bob: { 'b.js': '1' }, Cyd: { 'bad.js': '1' }, Dan: { 'd.js': '1' } });
  const said = await together(s, 'Ann', 'Bob', 'Cyd', 'Dan'); assert.match(said, /Cyd: Not merged[\s\S]*BOOM/); assert.equal((said.match(/Merged\./g) || []).length, 3); assert.equal(l[2].status, 'delivered'); assert.equal(read(s.path, 'bad.js'), null); assert.equal(read(s.path, 'd.js'), '1'); assert.ok(!s.merging.size);
});
await test('two jobs in a group that clash with each other: the first goes in, the second goes back with markers', async () => {
  const s = await game(async (d) => { write(d, 'a.js', 'one\n'); await G.commitAll(d, 'a'); }); s.s.commands.check = counted(''); const l = await crew(s, { Ann: { 'a.js': 'ann\n' }, Bob: { 'a.js': 'bob\n' }, Cyd: { 'c.js': '1' } });
  const said = await together(s, 'Ann', 'Bob', 'Cyd'); assert.match(said, /Bob: Not merged[\s\S]*conflict markers/); assert.equal(read(s.path, 'a.js'), 'ann\n'); assert.equal(read(s.path, 'c.js'), '1'); assert.match(read(l[1].dir, 'a.js'), /<<<<<<< /);
});
await test('what finishes during a check forms the next group, and a change to the game in between is noticed', async () => {
  const s = await game(); s.s.commands.check = counted('setTimeout(()=>{},900)'); await crew(s, { Ann: { 'a.js': '1' }, Bob: { 'b.js': '1' }, Cyd: { 'c.js': '1' }, Dan: { 'd.js': '1' } });
  const one = together(s, 'Ann', 'Bob'); await wait(() => ran() === 1); const two = use(s, 'merge_work', { agent: 'Cyd', summary: 'c' }), three = use(s, 'merge_work', { agent: 'Dan', summary: 'd' }); await use(s, 'update_vision', { content: 'New' }); await Promise.all([one, two, three]);
  assert.equal(ran(), 3, 'twice for the first two, once for the others'); for (const f of ['a.js', 'b.js', 'c.js', 'd.js', 'design/VISION.md']) assert.ok(read(s.path, f), f);
});
await test('unsaved edits by the user block a group without losing anything', async () => {
  const s = await game(async (d) => { write(d, 'a.js', 'one\n'); await G.commitAll(d, 'a'); }); s.s.commands.check = counted(''); const l = await crew(s, { Ann: { 'a.js': 'ann\n' }, Bob: { 'b.js': '1' } }); write(s.path, 'a.js', 'mine\n');
  await assert.rejects(together(s, 'Ann', 'Bob'), /save_main_folder/); assert.equal(read(s.path, 'a.js'), 'mine\n'); assert.ok(l.every((a) => a.status === 'delivered')); sh(s.path, 'checkout', 'a.js'); await together(s, 'Ann', 'Bob'); assert.equal(read(s.path, 'a.js'), 'ann\n');
});
await test('merging despite a failed check needs a reason, and the user sees it', async () => {
  const s = await game(); s.s.commands.check = check('process.exit(1)'); const a = await hire(s, 'Ann'); write(a.dir, 'a.js', 'x'); await finish(s, a);
  await use(s, 'merge_work', { agent: 'Ann', summary: 'a', despite_failed_check: 'the test server is down' }); assert.ok(s.s.feed.some((f) => /test server is down/.test(f.text))); assert.match(sh(s.path, 'log', '-1', '--format=%b'), /test server is down/);
});

await test('temp files of the crew go away, and nothing else does', async () => {
  const T = await import('../server/temp.js'); const s = await game(), a = await hire(s, 'Ann'), b = await hire(s, 'Bob'), dir = T.tempOf(s.id, a.id), on = (p) => fs.existsSync(path.join(dir, p));
  assert.ok(T.tempEnv(dir).TEMP.startsWith(store.dir)); const profile = (p) => write(dir, `${p}/Local State`, '{}');
  profile('run-1'); profile('vista/run-2'); profile('open');
  // Windows junctions preserve the lock's PID suffix without requiring admin rights.
  const lock = path.join(dir, 'open', 'SingletonLock'), target = path.join(root, `host-${process.pid}`);
  fs.mkdirSync(target);
  fs.symlinkSync(target, lock, 'junction');
  write(dir, 'notes/plan.txt', 'keep'); write(dir, 'claude/tasks/out.txt', 'keep');
  const mine = path.join(root, 'mine'); write(mine, 'Local State', '{}'); fs.symlinkSync(mine, path.join(dir, 'link'), 'junction');
  assert.equal(await T.dropProfiles(dir), 2); assert.ok(!on('run-1') && !on('vista/run-2') && on('open') && on('notes/plan.txt') && on('claude/tasks/out.txt'));
  a.status = 'merged'; a.mergedAt = Date.now(); await s.sweepTemp(); assert.ok(on('notes/plan.txt'), 'just finished: kept');
  a.mergedAt = Date.now() - 2 * 864e5; await s.sweepTemp(); assert.ok(on('open') && on('notes/plan.txt'), 'a browser is still open');
  fs.unlinkSync(lock); T.tempEnv(T.tempOf(s.id, b.id)); T.tempEnv(T.tempOf(s.id, 'gone')); await s.sweepTemp();
  assert.ok(!fs.existsSync(dir) && !fs.existsSync(T.tempOf(s.id, 'gone')) && fs.existsSync(T.tempOf(s.id, b.id))); assert.ok(fs.existsSync(path.join(mine, 'Local State')), 'links are never followed');
  await assert.rejects(T.dropAll(root), /Not one of/); await assert.rejects(T.dropAll(path.dirname(T.tempOf('x'))), /Not one of/);
  const r = await s.shell(`node -e "const f=require('fs'),o=require('os');f.mkdtempSync(o.tmpdir()+'/pw-');console.log(o.tmpdir())"`, { cwd: s.path }); assert.match(r.out, /test-/); await wait(() => !fs.existsSync(r.out.trim()));
});

await test('Director\'s own window: nothing half downloaded is used, and trouble is told', async () => {
  const O = await import('../server/own-window.js'); assert.equal(O.openOwn('http://127.0.0.1:1/', () => {}), false); const seen = [], was = { ...process.env };
  const key = Object.keys(process.env).find((k) => k.toLowerCase() === 'path'); const bin = path.join(root, 'nobin'); write(bin, 'npm', '#!/bin/sh\necho no network; exit 1\n'); write(bin, 'npm.cmd', '@echo no network\r\n@exit /b 1\r\n'); fs.chmodSync(path.join(bin, 'npm'), 0o755); process.env[key] = bin + path.delimiter + process.env[key];
  try { assert.equal(await O.getWindow(() => seen.push(O.ownWindow())), false); await wait(() => seen.length === 2); } finally { process.env[key] = was[key]; }
  assert.ok(seen[0].getting && !seen[1].getting && !seen[1].ready); assert.match(seen[1].error, /no network/); assert.equal(O.openOwn('http://127.0.0.1:1/', () => {}), false);
});

try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 }); } catch {}
console.log(bad ? `${bad} FAILED` : 'All good.');
process.exit(bad ? 1 : 0);
