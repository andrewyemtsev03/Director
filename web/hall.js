import { html, useState, useRef, useEffect, useLayoutEffect } from '/vendor/preact-htm.js';
import { loadHall, THRONE, items, occupants, assign, place, links } from './keep.js';
import { station, mission, crewProgress } from './progress.js';

const sample = ['Alba', 'Rune', 'Nyx', 'Ash'].map((name, i) => ({
  name, color: i, id: name, status: 'working', role: 'Preview'
}));
function read(key) { try { return loadHall(localStorage.getItem(key)); } catch { return loadHall(); } }

export function Hall({ project, offline, inspect, brief, talk, plan, crew }) {
  const demo = !project;
  const key = 'director.hall.' + (project?.id || 'preview');
  const [hall, setHall] = useState(() => read(key));
  const [selected, select] = useState(null), [building, build] = useState(null);
  const [error, fail] = useState(false), [ready, loaded] = useState(false);
  const [wide, expand] = useState(false), [notice, tip] = useState('');
  const canvas = useRef(), scene = useRef(), choose = useRef(), tags = useRef([]);
  const agents = demo ? sample : project.agents.filter((a) => a.status !== 'dismissed');
  const seats = occupants(hall.cells, agents);
  const deskCount = hall.cells.filter((c) => c?.kind === 'desk').length;
  const extra = agents.length - seats.filter(Boolean).length;
  const director = { id: 'chief', name: 'Director', color: 1, status: demo || project.director.busy ? 'working' : 'idle', now: project?.director.now };
  const board = hall.cells.map((c, i) => {
    if (!c) return null;
    const who = i === THRONE ? director : seats[i];
    const state = who && station(who, project?.paused, offline);
    return { ...c, who, mode: state?.mode, label: state?.label || 'Standing by', detail: state?.detail };
  });
  const current = board[selected];
  const person = current?.who;
  const target = !demo && mission(project.plan);
  const level = crewProgress(project?.agents || agents);
  function save(next) {
    setHall(next);
    try { localStorage.setItem(key, JSON.stringify(next)); } catch { tip('This layout is only saved until you close the view.'); }
  }
  function cancel() { build(null); select(null); tip(''); }
  function start(kind, from = null) {
    tip(''); select(from); build({ kind, from });
    if (!error) canvas.current?.focus({ preventScroll: true });
  }
  choose.current = (i) => {
    if (i < 0) return cancel();
    if (building) {
      const next = place(hall, i, building.kind, building.from);
      if (next !== hall && building.from !== null && person) {
        next.cells[i] = { ...next.cells[i], pin: person.id };
      }
      if (next === hall) return tip('Choose a free highlighted tile.');
      cancel();
      if (next.unlocked && !hall.unlocked) tip('Archive linked. Astral orb unlocked!');
      save(next);
    } else if (board[i]) { tip(''); select(i === selected ? null : i); }
    else if (!demo || wide) start('desk');
  };
  useEffect(() => {
    let gone = false;
    const el = canvas.current;
    const lost = () => { scene.current?.dispose(); scene.current = null; fail(true); };
    el.addEventListener('webglcontextlost', lost);
    import('./keep-scene.js').then(({ createKeep }) => {
      if (gone) return;
      scene.current = createKeep(el, (i) => choose.current(i), (i, x, y) => {
        const tag = tags.current[i];
        if (tag) tag.style.transform = 'translate(' + x + 'px,' + y + 'px) translate(-50%,-100%)';
      });
      loaded(true);
    }).catch((e) => { if (!gone) { console.error(e); fail(true); } });
    return () => { gone = true; el.removeEventListener('webglcontextlost', lost); scene.current?.dispose(); };
  }, []);
  useLayoutEffect(() => { if (ready && scene.current) { scene.current.sync(board, selected, building, level.level); scene.current.project(); } });
  useEffect(() => {
    const escape = (e) => {
      if (e.key !== 'Escape') return;
      if (building || current || notice) cancel(); else expand(false);
    };
    document.addEventListener('keydown', escape);
    return () => document.removeEventListener('keydown', escape);
  }, [building, selected, notice]);
  function update(c) {
    const cells = hall.cells.slice(); cells[selected] = c;
    save({ ...hall, cells });
    if (!c) cancel();
  }
  const name = (i) => board[i]?.who?.name || items[board[i]?.kind] || 'Empty';
  const quest = hall.unlocked ? 'Astral orb unlocked' : 'Surround one archive with 3 desks to unlock the orb.';
  const hint = building ? 'Choose a highlighted tile for the ' + items[building.kind].toLowerCase() + '.' : quest;
  const controls = !demo || wide;
  const guide = 'Drag to pan · Scroll to zoom';
  const goal = hall.cells.reduce((max, c, i) => c?.kind === 'archive' ? Math.max(max, links(hall.cells, i)) : max, 0);
  return html`<section class=${'keep' + (wide ? ' expanded' : '') + (demo ? ' exhibition' : '')} aria-label="Headquarters">
    <div class="world" title=${guide}>
      <canvas ref=${canvas} hidden=${error} tabIndex=${controls ? 0 : -1} aria-label="3D headquarters. Drag to pan, scroll to zoom, or use the arrow keys and Enter to choose a tile."></canvas>
      ${!ready && !error && html`<span class="loading-keep">Opening the keep…</span>`}
      <div class=${error ? 'fallback-grid' : 'nameplates'}>${board.map((c,i) => {
        const visible = error || (controls && !building && (c?.who || c?.kind === 'desk'));
        return html`<button key=${i} ref=${(el) => { tags.current[i] = el; }} hidden=${!visible}
          class=${c?.mode || ''} title=${c?.detail || c?.who?.role || name(i)}
          aria-label=${name(i) + ' · tile ' + (i + 1)} onClick=${() => choose.current(i)}>
          <b>${name(i)}</b>${c?.who && html`<small>${c.label}</small>`}
        </button>`;
      })}</div>
    </div>
    ${controls && html`<div class="hall-status">
      <div><b>${demo ? 'Practice hall' : 'The Keep'}</b><span>${demo ? 'Simulated crew' : 'Level ' + level.level + ' · ' + level.xp + ' XP'}</span></div>
      ${target && html`<button class="hall-mission" onClick=${plan} title="View plan">${target.title}${target.total ? ' · ' + target.done + '/' + target.total : ''}</button>`}
      <button class="hall-action" onClick=${() => { if (demo) { expand(false); cancel(); } else crew(); }}>${demo ? 'Back to setup' : (agents.length - extra) + '/' + deskCount + ' seated' + (extra ? ' · ' + extra + ' unseated' : ' · Crew')}</button>
    </div>
    ${!error && html`<div class="camera-tools">
      <button title="Zoom in" aria-label="Zoom in" onClick=${() => scene.current?.magnify(1.25)}>+</button>
      <button title="Zoom out" aria-label="Zoom out" onClick=${() => scene.current?.magnify(.8)}>−</button>
      <button title="Center view" aria-label="Center view" onClick=${() => scene.current?.magnify(0)}>◎</button>
      ${!demo && html`<button title="Toggle full view" aria-label="Toggle full view" onClick=${() => expand(!wide)}>${wide ? '↙' : '⛶'}</button>`}
    </div>`}
    <div class="hall-dock">
      ${error && html`<small>WebGL unavailable. Using the floor plan.</small>`}
      ${building ? html`<div class="hall-line"><strong>${notice || hint}</strong><button onClick=${cancel}>Cancel</button></div>`
        : current ? html`<div class="hall-line">
          <div class="hall-title"><strong>${name(selected)}${person?.role ? ' · ' + person.role : ''}</strong><small>${person ? current.detail || current.label : current.kind === 'archive' ? links(hall.cells, selected) + ' of 3 adjacent desks' : current.kind === 'orb' ? 'Archive reward' : 'Automatic seating'}</small></div>
          ${current.kind === 'desk' && html`<select aria-label="Assign seat" value=${current.pin || ''} onChange=${(e) => save({ ...hall, cells: assign(hall.cells, selected, e.target.value, seats) })}>
            <option value="">Auto seat</option>${agents.map((a) => html`<option value=${a.id}>${a.name}</option>`)}
          </select>`}
          ${!demo && !person && current.kind === 'desk' && html`<button onClick=${() => { expand(false); brief(null); }}>Recruit</button>`}
          ${!demo && person && (selected === THRONE ? html`<button onClick=${() => { expand(false); talk(); }}>Talk</button>` : html`<button onClick=${() => inspect(person.id)}>Inspect</button><button onClick=${() => { expand(false); brief(person); }}>Give task</button>`)}
          ${selected !== THRONE && html`<button onClick=${() => start(current.kind, selected)}>Move</button>
            ${current.kind !== 'orb' && html`<button onClick=${() => update({ ...hall.cells[selected], angle: (current.angle+1)%4 })}>Rotate</button>`}
            <button title="Store furniture without interrupting any agent" onClick=${() => update(null)}>Store</button>`}
          <button aria-label="Close selection" onClick=${cancel}>×</button>
        </div>` : html`<div class="hall-line">
          <div class="hall-title"><strong>${notice || (hall.unlocked ? 'Archive linked' : 'Archive · ' + goal + '/3')}</strong><small>${hall.unlocked ? guide : quest}</small></div>
          ${Object.entries(items).map(([kind, title]) => html`<button disabled=${kind === 'orb' && !hall.unlocked} title=${kind === 'orb' ? quest : 'Place ' + title} onClick=${() => start(kind)}>${title}</button>`)}
        </div>`}
    </div>`}
    ${demo && !wide && html`<button class="visit" onClick=${() => { cancel(); expand(true); }}>Explore practice hall <span>→</span></button>`}
  </section>`;
}
