![ExSecAI: your self-hosted AI executive secretary. Plain Markdown, real agents.](docs/images/banner.png)

# ExSecAI

An AI executive secretary that runs Markdown tasks with autonomous agents, keeps its memory in plain files, and gives you a web dashboard to watch and steer it.

## Screenshots

Demo data, invented for these pictures.

| Tasks | Project board (dark theme) |
|---|---|
| ![Task list](docs/images/tasks.png) | ![Project board](docs/images/projects-board-dark.png) |
| **Automation graph** | **Agent pack** |
| ![Automation graph](docs/images/automation-graph.png) | ![Agent page](docs/images/agent.png) |

![Memory as plain Markdown](docs/images/memory.png)

### On your phone

The dashboard is a mobile web app: open it from your phone over your own network or VPN (see `SECURITY.md` before exposing it).

<p>
  <img src="docs/images/mobile-home.png" width="150" alt="home on a phone">
  <img src="docs/images/mobile-tasks.png" width="150" alt="tasks on a phone">
  <img src="docs/images/mobile-projects.png" width="150" alt="projects on a phone">
  <img src="docs/images/mobile-schedule.png" width="150" alt="schedule on a phone">
  <img src="docs/images/mobile-tasks-dark.png" width="150" alt="tasks-dark on a phone">
</p>

## Why?

I created this app to be my executive AI secretary, with best practices from other state-of-the-art projects, and human-readable: memory, tasks and settings are plain `.md` files.

I have been building it since January 2026 (more than 2,600 commits so far) and I use it every day. The parts I like most:

- **Privacy.** Your data stays on your machine, in plain files you can read and edit. The dashboard listens only on 127.0.0.1 unless you choose otherwise.
- **Local models.** Agents can run on local models as well as cloud APIs, through the Pi SDK's model providers. Some of mine run on a consumer GPU.
- **Speech to action.** Say the wake word or hold a key and talk: it becomes a task, a message to the right agent, or a command. Dictation also works in any Windows app.

## Status

This is a personal project. It is early. Expect rough edges, missing docs and breaking changes. It is developed and used on Windows 11. Linux and macOS setup scripts exist (`setup.sh`), but they are not the daily path and are less tested.

## What it does

**Tasks and the supervisor**
- A task is a `.md` file in `TASKS/` with a `Status:` line. The supervisor (`scripts/supervisor.js`) scans for pending tasks, orders them by dependencies, and runs them in parallel layers (default concurrency 2).
- Each task gets a file lock, an output folder and an agent session built on the Pi coding agent SDK.
- After a task finishes, deliverables are checked and results are summarized. A reviewer agent can evaluate the result, based on rules in a config file.
- Recurring tasks (a `Schedule:` field) reset to pending on their interval.
- Multi-agent modes (sequential, parallel, consensus, brainstorm) and hierarchical planning are available per task.

**Agent packs**
- An agent is a folder: `AGENTS/<slug>/agent.md` plus a `MEMORY.md`. Format: `docs/architecture/agent-pack.md`.

**Memory**
- Memory is plain Markdown (`MEMORY/core.md`, `SOUL.md`, daily notes, knowledge files). You can read and edit all of it.
- A derived vector index (LanceDB) gives semantic search. It is rebuilt from the Markdown and lives beside `MEMORY/`, not inside it.

**Automations**
- A graph engine in `scripts/automation/` (strict TypeScript) runs node-based automations and workflows.
- Cron-style scheduling and trigger hooks start tasks and automations.

**Ralph loops and councils**
- Ralph loops (`scripts/ralph/`) are long-running autonomous coding loops with several modes (PRD, Evolve, GAN, Goal).
- Councils let several agents deliberate on one question.

**Web dashboard**
- Express and WebSocket server, React 19 and Vite client.
- Terminals (node-pty), agent chat, a file browser, a code editor, and task and automation pages.
- Voice: browser voice activity detection (silero-vad), turn detection (smart-turn), wake words (openWakeWord models and a sherpa-onnx keyword spotter), and text-to-speech.

**Channels**
- Telegram (grammY bot) and WhatsApp (Baileys). Both are off by default.
- Web chat is built into the dashboard.

**Desktop shell**
- `desktop/` is a small Tauri 2 app for Windows: a native window on the dashboard and a tray menu. It does not own the server.

**Skills**
- Python command-line skills in `.pi/skills/` (for example Google Workspace, Outlook, web crawling, YouTube, PDF and Office files), run by agents as subprocesses. Some need your own OAuth credentials.

## Architecture

```
  TASKS/*.md                         Web dashboard (React SPA)
      |                                   ^
      v                                   | REST + WebSocket
 +------------+   spawns    +-------------+-----------+
 | supervisor |<----------->|  dashboard server       |
 | DAG, locks |             |  Express, :3001 / :3002 |
 | evaluation |             |  terminals, chat, voice |
 +-----+------+             +--+-------------+--------+
       |                       |             |
       v                       v             v
 +-----------+           +-----------+  +-----------+
 | Pi SDK    |           | channels  |  | automation|
 | agent     |           | Telegram  |  | graph     |
 | sessions  |           | WhatsApp  |  | engine    |
 +-----+-----+           +-----------+  +-----------+
       |
       v
 +-----------------------------+
 | data root (EXSECAI_DATA_DIR)|
 | MEMORY/ TASKS/ CONFIG/ ... |
 | .index/ (vector store)      |
 +-----------------------------+
```

More: `docs/architecture/overview.md` and `docs/architecture/task-model.md`.

## Before you run it

Read these first.

1. **It runs autonomous agents with shell access on your machine.** Agents can read and write files, run commands and use a browser. Run it on a machine and in a data folder where that is acceptable. Review tasks before you enable them.
2. **The dashboard listens on 127.0.0.1 only by default.** To reach it from other devices set `HOST` (and `HTTP_HOST`). The server then refuses to start unless `DASHBOARD_PASS` is set (Basic auth on every request and WebSocket) or you accept the risk with `EXSECAI_ALLOW_OPEN_NETWORK=1`. See `SECURITY.md`.
3. **Bring your own LLM API key.** Use an Anthropic API key or another provider supported by the Pi SDK. **Do not use a Claude consumer subscription login.** Anthropic's terms restrict subscription OAuth to Anthropic's own apps.
4. **WhatsApp uses Baileys, an unofficial library.** WhatsApp may ban accounts that use unofficial clients. It is off by default. If you turn it on, use a spare number.
5. **Wake-word models are not MIT or Apache.** The openWakeWord models are downloaded from upstream at install and are licensed CC BY-NC-SA 4.0 (non-commercial). They are not part of this repository's Apache-2.0 licence. The other downloaded files:

| File | Source | Licence |
|------|--------|---------|
| `embedding_model.onnx` | openWakeWord v0.5.1 | CC-BY-NC-SA-4.0 |
| `melspectrogram.onnx` | openWakeWord v0.5.1 | CC-BY-NC-SA-4.0 |
| `hey_jarvis_v0.1.onnx` | openWakeWord v0.5.1 | CC-BY-NC-SA-4.0 |
| `ort-wasm-simd.wasm` | onnxruntime-web 1.18.0 | MIT |
| `silero_vad_v5.onnx` | silero-vad (via @ricky0123/vad-web 0.0.30) | MIT |
| `smart-turn-v3.2-cpu.onnx` | pipecat-ai/smart-turn-v3 | BSD-2-Clause |

   Each file is pinned by SHA-256 in `install/models.lock.json`.

## Quick start

Prerequisites:
- Node.js 20 or newer (Baileys needs 20; tested on Node 24 and Windows 11)
- Python 3.10 or newer, for the skills
- Git
- Optional: FFmpeg, uv (Python package manager)

```bash
git clone <repo-url> exsecai
cd exsecai
npm install
```

`npm install` also runs `scripts/patch-deps.js` and `scripts/fetch-models.mjs`, which downloads the model files above and checks their SHA-256. Run `npm run fetch-models` to repeat the download.

Build the client:

```bash
cd scripts/dashboard/client
npm install
npx tsc -b
npx vite build
cd ../../..
```

Give it an API key in `.env` (see `install/INSTALL.md`):

```
ANTHROPIC_API_KEY=sk-ant-...
```

`setup.bat` (Windows) or `setup.sh` do these steps and also create default config files. See `install/INSTALL.md`.

Start the dashboard:

```bash
node --import tsx/esm scripts/dashboard/server/index.js
```

On Windows you can use `run_dashboard.bat` instead. It restarts the server on a crash. Machine-specific settings (for example `HOST`, `EXSECAI_DATA_DIR`) go in an optional, gitignored `run_dashboard.local.bat` beside it, which it calls first. See `SECURITY.md` before binding to anything but 127.0.0.1.

Open http://127.0.0.1:3001. HTTPS listens on port 3002 when certificates exist (`scripts/generate-certs.bat` on Windows).

Run the supervisor, which executes pending tasks:

```bash
node scripts/supervisor.js
```

Check status with `node scripts/status.js`.

Optional local text-to-speech (pocket-tts, Windows x86-64): `node scripts/install-pocket-tts.js` installs a pinned, SHA-256-checked binary and its model weights. The gated weights need a Hugging Face token (`HF_TOKEN`). Run it with `--help` first.

### The data root

Your data does not live in the repository. Tasks, memory, config, run output and the vector index live in a data root. Set `EXSECAI_DATA_DIR` to a folder you own before you start. The code decides data paths in `scripts/dashboard/server/lib/workspace-context.js` and `scripts/core/ensure-workspace.js`. See `docs/architecture/data-root.md`.

## Documentation

- `AGENTS.md`: project rules and the file map
- `docs/architecture/`: overview, task model, data root, agent packs
- `install/INSTALL.md`: install and channel setup
- `CONTRIBUTING.md`, `SECURITY.md`

## Licence

Apache-2.0. See `LICENSE`, `NOTICE` and `THIRD-PARTY-NOTICES.md`. The downloaded wake-word models have their own licence (above).

## Acknowledgements

- [Pi coding agent SDK](https://github.com/badlogic/pi-mono) by Mario Zechner: the agent runtime
- [openWakeWord](https://github.com/dscripka/openWakeWord): wake-word models
- [silero-vad](https://github.com/snakers4/silero-vad): voice activity detection
- [smart-turn](https://huggingface.co/pipecat-ai/smart-turn-v3): turn detection
- [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx): keyword spotting
- [Baileys](https://github.com/WhiskeySockets/Baileys): WhatsApp client (unofficial)
- Also: LanceDB, grammY, Express, React, Vite, Tauri, node-pty, kokoro-js
