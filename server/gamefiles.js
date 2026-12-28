// Opens a folder with a browser game in it, straight from its files: no command, nothing to install. Only this computer can reach it.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const TYPES = { html: 'text/html; charset=utf-8', htm: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', mjs: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8', json: 'application/json', map: 'application/json', svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', avif: 'image/avif', gif: 'image/gif', ico: 'image/x-icon',
  wasm: 'application/wasm', glb: 'model/gltf-binary', gltf: 'model/gltf+json', mp3: 'audio/mpeg', ogg: 'audio/ogg', wav: 'audio/wav', m4a: 'audio/mp4', mp4: 'video/mp4', webm: 'video/webm', woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf', txt: 'text/plain; charset=utf-8', xml: 'text/xml' };

// The same version always gets the same address, because a browser keeps a game's saves by address.
const own = (key) => 20000 + parseInt(crypto.createHash('sha1').update(key).digest('hex').slice(0, 7), 16) % 20000;
const listen = (key, handler) => new Promise((ok, no) => {
  const s = http.createServer((req, res) => {
    // A name other than this computer's own would mean some web page is trying to get in through the back.
    if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(req.headers.host || '') || !['GET', 'HEAD'].includes(req.method)) return res.writeHead(403).end();
    try { handler(req, res); } catch { if (!res.headersSent) res.writeHead(500); res.end(); }
  });
  s.once('error', () => { s.once('error', no); s.listen(0, '127.0.0.1'); }); s.once('listening', () => ok({ url: `http://127.0.0.1:${s.address().port}/`, close: () => { s.close(); s.closeAllConnections(); } })); s.listen(own(key), '127.0.0.1');
});

export function serveFolder(folder, key) {
  const root = fs.realpathSync(folder);
  return listen(key, (req, res) => {
    let p; try { p = decodeURIComponent(new URL(req.url, 'http://x').pathname); } catch { return res.writeHead(400).end(); }
    let f = path.join(root, p), s;
    try { s = fs.statSync(f); if (s.isDirectory()) { if (!p.endsWith('/')) return res.writeHead(301, { Location: `${encodeURI(p).replace(/^\/+/, '/')}/${new URL(req.url, 'http://x').search}` }).end(); f = path.join(f, 'index.html'); s = fs.statSync(f); } } catch { return res.writeHead(404, { 'Content-Type': 'text/plain' }).end('Not here.'); }
    const real = fs.realpathSync(f), rel = path.relative(root, real);
    if (rel.startsWith('..') || path.isAbsolute(rel) || /(^|[\\/])\.(git|env)/.test(rel) || !s.isFile()) return res.writeHead(404).end();
    const h = { 'Content-Type': TYPES[path.extname(f).slice(1).toLowerCase()] || 'application/octet-stream', 'Cache-Control': 'no-store', 'Accept-Ranges': 'bytes' };
    const m = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range || ''), part = m && +m[1] < s.size, a = part ? +m[1] : 0, b = part && m[2] ? Math.min(+m[2], s.size - 1) : s.size - 1;
    res.writeHead(part ? 206 : 200, { ...h, 'Content-Length': s.size ? b - a + 1 : 0, ...(part ? { 'Content-Range': `bytes ${a}-${b}/${s.size}` } : {}) });
    if (req.method === 'HEAD' || !s.size) return res.end();
    fs.createReadStream(f, { start: a, end: b }).on('error', () => res.destroy()).pipe(res);
  });
}
