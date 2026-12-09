# Agent packs: the agent.md format

An agent is a folder: an individual with its own persona, goals, memory and skills that visits
projects to work. Design: `interviews/agents-as-individuals.md`, decisions
`interviews/agents-phase0-decisions.md`, plan `docs/plans/2026-11-17-agents-as-individuals-plan.md`.
Status 2026-11-17: live. Chats, tasks, Ralph and Live Assist load packs only
(`scripts/core/agent-role.js`); the old flat roles are in `AGENTS/_archive/` (cutover:
`scripts/migrate-agent-packs.js`). Check packs with `node scripts/agent-check.js`.

## Layout

```
AGENTS/<slug>/                 data root (and repo, for roles kept in code)
  agent.md                     written by the owner: settings + persona, rules, goals
  MEMORY.md                    written by the agent: hot memory, sections 1-8
  MEMORY/                      topic files, journal/<YYYY-MM>.md, archive/
  runs/<yyyy-MM-dd_HHmm>_<id>/ one run record per wake-up, plus runs/INDEX.md
  chats/<id>/                  the agent's chats (many; each on Pi or Claude Code)
  skills/<name>/SKILL.md       skills the owner approved for this agent
```

`MEMORY.md` and `MEMORY/` follow the one shared memory schema:
`~/.claude/skills/owner-claudemd-v2/references/memory-schema.md` (agents use sections 1-8). It is
not restated here. Which projects an agent owns is NOT in the pack: it is the `owner` field on the
workspace record in `CONFIG/workspaces.json`, so a pack holds no machine paths and can be copied.
Deliverables a run produces go into the project they concern (`<project>/.exsecai/outputs/`).

A folder in `AGENTS/` whose name starts with `_` or a dot is not a pack (`_archive`; `.obsidian`,
`.git`: a tool's own folder): it is never listed, checked or reported, and no agent can be given
such a name. The one rule is `scripts/core/agent-pack-validate.js#isPackFolderName`.

`MEMORY.md` is required and checked: sections `## 1.` to `## 8.` must be present, in order
(`scripts/core/agent-memory.js#validateAgentMemory`, run by `agent-check` and by every load). A
missing file or section stops the agent, like an `agent.md` error. Its text is appended to every
prompt that loads the agent, as a `--- Your memory (AGENTS/<slug>/MEMORY.md) ---` block read fresh at
each session start. Over 16 KB is not an error: the block gets a note telling the agent to move older
entries into `MEMORY/`. A project's own `MEMORY.md` reaches sessions that run in that project the same
way (workspace chats, tasks with `Workspace:`), and a project without one adds nothing.

## agent.md keys

Frontmatter is the flat `---` block every agent file uses (`scripts/core/AGENTS.md`), parsed by
`scripts/core/agent-role.js#parseAgentFile`. It is NOT YAML: one `key: value` per line, split at the
first colon, so a value may hold colons and `#` (`color: #22c55e`). Consequences: no nesting; no
inline comments (`kind: owner # x` makes the kind `owner # x`); a line starting with `#` is skipped;
a repeated key keeps its last value. One byte-order mark (BOM) before the block is ignored: a
Windows editor adds that invisible character and it carries no content (a BOM in `MEMORY.md` is
still an error). Every key must be present (a missing, unknown or repeated key is an error). "required" keys need a
value; the others may be blank, and blank means the "none" written in the Value column. There are no
defaults. The rules live once, in `scripts/core/agent-pack-validate.js`; check packs with
`node scripts/agent-check.js [<slug>]` (exit 1 on any error).

| Key | Meaning | Format | Value |
|---|---|---|---|
| `description` | One line: what this agent owns or does | text | required |
| `kind` | The agent's tier | `owner`, `specialist` or `system` | required |
| `private` | Keep its memory out of the search index | `true` or `false` | required |
| `budget_runs_per_week` | Autonomous runs allowed per week | whole number; 0 only when every `wake_` key is blank | required |
| `wake_schedule` | Clock wake-ups | schedule strings (`core/schedule-parser.js`) separated by `;`; RRULE is not allowed here, because RRULE itself contains `;` | blank = no clock wake-ups |
| `wake_email` | Wake on matching mail | one Gmail query accepted by `core/trigger-parser.js#assertArrivalTimeQuery` (no `label:`, `in:` or other changeable state) | blank = no email wake-up |
| `wake_email_account` | The Gmail account `wake_email` watches (`Trigger Account:` of the generated task) | an email address; required when wake_email is set | blank = no email wake-up |
| `wake_deadline_within` | Wake this long before each date in MEMORY.md section 8 | `<n>d` | blank = no deadline wake-ups |
| `skills` | Shared skills it may use | comma list of skill names; one not installed is a warning, and the agent runs without it | blank = none beyond its own `skills/` |
| `color` | Its colour in the side panel | `#rrggbb` | required |

Each `wake_` entry is compiled into a generated arming task in `TASKS/`; the pack is the only place
to edit it (plan Phase 3). The sync (`scripts/core/agent-wake-sync.js`) removes a generated task
only when no pack asks for it (the pack is gone, or is valid without that entry). While a pack has
errors its tasks are left exactly as they are: it cannot run (every load validates it and stops
before a model is called), and its Status, Last Run and pause survive until it is fixed. A
wake-up of a broken pack ends Failed at once, with the pack's errors as the reason in chat.

A generated task is born idle: `Status: Completed` and `Last Run:` set to the time it was created
(`core/agent-wake.js#WAKE_IDLE_STATUS`, `#wakeIdleContent`; the sync stamps the time). It is never
born `Pending`, because a supervisor sweep runs every Pending task at once, whatever its schedule:
a new agent, a new wake entry or a restored pack would make a paid run off schedule. Only the
task's own trigger arms it, by writing `Pending` + `Last Run` and starting `supervisor --task=`:

- A `wake_schedule` task is fired at the first slot after `Last Run`, by the dashboard
  scheduler's tick or by a supervisor sweep once that slot is due.
- The `wake_email` task is fired by the trigger daemon, on mail that arrives after the daemon
  first primed the task. It has no `Schedule:`, so no sweep ever re-arms it. The daemon keeps
  what the task has seen in `MEMORY/triggers/` (`core/trigger-parser.js#triggerStatePath`); the
  sync deletes that file when it removes the email task, and when the account or query changed,
  so a task that comes back, or watches something new, is primed again and never fires on mail
  that was already there.
- The `wake_deadline_within` task is fired by the dashboard scheduler at the daily 06:00 slot,
  only when its gate (`builtin:agent-deadlines`) prints a deadline. A sweep never re-arms a task
  that has a `Gate:` (`core/task-eligibility.js#shouldRunRecurring`). The gate requires
  `EXSECAI_DATA_DIR` and `EXSECAI_GATE_TASK` (the scheduler sets both); `AGENT_GATE_TODAY`
  overrides the date in tests.

`Last Run` is the creation time because a task with no `Last Run` counts as due
(`core/schedule-parser.js#isScheduleDue`): without it the next sweep, or the scheduler's catch-up,
would fire the new task at once. So `Last Run` on a wake task means "no slot before this is owed",
and on a task that has never fired it is not the time of a run; the runs are in `runs/INDEX.md`.
When an entry's schedule changes (an edit, or entries reordered so a file gets another entry's
schedule), the sync sets `Last Run` to the later of its value and now: the old value was measured
against the old schedule, and the new one could be due at once.

Nothing else makes a wake task runnable:
- The Tasks page's run and resume answer 409 for a task with an `Agent Wake:` header, and so do
  a project's pause, resume and run when the project holds one (`TASKS/AGENTS`): the message
  names Pause / Play and Run now. Abort of a running wake-up puts it back to `Completed` (its
  slot is used), never `Cancelled` (inert for good) or `Pending`; a Run now is Cancelled.
- A wake-up left `In Progress` by a supervisor that died is not re-pended by stuck-task recovery
  (the supervisor's or the dashboard's): it ends `Failed` with the reason, and its next slot,
  mail or deadline fires it (`core/task-eligibility.js#recoveredStuckContent`).

When an agent last ran is its run record, not a task field: `GET /api/agents/wake-state` carries
`lastRun` (`{ at, kind, status }`, the last run line of `runs/INDEX.md`, or null), and the Agents
page card shows that, or "never ran on its own".
Tests: `test/agent-wake-born-idle.test.js` (the real supervisor sweep, the scheduler on a fake
clock, the trigger daemon), `test/agent-wake-generic-routes.test.js`.

Pausing is the one thing the pack does not hold: the owner pauses an agent's wake-ups on its row,
its page, or all agents at once in Settings > Agent wake-ups (`core/agent-wake-pause.js`,
`GET /api/agents/wake-state`, `POST /api/agents/:name/wake/pause|play`, `/wake/pause-all|play-all`).
Pause sets each generated task to `Status: Paused` and records the old status in `Paused From:`.
Play restores that status and drops the field, and never makes a run
(`core/agent-wake-pause.js#resumedContent`): `Paused From: Pending` resumes as `Completed`, and a
slot missed while paused is not owed (when the task has no `Last Run`, or its schedule is due by
it, `Last Run` becomes the time of Play; a `Last Run` that is not yet due is kept). A task running
now is skipped; a Paused task with no `Paused From` makes Play fail naming it. The wake sync
carries `Paused From` and creates a new task of a fully paused agent Paused
(`Paused From: Completed`), so editing a schedule does not arm it.

Run now (the agent menu, `POST /api/agents/:name/wake/run-now`, `core/agent-run-now.js`) is ONE wake
run started by the owner. It is its own one-off task, `TASKS/AGENTS/run-now-<slug>.md` (an
`Agent Wake:` task with `Wake Kind: manual`, `Queued At:` and no `Schedule:`), handed to
`supervisor --task=`; no scheduled wake task is written, so a paused agent stays paused. It counts
against `budget_runs_per_week` (kind `manual`), reports through the run outbox, and its ASK reaches
the agent's chat. Only an agent that has wake-ups can be run now (one without has budget 0).
- It is born `Status: Queued`, never `Pending`: only `supervisor --task=` accepts Queued, so no
  sweep runs it, and stuck-task recovery CANCELS a dead one instead of re-pending it. A Run now
  task found in any other status is refused and cancelled (`core/task-claim.js`); the Tasks
  page's run and resume answer 409 for it.
- One run: requests are served one at a time per agent; the supervisor re-reads the task under
  its lock and runs it only if its Status is still the one it picked, and an agent wake never
  runs without its lock.
- A Run now and a scheduled wake-up of one agent never run together: Run now is refused (409)
  while one is In Progress, and the supervisor checks both ways under the task locks
  (`supervisor/agent-wake-run.js#wakeConflict`); the one that stands down writes a `skipped: ...`
  line in `runs/INDEX.md` (not a run, no budget). A skipped scheduled wake-up uses its slot.
- `GET /api/agents/run-now-state` reports a run as active only while it can still happen: Queued
  for under 10 minutes, or In Progress with a live lock holder. When the supervisor exits, a
  task it never took or left In Progress with no live lock becomes `Cancelled`.
- When the agent's pack is deleted, the wake sync removes `run-now-<slug>.md` and its
  `run-now-<slug>_output/` folder with the agent's other tasks
  (`core/agent-run-now.js#removeOrphanRunNow`). A run that is still active (as above) is left and
  reported (`KEPT` in the CLI, `[AgentWake] ... kept` in the dashboard log); the next sync after
  it ends removes it. The output folder goes first, so a failure leaves the task file for the
  next sync to try again; an entry that cannot be read or removed is reported the same way and
  does not stop the sync. A pack that is only broken keeps its Run now task.

Harness and model are NOT agent keys: they belong to each chat. Any agent can be opened on Pi or
Claude Code, and the model is picked per chat, as for any chat today (owner, 2026-11-17). Two
surfaces run only Pi, so they use Pi with its configured model: wake-ups (the supervisor) and
Live Assist. A skill installed for only one harness is unavailable on the other.

Not used in packs: `harness` and `model` (per chat, above); `name` (the name is the `# Agent:`
heading; the id is the folder slug); `domain`,
`extends` and `directory`, which flat role files may set and `core/expert-profile.js` reads. A pack's
goals replace `domain`, and its projects come from the workspace `owner` field.

## Asking, remembering, editing

- A wake run that reaches an action on its "Ask me first" list does not do it: it ends with one
  line `ASK: <question>`. The question lands in that agent's newest chat (one titled "Asks from
  <Name>" is created when it has none; Chief's lands in its active chat in General) and marks the chat unread; the owner answers there.
  The question travels as a file in `TASKS/.run-outbox/` (`scripts/core/run-outbox.js`), so a
  dashboard that is down delivers it when it next starts. It is delivered once; a delivery that
  fails or is cut off leaves a `.claimed` file there, named in the dashboard log, never retried.
- When the owner says "remember", the agent calls `memory_write` scope `self` op `remember` with
  the owner's words verbatim (MEMORY.md section 6); the agent's memory block says so.
- An owner's weekly review ends by asking for a 1-5 rating and which suggestions were used; the
  agent records the answer with `memory_write` op `record_rating` (runs/ratings.md).
  `node scripts/agent-scorecard.js` reports runs, suggestions, acted-on rate and ratings per agent;
  the `weekly-review` system agent raises its REVIEW lines (the 4-week review: acted-on under 50%
  with 4+ answers, or a mean rating under 3). The `watchdog` system agent runs agent-check, the
  wake sync check and `node scripts/agent-memory-keeper.js --apply` (memory caps) daily.
- The agent editor has a Text view (the raw file) and a Settings view (one field per key, writing
  the same lines of the same file); both save through the same PUT and show the same findings.

## Skills

Own skills live in `skills/<name>/SKILL.md` (frontmatter `name`, `description`, `status: proposed|approved`,
`proposed: YYYY-MM-DD`, plus `approved:` once approved). After doing the same workflow 2-3 times an agent
drafts one with `memory_write` scope `self` op `propose_skill` (the name must not be a shared skill's) and asks
in its chat; it has no op that approves. The owner approves or rejects in the Expert page
(`GET /api/agents/:name/skills`, `POST .../skills/:skill/approve|reject`; reject deletes the proposal folder).
The prompt (`agent-role.js#renderAgentRoleBlock`) lists the approved own skills and the shared skills named in
`agent.md` `skills:`, never a proposed one; that list is prompt-level only, by the owner's choice. A skill folder
without valid frontmatter is an `agent-check` warning. Code: `core/agent-skill-file.js` (rules, prompt text),
`core/agent-skills.js` (I/O).

## Rooms

A room (`ROOMS/<slug>/`: `room.md`, `messages.jsonl`, `outcome.md`) is a shared conversation for
agent packs; councils stay for disposable personas. Normal mode: only @mentioned agents reply, each
with its role and MEMORY.md, in mention order; the room owner (an agent, or `owner` for Owner)
writes the conclusion on close. Deliberate mode: every seated agent answers once, then the room
owner writes the verdict. A `private: true` agent is never seated (its memory would reach a shared
transcript). Code: `scripts/core/room-store.js`, `server/lib/room-service.js`, `/api/rooms`, the
`room` capability; the panel's ROOMS group. A room can be renamed (the title; its slug and folder
never change), archived once closed (`archived: true` in room.md; listed under the Archived chip)
and deleted, which MOVES its folder to `ROOMS_DELETED/<slug>__<stamp>/` (`roomsDeletedDir` in
`workspace-context.js`; `POST /api/rooms/trash/:name/restore` moves it back). A rename and an
archive are one write, validated whole before anything is written. A change holds the room's
queue: it is refused while agents are answering or another change runs, and a turn asked for
meanwhile runs after it.

## agent.md body

The body is the prompt. It starts with `# Agent: <Name>` (the existing role-file style) and has exactly
these sections, in order, none empty: `## Persona`, `## Rules`, `## Goals`, `## Do without asking`,
`## Ask me first`. An owner's Goals has at least one goal with an ISO date (YYYY-MM-DD). The two permission lists are prompt-only by the owner's choice;
approvals are asked in the agent's own chat.

## Example

The fixture `test/fixtures/agent-packs/studies-career/` is this example; `test/agent-pack-format.test.js`
fails if the two differ, if the key table disagrees with the validator's key lists, or if the
validator finds anything in the fixture.

<!-- example: test/fixtures/agent-packs/studies-career/agent.md -->
```markdown
---
description: Owns my studies and career goals: classes, deadlines, applications.
kind: owner
private: false
budget_runs_per_week: 10
wake_schedule: daily 07:00; weekly sunday 18:00
wake_email: from:(examplecollege.edu) OR subject:(CRS201 OR CRS202)
wake_email_account: owner@example.com
wake_deadline_within: 3d
skills: google-all, course-reader, smart-crawler
color: #22c55e
---
# Agent: Studies & Career

## Persona
Calm, practical study coach. Short messages, one clear next step, no pep talk.

## Rules
- Never schedule study after 22:00.
- Write project facts into the class folder's MEMORY.md, not mine.

## Goals
- CRS201: finish the term with an A (90% or more) by 2026-12-15.
- CRS202: no late assignment this term.
- Decide the graduate-program field by 2027-03-01.

## Do without asking
Read, draft study plans and emails, add todos, update my memory, send workers into my projects.

## Ask me first
Send anything to a person, pay, delete, publish, touch accounts.
```
