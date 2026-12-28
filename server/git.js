// All git work. Agents never commit, merge or push themselves; the app does it here, one step at a time.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { run, launchSpec } from './platform.js';

const BIG_FILE = 95 * 1024 * 1024; // GitHub refuses files over 100 MB

const locks = new Map();
export function locked(key, fn) {
  const prev = locks.get(key) || Promise.resolve();
  const next = prev.catch(() => {}).then(fn);
  locks.set(key, next.catch(() => {}));
  return next;
}

export async function git(cwd, args, opts = {}) {
  const r = await run('git', ['-c', 'core.longpaths=true', '-c', 'core.quotepath=off', '-c', 'merge.conflictStyle=merge', ...args], { cwd, timeout: opts.timeout || 180000, input: opts.input });
  if (opts.check !== false && r.code !== 0) {
    const e = new Error((r.err || r.out || 'git failed').trim().slice(0, 1500));
    e.git = r;
    throw e;
  }
  return r;
}
const text = async (cwd, args) => (await git(cwd, args)).out.trim();

export async function isRepo(dir) {
  const r = await git(dir, ['rev-parse', '--show-toplevel'], { check: false });
  return r.code === 0 ? path.resolve(r.out.trim()) : null;
}

async function identity(cwd) {
  const n = await git(cwd, ['config', 'user.name'], { check: false });
  const e = await git(cwd, ['config', 'user.email'], { check: false });
  const a = [];
  if (!n.out.trim()) a.push('-c', 'user.name=Director');
  if (!e.out.trim()) a.push('-c', 'user.email=director@localhost');
  return a;
}

// A slash in front means: only at the top of the project. Without it, a game's own src/build or src/temp would be ignored too.
export const DEFAULT_IGNORE = `# Dependencies and build output
node_modules/
dist/
/build/
.cache/
*.log

# Unity
/[Ll]ibrary/
/*/[Ll]ibrary/Artifacts/
/*/[Ll]ibrary/PackageCache/
/*/[Ll]ibrary/ShaderCache/
/*/[Ll]ibrary/Bee/
/[Tt]emp/
/[Oo]bj/
/[Ll]ogs/
/[Uu]ser[Ss]ettings/

# Unreal
Binaries/
DerivedDataCache/
Intermediate/
/Saved/

# Godot
.godot/
.import/

# Editors, systems and secrets
.vs/
.idea/
.DS_Store
Thumbs.db
.env
.env.*
!.env.example
`;

// The rules Director wrote until 1.6 hid folders with these names everywhere in the project.
const OLD_RULES = [
  ['node_modules/\ndist/\nbuild/\n.cache/\n', 'node_modules/\ndist/\n/build/\n.cache/\n'],
  ['# Unity\n[Ll]ibrary/\n[Tt]emp/\n[Oo]bj/\n[Ll]ogs/\n[Uu]ser[Ss]ettings/\n', /# Unity\n[^#]*?ettings\/\n/.exec(DEFAULT_IGNORE)[0]],
  ['Binaries/\nDerivedDataCache/\nIntermediate/\nSaved/\n', 'Binaries/\nDerivedDataCache/\nIntermediate/\n/Saved/\n'],
];
/** Corrects those rules in an existing project. Returns true when the file changed. */
export async function fixIgnore(dir) {
  const f = path.join(dir, '.gitignore');
  let was; try { was = fs.readFileSync(f, 'utf8'); } catch { return false; }
  const lf = was.replace(/\r\n/g, '\n');
  if (!OLD_RULES.every(([old]) => lf.includes(old))) return false; // not ours, or changed by someone: leave it alone
  const before = await changes(dir);
  if (before.some((c) => c.file === '.gitignore')) return false;
  const now = OLD_RULES.reduce((t, [old, better]) => t.replace(old, () => better), lf);
  fs.writeFileSync(f, was.includes('\r\n') ? now.replace(/\n/g, '\r\n') : now);
  // If this would bring in a flood of files, they are build output deeper down, not lost work.
  if ((await changes(dir)).length - before.length > 200) { fs.writeFileSync(f, was); return false; }
  return true;
}

export async function init(dir) {
  fs.mkdirSync(dir, { recursive: true });
  await git(dir, ['init', '-b', 'main']);
  const ig = path.join(dir, '.gitignore');
  if (!fs.existsSync(ig)) fs.writeFileSync(ig, DEFAULT_IGNORE);
  await commitAll(dir, 'Start the project');
}

export async function hasCommits(dir) { return (await git(dir, ['rev-parse', '--verify', 'HEAD'], { check: false })).code === 0; }
export const head = (dir) => text(dir, ['rev-parse', 'HEAD']);
export async function branch(dir) { return (await git(dir, ['symbolic-ref', '--short', '-q', 'HEAD'], { check: false })).out.trim() || null; }
export async function branches(dir) { return (await text(dir, ['for-each-ref', '--format=%(refname:short)', 'refs/heads'])).split('\n').filter(Boolean); }
export async function remote(dir) { return (await git(dir, ['remote', 'get-url', 'origin'], { check: false })).out.trim() || null; }
export async function changes(dir) {
  return (await git(dir, ['status', '--porcelain=v1', '-uall'])).out.split('\n').filter(Boolean).map((l) => ({ code: l.slice(0, 2), file: l.slice(3).replace(/^"|"$/g, '') }));
}

export async function commitAll(dir, message) {
  await git(dir, ['add', '-A']);
  const staged = (await git(dir, ['diff', '--cached', '--name-only', '-z', '--diff-filter=AM'], { check: false })).out.split('\0').filter(Boolean);
  const skipped = [];
  for (const f of staged) {
    try {
      const attr = await fs.promises.stat(path.join(dir, f));
      if (attr.size > BIG_FILE) {
        const lfs = (await git(dir, ['check-attr', 'filter', '--', f], { check: false })).out;
        if (!/: lfs\s*$/.test(lfs)) { await git(dir, ['reset', '-q', '--', f], { check: false }); skipped.push(f); }
      }
    } catch {}
  }
  const quiet = await git(dir, ['diff', '--cached', '--quiet'], { check: false });
  if (quiet.code === 0 && !await merging(dir)) return { committed: false, skipped };
  await git(dir, [...await identity(dir), 'commit', '--no-verify', '-q', '-F', '-'], { input: message });
  return { committed: true, sha: await head(dir), skipped };
}
// Files that are too big to be saved and so exist only in this folder.
export async function bigFiles(dir) {
  const out = [];
  for (const { file } of await changes(dir)) { try { if (fs.statSync(path.join(dir, file)).size > BIG_FILE) out.push(file); } catch {} }
  return out;
}
async function merging(dir) { return fs.existsSync(await gitPath(dir, 'MERGE_HEAD')); }
async function gitPath(dir, name) { return path.resolve(dir, await text(dir, ['rev-parse', '--git-path', name])); }

export async function addWorktree(repo, dir, name, base) {
  fs.mkdirSync(path.dirname(dir), { recursive: true });
  await git(repo, ['worktree', 'prune'], { check: false });
  await git(repo, ['worktree', 'add', '-q', '-b', name, dir, base], { timeout: 900000 });
}

export async function addExisting(repo, dir, name) {
  await git(repo, ['worktree', 'prune'], { check: false });
  await git(repo, ['worktree', 'add', '-q', dir, name], { timeout: 900000 });
}

/** A folder that holds exactly the given version, on no branch. What git ignores (installed packages) stays from last time. */
export async function cleanTree(repo, dir, ref) {
  const base = await text(repo, ['rev-parse', ref]), fresh = !fs.existsSync(path.join(dir, '.git'));
  if (fresh) { fs.rmSync(dir, { recursive: true, force: true }); await git(repo, ['worktree', 'prune'], { check: false }); await git(repo, ['worktree', 'add', '-q', '--detach', dir, base], { timeout: 900000 }); }
  else { await git(dir, ['reset', '-q', '--hard']); await git(dir, ['clean', '-fdq']); await git(dir, ['checkout', '-q', '--detach', base]); }
  return { base, fresh };
}
export async function forward(dir, sha) {
  const r = await git(dir, ['merge', '-q', '--ff-only', sha], { check: false });
  if (r.code !== 0) throw new Error(`Not merged; the main version is untouched. Git said: ${(r.err || r.out).trim().slice(0, 600)}\nIf files in the main folder have unsaved changes, save_main_folder keeps them as their own step. They may be the user's own edits.`);
}

export async function removeWorktree(repo, dir) {
  if (!fs.existsSync(dir)) { await git(repo, ['worktree', 'prune'], { check: false }); return true; }
  for (let i = 0; i < 4; i++) {
    const r = await git(repo, ['worktree', 'remove', '--force', dir], { check: false, timeout: 300000 });
    if (r.code === 0 || !fs.existsSync(dir)) return true;
    await new Promise((s) => setTimeout(s, 700 * (i + 1))); // Windows keeps files locked for a moment
  }
  return false;
}

// How many steps of a branch are not in the game yet. null: git can't tell, which never means that there are none.
export async function unmerged(repo, name, target) {
  const r = await git(repo, ['rev-list', '--count', `${target}..${name}`], { check: false });
  if (r.code === 0 && /^\d+$/.test(r.out.trim())) return Number(r.out.trim());
  return (await git(repo, ['show-ref', '--verify', '--quiet', `refs/heads/${name}`], { check: false })).code === 1 ? 0 : null; // 1: there is no such branch
}

export async function conflictFiles(dir) {
  return (await git(dir, ['diff', '--name-only', '--diff-filter=U'], { check: false })).out.split('\n').filter(Boolean);
}

export async function leftoverMarkers(dir, files) {
  const bad = [];
  for (const f of files) {
    try { if (/^(<<<<<<< |>>>>>>> )/m.test(await fs.promises.readFile(path.join(dir, f), 'utf8'))) bad.push(f); } catch {}
  }
  return bad;
}

// Merge `name` into the branch checked out in `dir`. On conflict the folder is left as it was.
export async function merge(dir, name, message) {
  const before = await head(dir);
  const r = await git(dir, [...await identity(dir), 'merge', '--no-ff', '--no-verify', '-m', message, name], { check: false, timeout: 300000 });
  if (r.code === 0) {
    const after = await head(dir);
    return { ok: true, sha: after, changed: after !== before };
  }
  const files = await conflictFiles(dir);
  if (files.length) { await git(dir, ['merge', '--abort'], { check: false }); return { ok: false, conflicts: files }; }
  await git(dir, ['merge', '--abort'], { check: false });
  return { ok: false, blocked: (r.err || r.out).trim().slice(0, 1200) };
}

// Pictures, models and other files git can't mix get no conflict markers; neither do files that one side deleted.
// Returns { conflicts: files with markers in them, clashes: [{ file, own: whether this copy has a version }] }.
async function sortConflicts(dir, files) {
  const conflicts = [], clashes = [];
  for (const file of files) {
    let t = ''; try { t = await fs.promises.readFile(path.join(dir, file), 'utf8'); } catch {}
    if (/^<<<<<<< /m.test(t) && !t.includes('https://git-lfs.github.com/spec')) { conflicts.push(file); continue; }
    const own = (await git(dir, ['ls-files', '-u', '--', `:(literal)${file}`], { check: false })).out.split('\n').some((l) => /^\d+ \w+ 2\t/.test(l));
    if (own) await git(dir, ['checkout', '--ours', '--', `:(literal)${file}`], { check: false });
    clashes.push({ file, own });
  }
  return { conflicts, clashes };
}

/** Puts the chosen version of a clashing file into an agent's copy. from: a branch, or null to keep the copy's own. */
export async function chooseVersion(dir, { file, own }, from) {
  const spec = `:(literal)${file}`;
  if (from) {
    const there = (await git(dir, ['cat-file', '-e', `${from}:${file}`], { check: false })).code === 0;
    if (there) await git(dir, ['checkout', from, '--', spec]); else await git(dir, ['rm', '-q', '-f', '--ignore-unmatch', '--', spec]);
  } else if (!own) await git(dir, ['rm', '-q', '-f', '--ignore-unmatch', '--', spec]);
}

/** Puts work back that `undone` (the commit made by undo) took out. */
export async function bringBack(dir, undone) {
  const r = await git(dir, [...await identity(dir), 'revert', '--no-edit', undone], { check: false });
  if (r.code === 0) return { ok: true };
  const files = await conflictFiles(dir);
  if (files.length) return { ok: false, ...await sortConflicts(dir, files) };
  const empty = /nothing to commit|previous cherry-pick is now empty|nothing added/i.test(r.out + r.err);
  await git(dir, ['revert', empty ? '--skip' : '--abort'], { check: false });
  return empty ? { ok: true } : { ok: false, error: (r.err || r.out).trim().slice(0, 600) };
}

// Bring the latest main version into an agent's copy. Conflicts stay in the files for the agent to resolve.
export async function catchUp(dir, target) {
  if ((await conflictFiles(dir)).length) return { ok: false, pending: true }; // still busy with the last one
  const r = await git(dir, [...await identity(dir), 'merge', '--no-edit', '--no-verify', target], { check: false, timeout: 300000 });
  if (r.code === 0) return { ok: true };
  const files = await conflictFiles(dir);
  if (!files.length) await git(dir, ['merge', '--abort'], { check: false });
  return { ok: false, ...await sortConflicts(dir, files), error: files.length ? null : (r.err || r.out).trim().slice(0, 800) };
}

export async function diffStat(dir, from, to = 'HEAD') {
  const r = await git(dir, ['diff', '--numstat', '-z', '--no-renames', `${from}...${to}`], { check: false });
  const files = r.out.split('\0').filter(Boolean).map((l) => {
    const [a, d, ...f] = l.split('\t');
    return { file: f.join('\t'), added: a === '-' ? null : +a, removed: d === '-' ? null : +d };
  });
  return { files, added: files.reduce((s, f) => s + (f.added || 0), 0), removed: files.reduce((s, f) => s + (f.removed || 0), 0) };
}
export async function diff(dir, from, to = 'HEAD', file) {
  return (await git(dir, ['diff', '--no-color', `${from}...${to}`, ...(file ? ['--', file] : [])], { check: false })).out;
}

export async function log(dir, n = 40, ref = 'HEAD') {
  const r = await git(dir, ['log', ref, '--first-parent', `-n${n}`, '--format=%H%x1f%an%x1f%at%x1f%s%x1f%b%x1e'], { check: false });
  return r.out.split('\x1e').map((s) => s.trim()).filter(Boolean).map((s) => {
    const [sha, author, at, subject, body] = s.split('\x1f');
    return { sha, author, ts: at * 1000, subject, body: (body || '').trim() };
  });
}

export async function undo(dir, sha) {
  const parents = (await text(dir, ['rev-list', '--parents', '-n1', sha])).split(' ').length - 1;
  const r = await git(dir, [...await identity(dir), 'revert', '--no-edit', ...(parents > 1 ? ['-m', '1'] : []), sha], { check: false });
  if (r.code === 0) return { ok: true, sha: await head(dir) };
  const files = await conflictFiles(dir);
  await git(dir, ['revert', '--abort'], { check: false });
  return { ok: false, conflicts: files, error: (r.err || r.out).trim().slice(0, 600) };
}

export async function push(dir, name) {
  const r = await git(dir, ['push', '-u', 'origin', name], { check: false, timeout: 900000 });
  return { ok: r.code === 0, error: r.code === 0 ? null : (r.err || r.out).trim().slice(-900) };
}

// ---- agents in the cloud: their branch on GitHub is the only thing both sides can reach
export async function fetchBranch(dir, name) {
  const r = await git(dir, ['fetch', '-q', '--no-tags', 'origin', `+refs/heads/${name}:refs/remotes/origin/${name}`], { check: false, timeout: 900000 });
  return { ok: r.code === 0, missing: /couldn't find remote ref/i.test(r.err), error: r.err.trim().slice(-600) };
}
/** Brings what was fetched into the copy. The copy itself has nothing unsaved. */
export async function takeBranch(dir, name) {
  if ((await git(dir, ['merge-base', '--is-ancestor', `refs/remotes/origin/${name}`, 'HEAD'], { check: false })).code === 0) return; // nothing new
  if ((await conflictFiles(dir)).length) throw new Error('This copy is in the middle of another merge.');
  const r = await git(dir, [...await identity(dir), 'merge', '-q', '--no-edit', `refs/remotes/origin/${name}`], { check: false });
  if (r.code !== 0) { await git(dir, ['merge', '--abort'], { check: false }); throw new Error(`What came from the cloud doesn't fit this copy: ${(r.err || r.out).trim().slice(0, 500)}`); }
}
/** Puts a commit on GitHub under a branch name that only this app uses. */
export async function pushLane(dir, commit, name) {
  const r = await git(dir, ['push', '-q', 'origin', `+${commit}:refs/heads/${name}`], { check: false, timeout: 900000 });
  if (r.code !== 0) throw new Error(`GitHub didn't take it: ${(r.err || r.out).trim().slice(-600)}`);
}
export const dropRemote = (dir, name) => git(dir, ['push', '-q', 'origin', '--delete', name], { check: false, timeout: 120000 });
export async function saveBlob(dir, id, file) {
  const spec = launchSpec('git'); if (!spec) return false;
  return new Promise((ok) => {
    const c = spawn(spec.cmd, [...spec.args, 'cat-file', 'blob', id], { cwd: dir, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }), o = fs.createWriteStream(file);
    const code = new Promise((r) => { c.on('close', r); c.on('error', () => { o.destroy(); r(-1); }); });
    o.on('error', () => c.kill()); o.on('close', async () => ok(await code === 0 && !o.errored));
    c.stdout.pipe(o);
  });
}

export async function clone(url, dir) {
  const r = await run('git', ['clone', '--', url, dir], { timeout: 3600000 });
  if (r.code !== 0) throw new Error((r.err || 'Could not copy the repository.').trim().slice(-900));
}
