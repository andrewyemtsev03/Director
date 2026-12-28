// Fetches and starts Director's own window (see window.cjs). Without it the page opens in Edge or Chrome.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { childEnv, dataDir, runShell } from './platform.js';

const VERSION = '45.8.2';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const base = () => path.join(dataDir(), 'app');
function program() {
  const dir = path.join(base(), VERSION, 'node_modules', 'electron');
  try { const f = path.join(dir, 'dist', fs.readFileSync(path.join(dir, 'path.txt'), 'utf8').trim()); return fs.existsSync(path.join(base(), VERSION, 'ready')) && fs.existsSync(f) ? f : null; } catch { return null; }
}
let getting = null, error = null;
export const ownWindow = () => ({ ready: !!program(), getting: !!getting, error });

export function getWindow(changed = () => {}) {
  if (program()) return Promise.resolve(true);
  return getting ||= (async () => {
    error = null; setTimeout(changed, 0); // once `getting` is set
    const dir = path.join(base(), VERSION), cache = path.join(base(), 'download');
    try {
      fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'package.json'), '{"private":true}');
      const env = childEnv({ ELECTRON_CACHE: cache, electron_config_cache: cache });
      const go = async (cmd) => { const r = await runShell(cmd, { cwd: dir, env, timeout: 1500000 }); if (r.code !== 0) throw new Error(r.out.trim().split('\n').slice(-4).join(' ').slice(0, 400) || `It ended with code ${r.code}.`); };
      await go(`npm install electron@${VERSION} --ignore-scripts --no-audit --no-fund --loglevel=error`);
      await go(`"${process.execPath}" node_modules/electron/install.js`); // checks what it downloaded
      fs.writeFileSync(path.join(dir, 'ready'), VERSION);
      if (!program()) throw new Error('The download is incomplete.');
      for (const d of fs.readdirSync(base())) if (d !== VERSION && d !== 'data') fs.rm(path.join(base(), d), { recursive: true, force: true }, () => {});
      return true;
    } catch (e) { error = e.message; console.error('own window', e.message); fs.rm(cache, { recursive: true, force: true }, () => {}); return false; }
    finally { getting = null; setTimeout(changed, 0); }
  })();
}

// False if there is no own window. If it fails to come up, the browser takes over.
export function openOwn(url, fallback) {
  const exe = program(); if (!exe) return false;
  const data = path.join(base(), 'data'); fs.mkdirSync(data, { recursive: true });
  const env = childEnv(); delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(exe, [...(process.getuid?.() === 0 ? ['--no-sandbox'] : []), path.join(HERE, 'window.cjs'), `--director-url=${url}`, `--director-data=${data}`], { detached: true, stdio: 'ignore', env });
  const at = Date.now(); let done = false; const back = () => { if (!done) { done = true; fallback(); } };
  child.on('error', back); child.on('exit', (code) => { if (code && Date.now() - at < 8000) back(); });
  child.unref();
  return true;
}
