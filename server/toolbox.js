// Game tools the crew can use: a ready list, your own additions, and ones already set up on this computer.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { dataDir, home, isWin, isMac, findProgram } from './platform.js';

const unityRelay = isWin ? path.join(home, '.unity', 'relay', 'relay_win.exe')
  : isMac ? path.join(home, '.unity/relay/relay_mac_arm64.app/Contents/MacOS/relay_mac_arm64') : path.join(home, '.unity/relay/relay_linux');

export const CATALOG = [
  { id: 'playwright', name: 'Browser playtesting', group: 'Test', about: 'Plays browser games like a person would: opens them, presses keys, takes screenshots.', command: 'npx', args: ['-y', '@playwright/mcp@latest', '--isolated', ...(isWin ? ['--browser', 'msedge'] : [])], help: 'https://github.com/microsoft/playwright-mcp' },
  { id: 'chrome-devtools', name: 'Chrome DevTools', group: 'Test', about: 'Finds errors and slow frames in browser games.', command: 'npx', args: ['-y', 'chrome-devtools-mcp@latest', '--isolated'], help: 'https://github.com/ChromeDevTools/chrome-devtools-mcp' },
  { id: 'unreal', name: 'Unreal Engine', group: 'Engine', about: 'Builds inside the open Unreal Editor.', url: 'http://127.0.0.1:8000/mcp', before: 'Needs Unreal Engine 5.8 or newer. Turn on the Unreal MCP plugin and keep the editor open.', oneFolder: true, help: 'https://dev.epicgames.com/documentation/en-us/unreal-engine/unreal-mcp-in-unreal-editor' },
  { id: 'unity', name: 'Unity', group: 'Engine', about: 'Builds inside the open Unity Editor.', command: unityRelay, args: ['--mcp'], before: 'Needs Unity 6 with the AI Assistant package. Open your project in Unity once before you connect.', oneFolder: true, help: 'https://docs.unity3d.com/Packages/com.unity.ai.assistant@2.6/manual/integration/unity-mcp-get-started.html' },
  { id: 'godot', name: 'Godot', group: 'Engine', about: 'Runs Godot projects and reads their errors.', command: 'npx', args: ['-y', '@coding-solo/godot-mcp'], fields: [{ key: 'GODOT_PATH', label: 'Path to the Godot program', optional: true }], help: 'https://github.com/Coding-Solo/godot-mcp' },
  { id: 'blender', name: 'Blender', group: '3D', about: 'Models, rigs, lights and renders in the open Blender window.', command: 'uvx', args: ['mcp-for-blender'], before: 'Run "uvx mcp-for-blender install-addon" once, turn the add-on on in Blender, and keep Blender open.', oneFolder: true, help: 'https://github.com/ahujasid/blender-mcp' },
  { id: 'meshy', name: 'Meshy', group: '3D', about: 'Turns approved concept art into textured, rigged 3D models.', command: 'npx', args: ['-y', '@meshy-ai/meshy-mcp-server'], fields: [{ key: 'MESHY_API_KEY', label: 'Meshy API key', secret: true }], spends: true, help: 'https://www.meshy.ai/developers/keys' },
  // Signs in through the browser: no fields. Asks only for what the crew needs, not for billing or the canvas.
  { id: 'tripo', name: 'Tripo Studio', group: '3D', about: 'Turns approved concept art or words into 3D models; textures, simplifies, rigs and animates them.', url: 'https://msapi.tripo3d.ai/mcp', scope: 'asset:read asset:download asset:upload asset:create asset:edit task:read task:cancel offline_access', before: 'Your browser opens so you can sign in to your own Tripo Studio account. Team accounts don\'t work.', tip: 'Every Tripo job costs credits when it is submitted. Submit it once; if you are unsure whether it went through, look the task up instead of submitting again. Download links expire soon, so save finished files into the project folder right away.', spends: true, help: 'https://www.tripo3d.ai/product-doc/studio/mcp/mcp-guide' },
  { id: 'pixellab', name: 'PixelLab', group: '2D', about: 'Pixel art characters, animations and tilesets.', url: 'https://api.pixellab.ai/mcp', fields: [{ key: 'token', label: 'PixelLab API token', secret: true, header: 'Authorization', prefix: 'Bearer ' }], spends: true, help: 'https://www.pixellab.ai/vibe-coding' },
  { id: 'figma', name: 'Figma', group: '2D', about: 'Reads your interface designs so the crew can build them.', command: 'npx', args: ['-y', 'figma-developer-mcp', '--stdio'], fields: [{ key: 'FIGMA_API_KEY', label: 'Figma access token', secret: true }], help: 'https://github.com/GLips/Figma-Context-MCP' },
  { id: 'elevenlabs', name: 'ElevenLabs', group: 'Sound', about: 'Voices, sound effects and music.', command: 'uvx', args: ['elevenlabs-mcp'], fields: [{ key: 'ELEVENLABS_API_KEY', label: 'ElevenLabs API key', secret: true }], spends: true, help: 'https://github.com/elevenlabs/elevenlabs-mcp' },
];

export function fromCatalog(id, values = {}) {
  const c = CATALOG.find((x) => x.id === id);
  if (!c) throw new Error('Unknown tool.');
  const t = { id: c.id, name: c.name, group: c.group, about: c.about, oneFolder: !!c.oneFolder, spends: !!c.spends, env: {}, headers: {} };
  if (c.url) t.url = values.url || c.url; else { t.command = c.command; t.args = c.args; }
  for (const f of c.fields || []) {
    const v = String(values[f.key] || '').trim();
    if (!v) { if (f.optional) continue; throw new Error(`Enter the ${f.label}.`); }
    if (f.header) t.headers[f.header] = (f.prefix || '') + v; else t.env[f.key] = v;
  }
  return t;
}

export const serverOf = (t) => t.url ? { type: t.type || 'http', url: t.url, headers: t.headers || {} } : { command: t.command, args: t.args || [], env: t.env || {} };
// Keeps the browsers that testers use off the screen and silent. They still use this computer's graphics card.
export function hideBrowser(s) {
  const a = (s.args || []).join(' ');
  if (/--headless/.test(a) || /--cdp-endpoint|--browserUrl|--wsEndpoint/i.test(a)) return s;
  if (/@playwright\/mcp/.test(a)) {
    const f = path.join(dataDir(), 'quiet-browser.json');
    fs.writeFileSync(f, JSON.stringify({ browser: { launchOptions: { args: ['--mute-audio'] } } }));
    return { ...s, args: [...s.args, '--headless', ...(/--init-script/.test(a) ? [] : ['--init-script', fileURLToPath(new URL('./fake-lock.js', import.meta.url))]), ...(/--config/.test(a) ? [] : ['--config', f])] };
  }
  if (/chrome-devtools-mcp/.test(a)) return { ...s, args: [...s.args, '--headless', '--chromeArg=--mute-audio'] };
  return s;
}
export const slug = (s) => String(s).toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'tool';

// ---------------------------------------------------------------- already on this computer

const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8').replace(/^\uFEFF/, '')); } catch { return null; } };

export function parseCodexToml(text) {
  const out = {}; let cur = null;
  const val = (s) => { s = s.trim(); if (s.startsWith("'")) return s.slice(1, s.lastIndexOf("'")); try { return JSON.parse(s.replace(/,\s*\]/, ']').replace(/'([^']*)'/g, (_, x) => JSON.stringify(x))); } catch { return s; } };
  for (const raw of text.replace(/=\s*\[([^\]]*)\]/g, (m) => m.replace(/\s*\r?\n\s*/g, ' ')).split(/\r?\n/)) {
    const l = raw.trim();
    const h = l.match(/^\[mcp_servers\.(?:"([^"]+)"|([\w-]+))(?:\.(env|http_headers))?\]/);
    if (h) { const n = h[1] || h[2]; out[n] ||= { env: {}, headers: {} }; cur = h[3] === 'env' ? out[n].env : h[3] === 'http_headers' ? out[n].headers : out[n]; continue; }
    if (l.startsWith('[')) { cur = null; continue; }
    const kv = cur && l.match(/^(?:"([^"]+)"|([\w.-]+))\s*=\s*(.+)$/);
    if (!kv) continue;
    const k = kv[1] || kv[2];
    const inline = kv[3].match(/^\{(.*)\}$/);
    if (inline && (k === 'env' || k === 'http_headers')) { for (const [, a, b, c] of inline[1].matchAll(/(?:"([^"]+)"|([\w-]+))\s*=\s*("(?:[^"\\]|\\.)*"|'[^']*')/g)) cur[k === 'env' ? 'env' : 'headers'][a || b] = val(c); } else cur[k] = val(kv[3]);
  }
  return out;
}

export function findInstalled(projectPath) {
  const found = [];
  const add = (from, servers) => {
    for (const [name, s] of Object.entries(servers || {})) {
      if (!s || (!s.command && !s.url) || s.disabled || s.enabled === false) continue;
      if (found.some((f) => slug(f.name) === slug(name))) continue;
      found.push({ name, from, ...(s.url ? { url: s.url, type: s.type === 'sse' ? 'sse' : 'http', headers: s.headers || {} } : { command: s.command, args: s.args || [], env: s.env || {} }) });
    }
  };
  const cc = readJson(path.join(home, '.claude.json'));
  add('Claude CLI', cc?.mcpServers);
  if (projectPath && cc?.projects) for (const [p, v] of Object.entries(cc.projects)) if (path.resolve(p) === path.resolve(projectPath)) add('Claude CLI', v.mcpServers);
  if (projectPath) add('this project', readJson(path.join(projectPath, '.mcp.json'))?.mcpServers);
  try { add('ChatGPT CLI', parseCodexToml(fs.readFileSync(path.join(process.env.CODEX_HOME || path.join(home, '.codex'), 'config.toml'), 'utf8'))); } catch {}
  const desk = isWin ? path.join(process.env.APPDATA || '', 'Claude') : isMac ? path.join(home, 'Library/Application Support/Claude') : path.join(home, '.config/Claude');
  add('Claude app', readJson(path.join(desk, 'claude_desktop_config.json'))?.mcpServers);
  return found;
}

export const helperPrograms = () => ({ npx: !!findProgram('npx'), uvx: !!findProgram('uvx'), gh: !!findProgram('gh'), git: !!findProgram('git') });
