# Task file format (the native "create task" interface)

Source of truth: `scripts/core/parse-task.js` (parser) + `scripts/core/task-scanner.js`
(directory layout). A task is a Markdown file with flat `Key: Value` frontmatter above
the body. Drop it at `TASKS/<project>/<name>.md`; the supervisor/dashboard picks it up.

## Layout under `TASKS/`

```
TASKS/
  <name>.md            -> project "GENERAL" (top-level files)
  GENERAL/  Work/  Personal/  SELF/    -> project subfolders
  <name>_output/<date>/                -> per-task output (STATE.md for journal tasks)
```

`SELF/` = system self-maintenance tasks (Agent: SELF).

## Minimal valid task

```markdown
# Task: Short title
Status: Pending
Agent: admin-assistant
Priority: Medium

## Description
Clear, actionable instructions. This body is the prompt the agent runs.
```

## Frontmatter fields

Core:
- `Status:` Pending | Paused | In Progress | Completed | Failed | Cancelled
- `Agent:` an agent role (file in `AGENTS/`, e.g. admin-assistant, research-analyst, SELF)
- `Priority:` 1-5 or Low | Medium | High
- `Type:` prompt (default)
- `Model:` explicit model id (else resolved by tier)
- `Timeout:` minutes (default 60)
- `Notes:` free-text documentation

Scheduling / recurrence:
- `Schedule:` `daily HH:MM` | `weekly <Day> HH:MM` | `every N Minutes` | `every N Hours`
- `Active Hours:` `HH:MM-HH:MM` and `Active Days:` `Mon, Tue, ...` (windowing)
- `Journal:` true (long-running; accumulates state in `_output/STATE.md` across runs)
- `Always Open:` true (never auto-completes)
- `Catch Up:` true (run once if a scheduled fire was missed)
- `Last Run:` ISO-8601 (managed by the system)

Event triggers (fire on an event instead of the clock):
- `Trigger:` email | webhook
- Email: `Trigger Account:`, `Trigger Match:` (raw Gmail query), `Trigger Poll:` (e.g. `2m`)
- Webhook: `Trigger Token:` (secret; external `POST /api/triggers/hook/<token>` fires it)
- `Trigger Timeout:` `<N>m|h|d` + `On Timeout: <task-name>` (waitpoint if no event arrives)

Failure / retry:
- `Retry:` count, `Retry Backoff:` strategy, `Retry Delay:` duration
- `On Error: <task-name>` (fires that task after retries exhaust; dead-letter recorded)

Evaluation / execution shape:
- `Skip Evaluation:` true, `Evaluation Status:` (managed)
- `Plan Hierarchically:` true, `Complex Workflow:` true
- `Multi Agent:` true, `Collaboration:` <pattern>, `Max Subagents:` N, `Max Steps Per Subagent:` N
- `Subagents:` true, `Context:` light | standard | full
- `Depends On:` comma-separated task names, `Chain:` / `Chain ID:`, `Uses Output:` true
- `Skills:` skill list, `AllowedActions:` actions, `Deliverables:` comma-separated filenames
- `Require Confirmation:` true

If a field is unfamiliar, grep `scripts/core/parse-task.js` for it - that file is canonical.

## Equivalent API call

`POST /api/tasks` with `{ name, content, project? }` where `content` is the full Markdown
above. Use the file drop when you have filesystem access; use the API when driving a
running dashboard remotely.
