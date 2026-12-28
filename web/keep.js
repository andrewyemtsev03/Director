// Layout affects the game only. Agent jobs and project files live on the server.
export const COLS = 5, ROWS = 4, THRONE = 2;
export const items = { desk: 'Workstation', archive: 'Archive', orb: 'Astral orb' };

export function initialHall() {
  const cells = Array(COLS * ROWS).fill(null);
  for (const i of [5, 8, 11, 13]) cells[i] = { kind: 'desk', angle: i === 5 ? 1 : 0 };
  cells[6] = { kind: 'archive', angle: 0 };
  cells[THRONE] = { kind: 'director', angle: 0 };
  return cells;
}

export function loadHall(raw) {
  try {
    const data = JSON.parse(raw);
    if (Array.isArray(data?.cells) && typeof data.unlocked === 'boolean' && data.cells.length === COLS * ROWS && data.cells[THRONE]?.kind === 'director'
      && data.cells.every((x, i) => i === THRONE || x === null || Object.hasOwn(items, x.kind) && Number.isInteger(x.angle) && x.angle >= 0 && x.angle < 4 && (!x.pin || typeof x.pin === 'string'))) return data;
  } catch {}
  return { cells: initialHall(), unlocked: false };
}

export function links(cells, i) {
  return [i - COLS, i + COLS, ...(i % COLS ? [i - 1] : []), ...(i % COLS < COLS - 1 ? [i + 1] : [])]
    .filter((k) => cells[k]?.kind === 'desk').length;
}

export function place(hall, at, kind, from = null) {
  const cells = hall.cells.slice();
  if (!Number.isInteger(at) || at < 0 || at >= cells.length || cells[at] || !Object.hasOwn(items, kind)) return hall;
  if (from !== null) {
    if (cells[from]?.kind !== kind) return hall;
    cells[at] = cells[from];
    cells[from] = null;
  } else {
    if (kind === 'orb' && !hall.unlocked) return hall;
    // Adding a desk should not move an agent out of an existing seat.
    const order = 1 + Math.max(...cells.map((c, i) => c?.order ?? i));
    cells[at] = { kind, angle: 0, order };
  }
  const unlocked = hall.unlocked || cells.some((c, i) => c?.kind === 'archive' && links(cells, i) >= 3);
  return { cells, unlocked };
}

// Keep named seats stable. Fill the rest with active agents before idle ones.
export function occupants(cells, agents) {
  const seats = cells.map((c) => c?.kind === 'desk' && agents.find((a) => a.id === c.pin && a.status !== 'dismissed') || null);
  const waiting = agents.filter((a) => a.status !== 'dismissed' && !seats.includes(a));
  const order = ['working', 'preparing', 'delivered', 'failed', 'queued', 'stopped', 'reported', 'merged'];
  // A change of status should not shuffle everyone when there's room.
  const capacity = cells.filter((c, i) => c?.kind === 'desk' && !seats[i]).length;
  if (waiting.length > capacity) waiting.sort((a, b) => order.indexOf(a.status) - order.indexOf(b.status));
  const free = cells.map((c, i) => i).filter((i) => cells[i]?.kind === 'desk' && !seats[i]);
  free.sort((a, b) => (cells[a].order ?? a) - (cells[b].order ?? b));
  free.forEach((i, n) => { seats[i] = waiting[n] || null; });
  return seats;
}

export function assign(cells, at, id, seated) {
  if (cells[at]?.kind !== 'desk') return cells;
  const prev = seated[at]?.id;
  return cells.map((c, i) => {
    if (c?.kind !== 'desk') return c;
    if (i === at) return { ...c, pin: id || null };
    if (id && seated[i]?.id === id) return { ...c, pin: prev || null };
    return c;
  });
}
