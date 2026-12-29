// Everything that differs between Windows, macOS and Linux lives here.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync, execFile } from 'node:child_process';
import windowsIcon from './windows-icon.cjs';

export const isWin = process.platform === 'win32';
export const isMac = process.platform === 'darwin';
export const home = os.homedir();

export function dataDir() {
  if (process.env.DIRECTOR_DATA) return process.env.DIRECTOR_DATA;
  if (isWin) return path.join(process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), 'Director');
  if (isMac) return path.join(home, 'Library', 'Application Support', 'Director');
  return path.join(process.env.XDG_DATA_HOME || path.join(home, '.local', 'share'), 'director');
}

const exists = (p) => { try { return fs.statSync(p).isFile(); } catch { return false; } };

// ---------------------------------------------------------------- finding programs

function extraDirs() {
  const e = process.env;
  if (isWin) {
    const local = e.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
    const roaming = e.APPDATA || path.join(home, 'AppData', 'Roaming');
    const pf = e.ProgramFiles || 'C:\\Program Files';
    return [
      path.join(home, '.local', 'bin'), path.join(roaming, 'npm'),
      path.join(local, 'Microsoft', 'WinGet', 'Links'), path.join(local, 'pnpm'),
      path.join(local, 'Volta', 'bin'), path.join(home, '.bun', 'bin'), path.join(home, 'scoop', 'shims'),
      path.join(home, '.cargo', 'bin'), path.join(local, 'Programs', 'OpenAI', 'Codex', 'bin'),
      path.join(home, '.codex', 'bin'), path.join(home, '.claude', 'local'),
      path.join(pf, 'nodejs'), path.join(pf, 'Git', 'cmd'), path.join(pf, 'GitHub CLI'),
      path.join(local, 'Programs', 'Git', 'cmd'),
    ];
  }
  return [
    path.join(home, '.local', 'bin'), path.join(home, '.npm-global', 'bin'), path.join(home, '.claude', 'local'),
    path.join(home, '.bun', 'bin'), path.join(home, '.volta', 'bin'), path.join(home, '.cargo', 'bin'),
    '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin',
  ];
}

export function findProgram(name) {
  if (!name) return null;
  const exts = isWin ? (path.extname(name) ? [''] : ['.exe', '.cmd', '.bat', '.com']) : [''];
  if (path.isAbsolute(name)) {
    for (const x of exts) if (exists(name + x)) return name + x;
    return exists(name) ? name : null;
  }
  const dirs = [...(process.env.PATH || process.env.Path || '').split(path.delimiter), ...extraDirs()];
  for (const d of dirs) {
    if (!d) continue;
    for (const x of exts) {
      const p = path.join(d.replace(/^"|"$/g, ''), name + x);
      if (exists(p)) return p;
    }
  }
  return null;
}

// npm installs Windows programs as small .cmd files. Node refuses to start those directly, and going
// through cmd.exe mangles quotes, so read the .cmd and start the real program behind it.
export function resolveShim(file, read = (f) => fs.readFileSync(f, 'utf8'), has = exists) {
  if (!/\.(cmd|bat)$/i.test(file)) return { cmd: file, args: [] };
  let text = '';
  try { text = read(file); } catch { return null; }
  const dir = path.win32.dirname(file);
  const hits = [...text.matchAll(/%(?:~dp0|dp0%)\\?([^"%\r\n]+?\.(?:exe|js|cjs|mjs))/gi)].map((m) => m[1]);
  for (const rel of hits.reverse()) {
    if (/^\\?node\.exe$/i.test(rel)) continue;
    const target = path.win32.join(dir, rel);
    if (!has(target)) continue;
    if (/\.exe$/i.test(target)) return { cmd: target, args: [] };
    const localNode = path.win32.join(dir, 'node.exe');
    return { cmd: has(localNode) ? localNode : process.execPath, args: [target] };
  }
  return null;
}

export function launchSpec(program) {
  const file = findProgram(program);
  if (!file) return null;
  if (!isWin || !/\.(cmd|bat)$/i.test(file)) return { cmd: file, args: [], file };
  const r = resolveShim(file);
  if (r) return { ...r, file };
  return { cmd: process.env.ComSpec || 'cmd.exe', args: ['/d', '/c', file], file };
}

// How a tool server has to be written down so both CLIs can start it on this machine.
export function portableCommand(command, args = []) {
  if (!isWin) return { command, args };
  const file = findProgram(command);
  if (file && /\.exe$/i.test(file)) return { command: file, args };
  if (/^cmd(\.exe)?$/i.test(command)) return { command, args };
  return { command: 'cmd', args: ['/c', command, ...args] };
}

// PATH for child programs, with the usual install folders added. Programs started from a window
// (not a terminal) often miss these.
export function childEnv(extra = {}) {
  const env = { ...process.env };
  const key = Object.keys(env).find((k) => k.toLowerCase() === 'path') || 'PATH';
  const have = new Set((env[key] || '').split(path.delimiter));
  const more = extraDirs().filter((d) => !have.has(d) && fs.existsSync(d));
  env[key] = [env[key], ...more].filter(Boolean).join(path.delimiter);
  for (const k of Object.keys(env)) if (/^(CLAUDECODE|CLAUDE_CODE_(ENTRYPOINT|SSE_PORT|SESSION_ID|CHILD_SESSION))$/.test(k)) delete env[k];
  if (isWin) for (const k of Object.keys(env)) if (Object.keys(extra).some((x) => x !== k && x.toLowerCase() === k.toLowerCase())) delete env[k]; // Windows doesn't tell Temp from TEMP
  return { ...env, ...extra };
}

// ---------------------------------------------------------------- running programs

export function start(program, args, opts = {}) {
  const spec = launchSpec(program);
  if (!spec) throw new Error(`${program} was not found on this computer.`);
  return spawn(spec.cmd, [...spec.args, ...args], {
    windowsHide: true, detached: !isWin, stdio: ['pipe', 'pipe', 'pipe'], ...opts, env: opts.env || childEnv(),
  });
}

export function run(program, args, { cwd, input, timeout = 60000, env, maxBuffer = 64 * 1024 * 1024 } = {}) {
  return new Promise((resolve) => {
    const spec = launchSpec(program);
    if (!spec) return resolve({ code: -1, out: '', err: `${program} was not found on this computer.`, missing: true });
    const child = execFile(spec.cmd, [...spec.args, ...args],
      { cwd, timeout, windowsHide: true, maxBuffer, env: env || childEnv() },
      (e, out, err) => resolve({ code: e ? (typeof e.code === 'number' ? e.code : -1) : 0, out: String(out), err: String(err || (e && !err ? e.message : '')), timedOut: !!(e && e.killed) }));
    child.stdin?.on('error', () => {});
    if (input != null) child.stdin.end(input); else child.stdin?.end();
  });
}

export function runShell(command, { cwd, timeout = 600000, env } = {}) {
  return new Promise((resolve) => {
    const child = spawn(command, { cwd, shell: true, windowsHide: true, detached: !isWin, env: env || childEnv() });
    let out = '';
    const add = (b) => { out += b; if (out.length > 400000) out = out.slice(-300000); };
    child.stdout.on('data', add); child.stderr.on('data', add);
    const t = setTimeout(() => { out += '\n[stopped: took too long]'; killTree(child); }, timeout);
    child.on('error', (e) => { clearTimeout(t); resolve({ code: -1, out: String(e.message) }); });
    child.on('close', (code) => { clearTimeout(t); resolve({ code: code ?? -1, out }); });
  });
}

export function killTree(child) {
  if (!child || child.exitCode != null || !child.pid) return;
  if (isWin) spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true });
  else {
    try { process.kill(-child.pid, 'SIGTERM'); } catch { try { child.kill('SIGTERM'); } catch {} }
    setTimeout(() => { if (child.exitCode == null) { try { process.kill(-child.pid, 'SIGKILL'); } catch {} } }, 3000).unref();
  }
}

// ---------------------------------------------------------------- desktop

export function findBrowser() {
  if (process.env.DIRECTOR_BROWSER) return process.env.DIRECTOR_BROWSER;
  const e = process.env;
  const c = isWin ? [
    path.join(e['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Microsoft\\Edge\\Application\\msedge.exe'),
    path.join(e.ProgramFiles || 'C:\\Program Files', 'Microsoft\\Edge\\Application\\msedge.exe'),
    path.join(e.ProgramFiles || 'C:\\Program Files', 'Google\\Chrome\\Application\\chrome.exe'),
    path.join(e['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Google\\Chrome\\Application\\chrome.exe'),
    path.join(e.LOCALAPPDATA || '', 'Google\\Chrome\\Application\\chrome.exe'),
  ] : isMac ? [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  ] : ['google-chrome', 'microsoft-edge', 'chromium', 'chromium-browser'].map((n) => findProgram(n)).filter(Boolean);
  return c.find(exists) || null;
}

export function openWindow(url) {
  const b = findBrowser();
  if (b) {
    const profile = path.join(dataDir(), 'window');
    fs.mkdirSync(profile, { recursive: true });
    const child = spawn(b, [`--app=${url}`, `--user-data-dir=${profile}`, '--window-size=1500,950', '--no-first-run', '--no-default-browser-check'],
      { detached: true, stdio: 'ignore' });
    child.on('error', () => openExternal(url));
    child.unref();
  } else openExternal(url);
}

// Windows shows a blurry icon for the window unless it is told where the real one is. Only looks, so trouble here is only noted.
let naming = null;
export function nameWindow(root) {
  if (!isWin || process.env.DIRECTOR_NO_BROWSER) return null;
  return naming ||= run('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(root, 'server', 'taskbar.ps1')], { timeout: 45000,
    env: childEnv({ DIRECTOR_PROFILE: path.join(dataDir(), 'window'), DIRECTOR_ICON: windowsIcon(dataDir()), DIRECTOR_START: path.join(root, 'Start Director.bat') }) })
    .then((r) => { if (r.code !== 0) console.error('taskbar icon', r.err.slice(0, 600)); return r; }).finally(() => { naming = null; });
}

export function openExternal(target) {
  if (process.env.DIRECTOR_NO_BROWSER) return; // tests
  let c;
  if (isWin) c = spawn('rundll32.exe', ['url.dll,FileProtocolHandler', target], { detached: true, stdio: 'ignore' });
  else c = spawn(isMac ? 'open' : 'xdg-open', [target], { detached: true, stdio: 'ignore' });
  c.on('error', () => {});
  c.unref();
}

export function openFolder(dir) {
  const c = isWin ? spawn('explorer.exe', [dir], { detached: true, stdio: 'ignore' })
    : spawn(isMac ? 'open' : 'xdg-open', [dir], { detached: true, stdio: 'ignore' });
  c.on('error', () => {});
  c.unref();
}

export function openTerminal(command) {
  let c;
  if (isWin) c = spawn('cmd.exe', ['/c', 'start', 'Director', 'cmd', '/k', command], { detached: true, stdio: 'ignore', env: childEnv() });
  else if (isMac) c = spawn('osascript', ['-e', `tell app "Terminal" to do script ${JSON.stringify(command)}`, '-e', 'tell app "Terminal" to activate'], { detached: true, stdio: 'ignore' });
  else c = spawn('x-terminal-emulator', ['-e', command], { detached: true, stdio: 'ignore' });
  c.on('error', () => {});
  c.unref();
}

export async function pickFolder(title = 'Choose a folder') {
  if (isWin) {
    const safe = title.replace(/'/g, "''");
    const ps = `Add-Type -AssemblyName System.Windows.Forms; [Console]::OutputEncoding=[Text.Encoding]::UTF8; $o=New-Object System.Windows.Forms.Form; $o.TopMost=$true; $d=New-Object System.Windows.Forms.FolderBrowserDialog; $d.Description='${safe}'; $d.ShowNewFolderButton=$true; if($d.ShowDialog($o) -eq 'OK'){[Console]::Write($d.SelectedPath)}`;
    const r = await run('powershell.exe', ['-NoProfile', '-STA', '-ExecutionPolicy', 'Bypass', '-Command', ps], { timeout: 600000 });
    if (r.code !== 0) throw new Error('Windows could not open the folder window. Type or paste the path instead.');
    return r.out.trim() || null;
  }
  if (isMac) {
    const r = await run('osascript', ['-e', `POSIX path of (choose folder with prompt ${JSON.stringify(title)})`], { timeout: 600000 });
    return r.out.trim().replace(/\/$/, '') || null;
  }
  const r = await run('zenity', ['--file-selection', '--directory', `--title=${title}`], { timeout: 600000 });
  if (r.missing) throw new Error('Type or paste the path instead.');
  return r.out.trim() || null;
}
