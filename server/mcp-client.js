// Checks that a tool server really answers, and reads the list of things it can do.
import { AGENT, blocked } from './oauth.js';
import { launchSpec, portableCommand, childEnv, killTree, start } from './platform.js';

const INIT = { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'director', version: '1.0.0' } };

export async function probe(server, timeout = 60000) {
  const t = Date.now();
  try {
    const r = await (server.url ? probeHttp(server, timeout) : probeStdio(server, timeout));
    return { ok: true, tools: r.tools.map((x) => ({ name: x.name, description: String(x.description || '').split('\n')[0].slice(0, 160) })), ms: Date.now() - t };
  } catch (e) { return { ok: false, error: e.message, ...(e.signIn === undefined ? {} : { signIn: e.signIn }) }; }
}

function probeStdio(server, timeout) {
  return new Promise((resolve, reject) => {
    const c = portableCommand(server.command, server.args || []);
    if (!launchSpec(c.command)) return reject(new Error(`"${server.command}" isn't installed on this computer.${/^uvx?$/.test(server.command) ? ' It comes with uv: https://docs.astral.sh/uv/' : ''}`));
    let child;
    try { child = start(c.command, c.args, { env: childEnv(server.env) }); } catch (e) { return reject(e); }
    let buf = '', err = '', over = false;
    const end = (f, v) => { if (over) return; over = true; clearTimeout(timer); killTree(child); f(v); };
    const timer = setTimeout(() => end(reject, new Error(`No answer after ${Math.round(timeout / 1000)} seconds.${err ? ' ' + tail(err) : ''}`)), timeout);
    const send = (o) => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...o }) + '\n');
    child.stdin.on('error', () => {});
    child.on('error', (e) => end(reject, e));
    child.on('close', (code) => end(reject, new Error(tail(err) || `It stopped right away (code ${code}).`)));
    child.stderr.on('data', (d) => { err = (err + d).slice(-3000); });
    child.stdout.on('data', (d) => {
      buf += d; const p = buf.split('\n'); buf = p.pop();
      for (const l of p) {
        let j; try { j = JSON.parse(l); } catch { continue; }
        if (j.id === 1) { if (j.error) return end(reject, new Error(j.error.message)); send({ method: 'notifications/initialized' }); send({ id: 2, method: 'tools/list', params: {} }); }
        if (j.id === 2) { if (j.error) return end(reject, new Error(j.error.message)); end(resolve, { tools: j.result.tools || [] }); }
      }
    });
    send({ id: 1, method: 'initialize', params: INIT });
  });
}
const tail = (s) => (s.match(/^.*\b(?:Error|error|ERR|failed)\b.*$/m)?.[0] || s.trim().split('\n').slice(-2).join(' ')).trim().slice(0, 400);

// Newest first. Some tools turn away versions they don't know instead of offering their own.
const VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26'];
async function probeHttp(server, timeout) {
  let session = null, version = null; // the version goes along only once the tool has agreed to one
  const call = async (o) => {
    let r;
    try {
      r = await fetch(server.url, {
        method: 'POST', signal: AbortSignal.timeout(timeout), body: JSON.stringify({ jsonrpc: '2.0', ...o }),
        headers: { 'Content-Type': 'application/json', 'User-Agent': AGENT, Accept: 'application/json, text/event-stream', ...(version ? { 'MCP-Protocol-Version': version } : {}), ...(session ? { 'Mcp-Session-Id': session } : {}), ...(server.headers || {}) },
      });
    } catch (e) {
      if (/^https?:\/\/(127\.0\.0\.1|localhost)/.test(server.url)) throw new Error('Nothing is answering at that address. Open the program and turn on its MCP server first.');
      throw new Error(e.name === 'TimeoutError' ? 'No answer in time.' : `Could not reach it (${e.cause?.code || e.message}).`);
    }
    session = r.headers.get('mcp-session-id') || session;
    if (r.status === 401) throw Object.assign(new Error('It refused the sign-in. Check the key.'), { signIn: r.headers.get('www-authenticate') || '' });
    if (r.status === 403) throw new Error(blocked(403, await r.text().catch(() => '')) || 'It refused the sign-in. Check the key.');
    if (o.id === undefined) { r.body?.cancel(); return null; }
    if (!r.ok) {
      const t = await r.text().catch(() => ''); let m = ''; try { const j = JSON.parse(t); m = j.error?.message || j.error_description || j.message || (typeof j.error === 'string' ? j.error : ''); } catch { m = /</.test(t) ? '' : t; }
      throw Object.assign(new Error(`It answered with error ${r.status}${m ? `: ${String(m).trim().slice(0, 300)}` : '.'}`), { status: r.status });
    }
    if ((r.headers.get('content-type') || '').includes('event-stream')) {
      let b = ''; const dec = new TextDecoder();
      for await (const c of r.body) {
        b += dec.decode(c, { stream: true });
        for (const l of b.split('\n')) if (l.startsWith('data:')) { try { const j = JSON.parse(l.slice(5)); if (j.id === o.id) return done(j); } catch (e) { if (e.rpc) throw e; } }
      }
      throw new Error('It closed the connection without answering.');
    }
    return done(await r.json());
  };
  const done = (j) => { if (j.error) { const e = new Error(j.error.message); e.rpc = true; throw e; } return j.result; };
  let first = null;
  for (const v of VERSIONS) {
    try { version = (await call({ id: 1, method: 'initialize', params: { ...INIT, protocolVersion: v } }))?.protocolVersion || v; break; }
    catch (e) { if (e.status !== 400 && !e.rpc) throw e; first ||= e; session = null; }
  }
  if (!version) throw first;
  await call({ method: 'notifications/initialized' });
  return { tools: (await call({ id: 2, method: 'tools/list', params: {} })).tools || [] };
}
