# Director AI

[Download Director AI for Windows](https://github.com/andrewyemtsev03/Director/releases/latest/download/Director-AI-Windows.zip)

Extract the ZIP and double-click **Start Director.bat**. To use the desktop window with the draggable title bar, open **Settings** and choose **Get it** under **Director's own window**.

Describe what you want to one Director. It asks about your goals, assigns work to Claude and ChatGPT agents, reviews the results and puts them together. Use the same workflow for a report, spreadsheet, pitch deck, campaign, website, app, game or another project.

## Install and start

You need Node.js 22 or newer, Git, and at least one signed-in command-line assistant, Claude Code (`claude`) or OpenAI Codex (`codex`, shown as ChatGPT).

- **Windows** — Clone or unzip Director, then double-click **Start Director.bat**. If Node.js is missing, the launcher offers to install it with winget.
- **macOS and Linux** — From the Director folder, run `sh start.sh`.
- **All platforms** — You can also use `npm start`. The app needs no build step. If an assistant shows **Sign in**, select it and follow the prompts.

Closing the window leaves active work running. Launch Director again to reconnect. To stop the local app, choose **Quit Director** from the project menu. The server normally exits after 10 minutes without connected clients or pending work. Phone access keeps it running.

## Follow the crew

1. Choose **New project**, **Open folder** or **From GitHub**. For an existing Git repository, open its root on a branch. If the folder has no Git history, Director initializes Git as needed and makes a first commit.
2. Describe the result you want and select **Call the Director**. Answer follow-up questions in the conversation. **Vision** records decisions and preferences. **Plan** tracks milestones and tasks.
3. Open **Crew** to watch the agents. Select one to inspect its assignment, activity, report or changes.
4. Open **Project folder** for documents and datasets. **Media** collects images, audio and other media. **Preview** appears for runnable work once configured. Reports and documents need no preview.
5. Use **History** to review or undo commits.

## How changes reach your project

By default, agents edit separate Git worktrees in a sibling folder named after your project, such as `MyProject.crew`. Read-only agents return reports. Some integrations work directly in the project folder. The Director reviews work before merging from a separate copy. Under **Settings → Checks the project**, you can configure a command to test combined changes and isolate failures.

**GitHub sync** is enabled by default for projects with a remote. Director attempts to push project commits automatically. You can turn off **Send every change to GitHub** or connect a repository in Settings. Local projects can stay entirely in local Git.

**Cloud agents** are optional. Configure Claude cloud access per GitHub project in Settings. Work travels on `crew/` branches. Director handles previews, merges and pre-merge checks locally. Pausing or quitting Director can leave a cloud job running. Director collects its result when it reconnects.

## Local agent limits

**Settings → The crew → Automatic agent limit** is on by default. An upgrade keeps a previously customized limit if it differed from the old default of six. Automatic mode shares one limit across open projects. Turning it off lets you choose a fixed limit of 1–24 local agents per project. Cloud agents have a separate limit.

At startup Director reads RAM, CPU threads and, when available, dedicated GPU memory from the Windows graphics registry or `nvidia-smi`. It uses the largest detected GPU memory value. Without a reading it uses RAM and CPU alone.

Director checks free RAM every 10 seconds. The estimate budgets 2 GiB per additional agent and aims to keep 2 GiB free, with at least one slot and at most 24. Actual memory use varies. A lower limit queues new work and lets active jobs finish.

## Agent browser tests

Director's Node guard limits each local agent to one managed test browser at a time across scripts. It requests shutdown when the agent signals thinking, uses a recognized editing tool, goes 60 seconds without tracked browser activity or ends its turn. A remaining browser lock blocks a successful report. Previews you open from the app stay under your control.

The guard covers recognized browser executables launched directly and asynchronously by Node, including Playwright Chromium. It tracks outgoing automation pipe commands. Long recordings and other transports can signal progress with `process.emit('director:test-active')`. The limit does not count tabs or cover native games, shell launches, cloud jobs or processes that drop the guard environment.

For speed tests, set `process.env.DIRECTOR_BENCHMARK = '1'` in the Node test script before launching a fresh browser. Director rejects that launch if `nvidia-smi` reports GPU load above 20% or cannot provide a reading. Retry later. Director records the pre-launch reading with the report. This check covers only the moment before launch. Ordinary tests can run while the GPU is busy.

## Settings and data

- **Accounts and usage** — Director uses CLI subscriptions by default. You can enable API key billing in Settings. When available, the usage meters show remaining limits. Select them for reset times and cost estimates based on local CLI records and `server/prices.js`.
- **Visual feedback** — Install Director’s optional Electron window in Settings to use the screenshot shortcut. Press F6 during a preview, mark the problem and add a note. Change or disable the shortcut in Settings.
- **Phone access** — Pair through Tailscale under **Settings → On your phone**. You can send messages, answer questions and monitor work. Settings, tool installation and launching previews require the computer.
- **Tools** — Connect browser testing, creative tools and other MCP servers in **Tools**. Image generation requires the ChatGPT CLI.
- **Access** — The default screened mode uses CLI safeguards. Full access allows agents to run commands and change files outside their work folders.

Director stores local state, including conversations, media and tool credentials, in plain files. Keep this directory private. Set `DIRECTOR_DATA` to override its location.

| Platform | Default data folder |
| --- | --- |
| Windows | `%LOCALAPPDATA%\Director` |
| macOS | `~/Library/Application Support/Director` |
| Linux | `$XDG_DATA_HOME/director` or `~/.local/share/director` |

## Development and tests

The browser UI lives in `web/`. Reload after editing it. Restart the server for changes under `server/`. Agent instructions live in `server/prompts.js`, available actions in `server/studio-tools.js`, and local capacity estimates in `server/capacity.js`.

| Command | Coverage |
| --- | --- |
| `node test/units.js` | Capacity estimates, parsing and project instructions |
| `node test/limits.js` | Shared agent slots and subscription limits |
| `node test/safety.js` | Review, merging, undo and recovery |
| `node test/cloud.js` | Cloud workflow using a local stand-in |
| `node test/browser-budget.js` | Browser ownership, idle cleanup and GPU checks with simulated readings |
| `node test/browser-budget.js --chrome` | Additional live headless Chrome checks |
| `npm run test:ui` | Project setup, automatic limits, crew, conversation and narrow layouts with simulated agents |
| `npm test` | Main test sequence, including the macOS/Linux end-to-end test with real CLIs and stand-in models |

Run the browser budget and UI tests separately from `npm test`. The Chrome and UI checks require local Chrome and Playwright available to Node.
