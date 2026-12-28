// What is left on the two plans, and what the work so far would have cost at API prices.
// Plans: asked from the CLIs themselves. Work: counted from the records both CLIs keep of every request.
import fs from 'node:fs';
import path from 'node:path';
import { start, killTree, home, dataDir, isWin } from './platform.js';
import { codexHome, askPlan } from './engines.js';
import { readJson, writeJson } from './store.js';
import { cost, stepOf, CHECKED } from './prices.js';

const claudeHome = () => process.env.CLAUDE_CONFIG_DIR || path.join(home, '.claude');
const norm = (p) => { const n = path.resolve(String(p).replace(/^\\\\\?\\/, '')); return isWin ? n.toLowerCase() : n; };
const inside = (p, dir) => p === dir || p.startsWith(dir + path.sep);
const day = (t) => { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const LOOSE = '-'; // Director's own work that no longer belongs to a game in the list

export class Usage {
  constructor(hub) {
    this.hub = hub; this.file = path.join(dataDir(), 'usage.json');
    const s = readJson(this.file, {}); this.files = s.files || {}; this.days = s.days || {};
    this.plans = {}; this.asked = {};
  }

  // ---- what is left
  async plan(engine, wait = 180000) {
    const e = this.hub.engines[engine];
    if (!e?.installed || e.signedIn === false || this.hub.settings.apiKeys) { delete this.plans[engine]; return; }
    if (Date.now() - (this.asked[engine] || 0) < wait) return;
    this.asked[engine] = Date.now();
    try { const p = await askPlan(engine); this.plans[engine] = p.windows.length || p.credits ? { ...p, at: Date.now() } : { ...this.plans[engine], missing: !this.plans[engine] }; }
    catch { this.plans[engine] = { ...this.plans[engine], missing: !this.plans[engine] }; }
    this.hub.tellAll();
  }
  refresh(wait) { return Promise.all([this.plan('claude', wait), this.plan('codex', wait), this.count()]); }

  // ---- what was used
  count() { return this.counting ||= this.scan().catch((e) => console.error('usage', e)).finally(() => { this.counting = null; }); }
  async scan() {
    const games = this.hub.store.projects.map((p) => [p.id, norm(p.path), norm(p.path) + '.crew']), own = norm(path.join(dataDir(), 'run'));
    // Someone's own chats in the same folder don't count, only turns the app started.
    const whose = (cwd) => {
      const c = norm(cwd), g = games.find(([, a, b]) => inside(c, a) || inside(c, b)); if (g) return g[0];
      if (!inside(c, own)) return null; const m = /^img-(.+?)-[0-9a-f]{8}-/.exec(path.basename(c)); return m ? m[1] : LOOSE;
    };
    let changed = false;
    for (const [engine, dir] of [['claude', path.join(claudeHome(), 'projects')], ['codex', path.join(codexHome(), 'sessions')]]) {
      let list = []; try { list = await fs.promises.readdir(dir, { recursive: true }); } catch { continue; }
      for (const name of list) {
        if (!name.endsWith('.jsonl')) continue;
        const file = path.join(dir, name), k = `${engine}/${name}`; let st; try { st = await fs.promises.stat(file); } catch { continue; }
        const f = this.files[k]; if (f && (f.skip || st.size <= f.at)) continue;
        if (!f) {
          const about = await head(file, engine); if (!about) continue;
          const game = about.ours ? whose(about.cwd) : null;
          this.files[k] = game ? { game, at: 0 } : { skip: 1 }; changed = true; if (!game) continue;
        }
        await this.read(engine, file, this.files[k]); changed = true;
      }
    }
    if (changed) { writeJson(this.file, { files: this.files, days: this.days }); this.hub.broadcast({ type: 'usage' }); }
  }

  async read(engine, file, f) {
    let rest = Buffer.alloc(0), at = f.at;
    for await (const c of fs.createReadStream(file, { start: f.at })) {
      let b = rest.length ? Buffer.concat([rest, c]) : c, n;
      while ((n = b.indexOf(10)) >= 0) { this.line(engine, b.subarray(0, n), f); at += n + 1; b = b.subarray(n + 1); }
      rest = b;
    }
    f.at = at;
  }

  line(engine, buf, f) {
    if (!buf.includes(engine === 'claude' ? '"usage"' : '"to') && !buf.includes('"turn_context"')) return;
    let j; try { j = JSON.parse(buf.toString('utf8')); } catch { return; }
    const p = j.payload;
    if (engine === 'claude') {
      const m = j.message, u = m?.usage; if (j.type !== 'assistant' || !u || !m.id || m.model === '<synthetic>') return;
      const write = u.cache_creation_input_tokens || 0, w1 = u.cache_creation?.ephemeral_1h_input_tokens || 0;
      const t = { in: u.input_tokens || 0, read: u.cache_read_input_tokens || 0, w5: Math.max(0, write - w1), w1, out: u.output_tokens || 0, web: u.server_tool_use?.web_search_requests || 0 };
      // One answer is written down once per part, each time with the same or a more complete count.
      const seen = (f.seen ||= []), old = seen.find((x) => x.id === m.id), more = { ...t };
      if (old) { for (const k in t) { more[k] = Math.max(0, t[k] - old.t[k]); old.t[k] = Math.max(t[k], old.t[k]); } if (!Object.values(more).some(Boolean)) return; } else { seen.push({ id: m.id, t }); if (seen.length > 24) seen.shift(); }
      this.add(f.game, engine, m.model + stepOf(m.model, t.in + t.read + write, u.speed === 'fast'), j.timestamp, more, !old);
    } else if (j.type === 'turn_context') f.model = p?.model || f.model;
    else if (j.type === 'event_msg' && p?.type === 'token_count' && p.info?.last_token_usage) {
      const all = p.info.total_token_usage, u = p.info.last_token_usage, mark = `${all?.input_tokens}/${all?.output_tokens}`;
      if (mark === f.mark) return; f.mark = mark; // repeated when only the limits moved
      const read = u.cached_input_tokens || 0, w5 = u.cache_write_input_tokens || 0, input = u.input_tokens || 0, model = f.model || 'unknown';
      this.add(f.game, engine, model + stepOf(model, input), j.timestamp, { in: Math.max(0, input - read - w5), read, w5, w1: 0, out: u.output_tokens || 0, web: 0 }, true);
    }
  }
  add(game, engine, key, ts, t, fresh) {
    const o = ((this.days[day(ts || Date.now())] ||= {})[game] ||= {}), x = (o[`${engine}/${key}`] ||= { n: 0, in: 0, read: 0, w5: 0, w1: 0, out: 0, web: 0 });
    if (fresh) x.n++; for (const k in t) x[k] += t[k];
  }

  /** since: number of days back, 0 for everything. game: one game's id, or nothing for all. */
  view({ days = 0, game } = {}) {
    const from = days ? day(Date.now() - (days - 1) * 864e5) : '', models = {};
    for (const [d, games] of Object.entries(this.days)) if (d >= from) for (const [g, l] of Object.entries(games)) if (!game || g === game) for (const [k, t] of Object.entries(l)) {
      const [engine, key] = k.split('/'), model = key.split('+')[0], c = cost(engine, key, t);
      const m = models[`${engine}/${model}`] ||= { engine, model, requests: 0, read: 0, cached: 0, written: 0, usd: 0, credits: engine === 'codex' ? 0 : null, unknown: false };
      m.requests += t.n; m.read += t.in + t.read + t.w5 + t.w1; m.cached += t.read; m.written += t.out;
      if (c) { m.usd += c.usd; if (c.credits != null) m.credits += c.credits; } else m.unknown = true;
    }
    const list = Object.values(models).sort((a, b) => b.usd - a.usd), sum = (e, k) => list.filter((m) => !e || m.engine === e).reduce((n, m) => n + (m[k] || 0), 0);
    return { models: list, usd: sum(null, 'usd'), claude: { usd: sum('claude', 'usd') }, codex: { usd: sum('codex', 'usd'), credits: sum('codex', 'credits') }, unknown: list.filter((m) => m.unknown).map((m) => m.model), prices: CHECKED };
  }
}

// Where a session ran and whether the app started it, from the first part of its file.
async function head(file, engine) {
  let h; try { h = await fs.promises.open(file); const b = Buffer.alloc(262144), { bytesRead } = await h.read(b, 0, b.length, 0); const t = b.toString('utf8', 0, bytesRead);
    const cwd = /"cwd":("(?:[^"\\]|\\.)*")/.exec(t); if (!cwd) return null;
    return { cwd: JSON.parse(cwd[1]), ours: engine === 'claude' ? /"entrypoint":"sdk-/.test(t) : /"originator":"codex_exec"/.test(t) };
  } catch { return null; } finally { await h?.close(); }
}
