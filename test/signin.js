// Tools that sign in through the browser, against a stand-in for a service like Tripo Studio. No CLIs, no real accounts.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'director signin '));
Object.assign(process.env, { DIRECTOR_NO_BROWSER: '1', DIRECTOR_DATA: path.join(root, 'data'), GIT_CONFIG_GLOBAL: path.join(root, 'gitconfig') }); fs.writeFileSync(process.env.GIT_CONFIG_GLOBAL, '');

// ---- the stand-in service: strict on purpose
const hash = (t) => crypto.createHash('sha256').update(t).digest('base64url'), rnd = () => crypto.randomBytes(12).toString('hex');
async function service({ life = 3600 } = {}) {
  const w = { life, clients: new Map(), codes: new Map(), access: new Set(), refresh: new Set(), renewed: 0, seen: [], scopes: [], revoked: [], calls: 0, firewall: false, meta: {}, about: {} };
  const grant = () => { const a = `AT-${rnd()}`, r = `RT-${rnd()}`; w.access.add(a); w.refresh.add(r); return { access_token: a, refresh_token: r, token_type: 'bearer', expires_in: w.life }; };
  const server = http.createServer((q, r) => { let b = ''; q.on('data', (d) => { b += d; }); q.on('end', async () => {
    const u = new URL(q.url, w.url), json = (c, o, h) => r.writeHead(c, { 'content-type': 'application/json', ...h }).end(JSON.stringify(o));
    if (w.firewall || !/^Director\/\d/.test(q.headers['user-agent'] || '')) return r.writeHead(403).end('error code: 1010');
    if (u.pathname === '/.well-known/oauth-protected-resource/mcp') return json(200, { resource: `${w.url}/mcp`, authorization_servers: [w.url], scopes_supported: ['asset:read', 'canvas:delete'], ...w.about });
    if (u.pathname === '/.well-known/oauth-authorization-server') return json(200, { issuer: `${w.url}/`, authorization_endpoint: `${w.url}/auth`, token_endpoint: `${w.url}/token`, registration_endpoint: `${w.url}/register`, revocation_endpoint: `${w.url}/revoke`, code_challenge_methods_supported: ['S256'], ...w.meta });
    if (u.pathname === '/register') { const j = JSON.parse(b), id = rnd(); assert.match(j.redirect_uris[0], /^http:\/\/127\.0\.0\.1:\d+\/signed-in$/); w.clients.set(id, j); return json(201, { client_id: id, ...j }); }
    if (u.pathname === '/revoke') { w.revoked.push(new URLSearchParams(b).get('token')); return json(200, {}); }
    if (u.pathname === '/token') {
      const f = Object.fromEntries(new URLSearchParams(b)); if (!w.clients.has(f.client_id) || f.resource !== `${w.url}/mcp`) return json(401, { error: 'invalid_client' });
      if (f.grant_type === 'authorization_code') { const c = w.codes.get(f.code); w.codes.delete(f.code); return c && c.challenge === hash(f.code_verifier) && c.back === f.redirect_uri ? json(200, grant()) : json(400, { error: 'invalid_grant' }); }
      if (!w.refresh.delete(f.refresh_token)) { w.refresh.clear(); w.access.clear(); return json(400, { error: 'invalid_grant' }); } // used twice: everything is off
      w.renewed++; await new Promise((k) => setTimeout(k, 60)); return json(200, grant());
    }
    if (u.pathname !== '/mcp') return r.writeHead(404).end();
    const token = /^Bearer (.+)$/.exec(q.headers.authorization || '')?.[1]; w.seen.push(token);
    if (!w.access.has(token)) return json(401, { error: 'invalid_token' }, { 'www-authenticate': `Bearer resource_metadata="${w.url}/.well-known/oauth-protected-resource/mcp"` });
    if (q.method !== 'POST') return r.writeHead(q.method === 'DELETE' ? 200 : 405).end();
    const m = JSON.parse(b);
    if (m.method === 'initialize') return json(200, { jsonrpc: '2.0', id: m.id, result: { protocolVersion: m.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'tripo', version: '1' } } }, { 'mcp-session-id': 'S1' });
    if (q.headers['mcp-session-id'] !== 'S1') return json(400, { error: 'no session' });
    if (m.id === undefined) return r.writeHead(202).end();
    if (m.method === 'tools/list') return json(200, { jsonrpc: '2.0', id: m.id, result: { tools: [{ name: 'tripo_text_to_model', description: 'Makes a model.', inputSchema: { type: 'object', properties: { prompt: { type: 'string' } } } }] } });
    if (m.method !== 'tools/call') return json(200, { jsonrpc: '2.0', id: m.id, error: { code: -32601, message: 'no' } });
    w.calls++; r.writeHead(200, { 'content-type': 'text/event-stream' }); r.write(': one moment\n\n'); // answers bit by bit
    setTimeout(() => r.end(`event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { content: [{ type: 'text', text: `MODEL ${m.params.arguments?.prompt}` }] } })}\n\n`), 150);
  }); });
  await new Promise((k) => server.listen(0, '127.0.0.1', k)); w.url = `http://127.0.0.1:${server.address().port}`; w.close = () => server.close();
  // The user's browser: opens the page, says yes, and is sent back.
  w.browse = async (address, { say = 'yes', state } = {}) => {
    const q = new URL(address).searchParams, back = new URL(q.get('redirect_uri')); w.scopes.push(q.get('scope'));
    assert.ok(w.clients.has(q.get('client_id'))); assert.equal(q.get('code_challenge_method'), 'S256'); assert.equal(q.get('resource'), `${w.url}/mcp`);
    if (say === 'yes') { const c = rnd(); w.codes.set(c, { challenge: q.get('code_challenge'), back: back.href }); back.searchParams.set('code', c); } else back.searchParams.set('error', 'access_denied');
    back.searchParams.set('state', state || q.get('state')); return (await fetch(back)).text();
  };
  return w;
}

const { startApp } = await import('../server/main.js'); const { CATALOG } = await import('../server/toolbox.js');
const hub = await startApp({ port: 4850, window: false }); await hub.checked;
const base = `http://127.0.0.1:${hub.port}`, cookie = (await fetch(hub.url, { redirect: 'manual' })).headers.get('set-cookie').split(';')[0];
const post = async (p, b = {}) => { const r = await fetch(`${base}/api/${p}`, { method: 'POST', headers: { 'content-type': 'application/json', cookie }, body: JSON.stringify(b) }); const j = await r.json(); if (!r.ok) throw new Error(j.error); return j; };
let shown = null; const say = hub.broadcast.bind(hub); hub.broadcast = (m) => { if (m.type === 'signin') { shown = m.data; if (m.data) onShow?.(m.data); } say(m); };
let onShow; let bad = 0;
const test = async (name, f) => { try { await f(); console.log(`  ok  ${name}`); } catch (e) { bad++; console.log(`  XX  ${name}: ${String(e.stack || e).slice(0, 800)}`); } onShow = null; };
const w = await service(); const add = (o = {}) => post('tools/add', { name: 'Tripo', target: `${w.url}/mcp`, ...o }); const tool = () => hub.tools.find((t) => t.id === 'tripo');
const everything = async () => JSON.stringify([await post('state'), fs.readdirSync(path.join(root, 'data')).filter((f) => f !== 'settings.json' && !f.startsWith('settings.json')).map((f) => { try { return fs.readFileSync(path.join(root, 'data', f), 'utf8'); } catch { return ''; } })]);

await test('connecting opens the browser, and the tool works after signing in', async () => {
  let page; onShow = async (d) => { page = w.browse(d.url); };
  const r = await add(); assert.equal(r.ok, true, r.error); assert.equal(r.tool.can[0].name, 'tripo_text_to_model'); assert.match(await page, /signed in to Tripo/); assert.equal(shown, null); assert.equal(r.tool.signedIn, true);
});
await test('the login never reaches the window', async () => { const t = await everything(); assert.ok(!t.includes(tool().auth.access) && !t.includes(tool().auth.refresh)); });
await test('Tripo is in the ready list and asks only for what the crew needs', async () => {
  const c = CATALOG.find((x) => x.id === 'tripo'); assert.equal(c.url, 'https://msapi.tripo3d.ai/mcp'); assert.ok(!/billing|canvas/.test(c.scope));
  const was = c.url; c.url = `${w.url}/mcp`; onShow = (d) => w.browse(d.url);
  const old = tool().auth.refresh, r = await post('tools/add', { catalog: 'tripo' }); c.url = was; assert.equal(r.ok, true, r.error); assert.equal(w.scopes.at(-1), c.scope); assert.equal(tool().spends, true);
  await new Promise((k) => setTimeout(k, 100)); assert.ok(w.revoked.includes(old), 'the replaced login is given back');
});

// ---- an agent uses it
const G = await import('../server/git.js'); const dir = path.join(root, 'Game'); await G.init(dir); hub.store.projects.push({ id: 'g', name: 'Game', path: dir }); const s = await hub.studio('g'); s.wake = () => {}; s.tick = () => {};
const ann = s.recruit({ name: 'Ann', role: 'modeler', brief: 'x', tools: ['tripo'] }), bob = s.recruit({ name: 'Bob', role: 'coder', brief: 'x' });
const at = (a) => hub.toolUrl(hub.token(s, a.id), 'tripo');
const rpc = (url, body, h = {}) => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'mcp-session-id': 'S1', ...h }, body: JSON.stringify(body) });
const make = async (n) => (await rpc(at(ann), { jsonrpc: '2.0', id: n, method: 'tools/call', params: { name: 'tripo_text_to_model', arguments: { prompt: `bell ${n}` } } })).text();
await test('an agent reaches it through Director, without seeing the login', async () => {
  const { probe } = await import('../server/mcp-client.js'); const r = await probe({ url: at(ann) }); assert.ok(r.ok, r.error);
  assert.match(await make(1), /MODEL bell 1/); assert.ok(!at(ann).includes(tool().auth.access));
});
await test('only agents who were given the tool get through, and no web page does', async () => {
  assert.equal((await rpc(at(bob), {})).status, 404); assert.equal((await rpc(`${base}/tool/wrong/tripo`, {})).status, 404); assert.equal((await rpc(at(ann), {}, { origin: 'https://evil.example' })).status, 404);
  assert.equal((await rpc(hub.toolUrl(hub.directorToken || s.directorToken, 'tripo'), {})).status, 404);
  await post('tools/switch', { id: 'tripo', on: false }); assert.equal((await rpc(at(ann), {})).status, 404); await post('tools/switch', { id: 'tripo', on: true });
});
await test('an expiring login is renewed once, however many are waiting, and survives a restart', async () => {
  const n = w.renewed; tool().auth.until = Date.now() + 1000; const l = await Promise.all([1, 2, 3, 4, 5].map(make)); assert.ok(l.every((x) => /MODEL/.test(x))); assert.equal(w.renewed, n + 1);
  const { Store } = await import('../server/store.js'); assert.equal(new Store().tools.find((t) => t.id === 'tripo').auth.refresh, tool().auth.refresh);
});
await test('a login that the service dropped early is renewed on the spot', async () => { const n = w.renewed, c = w.calls; w.access.clear(); assert.match(await make(7), /MODEL bell 7/); assert.equal(w.renewed, n + 1); assert.equal(w.calls, c + 1, 'the job is submitted once'); });
await test('when the login is gone for good, the agent is told why and the user can sign in again', async () => {
  w.access.clear(); w.refresh.clear(); assert.match(await make(8), /signed out.*sign in again/); assert.equal((await post('state')).tools.find((t) => t.id === 'tripo').signedIn, false);
  const ask = (t) => s.mcpTools(null).find((x) => x.name === 'request_tool').run({ tool: t, why: 'models' }); assert.match(ask('tripo'), /sees the request/);
  onShow = (d) => w.browse(d.url); const r = await post('tools/test', { id: 'tripo' }); assert.equal(r.ok, true, r.error); assert.match(await make(9), /MODEL bell 9/); assert.match(ask('tripo'), /already connected/);
});

// ---- when it goes wrong
await test('saying no, cancelling, or a forged return never signs anyone in', async () => {
  onShow = (d) => w.browse(d.url, { say: 'no' }); assert.match((await add({ name: 'Two' })).error, /said no/);
  onShow = (d) => post('tools/cancel', { id: d.id }); assert.match((await add({ name: 'Two' })).error, /cancelled/);
  onShow = async (d) => { assert.match(await w.browse(d.url, { state: 'forged' }), /no longer waiting/); await post('tools/cancel', { id: d.id }); }; assert.equal((await add({ name: 'Two' })).ok, false);
  assert.ok(!hub.tools.some((t) => t.id === 'two')); assert.match(await (await fetch(`${base}/signed-in?state=x&error=%3Cscript%3E`)).text(), /no longer waiting/);
});
await test('a wrong key is still called a wrong key, and a firewall is named', async () => {
  assert.match((await add({ name: 'Two', keys: 'Authorization=Bearer nope' })).error, /Check the key/); w.firewall = true; assert.match((await add({ name: 'Two' })).error, /website protection/); w.firewall = false;
});
await test('sign-in details that don\'t fit together are refused', async () => {
  onShow = () => assert.fail('must not open a page');
  for (const [k, o, m] of [['about', { resource: 'https://other.example/mcp' }, /different address/], ['meta', { issuer: 'https://other.example' }, /another name/], ['meta', { code_challenge_methods_supported: [] }, /PKCE/], ['meta', { token_endpoint: 'http://other.example/token' }, /not secure/], ['meta', { registration_endpoint: undefined }, /registered by hand/]]) { w[k] = o; assert.match((await add({ name: 'Two' })).error, m); w[k] = {}; }
});
await test('removing it gives the login back', async () => { const r = tool().auth.refresh; await post('tools/remove', { id: 'tripo' }); await new Promise((k) => setTimeout(k, 100)); assert.ok(w.revoked.includes(r)); assert.equal((await rpc(at(ann), {})).status, 404); });

console.log(bad ? `${bad} FAILED` : 'All good.');
await s.close(); try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 }); } catch {}
process.exit(bad ? 1 : 0);
