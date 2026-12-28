// Agents that run on Anthropic's computers instead of this one, on the user's own Claude plan.
// Starting: the address of a cloud task the user made (documented as "API trigger"). Follow-ups: `claude -p --cloud <session>`.
// Neither gives an answer back, so an agent hands everything over through its branch on GitHub: steps as commits, the report as the last one.
import fs from 'node:fs';
import path from 'node:path';
import * as G from './git.js';
import { AGENT } from './oauth.js';
import { sendToCloud } from './engines.js';

const POLL = Number(process.env.DIRECTOR_CLOUD_POLL || 20000);
const MINUTE = Number(process.env.DIRECTOR_CLOUD_MINUTE || 60000);
const API = process.env.DIRECTOR_CLOUD_API || 'https://api.anthropic.com';
const MAX = 65000; // the service takes 65,536 characters
export const PICTURES = 'cloud-pictures';

export const onGitHub = (remote) => /^(https:\/\/([^@/]+@)?github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)/i.test(remote || '') || (!!process.env.DIRECTOR_CLOUD_API && !!remote);
export function checkAddress(url) {
  const u = String(url || '').trim();
  if (!u.startsWith(`${API}/`) || !/^\/v1\/claude_code\/routines\/trig_[\w-]+\/fire$/.test(u.slice(API.length))) throw new Error('That is not the address of a cloud task. It starts with https://api.anthropic.com/v1/claude_code/routines/ and ends with /fire.');
  return u;
}

/** Starts a new cloud agent. Every call that gets through starts another one, so an unclear failure is never repeated by itself. */
async function begin({ url, token, text }) {
  if (text.length > MAX) return { error: `The job is too long for the cloud (${text.length} characters, ${MAX} fit). Put the long parts into a file in the project and refer to it.` };
  let r;
  try { r = await fetch(url, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(90000), headers: { Authorization: `Bearer ${token}`, 'anthropic-version': '2023-06-01', 'anthropic-beta': 'experimental-cc-routine-2026-04-01', 'Content-Type': 'application/json', 'User-Agent': AGENT }, body: JSON.stringify({ text }) }); }
  catch (e) {
    const code = e.cause?.code || '';
    if (/ENOTFOUND|ECONNREFUSED|EAI_AGAIN|ENETUNREACH/.test(code)) return { error: `The cloud could not be reached: connection error ${code}` };
    return { error: `It is unclear whether the cloud agent started, because no answer came back. Look at https://claude.ai/code before sending the job again, so that it isn't done twice.` };
  }
  const j = await r.json().catch(() => ({}));
  if (r.ok && j.claude_code_session_id) return { session: j.claude_code_session_id, page: j.claude_code_session_url };
  const why = j.error?.message || `error ${r.status}`;
  if (r.status === 429 || r.status === 503) return { later: Math.min(Math.max(Number(r.headers.get('retry-after')) * 1000 || 5 * 60000, 1000), 3600000), error: why };
  if ([400, 401, 403, 404].includes(r.status)) return { setup: true, error: { 401: 'The token is not accepted. Make a new one in the cloud task and paste it here.', 404: 'This cloud task no longer exists.' }[r.status] || why };
  return { error: `The cloud did not start the agent: ${why}` };
}

/** What came in on a branch since `last`: steps, and the report once it is there. */
export async function arrived(dir, branch, last, turn) {
  const r = await G.git(dir, ['log', '--reverse', '-n', '200', '--format=%H%x1f%P%x1f%s%x1f%B%x1e', `${last}..refs/remotes/origin/${branch}`], { check: false });
  const steps = []; let report = null;
  for (const c of r.out.split('\x1e').map((x) => x.trim()).filter(Boolean)) {
    const [, parents, subject, body = ''] = c.split('\x1f');
    const at = body.split(/\r?\n/).findIndex((l) => l.trim() === `Director-Turn: ${turn}`);
    if (at >= 0) report = body.split(/\r?\n/).slice(1, at).join('\n').trim() || subject;
    else if (!parents.includes(' ') && !/Director-Turn: /.test(body)) steps.push(subject);
  }
  return { steps, report };
}

/**
 * One job for a cloud agent, from sending it to the report. `on` is what is remembered about it (and saved by onEvent 'saved'):
 * { turn, last, heard, page }. With attach, the job was sent before a restart and only the waiting goes on.
 * stop() stops waiting. The agent itself can only be asked to stop.
 */
export function cloudTurn({ dir, branch, session, url, token, text, on, attach }, onEvent = () => {}) {
  let stopped = false, wake = () => {};
  const rest = (ms) => new Promise((r) => { const t = setTimeout(r, ms); wake = () => { clearTimeout(t); r(); }; });
  const done = (async () => {
    if (!attach) {
      if (session) {
        const r = await sendToCloud(session, text);
        if (!r.ok) return { ok: false, unsent: true, error: r.error };
      } else {
        const r = await begin({ url, token, text });
        if (!r.session) return { ok: false, unsent: true, ...r };
        session = r.session; on.page = /^https:\/\/claude\.ai\//.test(r.page || '') ? r.page : `https://claude.ai/code/${session}`;
        onEvent({ type: 'session', id: session });
      }
      on.heard = on.sent = Date.now(); on.asked = 0; onEvent({ type: 'saved' });
    }
    for (let bad = 0; !stopped;) {
      await rest(POLL); if (stopped) break;
      const l = await G.git(dir, ['ls-remote', 'origin', `refs/heads/${branch}`], { check: false, timeout: 60000 });
      if (l.code !== 0) { if (++bad === 15) onEvent({ type: 'tool_error', text: `GitHub can't be reached: ${l.err.trim().slice(0, 300)}` }); }
      else {
        bad = 0; const tip = l.out.split(/\s/)[0];
        if (tip && tip !== on.last) {
          const f = await G.fetchBranch(dir, branch); if (stopped) break;
          if (f.ok) {
            const { steps, report } = await arrived(dir, branch, on.last, on.turn);
            on.last = tip; on.heard = Date.now(); on.asked = 0; onEvent({ type: 'saved' });
            for (const s of steps) onEvent({ type: 'tool', label: s });
            if (report != null) return { ok: true, text: report, session };
          }
        }
      }
      // Silence: most often someone who finished and forgot to hand in the report, so ask before giving up.
      const quiet = (Date.now() - on.heard) / MINUTE;
      if (quiet > 240) return { ok: false, session, error: `Nothing arrived from the cloud for four hours. Their page: ${on.page}` };
      if (quiet > [30, 75][on.asked]) {
        on.asked++; onEvent({ type: 'saved' });
        await sendToCloud(session, `Director has not heard from you for a while. If you are still working, commit and push what you have and carry on. If you are finished, hand in your report now.\n\n${handIn(branch, on.turn)}`);
        if (on.asked === 2) onEvent({ type: 'silent' });
      }
    }
    return { ok: false, stopped: true, session };
  })().catch((e) => ({ ok: false, session, error: e.message }));
  return { done, stop: () => { stopped = true; wake(); } };
}

export const handIn = (branch, turn) => `Handing in: commit and push all your work first. Then write your final message to a file outside the project, for example /tmp/report.md. Its first line is just the word Report, then an empty line, then the report, then an empty line, and the very last line is exactly:
Director-Turn: ${turn}
Commit it on its own and push:
git commit --allow-empty -F /tmp/report.md && git push origin HEAD:${branch}
Only this commit tells the studio that you are done. Without it nobody sees your work. Make it once, at the very end.`;

/** Copies the pictures a tester pushed to where the user and the Director can see them. */
export async function takePictures(dir, branch, to) {
  const l = await G.git(dir, ['ls-tree', '-r', '-l', '-z', `refs/remotes/origin/${branch}`, '--', `${PICTURES}/`], { check: false });
  const out = [];
  for (const row of l.out.split('\0').filter(Boolean).slice(0, 20)) {
    const m = /^\d+ blob (\w+)\s+(\d+)\t(.+)$/s.exec(row); if (!m || +m[2] > 2e7 || !/\.(png|jpe?g|webp)$/i.test(m[3])) continue;
    const file = path.join(to, `cloud-${m[1].slice(0, 10)}${path.extname(m[3]).toLowerCase()}`);
    if (fs.existsSync(file)) continue; // seen in an earlier round
    if (await G.saveBlob(dir, m[1], file)) out.push({ file, name: path.basename(m[3], path.extname(m[3])) });
  }
  return out;
}
