// What the Director and the crew can ask the app to do.
import fs from 'node:fs';
import path from 'node:path';
import * as G from './git.js';
import { makeImage } from './images.js';
import { howToPlay } from './preview.js';
import { CATALOG, slug } from './toolbox.js';

const str = (description, extra = {}) => ({ type: 'string', description, ...extra });
const list = (items, description) => ({ type: 'array', items, description });
const bool = (description) => ({ type: 'boolean', description });
const obj = (properties, required) => ({ type: 'object', properties, required, additionalProperties: false });
const cut = (t, n) => (t.length > n ? `${t.slice(0, n)}\n… (${t.length - n} more characters)` : t);

export function directorTools(st) {
  const s = st.s;
  const connected = () => st.hub.tools.filter((t) => t.on !== false);
  return [
    {
      name: 'recruit', required: ['role', 'brief'],
      description: `Bring in an agent and give them a job. They start at once and run in the background; you get a message when they finish. Call it several times to build a crew. Connected outside tools: ${connected().map((t) => `${t.id} (${t.about || t.name}${t.spends ? ' Spends the user\'s credits.' : ''}${t.oneFolder ? ' One agent at a time.' : ''})`).join('; ') || 'none'}.`,
      input: {
        role: str('Short job title, for example "researcher", "editor", "designer" or "developer".'),
        brief: str('Everything they need to know: the result, why, which files are theirs, what others are building, sources or references to follow, how to prove it works.'),
        name: str('A first name. Leave empty to get one.'),
        engine: str('Which AI does the job. Leave empty to let the app choose.', { enum: ['claude', 'chatgpt'] }),
        model: str('Leave empty for the default. For Claude: fable, opus, sonnet or haiku.'),
        effort: str('Leave empty for the default.', { enum: ['low', 'medium', 'high', 'xhigh', 'max'] }),
        tools: list({ type: 'string' }, 'Ids of connected outside tools this job needs.'),
        workspace: str('own_copy (default): their own copy, merged after your review. main_folder: directly in the project, for engine editors that have it open. read_only: look and report, no changes.', { enum: ['own_copy', 'main_folder', 'read_only'] }),
        where: str(`Where they work. Leave empty for the best place. ${st.cloudReady() ? 'Now: the cloud, for Claude agents without outside tools; computer for everything else.' : `Now: always this computer, because the cloud is not ${st.s.cloud?.on ? 'working' : 'set up'}.`}`, { enum: ['cloud', 'computer'] }),
        inside_agent: str('For testers: name of the agent whose unmerged work they should look at.'),
        after: list({ type: 'string' }, 'Names of agents whose work must be merged before this one starts.'),
      },
      run: (a) => {
        const x = st.recruit(a);
        const b = st.blocker(x);
        return `${x.name} (${x.role}) is ${b && x.status === 'queued' ? `hired and starts later: ${b}` : 'starting now'}, using ${x.engine === 'codex' ? 'ChatGPT' : 'Claude'} ${x.where === 'cloud' ? 'in the cloud' : `on this computer${a.where === 'cloud' ? ` (${st.whyNotCloud(x) || 'the cloud is not available'})` : ''}`}. You'll get their report as a message.`;
      },
    },
    {
      name: 'message_agent', required: ['agent', 'message'],
      description: 'Give an agent notes on their current job, or their next job. They remember everything they did before, so don\'t repeat it.',
      input: { agent: str('Name.'), message: str('What you want them to do.'), interrupt: bool('Stop what they are doing right now and read this first.'), bring_back: bool('Only after undo_merge: put their undone work back into their copy first, so they can repair it.'), new_job: bool('true: this message is their next job, a complete brief; the user sees it as their job, and the last one counts as finished. false: notes, corrections or a small addition to the current job.'), role: str('With new_job: their new short job title, if the old one no longer fits.') },
      run: (a) => st.messageAgent(a.agent, a.message, a.interrupt, a.bring_back, a.new_job, a.role),
    },
    { name: 'stop_agent', required: ['agent'], description: 'Stop an agent. Their work so far is kept.', input: { agent: str('Name.') }, run: (a) => `${st.stopAgent(a.agent).name} is stopped.` },
    { name: 'dismiss_agent', required: ['agent'], description: 'Send an agent home when their part is done or no longer needed. Unmerged work is kept on a branch.', input: { agent: str('Name.') }, run: (a) => st.dismiss(a.agent) },
    { name: 'team_status', description: 'Who is on the crew and what everyone is doing.', run: () => st.teamText() || 'Nobody is on the crew yet.' },
    {
      name: 'read_report', required: ['agent'], description: "An agent's last report and their latest steps.", input: { agent: str('Name.') },
      run: (a) => { const x = st.find(a.agent); const old = !x.report && x.jobs?.at(-1)?.report; return `${x.report || `No report on the current job yet.${old ? `\n\nThe report on the job before:\n${old}` : ''}`}\n\nLatest steps:\n${st.logOf(x.id).slice(-25).map((l) => `- ${l.type === 'tool' ? '' : `${l.type}: `}${l.text.slice(0, 300)}`).join('\n')}\n\nTheir folder: ${x.dir}`; },
    },
    {
      name: 'review_work', required: ['agent'], description: 'See what an agent changed compared to the project now. Give a file to see just that one in full.',
      input: { agent: str('Name.'), file: str('One file path from the list.') },
      run: async (a) => {
        const x = st.find(a.agent);
        if (x.workspace === 'main_folder') { if (!x.sha) return 'No changes.'; return cut((await G.git(st.path, ['show', '--no-color', '--stat', '-p', x.sha])).out, 60000); }
        if (x.workspace !== 'own_copy') return `${x.name} doesn't change files.`;
        const stat = await G.diffStat(st.path, s.branch, x.branch);
        if (!stat.files.length) return `${x.name} has no unmerged changes.`;
        const d = await G.diff(st.path, s.branch, x.branch, a.file);
        return `${stat.files.length} files, +${stat.added} -${stat.removed}. Folder: ${x.dir}\n${stat.files.slice(0, 200).map((f) => `${f.file} ${f.added == null ? '(binary)' : `+${f.added} -${f.removed}`}`).join('\n')}\n\n${cut(d, a.file ? 120000 : 45000)}`;
      },
    },
    { name: 'merge_work', required: ['agent', 'summary'], description: "Put an agent's finished work into the project. The app first combines it with the current project and runs the check command; if that fails, nothing is merged and you get the errors. Then it commits and sends it to GitHub. When several agents are finished, merge them in one call with others: they are checked together once, which is much faster, and if the check fails the app finds out by itself whose work breaks it and merges the rest.", input: { agent: str('Name.'), summary: str('One plain sentence about what the user gets. It becomes the commit message, and the user sees it.'), despite_failed_check: str('Leave empty. Only if the check fails for a reason that has nothing to do with this work and waiting would be worse: that reason in one sentence. The user sees it.'), others: list(obj({ agent: str('Name.'), summary: str('One plain sentence, as above.') }, ['agent', 'summary']), 'More finished agents whose work you have checked, to go in together with this one.') },
      run: async (a) => {
        if (!a.others?.length) return st.mergeWork(a.agent, a.summary, a.despite_failed_check);
        const l = [{ agent: a.agent, summary: a.summary, why: a.despite_failed_check }, ...a.others], r = await Promise.allSettled(l.map(async (x) => st.mergeWork(x.agent, x.summary, x.why)));
        const text = r.map((x, i) => `${l[i].agent}: ${x.value ?? x.reason.message}`).join('\n\n'); if (r.every((x) => x.reason)) throw new Error(text); return text;
      } },
    {
      name: 'choose_version', required: ['agent', 'file', 'keep'], description: "When an agent and the project both changed a picture, model, sound or other file that can't be mixed, or one side deleted it: decide which version stays. Look at both first. If it is about taste, show them to the user.",
      input: { agent: str('Name.'), file: str('The path from the message.'), keep: str("game: the version in the project now. agent: this agent's version, which replaces it.", { enum: ['game', 'agent'] }) },
      run: (a) => { if (!['game', 'agent'].includes(a.keep)) throw new Error('Use "game" to keep the current project version or "agent" to take the new one.'); return st.chooseVersion(a.agent, a.file, a.keep); },
    },
    {
      name: 'undo_merge', required: ['commit'], description: 'Take an earlier change back out of the project. The history keeps both.', input: { commit: str('The commit id from project_history.') },
      run: (a) => G.locked(st.path, async () => {
        if (!/^[0-9a-f]{6,40}$/i.test(a.commit)) throw new Error('Give the commit id from project_history.');
        const full = (await G.git(st.path, ['rev-parse', '--verify', '-q', `${a.commit}^{commit}`], { check: false })).out.trim();
        const r = await G.undo(st.path, a.commit);
        if (!r.ok) throw new Error(`Could not undo it cleanly${r.conflicts.length ? `; later work touches ${r.conflicts.join(', ')}` : `: ${r.error}`}. Nothing was changed. Have an agent remove it instead.`);
        st.news('An earlier change was taken out again', { type: 'undone', sha: r.sha }); st.pushSoon(); st.emit('history', null);
        // Git counts undone work as merged, so its maker would lose it with the next update. Remember it for them.
        const by = s.agents.find((x) => x.workspace === 'own_copy' && x.status !== 'dismissed' && (x.sha === full || x.shas?.includes(full)));
        if (by) (by.undone ||= []).push(r.sha);
        st.save();
        return `Undone (${r.sha.slice(0, 7)}). ${by ? `To have ${by.name} repair it, use message_agent with bring_back; without that, it is gone from their copy too. ` : ''}To put it back exactly as it was, undo ${r.sha.slice(0, 7)}.`;
      }),
    },
    { name: 'project_history', description: 'The latest changes to the project.', input: { count: { type: 'integer', description: 'How many. Default 20.' } }, run: async (a) => (await G.log(st.path, Math.min(a.count || 20, 100))).map((c) => `${c.sha.slice(0, 7)} ${new Date(c.ts).toISOString().slice(0, 16).replace('T', ' ')} ${c.subject}`).join('\n') || 'No history yet.' },
    {
      name: 'save_main_folder', required: ['summary'], description: "Save changes that are lying unsaved in the main project folder as their own commit. They are usually the user's own edits, so say so in the summary.", input: { summary: str('One plain sentence.') },
      run: (a) => G.locked(st.path, async () => { const c = await G.changes(st.path); if (!c.length) return 'Nothing is unsaved.'; const r = await G.commitAll(st.path, a.summary); st.pushSoon(); st.emit('history', null); return `Saved ${c.length} file(s) as ${r.sha?.slice(0, 7) || 'a commit'}.${r.skipped.length ? ` Left out because they are over 95 MB: ${r.skipped.join(', ')}` : ''}`; }),
    },
    {
      name: 'ask_user', required: ['title', 'questions'], description: 'Ask the user about taste or a decision only they can make. They get a card; the answer comes back as a message. Never use it for technical choices.',
      input: {
        title: str('What this is about, in a few words.'),
        questions: list(obj({ question: str('One clear question.'), options: list(obj({ label: str('Short answer.'), detail: str('What choosing it means for the project.') }, ['label']), '2 to 5 real choices. The user can always write their own answer.'), multiple: bool('More than one may be picked.') }, ['question', 'options']), '1 to 3 questions.'),
      },
      run: (a) => { st.ask({ type: 'question', title: a.title, questions: a.questions.slice(0, 4).map((q) => ({ question: q.question, multiple: !!q.multiple, options: (q.options || []).slice(0, 6).map((o) => typeof o === 'string' ? { label: o } : o) })) }); return 'The user sees the question. The answer arrives as a message. Go on with anything that does not depend on it, or end your turn.'; },
    },
    {
      name: 'make_images', required: ['title', 'pictures'], description: 'Have ChatGPT paint pictures: concept art, textures, sprites, interface art. Runs in the background; you get a message with the files.',
      input: {
        title: str('What they are for, for example "Main character, first ideas".'),
        pictures: list(obj({ label: str('Short name for this idea, 1 to 4 words.'), description: str('The full picture description: subject, shape, materials, mood, light, camera, style, background. Each one is painted alone, so repeat what they share.') }, ['label', 'description']), '1 to 8 pictures.'),
        references: list({ type: 'string' }, 'Paths of pictures ChatGPT should look at, for example an approved concept.'),
        transparent: bool('Transparent background, for sprites and icons.'),
      },
      run: (a) => { if (!st.hub.settings.use.codex) throw new Error('ChatGPT is turned off in the settings, and it is the one that paints. Ask the user to turn it on.'); const j = st.makeImages({ ...a, pictures: a.pictures.slice(0, 8) }); return `ChatGPT is painting ${j.items.length} picture(s). You'll get a message when they are ready.`; },
    },
    {
      name: 'show_user', required: ['title', 'items', 'ask'], description: 'Show pictures, videos, sounds or 3D models (.glb) to the user, large and side by side.',
      input: {
        title: str('What they are looking at.'), message: str('One or two sentences: what to look for, and which one you would choose and why.'),
        items: list(obj({ file: str('Path to the file.'), label: str('Short name.'), note: str('One line about the idea.') }, ['file', 'label']), '1 to 12 files.'),
        ask: str('pick: they circle the ones they like. approve: yes or notes. none: just showing.', { enum: ['pick', 'approve', 'none'] }),
      },
      run: (a) => {
        const items = a.items.slice(0, 12).map((i) => { const f = st.resolveFile(i.file); const have = s.media.find((m) => path.join(st.media, m.file) === f); const m = have || st.addMedia(f, { label: i.label, title: a.title }); return { file: m.file, kind: m.kind, label: i.label, note: i.note || '' }; });
        st.ask({ type: 'show', title: a.title, message: a.message || '', items, ask: a.ask, ...(a.ask === 'none' ? { status: 'shown' } : {}) });
        return a.ask === 'none' ? 'Shown.' : 'The user sees them. Their reaction arrives as a message.';
      },
    },
    {
      name: 'let_user_play', required: ['title'], description: 'Give the user a Preview button for a runnable app, game or web page, including unfinished work. Use one card per preview. Agent preview settings are filled in automatically. For other files, share their project paths instead.',
      input: {
        title: str('What they can preview, in a few words.'), message: str('One or two sentences: what to look at or decide.'),
        agent: str('Whose unmerged work. Empty for the project as it is now.'), open: str('Page to open, for example /about/ or /?page=2.'), folder: str('For static web files, the folder to open, for example site. Leave the command empty then.'), command: str('Otherwise: the command that starts it, run in the folder of that work. If it prints an address, that opens; if not, it opens its own window.'), how: str('How to try it in one short line.'),
      },
      run: (a) => {
        const x = a.agent ? st.find(a.agent) : null, way = howToPlay(a), w = st.preview.wayFor(x, way); if (!w.folder && !w.command && !w.url) throw new Error('Say how to preview it with a folder or a command.');
        const dir = x && x.dir && fs.existsSync(x.dir) ? x.dir : st.path; if (w.folder && !fs.existsSync(path.join(dir, w.folder))) throw new Error(`There is no folder ${w.folder} in ${x ? `${x.name}'s copy` : 'the project'}.`);
        st.ask({ type: 'play', status: 'shown', title: a.title, message: a.message || '', agent: x?.id || null, way: { ...w, url: undefined }, how: way.how || x?.play?.how || '' });
        return 'The user sees the card. If you need their verdict, ask with ask_user, or wait for what they say.';
      },
    },
    {
      name: 'save_to_project', required: ['file', 'path'], description: 'Copy a picture or other file made here into the project, for example approved art, so agents can build from it.',
      input: { file: str('Path of the file to copy.'), path: str('Where it goes inside the project, for example design/approved/hero.png.') },
      run: async (a) => {
        const from = st.resolveFile(a.file); const to = path.resolve(st.path, a.path); const rel = path.relative(st.path, to);
        if (!rel || rel.startsWith('..') || path.isAbsolute(rel) || /^\.git([\\/]|$)/.test(rel)) throw new Error('The path must be inside the project.');
        return G.locked(st.path, async () => { fs.mkdirSync(path.dirname(to), { recursive: true }); fs.copyFileSync(from, to); await commitOnly(st, [rel], `Add ${rel.replace(/\\/g, '/')}`); return `Saved as ${rel.replace(/\\/g, '/')}. New agents have it in their copy.`; });
      },
    },
    {
      name: 'update_vision', required: ['content'], description: 'Replace the vision document. Every agent reads it. Markdown. Send the whole document.', input: { content: str('The full text.') },
      run: async (a) => {
        s.vision = a.content.trim(); st.changed();
        await G.locked(st.path, async () => { const f = path.join(st.path, 'design', 'VISION.md'); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, s.vision + '\n'); await commitOnly(st, ['design/VISION.md'], 'Update the vision'); });
        return 'Saved. It is also in the project as design/VISION.md.';
      },
    },
    {
      name: 'update_plan', required: ['milestones'], description: 'Replace the plan the user sees. Send all milestones.',
      input: { milestones: list(obj({ title: str('An outcome the user can review.'), goal: str('One sentence.'), tasks: list(obj({ title: str('Short.'), status: str('', { enum: ['todo', 'doing', 'done'] }), who: str("Agent's name.") }, ['title', 'status']), 'Tasks.') }, ['title', 'tasks']), 'In order.') },
      run: (a) => { s.plan = a.milestones; st.changed(); return 'The plan is updated.'; },
    },
    {
      name: 'set_commands', description: "Set up preview, setup or validation commands as needed. All are optional. Leave out what doesn't change.",
      input: { run: str('Starts the project, for example "npm run dev". Used by the Preview button.'), folder: str('Instead of run, for static web files specify a folder such as site. The app shows it itself, without a server or anything to install. Empty to use run again.'), open: str('Page to open in that folder, for example /vista/.'), url: str('Address the project opens at, if it runs in a browser and the command does not print it.'), setup: str('Installs what a fresh copy needs, for example "npm install". Runs once in every new copy.'), check: str('Builds or tests the project and exits, for example "npm run build".') },
      run: (a) => { for (const k of ['run', 'folder', 'open', 'url', 'setup', 'check']) if (a[k] !== undefined) s.commands[k] = a[k]; st.changed(); for (const x of s.agents) if (!['dismissed', 'merged'].includes(x.status)) st.agentChanged(x); return `Commands: ${JSON.stringify(s.commands)}`; },
    },
    {
      name: 'run_check', description: "Run the project's check command, in the main version or in an agent's copy.", input: { agent: str("Name, to check that agent's unmerged version.") },
      run: async (a) => { if (!s.commands.check) throw new Error('No check command yet. Set one with set_commands.'); const dir = a.agent ? st.find(a.agent).dir : st.path; const r = await st.shell(s.commands.check, { cwd: dir, timeout: 900000 }); return `${r.code === 0 ? 'Passed.' : `Failed (code ${r.code}).`}\n${r.out.slice(-6000)}`; },
    },
    {
      name: 'look_at_game', description: 'Capture a screenshot of a browser preview. For other formats, have an agent inspect the output.',
      input: { agent: str("Name, to look at that agent's unmerged version."), page: str('Path after the address, for example /?level=2.'), wait_seconds: { type: 'number', description: 'How long the project runs before the picture. Default 6.' } },
      run: async (a) => { const x = a.agent ? st.find(a.agent) : null; const f = await st.preview.photo(x, a.page || '', a.wait_seconds || 6); return `Picture of the preview: ${f.file}\n${f.errors ? `Errors in the browser:\n${f.errors}` : 'No errors in the browser.'}\nOpen the picture to look at it.`; },
    },
    {
      name: 'request_tool', required: ['tool', 'why'], description: `Ask the user to connect an outside tool. The app knows: ${CATALOG.map((c) => c.id).join(', ')}. You can also name another MCP server.`, input: { tool: str('Id or name.'), why: str('One sentence: what it makes possible in this project.') },
      run: (a) => {
        const c = CATALOG.find((x) => x.id === slug(a.tool) || x.name.toLowerCase() === a.tool.toLowerCase());
        const have = connected().find((t) => t.id === (c?.id || slug(a.tool)));
        if (have && !have.auth?.lost) return 'That one is already connected.'; // signed out counts as not connected
        st.ask({ type: 'tool', title: `Connect ${c?.name || a.tool}`, tool: c?.name || a.tool, catalog: c?.id || null, message: a.why });
        return 'The user sees the request. Carry on without it for now.';
      },
    },
    {
      name: 'change_director', required: ['engine'], description: 'Hand the Director\'s chair to another AI or model. Only when the user asks for it. It happens when your turn ends; the next Director gets the vision, the plan, the crew and the last messages.',
      input: { engine: str('claude or chatgpt.', { enum: ['claude', 'chatgpt'] }), model: str('For Claude: fable, opus, sonnet or haiku, or a full name like claude-opus-5-6. Empty for the default.') },
      run: (a) => { const e = a.engine === 'chatgpt' ? 'codex' : 'claude'; const x = st.hub.engines[e]; if (x && (!x.installed || x.signedIn === false)) throw new Error(`The ${a.engine} CLI isn't ready on this computer. The user has to install it or sign in under Settings.`); st.nextDirector = { engine: e, model: a.model || '' }; return 'It changes when you end your turn. Tell the user in one line.'; },
    },
    { name: 'sync_github', description: 'Send the latest version to GitHub now and bring in changes from there. Normally this happens by itself.', run: async () => { const r = await st.push(); if (!r.ok) throw new Error(r.error); return 'GitHub has the latest version.'; } },
  ];
}

export async function commitOnly(st, files, message) {
  await G.git(st.path, ['add', '-f', '--', ...files]);
  const same = await G.git(st.path, ['diff', '--cached', '--quiet', '--', ...files], { check: false });
  if (same.code === 0) return;
  const id = [];
  if (!(await G.git(st.path, ['config', 'user.name'], { check: false })).out.trim()) id.push('-c', 'user.name=Director');
  if (!(await G.git(st.path, ['config', 'user.email'], { check: false })).out.trim()) id.push('-c', 'user.email=director@localhost');
  await G.git(st.path, [...id, 'commit', '--no-verify', '-q', '-m', message, '--only', '--', ...files]);
  st.pushSoon(); st.emit('history', null);
}

export function crewTools(st, a) {
  return [
    { name: 'post_update', required: ['text'], description: 'Tell the user and the Director about real progress, in one plain sentence.', input: { text: str('One sentence.') }, run: (x) => { st.news(x.text.slice(0, 300), { agent: a.id, type: 'update' }); return 'Posted.'; } },
    { name: 'ready_to_play', description: 'For a runnable app, website or game, add a Preview button to your card. Try it first. For documents and other files just include their paths in your report.', input: { open: str('Page to open, for example /about/ or /?page=2.'), folder: str('For static web files, the folder to open, for example site. Leave the command empty then.'), command: str('Otherwise: the command that starts it, run in the version\'s folder. If it prints an address, that opens; if not, it opens its own window.'), how: str('How to try it in one short line.') }, run: (x) => { const w = howToPlay(x), dir = a.workspace === 'own_copy' ? a.dir : st.path; if (w.folder) { const f = path.resolve(dir, w.folder); if (path.relative(dir, f).startsWith('..') || !fs.existsSync(f)) throw new Error(`There is no folder ${w.folder} where you work.`); } if (!w.folder && !w.command && !st.s.commands.run && !st.s.commands.folder) throw new Error('Give a folder or a command.'); a.play = w; st.agentChanged(a); return 'The user can press Preview on your card now.'; } },
    { name: 'team_status', description: 'Who else is working on the project and on what.', run: () => st.teamText() },
    {
      name: 'make_image', required: ['description', 'save_as'], description: 'Have ChatGPT paint one picture (texture, sprite, icon, background). Takes one to three minutes.',
      input: { description: str('The full picture description: subject, style, light, background, use.'), save_as: str('Where to save it inside your folder, for example assets/ui/heart.png.'), references: list({ type: 'string' }, 'Paths of pictures to follow, such as approved art.'), transparent: bool('Transparent background.') },
      run: async (x) => {
        if (!st.hub.settings.use.codex) throw new Error('ChatGPT is turned off, so pictures cannot be made. Use what the project has and say so in your report.');
        const root = a.workspace === 'read_only' ? st.media : a.dir;
        const to = path.resolve(root, x.save_as); const rel = path.relative(root, to);
        if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) throw new Error('save_as must be inside your folder.');
        const refs = (x.references || []).map((r) => st.resolveFile(r, a.dir));
        const r = await st.hub.paintSlot(() => makeImage({ project: st.id, prompt: x.description, references: refs, transparent: x.transparent, model: st.hub.settings.models.codex, out: to.replace(/\.[^.\\/]+$/, '') }).done);
        if (!r.ok) throw new Error(`No picture: ${r.error}`);
        if (r.usage) st.s.usage.codex += r.usage.output;
        st.addMedia(r.file, { label: path.basename(rel), title: `Made for ${a.name}`, from: 'ChatGPT', kind: 'image' });
        return `Saved as ${r.file}. Open it and check it before you use it.`;
      },
    },
  ];
}
