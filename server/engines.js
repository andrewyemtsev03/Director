// Runs one turn of the Claude CLI or the ChatGPT (Codex) CLI and turns their output into the same events.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { start, run, killTree, childEnv, portableCommand, dataDir, findProgram, home } from './platform.js';
import { parseCodexToml } from './toolbox.js';

export const ENGINES = {
  claude: { label: 'Claude', program: 'claude', install: 'https://code.claude.com/docs/en/setup', signIn: 'claude auth login' },
  codex: { label: 'ChatGPT', program: 'codex', install: 'https://developers.openai.com/codex/cli', signIn: 'codex login' },
};

const API_KEYS = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'OPENAI_API_KEY', 'CODEX_API_KEY'];
let programs = {};
let useApiKeys = false;
export function configureEngines({ paths = {}, apiKeys = false } = {}) {
  programs = paths; useApiKeys = apiKeys; helpCache.clear();
}
const programOf = (engine) => programs[engine] || ENGINES[engine].program;

function engineEnv(extra) {
  const env = childEnv(extra);
  // An API key in the environment makes the CLIs bill the API instead of using the subscription.
  if (!useApiKeys && !process.env.DIRECTOR_KEEP_KEYS) for (const k of API_KEYS) if (!(extra && k in extra)) delete env[k];
  return env;
}

// Options differ between CLI versions, so ask the installed one what it knows.
const helpCache = new Map();
async function help(engine, args) {
  const key = engine + args.join(' ');
  if (!helpCache.has(key)) helpCache.set(key, run(programOf(engine), args, { timeout: 30000, env: engineEnv() }).then((r) => r.out + r.err));
  return helpCache.get(key);
}

// The models this account can choose from.
export async function listModels(engine) {
  if (engine === 'claude') return [['fable', 'Fable', 'The strongest. Uses your plan up fastest.'], ['opus', 'Opus', 'Very strong, for hard work.'], ['sonnet', 'Sonnet', 'Fast and capable.'], ['haiku', 'Haiku', 'The quickest and lightest.']].map(([id, name, about]) => ({ id, name, about }));
  const pick = (t) => { const l = JSON.parse(t.slice(t.indexOf('{'))).models; return l.filter((m) => m.visibility !== 'hide' && m.visibility !== 'none').map((m) => ({ id: m.slug, name: m.display_name || m.slug, about: m.description || '' })); };
  try { const r = await run(programOf(engine), ['debug', 'models'], { timeout: 30000, env: engineEnv() }); const l = pick(r.out); if (l.length) return l; } catch {}
  try { return pick(fs.readFileSync(path.join(codexHome(), 'models_cache.json'), 'utf8')); } catch { return []; }
}

// How much is left on a plan. Both CLIs can tell without spending anything; the app never sees the login itself.
export async function askPlan(engine) {
  const claude = engine === 'claude';
  const args = claude ? ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--strict-mcp-config', '--no-session-persistence'] : ['app-server', ...await handsOff({})];
  return new Promise((resolve, reject) => {
    const child = start(programOf(engine), args, { env: engineEnv(), stdio: ['pipe', 'pipe', 'ignore'], cwd: dataDir() });
    const send = (o) => child.stdin.write(JSON.stringify(o) + '\n');
    const end = (f, v) => { clearTimeout(t); killTree(child); f(v); };
    const t = setTimeout(() => end(reject, new Error('No answer.')), 40000);
    child.on('error', (e) => end(reject, e)); child.on('close', () => end(reject, new Error('Closed.'))); child.stdin.on('error', () => {});
    let buf = ''; child.stdout.setEncoding('utf8');
    child.stdout.on('data', (d) => {
      const l = (buf + d).split('\n'); buf = l.pop();
      for (const x of l) {
        let j; try { j = JSON.parse(x); } catch { continue; }
        if (claude && j.type === 'control_response') return j.response?.subtype === 'success' ? end(resolve, claudePlan(j.response.response)) : end(reject, new Error(j.response?.error || 'Refused.'));
        if (!claude && j.id === 1) { send({ method: 'initialized' }); send({ id: 2, method: 'account/rateLimits/read', params: {} }); }
        if (!claude && j.id === 2) return j.result ? end(resolve, codexPlan(j.result)) : end(reject, new Error(j.error?.message || 'Refused.'));
      }
    });
    if (claude) send({ type: 'control_request', request_id: 'plan', request: { subtype: 'get_usage', skip_behaviors: true } });
    else send({ id: 1, method: 'initialize', params: { clientInfo: { name: 'director', title: 'Director', version: '1' } } });
  });
}
const windowName = (m) => !m ? 'Limit' : m === 10080 ? 'Week' : m % 1440 === 0 ? `${m / 1440} days` : `${Math.round(m / 60)} hours`;
export function claudePlan(r) {
  const l = r.rate_limits || {}, out = [];
  const add = (name, w) => { if (w && w.utilization != null) out.push({ name, used: w.utilization >= 100 ? 100 : w.utilization_precise ?? w.utilization, resetsAt: w.resets_at ? Date.parse(w.resets_at) : null }); };
  add('5 hours', l.five_hour); add('Week', l.seven_day);
  if (l.model_scoped?.length) for (const m of l.model_scoped) add(`Week, ${m.display_name}`, m); else { add('Week, Opus', l.seven_day_opus); add('Week, Sonnet', l.seven_day_sonnet); }
  return { plan: r.subscription_type || null, windows: out, credits: null };
}
export function codexPlan(r) {
  const all = Object.values(r.rateLimitsByLimitId || {}), main = r.rateLimits || all[0] || {}, out = [];
  for (const s of [main, ...all.filter((x) => x.limitId !== main.limitId)]) for (const w of [s.primary, s.secondary]) if (w) out.push({ name: windowName(w.windowDurationMins) + (s === main || !s.limitName ? '' : `, ${s.limitName}`), used: w.usedPercent, resetsAt: w.resetsAt ? w.resetsAt * 1000 : null });
  const c = main.credits;
  return { plan: main.planType && main.planType !== 'unknown' ? main.planType : null, windows: out, credits: c?.unlimited ? { unlimited: true } : c?.balance != null ? { balance: Number(c.balance) || 0 } : null };
}

/** Queues a message for an agent that runs in the cloud. It doesn't wait for an answer. */
export async function sendToCloud(session, text) {
  const r = await run(programOf('claude'), ['-p', '--output-format', 'json', '--cloud', session], { input: text, timeout: 120000, env: engineEnv(), cwd: dataDir() });
  let j = null; try { j = JSON.parse(r.out.trim().split('\n').at(-1)); } catch {}
  if (j?.ok) return { ok: true };
  return { ok: false, error: String(j?.error || r.err || r.out || 'The Claude CLI gave no answer.').trim().slice(0, 800) };
}

export async function checkEngine(engine) {
  const program = programOf(engine);
  const file = findProgram(program);
  if (!file) return { engine, installed: false, signedIn: false };
  const v = await run(program, ['--version'], { timeout: 30000, env: engineEnv() });
  const version = (v.out.match(/\d+\.\d+\.\d+/) || [])[0] || null;
  if (engine === 'claude') {
    const r = await run(program, ['auth', 'status', '--json'], { timeout: 30000, env: engineEnv() });
    let signedIn = null, plan = null;
    try { const j = JSON.parse(r.out); signedIn = !!j.loggedIn; plan = j.subscriptionType || null; } catch {}
    return { engine, installed: v.code === 0, file, version, signedIn, plan, error: v.code ? v.err.slice(0, 300) : null };
  }
  const r = await run(program, ['login', 'status'], { timeout: 30000, env: engineEnv() });
  const t = r.out + r.err;
  return { engine, installed: v.code === 0, file, version, signedIn: r.code === 0 && !/not logged in/i.test(t), plan: null, error: v.code ? v.err.slice(0, 300) : null };
}

// ---------------------------------------------------------------- limits and errors

const LIMIT = /(usage limit|hit your (?:\w+[ -]?){0,3}limit|limit reached|out of (?:extra )?usage|too many requests|rate.?limit|quota)/i;
const AUTH = /(not (?:signed|logged) in|please run \/login|authentication[_ ]error|invalid authentication|401 unauthorized|login required|token (?:has )?expired|sign in again|codex login)/i;
const PASSING = /(overloaded|stream (?:disconnected|error)|connection (?:error|reset|closed)|timed? ?out|temporarily unavailable|internal server error|\b(?:500|502|503|529)\b|ECONNRESET|fetch failed)/i;

export function resetTime(text, now = Date.now()) {
  const t = String(text || '');
  const epoch = t.match(/\|(\d{10})\b/);
  if (epoch) return Number(epoch[1]) * 1000;
  const rel = t.match(/\bin\s+((?:\d+\s*(?:days?|hours?|hrs?|minutes?|mins?|h|m|d)\b[\s,and]*)+)/i);
  if (rel) {
    let ms = 0;
    for (const [, n, u] of rel[1].matchAll(/(\d+)\s*(d|h|m)/gi)) ms += n * { d: 864e5, h: 36e5, m: 6e4 }[u.toLowerCase()];
    if (ms) return now + ms;
  }
  const dated = t.match(/\b((?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*)\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?(?:\s+(\d{4}))?(?:,|\s+at)?\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)/i);
  if (dated) {
    const d = new Date(`${dated[1].slice(0, 3)} ${dated[2]}, ${dated[3] || new Date(now).getFullYear()} ${dated[4]}:${dated[5] || '00'} ${dated[6]}`);
    if (!isNaN(d)) return d < now - 864e5 ? new Date(d).setFullYear(d.getFullYear() + 1) : +d;
  }
  const clock = t.match(/(?:reset|try again|at|until)\D{0,12}?\b(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b/i);
  if (clock) {
    const d = new Date(now);
    d.setHours((Number(clock[1]) % 12) + (/pm/i.test(clock[3]) ? 12 : 0), Number(clock[2] || 0), 0, 0);
    // Only a time, no day. Just gone by means that the limit is ending right now, not that it lasts another day.
    if (+d <= now - 72e5) d.setDate(d.getDate() + 1);
    return +d;
  }
  return null;
}

export function classify(error) {
  const t = String(error || '');
  if (LIMIT.test(t)) return { kind: 'limit', resetAt: resetTime(t) };
  if (AUTH.test(t)) return { kind: 'auth' };
  if (PASSING.test(t)) return { kind: 'passing' };
  return { kind: 'other' };
}

// ---------------------------------------------------------------- tool servers

// Secrets never go on a command line. They travel as environment variables and are referred to by name.
function claudeMcp(servers) {
  const out = {}, env = {};
  for (const [name, s] of Object.entries(servers)) {
    const ref = (k, v) => { const id = `DIR_${name}_${k}`.replace(/\W/g, '_').toUpperCase(); env[id] = v; return '${' + id + '}'; };
    const map = (o) => Object.fromEntries(Object.entries(o || {}).map(([k, v]) => [k, ref(k, v)]));
    if (s.url) out[name] = { type: s.type === 'sse' ? 'sse' : 'http', url: s.url, ...(Object.keys(s.headers || {}).length ? { headers: map(s.headers) } : {}) };
    else out[name] = { type: 'stdio', ...portableCommand(s.command, s.args), ...(Object.keys(s.env || {}).length ? { env: map(s.env) } : {}) };
  }
  return { config: { mcpServers: out }, env };
}

const toml = (v) => Array.isArray(v) ? `[${v.map(toml).join(',')}]` : typeof v === 'string' ? JSON.stringify(v) : String(v);
export function codexMcp(servers) {
  const args = [], env = {};
  for (const [name, s] of Object.entries(servers)) {
    const key = `mcp_servers.${name.replace(/[^\w-]/g, '_')}`;
    const set = (k, v) => args.push('-c', `${key}.${k}=${toml(v)}`);
    if (s.url) {
      set('url', s.url);
      for (const [h, v] of Object.entries(s.headers || {})) {
        const id = `DIR_${name}_${h}`.replace(/\W/g, '_').toUpperCase();
        env[id] = v;
        args.push('-c', `${key}.env_http_headers.${h}=${toml(id)}`);
      }
    } else {
      const c = portableCommand(s.command, s.args);
      set('command', c.command); set('args', c.args || []);
      const keys = Object.keys(s.env || {});
      if (keys.length) { Object.assign(env, s.env); set('env_vars', keys); }
    }
    set('tool_timeout_sec', 1200); set('startup_timeout_sec', 90);
    set('default_tools_approval_mode', 'approve');
  }
  return { args, env };
}

// ---------------------------------------------------------------- one turn

/**
 * job: { engine, cwd, prompt, session, instructions, model, effort, access: 'guarded'|'full', readOnly,
 *        only (built-in Claude tools allowed), servers, addDirs, images, runDir }
 * Returns { done, stop }. `done` resolves to { ok, text, session, error, usage, stopped }.
 */
export function runTurn(job, onEvent = () => {}) {
  let child = null, stopped = false;
  const stop = () => { stopped = true; if (child) killTree(child); };
  const done = (async () => {
    const runDir = path.join(dataDir(), 'run');
    fs.mkdirSync(runDir, { recursive: true });
    const id = crypto.randomUUID();
    const temp = [];
    const tempFile = (name, data) => { const f = path.join(runDir, `${id}-${name}`); fs.writeFileSync(f, data, { mode: 0o600 }); temp.push(f); return f; };
    try {
      const spec = job.engine === 'claude' ? await claudeSpec(job, tempFile) : await codexSpec(job, tempFile);
      if (stopped) return { ok: false, stopped: true, session: job.session, text: '' };
      child = start(programOf(job.engine), spec.args, { cwd: job.cwd, env: engineEnv({ ...spec.env, ...job.env }) });
      return await listen(job, child, spec, onEvent, () => stopped);
    } catch (e) {
      return { ok: false, error: e.message, session: job.session, text: '' };
    } finally {
      for (const f of temp) fs.rm(f, { force: true }, () => {});
    }
  })();
  return { done, stop };
}

const DEV = ['npm', 'npx', 'pnpm', 'yarn', 'bun', 'node', 'git', 'python', 'python3', 'py', 'pip', 'uv', 'uvx', 'cargo', 'dotnet', 'godot', 'blender', 'ffmpeg', 'ls', 'dir', 'cat', 'type', 'mkdir', 'cp', 'mv', 'copy', 'move', 'echo', 'curl', 'cmake', 'make', 'tsc'];

async function claudeSpec(job, tempFile) {
  const known = await help('claude', ['--help']);
  const has = (f) => known.includes(f);
  const args = ['-p', '--output-format', 'stream-json', '--verbose', '--include-partial-messages'];
  const mcp = claudeMcp(job.servers || {});
  args.push('--mcp-config', tempFile('mcp.json', JSON.stringify(mcp.config)));
  if (has('--strict-mcp-config')) args.push('--strict-mcp-config');
  if (job.instructions) args.push('--append-system-prompt-file', tempFile('role.md', job.instructions));
  if (job.model) args.push('--model', job.model);
  if (job.effort && has('--effort')) args.push('--effort', job.effort);
  for (const d of job.addDirs || []) args.push('--add-dir', d);
  const allow = Object.keys(job.servers || {}).map((n) => `mcp__${n}`);
  const deny = ['Bash(git push:*)', 'PowerShell(git push:*)', 'AskUserQuestion', 'mcp__computer-use', 'mcp__claude-in-chrome'];
  if (has('--no-chrome')) args.push('--no-chrome');
  if (job.only) {
    args.push('--tools', job.only.join(','));
    args.push('--permission-mode', has('"dontAsk"') ? 'dontAsk' : 'default');
    allow.push(...job.only);
  } else {
    allow.push('Read', 'Glob', 'Grep', 'WebSearch', 'WebFetch', 'TodoWrite');
    if (job.readOnly) deny.push('Edit', 'Write', 'NotebookEdit'); else allow.push('Edit', 'Write', 'NotebookEdit');
    if (job.access === 'full') args.push('--permission-mode', 'bypassPermissions');
    else {
      args.push('--permission-mode', has('"auto"') ? 'auto' : 'acceptEdits');
      for (const p of DEV) allow.push(`Bash(${p}:*)`, `PowerShell(${p}:*)`);
    }
  }
  args.push('--allowedTools', allow.join(','), '--disallowedTools', deny.join(','));
  if (job.session) args.push('--resume', job.session);
  let prompt = job.prompt;
  if (job.images?.length) prompt += `\n\nImages to look at first (open each with Read):\n${job.images.map((i) => `- ${i}`).join('\n')}`;
  return { args, env: { ...mcp.env, MCP_TOOL_TIMEOUT: '1200000', MCP_TIMEOUT: '90000' }, input: prompt, parse: claudeParser() };
}

// The ChatGPT CLI brings along everything set up for the person's own chats: control of the real mouse and screen,
// their browser, plugins and tool servers. Nobody in the studio may use those; they get only what Director hands them.
const HANDS_OFF = ['computer_use', 'browser_use', 'browser_use_external', 'browser_use_full_cdp_access', 'in_app_browser', 'in_app_local_automation', 'apps', 'plugins', 'remote_plugin'];
const readOr = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return ''; } };
async function handsOff(job) {
  const known = new Set((await help('codex', ['features', 'list'])).split('\n').map((l) => l.trim().split(/\s+/)[0]));
  const args = HANDS_OFF.filter((f) => known.has(f) && !(job.painting && /plugin/.test(f))).flatMap((f) => ['--disable', f]);
  // Painting may need a plugin, so there only the ones that act on this computer are switched off, by name.
  if (job.painting) for (const m of readOr(path.join(codexHome(), 'config.toml')).matchAll(/^\s*\[plugins\."?([\w@-]+)"?\]/gm)) if (/computer|browser|chrome|desktop/i.test(m[1])) args.push('-c', `plugins.${m[1]}.enabled=false`);
  try {
    const own = parseCodexToml(fs.readFileSync(path.join(codexHome(), 'config.toml'), 'utf8'));
    for (const n of Object.keys(own)) if (/^[\w-]+$/.test(n) && !(n in (job.servers || {}))) args.push('-c', `mcp_servers.${n}.enabled=false`);
  } catch {}
  return args;
}

async function codexSpec(job, tempFile) {
  const known = await help('codex', ['exec', '--help']);
  const args = ['exec', '--json', '--skip-git-repo-check', '-C', job.cwd];
  if (job.access === 'full' && !job.readOnly) args.push('--dangerously-bypass-approvals-and-sandbox');
  else {
    args.push('-s', job.readOnly ? 'read-only' : 'workspace-write');
    if (!job.readOnly) args.push('-c', 'sandbox_workspace_write.network_access=true');
  }
  args.push(...await handsOff(job));
  for (const d of job.addDirs || []) args.push('--add-dir', d);
  if (job.model) args.push('-m', job.model);
  if (job.effort) args.push(...(known.includes('--effort') ? ['--effort', job.effort === 'max' ? 'xhigh' : job.effort] : ['-c', `model_reasoning_effort=${toml(job.effort === 'max' ? 'xhigh' : job.effort)}`]));
  const mcp = codexMcp(job.servers || {});
  args.push(...mcp.args);
  let prompt = job.prompt;
  if (job.session) args.push('resume', job.session);
  else if (job.instructions) prompt = `${job.instructions}\n\n---\n\n${prompt}`;
  // The ChatGPT CLI doesn't list tool servers up front; the model has to look them up.
  const names = Object.keys(job.servers || {});
  if (names.length) prompt += `\n\n(Your tools from ${names.join(', ')} may not be listed at first. Find them with your tool search, for example "${names.at(-1)}".)`;
  for (const i of job.images || []) args.push(`--image=${i}`);
  args.push('-');
  return { args, env: mcp.env, input: prompt, parse: codexParser() };
}

function listen(job, child, spec, onEvent, isStopped) {
  return new Promise((resolve) => {
    const state = { session: job.session || null, text: '', error: null, usage: null, finished: false, ok: null, resetAt: null };
    let buf = '', stderr = '';
    const emit = (e) => {
      if (e.type === 'session') state.session = e.id;
      // The ChatGPT CLI doesn't announce its model, but writes it into its own session file.
      if (job.engine === 'codex' && !state.model && ['tool', 'text', 'thinking'].includes(e.type)) { state.model = codexModel(state.session); if (state.model) try { onEvent({ type: 'model', model: state.model }); } catch {} } try { onEvent(e); } catch (x) { console.error(x); } };
    const line = (l) => {
      if (!l.trim()) return;
      let j; try { j = JSON.parse(l); } catch { return; }
      try { spec.parse(j, state, emit); } catch (e) { console.error('parse', e); }
    };
    child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
    // A CLI that says nothing for very long is stuck, not busy.
    let quiet; const alive = () => { clearTimeout(quiet); quiet = setTimeout(() => { state.error = 'No sign of life for a long time: connection timed out.'; killTree(child); }, (job.patience || 45) * 60000); quiet.unref?.(); };
    alive();
    child.stdout.on('data', (d) => { alive(); buf += d; const p = buf.split('\n'); buf = p.pop(); p.forEach(line); });
    child.stderr.on('data', (d) => { stderr = (stderr + d).slice(-6000); });
    child.stdin.on('error', () => {});
    child.stdin.end(spec.input);
    let settled = false;
    const finish = (code) => {
      if (settled) return; settled = true; clearTimeout(quiet);
      if (buf) line(buf);
      const ok = !isStopped() && !state.error && (state.ok ?? code === 0);
      let error = null;
      if (!ok && !isStopped()) error = state.error || stderr.trim().split('\n').slice(-6).join('\n') || `The ${ENGINES[job.engine].label} CLI stopped unexpectedly (code ${code}).`;
      resolve({ ok, text: state.text.trim(), session: state.session, error, resetAt: state.resetAt, usage: state.usage, stopped: isStopped() });
    };
    child.on('error', (e) => { state.error = e.message; finish(-1); });
    child.on('close', finish);
    // A finished turn sometimes leaves helper programs holding the pipe open.
    child.on('exit', (code) => setTimeout(() => finish(code), 4000).unref());
  });
}

const short = (s, n = 160) => { s = String(s ?? '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
const base = (p) => String(p || '').split(/[\\/]/).pop();

export function describeTool(name, input = {}) {
  const m = /^mcp__(.+?)__(.+)$/.exec(name);
  if (m) return `${m[1]}: ${m[2].replace(/[_-]/g, ' ')}`;
  switch (name) {
    case 'Read': return `Reading ${base(input.file_path)}`;
    case 'Write': return `Writing ${base(input.file_path)}`;
    case 'Edit': case 'MultiEdit': case 'NotebookEdit': return `Editing ${base(input.file_path || input.notebook_path)}`;
    case 'Bash': case 'PowerShell': return input.description ? short(input.description, 110) : `Running ${short(input.command, 100)}`;
    case 'Glob': case 'Grep': return `Searching for ${short(input.pattern, 60)}`;
    case 'WebSearch': return `Looking up ${short(input.query, 80)}`;
    case 'WebFetch': return `Reading ${short(input.url, 80)}`;
    case 'Task': case 'Agent': return `Handing off: ${short(input.description, 80)}`;
    default: return short(name, 60);
  }
}

export function claudeParser() {
  return (j, st, emit) => {
    if (j.session_id && j.session_id !== st.session && (j.type === 'system' || j.type === 'result')) { st.session = j.session_id; emit({ type: 'session', id: j.session_id }); }
    if (j.type === 'system' && j.subtype === 'init') {
      emit({ type: 'ready', model: j.model, mode: j.permissionMode, servers: (j.mcp_servers || []).map((s) => ({ name: s.name, status: s.status })) });
      if (j.model) emit({ type: 'model', model: st.model = j.model });
    } else if (j.type === 'stream_event' && !j.parent_tool_use_id) {
      const e = j.event;
      if (e?.type === 'content_block_start' && e.content_block?.type === 'text') emit({ type: 'text_start' });
      if (e?.type === 'content_block_delta' && e.delta?.type === 'text_delta') emit({ type: 'delta', text: e.delta.text });
      if (e?.type === 'content_block_start' && e.content_block?.type === 'thinking') emit({ type: 'thinking' });
    } else if (j.type === 'assistant' && !j.parent_tool_use_id) {
      if (j.message?.model === '<synthetic>') return; // the CLI's own notices; the result line carries them too
      if (j.message?.model && j.message.model !== st.model && !String(st.model).startsWith(j.message.model)) emit({ type: 'model', model: st.model = j.message.model });
      for (const c of j.message?.content || []) {
        if (c.type === 'text' && c.text.trim()) { st.text = c.text; emit({ type: 'text', text: c.text }); }
        if (c.type === 'tool_use') emit({ type: 'tool', id: c.id, name: c.name, label: describeTool(c.name, c.input), detail: short(JSON.stringify(c.input), 600) });
      }
    } else if (j.type === 'user' && !j.parent_tool_use_id) {
      for (const c of Array.isArray(j.message?.content) ? j.message.content : []) if (c.type === 'tool_result' && c.is_error) {
        emit({ type: 'tool_error', id: c.tool_use_id, text: short(typeof c.content === 'string' ? c.content : (c.content || []).map((x) => x.text).join(' '), 400) });
      }
    } else if (j.type === 'rate_limit_event') {
      const r = j.rate_limit_info || {};
      if (r.status === 'rejected' && r.resetsAt) st.resetAt = r.resetsAt * 1000;
      emit({ type: 'limits', info: r });
    } else if (j.type === 'result') {
      st.finished = true;
      const u = j.usage || {};
      st.usage = { input: (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0), output: u.output_tokens || 0 };
      // A finished run can still be flagged when a single command was refused along the way; the report is good.
      const finished = j.subtype === 'success' && (!j.is_error || j.terminal_reason === 'completed');
      if (!finished) st.error = j.result || (j.errors || []).join('\n') || j.subtype;
      else { st.ok = true; if (j.result) st.text = j.result; }
    }
  };
}

export function codexParser() {
  return (j, st, emit) => {
    const it = j.item;
    if (j.type === 'thread.started') { st.session = j.thread_id; emit({ type: 'session', id: j.thread_id }); emit({ type: 'ready' }); }
    else if (j.type === 'turn.completed') { st.finished = true; st.ok = true; st.error = null; st.usage = { input: j.usage?.input_tokens || 0, output: j.usage?.output_tokens || 0 }; }
    else if (j.type === 'turn.failed') { st.finished = true; st.error = codexError(j.error?.message || 'The turn failed.'); }
    else if (j.type === 'error') { if (!/reconnecting/i.test(j.message || '')) st.error = codexError(j.message); }
    else if (it && j.type === 'item.started') {
      if (it.type === 'command_execution') emit({ type: 'tool', id: it.id, name: 'command', label: `Running ${short(it.command, 100)}`, detail: short(it.command, 600) });
      if (it.type === 'mcp_tool_call') emit({ type: 'tool', id: it.id, name: `mcp__${it.server}__${it.tool}`, label: `${it.server}: ${String(it.tool).replace(/[_-]/g, ' ')}`, detail: short(JSON.stringify(it.arguments), 600) });
      if (it.type === 'web_search') emit({ type: 'tool', id: it.id, name: 'web', label: `Looking up ${short(it.query, 80)}`, detail: '' });
      if (/image/.test(it.type)) emit({ type: 'tool', id: it.id, name: 'image', label: 'Painting an image', detail: '' });
    } else if (it && j.type === 'item.completed') {
      if (it.type === 'agent_message') { st.text = it.text; emit({ type: 'text', text: it.text }); }
      else if (it.type === 'reasoning') emit({ type: 'thinking' });
      else if (it.type === 'file_change') for (const c of it.changes || []) emit({ type: 'tool', id: it.id + c.path, name: 'edit', label: `${{ add: 'Writing', delete: 'Deleting' }[c.kind] || 'Editing'} ${base(c.path)}`, detail: c.path });
      else if (it.type === 'command_execution' && it.exit_code) emit({ type: 'tool_error', id: it.id, text: short(it.aggregated_output, 400) });
      else if (it.type === 'mcp_tool_call' && it.status === 'failed') emit({ type: 'tool_error', id: it.id, text: short(it.error?.message, 400) });
      else if (/image/.test(it.type)) emit({ type: 'image', file: it.saved_path || it.path || null });
    }
  };
}
function codexError(m) { try { return JSON.parse(m).error?.message || m; } catch { return m; } }

function codexModel(id) {
  if (!id) return null;
  try {
    const dir = path.join(codexHome(), 'sessions');
    const name = fs.readdirSync(dir, { recursive: true }).find((f) => String(f).endsWith(`${id}.jsonl`));
    const line = name && fs.readFileSync(path.join(dir, name), 'utf8').split('\n').filter((l) => l.includes('"turn_context"')).at(-1);
    return line ? JSON.parse(line).payload.model || null : null;
  } catch { return null; }
}

export const codexHome = () => process.env.CODEX_HOME || path.join(home, '.codex');
