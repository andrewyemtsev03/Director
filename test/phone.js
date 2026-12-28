// The phone gets in only through the user's own network, only after pairing, and only to what a phone may do. No real Tailscale, no real phone.
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import http from 'node:http'; import crypto from 'node:crypto'; import assert from 'node:assert/strict'; import { execFileSync } from 'node:child_process';
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'director phone '));
Object.assign(process.env, { DIRECTOR_DATA: path.join(root, 'data'), DIRECTOR_NO_BROWSER: '1', DIRECTOR_PHONE_WAIT: '900', CODEX_HOME: path.join(root, 'codex'), GIT_CONFIG_GLOBAL: path.join(root, 'gc') }); fs.writeFileSync(process.env.GIT_CONFIG_GLOBAL, '');
let bad = 0; const test = async (name, f) => { try { await f(); console.log(`  ok  ${name}`); } catch (e) { bad++; console.log(`  XX  ${name}: ${String(e.stack || e).slice(0, 700)}`); } };
const wait = async (f) => { for (let i = 0; i < 100; i++) { if (await f()) return; await new Promise((r) => setTimeout(r, 50)); } throw new Error('Timed out'); };
const { seal, ticket, newKeys, checkSubscription } = await import('../server/push.js');
const un = (s) => Buffer.from(s, 'base64url');

await test('notifications are sealed the way RFC 8291 says', () => {
  const own = crypto.createECDH('prime256v1'); own.setPrivateKey(un('yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw'));
  const keys = { p256dh: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4', auth: 'BTBZMqHH6r4Tts7J_aSIgg' };
  assert.equal(seal(keys, 'When I grow up, I want to be a watermelon', { own, salt: un('DGv6ra1nlYgDCS1FRnbzlw') }).toString('base64url'),
    'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN');
  const k = newKeys(), t = ticket(k, 'https://web.push.apple.com/abc', 'https://pc.example'), [, jwt, pub] = /^vapid t=([\w.-]+), k=([\w-]+)$/.exec(t), [h, b, s] = jwt.split('.');
  assert.equal(pub, k.public); const p = un(k.public), key = crypto.createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: p.subarray(1, 33).toString('base64url'), y: p.subarray(33).toString('base64url') }, format: 'jwk' });
  assert.ok(crypto.verify('sha256', Buffer.from(`${h}.${b}`), { key, dsaEncoding: 'ieee-p1363' }, un(s))); assert.equal(JSON.parse(un(b)).aud, 'https://web.push.apple.com');
  for (const endpoint of ['http://fcm.googleapis.com/x', 'https://evil.example/x', 'https://127.0.0.1/x', 'https://fcm.googleapis.com.evil.example/x', 'https://fcm.googleapis.com:8443/x']) assert.throws(() => checkSubscription({ endpoint, keys }), /doesn't know/);
  assert.ok(checkSubscription({ endpoint: 'https://fcm.googleapis.com/fcm/send/abc', keys }));
});

const { startApp } = await import('../server/main.js'); const hub = await startApp({ port: 4951, window: false }); await hub.checked;
const HOST = 'pc.tail.ts.net:8474', ME = 'me@example.com'; const f = hub.phone;
f.look = async () => ({ step: 'ready', name: 'pc.tail.ts.net', owner: ME, exe: 'x' }); f.serve = async () => ({ ok: true });
const ask = (p, { method = 'GET', body, cookie, host = HOST, who = ME, far = true, ...headers } = {}) => new Promise((ok, no) => {
  const q = http.request({ host: '127.0.0.1', port: hub.port, path: p, method, headers: { host, ...(far ? { 'x-forwarded-for': '100.64.0.9', 'x-forwarded-host': host } : {}), ...(who ? { 'tailscale-user-login': who } : {}), ...(cookie ? { cookie } : {}), ...(body ? { 'content-type': 'application/json' } : {}), ...headers } }, (r) => { let t = ''; r.on('data', (d) => { t += d; }); r.on('end', () => ok({ status: r.statusCode, headers: r.headers, text: t })); }); q.on('error', no); q.end(body);
});
const form = { 'content-type': 'application/x-www-form-urlencoded', origin: `https://${HOST}` };
let cookie, secret; const dir = path.join(root, 'Game'); fs.mkdirSync(dir); execFileSync('git', ['init', '-q', '-b', 'main', dir]);
const G = await import('../server/git.js'); await G.init(dir); hub.store.projects.push({ id: 'g', name: 'Game', path: dir }); const s = await hub.studio('g'); s.wake = () => {};

await test('closed until the user turns it on, and only for them', async () => {
  assert.equal((await ask('/')).status, 403); assert.throws(() => f.pair(), /Turn it on/); await f.start(); assert.equal(f.step, 'on'); assert.ok(!hub.idle(), 'stays there to be reached');
  assert.equal((await ask('/', { who: 'else@example.com' })).status, 403); assert.equal((await ask('/', { who: null })).status, 403); assert.equal((await ask('/', { host: 'evil.example' })).status, 403);
  const r = await ask('/'); assert.match(r.text, /isn't connected/); assert.equal((await ask('/api/state', { method: 'POST', body: '{}' })).status, 403); assert.equal((await ask('/app.js')).status, 403); assert.equal((await ask('/phone.png')).status, 200);
  assert.equal((await ask(`/?key=${hub.key}`)).headers['set-cookie'], undefined, 'the window\'s own key is no use from outside'); assert.equal((await ask('/api/state', { method: 'POST', body: '{}', cookie: `director_${hub.port}=${hub.key}` })).status, 403);
});
await test('a code pairs one phone, once, and only when the button is pressed', async () => {
  const t = new URL(f.pair().url).searchParams.get('t'); assert.match((await ask(`/pair?t=${t}`)).text, /Connect this phone/); assert.match((await ask(`/pair?t=${t}`)).text, /Connect this phone/, 'just looking keeps it');
  assert.equal((await ask('/pair', { method: 'POST', body: `t=${t}`, ...form, origin: 'https://evil.example' })).status, 403); assert.equal((await ask('/pair', { method: 'POST', body: 't=wrong', ...form })).status, 410);
  const r = await ask('/pair', { method: 'POST', body: `t=${t}`, ...form, 'user-agent': 'Mozilla/5.0 (iPhone; x)' }); assert.equal(r.status, 303); const set = r.headers['set-cookie'][0]; assert.match(set, /HttpOnly; Secure; SameSite=Lax/);
  cookie = set.split(';')[0]; secret = cookie.split('=')[1]; assert.equal((await ask('/pair', { method: 'POST', body: `t=${t}`, ...form })).status, 410);
  f.pair(); f.code.until = Date.now() - 1; assert.equal(f.view().devices[0].name, 'iPhone'); assert.ok(!fs.readFileSync(path.join(hub.store.dir, 'settings.json'), 'utf8').includes(secret)); assert.ok(!JSON.stringify(hub.common()).includes(f.data.devices[0].hash)); assert.ok(!JSON.stringify(hub.common()).includes(f.data.keys.private.d));
});
await test('the phone can talk and look, and nothing else', async () => {
  const post = (p, b = {}) => ask(`/api/${p}`, { method: 'POST', body: JSON.stringify(b), cookie, origin: `https://${HOST}` });
  assert.equal((await post('state')).status, 200); assert.equal((await post('project/open', { project: 'g' })).status, 200); await post('say', { project: 'g', text: 'from the bus' }); assert.ok(s.s.feed.some((x) => x.text === 'from the bus'));
  const src = fs.readFileSync(new URL('../server/main.js', import.meta.url), 'utf8'), all = [...src.slice(src.indexOf('function api(hub)'), src.indexOf('the local web server')).matchAll(/^    '([\w/-]+)':/gm)].map((m) => m[1]); assert.ok(all.length > 40);
  const open = []; for (const p of all) if (!['quit'].includes(p) && !['state', 'usage', 'project/open', 'say', 'answer', 'pause', 'resume', 'interrupt', 'agent/stop', 'agent/log', 'agent/diff', 'project/history', 'project/push', 'phone/push'].includes(p) && (await post(p)).status !== 403) open.push(p); assert.deepEqual(open, []); assert.equal((await post('quit')).status, 403);
  assert.equal((await ask('/api/say', { method: 'POST', body: '{}', cookie, origin: 'https://evil.example' })).status, 403); for (const p of ['/mcp/t', '/tool/a/b', '/../package.json', '/%2e%2e/package.json']) assert.ok((await ask(p, { cookie })).status >= 400, p);
  const m = JSON.parse((await ask('/app.webmanifest', { cookie })).text); assert.equal((await ask(m.start_url)).headers['set-cookie'][0].split(';')[0], cookie, 'the home screen app brings its key'); assert.equal((await ask('/?home=nope')).status, 403);
});
await test('a notification when it matters, and quiet while the user is at the computer', async () => {
  const phone = crypto.createECDH('prime256v1'); phone.generateKeys(); const auth = crypto.randomBytes(16), got = []; let answer = 201;
  const svc = http.createServer((q, r) => { const p = []; q.on('data', (d) => p.push(d)); q.on('end', () => { r.writeHead(answer).end(); if (answer !== 201) return; const b = Buffer.concat(p), salt = b.subarray(0, 16), n = b[20], from = b.subarray(21, 21 + n), h = (sa, k, i, l) => Buffer.from(crypto.hkdfSync('sha256', k, sa, i, l));
    const ikm = h(auth, phone.computeSecret(from), Buffer.concat([Buffer.from('WebPush: info\0'), phone.getPublicKey(), from]), 32), d = crypto.createDecipheriv('aes-128-gcm', h(salt, ikm, 'Content-Encoding: aes128gcm\0', 16), h(salt, ikm, 'Content-Encoding: nonce\0', 12)), c = b.subarray(21 + n); d.setAuthTag(c.subarray(-16)); got.push(JSON.parse(Buffer.concat([d.update(c.subarray(0, -16)), d.final()]).toString().slice(0, -1))); }); });
  await new Promise((r) => svc.listen(0, '127.0.0.1', r)); const at = process.env.DIRECTOR_PUSH_TEST = `http://127.0.0.1:${svc.address().port}`;
  const sub = { endpoint: `${at}/x`, keys: { p256dh: phone.getPublicKey().toString('base64url'), auth: auth.toString('base64url') } };
  assert.equal((await ask('/api/phone/push', { method: 'POST', cookie, body: JSON.stringify({ sub }) })).status, 200); assert.ok(f.view().devices[0].notify);
  const put = (title) => { s.ask({ type: 'question', title, questions: [{ question: 'Q', options: [{ label: 'a' }] }] }); return s.s.feed.at(-1); };
  put('How hard should he hit?'); await wait(() => got.length === 1); assert.match(got[0].title, /The Director asks, Game/); assert.equal(got[0].body, 'How hard should he hit?'); assert.equal(got[0].project, 'g');
  f.atPc = Date.now(); const a = put('Answered at the desk'); a.status = 'answered'; await new Promise((r) => setTimeout(r, 1500)); assert.equal(got.length, 1);
  f.atPc = Date.now(); put('Left without answering'); await new Promise((r) => setTimeout(r, 300)); assert.equal(got.length, 1); await wait(() => got.length === 2); assert.equal(got[1].body, 'Left without answering');
  s.s.inbox = []; s.post({ kind: 'director', text: 'All **done**.' }); s.quiet(); await new Promise((r) => setTimeout(r, 200)); assert.equal(got.length, 2, 'an open question already said it'); f.atPc = 0; for (const x of s.s.feed) if (x.kind === 'ask') x.status = 'answered'; s.quiet(); await wait(() => got.length === 3); assert.equal(got[2].body, 'All done.');
  answer = 410; await f.send({ title: 'x' }); assert.ok(!f.view().devices[0].notify, 'a phone that said no is left alone'); svc.close(); svc.closeAllConnections();
});
await test('disconnecting works at once', async () => {
  const live = new Promise((r) => { const q = http.request({ host: '127.0.0.1', port: hub.port, path: '/api/events', headers: { host: HOST, 'x-forwarded-for': '1', 'tailscale-user-login': ME, cookie } }, (x) => { x.resume(); x.on('end', () => r(true)); }); q.end(); }); await wait(() => [...hub.clients].some((c) => c.phone));
  f.forget(f.view().devices[0].id); assert.ok(await live); assert.equal((await ask('/api/state', { method: 'POST', body: '{}', cookie })).status, 403); await f.stop(); assert.equal((await ask('/')).status, 403); assert.equal((await ask('/', { far: false, who: null, host: `127.0.0.1:${hub.port}` })).status, 200, 'the computer itself is as before');
});
console.log(bad ? `\n${bad} failed.` : '\nAll good.'); try { fs.rmSync(root, { recursive: true, force: true }); } catch {} process.exit(bad ? 1 : 0);
