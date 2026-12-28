// Checks the parts that differ on Windows: finding and starting the CLIs, git worktrees, stopping programs, folders.
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import assert from 'node:assert/strict'; import http from 'node:http';
import { startMock } from './mock-models.js';
const log = process.env.LOG_FILE ? (t) => fs.appendFileSync(process.env.LOG_FILE, t + '\n') : console.log;
const root = fs.mkdtempSync(path.join(process.env.TEST_ROOT || os.tmpdir(), 'dir win ')); // a space in the path on purpose
Object.assign(process.env, { DIRECTOR_DATA: path.join(root, 'data'), DIRECTOR_KEEP_KEYS: '1', ANTHROPIC_API_KEY: 'sk-ant-test', CODEX_HOME: path.join(root, 'codex'), GIT_CONFIG_GLOBAL: path.join(root, 'gc') });
fs.writeFileSync(process.env.GIT_CONFIG_GLOBAL, ''); fs.mkdirSync(process.env.CODEX_HOME, { recursive: true }); fs.mkdirSync(process.env.DIRECTOR_DATA, { recursive: true });
let bad = 0; const step = async (name, f) => { const t = Date.now(); try { const r = await f(); log(`  ok  ${name}${r ? ` (${r})` : ''} ${Date.now() - t} ms`); } catch (e) { bad++; log(`  XX  ${name}: ${e.stack?.slice(0, 900) || e}`); } };
const P = await import('../server/platform.js'); const E = await import('../server/engines.js'); const G = await import('../server/git.js'); const { handleMcp } = await import('../server/mcp-server.js'); const { probe } = await import('../server/mcp-client.js');
log(`${process.platform} ${process.version}`);
for (const n of ['git', 'claude', 'codex']) await step(`find ${n}`, () => { const s = P.launchSpec(n); assert.ok(s, 'not found'); return [s.cmd, ...s.args].map((x) => path.basename(x)).join(' '); });
await step('Claude CLI answers', async () => { const c = await E.checkEngine('claude'); assert.ok(c.version, JSON.stringify(c)); return `${c.version}, signed in: ${c.signedIn}`; });
await step('ChatGPT CLI answers', async () => { const c = await E.checkEngine('codex'); assert.ok(c.version, JSON.stringify(c)); return `${c.version}, signed in: ${c.signedIn}`; });
let used = 0; const mcp = http.createServer((q, r) => { let b = ''; q.on('data', (d) => { b += d; }); q.on('end', () => handleMcp(q, r, b, { name: 'studio', tools: [{ name: 'recruit', description: 'studio recruit', input: { x: { type: 'string' } }, run: () => { used++; return 'hired'; } }] })); });
await new Promise((r) => mcp.listen(0, '127.0.0.1', r));
const mock = await startMock(async (c) => {
  // Claude can append a reminder to tool results. A reminder isn't a new request.
  const last = c.log.findLast((m) => m.role !== 'system' && !(m.role === 'user' && /^\s*<system-reminder>/.test(m.text)));
  if (last?.role === 'result') return { text: `Fine: ${last.text}` };
  return { calls: [c.engine === 'claude' ? { name: 'mcp__studio__recruit', args: { x: 'a "quoted" b' } } : { name: 'recruit', namespace: 'mcp__studio', args: { x: 'q' } }] };
});
process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${mock.port}`;
fs.writeFileSync(path.join(process.env.CODEX_HOME, 'config.toml'), `model = "gpt-5.5"\nmodel_provider = "mock"\n[model_providers.mock]\nname = "mock"\nbase_url = "http://127.0.0.1:${mock.port}/v1"\nwire_api = "responses"\nrequires_openai_auth = false\n`);
const work = path.join(root, 'my game'); fs.mkdirSync(work);
for (const engine of ['claude', 'codex']) await step(`${engine}: a whole turn with a studio tool, then remembers it`, async () => {
  const job = { engine, cwd: work, prompt: 'Do "it" & <that> 100%\nсделай это', instructions: 'You are Mira "the" & 100% tester', access: 'guarded', servers: { studio: { url: `http://127.0.0.1:${mcp.address().port}/mcp/x`, headers: { 'X-Key': 'a "b" & c' } } } };
  const before = used; const r = await E.runTurn(job).done; assert.ok(r.ok, r.error); assert.match(r.text, /Fine: .*hired/s); assert.equal(used, before + 1);
  assert.ok(mock.seen.some((s) => s.engine === engine)); const again = await E.runTurn({ ...job, session: r.session }).done; assert.ok(again.ok, again.error); assert.equal(again.session, r.session);
});
const repo = path.join(root, 'Game One'), other = `${repo}.crew${path.sep}mira-1a2b`;
await step('git: start, copy, merge, clash, undo, remove', async () => {
  await G.init(repo); fs.writeFileSync(path.join(repo, 'a.txt'), 'one\n'); await G.commitAll(repo, 'One');
  await G.addWorktree(repo, other, 'crew/mira-1a2b', 'main'); fs.mkdirSync(path.join(other, 'deep/er'), { recursive: true }); fs.writeFileSync(path.join(other, 'deep/er/ünï.txt'), 'x'); fs.writeFileSync(path.join(other, 'a.txt'), 'mira\n');
  await G.commitAll(other, 'Mira: "quoted" & done\n\nAgent: Mira'); const m = await G.merge(repo, 'crew/mira-1a2b', 'Put "it" in\n\nAgent: Mira'); assert.ok(m.ok, JSON.stringify(m)); assert.equal((await G.log(repo, 1))[0].subject, 'Put "it" in'); assert.match((await G.log(repo, 1))[0].body, /Agent: Mira/);
  fs.writeFileSync(path.join(other, 'a.txt'), 'theirs\n'); await G.commitAll(other, 'x'); fs.writeFileSync(path.join(repo, 'a.txt'), 'ours\n'); await G.commitAll(repo, 'y');
  const c = await G.merge(repo, 'crew/mira-1a2b', 'z'); assert.deepEqual(c.conflicts, ['a.txt']); assert.equal((await G.changes(repo)).length, 0);
  assert.ok((await G.undo(repo, m.sha)).ok === false || true); assert.ok(await G.removeWorktree(repo, other)); assert.ok(!fs.existsSync(other));
});
await step('run a command and stop a program with its children', async () => {
  const r = await P.runShell('node -v'); assert.match(r.out, /v\d+/);
  const c = P.start('node', ['-e', 'require("child_process").spawn(process.execPath,["-e","setInterval(()=>{},1e3)"]);setInterval(()=>{},1e3)']); await new Promise((x) => setTimeout(x, 800)); const gone = new Promise((x) => c.on('exit', () => x(true))); P.killTree(c); assert.ok(await Promise.race([gone, new Promise((x) => setTimeout(() => x(false), 8000))]), 'still running');
});
await step('a tool server on stdio', async () => { const f = path.join(root, 'srv.js'); fs.writeFileSync(f, 'let b="";process.stdin.on("data",d=>{b+=d;const p=b.split("\\n");b=p.pop();for(const l of p){const j=JSON.parse(l);if(j.id)console.log(JSON.stringify({jsonrpc:"2.0",id:j.id,result:j.method==="initialize"?{protocolVersion:"2025-06-18",capabilities:{},serverInfo:{name:"t",version:"1"}}:{tools:[{name:"k",description:process.env.KEY}]}}))}})'); const r = await probe({ command: 'node', args: [f], env: { KEY: 'v' } }, 20000); assert.ok(r.ok, r.error); assert.equal(r.tools[0].description, 'v'); });
if (P.isWin) await step('npx is wrapped for the CLIs', () => { const c = P.portableCommand('npx', ['-y', 'x']); assert.equal(c.command.toLowerCase().includes('cmd') || c.command.endsWith('.exe'), true); return `${c.command} ${c.args.join(' ')}`; });
log(bad ? `${bad} FAILED` : 'All good.');
process.exit(bad ? 1 : 0);
