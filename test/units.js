// Small checks of the fiddly text handling.
import assert from 'node:assert/strict';
import { resetTime, classify } from '../server/engines.js';
import { parseCodexToml } from '../server/toolbox.js';
import { resolveShim } from '../server/platform.js';
import { directorRole, crewRole, cloudRole, cloudTask } from '../server/prompts.js';

import { estimate, parseGpu } from '../server/capacity.js';
assert.equal(parseGpu('not available'), null);
assert.deepEqual(parseGpu('Integrated, 512\nDiscrete, 12282\nOther, 4096'), { gpu: 'Discrete', vram: 12282 / 1024 });
const pc = { ram: 31.76, free: 10.7, threads: 28, vram: 11.99 };
assert.deepEqual(estimate(pc), { ceiling: 9, limit: 4 });
assert.equal(estimate({ ...pc, vram: 0 }).ceiling, 7);
assert.equal(estimate({ ...pc, free: 1 }).limit, 1);
assert.equal(estimate({ ...pc, free: 4 }, 3).limit, 4);
assert.equal(estimate({ ...pc, threads: 4 }).limit, 2);
assert.equal(estimate({ ...pc, ram: 4 }).limit, 1);
assert.equal(estimate({ ram: 256, free: 200, threads: 128, vram: 24 }).limit, 24);

const project = { name: 'Market research' };
const agent = { name: 'Iris', role: 'Researcher' };
const instructions = directorRole({ ...project, path: '/tmp/report', branch: 'main', maxAgents: 3, engines: 'claude' });
assert.match(instructions, /For documents, reports, datasets/);
assert.match(instructions, /For games, test the controls/);
for (const role of [crewRole({ agent, project }), cloudRole({ agent, project })]) {
  assert.match(role, /project "Market research"/);
  assert.match(role, /check claims and sources/);
}
assert.match(cloudTask(project.name), /my project "Market research"/);

const now = new Date(2026, 11, 24, 14, 0).getTime(); const at = (t) => { const r = resetTime(t, now); return r && new Date(r).toString().slice(4, 21); };
assert.equal(at("You've hit your limit · resets 3pm (Asia/Bangkok)"), 'Dec 24 2026 15:00');
assert.equal(at("You've hit your session limit · resets 1:30am"), 'Dec 25 2026 01:30');
assert.equal(at("You've hit your session limit · resets 2pm"), 'Dec 24 2026 14:00'); assert.equal(at("You've hit your session limit · resets 1:50pm"), 'Dec 24 2026 13:50', 'just over, not tomorrow'); assert.equal(at('usage limit. Try again in 3 hours 20 minutes.'), 'Dec 24 2026 17:20');
assert.equal(at('Try again at Dec 26th, 2026 3:45 PM.'), 'Dec 26 2026 15:45');
assert.equal(at('Claude AI usage limit reached|1798200000'), new Date(1798200000000).toString().slice(4, 21));
assert.equal(at('try again later'), null);
assert.equal(classify("You've hit your weekly limit · resets Jan 2, 9am").kind, 'limit'); assert.equal(at("You've hit your weekly limit · resets Jan 2, 9am"), 'Jan 02 2027 09:00');
assert.equal(classify('Invalid API key · Please run /login').kind, 'auth'); assert.equal(classify('API Error: 529 Overloaded').kind, 'passing'); assert.equal(classify('Cannot find module x').kind, 'other');
const t = parseCodexToml(`model = "x"\n[mcp_servers.unreal]\nurl = "http://127.0.0.1:8000/mcp"\n\n[mcp_servers."my tool"]\ncommand = 'C:\\Tools\\a.exe'\nargs = [\n  "-y",\n  "b c",\n]\nenv = { KEY = "v=1", OTHER = "w" }\n[mcp_servers.z.env]\nA = "1"\n[mcp_servers.z]\ncommand = "npx"\n[other]\ncommand = "no"\n`);
assert.equal(t.unreal.url, 'http://127.0.0.1:8000/mcp'); assert.deepEqual(t['my tool'].args, ['-y', 'b c']); assert.equal(t['my tool'].command, 'C:\\Tools\\a.exe'); assert.deepEqual(t['my tool'].env, { KEY: 'v=1', OTHER: 'w' }); assert.equal(t.z.env.A, '1'); assert.equal(t.z.command, 'npx');
const shim = '@ECHO off\r\nSET dp0=%~dp0\r\nIF EXIST "%dp0%\\node.exe" (\r\n  SET "_prog=%dp0%\\node.exe"\r\n)\r\n"%_prog%"  "%dp0%\\node_modules\\@openai\\codex\\bin\\codex.js" %*';
assert.deepEqual(resolveShim('C:\\npm\\codex.cmd', () => shim, (f) => !f.endsWith('node.exe')).args, ['C:\\npm\\node_modules\\@openai\\codex\\bin\\codex.js']);
// ---- usage: prices, plans and the records of both CLIs
{
  const { cost, priceOf, stepOf } = await import('../server/prices.js'); const { claudePlan, codexPlan } = await import('../server/engines.js'); const { Usage } = await import('../server/usage.js');
  const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} is ${b}`), M = 1e6, t = (o) => ({ in: 0, read: 0, w5: 0, w1: 0, out: 0, web: 0, ...o });
  near(cost('codex', 'gpt-6.3-astra', t({ in: M, read: M, out: M })).usd, 48.4); near(cost('codex', 'gpt-6.3-astra', t({ in: M, read: M, out: M })).credits, 1210); // the rate card: 200 + 10 + 1000
  near(cost('codex', 'gpt-6.3-astra+long', t({ in: M, out: M })).usd, 76); near(cost('claude', 'claude-opus-5-6', t({ in: M, read: M, w5: M, w1: M, out: M })).usd, 37.2);
  near(cost('claude', 'claude-haiku-5-5+long', t({ in: M, out: M })).usd, 3); near(cost('claude', 'claude-opus-5-6+fast', t({ out: M })).usd, 40);
  assert.equal(stepOf('claude-haiku-5-5', 100001), '+long'); assert.equal(stepOf('gpt-6.3-astra', 272000), ''); assert.equal(cost('codex', 'gpt-9', t({ in: M })), null);
  assert.equal(priceOf('claude-opus-5-20260724')[0], 'claude-opus-5'); assert.equal(priceOf('claude-opus-5-9'), null); assert.equal(priceOf('gpt-6.3-astra-mini'), null); assert.equal(priceOf('claude-opus-5-6[1m]')[0], 'claude-opus-5-6');
  assert.deepEqual(claudePlan({ subscription_type: 'max', rate_limits: { five_hour: { utilization: 38, resets_at: '2026-12-25T10:00:00Z' }, seven_day: { utilization: 100, utilization_precise: 99.9, resets_at: null }, model_scoped: [{ display_name: 'Fable', utilization: 5, resets_at: null }] } }).windows.map((w) => [w.name, w.used]), [['5 hours', 38], ['Week', 100], ['Week, Fable', 5]]);
  assert.deepEqual(claudePlan({ subscription_type: 'pro', rate_limits: null }).windows, []);
  const cp = codexPlan({ rateLimits: { limitId: 'codex', planType: 'plus', primary: { usedPercent: 42, windowDurationMins: 300, resetsAt: 10 }, secondary: { usedPercent: 17, windowDurationMins: 10080 }, credits: { hasCredits: true, unlimited: false, balance: '120.5' } }, rateLimitsByLimitId: {} });
  assert.deepEqual([cp.plan, cp.credits.balance, cp.windows.map((w) => w.name).join()], ['plus', 120.5, '5 hours,Week']);
  const u = new Usage({ store: { projects: [] }, settings: {}, engines: {} }), f = { game: 'g', at: 0 }, say = (e, o) => u.line(e, Buffer.from(JSON.stringify(o)), f), ts = new Date().toISOString();
  const a = (id, out) => ({ type: 'assistant', timestamp: ts, message: { id, model: 'claude-opus-5-6', usage: { input_tokens: 10, cache_read_input_tokens: 500, cache_creation_input_tokens: 40, cache_creation: { ephemeral_1h_input_tokens: 30 }, output_tokens: out } } });
  say('claude', a('1', 3)); say('claude', a('2', 7)); say('claude', a('1', 90)); say('claude', a('1', 90));
  let v = u.view({ game: 'g' }).models[0]; assert.deepEqual([v.requests, v.read, v.cached, v.written], [2, 1100, 1000, 97]);
  const k = (total, last) => ({ type: 'event_msg', timestamp: ts, payload: { type: 'token_count', info: { total_token_usage: { input_tokens: total, output_tokens: total }, last_token_usage: { input_tokens: last, cached_input_tokens: 60, output_tokens: 5 } } } });
  say('codex', { type: 'turn_context', payload: { model: 'gpt-6.3-astra' } }); say('codex', k(100, 100)); say('codex', k(100, 100)); say('codex', k(300, 200));
  v = u.view({ game: 'g' }).models.find((m) => m.engine === 'codex'); assert.deepEqual([v.requests, v.read, v.cached, v.written], [2, 300, 120, 10]); assert.equal(u.view({ game: 'other' }).models.length, 0);
}
console.log('All good.');
