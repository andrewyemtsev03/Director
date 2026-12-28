// Notifications for the phone (Web Push: RFC 8030, 8188, 8291, 8292). Only the phone can read them; the service in between can't.
import crypto from 'node:crypto';

const b64 = (b) => Buffer.from(b).toString('base64url'), un = (s) => Buffer.from(String(s), 'base64url');
const HOSTS = /^(fcm\.googleapis\.com|web\.push\.apple\.com|([\w-]+\.)*push\.services\.mozilla\.com|([\w-]+\.)*notify\.windows\.com|([\w-]+\.)*push\.apple\.com)$/;

export function newKeys() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' }), j = publicKey.export({ format: 'jwk' });
  return { public: b64(Buffer.concat([Buffer.from([4]), un(j.x), un(j.y)])), private: privateKey.export({ format: 'jwk' }) };
}

// What the browser hands over, checked before anything is sent there.
export function checkSubscription(s) {
  let u; try { u = new URL(s.endpoint); } catch { throw new Error('That is not a notification address.'); }
  const test = process.env.DIRECTOR_PUSH_TEST && u.origin === process.env.DIRECTOR_PUSH_TEST;
  if (!test && (u.protocol !== 'https:' || u.port || !HOSTS.test(u.hostname))) throw new Error('This browser uses a notification service Director doesn\'t know.');
  if (un(s.keys?.p256dh).length !== 65 || un(s.keys?.auth).length !== 16) throw new Error('The notification keys are not complete.');
  return { endpoint: u.href, keys: { p256dh: s.keys.p256dh, auth: s.keys.auth } };
}

const hkdf = (salt, key, info, n) => Buffer.from(crypto.hkdfSync('sha256', key, salt, info, n));
const fresh = () => { const e = crypto.createECDH('prime256v1'); e.generateKeys(); return e; };
export function seal(keys, text, { salt = crypto.randomBytes(16), own = fresh() } = {}) {
  const theirs = un(keys.p256dh), mine = own.getPublicKey();
  const ikm = hkdf(un(keys.auth), own.computeSecret(theirs), Buffer.concat([Buffer.from('WebPush: info\0'), theirs, mine]), 32);
  const key = hkdf(salt, ikm, Buffer.from('Content-Encoding: aes128gcm\0'), 16), nonce = hkdf(salt, ikm, Buffer.from('Content-Encoding: nonce\0'), 12);
  const c = crypto.createCipheriv('aes-128-gcm', key, nonce), body = Buffer.concat([c.update(Buffer.concat([Buffer.from(text), Buffer.from([2])])), c.final(), c.getAuthTag()]);
  const size = Buffer.alloc(4); size.writeUInt32BE(4096);
  return Buffer.concat([salt, size, Buffer.from([mine.length]), mine, body]);
}

export function ticket(keys, endpoint, contact, now = Date.now()) {
  const part = `${b64(JSON.stringify({ typ: 'JWT', alg: 'ES256' }))}.${b64(JSON.stringify({ aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + 43200, sub: contact }))}`;
  const sig = crypto.sign('sha256', Buffer.from(part), { key: crypto.createPrivateKey({ key: keys.private, format: 'jwk' }), dsaEncoding: 'ieee-p1363' });
  return `vapid t=${part}.${b64(sig)}, k=${keys.public}`;
}

// True if it is on its way, false if that phone doesn't want any more.
export async function push(keys, sub, contact, data) {
  const r = await fetch(sub.endpoint, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(20000), body: seal(sub.keys, JSON.stringify(data)),
    headers: { Authorization: ticket(keys, sub.endpoint, contact), 'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream', TTL: '86400', Urgency: 'high' } });
  if (r.status === 404 || r.status === 410) return false;
  if (!r.ok) throw new Error(`The notification service answered ${r.status}: ${(await r.text().catch(() => '')).slice(0, 200)}`);
  return true;
}
