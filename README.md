# Director

Describe what you want to one Director. It asks about your goals, assigns work to Claude and ChatGPT agents, reviews the results and puts them together. Use the same workflow for a report, spreadsheet, pitch deck, campaign, website, app, game or another project.

## Play in the Keep

Choose **Explore practice hall** on the start screen to try the 3D controls with a simulated crew. Practice never creates a project or starts an agent. In a project, the **Keep** tab follows the actual crew. Workstations show the latest status from Director. The characters and screen graphics illustrate activity.

- Drag to pan, scroll to zoom, or use the camera buttons. Press Escape to cancel placement or leave full view.
- Choose **Workstation** or **Archive**, then click a highlighted tile. You can also use the arrow keys and Enter. Select furniture to move, rotate or store it. The Director’s desk stays in place.
- Select a workstation to pin a crew member there or switch back to automatic seating. **Inspect** opens their activity and report. **Give task** or **Recruit** drafts a message for the Director. Edit and send it when ready. Moving furniture never starts, stops or schedules work. If the hall fills up, everyone is still available under **Crew**.
- Place workstations on three different sides of an archive to unlock an astral orb. At crew level 2, the entrance gains a crystal gate.
- The hall layout and orb unlock are saved per project in this browser. Practice has its own layout. The project keeps XP with the agents' records. If WebGL is unavailable, the same management controls work on a floor plan.

## Follow the crew

1. Choose **New project**, **Open folder** or **From GitHub**. For a new project, enter a name, choose where to save it and describe what you need. Include the audience and output format if you know them.
2. Answer the Director in the conversation. **Vision** keeps decisions and preferences. **Plan** tracks milestones and tasks.
3. Open **Crew** to watch the agents. Select one to inspect its current job, activity, report or file changes. A waiting agent shows what it needs. The mission opens the plan and shows how many tasks are complete.
4. Open **Project folder** for files such as documents and datasets. **Media** collects images and other visual or audio work. **Preview** appears for runnable work once the Director or an agent configures it.

Each project has a crew level. The team earns 25 XP for each change merged or committed directly to the project by an agent, and 10 XP for a completed read-only report. Every 100 XP raises the level. Select the level in **Crew** to see the breakdown. Time, retries and raw activity add no points. XP records past contributions even if the agent leaves or a change is later undone. It never affects assignments, costs or approval decisions.

## Install and start

1. Unzip the folder anywhere, for example `A:\Director`.
2. Double-click **Start Director.bat**. Windows may warn you because the file was downloaded: choose More info, then Run anyway.
3. If a CLI shows **Sign in**, click it and finish in the terminal window that opens.

You need Node.js 22 or newer (the start file offers to install it), [Git](https://git-scm.com), and at least one of the Claude CLI and the ChatGPT CLI (codex). On macOS or Linux run `./start.sh`.

You can close the window while the crew works. Launch Director again to come back. To stop the local app, choose Quit Director in the menu under the project name. If the window is closed and nobody is working, Director closes itself after 10 minutes.

## Good to know

- **Accounts** — Agents use the subscriptions your CLIs are signed into by default. When one reaches its limit, the affected agents wait and resume automatically.
- **Review and history** — By default, each agent works in a separate copy in a neighboring `.crew` folder. The Director reviews changes before merging. If you have an automated check, configure **Checks the project** in Settings. Director can test several changes together and isolate failures. Read-only agents report without editing. Some editor integrations work directly in the main folder. Open **History** to review or undo commits.
- **GitHub:** projects that already have a GitHub address are updated after every change. Turn this off, or connect a new repository, in Settings.
- **Cloud agents** — Set up Claude agents under Settings for each GitHub project. Work travels on branches starting with `crew/`. Previews, merges, checks before merging, images, outside tools and ChatGPT agents stay on this computer. Pausing or closing Director does not cancel a job already running in the cloud. Director collects the result when it reconnects.
- **The window:** Director opens in Edge or Chrome without an address bar. Settings, at the bottom, can get its own window instead (Electron, kept in Director's data folder), which has no browser bar on top.
- **On your phone:** Settings, On your phone. Your phone reaches this computer through Tailscale, a private network between your own devices; nothing is on the public internet. A phone is paired once with a code, can talk, answer and look, and gets a notification when the Director needs you. It can't change settings, add tools or start programs. The computer stays awake while this is on.
- **Previews** — Open a preview from an agent’s card to try a version before it is merged. The Director can also share a preview card in the conversation. A preview uses a static web folder or a command. Documents and report-only work need neither.
- **Visual feedback** — With Director’s own window open, press F6 while looking at a preview, mark the problem and write a short note. Director receives the screenshot, a close-up and the preview context. Change or disable the shortcut in Settings. For games, use windowed or borderless mode if exclusive fullscreen gives a black screenshot.
- **Temp files:** everyone on the crew has a temp folder of their own, in Director's data folder. Profiles left by test browsers go after each turn, everything else once someone leaves or has been done for a day. Director never deletes anything in your own temp folder.
- **Pictures** come from the ChatGPT CLI's own image tool.
- **Tools** (browser testing, Chrome DevTools, Blender, Unreal, Unity, Godot and others) are in the Tools tab. Ones you already set up for Claude or ChatGPT are found by themselves. Tools without a key, such as Tripo Studio, open your browser to sign in; Director keeps that login, renews it, and never shows it to the agents.
- **Safety:** by default agents stay in their folder and the CLIs screen risky commands. Full access is in Settings.

## Changing how it works

- `server/prompts.js` is what the Director and the crew are told, in plain words.
- `server/studio-tools.js` is what they can do in the app.
- `server/toolbox.js` is the list of ready tools.
- `web/` is the window. Edit the code and reload. No build step is required.
- `web/keep.js` handles placement and seating. `web/keep-scene.js` draws the room with Three.js 0.160.1, bundled under its [MIT license](web/vendor/three-LICENSE.txt). `web/hall.js` connects the scene to the project's real agent state.

Projects' chats, pictures and tool keys are kept as plain files in `%LOCALAPPDATA%\Director`, inside your Windows account.

`node test/cloud.js` tries the cloud against a stand-in for it.

`node test/safety.js` checks that no one's work gets lost, on any system, without the CLIs.

`npm run test:ui` checks project setup, 3D building and seating, agent actions, level progression, the floor plan and narrow layouts using a temporary workspace and simulated activity. It requires Playwright and local Chrome. It makes no model calls.

`npm test` runs the whole studio against the real CLIs with stand-in models, so it costs nothing. The studio test needs macOS or Linux.

## Usage

The two meters at the top show how much is left on your Claude and ChatGPT plans, always the tightest general limit of each. Click them for every limit, when it fills up again, and what the work would have cost at API prices and in ChatGPT credits. The counts come from the records the two CLIs keep on this computer. Prices are in `server/prices.js`, with the date they were checked.
