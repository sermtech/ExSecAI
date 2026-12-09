# System Overview

Autonomous AI Executive Secretary. Orchestrates task execution, multi-agent collaboration, persistent memory, and channel integrations via a web dashboard.

## Project Structure

```
exsecai/
|-- scripts/
|   |-- supervisor.js              Main task orchestrator
|   |-- lib/                       Supervisor modules (9 files)
|   |   |-- bootstrap-context.js   Agent context assembly
|   |   |-- cost-tracking.js       Budget, audit log, stats
|   |   |-- hooks.js               Lifecycle hooks
|   |   |-- locks.js               File-based task locking
|   |   |-- memory-index.js        LanceDB vector memory
|   |   |-- multi-agent.js         Multi-agent collaboration
|   |   |-- subagent.js            Subagent spawning, registry
|   |   |-- task-evaluation.js     Evaluation, rework creation
|   |   +-- task-planning.js       Hierarchical planning
|   |
|   |-- ralph/                     Ralph autonomous coding agent
|   |   |-- ralph.ts               Ralph loop engine (TypeScript)
|   |   |-- PROMPT.md              Ralph system prompt
|   |   +-- examples/              PRD templates
|   |
|   +-- dashboard/
|       |-- server/                Express API (port 3001, HTTPS 3002)
|       |   |-- index.js           Server entry + /api/status
|       |   |-- routes/            19 REST route files
|       |   |-- lib/               22 server utilities
|       |   |-- channel-adapters/  Adapter pattern (base, telegram)
|       |   |-- channels/          Telegram bot (Grammy)
|       |   +-- ws/                WebSocket (live-assist-handler)
|       |
|       +-- client/                React 19 + Vite + TailwindCSS
|           +-- src/
|               |-- pages/         14 routed pages
|               |-- components/    UI components (glass theme)
|               |-- hooks/         28 React hooks
|               +-- lib/           API client, types, utilities
|
|-- AGENTS/        23 agent role definitions (.md)
|-- TASKS/         Task files by project (GENERAL/, Work/, Personal/, SELF/)
|-- TASKS-EXAMPLES/ Reusable task templates
|-- MEMORY/        Persistent memory (core.md, SOUL.md, daily/, knowledge/)
|-- CONFIG/        System config (JSON), ralph-loops/ state files
|-- SKILLS/        20 Python CLI tools (excel, word, pdf, research, etc.)
|-- RALPH/         Ralph autonomous coding project workspaces
|-- LIVE-ASSIST-SESSIONS/  Saved live assist transcripts (.json)
|-- .pi/           Pi Agent SDK config + 29 skills
+-- .claude/       Claude Code config + skills (self-architecture)
```

## Architecture

- **Supervisor** (scripts/supervisor.js): Scans TASKS/*.md, coordinates agents via Pi SDK sessions, tracks costs, evaluates results
- **Dashboard Server** (scripts/dashboard/server/): Express + WebSocket API. Routes: tasks, agents, skills, memory, chat, live-assist, ralph-loops, scheduler, files, terminal, notifications, analytics, settings, etc.
- **Dashboard Client** (scripts/dashboard/client/): React SPA. Pages: Dashboard, Tasks, Agents, Skills, Memory, Files, Settings, Analytics, Schedule, Projects, Ralph Loops, Live Assist, Logs, New Task, Task Detail
- **Ralph** (scripts/ralph/): Autonomous coding agent that iterates on PRDs (plan -> code -> test -> iterate). State tracked in CONFIG/ralph-loops/*.json
- **Agents** (AGENTS/*.md): Role-based definitions (23 roles: admin, research, content, financial, creative, technical, etc.)
- **Skills** (SKILLS/): Python CLIs run via subprocess. (.pi/skills/): Pi SDK skills (browser, google-all, crawlers, etc.)
- **Memory** (MEMORY/): core.md (user profile), SOUL.md (persona), learnings.md, daily/ logs, knowledge/, contacts.csv, subagent-registry.json, daily_cost.json, events.jsonl
- **Channels**: Telegram (Grammy bot) + web chat via ChannelRouter -> channel-adapters -> Pi SDK sessions

## Key Flows

1. **Task execution**: TASKS/*.md scanned -> prioritized -> supervisor locks task -> bootstrap-context assembles agent context (memory + skills + role) -> subagent spawns Pi SDK session -> agent executes -> task-evaluation scores output -> status updated
2. **Chat / Live Assist**: Browser WebSocket -> live-assist-handler.js -> agent-chat.js creates Pi SDK session -> streaming response -> transcript saved to LIVE-ASSIST-SESSIONS/
3. **Channel routing**: Telegram message -> Grammy bot -> channel-router.js -> agent-chat.js -> Pi SDK -> response -> telegram-formatter -> Grammy sends back
4. **Notifications**: POST /api/notifications/send -> notification-service.js -> channel adapters -> Telegram
5. **Ralph loop**: PRD created -> ralph.ts iterates (code -> test -> fix) -> state tracked in CONFIG/ralph-loops/*.json -> output in RALPH/
6. **Scheduler**: croner fires on cron expressions -> creates/resets recurring tasks
7. **Cost tracking**: Daily spend logged to daily_cost.json, events to events.jsonl, budget enforced via guardrails
8. **STT/Voice**: Browser Web Audio API + VAD -> stt-service.js -> stt-worker.py (Whisper) -> transcription

## Agent Capabilities

### Task Operations
- **Create task**: Write markdown to TASKS/{PROJECT}/name.md with frontmatter (Status, Priority, Agent, Schedule)
- **Update task status**: Edit Status: field in task frontmatter
- **Schedule recurring tasks**: Add Schedule: every X minutes/hours/days field
- **Task output**: Write deliverables to designated output directory

### Memory Operations
- **Read memory**: Use grep/read/glob tools on MEMORY/ directory
- **Write to daily log**: memory_write tool -> daily/YYYY-MM-DD.md
- **Write learnings**: memory_write tool -> knowledge/learnings.md
- **Vector search**: Dashboard memory search endpoint (LanceDB)
- **Contacts**: Read MEMORY/contacts.csv

### Outbound Notifications
- **Send message**: curl -X POST http://localhost:3001/api/notifications/send -H "Content-Type: application/json" -d '{"message": "text"}'
- **Send file**: curl -X POST http://localhost:3001/api/notifications/send -H "Content-Type: application/json" -d '{"filePath": "path.pdf", "caption": "description"}'
- Default channel: configured in CONFIG/channels-config.json (Telegram or WhatsApp)

### Dashboard/Server
- **URL**: http://localhost:3001
- **Status**: curl http://localhost:3001/api/system/status
- **Cost tracking**: daily_cost.json + events.jsonl

### Skills
- **Google Workspace**: google-all skill (email, calendar, drive, docs, sheets, tasks)
- **Web Research**: smart-crawler skill (SearXNG-based)
- **Browser Automation**: agent-browser skill (Playwright-based, use new sessions)
- **Python Skills**: Excel, Word, PDF, PowerPoint, research, article-writer, CRM, data-viz, social media (in SKILLS/)
- **Pi Skills**: 29 skills in .pi/skills/ (use skill name in chat)

### Configuration
- CONFIG/advanced-settings.json (action tiers: autonomous/approval_required/blocked)
- CONFIG/scheduler-config.json (cron schedules)
- CONFIG/channels-config.json (Telegram, web chat)
- CONFIG/evaluation-rules.json (task scoring criteria)

## Heartbeat System

- **Frequency**: Every 30 minutes (Active Hours: 07:00-20:00 daily)
- **Checklist**: HEARTBEAT.md in project root
- **Output**: heartbeat-output.md to TASKS/SELF/heartbeat_output/YYYY-MM-DD/
- **Protocol**: Respond HEARTBEAT_OK if nothing needs attention
- **Purpose**: Check cost budget, scan for failed tasks, review stale pending tasks, create follow-ups
- **Optimization**: Skips API call if HEARTBEAT.md has no actionable items
