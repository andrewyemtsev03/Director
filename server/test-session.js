import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

function gone(pid) {
  if (!/^[1-9]\d*$/.test(pid)) return false;
  try { process.kill(Number(pid), 0); return false; }
  catch (e) { return e.code === 'ESRCH'; }
}

// Force-stopping a CLI can end the whole process tree before exit handlers run.
function reap(lock) {
  try {
    const record = fs.readFileSync(lock, 'utf8');
    const [, owner, browser] = record.split(':');
    if (gone(owner) && (browser === '0' || gone(browser)) && fs.readFileSync(lock, 'utf8') === record) fs.unlinkSync(lock);
  } catch {}
}

// This directory belongs to one local agent. Only the launcher that owns the
// ChildProcess may terminate it. Never trust a PID supplied by a project.
export function testSession(dir) {
  const turn = fs.mkdtempSync(path.join(dir, 'test-turn-'));
  const lock = path.join(dir, '.browser-active');
  reap(lock);
  const live = path.join(turn, 'live');
  const results = path.join(turn, 'gpu');
  fs.writeFileSync(live, '');
  return {
    env: { DIRECTOR_TEST_TURN: turn },
    interrupt() {
      try {
        const id = fs.readFileSync(lock, 'utf8');
        if (id) fs.writeFileSync(path.join(turn, 'stop'), id);
      } catch {} // No browser open.
    },
    async finish() {
      fs.rmSync(live, { force: true });
      for (let i = 0; i < 60 && fs.existsSync(lock); i++) {
        await delay(100);
        reap(lock);
      }
      if (fs.existsSync(lock)) throw new Error('Could not confirm the test browser closed. Check the agent’s test process before retrying.');
      let evidence = '';
      if (fs.existsSync(results)) evidence = fs.readFileSync(results, 'utf8').trim().slice(-1000);
      for (const name of ['gpu', 'stop']) fs.rmSync(path.join(turn, name), { force: true });
      fs.rmdirSync(turn);
      return evidence;
    }
  };
}
