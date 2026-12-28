import { html, render, useState, useEffect, useRef, useMemo, useLayoutEffect } from '/vendor/preact-htm.js';
import { marked } from '/vendor/marked.js';
import DOMPurify from '/vendor/purify.js';
import { Hall } from '/hall.js';
import { REWARDS, crewProgress, mission, station } from '/progress.js';

// ---------------------------------------------------------------- talking to the app

const S = { common: null, project: null, tab: 'hall', agent: null, logs: {}, light: null, dialog: null, toast: null, narrow: 'talk', offline: false, drafts: {}, signin: null };
let draw = () => {};
const set = (o) => { Object.assign(S, o); draw(); };

async function api(path, body = {}) {
  const r = await fetch(`/api/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || 'Something went wrong.');
  return j;
}
// Reached over the user's private network, from a phone. There it can talk, answer and look; the rest needs the computer.
const PHONE = location.protocol === 'https:';
const openLink = async (url) => { if (PHONE) window.open(url, '_blank', 'noopener'); else await api('open-link', { url }); };
const P = (path, body = {}) => api(path, { project: S.project.id, ...body });
let toastTimer;
function toast(t) { set({ toast: t }); clearTimeout(toastTimer); toastTimer = setTimeout(() => set({ toast: null }), Math.min(12000, 3000 + t.length * 45)); }
const tryIt = (f) => async (...a) => { try { return await f(...a); } catch (e) { toast(e.message); } };

function listen() {
  const es = new EventSource('/api/events');
  let first = !listen.again;
  es.onopen = async () => { set({ offline: false }); if (!first && S.project) try { set({ project: await P('project/open') }); } catch {} first = false; };
  es.onerror = () => { set({ offline: true }); if (es.readyState === 2) setTimeout(() => { listen.again = true; listen(); }, 3000); }; // refused, not just lost: ask again ourselves
  es.onmessage = (m) => {
    const { type, data, project } = JSON.parse(m.data), p = S.project;
    if (type === 'common') { if (!OWN && S.common?.window?.getting && data.window?.ready) setTimeout(() => window.close(), 6000); return set({ common: data }); }
    if (type === 'signin') return set({ signin: data });
    if (type === 'usage') return set({ usedAt: Date.now() });
    if (!p || project !== p.id) return;
    if (type === 'project') Object.assign(p, data);
    else if (type === 'agent') { const i = p.agents.findIndex((a) => a.id === data.id); if (i < 0) p.agents.push(data); else p.agents[i] = data; }
    else if (type === 'feed') { const i = p.feed.findIndex((f) => f.id === data.id); if (i < 0) { p.feed.push(data); alertUser(data); } else p.feed[i] = data; }
    else if (type === 'live') p.live = data;
    else if (type === 'log') { S.logs[data.agent]?.log.push(data.entry); (p.wire ||= []).push({ agent: data.agent, ...data.entry }); if (p.wire.length > 60) p.wire.shift(); }
    else if (type === 'history') p.historyAt = Date.now();
    draw();
  };
}

function alertUser(f) {
  if (!document.hidden || !['ask', 'problem'].includes(f.kind) || f.status === 'shown' || !('Notification' in window) || Notification.permission !== 'granted') return;
  const n = new Notification(S.project.name, { body: f.title || f.text, icon: '/director.png' });
  n.onclick = () => { window.focus(); n.close(); };
}
const askNotify = () => PHONE ? null : (() => { if ('Notification' in window && Notification.permission === 'default') Notification.requestPermission().catch(() => {}); })();

const openProject = tryIt(async (id) => { set({ project: await api('project/open', { project: id }), agent: null, logs: {}, dialog: null, narrow: 'talk', tab: 'hall' }); try { localStorage.setItem('last', id); } catch {} });

// ---------------------------------------------------------------- small pieces

DOMPurify.addHook('afterSanitizeAttributes', (n) => { if (n.tagName === 'A') n.setAttribute('rel', 'noreferrer'); });
const mdCache = new Map();
function Md({ text }) {
  let h = mdCache.get(text);
  if (h === undefined) { h = DOMPurify.sanitize(marked.parse(String(text || ''), { breaks: true, gfm: true }), { FORBID_TAGS: ['style', 'form', 'input', 'iframe', 'img'] }); if (mdCache.size > 600) mdCache.clear(); mdCache.set(text, h); }
  return html`<div class="md" onClick=${(e) => { const a = e.target.closest('a'); if (a) { e.preventDefault(); openLink(a.href); } }} dangerouslySetInnerHTML=${{ __html: h }}></div>`;
}
const media = (f) => `/media/${S.project.id}/${encodeURIComponent(f)}`;
const colorOf = (id) => { const a = S.project.agents.find((x) => x.id === id); return a ? `var(--p${a.color})` : '#6d6d6d'; };
const engineName = (e) => S.common.labels[e]?.label || e;
const clock = (t) => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
const when = (t) => { const d = new Date(t), n = new Date(); return d.toDateString() === n.toDateString() ? clock(t) : `${d.toLocaleDateString([], { day: 'numeric', month: 'short' })}, ${clock(t)}`; };
const span = (ms) => { const m = Math.floor(ms / 60000); return m < 1 ? `${Math.max(0, Math.floor(ms / 1000))} s` : m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`; };
const Circle = () => html`<svg class="pencil" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true"><path d="M58 4C30 0 3 16 3 49c0 30 21 47 49 47 28 1 46-18 45-48C96 20 76 3 46 5 36 6 28 9 22 14"/></svg>`;
const Cross = () => html`<svg class="pencil" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true"><path d="M10 12C36 38 62 62 91 89M89 10C64 34 36 64 9 91"/></svg>`;

let viewerReady = null;
function Look({ item, big }) {
  const src = item.src || media(item.file);
  const [, up] = useState(0);
  useEffect(() => { if (item.kind === 'model') { viewerReady ||= import('/vendor/model-viewer.js'); viewerReady.then(() => up((n) => n + 1)); } }, [item.kind]);
  if (item.kind === 'video') return html`<video src=${src} controls loop playsinline />`;
  if (item.kind === 'sound') return html`<div style="padding:26px 14px;width:100%"><audio src=${src} controls style="width:100%" /></div>`;
  if (item.kind === 'model') return html`<model-viewer src=${src} camera-controls auto-rotate autoplay shadow-intensity="1" exposure="1" alt=${item.label} />`;
  if (item.kind === 'file') return html`<div style="padding:30px">${item.file}</div>`;
  return html`<img src=${src} alt=${item.label || ''} loading=${big ? 'eager' : 'lazy'} />`;
}

function Marks({ value, onMark }) {
  return html`<div class="marks">
    <button class="yes" aria-pressed=${value === 'yes'} onClick=${() => onMark(value === 'yes' ? null : 'yes')}>Circle it</button>
    <button class="no" aria-pressed=${value === 'no'} onClick=${() => onMark(value === 'no' ? null : 'no')}>Cross out</button>
  </div>`;
}

// "claude-opus-5-6" reads as "Opus 5.6", "gpt-5.5-codex" as "GPT-5.5 Codex".
function modelName(id) {
  if (!id) return '';
  const m = String(id).replace(/\[.*\]$/, '').replace(/-\d{8}$/, '');
  const c = /^claude-([a-z]+)-(\d+(?:-\d+)*)/.exec(m); if (c) return `${up(c[1])} ${c[2].replace(/-/g, '.')}`;
  const old = /^claude-(\d+(?:-\d+)*)-([a-z]+)/.exec(m); if (old) return `${up(old[2])} ${old[1].replace(/-/g, '.')}`;
  const g = /^gpt-([\d.]+)(.*)$/.exec(m); if (g) return `GPT-${g[1]}${g[2].split('-').map((x) => x && ` ${up(x)}`).join('')}`;
  return up(m);
}
const up = (t) => t.charAt(0).toUpperCase() + t.slice(1);

// ---------------------------------------------------------------- cards

function Question({ c }) {
  const d = S.drafts[c.id] ||= { answers: c.questions.map(() => ({ picked: [], text: '' })) };
  const [busy, setBusy] = useState(false);
  const flip = (i, k) => { const a = d.answers[i], q = c.questions[i]; a.picked = a.picked.includes(k) ? a.picked.filter((x) => x !== k) : q.multiple ? [...a.picked, k] : [k]; draw(); };
  const some = d.answers.some((a) => a.picked.length || a.text.trim());
  const send = tryIt(async () => { setBusy(true); try { askNotify(); await P('answer', { id: c.id, answer: d }); delete S.drafts[c.id]; } finally { setBusy(false); } });
  return html`<div class="paper">
    <h3>${c.title}</h3>
    ${c.questions.map((q, i) => html`<div class="q" role=${q.multiple ? 'group' : 'radiogroup'} aria-label=${q.question}>
      <p>${q.question}</p>
      <div class="opts">${q.options.map((o, k) => html`<button class=${`opt ${q.multiple ? 'many' : ''}`} role=${q.multiple ? 'checkbox' : 'radio'} aria-checked=${d.answers[i].picked.includes(k)} onClick=${() => flip(i, k)}><b>${o.label}</b>${o.detail && html`<small>${o.detail}</small>`}</button>`)}</div>
      <input type="text" placeholder=${q.multiple ? 'Anything else' : 'Or in your own words'} value=${d.answers[i].text} onInput=${(e) => { d.answers[i].text = e.target.value; draw(); }} onKeyDown=${(e) => e.key === 'Enter' && some && send()} />
    </div>`)}
    <div class="end"><button class="btn" disabled=${busy} onClick=${() => { d.answers.forEach((a) => { a.picked = []; a.text = ''; }); send(); }}>You decide</button><button class="btn main" disabled=${!some || busy} onClick=${send}>Send answer</button></div>
  </div>`;
}

function Show({ c }) {
  const open = c.status === 'open';
  const d = S.drafts[c.id] ||= { marks: {}, note: '' };
  const marks = open ? d.marks : c.answer?.marks || {};
  const pick = c.ask === 'pick';
  const mark = (i) => (v) => { d.marks[i] = v; draw(); };
  const send = tryIt(async (x = {}) => { askNotify(); await P('answer', { id: c.id, answer: { ...d, ...x } }); delete S.drafts[c.id]; });
  const light = (i) => set({ light: { items: c.items, at: i, marks: pick && open ? d.marks : null } });
  const picked = Object.values(d.marks).filter((x) => x === 'yes').length;
  return html`<div class="paper">
    <h3>${c.title}</h3>
    ${c.message && html`<${Md} text=${c.message} />`}
    <div class=${`sheet ${{ 1: 'one', 2: 'four', 4: 'four' }[c.items.length] || ''}`}>${c.items.map((it, i) => {
      const still = !it.kind || it.kind === 'image' || it.kind === 'screenshot';
      return html`<div class="frame1">
        ${still ? html`<button class=${`shot ${marks[i] || ''}`} aria-label=${`Look at ${it.label} larger`} onClick=${() => light(i)}><${Look} item=${it} />${marks[i] === 'yes' && html`<${Circle} />`}${marks[i] === 'no' && html`<${Cross} />`}</button>`
          : html`<div class=${`shot ${marks[i] || ''}`} style="cursor:auto"><${Look} item=${it} />${marks[i] === 'yes' && html`<${Circle} />`}${marks[i] === 'no' && html`<${Cross} />`}</div>`}
        <div class="cap"><b>${it.label}</b></div>
        ${it.note && html`<p>${it.note}</p>`}
        ${pick && open && html`<${Marks} value=${d.marks[i]} onMark=${mark(i)} />`}
      </div>`; })}</div>
    ${open ? html`<textarea rows="2" placeholder=${pick ? 'What works, what doesn\'t, what to mix' : 'Your notes'} value=${d.note} onInput=${(e) => { d.note = e.target.value; draw(); }}></textarea>
      <div class="end">${pick ? html`<button class="btn main" disabled=${!Object.values(d.marks).some(Boolean) && !d.note.trim()} onClick=${() => send()}>${picked ? `Send ${picked === 1 ? 'my pick' : `my ${picked} picks`}` : 'Send notes'}</button>`
        : html`<button class="btn" disabled=${!d.note.trim()} onClick=${() => send({ approved: false })}>Ask for changes</button><button class="btn main" onClick=${() => send({ approved: true })}>Approve</button>`}</div>`
      : c.answerText && html`<p class="hint">${c.ask === 'approve' ? (c.answer?.approved ? 'You approved this.' : 'You asked for changes.') : 'You sent your picks.'}${c.answer?.note ? ` "${c.answer.note}"` : ''}</p>`}
  </div>`;
}

function ToolRequest({ c }) {
  const cat = S.common.catalog.find((x) => x.id === c.catalog);
  return html`<div class="paper"><h3>${c.title}</h3><p>${c.message}</p>
    ${cat ? html`<p class="hint">${cat.about}</p><${Connect} cat=${cat} card=${c.id} />` : html`<p class="hint">This one isn't in the ready list. Add it under Tools with its command or address.</p>`}
    <div class="end"><button class="btn" onClick=${tryIt(() => P('answer', { id: c.id, answer: { connected: false } }))}>Go on without it</button>${!cat && html`<button class="btn main" onClick=${() => set({ tab: 'tools', narrow: 'side' })}>Open Tools</button>`}</div>
  </div>`;
}

// Something to try. The button starts it; nobody has to type a command.
function PlayCard({ c }) {
  const [busy, setBusy] = useState(false), go = async () => { setBusy(true); try { await play({ card: c.id }); } finally { setBusy(false); } };
  return html`<div class="paper tryit"><div class="line"><h3>${c.title}</h3>${!PHONE && html`<button class="btn main" disabled=${busy} onClick=${go}>${busy ? 'Starting' : 'Preview'}</button>`}</div>
    ${c.message && html`<${Md} text=${c.message} />`}${c.way.command && html`<p class="hint cmd">Starts: ${c.way.command}</p>`}
    <p class="hint">${[c.how && `${c.how.replace(/\.$/, '')}.`, PHONE ? 'Preview this on your computer.' : S.point && `Press ${S.point} in the preview to show the Director what's wrong.`].filter(Boolean).join(' ')}</p></div>`;
}

function Answered({ c }) {
  return html`<div class="paper done"><h3>${c.title}</h3>${c.type === 'question'
    ? c.questions.map((q, i) => { const a = c.answer?.answers?.[i] || {}; return html`<div class="answer">${q.question}<br /><b style="color:var(--text)">${[...(a.picked || []).map((k) => q.options[k]?.label), a.text].filter(Boolean).join(', ') || 'You decide'}</b></div>`; })
    : html`<div class="answer">${c.answerText}</div>`}</div>`;
}

const ACTIONS = {
  open: (f) => html`<button class="btn small" onClick=${() => openLink(f.url)}>Open the page</button>`,
  cloud: () => html`<button class="btn small" onClick=${() => set({ dialog: 'cloud' })}>Fix it</button>`,
  signin: (f) => html`<button class="btn small main" onClick=${tryIt(() => api('engines/signin', { engine: f.engine }))}>Sign in to ${engineName(f.engine)}</button><button class="btn small" onClick=${tryIt(async () => { const e = await api('engines/check'); if (e[f.engine].signedIn === false) toast('Still not signed in. Finish the sign-in in the terminal window first.'); else await P('resume'); })}>I've signed in, continue</button>`,
  resume: () => html`<button class="btn small main" onClick=${tryIt(() => P('resume'))}>Try again</button>`,
  push: () => html`<button class="btn small main" onClick=${tryIt(async () => { await P('project/push'); toast('GitHub has the latest version.'); })}>Try again</button>`,
  switch: (f) => { const other = f.engine === 'claude' ? 'codex' : 'claude'; return S.common.settings.use[other] && S.project.director.engine === f.engine && html`<button class="btn small main" onClick=${tryIt(() => P('director', { engine: other }))}>Let ${engineName(other)} direct until then</button>`; },
};

function Item({ f }) {
  if (f.kind === 'user') return html`<div class="mine">${f.images?.length > 0 && html`<div class="pics">${f.images.map((i, n) => html`<img src=${media(i)} alt="Your picture" onClick=${() => set({ light: { items: f.images.map((x) => ({ file: x, kind: 'image', label: '' })), at: n } })} />`)}</div>`}${f.about && html`<small class="about">${f.about}</small>`}${f.text}</div>`;
  if (f.kind === 'director') return html`<div class="said"><${Md} text=${f.text} /></div>`;
  if (f.kind === 'ask') return f.type === 'play' ? html`<${PlayCard} c=${f} />` : f.type === 'show' ? html`<${Show} c=${f} />` : f.status !== 'open' ? html`<${Answered} c=${f} />` : f.type === 'tool' ? html`<${ToolRequest} c=${f} />` : html`<${Question} c=${f} />`;
  if (f.kind === 'problem') return html`<div class="trouble"><div>${f.text}</div>${f.action && html`<div class="row">${ACTIONS[f.action]?.(f)}</div>`}</div>`;
  if (f.kind === 'news') {
    const a = f.agent && S.project.agents.find((x) => x.id === f.agent);
    const text = f.type === 'update' && a ? `${a.name}: ${f.text}` : f.type === 'merged' ? `Merged into the project · ${f.text}` : f.text;
    return html`<div class=${`news ${f.type || ''}`}><i style=${a ? `background:var(--p${a.color})` : ''}></i>${a ? html`<button onClick=${() => pickAgent(a.id)}>${text}</button>` : f.job ? html`<button onClick=${() => set({ tab: 'art', narrow: 'side' })}>${text}</button>` : text}</div>`;
  }
  return null;
}

// ---------------------------------------------------------------- the conversation

const WHY = { restart: 'The app was closed while people were working. They can go on where they left off.', user: 'Paused. Nobody is working.', auth: 'Paused until you sign in.', error: 'Paused because of an error.' };

function Talk() {
  const p = S.project, box = useRef(), stick = useRef(true), touched = useRef(false);
  useEffect(() => { touched.current = false; stick.current = true; }, [p.id]);
  const last = p.feed.at(-1);
  const settle = () => {
    const b = box.current; if (!b) return;
    // A new card is read from its top; everything else keeps the newest line in view.
    const card = last?.kind === 'ask' && last.status === 'open' && !p.live && b.querySelector('.paper:last-of-type');
    b.scrollTop = card && card.offsetHeight > b.clientHeight - 40 ? card.offsetTop - b.offsetTop - 46 : b.scrollHeight;
  };
  useLayoutEffect(() => { if (stick.current || last?.kind === 'user') settle(); }, [p.id, p.feed.length, p.live, last?.status, S.narrow]);
  const lim = p.director.limitedUntil;
  const open = p.feed.filter((f) => f.kind === 'ask' && f.status === 'open'); const buried = open.filter((f) => f !== last);
  // Only point at a waiting card while it is out of sight.
  const [hidden, setHidden] = useState(false);
  const look = () => { const b = box.current, el = b && buried[0] && b.children[p.feed.indexOf(buried[0])]; if (!el) return setHidden(false); const r = el.getBoundingClientRect(), v = b.getBoundingClientRect(); setHidden(r.bottom < v.top + 60 || r.top > v.bottom - 60); };
  useEffect(look, [p.feed.length, buried.length, p.live]);
  const jump = () => { touched.current = true; stick.current = false; const i = p.feed.indexOf(buried[0]); const el = box.current.children[i]; if (el) box.current.scrollTop = el.offsetTop - box.current.offsetTop - 16; };
  return html`<section class="talk" aria-label="Talk to the Director">
    <div><div class="boss"><span class=${`lamp ${p.paused || lim ? '' : p.director.busy ? 'on' : 'ok'}`}></span><div><b>Director</b><span class="chip" title=${p.director.model || ''}>${engineName(p.director.engine)}${p.director.model ? ` ${modelName(p.director.model)}` : ''}</span></div>
      ${!PHONE && html`<button class="btn small bare" onClick=${() => set({ dialog: 'model' })}>Change model</button>`}</div>
    ${p.paused ? html`<div class="halt"><span>${WHY[p.pausedWhy] || WHY.user}</span><button class="btn main" onClick=${tryIt(() => P('resume'))}>Continue</button></div>` : null}</div>
    <div class="feed" ref=${box} onWheel=${() => { touched.current = true; }} onPointerDown=${() => { touched.current = true; }} onKeyDown=${() => { touched.current = true; }} onScroll=${(e) => { const b = e.target; look(); if (touched.current) stick.current = b.scrollHeight - b.scrollTop - b.clientHeight < 90; }} onLoadCapture=${() => { if (stick.current && !touched.current) settle(); }}>
      ${p.feed.map((f) => html`<${Item} key=${f.id} f=${f} />`)}
      ${p.live && html`<div class="said"><${Md} text=${p.live} /></div>`}
    </div>
    <div>
      <div class="now" aria-live="polite">${p.director.busy ? html`<b></b>${p.director.now || 'Thinking'}` : lim ? `${engineName(p.director.engine)} reached its limit. The Director is back at ${new Date(lim).toDateString() === new Date().toDateString() ? '' : `${new Date(lim).toLocaleDateString([], { weekday: 'short' })} `}${clock(lim)}. Write to try sooner.` : ''}
        ${p.director.busy && p.director.queued > 0 && html`<span>. Your message is next.</span><button class="btn small bare" onClick=${tryIt(() => P('interrupt'))}>Read it now</button>`}</div>
      ${buried.length > 0 && hidden && html`<div class="waiting"><button class="btn small main" onClick=${jump}>${buried.length === 1 ? `Waiting for you: ${buried[0].title}` : `${buried.length} things are waiting for you`}</button></div>`}
      ${PHONE && html`<${Ring} />`}<${Write} />
    </div>
  </section>`;
}

// On the phone: a word when the Director needs you.
const bytes = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
async function ring() {
  const r = await navigator.serviceWorker.ready, key = S.common.phone.key;
  let sub = await r.pushManager.getSubscription();
  if (sub && sub.options.applicationServerKey && btoa(String.fromCharCode(...new Uint8Array(sub.options.applicationServerKey))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '') !== key) { await sub.unsubscribe(); sub = null; }
  sub ||= await r.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: bytes(key) });
  await api('phone/push', { sub: sub.toJSON() });
}
function Ring() {
  const can = 'PushManager' in window && 'Notification' in window && 'serviceWorker' in navigator, app = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  const [state, setState] = useState(() => { try { if (localStorage.getItem('ring') === 'no') return 'no'; } catch {} return can ? Notification.permission : 'none'; });
  useEffect(() => { if (state === 'granted' && S.common?.phone.key) ring().catch((e) => toast(`Notifications: ${e.message}`)); }, [state]);
  const never = () => { try { localStorage.setItem('ring', 'no'); } catch {} setState('no'); };
  if (state === 'granted' || state === 'no' || state === 'denied') return null;
  if (!can && app) return null;
  return html`<div class="ring"><span>${can ? 'Get a notification when the Director needs you.' : 'To get notifications, tap Share, then Add to Home Screen, and open Director from there.'}</span><div class="row">${can && html`<button class="btn small main" onClick=${tryIt(async () => setState(await Notification.requestPermission()))}>Turn on</button>`}<button class="btn small bare" onClick=${never}>${can ? 'Not now' : 'OK'}</button></div></div>`;
}

function Write() {
  const id = S.project.id, d = S.drafts[`w${id}`] ||= { text: '', pics: [] };
  const [drop, setDrop] = useState(false); const area = useRef(), file = useRef();
  useEffect(() => { const a = area.current; if (!a) return; a.style.height = 'auto'; a.style.height = `${Math.min(a.scrollHeight, 260)}px`; }, [d.text]);
  const take = async (files) => { for (const f of files) if (/^image\/(png|jpe?g|webp|gif)$/.test(f.type)) { const data = await new Promise((r) => { const x = new FileReader(); x.onload = () => r(x.result); x.readAsDataURL(f); }); d.pics.push({ name: f.name, data }); } else toast(`${f.name} isn't a picture. For other files, put them in the project folder and tell the Director.`); draw(); };
  const send = tryIt(async () => { if (!d.text.trim() && !d.pics.length) return; const m = { text: d.text, images: d.pics }; S.drafts[`w${id}`] = { text: '', pics: [] }; draw(); try { await P('say', m); } catch (e) { S.drafts[`w${id}`] = { text: m.text, pics: m.images }; draw(); throw e; } });
  return html`<div class="write"><div class=${`box ${drop ? 'drop' : ''}`} onDragOver=${(e) => { e.preventDefault(); setDrop(true); }} onDragLeave=${() => setDrop(false)} onDrop=${(e) => { e.preventDefault(); setDrop(false); take(e.dataTransfer.files); }}>
    ${d.pics.length > 0 && html`<div class="pics">${d.pics.map((x, i) => html`<span><img src=${x.data} alt=${x.name} /><button aria-label="Remove picture" onClick=${() => { d.pics.splice(i, 1); draw(); }}>×</button></span>`)}</div>`}
    <textarea ref=${area} rows="1" aria-label="Message to the Director" placeholder="Tell the Director what you want" value=${d.text} onInput=${(e) => { d.text = e.target.value; draw(); }} onPaste=${(e) => { const f = [...e.clipboardData.files]; if (f.length) { e.preventDefault(); take(f); } }} onKeyDown=${(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); } }}></textarea>
    <div class="under"><button class="btn small bare" onClick=${() => file.current.click()}>Add pictures</button><input ref=${file} type="file" accept="image/png,image/jpeg,image/webp,image/gif" multiple hidden onChange=${(e) => { take(e.target.files); e.target.value = ''; }} />
      <button class="btn small main" disabled=${!d.text.trim() && !d.pics.length} onClick=${send}>Send</button></div>
  </div></div>`;
}

// ---------------------------------------------------------------- crew

const pickAgent = tryIt(async (id) => { set({ tab: 'crew', agent: S.agent === id && S.tab === 'crew' && (S.narrow !== 'talk' || matchMedia('(min-width: 901px)').matches) ? null : id, narrow: 'side' }); if (S.agent && !S.logs[id]) { S.logs[id] = { log: [] }; S.logs[id] = await P('agent/log', { agent: id }); draw(); } });

function Headquarters() {
  const p = S.project;
  const talk = () => {
    set({ narrow: 'talk' });
    requestAnimationFrame(() => document.querySelector('.write textarea')?.focus());
  };
  const brief = (a) => {
    const draft = S.drafts['w' + p.id] ||= { text: '', pics: [] };
    draft.text += (draft.text ? '\n' : '') + (a ? 'Please assign ' + a.name + ' the following task: ' : 'Please recruit an agent for this task: ');
    talk();
  };
  return html`<${Hall} project=${p} offline=${S.offline} inspect=${pickAgent} talk=${talk} brief=${brief}
    plan=${() => set({ tab: 'plan', narrow: 'side' })} crew=${() => set({ tab: 'crew', agent: null, narrow: 'side' })} />`;
}

function Crew() {
  const p = S.project;
  const g = (...st) => p.agents.filter((a) => st.includes(a.status));
  const groups = [['On assignment', g('working', 'preparing')], ['Needs attention', g('failed', 'stopped')], ['For the Director to check', g('delivered')], ['Up next', g('queued')], ['Finished', g('merged', 'reported').reverse()]].filter(([, l]) => l.length);
  const a = p.agents.find((x) => x.id === S.agent);
  return html`<${CrewHeader} p=${p} />
    ${!groups.length && html`<div class="crew-empty"><h2>${p.agents.length ? 'No agents on duty' : 'Your crew starts here'}</h2>
      <p>The Director assigns a crew for your brief. Select an agent to see their live steps, assignment, report and changes.</p></div>`}
    <div class="board">${groups.map(([name, l]) => html`<section key=${name} class=${name === 'Finished' ? 'small' : ''}>
      <h3>${name} <span>${l.length}</span></h3>
      <div class="hand">${l.map((x) => html`<div class="slot" key=${x.id}>
        <${Strip} a=${x} thin=${name === 'Finished'} />
        ${['delivered', 'merged'].includes(x.status) && x.playable && !PHONE && html`<${PlayIt} a=${x} small />`}
      </div>`)}</div>
    </section>`)}</div>
    ${a ? html`<${Agent} a=${a} key=${a.id} />` : groups.length > 0 && html`<${Wire} />`}`;
}

function CrewHeader({ p }) {
  const { xp, level, progress, merges, reports } = crewProgress(p.agents);
  const target = mission(p.plan);
  const waiting = p.feed.some((f) => f.kind === 'ask' && f.status === 'open');
  const status = S.offline ? 'Offline' : p.paused ? 'Paused' : p.director.busy ? p.director.now || 'Thinking'
    : waiting ? 'Waiting for your answer' : p.director.limitedUntil ? 'Waiting for quota' : 'Standing by';
  return html`<div class="crew-hub">
    <div class="control">
      <div class="overview"><strong>Director</strong><small title=${status}>${status}</small></div>
      <details class="rewards">
        <summary aria-label="Crew level and XP rules">
          <span key=${level} class="rank">LV ${level}</span>
          <span class="xp-info"><b>${xp} XP</b><span class="xp-track"><i style=${'width:' + progress / REWARDS.level * 100 + '%'}></i></span></span>
        </summary>
        <div class="rules">
          <b>Crew level ${level}</b>
          <span>${merges} merged changes × ${REWARDS.merge} XP</span>
          <span>${reports} read-only reports × ${REWARDS.report} XP</span>
          <strong>${REWARDS.level - progress} XP to level ${level + 1}</strong>
          <span>${level >= 2 ? 'Crystal gate unlocked' : 'Level 2 unlocks the crystal gate'}</span>
        </div>
      </details>
    </div>
    <button class="mission" onClick=${() => set({ tab: 'plan', narrow: 'side' })}>
      <span class="mission-label">${target?.complete ? 'Complete' : 'Mission'}</span>
      <span class="goal">${target?.title || 'Waiting for the first milestone'}</span>
      ${target?.total > 0 && html`<span class="tally">${target.done}/${target.total} tasks</span>`}<span aria-hidden="true">→</span>
    </button>
  </div>`;
}

const brief = (t) => { t = t.replace(/[*_`#>]+/g, '').replace(/\s+/g, ' ').trim(); return t.length > 200 ? `${t.slice(0, 199)}…` : t; };

// The latest steps of everyone together, until someone is picked.
function Wire() {
  const p = S.project; const l = (p.wire || []).filter((x) => ['tool', 'text'].includes(x.type)).slice(-14).reverse();
  if (!l.length) return html`<p class="hint" style="margin-top:14px">Pick someone to see what they are doing.</p>`;
  return html`<div class="log" style="margin-top:20px">${l.map((x) => { const a = p.agents.find((y) => y.id === x.agent); return a && html`<div class=${`l-${x.type}`} key=${x.ts + x.agent}><time>${clock(x.ts)}</time><span><span class="name" style=${`--c:var(--p${a.color})`}>${a.name}</span> ${brief(x.text)}</span></div>`; })}</div>`;
}

function WorkTime({ startedAt }) {
  const [, beat] = useState(0);
  useEffect(() => { const t = setInterval(() => beat((n) => n + 1), 1000); return () => clearInterval(t); }, []);
  return html`<span>${span(Math.max(0, Date.now() - startedAt))}</span>`;
}

function Strip({ a, thin }) {
  const { mode, label, detail } = station(a, S.project.paused, S.offline);
  return html`<button class=${'station ' + mode + (thin ? ' thin' : '')} style=${'--c:var(--p' + a.color + ')'}
      aria-pressed=${S.agent === a.id} onClick=${() => pickAgent(a.id)}>
    <span class="identity"><strong>${a.name}</strong><em>${a.role}</em></span>
    <span class="state">${label}</span>
    ${!thin && html`<span class="doing" key=${detail} title=${detail}>${detail}</span>
      <span class="foot"><span title=${a.runs || a.model || ''}>${a.where === 'cloud' ? 'Cloud · ' : ''}${modelName(a.runs || a.model) || engineName(a.engine)}</span>
      ${a.status === 'working' && a.startedAt && mode === 'active' ? html`<${WorkTime} startedAt=${a.startedAt} />` : a.spent ? span(a.spent) : ''}</span>`}
  </button>`;
}

function Diff({ text }) {
  if (!text?.trim()) return html`<p class="hint">Nothing has changed yet.</p>`;
  const lines = text.split('\n'); const cutAt = 4000;
  return html`<div class="diff">${lines.slice(0, cutAt).map((l) => { if (/^(index |diff |new file|deleted file|--- |similarity)/.test(l) && !l.startsWith('diff ')) return null; const f = /^diff --git a\/.+ b\/(.+)$/.exec(l); return f ? html`<div class="f">${f[1]}</div>` : /^\+\+\+ /.test(l) ? null : html`<div class=${l[0] === '+' ? 'a' : l[0] === '-' ? 'd' : l.startsWith('@@') ? 'h' : ''}>${l || ' '}</div>`; })}${lines.length > cutAt && html`<div class="h">${lines.length - cutAt} more lines</div>`}</div>`;
}

// What they are to do now, then what comes next, then what they did before.
function Job({ d }) {
  const notes = d.notes || [], said = notes.length > 0 && html`<div class="said-since"><h4>${d.old ? 'Said since then, newest first' : 'Added by the Director'}</h4>${(d.old ? [...notes].reverse() : notes).map((n) => html`<div class="page"><time>${when(n.ts)}</time><${Md} text=${n.text} /></div>`)}</div>`;
  return html`${d.old && said}${d.old && said && html`<h4>First job</h4>`}<div class="page"><${Md} text=${d.brief} /></div>${!d.old && said}
    ${(d.next || []).map((n) => html`<h4>Next job${n.role ? `: ${n.role}` : ''}</h4><div class="page"><${Md} text=${n.brief} /></div>`)}<${Earlier} l=${d.earlier} what="brief" />`;
}
function Earlier({ l, what }) {
  const all = (l || []).filter((j) => j[what]); if (!all.length) return null;
  return html`<h4>${what === 'brief' ? 'Earlier jobs' : 'Earlier reports'}</h4>${[...all].reverse().map((j) => html`<details class="was" key=${j.doneAt || j.brief}><summary>${j.role}${j.doneAt ? html`<time>${when(j.doneAt)}</time>` : what === 'brief' ? html`<time>not finished</time>` : ''}</summary><div class="page"><${Md} text=${j[what]} />${what === 'brief' && (j.notes || []).map((n) => html`<${Md} text=${n.text} />`)}</div></details>`)}`;
}

function PlayIt({ a, small }) {
  const r = S.project.preview[a.id], stop = r?.status === 'running' && r.program !== false; // files alone have nothing to stop
  const go = html`<button class=${`btn small ${small ? 'playit' : 'main'}`} disabled=${r?.status === 'starting'} title=${a.play?.how || ''} onClick=${() => play({ agent: a.id })}>${r?.status === 'starting' ? 'Starting' : small ? 'Preview' : `Preview ${a.name}'s work`}</button>`, end = html`<button class=${`btn small ${small ? 'playit' : ''}`} onClick=${tryIt(() => P('play/stop', { agent: a.id }))}>${small ? 'Stop' : 'Stop preview'}</button>`;
  return small ? stop ? end : go : html`${stop && end}${go}`;
}

function Agent({ a }) {
  const [v, setV] = useState('log'); const [diff, setDiff] = useState(null);
  const data = S.logs[a.id] || { log: [] }, top = useRef();
  useEffect(() => { const r = top.current.getBoundingClientRect(); if (r.top > innerHeight - 260 || r.top < 0) top.current.scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }); }, []);
  useEffect(() => { if (v === 'diff') P('agent/diff', { agent: a.id }).then((r) => setDiff(r.diff)).catch((e) => setDiff(`# ${e.message}`)); }, [v, a.status]);
  const busy = ['working', 'preparing', 'queued'].includes(a.status);
  // A new job or note: fetch it. The steps in between arrive by themselves.
  const key = useRef(a.jobKey); useEffect(() => { if (key.current === a.jobKey) return; key.current = a.jobKey; P('agent/log', { agent: a.id }).then((r) => { S.logs[a.id] = r; draw(); }).catch(() => {}); }, [a.jobKey]);
  return html`<div class="who" ref=${top} style=${`--c:var(--p${a.color})`}>
    <header><h2>${a.name}<small>${a.role}. ${engineName(a.engine)}${a.runs || a.model ? ` ${modelName(a.runs || a.model)}` : ''}${a.tools.length ? `, using ${a.tools.join(', ')}` : ''}${a.where === 'cloud' ? ', in the cloud' : ''}</small></h2>
      <button class="btn small bare" onClick=${() => set({ agent: null })}>Close</button>
      ${a.where === 'cloud' && a.cloud?.page && html`<button class="btn small" onClick=${() => openLink(a.cloud.page)}>Open in Claude</button>`}${a.playable && !PHONE && html`<${PlayIt} a=${a} />`}
      ${busy && html`<button class="btn small" onClick=${tryIt(() => P('agent/stop', { agent: a.id }))}>Stop</button>`}</header>
    <div class="seg">${[['log', 'What happened'], ['report', 'Report'], ['job', 'The job'], ...(a.workspace === 'read_only' ? [] : [['diff', 'Changes']])].map(([k, t]) => html`<button aria-pressed=${v === k} onClick=${() => setV(k)}>${t}</button>`)}</div>
    ${v === 'log' && html`<div class="log">${[...data.log].reverse().slice(0, 250).map((l) => html`<div class=${`l-${l.type}`}><time>${clock(l.ts)}</time>${l.type === 'text' ? html`<${Md} text=${l.text} />` : l.type === 'job' ? html`<span>Got the job</span>` : l.type === 'message' ? html`<${Md} text=${l.text} />` : html`<span title=${l.detail || ''}>${l.text}</span>`}</div>`)}</div>`}
    ${v === 'report' && html`${a.report ? html`${busy && html`<p class="hint">From before the latest notes. A new report comes when the work is done.</p>`}<div class="page"><${Md} text=${a.report} /></div>` : html`<p class="hint">The report comes when the work is done.</p>`}<${Earlier} l=${data.earlier} what="report" />`}
    ${v === 'job' && html`<${Job} d=${data} />`}
    ${v === 'diff' && (diff == null ? html`<p class="hint">Loading</p>` : html`<${Diff} text=${diff} />`)}
  </div>`;
}

// ---------------------------------------------------------------- plan, art, vision, history

function Plan() {
  const l = S.project.plan;
  if (!l.length) return html`<div class="none"><h2>No plan yet</h2><p>Once the Director knows your vision, the milestones appear here. Each milestone has a goal and a list of tasks.</p></div>`;
  return l.map((m) => { const t = m.tasks || [], done = t.length > 0 && t.every((x) => x.status === 'done'); return html`<div class=${`stone ${done ? 'full' : ''}`}><div class="top"><h2>${m.title}</h2><span>${done ? 'Complete' : `${t.filter((x) => x.status === 'done').length} of ${t.length}`}</span></div>${m.goal && html`<p>${m.goal}</p>`}<div class="xp"><i style=${`width:${t.length ? t.filter((x) => x.status === 'done').length / t.length * 100 : 0}%`}></i></div><ul>${t.map((x) => html`<li class=${x.status}><span>${x.title}</span><small>${x.who || ''}</small></li>`)}</ul></div>`; });
}

function Art() {
  const p = S.project; const [only, setOnly] = useState(false);
  const pending = p.jobs.filter((j) => j.items.some((i) => i.status !== 'done')).reverse();
  const groups = useMemo(() => { const m = new Map(); for (const x of [...p.media].reverse()) { if (only && !x.approved) continue; const k = x.title || 'Other'; if (!m.has(k)) m.set(k, []); m.get(k).push(x); } return [...m]; }, [p.media, p.media.length, only, p.feed.length]);
  if (!p.media.length && !pending.length) return html`<div class="none"><h2>No media yet</h2><p>Images, screenshots, videos, sounds and 3D models appear here.</p></div>`;
  return html`<div class="head"><h2>Media</h2><div class="seg"><button aria-pressed=${!only} onClick=${() => setOnly(false)}>Everything</button><button aria-pressed=${only} onClick=${() => setOnly(true)}>Your picks</button></div></div>
    ${!only && pending.map((j) => html`<div class="group"><h3>${j.title}</h3><div class="wall">${j.items.filter((i) => i.status !== 'done').map((i) => html`<div class="tile" style="cursor:auto" title=${i.prompt}><div class=${`blank ${i.status}`}>${i.status === 'failed' ? i.error : i.status === 'working' ? 'Painting' : 'Waiting'}</div><span>${i.label}</span></div>`)}</div></div>`)}
    ${groups.map(([t, l]) => html`<div class="group"><h3>${t}</h3><div class="wall">${l.map((x, i) => html`<button class="tile" onClick=${() => set({ light: { items: l, at: i } })}>${x.kind === 'image' || x.kind === 'screenshot' ? html`<img src=${media(x.file)} alt=${x.label} loading="lazy" />` : html`<div class="blank">${{ model: '3D model', sound: 'Sound', video: 'Video' }[x.kind] || 'File'}</div>`}${x.approved && html`<${Circle} />`}<span>${x.label}</span></button>`)}</div></div>`)}
    ${only && !groups.length && html`<p class="hint">Nothing circled yet.</p>`}`;
}

function Vision() {
  const p = S.project; const [edit, setEdit] = useState(null);
  if (edit !== null) return html`<div class="head"><h2>Edit the vision</h2><div class="row"><button class="btn" onClick=${() => setEdit(null)}>Cancel</button><button class="btn main" onClick=${tryIt(async () => { await P('project/settings', { vision: edit }); setEdit(null); })}>Save vision</button></div></div><textarea class="big" value=${edit} onInput=${(e) => setEdit(e.target.value)}></textarea>`;
  if (!p.vision) return html`<div class="none"><h2>The vision isn't written yet</h2><p>As you talk, the Director writes down your goal, audience, preferences and decisions. Every person on the crew reads it before they start.</p>${!PHONE && html`<button class="btn" onClick=${() => setEdit('# Project vision\n\n')}>Write it yourself</button>`}</div>`;
  return html`<div class="head"><p class="hint">Everyone on the crew reads this before they start.</p>${!PHONE && html`<button class="btn small" onClick=${() => setEdit(p.vision)}>Edit</button>`}</div><div class="page"><${Md} text=${p.vision} /></div>`;
}

function History() {
  const p = S.project; const [l, setL] = useState(null); const [sure, setSure] = useState(null);
  useEffect(() => { P('project/history').then(setL).catch((e) => toast(e.message)); }, [p.id, p.historyAt]);
  if (!l) return html`<p class="hint">Loading</p>`;
  const agent = (c) => { const n = /^Agent: ([^,(\n]+)/m.exec(c.body)?.[1].trim(); return n && p.agents.find((a) => a.name === n); };
  return html`<div class="head"><h2>History</h2>${p.remote && html`<span class="hint">${p.pushed ? (p.pushed.ok ? `On GitHub since ${when(p.pushed.ts)}` : 'GitHub is behind') : ''}</span>`}</div>
    <div class="rows">${l.map((c) => { const a = agent(c); return html`<div><i style=${a ? `background:var(--p${a.color})` : ''}></i><span>${c.subject}${a ? html`<span class="hint"> ${a.name}</span>` : ''}</span><time>${when(c.ts)}</time>${sure === c.sha ? html`<span class="row"><button class="btn small main" onClick=${tryIt(async () => { setSure(null); const r = await P('project/undo', { sha: c.sha }); toast(r.message); })}>Take it out</button><button class="btn small" onClick=${() => setSure(null)}>Keep</button></span>` : !PHONE && html`<button class="btn small bare" onClick=${() => setSure(c.sha)}>Undo</button>`}</div>`; })}</div>`;
}

// ---------------------------------------------------------------- tools

function Connect({ cat, card, onDone }) {
  const [v, setV] = useState({}); const [busy, setBusy] = useState(false); const [err, setErr] = useState(null);
  const go = async (anyway) => { setBusy(true); setErr(null); try { const r = await api('tools/add', { project: S.project?.id, catalog: cat.id, values: v, card, anyway }); if (r.ok) { toast(`${cat.name} is connected. It can do ${r.tool.can.length} things.`); onDone?.(); } else if (anyway) onDone?.(); else setErr(r.error); } catch (e) { setErr(e.message); } finally { setBusy(false); } };
  return html`<div style="display:grid;gap:10px">
    ${cat.before && html`<p class="hint">${cat.before}</p>`}
    ${(cat.fields || []).map((f) => html`<label class="field"><span>${f.label}</span><input type=${f.secret ? 'password' : 'text'} autocomplete="off" value=${v[f.key] || ''} onInput=${(e) => setV({ ...v, [f.key]: e.target.value })} /></label>`)}
    ${err && html`<p class="wrong">${err}</p>`}
    <div class="row"><button class="btn small main" disabled=${busy} onClick=${() => go(false)}>${busy ? 'Checking' : 'Connect'}</button>${err && html`<button class="btn small" onClick=${() => go(true)}>Add it anyway</button>`}${cat.help && html`<button class="btn small bare" onClick=${() => openLink(cat.help)}>${cat.fields?.some((f) => f.secret) ? 'Where do I get this?' : 'Setup guide'}</button>`}</div>
  </div>`;
}

function Tools() {
  const c = S.common; const [here, setHere] = useState([]); const [open, setOpen] = useState(null); const [own, setOwn] = useState(null); const [busy, setBusy] = useState(null); const [err, setErr] = useState({});
  useEffect(() => { api('tools/installed', { project: S.project?.id }).then(setHere).catch(() => {}); }, [c.tools.length]);
  const act = (id, f) => async () => { setBusy(id); setErr({}); try { const r = await f(); if (r?.ok === false) setErr({ [id]: r.error }); else if (r?.tool) toast(`${r.tool.name} is connected. It can do ${r.tool.can.length} things.`); else if (r?.ok) toast('It works.'); return r; } catch (e) { setErr({ [id]: e.message }); } finally { setBusy(null); } };
  const left = c.catalog.filter((x) => !c.tools.some((t) => t.id === x.id)); const groups = [...new Set(left.map((x) => x.group))];
  return html`
    ${c.tools.length > 0 && html`<div class="sect"><h2>Connected</h2><div class="tools">${c.tools.map((t) => html`<div class="tool on"><div class="top"><b>${t.name}</b><button class="switch" role="switch" aria-checked=${t.on !== false} aria-label=${`Let the crew use ${t.name}`} onClick=${() => api('tools/switch', { id: t.id, on: t.on === false })}></button></div>
      <p class="hint">${t.about}</p><span class=${`led ${t.checked && t.signedIn !== false ? 'ok' : 'bad'}`}>${t.signedIn === false ? 'Signed out' : t.checked ? `Works, ${t.can?.length || 0} abilities` : 'Not answering last time'}</span>${err[t.id] && html`<p class="wrong">${err[t.id]}</p>`}
      <div class="row"><button class="btn small" disabled=${busy === t.id} onClick=${act(t.id, () => api('tools/test', { id: t.id }))}>${busy === t.id ? 'Checking' : t.signedIn === false ? 'Sign in' : 'Test'}</button><button class="btn small bare" onClick=${() => api('tools/remove', { id: t.id })}>Remove</button></div></div>`)}</div></div>`}
    ${here.length > 0 && html`<div class="sect"><h2>Already set up on this computer</h2><div class="tools">${here.map((t) => html`<div class="tool"><b>${t.name}</b><p class="hint">From ${t.from}</p>${err[t.name] && html`<p class="wrong">${err[t.name]}</p>`}<div class="row"><button class="btn small" disabled=${busy === t.name} onClick=${act(t.name, () => api('tools/add', { project: S.project?.id, installed: t.name }))}>${busy === t.name ? 'Checking' : 'Use it here'}</button>${err[t.name] && html`<button class="btn small bare" onClick=${act(t.name, () => api('tools/add', { project: S.project?.id, installed: t.name, anyway: true }))}>Add it anyway</button>`}</div></div>`)}</div></div>`}
    ${groups.map((g) => html`<div class="sect"><h2>${g}</h2><div class="tools">${left.filter((x) => x.group === g).map((x) => html`<div class="tool"><b>${x.name}</b><p class="hint">${x.about}${x.spends ? ' Uses your credits there.' : ''}</p>${open === x.id ? html`<${Connect} cat=${x} onDone=${() => setOpen(null)} />` : html`<div class="row"><button class="btn small" onClick=${() => setOpen(x.id)}>Connect</button></div>`}</div>`)}</div></div>`)}
    <div class="sect"><h2>Something else</h2>${own ? html`<div class="tool" style="max-width:560px;gap:12px">
      <label class="field"><span>Name</span><input type="text" value=${own.name} onInput=${(e) => setOwn({ ...own, name: e.target.value })} /></label>
      <label class="field"><span>Command or address</span><input type="text" placeholder="npx -y some-mcp-server, or https://" value=${own.target} onInput=${(e) => setOwn({ ...own, target: e.target.value })} /></label>
      <label class="field"><span>What it is good for</span><input type="text" value=${own.about} onInput=${(e) => setOwn({ ...own, about: e.target.value })} /></label>
      <label class="field"><span>Keys, one per line</span><textarea rows="2" placeholder="API_KEY=..." value=${own.keys} onInput=${(e) => setOwn({ ...own, keys: e.target.value })}></textarea></label>
      ${err.own && html`<p class="wrong">${err.own}</p>`}
      <div class="row"><button class="btn small main" disabled=${busy === 'own'} onClick=${async () => { const r = await act('own', () => api('tools/add', { project: S.project?.id, ...own }))(); if (r?.ok) setOwn(null); }}>${busy === 'own' ? 'Checking' : 'Connect'}</button><button class="btn small" onClick=${() => setOwn(null)}>Cancel</button></div></div>`
    : html`<p class="hint">Any program with an MCP server can join the studio. If it needs a sign-in, your browser opens for it.</p><div class="row"><button class="btn small" onClick=${() => setOwn({ name: '', target: '', about: '', keys: '' })}>Add your own</button></div>`}</div>`;
}

// ---------------------------------------------------------------- settings

const Switch = ({ on, label, onChange }) => html`<button class="switch" role="switch" aria-checked=${on} aria-label=${label} onClick=${() => onChange(!on)}></button>`;
function EngineState({ e }) {
  const x = S.common.engines[e];
  if (!x) return html`<span class="led">Checking</span>`;
  if (!x.installed) return html`<button class="btn small" onClick=${() => openLink(S.common.labels[e].install)}>Install</button>`;
  if (x.signedIn === false) return html`<button class="btn small main" onClick=${tryIt(() => api('engines/signin', { engine: e }))}>Sign in</button>`;
  return html`<span class="led ok">Ready</span>`;
}

// Keeps what you type to itself until you're done. The window redraws all the time while the crew works.
function Text({ value, onSave, ...rest }) {
  const [t, setT] = useState(null);
  const done = () => { if (t !== null && t.trim() !== String(value ?? '')) onSave(t.trim()); setT(null); };
  return html`<input type="text" ...${rest} value=${t ?? value ?? ''} onFocus=${(e) => setT(e.target.value)} onInput=${(e) => setT(e.target.value)} onBlur=${done} onKeyDown=${(e) => e.key === 'Enter' && e.target.blur()} />`;
}

let modelList = null;
function useModels() {
  const [l, setL] = useState(modelList);
  useEffect(() => { api('models').then((x) => { modelList = x; setL(x); }).catch(() => setL({ claude: [], codex: [] })); }, []);
  return l;
}

function ModelPicker() {
  const c = S.common, p = S.project, l = useModels(); const [e, setE] = useState(p?.director.engine || c.settings.directorEngine);
  const close = () => set({ dialog: null }); const now = c.settings.directorModels[e], here = (p?.director.engine || c.settings.directorEngine) === e;
  useEffect(() => { const k = (x) => x.key === 'Escape' && close(); addEventListener('keydown', k); return () => removeEventListener('keydown', k); }, []);
  const pick = tryIt(async (m, name) => { await api('director/model', { engine: e, model: m }); close(); toast(`${engineName(e)} ${name} directs from the next step.`); });
  const row = (id, name, about) => html`<button role="radio" aria-checked=${here && (now || '') === id} onClick=${() => pick(id, name)}><b>${name}</b><small>${about}</small></button>`;
  const other = here && now && l && !l[e].some((m) => m.id === now);
  return html`<div class="over" onClick=${(x) => x.target === x.currentTarget && close()}><div class="win" role="dialog" aria-label="Who directs">
    <div class="line"><h2>Who directs?</h2><button class="btn small" onClick=${close}>Close</button></div>
    <div class="seg">${['claude', 'codex'].map((k) => html`<button aria-pressed=${e === k} onClick=${() => setE(k)}>${engineName(k)}</button>`)}</div>
    ${e !== p?.director.engine && html`<p class="hint">${engineName(e)} takes over with the vision, the plan, the crew and your last messages.</p>`}
    <div class="radio" role="radiogroup">${row('', 'default model', `Whatever your ${engineName(e)} CLI is set to`)}${l ? l[e].map((m) => row(m.id, m.name, m.about)) : html`<p class="hint">Loading the models</p>`}${other && row(now, now, 'Typed in by you')}</div>
    <label class="field"><span>Another model</span><${Text} placeholder="Exact model name, then Enter" value="" onSave=${(v) => v && pick(v, v)} /></label>
  </div></div>`;
}

function ModelSelect({ engine, value, onSave }) {
  const l = useModels()?.[engine] || [];
  return html`<select value=${value} onChange=${(e) => onSave(e.target.value)}><option value="">Default</option>${l.map((m) => html`<option value=${m.id}>${m.name}</option>`)}${value && !l.some((m) => m.id === value) && html`<option value=${value}>${value}</option>`}</select>`;
}

// ---------------------------------------------------------------- usage

const left = (w) => Math.max(0, Math.min(100, 100 - w.used));
const whole = (n) => n > 0 && n < 1 ? '<1' : String(Math.floor(n)); // never shows more than there is
const level = (n) => n < 10 ? 'out' : n < 25 ? 'low' : '';
const fresh = (w) => w.resetsAt && w.resetsAt < Date.now() ? { ...w, used: 0, resetsAt: null } : w;
const windows = (e) => (S.common.plans?.[e]?.windows || []).map(fresh);
const ahead = (t) => { const m = Math.max(1, Math.round((t - Date.now()) / 60000)); return m < 60 ? `in ${m} min` : m < 1440 ? `in ${Math.floor(m / 60)} h ${m % 60} min` : new Date(t).toLocaleString([], { weekday: 'long', hour: '2-digit', minute: '2-digit' }); };
const usd = (n) => n > 0 && n < .01 ? 'under $0.01' : n.toLocaleString('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: n >= 1000 ? 0 : 2, minimumFractionDigits: n >= 1000 ? 0 : 2 });
const many = (n) => n >= 1e9 ? `${(n / 1e9).toFixed(1)}B` : n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e4 ? `${Math.round(n / 1e3)}K` : Math.round(n).toLocaleString('en-US');
const Meter = ({ n, label }) => html`<span class=${`meter ${level(n)}`} role="meter" aria-label=${label} aria-valuemin="0" aria-valuemax="100" aria-valuenow=${Math.round(n)}><i style=${`width:${n}%`}></i></span>`;

// Always in sight: the tightest limit of each plan.
function Fuel() {
  const l = ['claude', 'codex'].map((e) => [e, windows(e).filter((w) => !w.name.includes(','))]).filter(([, w]) => w.length);
  return html`<button class="btn small fuel" title="How much is left, and what the work would cost" onClick=${() => set({ dialog: 'usage' })}>${l.length ? l.map(([e, w]) => { const n = Math.min(...w.map(left)); return html`<span><b>${engineName(e)}</b><${Meter} n=${n} label=${`${engineName(e)}, left`} /><em>${whole(n)}% left</em></span>`; }) : 'Usage'}</button>`;
}

function Tank({ e }) {
  const c = S.common, x = c.engines[e], p = c.plans?.[e], w = windows(e);
  const why = !x?.installed ? 'Not found on this computer.' : x.signedIn === false ? 'Not signed in.' : c.settings.apiKeys ? 'Paid with your API key, so there is no plan limit.' : !p ? 'Asking' : p.missing ? `${engineName(e)} didn't say how much is left.` : '';
  const plan = p?.plan || x?.plan;
  return html`<div class="plan"><h4>${engineName(e)}${plan && html` <small>${up(plan)} plan</small>`}</h4>
    ${w.length ? w.map((v) => { const n = left(v); return html`<div class="gauge"><span>${v.name}</span><strong>${whole(n)}% left</strong><${Meter} n=${n} label=${`${v.name}, left`} /><small>${v.resetsAt ? `Fills up again ${ahead(v.resetsAt)}` : 'Full until you start'}</small></div>`; }) : html`<p class="hint">${why}</p>`}
    ${p?.credits && html`<p class="own">${p.credits.unlimited ? 'Unlimited credits' : p.credits.balance > 0 ? html`<b>${many(p.credits.balance)}</b> bought credits for when the plan runs out` : 'No bought credits'}</p>`}
    ${p?.at && Date.now() - p.at > 9e5 && html`<p class="hint">As of ${when(p.at)}</p>`}</div>`;
}

function Usage() {
  const p = S.project; const [days, setDays] = useState(1), [all, setAll] = useState(!p), [v, setV] = useState(null), [busy, setBusy] = useState(false);
  const close = () => set({ dialog: null }); const ask = (o) => api('usage', { days, game: all ? undefined : p.id, ...o });
  useEffect(() => { const k = (e) => e.key === 'Escape' && close(); addEventListener('keydown', k); return () => removeEventListener('keydown', k); }, []);
  useEffect(() => { let on = true; ask().then((r) => on && setV(r)).catch((e) => toast(e.message)); return () => { on = false; }; }, [days, all, S.usedAt]);
  const again = tryIt(async () => { setBusy(true); try { setV(await ask({ fresh: true })); } finally { setBusy(false); } });
  useEffect(() => { again(); }, []);
  const tokens = v ? v.models.reduce((n, m) => n + m.read + m.written, 0) : 0;
  return html`<div class="over" onClick=${(e) => e.target === e.currentTarget && close()}><div class="win usage" role="dialog" aria-label="Usage">
    <div class="line"><h2>Usage</h2><div class="row"><button class="btn small" disabled=${busy} onClick=${again}>${busy ? 'Checking' : 'Check again'}</button><button class="btn small" onClick=${close}>Close</button></div></div>
    <section><h3>Left on your plans</h3><div class="plans"><${Tank} e="claude" /><${Tank} e="codex" /></div></section>
    <section><div class="line"><h3>What the work would cost</h3></div>
      <div class="line filters"><div class="seg">${[[1, 'Today'], [7, '7 days'], [30, '30 days'], [0, 'All time']].map(([n, t]) => html`<button aria-pressed=${days === n} onClick=${() => setDays(n)}>${t}</button>`)}</div>
        ${p && html`<div class="seg">${[[false, p.name], [true, 'All projects']].map(([k, t]) => html`<button aria-pressed=${all === k} onClick=${() => setAll(k)}>${t}</button>`)}</div>`}</div>
      ${!v ? html`<p class="hint">Counting</p>` : !v.models.length ? html`<p class="hint">Nobody has worked in this time.</p>` : html`
        <div class="bill"><div class="total"><strong>${usd(v.usd)}</strong><span>at API prices, for ${many(tokens)} tokens</span></div>
          <div><b>${usd(v.claude.usd)}</b><span>Claude</span></div>
          <div><b>${usd(v.codex.usd)}</b><span>ChatGPT, or ${many(v.codex.credits)} credits</span></div></div>
        <table><thead><tr><th>Model</th><th>Read</th><th>From cache</th><th>Written</th><th>Credits</th><th>API price</th></tr></thead><tbody>${v.models.map((m) => html`<tr key=${m.engine + m.model}><td title=${m.model}>${modelName(m.model)}</td><td>${many(m.read)}</td><td>${m.read ? `${Math.floor(100 * m.cached / m.read)}%` : ''}</td><td>${many(m.written)}</td><td>${m.credits == null ? '' : m.unknown ? 'unknown' : many(m.credits)}</td><td>${m.unknown ? 'unknown' : usd(m.usd)}</td></tr>`)}</tbody></table>
        ${v.unknown.length > 0 && html`<p class="wrong">There is no known price for ${v.unknown.map(modelName).join(', ')}, so the total is too low.</p>`}`}
      <p class="hint">You don't pay this. ${S.common.settings.apiKeys ? 'It is an estimate of your API bill.' : 'Your plans cover it.'} It counts the tokens of the Director and the crew at the list prices of ${new Date(v?.prices || Date.now()).toLocaleDateString([], { day: 'numeric', month: 'long', year: 'numeric' })}. The painting of pictures itself isn't included, because ChatGPT doesn't report it. Claude has no separate credit price: its extra usage costs the API price in dollars.</p></section>
  </div></div>`;
}

// Setting up agents in the cloud, once per project. The cloud task itself can only be made on Claude's website.
function Cloud() {
  const p = S.project, c = p.cloud; const [url, setUrl] = useState(''), [token, setToken] = useState(''), [err, setErr] = useState(null), [copied, setCopied] = useState(false);
  const close = () => set({ dialog: 'settings' });
  useEffect(() => { const k = (e) => e.key === 'Escape' && close(); addEventListener('keydown', k); return () => removeEventListener('keydown', k); }, []);
  const copy = tryIt(async () => { const { text } = await P('project/cloud/text'); await navigator.clipboard.writeText(text); setCopied(true); });
  const go = async () => { setErr(null); try { await P('project/cloud/save', { url: url.trim(), token: token.trim() }); setToken(''); } catch (e) { setErr(e.message); } };
  const repo = (p.remote || '').replace(/^.*github\.com[:/]/i, '').replace(/\.git$/, '');
  return html`<div class="over" onClick=${(e) => e.target === e.currentTarget && close()}><div class="win" role="dialog" aria-label="Agents in the cloud">
    <div class="line"><h2>Agents in the cloud</h2><button class="btn small" onClick=${close}>Back</button></div>
    <p>Claude agents work on Anthropic's computers instead of yours. They use your Claude plan as before; the computers cost nothing extra. Unfinished work goes to GitHub on branches that start with crew/.</p>
    ${!c.github ? html`<p class="wrong">The cloud gets your project from GitHub. Put it on GitHub first, under Settings.</p>` : html`
    <ol class="steps">
      <li><b>Make a cloud task</b><span>Open the page, make a new task in the cloud (not on this computer), and pick the repository <b>${repo}</b>. If it isn't in the list, connect GitHub there first.</span><button class="btn small" onClick=${() => openLink('https://claude.ai/code/routines')}>Open the page</button></li>
      <li><b>Paste these instructions into it</b><span>They tell Claude that jobs from Director come from you. Under Advanced settings, remove the connectors; the crew doesn't need them. The model you pick there is the one the crew uses.</span><button class="btn small" onClick=${copy}>${copied ? 'Copied' : 'Copy the instructions'}</button></li>
      <li><b>Add the trigger called API, and create it</b><span>Claude then shows an address and a token. The token is shown only once.</span></li>
      <li><b>Paste both here</b><label class="field"><span>Address</span><input type="text" spellcheck="false" placeholder=${c.set ? 'Saved' : 'https://api.anthropic.com/v1/claude_code/routines/trig_.../fire'} value=${url} onInput=${(e) => setUrl(e.target.value)} /></label>
        <label class="field"><span>Token</span><input type="password" autocomplete="off" placeholder=${c.set ? 'Saved' : 'sk-ant-...'} value=${token} onInput=${(e) => setToken(e.target.value)} /></label></li>
    </ol>
    <div class="line"><button class="btn main" disabled=${!!c.testing || (!c.set && !(url.trim() && token.trim()))} onClick=${go}>${c.testing ? 'Testing' : 'Save and test'}</button><div class="hint" role="status">${c.testing ? `${c.testing}. This takes a few minutes; you can close this window.` : 'The test starts one tiny job, which uses a little of your Claude plan.'}</div></div>
    ${err && html`<p class="wrong">${err}</p>`}
    ${!c.testing && c.problem && html`<p class="wrong">${c.problem}</p>${c.page && html`<button class="btn small" onClick=${() => openLink(c.page)}>Open its page</button>`}`}
    ${!c.testing && !c.problem && c.on && html`<p class="good">It works. New Claude agents go to the cloud by themselves.</p>`}`}
  </div></div>`;
}

// A picture the phone's camera understands.
function Code({ text }) {
  const [svg, setSvg] = useState('');
  useEffect(() => { let on = true; import('/vendor/qrcode.js').then(({ default: qr }) => { const q = qr(0, 'M'); q.addData(text); q.make(); const n = q.getModuleCount(); let d = ''; for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (q.isDark(y, x)) d += `M${x + 4} ${y + 4}h1v1h-1z`; if (on) setSvg(`<svg viewBox="0 0 ${n + 8} ${n + 8}" shape-rendering="crispEdges" role="img" aria-label="Code for your phone"><path fill="#fff" d="M0 0h${n + 8}v${n + 8}H0z"/><path d="${d}"/></svg>`); }); return () => { on = false; }; }, [text]);
  return html`<div class="code" dangerouslySetInnerHTML=${{ __html: svg }}></div>`;
}

function PhoneSetup() {
  const f = S.common.phone, [code, setCode] = useState(null), [busy, setBusy] = useState(false); const close = () => set({ dialog: null });
  useEffect(() => { const k = (e) => e.key === 'Escape' && close(); addEventListener('keydown', k); if (!f.on) api('phone/check').catch(() => {}); return () => removeEventListener('keydown', k); }, []);
  const n = f.devices.length;
  // A code works once and for ten minutes, so a fresh one follows by itself.
  useEffect(() => { if (f.step !== 'on') return setCode(null); let t; const next = () => api('phone/pair').then((c) => { setCode(c); t = setTimeout(next, Math.max(5000, c.until - Date.now() - 20000)); }).catch((e) => toast(e.message)); next(); return () => clearTimeout(t); }, [f.step, n]);
  const again = async () => { setBusy(true); try { await api('phone/check'); } finally { setBusy(false); } };
  const download = html`<button class="btn small" onClick=${() => openLink('https://tailscale.com/download')}>Get Tailscale</button>`;
  return html`<div class="over" onClick=${(e) => e.target === e.currentTarget && close()}><div class="win" role="dialog" aria-label="On your phone">
    <div class="line"><h2>On your phone</h2><button class="btn small" onClick=${close}>Close</button></div>
    ${f.step === 'on' ? html`
      <div class="pair"><div>${code ? html`<${Code} text=${code.url} />` : html`<div class="code"></div>`}</div><ol class="steps">
        <li><b>Get Tailscale on the phone</b><span>From the App Store or Google Play. Sign in with the same account as on this computer, and switch it on.</span></li>
        <li><b>Scan this code with the camera</b><span>Open the link and press Connect. The code works once.</span></li>
        <li><b>Put it on the home screen</b><span>In the browser's share or menu button: Add to Home Screen. Then open it from there and turn on notifications.</span></li></ol></div>
      ${n > 0 && html`<section><h3>Connected</h3>${f.devices.map((d) => html`<div class="line"><div><b>${d.name}</b><div class="hint">${d.notify ? 'Gets notifications' : 'No notifications yet'}. Last here ${when(d.seen)}</div></div><div class="row">${d.notify && html`<button class="btn small" onClick=${tryIt(async () => { await api('phone/test', { id: d.id }); toast('Sent. Look at your phone.'); })}>Send a test</button>`}<button class="btn small bare" onClick=${tryIt(() => api('phone/forget', { id: d.id }))}>Disconnect</button></div></div>`)}</section>`}
      <p class="hint">${f.awake ? 'This computer stays awake while this is on; the screen can turn off. ' : ''}Leave it switched on with Tailscale running. Director keeps going when you close its window.</p>
      <div class="line"><button class="btn small" onClick=${tryIt(() => api('phone/off'))}>Turn it off</button></div>`
    : html`<p>Talk to the Director, answer its questions and see pictures from anywhere, while the crew works here. Your phone reaches this computer through Tailscale, a free private network between your own devices. Nothing is put on the public internet.</p>
      ${f.step === 'install' ? html`<ol class="steps"><li><b>Get Tailscale on this computer</b><span>Install it and sign in, for example with Google.</span>${download}</li><li><b>Come back here</b><button class="btn small main" disabled=${busy} onClick=${again}>${busy ? 'Looking' : 'I\'ve installed it'}</button></li></ol>`
      : f.step === 'signin' ? html`<p><b>Tailscale is here, but not connected.</b> Open it from the taskbar corner and sign in.</p><div class="row"><button class="btn small main" disabled=${busy} onClick=${again}>${busy ? 'Looking' : 'I\'m signed in'}</button></div>`
      : f.step === 'starting' ? html`<p role="status"><b>${f.enable ? 'Tailscale opened a page in your browser. Say yes there, and this goes on by itself.' : 'Connecting'}</b></p>${f.enable && html`<div class="row"><button class="btn small" onClick=${() => openLink(f.enable)}>Open the page again</button></div>`}`
      : html`<p class="hint">The computer stays awake while this is on.</p><div class="row"><button class="btn main" onClick=${tryIt(() => api('phone/on'))}>${f.on ? 'Try again' : 'Turn it on'}</button></div>`}
      ${f.error && html`<p class="wrong">${f.error}</p>`}`}
  </div></div>`;
}

function Settings() {
  const c = S.common, s = c.settings, p = S.project;
  const [url, setUrl] = useState(''); const [busy, setBusy] = useState(false); const [gh, setGh] = useState(null);
  const save = tryIt((o) => api('settings', o)); const close = () => set({ dialog: null });
  useEffect(() => { const k = (e) => e.key === 'Escape' && close(); addEventListener('keydown', k); return () => removeEventListener('keydown', k); }, []);
  const git = async (b) => { setBusy(true); setGh(null); try { await P('project/github', b); toast('Your project is on GitHub.'); } catch (e) { setGh(e.message); } finally { setBusy(false); } };
  return html`<div class="over" onClick=${(e) => e.target === e.currentTarget && close()}><div class="win" role="dialog" aria-label="Settings">
    <div class="line"><h2>Settings</h2><button class="btn small" onClick=${close}>Close</button></div>
    <section><h3>Who directs</h3><div class="line"><div><b>${engineName(s.directorEngine)}</b><div class="hint">${s.directorModels[s.directorEngine] ? modelName(s.directorModels[s.directorEngine]) : `Default model${p?.director.model ? `, now ${modelName(p.director.model)}` : ''}`}</div></div><button class="btn small" onClick=${() => set({ dialog: 'model' })}>Change</button></div>
      <div class="two">      <label class="field"><span>How hard it thinks</span><select value=${s.directorEffort} onChange=${(e) => save({ directorEffort: e.target.value })}>${[['', 'Default'], ['low', 'Low'], ['medium', 'Medium'], ['high', 'High'], ['xhigh', 'Very high'], ['max', 'Maximum']].map(([v, t]) => html`<option value=${v}>${t}</option>`)}</select></label></div></section>
    ${c.phone && html`<section><h3>On your phone</h3><div class="line"><div><b>${c.phone.on ? c.phone.step === 'on' ? 'On' : 'Connecting' : 'Off'}</b><div class="hint">${c.phone.on ? c.phone.devices.length ? `Connected: ${c.phone.devices.map((d) => d.name).join(', ')}` : 'No phone is connected yet.' : 'Answer the Director and watch the crew when you\'re away from the computer.'}</div></div><button class="btn small" onClick=${() => set({ dialog: 'phone' })}>${c.phone.on ? 'Open' : 'Set it up'}</button></div></section>`}
    <section><h3>The crew</h3>
      ${['claude', 'codex'].map((e) => html`<div class="line"><div><b>${c.labels[e].label}</b><div class="hint">${c.engines[e]?.installed ? `Version ${c.engines[e].version}${c.engines[e].plan ? `, ${c.engines[e].plan} plan` : ''}` : 'Not found on this computer'}${e === 'codex' ? '. Also paints the pictures.' : ''}</div></div><div class="row"><${EngineState} e=${e} /><${Switch} on=${s.use[e]} label=${`Use ${c.labels[e].label} for the crew`} onChange=${(v) => save({ use: { [e]: v } })} /></div></div>`)}
      <div class="two"><label class="field"><span>Claude model</span><${ModelSelect} engine="claude" value=${s.models.claude} onSave=${(v) => save({ models: { claude: v } })} /></label><label class="field"><span>ChatGPT model</span><${ModelSelect} engine="codex" value=${s.models.codex} onSave=${(v) => save({ models: { codex: v } })} /></label></div>
      <div class="line"><div><b>Most people at once</b><div class="hint">The Director decides how many to hire. This is the ceiling. More people use up your plans faster.</div></div><${Text} type="number" min="1" max="24" style="width:80px" value=${s.maxAgents} onSave=${(v) => save({ maxAgents: v })} /></div>
      <div class="line"><div><b>Test in the background</b><div class="hint">Agents run browser checks out of sight with sound muted. This applies when they start their next job.</div></div><${Switch} on=${s.hiddenTests !== false} label="Test in the background" onChange=${(v) => save({ hiddenTests: v })} /></div></section>
    ${p && html`<section><h3>Agents in the cloud</h3>
      <div class="line"><div><b>${p.cloud.testing ? 'Testing the connection' : p.cloud.problem && p.cloud.set ? 'Not working' : p.cloud.ready ? 'On for this project' : p.cloud.set ? 'Off for this project' : 'Not set up for this project'}</b><div class="hint">${p.cloud.testing || (p.cloud.set && p.cloud.problem) || "Claude agents work on Anthropic's computers, so yours stays fast. Previews, merging, pictures and ChatGPT agents stay here."}</div></div><div class="row" style="flex:0 0 auto;width:max-content;flex-wrap:nowrap"><button class="btn small" onClick=${() => set({ dialog: 'cloud' })}>${p.cloud.set ? 'Change' : 'Set up'}</button>${p.cloud.set && !p.cloud.problem && !p.cloud.testing && html`<${Switch} on=${p.cloud.on} label="Agents in the cloud" onChange=${tryIt((v) => P('project/cloud/switch', { on: v }))} />`}</div></div>
      ${p.cloud.set && html`<div class="line"><div><b>Most people in the cloud at once</b><div class="hint">On top of those on this computer. More people use up your Claude plan faster.</div></div><${Text} type="number" min="1" max="24" style="width:80px" value=${s.maxCloud} onSave=${(v) => save({ maxCloud: v })} /></div><div class="line"><button class="btn small bare" onClick=${tryIt(() => P('project/cloud/remove'))}>Forget the address and token</button></div>`}</section>`}
    <section><h3>What the crew may do on this computer</h3><div class="radio" role="radiogroup">
      <button role="radio" aria-checked=${s.access !== 'full'} onClick=${() => save({ access: 'guarded' })}><b>Screened</b><small>Each agent works in its own folder, and the CLIs block commands that look risky. Best for almost everything.</small></button>
      <button role="radio" aria-checked=${s.access === 'full'} onClick=${() => save({ access: 'full' })}><b>Full access</b><small>No checks. Agents can run any command and change any file on this computer. Only choose this if screening blocks real work.</small></button></div></section>
    ${p && html`<section><h3>${p.name}</h3>
      ${[['run', 'Starts the preview', 'npm run dev'], ['url', 'Opens at', 'http://localhost:5173'], ['setup', 'Prepares a fresh copy', 'npm install'], ['check', 'Checks the project', 'npm run build']].map(([k, t, ph]) => html`<label class="field"><span>${t}</span><${Text} placeholder=${`For example ${ph}`} value=${p.commands[k]} onSave=${tryIt((v) => P('project/settings', { commands: { [k]: v } }))} /></label>`)}
      <p class="hint">The Director fills these in when needed. Leave unused commands blank.</p>
      ${p.remote ? html`<div class="line"><div><b>Send every change to GitHub</b><div class="hint" style="overflow-wrap:anywhere">${p.remote}, branch ${p.branch}</div></div><${Switch} on=${p.autoPush} label="Send every change to GitHub" onChange=${tryIt((v) => P('project/settings', { autoPush: v }))} /></div>`
        : html`<div class="line"><div><b>GitHub</b><div class="hint">This project is only on this computer.</div></div>${c.helpers?.gh && html`<button class="btn small" disabled=${busy} onClick=${() => git({})}>${busy ? 'Uploading' : 'Create a private repository'}</button>`}</div>
          <div class="row" style="flex-wrap:nowrap"><input type="text" placeholder="Or paste the address of an empty repository" value=${url} onInput=${(e) => setUrl(e.target.value)} /><button class="btn small" disabled=${!url.trim() || busy} onClick=${() => git({ url })}>Use it</button></div>`}
      ${gh && html`<p class="wrong">${gh}</p>`}
      <div class="line"><button class="btn small" onClick=${() => set({ dialog: 'usage' })}>See what it used</button><button class="btn small bare" onClick=${tryIt(() => P('project/folder'))}>Open the folder</button></div></section>`}
    <section><h3>Billing</h3><div class="line"><div><b>Pay with API keys instead of your plans</b><div class="hint">Off: Claude and ChatGPT use the subscriptions their CLIs are signed in to, and API keys on this computer are ignored.</div></div><${Switch} on=${s.apiKeys} label="Pay with API keys" onChange=${(v) => save({ apiKeys: v })} /></div></section>
    <section><h3>If a CLI isn't found</h3><div class="two"><label class="field"><span>Path to Claude</span><${Text} placeholder="Found by itself" value=${s.paths.claude} onSave=${(v) => save({ paths: { claude: v } })} /></label><label class="field"><span>Path to ChatGPT (codex)</span><${Text} placeholder="Found by itself" value=${s.paths.codex} onSave=${(v) => save({ paths: { codex: v } })} /></label></div></section>
    ${window.desk?.key && s.pointKey !== undefined && html`<section><h3>Point at problems</h3><div class="line"><div><b>Screenshot shortcut</b><div class="hint">It stops the picture. Draw around what's wrong, write a few words, and the Director gets it and knows what you were previewing.</div></div><select style="width:auto" aria-label="Screenshot shortcut" value=${s.pointKey} onChange=${(e) => save({ pointKey: e.target.value })}>${['F6', 'F7', 'F8', 'F9', 'F10'].map((k) => html`<option value=${k}>${k}</option>`)}<option value="">Off</option></select></div>${S.taken && html`<p class="wrong">Another program already uses ${s.pointKey}. Choose a different key.</p>`}</section>`}
    ${!OWN && c.window && html`<div class="line"><div><b>Director's own window</b><div class="hint">${c.window.error ? `That didn't work: ${c.window.error}` : c.window.ready ? 'Ready. Director opens in it from now on.' : 'Without the browser bar on top, and with a key to point at problems in a preview. Downloads about 160 MB once and needs 350 MB of space.'}</div></div><button class="btn small" disabled=${c.window.getting || c.window.ready} onClick=${tryIt(() => api('window/get'))}>${c.window.getting ? 'Downloading' : c.window.error ? 'Try again' : 'Get it'}</button></div>`}
    <div class="line"><button class="btn small" onClick=${quit}>Quit Director</button>${c.platform === 'win32' && html`<button class="btn small" onClick=${tryIt(async () => { await api('shortcut'); toast('Director is on your desktop.'); })}>Put it on the desktop</button>`}<button class="btn small" onClick=${tryIt(async () => { await api('engines/check'); toast('Checked.'); })}>Check the CLIs again</button></div>
  </div></div>`;
}
const short = (n) => n > 999999 ? `${(n / 1e6).toFixed(1)} million` : n > 999 ? `${Math.round(n / 1000)} thousand` : String(n || 0);

// ---------------------------------------------------------------- first screen

const MODES = [['new', 'New project'], ['open', 'Open folder'], ['clone', 'From GitHub']];
function Start() {
  const c = S.common; const last = (() => { try { return localStorage.getItem('folder') || ''; } catch { return ''; } })();
  const [m, setM] = useState('new'); const [f, setF] = useState({ idea: '', name: '', folder: last, url: '' }); const [busy, setBusy] = useState(false); const [err, setErr] = useState(null);
  const up = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const browse = tryIt(async () => { const r = await api('pick-folder', { title: m === 'open' ? 'Choose the project folder' : 'Choose where to keep the project' }); if (r.folder) setF({ ...f, folder: r.folder }); });
  const go = async () => { setBusy(true); setErr(null); askNotify(); try { const p = await api('project/add', { mode: m, folder: f.folder, name: m === 'new' ? f.name : '', url: m === 'clone' ? f.url : '', idea: m === 'clone' ? '' : f.idea }); if (m !== 'open') try { localStorage.setItem('folder', f.folder); } catch {} set({ project: p, dialog: null, agent: null, logs: {}, tab: 'hall', narrow: 'talk' }); try { localStorage.setItem('last', p.id); } catch {} } catch (e) { setErr(e.message); } finally { setBusy(false); } };
  const ready = ['claude', 'codex'].some((e) => c.engines[e]?.installed && c.engines[e].signedIn !== false && c.settings.use[e]);
  if (PHONE) return html`<main class="start"><div><h1>Your projects</h1>${c.projects.map((x) => html`<button class="btn main" disabled=${x.missing} onClick=${() => openProject(x.id)}>${x.name}</button>`)}${!c.projects.length && html`<p class="sub">Start one on the computer first.</p>`}</div></main>`;
  return html`<main class="start launch"><div>
    <div class="launch-bar">
      <div class="wordmark"><span aria-hidden="true">✦</span> Director</div>
      <div class="clis">${['claude', 'codex'].map((e) => html`<div class="cli"><b>${c.labels[e].label}</b><${EngineState} e=${e} /></div>`)}</div>
    </div>
    <div class="welcome">
      <h1>Enter the Keep</h1>
      <p class="sub">Brief your Director and manage a crew of AI agents from your own 3D headquarters.</p>
    </div>
    ${Object.values(c.engines).some((e) => !e.installed || e.signedIn === false) && html`<div class="row"><button class="btn small" onClick=${tryIt(() => api('engines/check'))}>Check again</button><span class="hint">You can start with either assistant. ChatGPT also generates images.</span></div>`}
    <div class="seg modes" role="group" aria-label="Project source">${MODES.map(([k, t]) => html`<button aria-pressed=${m === k} onClick=${() => { setM(k); setErr(null); }}>${t}</button>`)}</div>
    ${m !== 'clone' && html`<label class="field"><span>${m === 'new' ? 'Project brief' : 'What do you want to do next?'}</span><textarea placeholder=${m === 'new' ? 'A report, a website, a campaign, a game… What do you want to make, and who is it for?' : 'Optional. The Director looks through the project first.'} value=${f.idea} onInput=${up('idea')}></textarea></label>`}
    <div class=${m === 'new' ? 'location-pair' : 'source-fields'}>
    ${m === 'new' && html`<label class="field"><span>Project name</span><input type="text" placeholder="Untitled project" value=${f.name} onInput=${up('name')} /></label>`}
    ${m === 'clone' && html`<label class="field"><span>GitHub address</span><input type="text" placeholder="https://github.com/you/your-project" value=${f.url} onInput=${up('url')} /></label>`}
    <div class="field"><span>${m === 'open' ? 'Project folder' : 'Keep it in'}</span><div class="folder"><input type="text" aria-label="Folder" placeholder=${c.platform === 'win32' ? 'C:\\Projects' : '/home/you/projects'} value=${f.folder} onInput=${up('folder')} /><button class="btn" onClick=${browse}>Browse</button></div>
      ${m === 'open' && html`<span class="hint">If it has no version history yet, Director starts one with git, so every change can be undone.</span>`}</div>
    </div>
    ${err && html`<p class="wrong">${err}</p>`}
    <div class="row"><button class="btn main start-action" disabled=${busy || !ready || !f.folder.trim() || (m === 'new' && !f.name.trim()) || (m === 'clone' && !f.url.trim())} onClick=${go}>${busy ? (m === 'clone' ? 'Downloading' : 'Opening') : 'Call the Director'}</button>${S.project && html`<button class="btn" onClick=${() => set({ dialog: null })}>Back to ${S.project.name}</button>`}</div>
    ${c.projects.length > 0 && html`<div><h3 style="margin-bottom:6px">Your projects</h3><div class="recent">${c.projects.map((p) => html`<div><button class="go" disabled=${p.missing} onClick=${() => openProject(p.id)}><b>${p.name}</b><small>${p.missing ? 'The folder is gone' : p.path}</small></button><button class="btn small bare" title="Takes it off this list. The files stay." onClick=${tryIt(async () => { await api('project/remove', { project: p.id }); if (S.project?.id === p.id) set({ project: null }); })}>Remove</button></div>`)}</div></div>`}
  </div><aside class="practice"><${Hall} /></aside></main>`;
}

// ---------------------------------------------------------------- frame

const play = tryIt(async (what = {}) => { toast('Opening preview'); const r = await P('play', what); if (r.url) await openLink(r.url); const tip = S.point ? `Press ${S.point} in the preview to show the Director what's wrong.` : ''; if (r.url) tip ? toast(tip) : set({ toast: null }); else toast(`${r.status === 'stopped' ? 'The preview process finished.' : 'The preview is starting in its own window.'} ${tip}`); });

const quit = tryIt(async () => { await api('quit'); document.body.innerHTML = '<div class="start"><p>Director is closed. The crew goes on where it was next time.</p></div>'; setTimeout(() => window.close(), 1500); });

function Bar() {
  const p = S.project, c = S.common; const [open, setOpen] = useState(false);
  useEffect(() => { if (!open) return; const k = () => setOpen(false); addEventListener('click', k); return () => removeEventListener('click', k); }, [open]);
  const run = p.preview.main?.status === 'running' && p.preview.main.program !== false;
  return html`<header class="bar">
    <div class="pick"><button aria-expanded=${open} onClick=${(e) => { e.stopPropagation(); setOpen(!open); }}>${p.name}<svg width="12" height="8" viewBox="0 0 12 8" aria-hidden="true"><path d="M1 1l5 5 5-5" fill="none" stroke="currentColor" stroke-width="2"/></svg></button>
      ${open && html`<div class="menu">${c.projects.map((x) => html`<button onClick=${() => openProject(x.id)}><span>${x.name}</span><small>${x.waiting ? 'Needs you' : x.working ? `${x.working} working` : ''}</small></button>`)}<hr />${PHONE ? html`<button onClick=${() => set({ tab: 'vision', narrow: 'side' })}>Vision</button><button onClick=${() => set({ tab: 'history', narrow: 'side' })}>History</button><button onClick=${() => set({ dialog: 'usage' })}>What's left of your plans</button>` : html`<button onClick=${() => set({ dialog: 'start' })}>Start or open another project</button>${c.phone && html`<button onClick=${() => set({ dialog: 'phone' })}>Use it on your phone</button>`}<button onClick=${quit}>Quit Director</button>`}</div>`}</div>
    <span class="where">${p.remote ? (p.pushed && !p.pushed.ok ? 'GitHub is behind' : p.autoPush ? 'Every change goes to GitHub' : 'GitHub sending is off') : 'Only on this computer'}</span>
    ${!PHONE && html`<div class="seg only-narrow">${[['talk', 'Talk'], ['side', 'Studio']].map(([k, t]) => html`<button aria-pressed=${S.narrow === k} onClick=${() => set({ narrow: k })}>${t}</button>`)}</div>
    <${Fuel} />
    ${run ? html`<button class="btn small" onClick=${tryIt(() => P('play/stop'))}>Stop preview</button>` : null}
    <button class="btn small" onClick=${tryIt(() => P('project/folder'))}>Project folder</button>
    ${(p.commands.run || p.commands.url || p.commands.folder) && html`<button class="btn small main" onClick=${() => play()}>Preview</button>`}`}
    ${p.paused ? html`<button class="btn small main" onClick=${tryIt(() => P('resume'))}>Continue</button>` : html`<button class="btn small" onClick=${tryIt(() => P('pause'))}>Pause everyone</button>`}
    ${!PHONE && html`<button class="btn small" onClick=${() => set({ dialog: 'settings' })}>Settings</button>`}
  </header>`;
}

function Light() {
  const l = S.light, it = l.items[l.at], n = l.items.length;
  const go = (d) => set({ light: { ...l, at: (l.at + d + n) % n } });
  useEffect(() => { const k = (e) => { if (e.key === 'Escape') set({ light: null }); if (n > 1 && e.key === 'ArrowRight') go(1); if (n > 1 && e.key === 'ArrowLeft') go(-1); }; addEventListener('keydown', k); return () => removeEventListener('keydown', k); });
  return html`<div class="light" role="dialog" aria-label=${it.label || 'Picture'}>
    <div class="see" onClick=${(e) => e.target === e.currentTarget && set({ light: null })}><${Look} item=${it} big key=${it.file} /></div>
    ${n > 1 && html`<button class="go" style="left:10px" aria-label="Previous" onClick=${() => go(-1)}>‹</button><button class="go" style="right:10px" aria-label="Next" onClick=${() => go(1)}>›</button>`}
    <div class="foot">${it.label && html`<p><b>${it.label}</b>${it.note ? ` ${it.note}` : ''}</p>`}${l.marks && html`<${Marks} value=${l.marks[l.at]} onMark=${(v) => { l.marks[l.at] = v; draw(); }} />`}<button class="btn small" onClick=${() => set({ light: null })}>Close</button></div>
  </div>`;
}

// In its own window the page is the whole window, so its frame follows the window's corners.
const OWN = /Electron/.test(navigator.userAgent);
if (OWN) { const fit = () => document.documentElement.classList.toggle('full', outerWidth >= screen.availWidth && outerHeight >= screen.availHeight); document.documentElement.classList.add('own'); addEventListener('resize', fit); fit(); }

const TABS = [['hall', 'Keep', Headquarters], ['crew', 'Crew', Crew], ['plan', 'Plan', Plan], ['art', 'Media', Art], ['vision', 'Vision', Vision], ['history', 'History', History], ['tools', 'Tools', Tools]];
function App() {
  const [, tick] = useState(0); draw = () => tick((n) => n + 1);
  const p = S.project;
  useEffect(() => { const w = p?.feed.filter((f) => f.kind === 'ask' && f.status === 'open').length || 0; document.title = `${w ? `(${w}) ` : ''}${p ? `${p.name}, Director` : 'Director'}`; });
  // The key for pointing at things in a preview. Only Director's own window can listen for it.
  const key = S.common?.settings.pointKey;
  useEffect(() => { if (window.desk?.key && key !== undefined) window.desk.key(key).then((ok) => set({ point: ok ? key : '', taken: !ok })); }, [key]);
  if (!S.common) return html`<div class="start"><p class="hint">${S.offline ? 'Director isn\'t running. Start it again to go on.' : 'Opening'}</p></div>`;
  const live = p && !p.paused && !S.offline && (p.director.busy || p.agents.some((a) => a.status === 'working'));
  document.body.classList.toggle('live', !!live);
  const Pane = TABS.find((t) => t[0] === S.tab)[2];
  return html`${!p || S.dialog === 'start' ? html`<div class="grab"></div><${Start} />` : html`<div class="frame"><${Bar} />
      <main class=${`room see-${S.narrow} ${S.tab === 'hall' ? 'in-keep' : ''}`}><${Talk} />
        <section class="side"><nav class="tabs" role="tablist">${TABS.map(([k, t]) => html`<button role="tab" aria-selected=${S.tab === k} onClick=${() => set({ tab: k })}>${t}</button>`)}</nav><div class="pane" role="tabpanel"><${Pane} key=${p.id + S.tab} /></div></section></main></div>`}
    ${PHONE && p && html`<nav class="thumb" aria-label="Where to">${[['talk', 'Talk'], ['hall', 'Keep'], ['crew', 'Crew'], ['plan', 'Plan'], ['art', 'Media']].map(([k, t]) => { const here = k === 'talk' ? S.narrow === 'talk' : S.narrow === 'side' && S.tab === k; const n = k === 'crew' ? p.agents.filter((a) => a.status === 'working').length : 0; return html`<button aria-current=${here} onClick=${() => set(k === 'talk' ? { narrow: 'talk' } : { narrow: 'side', tab: k })}>${t}${n > 0 && html`<i>${n}</i>`}</button>`; })}</nav>`}
    ${S.dialog === 'settings' && html`<${Settings} />`}${S.dialog === 'cloud' && p && html`<${Cloud} />`}${S.dialog === 'model' && html`<${ModelPicker} />`}${S.dialog === 'phone' && html`<${PhoneSetup} />`}${S.dialog === 'usage' && html`<${Usage} />`}${S.light && html`<${Light} />`}
    ${S.offline && html`<div class="toast">${PHONE ? 'Your computer can\'t be reached. Check that Tailscale is on here and that the computer is running.' : 'Director isn\'t running. Start it again to go on.'}</div>`}${S.signin && !S.offline && html`<div class="toast signin" role="status"><span>Finish signing in to ${S.signin.name} in your browser.</span><button class="btn small" onClick=${() => openLink(S.signin.url)}>Open the page again</button><button class="btn small bare" onClick=${() => api('tools/cancel', { id: S.signin.id })}>Cancel</button></div>`}${S.toast && !S.signin && !S.offline && html`<div class="toast" role="status">${S.toast}</div>`}`;
}

if (PHONE) {
  document.documentElement.classList.add('phone');
  navigator.serviceWorker?.register('/sw.js').catch(() => {}); navigator.serviceWorker?.addEventListener('message', (e) => { if (e.data.project) { if (e.data.project !== S.project?.id) openProject(e.data.project); else set({ narrow: 'talk', dialog: null }); } });
  document.addEventListener('visibilitychange', () => { if (!document.hidden && S.project) P('project/open').then((p) => set({ project: p, offline: false })).catch(() => {}); });
} else {
  // Lets the phone stay quiet while you're sitting right here.
  let last = 0; const here = () => { if (Date.now() - last > 45000) { last = Date.now(); api('here').catch(() => {}); } };
  for (const k of ['pointermove', 'pointerdown', 'keydown', 'wheel']) addEventListener(k, here, { passive: true });
}
render(html`<${App} />`, document.getElementById('app'));
listen();
api('state').then((c) => { S.common = c; let id; try { id = localStorage.getItem('last'); } catch {} const asked = new URLSearchParams(location.search).get('game'); if (asked) { id = asked; history.replaceState(null, '', '/'); } if (PHONE && !id && c.projects.length === 1) id = c.projects[0].id; if (id && c.projects.some((x) => x.id === id && !x.missing)) openProject(id); else draw(); }).catch(() => {});
