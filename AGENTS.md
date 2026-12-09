# AGENTS.md -- ExSecAI (AI Executive Secretary)

Agent orchestration platform on the Pi Coding Agent SDK: Markdown tasks in `TASKS/` run by the
supervisor, a web dashboard (:3001 HTTP, :3002 HTTPS), memory, channels and Python skill CLIs.

Read a child AGENTS.md or MEMORY.md when the task touches its scope.

## Project rules

- Never `git add -A`/`-u`; read `git diff --cached --name-status` before every commit. Never
  `git reset --hard`.
- Fail fast, no fallback or placeholder code, TDD red-green; use ast-grep and CKB for code analysis.
- Before a new feature: search for existing code that already does it (often built but unreachable)
  and reuse it; one definition site per rule, a drift test when a mirror is unavoidable.
- COMMAND STANDARD for scripts in `test/cli-help.test.js` `COMMANDS`: `--help` on stdout, exit 0,
  touches nothing (`core/cli-help.js#exitOnHelp`); usage error on stderr, exit 2.
- Dated records go to `docs/decisions/<YYYY-MM>.md`, designs to `docs/plans/`; never to this file.
- When `EXSECAI_DATA_DIR` points at your real data root, pass a temp
  `EXSECAI_DATA_DIR=`/`--data-root=` to any CLI that writes. Never write the live root; smokes use
  a throwaway root on a spare port. The chat panel writes live settings: treat it as a write.
- Data paths are defined only in `server/lib/workspace-context.js` and `core/ensure-workspace.js`;
  `process.cwd()` is never the data root. Memory store is `.index/` beside `MEMORY/`.
- IPv4 only: bind and dial `127.0.0.1`, never `localhost`. Reachability needs a probe from another host.
- Never `taskkill /F /IM node.exe`; kill by PID.
- After server/supervisor changes RESTART the dashboard; client `dist/` is gitignored: rebuild and
  hard-reload. Restart before serving a bundle that asks for a new stream topic.
- `AGENTS/` is code AND data: a new agent pack (`agent.md` + empty `MEMORY.md`) goes in both;
  its runtime folders (`MEMORY/`, `runs/`, `chats/`) live only in the data root.

## Verification

Full notes and traps: `docs/architecture/verification.md`.

- Server tests, scoped: `npm test -- test/<file>.test.js`; changed since HEAD: `npm run test:changed`
- Full suite (refactor gate only): `npm run test:all`
- Client: `cd scripts/dashboard/client && npx tsc -b && npx vite build`, `npx eslint .`;
  `npm run gate:phone` before any `dist/` rebuild after a UI change
- Automation: `npm run typecheck:automation`, `npm run test:automation`
- Pre-commit gates (`git config core.hooksPath githooks`): `test/app-map-coverage.test.js`,
  `test/no-new-sync-io.test.js`, `test/layer-boundaries.test.js` (run with `npx tsx --test`)

## Standing lessons

- `npx tsc -b --force` is the only typecheck truth; LSP diagnostics go stale.
- Re-run every gate yourself; never report a subagent's green as your own.
- Prove a check can pass and fail before trusting it; break each new guard on purpose.
- Vary what every fixture has in common; shared-shape tests count as one.
- Run the example you put in the docs; a dry run is not a run.
- Ask what a working capability is NOT connected to; a wrong control reads as safety.
- A policy no code reads is not a control: grep for its reader (only automation `uses` is enforced).
- When a predicate keys on a new field, decide what its absence means.
- A setting shared by two surfaces must be worth its worst value on both.
- New server push rides `/api/stream?topics=`, never a new EventSource.
- Device or room settings live on the server, never localStorage (four origins).
- A React `memo` comparator must name every field its row renders.
- Stale prose is the real hazard: delete false text with the change.

## Reference

| Topic | File |
|-------|------|
| Structure, stack, runtime views, glossary | `docs/architecture/overview.md` |
| Tasks, automations, triggers, workspace threads, lifecycle | `docs/architecture/task-model.md` |
| Data root model and its invariants | `docs/architecture/data-root.md` |
| Agent packs (`AGENTS/<slug>/agent.md` format) | `docs/architecture/agent-pack.md` |
| Dated records / designs | `docs/decisions/`, `docs/plans/` |

## Child DOX Index

| Child | Scope |
|-------|-------|
| `desktop/AGENTS.md` | Tauri desktop shell; never owns the server |
| `scripts/automation/AGENTS.md` | Graph engine; strict TS, own typecheck |
| `scripts/core/AGENTS.md` | Shared libraries for supervisor and dashboard |
| `scripts/supervisor/AGENTS.md` | Task lifecycle, planning, evaluation, councils, workflows |
| `scripts/ralph/AGENTS.md` | Ralph loop engine and prompts |
| `scripts/dashboard/server/lib/AGENTS.md` | Server services, chat, channels, managers |
| `scripts/dashboard/terminal-host/AGENTS.md` | Detached terminal host |
| `scripts/dashboard/server/routes/AGENTS.md` | REST routes and WebSocket handlers |
| `scripts/dashboard/client/src/AGENTS.md` | React SPA |
| `Automation1/AGENTS.md` | Standalone clean-slate automation engine; no ExSecAI imports |
