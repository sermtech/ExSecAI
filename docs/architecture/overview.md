# ExSecAI -- structure, stack and runtime overview

Orientation material moved out of the repo-root `CLAUDE.md` on 2026-08-25. Read it to
get the shape of the system; the binding rules are in the root `AGENTS.md` and its
rail. If a diagram here disagrees with an AGENTS.md, the AGENTS.md wins and this file
is what gets corrected.

---

## Project Structure

```
exsecai/
|-- scripts/                     # All application code (Node, ESM)
|   |-- supervisor.js            # Orchestration engine: scan, lock, spawn, evaluate
|   |-- status.js                # Status check CLI
|   |-- core/                    # Shared foundation (supervisor AND dashboard import this)
|   |-- supervisor/              # Supervisor-only: workflow engine, councils, task-*, subagent
|   |-- ralph/                   # Ralph loop builder (PRD / Evolve / GAN / Goal modes)
|   +-- dashboard/
|       |-- server/              # Express + WS, HTTP 3001 / HTTPS 3002
|       |   |-- routes/          # REST + realtime, grouped: task agent orchestration
|       |   |                    #   system content workspace realtime
|       |   |-- lib/             # Server utilities, channel adapters, ws handlers
|       |   +-- index.js         # Entry point
|       +-- client/src/          # React 19 + Vite + Tailwind SPA
|                                #   pages/ components/ hooks/ lib/ contexts/ workers/
|-- AGENTS/                      # Agent packs: AGENTS/<slug>/agent.md (+ MEMORY.md); old
|                                #   flat roles in AGENTS/_archive/ (docs/architecture/agent-pack.md)
|-- TASKS/                       # Task files by project (GENERAL Work Personal SELF)
|-- TASKS-EXAMPLES/              # Reusable task + trigger templates
|-- CONFIG/                      # All JSON config (scheduler, projects, channels, settings)
|-- MEMORY/                      # core.md SOUL.md knowledge/ daily/ locks/
|-- .index/MEMORY.lancedb/       # derived memory store, kept OUT of MEMORY/ (2026-09-30)
|-- qwen-skills-import/          # Python skill CLIs (invoked via subprocess)
|-- RALPH/ WORKFLOWS/ COUNCILS/  # Run artifacts, per-engine
|-- CAPTURES/ DOWNLOADS/ UPLOADS/ LIVE-ASSIST-SESSIONS/
|-- .pi/ .claude/                # Agent SDK config + skills (mostly junctions, see below)
|-- docs/plans/                  # Design documents, dated
|-- docs/decisions/              # Dated decision log (see Decision log, below)
+-- run_supervisor.bat run_dashboard.bat
```

Per-directory file indexes live in the nearest `AGENTS.md` and are authoritative
there -- do not duplicate them here. The rail: root, `scripts/core`,
`scripts/supervisor`, `scripts/ralph`, `scripts/dashboard/server/lib`,
`scripts/dashboard/server/routes`, `scripts/dashboard/client/src`.

## Key Entry Points

| Action | Command |
|--------|---------|
| Install dependencies | `npm install` (root) + `cd scripts/dashboard/client && npm install` |
| Process pending tasks | `node scripts/supervisor.js` or `run_supervisor.bat` |
| Start web dashboard | `node scripts/dashboard/server/index.js` or `run_dashboard.bat` |
| Check status | `node scripts/status.js` |
| Build client | `cd scripts/dashboard/client && npx tsc -b && npx vite build` |

## Tech Stack

- **Runtime**: Node.js (ESM modules)
- **Agent SDK**: Pi Coding Agent (`@mariozechner/pi-coding-agent`)
- **Server**: Express + WebSocket (HTTP port 3001, HTTPS port 3002)
- **Client**: React 19 + Vite + TailwindCSS
- **Vector DB**: LanceDB (memory search)
- **Telegram**: Grammy bot framework
- **STT**: Whisper (Python worker) + browser Web Audio API + VAD (voice activity detection)
- **LLM**: Anthropic Claude API (via Pi SDK)
- **Browser**: Agent-Browser skill (Playwright-based browser automation)
- **Skills**: Python CLIs (run via subprocess)

## Container Diagram

```
+-----------------+  +------------------+  +-----------------+
| [EXT] Telegram  |  | [EXT] Claude API |  | [EXT] ClawHub   |
|  Bot API        |  |  (Anthropic)     |  |  API            |
+--------+--------+  +----+--------+----+  +--------+--------+
         |                 |        |               |
    Grammy poll         Pi SDK   Pi SDK        HTTPS REST
         |                 |        |               |
+--------+-----------------+--+  +--+---------------+------+
|    Dashboard Server         |  |       Supervisor         |
| (Express+WS, port 3001)    |  |     (Node.js CLI)        |
|                             |  |                          |
| 6x WS: /chat /terminal     |  | Spawned by scheduler     |
|   /scheduler /live-assist   |  |  or /api/run endpoint    |
|   /workspace-threads        |  |                          |
|   /workspace-ask            |  |                          |
+--+----+----+-----+--+-+----+  +--+------+------+--+-----+
   |    |    |     |  | |          |      |      |  |
  HTTP spawn spawn PTY | core/   core/ LanceDB   | spawn
   |    |    |     |  | (shared) (shared) |      |  |
   v    v    v     v  |  |         |      |      |  v
+----+----+----+----+ |  |         |      |      | +------+
|Brws|STT |PySk|Shll| |  |         |      |      | |Ralph |
|er  |Wkr |ill |PTY | |  |         |      |      | |Loop  |
+----+----+----+----+ |  |         |      |      | |(TS)  |
                       v  v         v      v      v +------+
           +-----------+--+---------+------+------+------+
           |                Storage Layer                |
           |  TASKS/  AGENTS/  CONFIG/                   |
           |  MEMORY/ (locks/, .index/ beside it,        |
           |    announcements/, knowledge/)               |
           |  LIVE-ASSIST-SESSIONS/  RALPH/              |
           +--------------------------------------------+
```

## Runtime Views

### Task Execution Flow
```
User drops .md in TASKS/ -> supervisor.js scans -> core/locks.js acquires lock
-> supervisor/bootstrap-context.js assembles agent context (memory, skills, agent role)
-> supervisor/subagent.js spawns Pi SDK session -> agent executes autonomously
-> supervisor/task-evaluation.js scores output -> updateTaskStatus (Completed/Failed)
-> [if Failed + High priority] -> creates failure investigation task
-> [if Schedule field + interval elapsed] -> re-armed to Pending on the next sweep
```

### Chat / Live Assist Flow
```
Browser (ChatPanel.tsx) -> WebSocket -> live-assist-handler.js
-> agent-chat.js creates/resumes Pi SDK session -> streaming response
-> WebSocket pushes chunks to client -> transcript saved to LIVE-ASSIST-SESSIONS/
```

### Channel Routing Flow
```
Telegram message -> Grammy bot (telegram.js) -> channel-router.js
-> agent-chat.js -> Pi SDK session -> response
-> telegram-formatter.js formats reply -> Grammy sends back
```

## Domain Glossary

| Term | Meaning |
|------|---------|
| Task | A markdown file in TASKS/ with frontmatter (Status, Priority, Agent, Schedule) |
| Agent | A pack folder `AGENTS/<slug>/` (agent.md: settings, persona, rules, goals; MEMORY.md) that shapes a chat's or task's persona; the harness belongs to the chat (`docs/architecture/agent-pack.md`) |
| Skill | A Python CLI tool in qwen-skills-import/ invoked via subprocess by agents |
| Subagent | A child Pi SDK session spawned by the supervisor for a specific task |
| Ralph Loop | An autonomous coding agent cycle (PRD -> code -> test -> iterate) |
| Live Assist | Real-time interactive session between user and AI via WebSocket |
| Heartbeat | Periodic self-check task (TASKS/SELF/heartbeat.md) that monitors system health |
| Evaluation | Post-completion scoring of task output against evaluation-rules.json |
| Channel | An external messaging interface (Telegram, web chat) routed to agents |
| Project | A task grouping (GENERAL, Work, Personal, SELF) defined in projects-config.json |
| Recurring task | A task with a Schedule: field; re-armed to Pending by the supervisor or fired by the cron scheduler |
| Trigger task | A task with a `Trigger:` field (email poll or webhook push) that fires on an event; payload injected via _output/_input/event.json |
| Domain | Optional flat `Domain:` task field (or an agent file's `domain:`) naming a folder under `MEMORY/knowledge/`; when that folder holds a `playbook.md`, it is appended to the task's system prompt. Task beats agent. NOT `Context:`, which is the bootstrap context profile |
| Thread | A delegated coding task with its own agent session and on-disk record under `<ws>/.exsecai/threads/<id>/` (thread.json + events.jsonl) |
| Execution mode | `local` = serialized in the workspace dir (default); `worktree` = parallel, isolated git worktree under `<ws>/.worktrees/<id>` |
| Triage | Unread automation-fired threads awaiting user review; surfaced via `/triage` endpoint and rail badge |
| Mission Control | The workspace thread delegation UI (WorkspaceMissionPage): composer, thread rail, diff-first review with inline steering, automations drawer |
