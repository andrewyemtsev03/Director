// Signing in to tools through the browser (OAuth 2.1 as MCP uses it), for tools that have no key to paste.
// The login stays in this app: agents reach such a tool through a local address, and the app adds the login on the way.
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import crypto from 'node:crypto';

const VERSION = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
// Says who is calling. Some services turn away programs that don't.
export const AGENT = `Director/${VERSION}`;
const WAIT = Number(process.env.DIRECTOR_SIGNIN_MS || 5 * 60000);

const b64 = (b) => b.toString('base64url');
const trim = (u) => String(u || '').replace(/\/+$/, '');
const local = (u) => ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname);
function safe(address, what) {
  let u; try { u = new URL(address); } catch { throw new Error(`Its ${what} address is not valid.`); }
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && local(u))) throw new Error(`Its ${what} address is not secure, so Director won't use it.`);
  return u.href;
}

async function ask(url, what, opts = {}) {
  let r;
  try { r = await fetch(url, { redirect: opts.method ? 'error' : 'follow', signal: AbortSignal.timeout(30000), ...opts, headers: { Accept: 'application/json', 'User-Agent': AGENT, ...opts.headers } }); }
  catch (e) { throw new Error(`Could not reach its ${what} (${e.name === 'TimeoutError' ? 'no answer in time' : e.cause?.code || e.message}).`); }
  const text = await r.text(); let j = null; try { j = JSON.parse(text); } catch {}
  if (r.ok && j) return j;
  const e = new Error(blocked(r.status, text) || `Its ${what} answered with ${j?.error_description || j?.error || `error ${r.status}`}.`);
  e.status = r.status; e.code = j?.error; throw e;
}
export const blocked = (status, text) => status === 403 && /error code: ?10\d\d|cloudflare|\b1010\b/i.test(text) ? 'Its website protection turned Director away before the sign-in. Try again later or from another network; if it stays like this, only the company behind the tool can let Director in.' : null;

// ---------------------------------------------------------------- finding out where to sign in

/** Returns where and how to sign in for this tool, or null if it doesn't offer it. challenge: its WWW-Authenticate header. */
export async function discover(toolUrl, challenge = '') {
  const url = new URL(toolUrl), path = trim(url.pathname);
  const said = /resource_metadata="?([^",\s]+)/i.exec(challenge)?.[1];
  let about = null;
  for (const u of [said, `${url.origin}/.well-known/oauth-protected-resource${path}`, `${url.origin}/.well-known/oauth-protected-resource`]) {
    if (!u) continue;
    try { about = await ask(safe(u, 'sign-in'), 'sign-in information'); break; } catch (e) { if (e.status === 403) throw e; }
  }
  if (about?.resource) {
    const r = new URL(about.resource);
    if (r.origin !== url.origin || !`${path}/`.startsWith(`${trim(r.pathname)}/`)) throw new Error('Its sign-in information belongs to a different address, so Director stopped.');
  }
  const issuer = about?.authorization_servers?.[0] || url.origin; const at = new URL(safe(issuer, 'sign-in')), p = trim(at.pathname);
  let meta = null;
  for (const u of [`${at.origin}/.well-known/oauth-authorization-server${p}`, `${at.origin}/.well-known/openid-configuration${p}`, `${at.origin}${p}/.well-known/openid-configuration`]) {
    try { meta = await ask(u, 'sign-in service'); break; } catch (e) { if (e.status === 403) throw e; }
  }
  if (!meta) { if (about) throw new Error('It asks for a sign-in, but its sign-in service gave no details.'); return null; }
  if (trim(meta.issuer) !== trim(issuer)) throw new Error('Its sign-in service calls itself by another name, so Director stopped.');
  if (!meta.code_challenge_methods_supported?.includes('S256')) throw new Error('Its sign-in is missing a protection (PKCE) that Director insists on.');
  for (const k of ['authorization_endpoint', 'token_endpoint']) safe(meta[k], 'sign-in');
  return { meta, resource: about?.resource || toolUrl, scope: /scope="([^"]+)"/i.exec(challenge)?.[1] || about?.scopes_supported?.join(' ') || '' };
}

// ---------------------------------------------------------------- signing in

const open = new Map(); // state -> someone who is signing in right now

/** Opens the sign-in page and waits for the user. Returns what to keep in tool.auth. */
export async function signIn({ id, name, found, scope, back, show }) {
  const { meta, resource } = found; scope ||= found.scope;
  if (!meta.registration_endpoint) throw new Error('It only lets in programs that its makers registered by hand, and Director isn\'t one of them.');
  const client = await ask(safe(meta.registration_endpoint, 'registration'), 'registration', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ client_name: 'Director', redirect_uris: [back], token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], ...(scope ? { scope } : {}) }),
  });
  const auth = { issuer: meta.issuer, token: meta.token_endpoint, revoke: meta.revocation_endpoint || null, resource, client: client.client_id, secret: client.client_secret || null, method: client.token_endpoint_auth_method || (client.client_secret ? 'client_secret_basic' : 'none') };
  const verifier = b64(crypto.randomBytes(48)), state = b64(crypto.randomBytes(24));
  const u = new URL(meta.authorization_endpoint);
  for (const [k, v] of Object.entries({ response_type: 'code', client_id: auth.client, redirect_uri: back, scope, state, code_challenge: b64(crypto.createHash('sha256').update(verifier).digest()), code_challenge_method: 'S256', resource })) if (v) u.searchParams.set(k, v);
  cancel(id);
  const code = await new Promise((ok, no) => {
    const end = (f, v) => { if (!open.delete(state)) return; clearTimeout(t); f(v); };
    const t = setTimeout(() => end(no, new Error('Nobody finished the sign-in in the browser. Try again.')), WAIT);
    open.set(state, { id, name, issuer: meta.issuer, ok: (c) => end(ok, c), no: (m) => end(no, new Error(m)) });
    show(u.href);
  });
  return keep(auth, await trade(auth, { grant_type: 'authorization_code', code, redirect_uri: back, code_verifier: verifier }));
}
export function cancel(id) { for (const w of open.values()) if (w.id === id) w.no('The sign-in was cancelled.'); }

/** The browser comes back here. Returns the page to show. */
export function comeBack(q) {
  const w = open.get(q.get('state') || '');
  if (!w) return page('This sign-in is no longer waiting', 'Go back to Director and start it again.');
  if (q.get('iss') && trim(q.get('iss')) !== trim(w.issuer)) { w.no('The answer came from a different sign-in service, so Director stopped.'); return page('That didn\'t work', 'Go back to Director and try again.'); }
  if (q.get('code')) { w.ok(q.get('code')); return page(`You're signed in to ${w.name}`, 'You can close this page and go back to Director.'); }
  w.no(q.get('error') === 'access_denied' ? 'You said no to the sign-in.' : `The sign-in failed: ${String(q.get('error_description') || q.get('error') || 'no reason given').slice(0, 300)}`);
  return page('Not signed in', 'Go back to Director to try again.');
}
const esc = (t) => String(t).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const page = (h, t) => `<!doctype html><meta charset="utf-8"><title>Director</title><body style="font:17px system-ui;background:#140a24;color:#eee;display:grid;place-items:center;height:100vh;margin:0;text-align:center"><div><h1 style="font-size:26px">${esc(h)}</h1><p>${esc(t)}</p></div>`;

const trade = (auth, fields) => {
  const body = new URLSearchParams({ ...fields, resource: auth.resource }), headers = { 'Content-Type': 'application/x-www-form-urlencoded' };
  if (auth.secret && auth.method === 'client_secret_basic') headers.Authorization = `Basic ${Buffer.from(`${encodeURIComponent(auth.client)}:${encodeURIComponent(auth.secret)}`).toString('base64')}`;
  else { body.set('client_id', auth.client); if (auth.secret && auth.method === 'client_secret_post') body.set('client_secret', auth.secret); }
  return ask(auth.token, 'sign-in service', { method: 'POST', headers, body });
};
function keep(auth, t) {
  if (!t.access_token) throw new Error('Its sign-in service sent no login.');
  return { ...auth, access: t.access_token, refresh: t.refresh_token || auth.refresh || null, until: t.expires_in ? Date.now() + t.expires_in * 1000 : null, lost: false };
}

// ---------------------------------------------------------------- using and renewing the login

const renewing = new Map(); // a renewal token often works only once, so everyone waits for the same renewal
/** The current login of a tool. used: one that was just refused. save: called whenever something changed. */
export async function login(tool, save, used) {
  const a = tool.auth; if (!a || a.lost) throw lost(tool);
  if (used ? a.access !== used : !a.until || a.until - Date.now() > 120000) return a.access;
  if (!a.refresh) { if (!used && a.until > Date.now()) return a.access; a.lost = true; save(); throw lost(tool); }
  if (!renewing.has(a.refresh)) {
    const key = a.refresh;
    renewing.set(key, trade(a, { grant_type: 'refresh_token', refresh_token: key }).then((t) => { tool.auth = keep(a, t); save(); return tool.auth.access; }, (e) => {
      if (['invalid_grant', 'invalid_client', 'unauthorized_client'].includes(e.code)) { a.lost = true; save(); throw lost(tool); }
      if (!used && a.until > Date.now()) return a.access; // still good for a moment
      throw e;
    }).finally(() => renewing.delete(key)));
  }
  return renewing.get(a.refresh);
}
const lost = (tool) => new Error(`${tool.name} is signed out. The user has to sign in again under Tools in Director. Go on without it and say so in your report.`);

/** Best effort: tells the service that this login isn't needed any more. */
export function signOut({ auth: a }) {
  if (a?.revoke && (a.refresh || a.access)) fetch(a.revoke, { method: 'POST', signal: AbortSignal.timeout(10000), headers: { 'User-Agent': AGENT }, body: new URLSearchParams({ token: a.refresh || a.access, client_id: a.client }) }).catch(() => {});
}

// ---------------------------------------------------------------- the local address agents use

const PASS = ['accept', 'content-type', 'mcp-session-id', 'mcp-protocol-version', 'last-event-id'], BACK = ['content-type', 'mcp-session-id', 'mcp-protocol-version', 'cache-control', 'www-authenticate', 'allow'];
const pick = (h, l) => Object.fromEntries(l.filter((k) => h[k]).map((k) => [k, h[k]]));

export async function relay(req, res, body, tool, save) {
  const fail = (m) => {
    if (res.headersSent) return res.end();
    let id = null; try { id = JSON.parse(body).id ?? null; } catch {}
    res.writeHead(id == null ? 502 : 200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32001, message: m } }));
  };
  const send = (token) => new Promise((ok, no) => {
    const u = new URL(tool.url);
    const r = (u.protocol === 'http:' ? http : https).request(u, { method: req.method, headers: { ...pick(req.headers, PASS), ...tool.headers, 'user-agent': AGENT, authorization: `Bearer ${token}`, ...(body ? { 'content-length': Buffer.byteLength(body) } : {}) } }, ok);
    r.on('error', no); res.on('close', () => r.destroy()); r.end(body || undefined);
  });
  try {
    let token = await login(tool, save), r = await send(token);
    if (r.statusCode === 401) { r.resume(); token = await login(tool, save, token); r = await send(token); if (r.statusCode === 401) { r.resume(); tool.auth.lost = true; save(); return fail(lost(tool).message); } }
    res.writeHead(r.statusCode, pick(r.headers, BACK)); res.flushHeaders();
    r.on('error', () => res.end()); r.pipe(res);
  } catch (e) { if (!res.destroyed) fail(e.message); }
}
