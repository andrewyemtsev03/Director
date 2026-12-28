// Pictures come from ChatGPT's own image tool, reached through the ChatGPT CLI and your ChatGPT plan.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { runTurn, codexHome } from './engines.js';
import { dataDir } from './platform.js';

const PIC = /\.(png|webp|jpe?g)$/i;

function pictures(dir, since = 0, depth = 3) {
  const out = [];
  let list = [];
  try { list = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const d of list) {
    const p = path.join(dir, d.name);
    if (d.isDirectory() && depth > 0) out.push(...pictures(p, since, depth - 1));
    else if (d.isFile() && PIC.test(d.name)) { const s = fs.statSync(p); if (s.mtimeMs >= since && s.size > 1000) out.push({ file: p, at: s.mtimeMs }); }
  }
  return out.sort((a, b) => b.at - a.at);
}

const claimed = new Set();

/** Makes one picture. Returns { done: Promise<{ok, file, error, usage}>, stop } */
export function makeImage({ prompt, references = [], out, model, transparent, project = 'x' }) {
  const work = path.join(dataDir(), 'run', `img-${project}-${crypto.randomUUID()}`);
  fs.mkdirSync(work, { recursive: true });
  const started = Date.now() - 1500;
  let reported = null;
  const text = `Use your built-in image generation tool to make exactly ONE picture, then stop.
Do not draw it with code, SVG or a script, do not search the web, and do not ask questions.
${references.length ? `The attached ${references.length > 1 ? 'pictures are references' : 'picture is a reference'}: follow ${references.length > 1 ? 'them' : 'it'} as the description says.\n` : ''}${transparent ? 'The background must be fully transparent.\n' : ''}
Picture:
${prompt}

When the picture is finished, reply with only the word DONE. If you cannot make it, reply with FAILED and the reason.`;
  const turn = runTurn({ engine: 'codex', painting: true, cwd: work, prompt: text, images: references, access: 'guarded', model }, (e) => { if (e.type === 'image' && e.file) reported = e.file; });
  const done = turn.done.then((r) => {
    const root = path.join(codexHome(), 'generated_images');
    const pick = (l) => l.find((x) => !claimed.has(x.file))?.file;
    const file = (reported && fs.existsSync(reported) && reported)
      || (r.session && pick(pictures(path.join(root, r.session))))
      || pick(pictures(work))
      || (r.ok && pick(pictures(root, started).filter((x) => !/[0-9a-f]{8}-[0-9a-f]{4}-/.test(path.relative(root, x.file)))));
    if (!file) return { ok: false, stopped: r.stopped, error: r.error || r.text || 'ChatGPT finished without making a picture.', resetAt: r.resetAt, usage: r.usage };
    claimed.add(file);
    const target = out + path.extname(file).toLowerCase();
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(file, target);
    return { ok: true, file: target, usage: r.usage };
  }).finally(() => fs.rm(work, { recursive: true, force: true, maxRetries: 3 }, () => {}));
  return { done, stop: turn.stop };
}
