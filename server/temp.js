// Agents get a temp folder of their own, so the browsers and scripts they run can't fill up the user's.
// Test browsers leave a whole profile behind on every run: those go after each turn, the rest once the agent is done.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { dataDir, isWin } from './platform.js';

const OLD = '.director-old';
const ROOT = () => path.join(dataDir(), 'temp');
export const tempOf = (project, who = '') => path.join(ROOT(), project, who);
export function tempEnv(dir) { fs.mkdirSync(dir, { recursive: true }); return { TEMP: dir, TMP: dir, TMPDIR: dir }; }

const has = (dir, ...names) => names.some((n) => { try { fs.lstatSync(path.join(dir, n)); return true; } catch { return false; } });
const folders = (dir) => { try { return fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => path.join(dir, e.name)); } catch { return []; } };
export const isProfile = (dir) => has(dir, 'Local State', 'DevToolsActivePort', 'BrowserMetrics', 'Crashpad') || (has(dir, 'prefs.js', 'user.js') && !has(dir, 'package.json'));

// A browser that is still open marks its profile. Windows itself refuses to rename a folder with open files.
function open(dir) {
  try { const pid = Number(/-(\d+)$/.exec(fs.readlinkSync(path.join(dir, 'SingletonLock')))?.[1]); if (pid) { process.kill(pid, 0); return true; } } catch (e) { if (e.code === 'EPERM') return true; }
  return !isWin && (spawnSync('ps', ['ax', '-ww', '-o', 'args='], { encoding: 'utf8' }).stdout || '').includes(dir); // some test browsers leave no mark
}
async function drop(dir) {
  const old = `${dir}${OLD}`;
  if (!dir.endsWith(OLD)) { if (open(dir)) return false; try { await fs.promises.rename(dir, old); } catch { return false; } }
  try { await fs.promises.rm(dir.endsWith(OLD) ? dir : old, { recursive: true, force: true, maxRetries: 3 }); return true; } catch { return false; } // the next round gets it
}

export async function dropProfiles(dir, deep = 1) {
  let n = 0;
  for (const d of folders(dir)) { if (d.endsWith(OLD) || isProfile(d)) n += await drop(d) ? 1 : 0; else if (deep) n += await dropProfiles(d, deep - 1); }
  return n;
}
const busy = (dir, deep = 1) => folders(dir).some((d) => isProfile(d) || (deep && busy(d, deep - 1)));
// Everything someone left. Folders in use stay until the next round.
export async function dropAll(dir) {
  if (!path.resolve(dir).startsWith(path.resolve(ROOT()) + path.sep)) throw new Error('Not one of the temp folders.');
  await dropProfiles(dir);
  if (busy(dir)) return false; // a profile that wouldn't go is in use
  return !fs.existsSync(dir) || drop(dir);
}
// Folders under this project (or of whole projects) that nobody owns any more.
export async function sweep(project, keep) { for (const d of folders(project ? tempOf(project) : ROOT())) if (!keep.includes(path.basename(d))) await dropAll(d); }
