// The frozen screen of a preview: draw around what's wrong, say it, and it goes to the Director with what was being played.
const $ = (q) => document.querySelector(q), cv = $('canvas'), form = $('form'), text = $('textarea'), g = cv.getContext('2d');
const post = async (p, b = {}) => { const r = await fetch(`/api/${p}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) }), j = await r.json(); if (!r.ok) throw new Error(j.error || 'That did not work.'); return j; };
const close = () => window.desk.done(), wrong = (t) => { $('.wrong').hidden = !t; $('.wrong').textContent = t || ''; };
const marks = []; let pic, shot, about = null, now = null, sending = false;

// In the picture's own pixels, so what is sent is as sharp as the screen.
const path = (c, m) => {
  c.beginPath();
  if (m.length < 3) { const r = cv.width / 45; c.arc(m[0][0], m[0][1], r, 0, 7); } // a click is a ring
  else { c.moveTo(...m[0]); for (let i = 1; i < m.length - 1; i++) c.quadraticCurveTo(...m[i], (m[i][0] + m[i + 1][0]) / 2, (m[i][1] + m[i + 1][1]) / 2); c.lineTo(...m.at(-1)); }
};
const draw = () => {
  g.drawImage(pic, 0, 0); g.lineCap = g.lineJoin = 'round'; const w = cv.width / innerWidth;
  for (const m of now ? [...marks, now] : marks) { path(g, m); g.strokeStyle = '#ffffffe0'; g.lineWidth = 9 * w; g.stroke(); path(g, m); g.strokeStyle = '#ff1f3a'; g.lineWidth = 5 * w; g.stroke(); }
  $('#undo').hidden = !marks.length;
};
const at = (e) => [e.clientX * cv.width / innerWidth, e.clientY * cv.height / innerHeight];
cv.onpointerdown = (e) => { e.preventDefault(); if (e.button) return; cv.setPointerCapture(e.pointerId); now = [at(e)]; form.classList.add('away'); draw(); };
cv.onpointermove = (e) => { if (!now) return; for (const x of e.getCoalescedEvents?.() || [e]) { const p = at(x), l = now.at(-1); if (Math.hypot(p[0] - l[0], p[1] - l[1]) > 2) now.push(p); } draw(); };
cv.onpointerup = cv.onpointercancel = () => { if (!now) return; marks.push(now); now = null; form.classList.remove('away'); wrong(); draw(); text.focus(); };
const undo = () => { marks.pop(); draw(); text.focus(); };
$('#undo').onclick = undo;
$('#move').onclick = () => { $('#move').textContent = form.classList.toggle('up') ? 'Move down' : 'Move up'; text.focus(); };
addEventListener('keydown', (e) => {
  if (e.key === 'Escape') { e.preventDefault(); close(); }
  else if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && !(e.target instanceof HTMLButtonElement)) { e.preventDefault(); send(); }
  else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && marks.length && !text.value) { e.preventDefault(); undo(); }
});
text.oninput = () => { text.style.height = '46px'; text.style.height = `${text.scrollHeight + 2}px`; wrong(); };
form.onsubmit = (e) => { e.preventDefault(); send(); };

const jpeg = (from, x, y, w, h, most) => { const k = Math.min(1, most / Math.max(w, h)), c = new OffscreenCanvas(Math.round(w * k), Math.round(h * k)); const d = c.getContext('2d'); d.imageSmoothingQuality = 'high'; d.drawImage(from, x, y, w, h, 0, 0, c.width, c.height); return c.convertToBlob({ type: 'image/jpeg', quality: .9 }).then((b) => new Promise((ok) => { const r = new FileReader(); r.onload = () => ok(r.result); r.readAsDataURL(b); })); };
// The marked part again, larger, when it is only a piece of the screen.
function closeUp() {
  const all = marks.flat(); if (!all.length) return null;
  const pad = cv.width / 16, [x0, x1] = [Math.min(...all.map((p) => p[0])) - pad, Math.max(...all.map((p) => p[0])) + pad], [y0, y1] = [Math.min(...all.map((p) => p[1])) - pad, Math.max(...all.map((p) => p[1])) + pad];
  const x = Math.max(0, x0), y = Math.max(0, y0), w = Math.min(cv.width, x1) - x, h = Math.min(cv.height, y1) - y;
  return w * h > cv.width * cv.height * .45 ? null : jpeg(cv, x, y, w, h, 1600);
}
async function send() {
  if (sending || !pic) return;
  if (!marks.length && !text.value.trim()) return wrong('Draw around something or write what is wrong.');
  const pick = about?.played[$('#which select')?.value || 0], project = (!shot.inside && pick?.project) || about?.project?.id;
  if (!project) return wrong('Open your project in Director first.');
  sending = true; $('.send').disabled = true;
  try {
    await post('point', { project, key: shot.inside ? null : pick?.key, inside: shot.inside, text: text.value, picture: await jpeg(cv, 0, 0, cv.width, cv.height, 2560), close: await closeUp() });
    form.hidden = true; $('.sent').hidden = false; setTimeout(close, 650);
  } catch (e) { wrong(e.message); sending = false; $('.send').disabled = false; }
}

shot = await window.desk.shot(); if (!shot) close();
pic = await createImageBitmap(new Blob([shot.picture], { type: 'image/jpeg' })); cv.width = pic.width; cv.height = pic.height; draw();
const what = post('point/about').then((a) => {
  about = a; const l = $('#which'), many = new Set(a.played.map((r) => r.project)).size > 1;
  if (shot.inside) l.textContent = 'In Director'; else if (!a.played.length) l.textContent = '';
  else if (a.played.length === 1) l.append('Previewing ', Object.assign(document.createElement('b'), { textContent: a.played[0].name }));
  else { const s = document.createElement('select'); s.append(...a.played.map((r, i) => new Option(`${r.name}${many ? `, ${r.game}` : ''}`, i))); s.onchange = () => text.focus(); l.append('Previewing ', s); }
}).catch((e) => wrong(e.message));
await Promise.race([what, new Promise((r) => setTimeout(r, 250))]);
window.desk.ready(); text.focus(); requestAnimationFrame(() => text.focus());
