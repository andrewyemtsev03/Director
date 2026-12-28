// Settings and project state, kept as plain JSON files in the app's own data folder.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { dataDir } from './platform.js';

export const newId = (n = 8) => crypto.randomBytes(12).toString('base64url').replace(/[-_]/g, '').toLowerCase().slice(0, n).padEnd(n, '0');

export function readJson(file, fallback) {
  for (const f of [file, file + '.bak']) { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch {} }
  return fallback;
}
export function writeJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 1), { mode: 0o600 });
  try { if (fs.existsSync(file)) fs.copyFileSync(file, file + '.bak'); } catch {}
  for (let i = 0; ; i++) {
    try { fs.renameSync(tmp, file); return; } catch (e) {
      if (i > 5) { fs.copyFileSync(tmp, file); fs.rmSync(tmp, { force: true }); return; } // virus scanners briefly lock files on Windows
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 40);
    }
  }
}

export const DEFAULTS = {
  directorEngine: 'claude', directorModels: { claude: '', codex: '' }, directorEffort: '',
  use: { claude: true, codex: true }, models: { claude: '', codex: '' },
  access: 'guarded', autoAgents: true, maxAgents: 6, imageJobs: 3, apiKeys: false, hiddenTests: true, maxCloud: 4, pointKey: 'F6', paths: {},
};

export class Store {
  constructor() {
    this.dir = dataDir();
    fs.mkdirSync(this.dir, { recursive: true });
    const c = readJson(path.join(this.dir, 'settings.json'), {});
    this.settings = { ...DEFAULTS, ...c.settings, use: { ...DEFAULTS.use, ...c.settings?.use }, models: { ...DEFAULTS.models, ...c.settings?.models }, directorModels: { ...DEFAULTS.directorModels, ...c.settings?.directorModels } };
    // Keep an explicitly customized ceiling on upgrade.
    if (c.settings?.autoAgents === undefined && c.settings?.maxAgents && c.settings.maxAgents !== DEFAULTS.maxAgents) this.settings.autoAgents = false;
    delete this.settings.directorModel; // one name for both CLIs, until 1.5
    this.tools = c.tools || [];
    this.cloud = c.cloud || {}; // project id -> { url, token } of its cloud task; never sent to the window
    this.phone = c.phone || {}; // { on, keys, devices }; of a phone's own secret only the hash
    this.projects = c.projects || []; // [{id, name, path, opened}]
  }
  save() { writeJson(path.join(this.dir, 'settings.json'), { settings: this.settings, tools: this.tools, cloud: this.cloud, phone: this.phone, projects: this.projects }); }
  projectDir(id) { return path.join(this.dir, 'projects', id); }
}
