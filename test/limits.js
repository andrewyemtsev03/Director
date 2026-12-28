// Limits end when they end: a time just gone by, a wrong time, a computer that slept, and a user who says "Continue".
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import assert from 'node:assert/strict';
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'director limits ')); Object.assign(process.env, { DIRECTOR_DATA: path.join(root, 'data'), DIRECTOR_NO_BROWSER: '1', CODEX_HOME: path.join(root, 'c'), GIT_CONFIG_GLOBAL: path.join(root, 'gc') }); fs.writeFileSync(process.env.GIT_CONFIG_GLOBAL, '');
const { startApp } = await import('../server/main.js'), G = await import('../server/git.js'), { resetTime } = await import('../server/engines.js');
const hub = await startApp({ port: 4973, window: false }); await hub.checked; const dir = path.join(root, 'g'); await G.init(dir); hub.store.projects.push({ id: 'g', name: 'G', path: dir }); const s = await hub.studio('g');
let ran = 0, plan = null; s.direct = async () => { if (!hub.limitedUntil('claude')) ran++; }; s.tick = () => {};
hub.usage.plan = async (e) => { hub.usage.asked[e] = Date.now(); if (plan) hub.usage.plans[e] = { windows: plan, at: Date.now() }; };
const M = 60000, left = () => (hub.limits.claude - Date.now()) / M, cards = () => s.s.feed.filter((f) => f.kind === 'problem').length, wait = (ms) => new Promise((r) => setTimeout(r, ms)), clock = (t) => new Date(t).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
const hit = (t) => hub.limit('claude', t, 'x'), over = () => { hub.limits.claude = Date.now() - 20000; hub.lately.claude.end = Date.now() - 20000; };
let bad = 0; const test = async (n, f) => { try { await f(); console.log(`  ok  ${n}`); } catch (e) { bad++; console.log(`  XX  ${n}: ${e.stack}`); } };
await test('automatic capacity is shared across projects and excludes cloud jobs', () => {
  const previous = hub.capacity.limit;
  const candidate = { id: 'local', engine: 'claude', where: 'computer', after: [], tools: [] };
  try {
    hub.capacity.limit = 1;
    const worker = { status: 'preparing', where: 'computer' };
    hub.studios.set('other', { s: { agents: [worker] } });
    assert.match(s.blocker(candidate), /free place/);
    assert.equal(s.blocker({ ...candidate, where: 'cloud' }), null);
    hub.settings.autoAgents = false;
    assert.equal(s.blocker(candidate), null);
    hub.settings.autoAgents = true;
    worker.where = 'cloud';
    assert.equal(s.blocker(candidate), null);
  } finally {
    hub.studios.delete('other');
    hub.settings.autoAgents = true;
    hub.capacity.limit = previous;
  }
});
await test('refused right after the reset: again in a minute, then slower, with one card', async () => {
  hit(Date.now() + 60 * M); assert.equal(cards(), 1); over(); hit(resetTime(`You've hit your session limit · resets ${clock(Date.now() - M)}`)); assert.ok(left() < 3, `${left()} minutes, not a day`); assert.equal(cards(), 1);
  const l = []; for (let i = 0; i < 5; i++) { over(); hit(Date.now() - M); l.push(Math.round(left())); } assert.deepEqual(l, [5, 10, 15, 15, 15]); assert.equal(cards(), 1); over(); hit(Date.now() + 300 * M); assert.equal(cards(), 2, 'a new real limit is told');
});
await test('"Continue" gets everyone going when the plan has room again', async () => { hit(Date.now() + 1400 * M); plan = [{ name: '5 hours', used: 3, resetsAt: Date.now() + 290 * M }, { name: 'Week', used: 57, resetsAt: null }]; ran = 0; s.say('Continue'); await wait(1700); assert.equal(hub.limitedUntil('claude'), null); assert.ok(ran > 0); });
await test('it stays waiting when the plan really is used up, until the right time', async () => { hit(Date.now() + 1400 * M); plan = [{ name: '5 hours', used: 100, resetsAt: Date.now() + 30 * M }]; ran = 0; s.say('Continue'); await wait(1700); assert.equal(ran, 0); assert.equal(Math.round(left()), 30); });
await test('without an answer about the plan, the user\'s word counts, but Director alone goes on waiting', async () => { plan = null; await hub.recheck('claude'); assert.ok(hub.limitedUntil('claude')); s.say('Continue'); await wait(300); assert.equal(hub.limitedUntil('claude'), null); });
await test('a wrong time is noticed without the user, also after sleep', async () => {
  hit(Date.now() + 1400 * M); plan = [{ name: '5 hours', used: 1, resetsAt: null }]; hub.usage.asked.claude = 0; hub.watchLimits(); await wait(50); assert.equal(hub.limitedUntil('claude'), null);
  hit(Date.now() + 60 * M); over(); ran = 0; hub.watchLimits(); await wait(1600); assert.equal(hub.limits.claude, undefined);
});
console.log(bad ? `${bad} failed` : 'Limits work.'); await s.close(); fs.rmSync(root, { recursive: true, force: true }); process.exit(bad ? 1 : 0);
