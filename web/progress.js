// Count persisted outcomes, never activity events or time spent. A dismissed
// agent's contributions still count, even after old log entries roll off.
export const REWARDS = { merge: 25, report: 10, level: 100 };

export function crewProgress(agents) {
  const merges = agents.reduce((n, a) => n + (a.merges || 0), 0);
  const reports = agents.reduce((n, a) => n + (a.reports || 0), 0);
  const xp = merges * REWARDS.merge + reports * REWARDS.report;
  return { merges, reports, xp, level: 1 + Math.floor(xp / REWARDS.level), progress: xp % REWARDS.level };
}

export function mission(plan) {
  if (!plan.length) return null;
  const tasks = plan.flatMap((m) => m.tasks || []);
  const done = tasks.filter((t) => t.status === 'done').length;
  const next = plan.find((m) => m.tasks?.some((t) => t.status === 'doing'))
    || plan.find((m) => !m.tasks?.length || m.tasks.some((t) => t.status !== 'done'));
  return { title: next?.title || 'All milestones complete', done, total: tasks.length, complete: !next };
}

const labels = {
  preparing: 'Preparing', working: 'Working', queued: 'Queued', delivered: 'Awaiting review',
  failed: 'Failed', stopped: 'Stopped', merged: 'Merged', reported: 'Reported', dismissed: 'Dismissed'
};

export function station(a, paused, offline) {
  const busy = a.status === 'working' || a.status === 'preparing';
  const held = (busy || a.status === 'queued') && (offline || paused);
  const label = held ? (offline ? 'Offline' : 'Paused') : labels[a.status];
  const mode = held ? 'idle' : busy ? 'active' : a.status === 'delivered' ? 'review'
    : ['failed', 'stopped'].includes(a.status) ? 'blocked'
    : ['reported', 'merged'].includes(a.status) ? 'done' : 'idle';
  const n = a.changes?.files?.length;
  const detail = {
    working: a.now || 'Thinking', preparing: a.now || 'Getting ready',
    queued: a.waitingFor || 'Waiting to start',
    delivered: n ? n + (n === 1 ? ' file changed' : ' files changed') : 'Report ready',
    failed: a.error?.split('\n')[0] || 'Check the activity log', stopped: 'Work stopped'
  }[a.status];
  return { mode, label, detail };
}
